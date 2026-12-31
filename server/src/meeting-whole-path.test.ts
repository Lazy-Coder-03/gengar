import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { query as queryAgent, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createCommandGate } from './command-gate.ts';
import { MEETING_INSTRUCTIONS } from './meeting-instructions.ts';
import { createMeetings } from './meetings.ts';
import { createMemoryParts } from './memory-parts.ts';
import { applyMigrations } from './migrate.ts';
import { createAgentModel, type createScriptedModel } from './model.ts';
import { createReplies } from './replies.ts';
import {
  createStandInModelApi,
  type ModelRequest,
  runTestAgent,
  type ScriptedStep,
  testAgentEnvironment,
} from './stand-in-model-api.ts';
import { createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const databaseUrl = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(databaseUrl === undefined);

const REPLY_WAIT = { timeout: 70_000, interval: 20 };
// Longer than the digits of a second in a time, so no row holds it by chance.
const DOOR_CODE = '48217733';
// The agent's program adds this one to the tools of every chat. It does nothing.
const PLACEHOLDER = 'DeferredToolPlaceholder';
const POINT = { kind: 'person', subjects: [], searchWords: '' };
const REMEMBER = {
  name: 'mcp__memory__remember',
  input: { ...POINT, text: 'Is called Robin', quote: 'Call me Robin' },
};
// The agent's program starts several times, which takes longer beside other work.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });

/** What `main.ts` made when it was imported. */
const server = vi.hoisted(
  (): { app?: FastifyInstance; model?: ReturnType<typeof createScriptedModel> } => ({}),
);
vi.mock('./app.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./app.ts')>();
  const buildApp: typeof original.buildApp = (...input) => {
    server.app = original.buildApp(...input);
    return server.app;
  };
  return { ...original, buildApp };
});
vi.mock('./model.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./model.ts')>();
  const createScripted: typeof original.createScriptedModel = (...input) => {
    server.model = original.createScriptedModel(...input);
    return server.model;
  };
  return { ...original, createScriptedModel: createScripted };
});
// The page is not built when the tests run on CI.
vi.mock('./page.ts', () => ({ addPage: () => {} }));

let folder: string;
let pool: Pool;
let dropSchema: (() => Promise<void>) | undefined;
let store: Store;
let logs: ReturnType<typeof vi.spyOn>[];

beforeEach(async () => {
  dropSchema = undefined;
  server.app = undefined;
  server.model = undefined;
  folder = await mkdtemp(join(tmpdir(), 'meeting-whole-path-'));
  await mkdir(join(folder, 'config'));
  await mkdir(join(folder, 'work'));
  logs = (['error', 'warn', 'log'] as const).map((name) =>
    vi.spyOn(console, name).mockImplementation(() => {}),
  );
  if (databaseUrl === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(databaseUrl));
  await applyMigrations(pool);
  store = createStore(pool);
});

afterEach(async () => {
  await server.app?.close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await dropSchema?.();
  await rm(folder, { recursive: true });
});

type OpenChat = {
  /** Sends a message, which the model answers with these calls and then "Done". */
  say(text: string, steps: ScriptedStep[]): Promise<{ status: string | undefined }>;
  /** What the model was asked in this chat, the oldest first. */
  requests: ModelRequest[];
  close(): Promise<void>;
};

