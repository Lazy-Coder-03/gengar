import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterEach, beforeEach, expect, type MockInstance, test, vi } from 'vitest';
import { createCommandGate } from './command-gate.ts';
import { createLoopMoney, type LoopMoney } from './loop-money.ts';
import { LOOP_RUN_INSTRUCTIONS } from './loop-run-instructions.ts';
import { createLoopRuns, type LoopRuns } from './loop-runs.ts';
import { createLoopSchedule } from './loop-schedule.ts';
import { createLoops } from './loops.ts';
import { applyMigrations } from './migrate.ts';
import type { createAgentModel, Model, ModelCall, ModelEnd } from './model.ts';
import { createReplies, type LeftoverReplies, type Replies } from './replies.ts';
import { createSessionFiles } from './session-files.ts';
import { createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

type AgentSettings = Parameters<typeof createAgentModel>[0];

/** What `main.ts` made when it was imported. */
const server = vi.hoisted(
  (): { app?: FastifyInstance; settings?: AgentSettings; calls: ModelCall[] } => ({ calls: [] }),
);
const agentSdk = vi.hoisted(() => ({ isLoaded: false }));
vi.mock('@anthropic-ai/claude-agent-sdk', (importOriginal) => {
  agentSdk.isLoaded = true;
  return importOriginal();
});
vi.mock('./app.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./app.ts')>();
  const buildApp: typeof original.buildApp = (...input) => {
    server.app = original.buildApp(...input);
    return server.app;
  };
  return { ...original, buildApp };
});
// No agent is started. Both models of `main.ts` are the scripted one.
vi.mock('./model.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./model.ts')>();
  const createScriptedModel: typeof original.createScriptedModel = (...input) => {
    const model = original.createScriptedModel(...input);
    server.calls = model.calls;
    return model;
  };
  const createAgentModel: typeof original.createAgentModel = (settings) => {
    server.settings = settings;
    return createScriptedModel();
  };
  return { ...original, createScriptedModel, createAgentModel };
});
// The page is not built when the tests run on CI.
vi.mock('./page.ts', () => ({ addPage: () => {} }));

const MINUTE = 60_000;
const TICK_PAUSE = 15_000;
// The database stamps the end of a reply with its own time, so the tests have the real time too.
const NOW = new Date();
const isMiddleOfMonth = NOW.getUTCDate() >= 8 && NOW.getUTCDate() <= 22;
// A week or more from its start and its end, so that no test runs over the edge of a cycle.
const CREDIT = { sizeUsd: 200, cycleDay: isMiddleOfMonth ? 1 : 15 };
const minutesAfter = (time: Date, minutes: number) => new Date(time.getTime() + minutes * MINUTE);

// A wait for a lock takes longer beside other work.
vi.setConfig({ testTimeout: 20_000, expect: { poll: { timeout: 10_000, interval: 5 } } });
const MANY_ROUNDS = { timeout: 180_000 };
const WHOLE_SERVER = { timeout: 60_000 };

/** What the model does in one reply. Without a turn it says nothing and ends. */
type Turn = (call: ModelCall) => Promise<ModelEnd>;

let pool: Pool;
let dropSchema: () => Promise<void>;
let logged: MockInstance<typeof console.error>;
let clock: Date;
let folder: string;
let store: Store;
let money: LoopMoney;
let loopRuns: LoopRuns;
let replies: Replies & LeftoverReplies;
let turns: Turn[];
let replyCostUsd: number;
/** The pools and servers that a test opened itself. */
let closings: (() => Promise<unknown>)[];

beforeEach(async () => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  clock = NOW;
  turns = [];
  replyCostUsd = 0.5;
  closings = [];
  folder = await mkdtemp(join(tmpdir(), 'loop-schedule-'));
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  ({ store, money, loopRuns, replies } = createServerOn(pool));
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const close of closings.reverse()) await close();
  if (url !== undefined) {
    await replies.stopAll();
    await dropSchema();
  }
  vi.restoreAllMocks();
  await rm(folder, { recursive: true });
});

const doneEnd = (): ModelEnd => ({
  status: 'done',
  sessionId: randomUUID(),
  totals: {
    inputTokens: 10,
    outputTokens: 20,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: replyCostUsd,
  },
});

const model: Model = {
  async *reply(call) {
    const turn = turns.shift();
    if (turn) return turn(call);
    yield { kind: 'tool_call_started', callId: 'end', name: 'mcp__run__finish', input: {} };
    await call.loopRun?.onFinish({});
    yield { kind: 'tool_call_finished', callId: 'end', status: 'done', result: 'Kept' };
    return doneEnd();
  },
};

/** Runs on until it is stopped. */
const holding: Turn = async ({ signal }) => {
  await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
  return { status: 'stopped' };
};

