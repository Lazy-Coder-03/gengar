import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import {
  createSdkMcpServer,
  type query as queryAgent,
  type SDKUserMessage,
  tool,
} from '@anthropic-ai/claude-agent-sdk';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { MemoryNotes, Origin } from './memory.ts';
import { applyMigrations } from './migrate.ts';
import { createAgentModel } from './model.ts';
import { createReplies } from './replies.ts';
import {
  createStandInModelApi,
  runTestAgent,
  type ScriptedStep,
  testAgentEnvironment,
} from './stand-in-model-api.ts';
import { createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const databaseUrl = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(databaseUrl === undefined);

const MESSAGES = ['Feed the cat', 'And the dog', 'Water the leeks'];
const INSTRUCTIONS = 'Look up what you do not remember.';
const TOOL_NAME = 'mcp__memory__remember';
const REPLY_WAIT = { timeout: 70_000, interval: 20 };
// The agent's program starts six times, which takes longer beside other work.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });

type Block = { type: string; text?: string };
type RequestBody = {
  system: unknown;
  tools: unknown[];
  messages: { role: string; content: Block[] }[];
};

let folder: string;
let pool: Pool;
let dropSchema: (() => Promise<void>) | undefined;
let store: Store;

beforeEach(async () => {
  dropSchema = undefined;
  folder = await mkdtemp(join(tmpdir(), 'memory-whole-path-'));
  await mkdir(join(folder, 'config'));
  // The replies ask an agent that has ended for its context use, and log that it told none.
  vi.spyOn(console, 'error').mockImplementation(() => {});
  if (databaseUrl === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(databaseUrl));
  await applyMigrations(pool);
  store = createStore(pool);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await dropSchema?.();
  await rm(folder, { recursive: true });
});

/** Stands in front of the stand-in and keeps the body of each request to the model. */
async function createRecorder(apiUrl: string) {
  const bodies: RequestBody[] = [];
  const server = createServer(async (incoming, response) => {
    const body = await text(incoming);
    const answer = await fetch(`${apiUrl}${incoming.url}`, {
      method: incoming.method,
      headers: { 'content-type': 'application/json' },
      body: body === '' ? undefined : body,
    });
    if (answer.ok) bodies.push(comparable(body));
    response.writeHead(answer.status, {
      'content-type': answer.headers.get('content-type') ?? 'application/json',
    });
    // The stand-in gives each message the same id, and a resumed agent joins those into one.
    response.end((await answer.text()).replace('"msg_1"', `"${randomUUID()}"`));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    bodies,
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

/**
 * Without the marks that say how far to cache, which move on with each request. The agent writes a
 * marked text as a block and the same text without a mark as a string, so here each is a block.
 */
function comparable(body: string): RequestBody {
  const { system, tools, messages } = JSON.parse(body, (key, value) =>
    key === 'cache_control' ? undefined : value,
  );
  for (const message of messages) {
    if (typeof message.content !== 'string') continue;
    message.content = [{ type: 'text', text: message.content }];
  }
  return { system, tools, messages };
}

/** Sends the three messages to a new chat. The model calls the tool once in each reply. */
async function threeTurns(memoryNotes?: MemoryNotes) {
  const steps: ScriptedStep[] = [];
  const api = await createStandInModelApi(steps);
  const recorder = await createRecorder(api.url);
  const origins: Origin[] = [];
  const server = (origin: Origin) =>
    createSdkMcpServer({
      name: 'memory',
      alwaysLoad: true,
      tools: [
        tool('remember', 'Remembers.', {}, async () => {
          origins.push(origin);
          return { content: [{ type: 'text', text: 'Remembered' }] };
        }),
      ],
    });
  const query = ({ prompt, options = {} }: Parameters<typeof queryAgent>[0]) => {
    async function* messages() {
      const env = testAgentEnvironment(recorder.url, folder);
      yield* await runTestAgent(await firstText(prompt), { ...options, env });
    }
    const noContextUse = () => Promise.reject(new Error('The program has ended'));
    return Object.assign(messages(), { getContextUsage: noContextUse });
  };
  const model = createAgentModel({
    apiKey: 'not-a-real-key',
    configDirectory: join(folder, 'config'),
    path: '/usr/bin:/bin',
    home: folder,
    memory: { server, toolNames: [TOOL_NAME], instructions: INSTRUCTIONS },
    query: query as unknown as typeof queryAgent,
  });
  const replies = createReplies({ store, model, memoryNotes });
  const chatId = await store.createChat();
  const replyIds: string[] = [];
  /** The requests of each turn, the oldest first. */
  const turns: RequestBody[][] = [];
  try {
    for (const message of MESSAGES) {
      steps.push({ name: TOOL_NAME, input: {} });
      const requestsBefore = recorder.bodies.length;
      const replyId = await replies.start({ chatId, text: message, sendId: randomUUID() });
      await vi.waitFor(async () => {
        expect((await store.readReply(replyId))?.status).not.toBe('running');
      }, REPLY_WAIT);
      expect((await store.readReply(replyId))?.status).toBe('done');
      replyIds.push(replyId);
      turns.push(recorder.bodies.slice(requestsBefore));
    }
  } finally {
    await replies.stopAll();
    await recorder.close();
    await api.close();
  }
  return { chatId, replyIds, origins, turns };
}

async function firstText(prompt: string | AsyncIterable<SDKUserMessage>): Promise<string> {
  if (typeof prompt === 'string') return prompt;
  for await (const { message } of prompt) {
    if (typeof message.content === 'string') return message.content;
  }
  throw new Error('The message is no text');
}

/** The part of a request that the cache compares, up to where a next message would go on. */
function beginningOf({ system, tools, messages }: RequestBody): string {
  return JSON.stringify([system, tools, ...messages]).slice(0, -1);
}

/**
 * The agent's program puts three digits made from the first message of a session behind its version.
 * They stay the same through the session, and differ between chats with or without notes.
 */
function withoutFirstMessageMark(beginning: string): string {
  return beginning.replace(/(cc_version=\d+\.\d+\.\d+)\.[0-9a-f]{3};/, '$1;');
}

function notesFor(message: string): string {
  return `<memory-notes>\n[m1] plan, 2027-01-15: Remember to: ${message}\n</memory-notes>`;
}

/** The texts of the user turns, without the results of tools. */
function userTexts({ messages }: RequestBody): (string | undefined)[] {
  return messages
    .filter(({ role }) => role === 'user')
    .flatMap(({ content }) => content)
    .filter(({ type }) => type === 'text')
    .map((block) => block.text);
}

databaseTest('the cached beginning holds', async () => {
  const withNotes = await threeTurns({
    forReply: async ({ text: message = '' }) => notesFor(message),
    replyEnded: async () => {},
    sessionCompacted: async () => {},
    given: async () => {},
  });
  const requests = withNotes.turns.flat();
  // In each turn the model calls the tool and then ends its reply.
  expect(withNotes.turns.map((turn) => turn.length)).toEqual([2, 2, 2]);
  const [first, ...later] = requests.map(beginningOf);
  let before = first ?? '';
  expect(before).toContain(INSTRUCTIONS);
  expect(before).toContain(TOOL_NAME);
  for (const beginning of later) {
    expect(beginning.length).toBeGreaterThan(before.length);
    expect(beginning.slice(0, before.length)).toBe(before);
    before = beginning;
  }

  const last = requests.at(-1);
  if (last === undefined) throw new Error('There was no request');
  expect(userTexts(last)).toEqual(MESSAGES.map((message) => `${notesFor(message)}\n\n${message}`));
  expect(beginningOf(last).split('<memory-notes>')).toHaveLength(MESSAGES.length + 1);

  const stored = (await store.readChat(withNotes.chatId)) ?? [];
  expect(stored.filter(({ role }) => role === 'user').map((message) => message.text)).toEqual(
    MESSAGES,
  );

  const withoutNotes = await threeTurns();
  const cleaned = requests.map((request) => {
    let beginning = withoutFirstMessageMark(beginningOf(request));
    for (const message of MESSAGES) {
      const asSent = JSON.stringify(`${notesFor(message)}\n\n${message}`);
      beginning = beginning.replace(asSent, JSON.stringify(message));
    }
    return beginning;
  });
  const plain = withoutNotes.turns.flat().map(beginningOf);
  expect(cleaned).toEqual(plain.map(withoutFirstMessageMark));

  for (const { chatId, replyIds, origins } of [withNotes, withoutNotes]) {
    const { rows } = await pool.query('select session_id from chats where id = $1', [chatId]);
    const sessionId = rows[0]?.session_id;
    expect(sessionId).toEqual(expect.any(String));
    expect(origins).toEqual(replyIds.map((replyId) => ({ chatId, replyId, sessionId })));
  }
});
