import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { json } from 'node:stream/consumers';
import {
  type Options,
  query,
  type SDKMessage,
  type SpawnOptions,
} from '@anthropic-ai/claude-agent-sdk';

const INVENTED_KEY = 'not-a-real-key';
const AGENT_LIMIT_MILLISECONDS = 60_000;

// The Agent SDK adds these to the environment it is given.
const VARIABLES_OF_THE_SDK = [
  'BUN_ENABLE_CRASH_REPORTING',
  'CLAUDE_AGENT_SDK_VERSION',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SDK_READS_SESSION_STATE',
];

/** A string is sent as it is, also when it is no whole JSON. */
export type ScriptedCall = { name: string; input: object | string };
/** What one message of the model asks for: one call, or several at once. */
export type ScriptedStep = ScriptedCall | ScriptedCall[];

/** The calls have the ids `toolu_1`, `toolu_2` and so on, in the order of the script. */
export type ToolResult = { callId: string; text: string };

export type ModelRequest = {
  /** Without the query. */
  path: string;
  /** The key that came with it, so a test can see that it is the invented one. */
  key: string | undefined;
  toolNames: string[];
  /** Every tool result in the conversation so far, the oldest first. */
  toolResults: ToolResult[];
  /** Everything the model gets, as JSON. */
  body: string;
};

/** What each message of the model says it used. The cache writes are those of the 1-hour cache. */
export type StandInUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

const SMALLEST_USAGE: StandInUsage = {
  inputTokens: 1,
  outputTokens: 1,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
};

export type StandInModelApi = {
  url: string;
  /** Every request so far, the oldest first. */
  requests: ModelRequest[];
  close(): Promise<void>;
};

type Block = { type: string; text?: string; tool_use_id?: string; content?: string | Block[] };
type MessagesBody = {
  model: string;
  stream?: boolean;
  tools?: { name: string }[];
  messages?: { role: string; content: string | Block[] }[];
};

/**
 * Answers in the place of the Messages API, on a free port of this machine. The model it plays takes
 * the steps one after the other, each in a message of its own, and then says "Done". A step follows
 * once every call before it has its result.
 */