/** Asks for a command, which waits, and ends. */
const asking: Turn = async ({ memoryOrigin }) => {
  await store.addWaitingCommand({
    chatId: memoryOrigin?.chatId ?? '',
    replyId: memoryOrigin?.replyId ?? '',
    callId: randomUUID(),
    input: { command: 'rm old.txt' },
    command: 'rm old.txt',
    isSudo: false,
    protectedService: null,
    waitsBecause: 'delete',
    isCodeNoted: false,
  });
  return doneEnd();
};

/** The parts of one server in the order of `main.ts`. */
function createServerOn(database: Pool, finishReply?: Store['finishReply']) {
  const now = () => clock;
  const storeOfServer = createStore(database);
  const moneyOfServer = createLoopMoney({ pool: database, credit: CREDIT, now });
  const runs = createLoopRuns({
    pool: database,
    money: { reserveFor: (client, loopId) => moneyOfServer.reserveFor(client, loopId) },
    store: storeOfServer,
    credit: CREDIT,
    stopReply: (replyId) => repliesOfServer.stop(replyId),
    now,
  });
  const repliesOfServer = createReplies({
    store: { ...storeOfServer, finishReply: finishReply ?? storeOfServer.finishReply },
    model,
    commandGateFor: (reply) => createCommandGate({ store: storeOfServer, ...reply, now }),
    loopRuns: runs,
  });
  return { store: storeOfServer, money: moneyOfServer, loopRuns: runs, replies: repliesOfServer };
}

/** The quiet hours of these tests last all day, so the schedule tells nothing and sends nowhere. */
const SILENT: ScheduleParts['telling'] = {
  devices: {
    settings: async () => ({
      publicKey: '',
      hideWords: false,
      devicesOn: 0,
      quietHours: { from: '00:00', to: '24:00' },
    }),
    listOn: async () => [],
    stop: async () => {},
  },
  sender: { send: () => Promise.reject(new Error('Nothing is sent in this test')) },
  views: { one: () => Promise.reject(new Error('Nothing is told in this test')) },
  publicAddress: 'https://gengar.example.com',
};

type ScheduleParts = Parameters<typeof createLoopSchedule>[0];

function createSchedule(changes: Partial<ScheduleParts> = {}) {
  return createLoopSchedule({
    pool,
    loopRuns,
    replies,
    startReply: replies.start,
    sessionFiles: createSessionFiles({ store, configDirectory: folder }),
    now: () => clock,
    telling: SILENT,
    ...changes,
  });
}

const tick = (changes?: Partial<ScheduleParts>) => createSchedule(changes).tick();

async function addLoop(changes: Record<string, unknown> = {}): Promise<string> {
  const loop = {
    name: 'Free disk space',
    task: 'Look at each disk',
    when_kind: 'self',
    last_day: '2099-01-31',
    next_run_at: NOW,
    made_at: NOW,
    ...changes,
  };
  const places = Object.keys(loop).map((_, index) => `$${index + 1}`);
  const { rows } = await pool.query(
    `insert into loops (${Object.keys(loop).join()}) values (${places.join()}) returning id`,
    Object.values(loop),
  );
  return rows[0].id;
}

const changeLoop = (loopId: string, column: string, value: unknown) =>
  pool.query(`update loops set ${column} = $2 where id = $1`, [loopId, value]);

async function readLoop(loopId: string) {
  return (await pool.query('select * from loops where id = $1', [loopId])).rows[0];
}

/** The oldest first. */
async function readRuns(loopId: string) {
  const { rows } = await pool.query('select * from loop_runs where loop_id = $1 order by id', [
    loopId,
  ]);
  return rows;
}

async function readReply(chatId: string) {
  const { rows } = await pool.query(
    "select * from messages where chat_id = $1 and role = 'assistant' order by id desc limit 1",
    [chatId],
  );
  return rows[0];
}

const isInState = (loopId: string, state: string) =>
  expect.poll(async () => (await readRuns(loopId)).at(-1)?.state).toBe(state);

/** Starts a run of the loop whose reply plays this turn. */
async function startRun(loopId: string, turn?: Turn) {
  if (turn) turns.push(turn);
  expect(await loopRuns.start(loopId, replies.start)).toEqual({ started: expect.any(String) });
  return (await readRuns(loopId)).at(-1);
}

async function runOnce(loopId: string, turn?: Turn) {
  await startRun(loopId, turn);
  await isInState(loopId, 'ended');
}

/** The reply is stored, but the run does not learn of it and ends as failed. */
async function startWithLostAnswer(loopId: string) {
  await loopRuns.start(loopId, async ({ model: name = 'haiku', effort = 'medium', ...message }) => {
    await store.startReply({ ...message, model: name, effort });
    throw new Error('The answer was lost');
  });
}