/** The chat with the agent's real program, and with commands set up as on the server. */
async function openChat(chatId: string): Promise<OpenChat> {
  const steps: ScriptedStep[] = [];
  const api = await createStandInModelApi(steps);
  const query = ({ prompt, options = {} }: Parameters<typeof queryAgent>[0]) => {
    // The program does not start with a sandbox on a machine without one. No command runs here.
    const { sandbox, ...others } = options;
    const env = { ...options.env, ...testAgentEnvironment(api.url, folder) };
    async function* messages() {
      const moreVariables = ['CLAUDE_CODE_DISABLE_BACKGROUND_TASKS'];
      yield* await runTestAgent(await firstText(prompt), { ...others, env }, { moreVariables });
    }
    return Object.assign(messages(), {
      getContextUsage: () => Promise.reject(new Error('The program has ended')),
      interrupt: async () => {},
    });
  };
  const memory = createMemoryParts(pool);
  const model = createAgentModel({
    apiKey: 'not-a-real-key',
    configDirectory: join(folder, 'config'),
    path: '/usr/bin:/bin',
    home: folder,
    commands: { workDirectory: join(folder, 'work'), secretDirectories: [] },
    memory: await memory.loadAgentTools(),
    query: query as unknown as typeof queryAgent,
  });
  const replies = createReplies({
    store,
    model,
    commandGateFor: (ids) => createCommandGate({ store, ...ids, now: () => new Date() }),
    memoryNotes: memory.notes,
    meetings: createMeetings({ pool }),
  });
  return {
    requests: api.requests,
    async say(text, turnSteps) {
      steps.push(...turnSteps);
      const replyId = await replies.start({ chatId, text, sendId: randomUUID() });
      await vi.waitFor(async () => {
        expect((await store.readReply(replyId))?.status).not.toBe('running');
      }, REPLY_WAIT);
      return { status: (await store.readReply(replyId))?.status };
    },
    async close() {
      await replies.stopAll();
      await api.close();
    },
  };
}

/** The server keeps its input open until the reply has ended, which here comes only after it. */
async function firstText(prompt: string | AsyncIterable<SDKUserMessage>): Promise<string> {
  if (typeof prompt === 'string') return prompt;
  for await (const { message } of prompt) {
    if (typeof message.content === 'string') return message.content;
  }
  throw new Error('There is no message of text alone');
}

const startMeeting = () => createMeetings({ pool }).start(new Date());

/** The tables with a row whose text holds these words. */
async function tablesWith(words: string): Promise<string[]> {
  const { rows } = await pool.query(
    "select table_name as name from information_schema.tables where table_schema = current_schema() and table_type = 'BASE TABLE'",
  );
  expect(rows.length).toBeGreaterThan(10);
  const holding: string[] = [];
  for (const { name } of rows) {
    const found = await pool.query(
      `select from "${name}" as entry where strpos(entry::text, $1) > 0`,
      [words],
    );
    if (found.rowCount !== 0) holding.push(name);
  }
  return holding;
}

async function steps() {
  const { rows } = await pool.query(
    'select name, input, status, result from tool_calls order by id',
  );
  return rows;
}

databaseTest('a meeting saves nothing and runs nothing, before its end and after', async () => {
  const chatId = await startMeeting();
  const meeting = await openChat(chatId);
  const normal = await openChat(await store.createChat());
  const statuses: (string | undefined)[] = [];
  try {
    const bash = { name: 'Bash', input: { command: 'touch made-by-a-command' } };
    statuses.push((await meeting.say('Call me Robin', [REMEMBER, bash])).status);
    await pool.query('update chats set meeting_finished_at = now() where id = $1', [chatId]);
    statuses.push((await meeting.say('One more thing', [REMEMBER])).status);
    expect((await pool.query('select from memory_saves')).rowCount).toBe(0);
    statuses.push((await normal.say('Call me Robin', [REMEMBER])).status);
  } finally {
    await meeting.close();
    await normal.close();
  }

  expect(statuses).toEqual(['done', 'done', 'done']);
  expect((await steps()).map(({ name, status }) => [name, status])).toEqual([
    ['mcp__memory__remember', 'failed'],
    ['Bash', 'failed'],
    ['mcp__memory__remember', 'failed'],
    ['mcp__memory__remember', 'done'],
  ]);
  expect(meeting.requests).toHaveLength(5);
  expect(meeting.requests[0]?.body).toContain('What should I call you?');
  const prompt = JSON.stringify(MEETING_INSTRUCTIONS).slice(1, -1);
  for (const { toolNames, body } of meeting.requests) {
    expect(toolNames.filter((name) => name !== PLACEHOLDER)).toEqual([
      'mcp__memory__propose_points',
      'mcp__memory__search',
    ]);
    expect(body).toContain(prompt);
  }
  // The normal chat shows that the same settings do give both.
  for (const { toolNames, body } of normal.requests) {
    expect(toolNames).toEqual(expect.arrayContaining(['Bash', 'mcp__memory__remember']));
    expect(toolNames).not.toContain('mcp__memory__propose_points');
    expect(body).not.toContain(prompt);
    expect(body).toContain('save it with the tool `mcp__memory__remember`');
  }
});

