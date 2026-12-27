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

export type ModelRequest = {
  /** Without the query. */
  path: string;
  /** The key that came with it, so a test can see that it is the invented one. */
  key: string | undefined;
  toolNames: string[];
  /** The text of every tool result in the conversation so far, the oldest first. */
  toolResults: string[];
};

export type StandInModelApi = {
  url: string;
  /** Every request so far, the oldest first. */
  requests: ModelRequest[];
  close(): Promise<void>;
};

type Block = { type: string; text?: string; content?: string | Block[] };
type MessagesBody = {
  model: string;
  stream?: boolean;
  tools?: { name: string }[];
  messages?: { role: string; content: string | Block[] }[];
};

/**
 * Answers in the place of the Messages API, on a free port of this machine. The model it plays makes
 * the calls one after the other, each in a message of its own, and then says "Done".
 */
export async function createStandInModelApi(calls: ScriptedCall[]): Promise<StandInModelApi> {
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
    sendTurn(response, body.model, calls[toolResults.length], toolResults.length);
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

function toolResultsOf(body: MessagesBody | undefined): string[] {
  const results: string[] = [];
  for (const { content } of body?.messages ?? []) {
    if (typeof content === 'string') continue;
    for (const block of content) {
      if (block.type === 'tool_result') results.push(textOf(block.content));
    }
  }
  return results;
}

function textOf(content: string | Block[] | undefined): string {
  if (content === undefined) return '';
  if (typeof content === 'string') return content;
  return content.map((block) => block.text ?? `[${block.type}]`).join('\n');
}

function sendTurn(
  response: ServerResponse,
  model: string,
  call: ScriptedCall | undefined,
  turn: number,
): void {
  if (call === undefined) {
    const text = { type: 'text_delta', text: 'Done' };
    sendStream(response, model, { type: 'text', text: '' }, text, 'end_turn');
    return;
  }
  const start = { type: 'tool_use', id: `toolu_${turn + 1}`, name: call.name, input: {} };
  const input = { type: 'input_json_delta', partial_json: JSON.stringify(call.input) };
  sendStream(response, model, start, input, 'tool_use');
}

function sendStream(
  response: ServerResponse,
  model: string,
  start: object,
  delta: object,
  stopReason: string,
): void {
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
  send('content_block_start', { index: 0, content_block: start });
  send('content_block_delta', { index: 0, delta });
  send('content_block_stop', { index: 0 });
  send('message_delta', {
    delta: { stop_reason: stopReason, stop_sequence: null },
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