/** The cost of another run of the loop. */
async function spend(loopId: string, costUsd: number) {
  const chat = await pool.query('insert into chats (loop_id) values ($1) returning id', [loopId]);
  await pool.query(
    `insert into messages (chat_id, role, status, cost_usd, finished_at)
     values ($1, 'assistant', 'done', $2, now())`,
    [chat.rows[0].id, costUsd],
  );
}

/** As if the loop was deleted so long ago on the clock of the database. */
const deleteLoopAgo = (loopId: string, age: string) =>
  pool.query('update loops set deleted_at = now() - $2::interval where id = $1', [loopId, age]);

const chatsOf = async (loopId: string) =>
  (await pool.query('select id from chats where loop_id = $1 order by id', [loopId])).rows;

const loggedLines = () => logged.mock.calls.map(([line]) => line);

databaseTest('the last second of the last day', async () => {
  const later = new Date('2027-02-10T00:00:00Z');
  const loop = { last_day: '2027-01-31', next_run_at: later };
  const inKolkata = await addLoop(loop);
  const paused = await addLoop({ ...loop, paused_at: NOW, pause_reason: 'owner' });
  const inNewYork = await addLoop({ ...loop, time_zone: 'America/New_York' });
  const deleted = await addLoop({ ...loop, deleted_at: NOW });

  clock = new Date('2027-01-31T23:59:59.999+05:30');
  await tick();
  for (const loopId of [inKolkata, paused, inNewYork, deleted]) {
    expect(await readLoop(loopId)).toMatchObject({ ended_at: null, tell_kind: null });
  }

  clock = new Date('2027-02-01T00:00:00+05:30');
  await tick();
  for (const loopId of [inKolkata, paused]) {
    expect(await readLoop(loopId)).toMatchObject({
      ended_at: clock,
      tell_kind: 'ended',
      tell_run_id: null,
      told_at: null,
    });
  }
  for (const loopId of [inNewYork, deleted]) {
    expect(await readLoop(loopId)).toMatchObject({ ended_at: null, tell_kind: null });
  }

  clock = new Date('2027-02-01T00:00:00-05:00');
  await tick();
  expect((await readLoop(inNewYork)).ended_at).toEqual(clock);
  // It is ended once.
  expect((await readLoop(inKolkata)).ended_at).toEqual(new Date('2027-02-01T00:00:00+05:30'));
});

databaseTest('a limit that gave way untold to the end does not count as told', async () => {
  const limit = { last_day: '2020-01-31', tell_kind: 'limit', limit_told_for: '2020-01-01' };
  const untold = await addLoop(limit);
  const told = await addLoop({ ...limit, told_at: NOW });
  await tick();
  expect(await readLoop(untold)).toMatchObject({ tell_kind: 'ended', limit_told_for: null });
  expect((await readLoop(told)).limit_told_for).not.toBeNull();
});

databaseTest('a due loop past its last day starts no run', async () => {
  const loopId = await addLoop({ last_day: '2020-01-31' });
  await tick();
  expect(await readRuns(loopId)).toEqual([]);
});

databaseTest('the end of a loop closes its waiting run', async () => {
  const waiting = await addLoop();
  await startRun(waiting, asking);
  await isInState(waiting, 'waiting');
  const running = await addLoop();
  await startRun(running, holding);
  await pool.query("update loops set last_day = '2020-01-31'");
  await tick();
  expect(await readRuns(waiting)).toMatchObject([{ state: 'ended', result: 'closed' }]);
  // One that runs goes to its end.
  expect(await readRuns(running)).toMatchObject([{ state: 'running' }]);
  expect((await readLoop(running)).ended_at).toEqual(NOW);
});

databaseTest('a run that the delete of its loop left open is ended by the tick', async () => {
  const waiting = await addLoop();
  await startRun(waiting, asking);
  await isInState(waiting, 'waiting');
  const running = await addLoop();
  await startRun(running, holding);
  await pool.query('update loops set deleted_at = now()');
  await tick();
  expect(await readRuns(waiting)).toMatchObject([{ state: 'ended', result: 'closed' }]);
  expect(await readRuns(running)).toMatchObject([{ state: 'ended', result: 'stopped' }]);
});