export async function createStandInModelApi(
  steps: ScriptedStep[],
  usage: StandInUsage = SMALLEST_USAGE,
): Promise<StandInModelApi> {
  const requests: ModelRequest[] = [];

  const server = createServer(async (incoming, response) => {
    const path = new URL(incoming.url ?? '/', 'http://127.0.0.1').pathname;
    const body = incoming.method === 'POST' ? await readBody(incoming) : undefined;
    if (body === 'cut off') return;
    const toolNames = (body?.tools ?? []).map((tool) => tool.name);
    const toolResults = toolResultsOf(body);
    const key = incoming.headers['x-api-key']?.toString();
    requests.push({ path, key, toolNames, toolResults, body: JSON.stringify(body ?? null) });

    // Only the agent's own turn is scripted. A test sees any other request in the list.
    if (path !== '/v1/messages' || !body?.stream || toolNames.length === 0) {
      response.writeHead(404).end('{}');
      return;
    }
    const blocks = nextBlocks(steps, toolResults.length);
    if (blocks === undefined) {
      response.writeHead(400).end('{}');
      return;
    }
    sendMessage(response, body.model, blocks, usage);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

/** An agent that is ended while it sends a request cuts it off, and then nobody waits for an answer. */
async function readBody(incoming: IncomingMessage): Promise<MessagesBody | 'cut off'> {
  try {
    return (await json(incoming)) as MessagesBody;
  } catch (error) {
    if (!incoming.complete) return 'cut off';
    throw error;
  }
}

function toolResultsOf(body: MessagesBody | undefined): ToolResult[] {
  const results: ToolResult[] = [];
  for (const { content } of body?.messages ?? []) {
    if (typeof content === 'string') continue;
    for (const block of content) {
      if (block.type !== 'tool_result') continue;
      results.push({ callId: block.tool_use_id ?? '', text: textOf(block.content) });
    }
  }
  return results;
}

function textOf(content: string | Block[] | undefined): string {
  if (content === undefined) return '';
  if (typeof content === 'string') return content;
  return content.map((block) => block.text ?? `[${block.type}]`).join('\n');
}

type StreamedBlock = { start: object; delta: object };

/** What the model says after this many results, or nothing when a step has only some of its own. */
function nextBlocks(steps: ScriptedStep[], resultCount: number): StreamedBlock[] | undefined {
  let callsBefore = 0;
  for (const step of steps) {
    const calls = Array.isArray(step) ? step : [step];
    if (resultCount === callsBefore) {
      return calls.map((call, index) => callBlock(call, callsBefore + index + 1));
    }
    callsBefore += calls.length;
    if (resultCount < callsBefore) return undefined;
  }
  return [{ start: { type: 'text', text: '' }, delta: { type: 'text_delta', text: 'Done' } }];
}

function callBlock(call: ScriptedCall, number: number): StreamedBlock {
  const json = typeof call.input === 'string' ? call.input : JSON.stringify(call.input);
  return {
    start: { type: 'tool_use', id: `toolu_${number}`, name: call.name, input: {} },
    delta: { type: 'input_json_delta', partial_json: json },
  };
}

function sendMessage(
  response: ServerResponse,
  model: string,
  blocks: StreamedBlock[],
  usage: StandInUsage,
): void {
  const hasCall = blocks.some(({ start }) => 'name' in start);
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (type: string, data: object) =>
    response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send('message_start', {
    message: {
      // A resumed agent joins messages with the same id into one.
      id: `msg_${randomUUID()}`,
      type: 'message',
      role: 'assistant',
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      // As the API does, the whole output is told only at the end.
      usage: {
        input_tokens: usage.inputTokens,
        output_tokens: 1,
        cache_read_input_tokens: usage.cacheReadTokens,
        cache_creation_input_tokens: usage.cacheWriteTokens,
        cache_creation: {
          ephemeral_5m_input_tokens: 0,
          ephemeral_1h_input_tokens: usage.cacheWriteTokens,
        },
      },
    },
  });
  for (const [index, { start, delta }] of blocks.entries()) {
    send('content_block_start', { index, content_block: start });
    send('content_block_delta', { index, delta });
    send('content_block_stop', { index });
  }
  send('message_delta', {
    delta: { stop_reason: hasCall ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: usage.outputTokens },
  });
  send('message_stop', {});
  response.end();
}

/** The whole environment of an agent in a test. `folder` is a fresh one in the temporary folder. */
export function testAgentEnvironment(apiUrl: string, folder: string): Record<string, string> {
  return {
    PATH: '/usr/bin:/bin',
    HOME: folder,
    CLAUDE_CONFIG_DIR: join(folder, 'config'),
    ANTHROPIC_API_KEY: INVENTED_KEY,
    ANTHROPIC_BASE_URL: apiUrl,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    // Without it, the settings of the machine or of a test can name another address and login.
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1',
  };
}

/**
 * Runs the agent's real program to its end and gives its messages. At the time limit the program is
 * ended and the run fails. `options.env` holds what `testAgentEnvironment` gives. A test that needs
 * one more variable there also names it in `moreVariables`.
 */
export async function runTestAgent(
  prompt: string,
  options: Options,
  {
    limitMilliseconds = AGENT_LIMIT_MILLISECONDS,
    moreVariables = [],
  }: { limitMilliseconds?: number; moreVariables?: string[] } = {},
): Promise<SDKMessage[]> {
  const abortController = new AbortController();
  let agent: ChildProcess | undefined;
  const spawnClaudeCodeProcess = ({ command, args, cwd, env }: SpawnOptions) => {
    // Checked here, because this is the environment the program really gets.
    refuseRealAccess(env, moreVariables);
    const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'inherit'] });
    agent = child;
    return child;
  };

  const timer = setTimeout(() => abortController.abort(), limitMilliseconds);
  const messages: SDKMessage[] = [];
  try {
    const running = query({
      prompt,
      options: { ...options, abortController, spawnClaudeCodeProcess },
    });
    for await (const message of running) messages.push(message);
  } catch (error) {
    if (!abortController.signal.aborted) throw error;
  } finally {
    clearTimeout(timer);
    if (agent !== undefined) await end(agent);
  }
  if (abortController.signal.aborted) {
    throw new Error(`The agent did not end within ${limitMilliseconds} milliseconds`);
  }
  return messages;
}

/** A forgotten setting must not lead a test to a real login or to the real API. */
function refuseRealAccess(env: SpawnOptions['env'], moreVariables: string[]): void {
  const allowed = [
    ...Object.keys(testAgentEnvironment('', '')),
    ...VARIABLES_OF_THE_SDK,
    ...moreVariables,
  ];
  const others = Object.keys(env).filter((name) => !allowed.includes(name));
  if (others.length > 0) {
    throw new Error(`The agent of a test must not get the variables ${others.join(', ')}`);
  }
  if (!isStandInAddress(env.ANTHROPIC_BASE_URL)) {
    throw new Error('The agent of a test must ask the stand-in on 127.0.0.1');
  }
  if (env.ANTHROPIC_API_KEY !== INVENTED_KEY) {
    throw new Error('The agent of a test must have the invented key');
  }
  if (!isInTemporaryFolder(env.HOME) || !isInTemporaryFolder(env.CLAUDE_CONFIG_DIR)) {
    throw new Error('The agent of a test must have its home and config in the temporary folder');
  }
  if (env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC !== '1') {
    throw new Error('The agent of a test must send nothing but its requests to the model');
  }
  if (env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST !== '1') {
    throw new Error('The agent of a test must take no address or login from settings');
  }
}

function isStandInAddress(address = ''): boolean {
  if (!URL.canParse(address)) return false;
  const { protocol, hostname, username, password } = new URL(address);
  return protocol === 'http:' && hostname === '127.0.0.1' && username === '' && password === '';
}

function isInTemporaryFolder(directory = ''): boolean {
  return resolve(directory).startsWith(resolve(tmpdir()) + sep);
}

async function end(agent: ChildProcess): Promise<void> {
  if (agent.exitCode !== null || agent.signalCode !== null) return;
  const exited = once(agent, 'exit');
  agent.kill('SIGKILL');
  await exited;
}