databaseTest('a secret that a meeting proposes is stored nowhere and not told again', async () => {
  const text = `Call me Robin, the door code is ${DOOR_CODE}`;
  const name = 'mcp__memory__propose_points';
  const point = { ...POINT, text: 'Is called Robin', quote: 'Call me Robin' };
  const secret = { ...point, text: `The door code is ${DOOR_CODE}` };
  const chat = await openChat(await startMeeting());
  let status: string | undefined;
  try {
    ({ status } = await chat.say(text, [
      { name, input: { points: [point, secret] } },
      { name, input: { points: JSON.stringify([secret]) } },
      // These do not fit, and the program or the SDK answers before the server reads a point.
      { name, input: `{"points":[{"text":"${secret.text}",` },
      { name, input: { points: [secret], [DOOR_CODE]: secret } },
      { name, input: { points: [{ ...secret, kind: DOOR_CODE, replaces: [DOOR_CODE] }] } },
      { name: 'propose_points', input: { points: [secret] } },
    ]));
  } finally {
    await chat.close();
  }

  expect(status).toBe('done');
  const stored = await steps();
  expect(stored).toHaveLength(6);
  expect(stored[0].result).toContain('No list was made, because of point 2.');
  for (const step of stored) {
    expect(step).toMatchObject({ status: 'failed', input: { notStored: 'points' } });
  }
  expect(await tablesWith(DOOR_CODE)).toEqual(['messages']);
  const answers = chat.requests.at(-1)?.toolResults ?? [];
  expect(answers).toHaveLength(6);
  expect(answers[0]?.text).toContain('No list was made, because of point 2.');
  expect(JSON.stringify(answers.slice(0, 2))).not.toContain(DOOR_CODE);
  expect(JSON.stringify(logs.map(({ mock }) => mock.calls))).not.toContain(DOOR_CODE);
});

/** Imports `main.ts`, which starts the server in development mode on the database of this test. */
async function startServer(): Promise<void> {
  const { rows } = await pool.query('select current_schema() as schema');
  const url = new URL(databaseUrl ?? '');
  url.searchParams.set('options', `-c search_path=${rows[0].schema}`);
  const placeholder = createServer().listen(0, '127.0.0.1');
  await once(placeholder, 'listening');
  const { port } = placeholder.address() as AddressInfo;
  placeholder.close();
  await once(placeholder, 'close');
  vi.stubEnv('GENGAR_DEV_NO_LOGIN', '1');
  vi.stubEnv('GENGAR_DATABASE_URL', url.href);
  vi.stubEnv('GENGAR_PORT', String(port));
  await import('./main.ts');
}

databaseTest('the running server gives the list of a meeting and knows the meeting', async () => {
  const chatId = await startMeeting();
  const chat = await openChat(chatId);
  const point = { ...POINT, text: 'Is called Robin', quote: 'Call me Robin' };
  try {
    await chat.say('Call me Robin', [
      { name: 'mcp__memory__propose_points', input: { points: [point] } },
    ]);
  } finally {
    await chat.close();
  }
  expect(await steps()).toMatchObject([{ status: 'done', input: { notStored: 'points' } }]);

  await startServer();
  const { app, model } = server;
  if (app === undefined || model === undefined) throw new Error('The server did not start');
  expect((await app.inject(`/api/chats/${chatId}/meeting`)).json()).toEqual({
    meeting: {
      isFinished: false,
      list: {
        id: expect.any(String),
        points: [{ id: expect.any(String), text: 'Is called Robin', replaces: [] }],
      },
    },
  });

  const sent = await app.inject({
    method: 'POST',
    url: `/api/chats/${chatId}/messages`,
    headers: { origin: 'http://localhost' },
    payload: { text: 'I grow leeks', sendId: randomUUID() },
  });
  expect(sent.statusCode).toBe(202);
  await vi.waitFor(() => expect(model.calls).toMatchObject([{ isMeeting: true }]));
});