databaseTest('one at a time', async () => {
  const younger = await addLoop({ next_run_at: minutesAfter(NOW, -1) });
  const oldest = await addLoop({ next_run_at: minutesAfter(NOW, -2) });
  const comesLater = await addLoop({ next_run_at: minutesAfter(NOW, 1) });
  turns.push(holding);
  await tick();
  expect(await readRuns(oldest)).toMatchObject([{ state: 'running' }]);
  await tick();
  expect(await readRuns(younger)).toEqual([]);

  const [run] = await readRuns(oldest);
  await replies.stop((await readReply(run.chat_id)).id);
  await tick();
  await isInState(younger, 'ended');
  await tick();
  expect(await readRuns(younger)).toHaveLength(1);
  expect(await readRuns(oldest)).toHaveLength(1);
  expect(await readRuns(comesLater)).toEqual([]);
});

databaseTest('a tick starts one run, also when that fails at once', async () => {
  const loopIds = [await addLoop(), await addLoop()];
  const startReply = () => Promise.reject(new Error('The database is gone'));
  await tick({ startReply });
  expect(await readRuns(loopIds[0] ?? '')).toMatchObject([{ result: 'failed' }]);
  expect(await readRuns(loopIds[1] ?? '')).toEqual([]);
});

databaseTest('ten minutes', async () => {
  const loopId = await addLoop();
  const other = await addLoop();
  const { chat_id: chatId } = await startRun(loopId, holding);
  const beganAgo = (age: string) =>
    pool.query('update messages set created_at = now() - $1::interval', [age]);
  await beganAgo('9 minutes 50 seconds');
  await tick();
  expect((await readReply(chatId)).status).toBe('running');
  await beganAgo('10 minutes');
  await tick();
  expect((await readReply(chatId)).status).toBe('stopped');
  expect(await readRuns(loopId)).toMatchObject([{ state: 'ended', result: 'failed' }]);
  // The same tick goes on with what is due.
  await isInState(other, 'ended');
});

databaseTest('a reply of a chat is not stopped after ten minutes', async () => {
  const chatId = await store.createChat();
  turns.push(holding);
  await replies.start({ chatId, text: 'Hello', sendId: randomUUID() });
  await pool.query("update messages set created_at = now() - interval '1 hour'");
  await tick();
  expect((await readReply(chatId)).status).toBe('running');
});

databaseTest('a loop at its limit holds up no other', async () => {
  const atLimit = await addLoop({ next_run_at: minutesAfter(NOW, -60) });
  await spend(atLimit, 5);
  const other = await addLoop();
  await tick();
  await isInState(other, 'ended');
  expect(await readRuns(atLimit)).toEqual([]);
  expect(await readLoop(atLimit)).toMatchObject({
    next_run_at: minutesAfter(NOW, -60),
    tell_kind: 'limit',
  });
});

databaseTest('a waiting loop holds up no other', async () => {
  const waiting = await addLoop();
  await startRun(waiting, asking);
  await isInState(waiting, 'waiting');
  await changeLoop(waiting, 'next_run_at', minutesAfter(NOW, -60));
  const other = await addLoop();
  const start = vi.fn(loopRuns.start);
  await tick({ loopRuns: { ...loopRuns, start } });
  await isInState(other, 'ended');
  expect(await readRuns(waiting)).toMatchObject([{ state: 'waiting' }]);
  expect(start.mock.calls.map(([loopId]) => loopId)).toEqual([other]);
});

databaseTest('a stale list starts nothing twice', async () => {
  const loopId = await addLoop({ when_kind: 'interval', interval_minutes: 15 });
  const start: LoopRuns['start'] = async (...input) => {
    // Another start comes between the read of the list and this one.
    await runOnce(loopId);
    return loopRuns.start(...input);
  };
  await tick({ loopRuns: { ...loopRuns, start } });
  expect(await readRuns(loopId)).toHaveLength(1);
});

databaseTest('a reply left running by an ended run is ended by the tick', async () => {
  const loopId = await addLoop();
  await startWithLostAnswer(loopId);
  const [run] = await readRuns(loopId);
  expect(run).toMatchObject({ state: 'ended', result: 'failed' });
  expect((await readReply(run.chat_id)).status).toBe('running');
  await tick();
  expect((await readReply(run.chat_id)).status).toBe('failed');
  expect(await readRuns(loopId)).toEqual([run]);
  // Each reply that ends without a result of the agent counts one cent.
  expect(await money.monthOf(loopId)).toBe(0.01);
});

databaseTest('a lost end is ended by the tick', async () => {
  let failingSaves = 2;
  ({ loopRuns, replies } = createServerOn(pool, async (input) => {
    failingSaves -= 1;
    if (failingSaves >= 0) throw new Error('The database is gone');
    return store.finishReply(input);
  }));
  const loopId = await addLoop();
  const other = await addLoop({ next_run_at: minutesAfter(NOW, 1) });
  const { chat_id: chatId } = await startRun(loopId);
  await expect.poll(loggedLines).toHaveLength(2);
  expect(await readRuns(loopId)).toMatchObject([{ state: 'running', reserved_usd: '5' }]);

  clock = minutesAfter(NOW, 1);
  await tick();
  expect(await readRuns(loopId)).toMatchObject([{ result: 'nothing', reserved_usd: null }]);
  expect(await readReply(chatId)).toMatchObject({ status: 'done', cost_usd: '0.5' });
  await isInState(other, 'ended');
});

