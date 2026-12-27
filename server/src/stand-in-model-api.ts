import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { json } from 'node:stream/consumers';
import {
  type Options,
  query,
  type SDKMessage,
  type SpawnOptions,
} from '@anthropic-ai/claude-agent-sdk';

const INVENTED_KEY = 'not-a-real-key';
const AGENT_LIMIT_MILLISECONDS = 60_000;

export type ScriptedCall = { name: string; input: object };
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
export async function createStandInModelApi(steps: ScriptedStep[]): Promise<StandInModelApi> {
  const requests: ModelRequest[] = [];

  const server = createServer(async (incoming, response) => {
    const path = new URL(incoming.url ?? '/', 'http://127.0.0.1').pathname;
    const body = incoming.method === 'POST' ? ((await json(incoming)) as MessagesBody) : undefined;
    const toolNames = (body?.tools ?? []).map((tool) => tool.name);
    const toolResults = toolResultsOf(body);
    const key = incoming.headers['x-api-key']?.toString();
    requests.push({ path, key, toolNames, toolResults });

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
    sendMessage(response, body.model, blocks);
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
  return {
    start: { type: 'tool_use', id: `toolu_${number}`, name: call.name, input: {} },
    delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.input) },
  };
}

function sendMessage(response: ServerResponse, model: string, blocks: StreamedBlock[]): void {
  const hasCall = blocks.some(({ start }) => 'name' in start);
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (type: string, data: object) =>
    response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send('message_start', {
    message: {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
  for (const [index, { start, delta }] of blocks.entries()) {
    send('content_block_start', { index, content_block: start });
    send('content_block_delta', { index, delta });
    send('content_block_stop', { index });
  }
  send('message_delta', {
    delta: { stop_reason: hasCall ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: 1 },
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
  };
}

/**
 * Runs the agent's real program to its end and gives its messages. At the time limit the program is
 * ended and the run fails. `options.env` holds at least what `testAgentEnvironment` gives.
 */
export async function runTestAgent(
  prompt: string,
  options: Options,
  limitMilliseconds = AGENT_LIMIT_MILLISECONDS,
): Promise<SDKMessage[]> {
  const abortController = new AbortController();
  let agent: ChildProcess | undefined;
  const spawnClaudeCodeProcess = ({ command, args, cwd, env }: SpawnOptions) => {
    // Checked here, because this is the environment the program really gets.
    refuseRealAccess(env);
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
function refuseRealAccess(env: SpawnOptions['env']): void {
  if (!env.ANTHROPIC_BASE_URL?.startsWith('http://127.0.0.1:')) {
    throw new Error('The agent of a test must ask the stand-in on 127.0.0.1');
  }
  const hasToken = Object.keys(env).some((name) => name.includes('TOKEN'));
  if (env.ANTHROPIC_API_KEY !== INVENTED_KEY || hasToken) {
    throw new Error('The agent of a test must have the invented key and no other login');
  }
  for (const directory of [env.HOME, env.CLAUDE_CONFIG_DIR]) {
    if (!directory?.startsWith(tmpdir() + sep)) {
      throw new Error('The agent of a test must have its home and config in the temporary folder');
    }
  }
  if (env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC !== '1') {
    throw new Error('The agent of a test must send nothing but its requests to the model');
  }
}

async function end(agent: ChildProcess): Promise<void> {
  if (agent.exitCode !== null || agent.signalCode !== null) return;
  const exited = once(agent, 'exit');
  agent.kill('SIGKILL');
  await exited;
}