databaseTest('a run whose settle failed is settled by the tick', async () => {
  const settle = vi.fn(loopRuns.settle).mockRejectedValueOnce(new Error('The database is gone'));
  const loopId = await addLoop();
  const repliesOfServer = createReplies({ store, model, loopRuns: { ...loopRuns, settle } });
  // The start settles too, and that one works, but the reply has not ended by then.
  const end = Promise.withResolvers<void>();
  turns.push(async () => {
    await end.promise;
    return doneEnd();
  });
  await loopRuns.start(loopId, repliesOfServer.start);
  end.resolve();
  await expect.poll(loggedLines).toEqual(['A run of a loop could not be settled (Error)']);
  expect(await readRuns(loopId)).toMatchObject([{ state: 'running' }]);
  await tick({ replies: repliesOfServer });
  expect(await readRuns(loopId)).toMatchObject([{ state: 'ended', result: 'no_result' }]);
});

databaseTest('gone after 7 days', async () => {
  const loopId = await addLoop();
  await runOnce(loopId);
  const kept = await addLoop();
  await runOnce(kept);
  const fileOf = async (loop: string) => {
    const { rows } = await pool.query(
      `select chat_sessions.session_id as id from chat_sessions join chats on chats.id = chat_id
       where loop_id = $1`,
      [loop],
    );
    return `${rows[0].id}.jsonl`;
  };
  const files = [await fileOf(loopId), await fileOf(kept)];
  await mkdir(join(folder, 'projects'));
  for (const file of files) await writeFile(join(folder, 'projects', file), 'A session');

  const withoutRuns = await addLoop();
  for (const loop of [loopId, withoutRuns]) await deleteLoopAgo(loop, '6 days 23:59:50');
  // The days are those of the database, whatever the clock of the server says.
  clock = minutesAfter(NOW, 30 * 24 * 60);
  await pool.query("update loops set next_run_at = '2099-01-01'");
  await tick();
  expect(await readRuns(loopId)).toHaveLength(1);
  expect(await readLoop(withoutRuns)).toBeDefined();
  expect(loggedLines()).toEqual([]);

  clock = NOW;
  await deleteLoopAgo(loopId, '7 days');
  await tick();
  expect(await readLoop(loopId)).toBeUndefined();
  expect(await chatsOf(loopId)).toEqual([]);
  expect(await readRuns(loopId)).toEqual([]);
  expect(await readdir(join(folder, 'projects'))).toEqual([files[1]]);
  expect(await readRuns(kept)).toHaveLength(1);
  // What it cost still counts for all loops.
  expect(await money.monthOfAll()).toBe(1);
});

databaseTest('stopped after the first of three chats', async () => {
  const loopId = await addLoop();
  for (let run = 0; run < 3; run += 1) await runOnce(loopId);
  const chats = await chatsOf(loopId);
  await deleteLoopAgo(loopId, '8 days');

  let stopped: Promise<void> | undefined;
  const schedule = createSchedule({
    replies: {
      ...replies,
      async deleteChat(chatId) {
        await replies.deleteChat(chatId);
        stopped = schedule.stop();
      },
    },
  });
  await schedule.tick();
  await stopped;
  expect(await chatsOf(loopId)).toEqual(chats.slice(1));
  expect(await readLoop(loopId)).toBeDefined();

  await tick();
  expect(await chatsOf(loopId)).toEqual([]);
  expect(await readLoop(loopId)).toBeUndefined();
});

databaseTest('a chat with a reply left running is removed', async () => {
  const loopId = await addLoop();
  await startWithLostAnswer(loopId);
  await deleteLoopAgo(loopId, '7 days');
  // The look at the replies fails, so that only the removal is left to end it.
  const endLeftoverReply = () => Promise.reject(new Error('The database is gone'));
  await tick({ replies: { ...replies, endLeftoverReply } });
  expect(await readLoop(loopId)).toBeUndefined();
});

databaseTest('a chat that cannot be removed holds up no other loop', async () => {
  const stuck = await addLoop();
  await runOnce(stuck);
  const [stuckChat] = await chatsOf(stuck);
  const other = await addLoop();
  await runOnce(other);
  await pool.query("update loops set deleted_at = now() - interval '7 days'");
  const due = await addLoop();
  const deleteChat: Replies['deleteChat'] = (chatId) =>
    chatId === stuckChat.id
      ? Promise.reject(new Error('Look at each disk'))
      : replies.deleteChat(chatId);
  await tick({ replies: { ...replies, deleteChat } });
  expect(await readLoop(stuck)).toBeDefined();
  expect(await readLoop(other)).toBeUndefined();
  await isInState(due, 'ended');
  expect(loggedLines()).toEqual(['The chat of a run could not be removed (Error)']);
});

databaseTest('a loop with many runs is removed in parts', async () => {
  const loopId = await addLoop();
  await pool.query('insert into chats (loop_id) select $1 from generate_series(1, 51)', [loopId]);
  await deleteLoopAgo(loopId, '7 days');
  await tick();
  expect(await chatsOf(loopId)).toHaveLength(1);
  await tick();
  expect(await readLoop(loopId)).toBeUndefined();
});

databaseTest('once after downtime', async () => {
  const loopId = await addLoop({
    when_kind: 'interval',
    interval_minutes: 15,
    next_run_at: minutesAfter(NOW, -40 * 15),
  });
  await tick();
  await isInState(loopId, 'ended');
  await tick();
  expect(await readRuns(loopId)).toHaveLength(1);
  expect((await readLoop(loopId)).next_run_at).toEqual(minutesAfter(NOW, 15));
});

databaseTest('two ticks at once', MANY_ROUNDS, async () => {
  const { rows } = await pool.query('select current_schema() as schema');
  const otherPool = new Pool({
    connectionString: url,
    options: `-c search_path=${rows[0].schema}`,
  });
  const other = createServerOn(otherPool);
  closings.push(async () => {
    await other.replies.stopAll();
    await otherPool.end();
  });
  const schedules = [
    createSchedule(),
    createSchedule({
      pool: otherPool,
      loopRuns: other.loopRuns,
      replies: other.replies,
      startReply: other.replies.start,
    }),
  ];
  replyCostUsd = 0.001;
  const loopIds: string[] = [];
  for (let made = 0; made < 3; made += 1) {
    loopIds.push(
      await addLoop({ when_kind: 'interval', interval_minutes: 15, month_limit_usd: 50 }),
    );
  }
  for (let round = 1; round <= 100; round += 1) {
    await pool.query('update loops set next_run_at = $1, paused_at = null, pause_reason = null', [
      NOW,
    ]);
    // Each tick starts one at most, and none while it sees another under way.
    await expect
      .poll(async () => {
        await Promise.all(schedules.map((schedule) => schedule.tick()));
        const due = await pool.query('select id from loops where next_run_at <= $1', [NOW]);
        return due.rows;
      })
      .toEqual([]);
    for (const loopId of loopIds) expect(await readRuns(loopId)).toHaveLength(round);
  }
  expect(loggedLines().filter((line) => line.includes('40P01'))).toEqual([]);
});

databaseTest('a failed tick', async () => {
  const loopId = await addLoop();
  const failure = Object.assign(new Error('Look at each disk'), { code: '57P01' });
  vi.spyOn(pool, 'query').mockImplementation(() => Promise.reject(failure));
  const schedule = createSchedule();
  await schedule.tick();
  vi.mocked(pool.query).mockRestore();
  expect(loggedLines()).toEqual(['The schedule of the loops failed (57P01)']);
  expect(await readRuns(loopId)).toEqual([]);
  await schedule.tick();
  await isInState(loopId, 'ended');
});

databaseTest('a reserve that throws leaves the loop due', async () => {
  const broken = await addLoop({ next_run_at: minutesAfter(NOW, -60) });
  const other = await addLoop();
  const { reserveFor } = money;
  vi.spyOn(money, 'reserveFor').mockImplementation((client, loopId) =>
    loopId === broken
      ? Promise.reject(new Error('The sum 4.9312 is wrong'))
      : reserveFor(client, loopId),
  );
  await tick();
  await isInState(other, 'ended');
  expect(await readRuns(broken)).toEqual([]);
  expect((await readLoop(broken)).next_run_at).toEqual(minutesAfter(NOW, -60));
  expect(loggedLines()).toEqual(['A run of a loop could not be claimed (Error)']);
});

databaseTest('a start whose commit had no answer lets no second run start', async () => {
  const first = await addLoop({ next_run_at: minutesAfter(NOW, -60) });
  const other = await addLoop();
  const start: LoopRuns['start'] = async (...input) => {
    turns.push(holding);
    await loopRuns.start(...input);
    throw new Error('The answer was lost');
  };
  await tick({ loopRuns: { ...loopRuns, start } });
  expect(await readRuns(first)).toMatchObject([{ state: 'running' }]);
  expect(await readRuns(other)).toEqual([]);
});

/** Imports `main.ts`, which starts the server on the database of this test. */
async function startServer(environment: Record<string, string>): Promise<FastifyInstance> {
  for (const name of ['warn', 'log'] as const) vi.spyOn(console, name).mockImplementation(() => {});
  const { rows } = await pool.query('select current_schema() as schema');
  const databaseUrl = new URL(url ?? '');
  databaseUrl.searchParams.set('options', `-c search_path=${rows[0].schema}`);
  const placeholder = createServer().listen(0, '127.0.0.1');
  await once(placeholder, 'listening');
  const { port } = placeholder.address() as AddressInfo;
  placeholder.close();
  await once(placeholder, 'close');
  vi.stubEnv('GENGAR_DATABASE_URL', databaseUrl.href);
  vi.stubEnv('GENGAR_PORT', String(port));
  for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
  vi.resetModules();
  server.app = undefined;
  await import('./main.ts');
  const { app } = server as { app?: FastifyInstance };
  if (app === undefined) throw new Error('The server did not start');
  closings.push(() => app.close());
  return app;
}

databaseTest('wired as main does', WHOLE_SERVER, async () => {
  // The server stopped between the claim of a run and its reply.
  const cut = await addLoop({ when_kind: 'times', repeat: 'day', time_of_day: '09:00' });
  void loopRuns.start(cut, () => new Promise(() => {}));
  await isInState(cut, 'running');
  const waiting = await addLoop();
  await startRun(waiting, asking);
  await isInState(waiting, 'waiting');
  const setTimer = vi.spyOn(globalThis, 'setInterval');
  const clearTimer = vi.spyOn(globalThis, 'clearInterval');
  const app = await startServer({ GENGAR_DEV_NO_LOGIN: '1' });
  expect(agentSdk.isLoaded).toBe(false);
  await expect
    .poll(async () => (await readRuns(cut)).map(({ result }) => result))
    .toEqual(['server_stopped', 'no_result']);
  expect(server.calls).toMatchObject([
    { loopRun: { budgetUsd: 5, onFinish: expect.any(Function) } },
  ]);

  const { rows } = await pool.query("select id from commands where status = 'waiting'");
  const denied = await app.inject({
    method: 'POST',
    url: `/api/commands/${rows[0].id}/decision`,
    headers: { origin: 'http://localhost' },
    payload: { decision: 'deny' },
  });
  expect(denied.statusCode).toBeLessThan(300);
  expect(await readRuns(waiting)).toMatchObject([{ result: 'denied' }]);

  // Else a tick would come after the pool has ended.
  await app.close();
  const ticking = setTimer.mock.results.filter(
    (_, index) => setTimer.mock.calls[index]?.[1] === TICK_PAUSE,
  );
  expect(ticking).toHaveLength(2);
  for (const { value } of ticking) expect(clearTimer).toHaveBeenCalledWith(value);
  expect(loggedLines()).toEqual([]);
});

databaseTest('the agent of main has the tools of a run', WHOLE_SERVER, async () => {
  const loopId = await addLoop();
  const access = {
    GENGAR_PUBLIC_URL: 'https://gengar.example.com',
    GENGAR_ACCESS_TEAM_URL: 'https://example.cloudflareaccess.com',
    GENGAR_ACCESS_AUDIENCE: 'audience',
    GENGAR_ALLOWED_EMAIL: 'owner@example.com',
    GENGAR_CONFIG_DIRECTORY: join(folder, 'config'),
  };
  await mkdir(access.GENGAR_CONFIG_DIRECTORY);
  await startServer(access);
  expect(agentSdk.isLoaded).toBe(true);
  const given = server.settings?.loopRuns;
  expect(given?.instructions).toBe(LOOP_RUN_INSTRUCTIONS);
  expect(given?.finish.toolNames).toEqual(['mcp__run__finish']);
  expect(given?.finish.server(async () => {})).toMatchObject({ name: 'run' });
  expect(given?.memory.toolNames).toEqual(['mcp__memory__search']);
  const origin = { chatId: '1', replyId: '1', sessionId: randomUUID() };
  expect(given?.memory.server(origin)).toMatchObject({ name: 'memory' });
  // Without a key no model is called, as for a message of the owner.
  await isInState(loopId, 'ended');
  expect(await readRuns(loopId)).toMatchObject([{ result: 'failed' }]);
  expect(server.calls).toEqual([]);
});

/** A database that is not there, and that finds nothing. */
function createFakePool(beforeAnswer = () => Promise.resolve()) {
  const query = vi.fn(async (_statement: string) => {
    await beforeAnswer();
    return { rows: [], rowCount: 0 };
  });
  const connect = vi.fn(async () => ({
    query,
    on: () => {},
    removeListener: () => {},
    release: () => {},
  }));
  return { fakePool: { connect, query } as unknown as Pool, connect, query };
}

/** The schedule of a server without loops. */
function scheduleOnFake(fakePool: Pool) {
  const noAct = () => Promise.reject(new Error('There is no loop in this test'));
  return createLoopSchedule({
    pool: fakePool,
    loopRuns: { start: noAct, settle: noAct, endWithLoop: noAct },
    replies: { stop: noAct, endLeftoverReply: noAct, deleteChat: noAct },
    startReply: noAct,
    sessionFiles: { removeLeft: noAct },
    now: () => clock,
    telling: SILENT,
  });
}

test('a start ticks at once and every 15 seconds until the stop', async () => {
  vi.useFakeTimers();
  const { fakePool, query } = createFakePool();
  const schedule = scheduleOnFake(fakePool);
  schedule.start();
  await vi.advanceTimersByTimeAsync(0);
  const ofOneTick = query.mock.calls.length;
  expect(ofOneTick).toBeGreaterThan(0);
  await vi.advanceTimersByTimeAsync(TICK_PAUSE - 1);
  expect(query).toHaveBeenCalledTimes(ofOneTick);
  await vi.advanceTimersByTimeAsync(1);
  expect(query).toHaveBeenCalledTimes(2 * ofOneTick);
  await schedule.stop();
  expect(vi.getTimerCount()).toBe(0);
  expect(logged).not.toHaveBeenCalled();
});

test('unreferenced', async () => {
  vi.useFakeTimers();
  const setTimer = vi.spyOn(globalThis, 'setInterval');
  const schedule = scheduleOnFake(createFakePool().fakePool);
  schedule.start();
  expect(setTimer).toHaveBeenCalledOnce();
  expect(setTimer.mock.results[0]?.value.hasRef()).toBe(false);
  await schedule.stop();
});

test('no tick beside a tick', async () => {
  vi.useFakeTimers();
  const slow = Promise.withResolvers<void>();
  const { fakePool, query } = createFakePool(() => slow.promise);
  const schedule = scheduleOnFake(fakePool);
  schedule.start();
  await vi.advanceTimersByTimeAsync(3 * TICK_PAUSE);
  expect(query).toHaveBeenCalledOnce();
  slow.resolve();
  await vi.advanceTimersByTimeAsync(0);
  const ofOneTick = query.mock.calls.length;
  await vi.advanceTimersByTimeAsync(TICK_PAUSE);
  expect(query).toHaveBeenCalledTimes(2 * ofOneTick);
  await schedule.stop();
});

test('stop waits', async () => {
  vi.useFakeTimers();
  const slow = Promise.withResolvers<void>();
  const schedule = scheduleOnFake(createFakePool(() => slow.promise).fakePool);
  schedule.start();
  let isStopped = false;
  const stopping = schedule.stop().then(() => {
    isStopped = true;
  });
  await vi.advanceTimersByTimeAsync(2 * TICK_PAUSE);
  expect(isStopped).toBe(false);
  slow.resolve();
  await stopping;
});

databaseTest('a stop during a tick lets it start nothing more', async () => {
  const loopId = await addLoop();
  const schedule = createSchedule();
  const ticked = schedule.tick();
  await schedule.stop();
  await ticked;
  expect(await readRuns(loopId)).toEqual([]);
});

databaseTest('a loop that is set again just before its removal stays', async () => {
  const loopId = await addLoop();
  await runOnce(loopId);
  await deleteLoopAgo(loopId, '7 days');
  const deleteChat: Replies['deleteChat'] = async (chatId) => {
    await replies.deleteChat(chatId);
    await changeLoop(loopId, 'deleted_at', null);
  };
  await changeLoop(loopId, 'next_run_at', minutesAfter(NOW, 60));
  await tick({ replies: { ...replies, deleteChat } });
  expect(await readLoop(loopId)).toBeDefined();
});

databaseTest('a loop that the page made and paused is left alone', async () => {
  const loops = createLoops({ pool, now: () => clock, creditSizeUsd: CREDIT.sizeUsd });
  const made = await loops.make({
    name: 'Free disk space',
    task: 'Look at each disk',
    when: { kind: 'self' },
    model: 'haiku',
    monthLimitUsd: 5,
    lastDay: minutesAfter(NOW, 30 * 24 * 60)
      .toISOString()
      .slice(0, 10),
  });
  if (!('loop' in made)) throw new Error(made.sentence);
  await loops.pause(made.loop.id);
  await tick();
  expect(await readRuns(made.loop.id)).toEqual([]);
  await loops.resume(made.loop.id);
  await tick();
  await isInState(made.loop.id, 'ended');
});
