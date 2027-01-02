import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { type AddressInfo, createServer } from 'node:net';
import { inspect } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterEach, beforeEach, expect, type MockInstance, test, vi } from 'vitest';
import { createCommandGate } from './command-gate.ts';
import { createLoopMoney } from './loop-money.ts';
import { createLoopRuns } from './loop-runs.ts';
import { createLoopSchedule } from './loop-schedule.ts';
import { createLoopViews } from './loop-views.ts';
import { createLoops } from './loops.ts';
import { applyMigrations } from './migrate.ts';
import { type Model, type ModelCall, type ModelEnd, RUN_LIMIT_REACHED } from './model.ts';
import { createPushDevices, type PushDevices } from './push-devices.ts';
import type { PushMode } from './push-endpoint.ts';
import { createPushKey, type PushKey } from './push-key.ts';
import { createPushSender, type PushSender } from './push-sender.ts';
import { createReminderSchedule } from './reminder-schedule.ts';
import { createReminders } from './reminders.ts';
import { createReplies } from './replies.ts';
import {
  createStandInDevice,
  createStandInPushService,
  type StandInDevice,
  type StandInPushService,
} from './stand-in-push-service.ts';
import { createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

/** What `main.ts` made when it was imported. */
const server = vi.hoisted((): { app?: FastifyInstance } => ({}));
vi.mock('./app.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./app.ts')>();
  const buildApp: typeof original.buildApp = (...input) => {
    server.app = original.buildApp(...input);
    return server.app;
  };
  return { ...original, buildApp };
});
// The page is not built when the tests run on CI.
vi.mock('./page.ts', () => ({ addPage: () => {} }));

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const ADDRESS = 'https://gengar.example.com';
const CREDIT = { sizeUsd: 200, cycleDay: 1 };
const WORDS = 'Disk C is nearly full';
const COMMAND = 'rm old.txt';

const kolkata = (dayAndTime: string) => new Date(`${dayAndTime}+05:30`);
const MORNING = kolkata('2027-01-01T10:20:00');
const AT_NIGHT = kolkata('2027-01-01T23:00:00');
const SEVEN = kolkata('2027-01-02T07:00:00');
const NEXT_MONTH = kolkata('2027-02-02T10:20:00');
const LATER = new Date('2027-12-01T00:00:00Z');

// A wait for a lock takes longer beside other work.
vi.setConfig({ testTimeout: 20_000, expect: { poll: { timeout: 10_000, interval: 5 } } });
const MANY_ROUNDS = { timeout: 120_000 };
const WHOLE_SERVER = { timeout: 60_000 };

/** What the model does in one reply. */
type Turn = (call: ModelCall) => Promise<ModelEnd>;

let pool: Pool;
let dropSchema: () => Promise<void>;
let clock: Date;
let logs: MockInstance<typeof console.error>[];
let key: PushKey;
let service: StandInPushService;
let devices: Map<string, StandInDevice>;
let store: Store;
let turns: Turn[];
let gengar: ReturnType<typeof openServer>;
/** What a test opened itself, closed in the opposite order. */
let closings: (() => Promise<unknown>)[];

beforeEach(async () => {
  logs = (['log', 'info', 'warn', 'error'] as const).map((name) =>
    vi.spyOn(console, name).mockImplementation(() => {}),
  );
  clock = MORNING;
  turns = [];
  closings = [];
  devices = new Map();
  if (url === undefined) return;
  const schema = await createTestSchema(url);
  const { rows } = await schema.pool.query('select current_schema() as name');
  // With its own functions named last, Postgres takes `now()` from this schema. So every time that
  // the store writes is that of the played clock.
  pool = new Pool({ connectionString: url, options: `-c search_path=${rows[0].name},pg_catalog` });
  dropSchema = async () => {
    await pool.end();
    await schema.drop();
  };
  await pool.query('create table played_clock (at timestamptz not null)');
  await pool.query('insert into played_clock values ($1)', [clock]);
  await pool.query(
    "create function now() returns timestamptz language sql stable as 'select at from played_clock'",
  );
  await applyMigrations(pool);
  key = await createPushKey({ pool }).read();
  service = await createStandInPushService();
  store = createStore(pool);
  gengar = openServer();
  await turnOn('phone');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const close of closings.reverse()) await close();
  if (url !== undefined) {
    await gengar.replies.stopAll();
    await gengar.schedule.stop();
    await service.close();
    await dropSchema();
  }
  vi.restoreAllMocks();
});

const pushMode = (): PushMode => ({ name: 'development', pushService: service.url });

const endWith = (costUsd: number): ModelEnd => ({
  status: 'done',
  sessionId: randomUUID(),
  totals: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd },
});

const model: Model = {
  async *reply(call) {
    const turn = turns.shift();
    if (turn === undefined) throw new Error('No turn was given for this reply');
    // The run counts the call as one that ends it.
    yield { kind: 'tool_call_started', callId: 'end', name: 'mcp__run__finish', input: {} };
    const end = await turn(call);
    const status = end === NO_RESULT ? 'failed' : 'done';
    yield { kind: 'tool_call_finished', callId: 'end', status, result: 'Kept' };
    return end;
  },
};

const says =
  (say: string | undefined): Turn =>
  async ({ loopRun }) => {
    await loopRun?.onFinish({ say });
    return endWith(0.1);
  };
const NO_RESULT = endWith(0.1);
const fails: Turn = async () => ({ status: 'failed', error: 'The model could not reply' });
const isCut: Turn = async ({ loopRun }) => ({
  ...endWith(loopRun?.budgetUsd ?? 0),
  status: 'failed',
  error: RUN_LIMIT_REACHED,
  cutAt: 'budget',
});
/** Runs on until it is stopped. */
const holds: Turn = async ({ signal }) => {
  await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
  return { status: 'stopped' };
};
const asks: Turn = async ({ memoryOrigin }) => {
  await store.addWaitingCommand({
    chatId: memoryOrigin?.chatId ?? '',
    replyId: memoryOrigin?.replyId ?? '',
    callId: randomUUID(),
    input: { command: COMMAND },
    command: COMMAND,
    isSudo: false,
    protectedService: null,
    waitsBecause: 'delete',
    isCodeNoted: false,
  });
  return endWith(0.1);
};

type ServerParts = { database?: Pool; sender?: PushSender; credit?: typeof CREDIT };

/** The parts of one server in the order of `main.ts`. */
function openServer({ database = pool, sender, credit = CREDIT }: ServerParts = {}) {
  const now = () => clock;
  const serverStore = createStore(database);
  const pushDevices = createPushDevices({ pool: database, mode: pushMode(), now });
  const money = createLoopMoney({ pool: database, credit, now });
  const loopRuns = createLoopRuns({
    pool: database,
    money,
    store: serverStore,
    credit,
    stopReply: (replyId) => replies.stop(replyId),
    now,
  });
  const replies: ReturnType<typeof createReplies> = createReplies({
    store: serverStore,
    model,
    commandGateFor: (reply) => createCommandGate({ store: serverStore, ...reply, now }),
    loopRuns,
    now,
  });
  const views = createLoopViews({ pool: database, credit, now });
  const pushSender =
    sender ?? createPushSender({ key, publicAddress: ADDRESS, mode: pushMode(), now });
  const openSchedule = (devicesOfSchedule: PushDevices = pushDevices) =>
    createLoopSchedule({
      pool: database,
      loopRuns,
      replies,
      startReply: replies.start,
      sessionFiles: { removeLeft: async () => {} },
      now,
      telling: { devices: devicesOfSchedule, sender: pushSender, views, publicAddress: ADDRESS },
    });
  const loops = createLoops({ pool: database, now, creditSizeUsd: credit.sizeUsd });
  const schedule = openSchedule();
  return {
    loops,
    loopRuns,
    replies,
    views,
    money,
    pushDevices,
    pushSender,
    openSchedule,
    schedule,
  };
}

async function turnOn(...names: string[]): Promise<void> {
  for (const name of names) {
    const device = createStandInDevice();
    const { p256dh, auth } = device;
    const endpoint = `${service.url}/${name}`;
    const refusal = await gengar.pushDevices.turnOn({ endpoint, p256dh, auth });
    if (refusal) throw new Error(refusal.sentence);
    devices.set(`/${name}`, device);
  }
}

async function setClock(at: Date): Promise<void> {
  clock = at;
  await pool.query('update played_clock set at = $1', [at]);
}

/** What the devices show for the requests since the last look. */
function takeShown() {
  return service.requests.splice(0).map(({ path, body }) => {
    const text = devices.get(path)?.open(body);
    if (text === undefined) throw new Error('No device has this address');
    return JSON.parse(text).notification;
  });
}

const errorLines = () => logs[3]?.mock.calls.map(([line]) => line);

/** A tick logs its error and does not throw it, so the log is asked. */
async function tick() {
  await gengar.schedule.tick();
  expect(errorLines()).toEqual([]);
  return takeShown();
}

const tickAt = async (at: Date) => {
  await setClock(at);
  return tick();
};

/** One whose time is far away, unless the test says otherwise. */
async function addLoop(changes: Record<string, unknown> = {}): Promise<string> {
  const loop = {
    name: 'Free disk space',
    task: 'Look at each disk',
    when_kind: 'interval',
    interval_minutes: 180,
    last_day: '2098-12-31',
    next_run_at: LATER,
    made_at: clock,
    ...changes,
  };
  const places = Object.keys(loop).map((_, index) => `$${index + 1}`);
  const { rows } = await pool.query(
    `insert into loops (${Object.keys(loop).join()}) values (${places.join()}) returning id`,
    Object.values(loop),
  );
  return rows[0].id;
}

async function readLoop(loopId: string) {
  return (await pool.query('select * from loops where id = $1', [loopId])).rows[0];
}

async function readRun(loopId: string) {
  const { rows } = await pool.query(
    'select * from loop_runs where loop_id = $1 order by id desc limit 1',
    [loopId],
  );
  return rows[0];
}

const isInState = (loopId: string, state: string) =>
  expect.poll(async () => (await readRun(loopId))?.state).toBe(state);

/** Plays one run of the loop until it is in this state, and gives its id. */
async function play(loopId: string, turn: Turn, state = 'ended'): Promise<string> {
  turns.push(turn);
  const { loopRuns, replies } = gengar;
  expect(await loopRuns.start(loopId, replies.start)).toEqual({ started: expect.any(String) });
  await isInState(loopId, state);
  // The next one is again up to the test.
  await pool.query('update loops set next_run_at = $2 where id = $1', [loopId, LATER]);
  return (await readRun(loopId)).id;
}

/** The cost of another run, or without a loop that of a chat. */
async function spend(loopId: string | null, costUsd: number): Promise<void> {
  const chat = await pool.query('insert into chats (loop_id) values ($1) returning id', [loopId]);
  await pool.query(
    `insert into messages (chat_id, role, status, cost_usd, finished_at)
     values ($1, 'assistant', 'done', $2, $3)`,
    [chat.rows[0].id, costUsd, clock],
  );
}

async function denyAll(loopId: string): Promise<void> {
  const { chat_id: chatId } = await readRun(loopId);
  const { rows } = await pool.query(
    "select id from commands where chat_id = $1 and status = 'waiting'",
    [chatId],
  );
  for (const { id } of rows) {
    await gengar.loopRuns.deny({ commandId: id, chatId }, store.denyCommand);
  }
}

/** The loop as it is stored, with a last day that is still to come, for a change or a set again. */
async function readWish(loopId: string) {
  const loop = await gengar.views.one(loopId);
  if ('refused' in loop) throw new Error(loop.sentence);
  const { name, task, when, model: modelName, monthLimitUsd, version } = loop;
  return { name, task, when, model: modelName, monthLimitUsd, version, lastDay: '2027-12-31' };
}

async function raiseLimit(loopId: string): Promise<void> {
  const wish = { ...(await readWish(loopId)), monthLimitUsd: 6 };
  expect(await gengar.loops.change(loopId, wish)).toMatchObject({ monthLimitUsd: 6 });
}

databaseTest('said', async () => {
  await turnOn('laptop');
  const loopId = await addLoop();
  const runId = await play(loopId, says(WORDS));
  const shown = await tick();
  const notification = {
    title: 'Loop: Free disk space',
    body: WORDS,
    navigate: `${ADDRESS}/loops/${loopId}/${runId}`,
    tag: expect.any(String),
  };
  expect(shown).toEqual([notification, notification]);
  expect(await readLoop(loopId)).toMatchObject({ tell_kind: 'said', told_at: MORNING });

  // The owner has to read it to know.
  await play(loopId, async () => NO_RESULT);
  const next = await tick();
  expect(next[0]).toMatchObject({ body: 'Ended without a result. Read the run.' });
  // A newer one takes the place of the one before.
  expect(next[0].tag).toBe(shown[0].tag);
});

databaseTest('waits', async () => {
  const loopId = await addLoop();
  const runId = await play(loopId, asks, 'waiting');
  const shown = await tick();
  expect(shown).toMatchObject([
    { title: 'Loop waits: Free disk space', navigate: `${ADDRESS}/loops/${loopId}/${runId}` },
  ]);
  expect(JSON.stringify(shown)).not.toContain(COMMAND);
  expect(await tick()).toEqual([]);
});

databaseTest('never twice', async () => {
  const loopId = await addLoop();
  await play(loopId, says(WORDS));
  expect(await tick()).toHaveLength(1);
  for (const pause of [15 * SECOND, 10 * MINUTE, 24 * 60 * MINUTE]) {
    expect(await tickAt(new Date(MORNING.getTime() + pause))).toEqual([]);
  }

  // A crash after the note: the request never leaves.
  await play(loopId, says(WORDS));
  const noted: unknown[] = [];
  const send = async () => {
    noted.push((await readLoop(loopId)).told_at);
    throw new Error(WORDS);
  };
  await openServer({ sender: { send } }).schedule.tick();
  expect(noted).toEqual([clock]);
  expect(errorLines()).toEqual(['A notification of a loop was cut off (Error)']);
  logs[3]?.mockClear();
  expect(await tick()).toEqual([]);
});

databaseTest('never twice: two servers at once', MANY_ROUNDS, async () => {
  const otherPool = new Pool({ connectionString: url, options: pool.options.options });
  closings.push(() => otherPool.end());
  const schedules = [gengar.schedule, openServer({ database: otherPool }).schedule];
  const loopIds = [await addLoop(), await addLoop(), await addLoop()];
  for (let round = 0; round < 50; round += 1) {
    await pool.query("update loops set tell_kind = 'ended', told_at = null");
    await Promise.all(schedules.map((schedule) => schedule.tick()));
    const opened = takeShown().map(({ navigate }) => navigate);
    expect(opened.sort()).toEqual(loopIds.map((id) => `${ADDRESS}/loops/${id}`));
  }
  expect(errorLines()).toEqual([]);
});

databaseTest('what sends none', async () => {
  const quietLoop = await addLoop();
  await play(quietLoop, says(undefined));
  const failing = await addLoop();
  await play(failing, fails);
  await play(failing, fails);
  const stopped = await addLoop();
  await play(stopped, holds, 'running');
  const { chat_id: chatId } = await readRun(stopped);
  await gengar.loopRuns.stop(chatId, store.denyCommand);
  const paused = await addLoop();
  await gengar.loops.pause(paused);
  const denied = await addLoop();
  await play(denied, asks, 'waiting');
  await denyAll(denied);
  expect((await readRun(denied)).result).toBe('denied');
  expect(await tick()).toEqual([]);
  const { rows } = await pool.query('select tell_kind from loops where tell_kind is not null');
  expect(rows).toEqual([]);
});

databaseTest('without a device nothing waits for one', async () => {
  await gengar.pushDevices.turnOffAll();
  await play(await addLoop(), says(WORDS));
  expect(await tick()).toEqual([]);
  await turnOn('laptop');
  expect(await tick()).toEqual([]);
});

databaseTest('held until 07:00', async () => {
  await setClock(AT_NIGHT);
  const said = await addLoop({ name: 'Backup' });
  await play(said, says('It took 3 minutes'));
  const waiting = await addLoop({ name: 'Logs' });
  await play(waiting, asks, 'waiting');
  expect(await tick()).toEqual([]);
  await play(said, says('It took 4 minutes'));
  expect(await tickAt(kolkata('2027-01-02T06:59:59'))).toEqual([]);
  expect(await tickAt(SEVEN)).toMatchObject([
    { title: 'Loop: Backup', body: 'It took 4 minutes' },
    { title: 'Loop waits: Logs' },
  ]);
  expect(await tick()).toEqual([]);

  await play(said, says(WORDS));
  expect(await tickAt(kolkata('2027-01-02T22:00:00'))).toEqual([]);
  await gengar.pushDevices.setQuietHours(null);
  expect(await tick()).toMatchObject([{ body: WORDS }]);
});

databaseTest('read meanwhile', async () => {
  await setClock(AT_NIGHT);
  const { loops, views } = gengar;
  const read = await addLoop();
  await views.markRead(read, await play(read, says(WORDS)));
  const answered = await addLoop();
  await play(answered, asks, 'waiting');
  await denyAll(answered);
  const deleted = await addLoop();
  await play(deleted, says(WORDS));
  await loops.delete(deleted);
  const resumed = await addLoop();
  for (let run = 0; run < 3; run += 1) await play(resumed, fails);
  expect(await readLoop(resumed)).toMatchObject({ tell_kind: 'paused' });
  await loops.resume(resumed);
  await pool.query('update loops set next_run_at = $1', [LATER]);
  const setAgain = await addLoop({ last_day: '2026-12-31' });
  expect(await tick()).toEqual([]);
  expect(await readLoop(setAgain)).toMatchObject({ tell_kind: 'ended', told_at: null });
  const again = await loops.setAgain(setAgain, await readWish(setAgain));
  expect(again).not.toHaveProperty('refused');
  await pool.query('update loops set next_run_at = $1', [LATER]);
  expect(await tickAt(SEVEN)).toEqual([]);
});

databaseTest('a reminder still comes', async () => {
  const reminders = createReminders({ pool, now: () => clock });
  const wish = { words: 'Call the electrician', repeat: 'none' } as const;
  await reminders.make({ ...wish, day: '2027-01-01', timeOfDay: '23:00' });
  await setClock(AT_NIGHT);
  await play(await addLoop(), says(WORDS));
  const reminderSchedule = createReminderSchedule({
    pool,
    now: () => clock,
    devices: gengar.pushDevices,
    sender: gengar.pushSender,
    publicAddress: ADDRESS,
  });
  await Promise.all([reminderSchedule.tick(), gengar.schedule.tick()]);
  expect(takeShown()).toMatchObject([
    { title: 'Due Fri 1 Jan 2027, 23:00', body: 'Call the electrician' },
  ]);
});

/** Each of the three limits: how it is reached, how it is raised, and what is then said. */
const LIMITS: {
  limit: string;
  reach: (loopId: string) => Promise<unknown>;
  raise: (loopId: string) => Promise<unknown>;
  body: string;
}[] = [
  {
    limit: 'its own',
    reach: (loopId) => spend(loopId, 5),
    raise: raiseLimit,
    body: 'At its limit of $5.00. Goes on',
  },
  {
    limit: 'the limit for all',
    reach: async () => spend(await addLoop({ name: 'Backup', month_limit_usd: 50 }), 50),
    raise: () => gengar.money.setAllLimit(60),
    body: 'All loops are at their limit of $50.00. Goes on',
  },
  {
    limit: 'the credit',
    reach: () => spend(null, 200),
    async raise() {
      // The credit is a setting of the server, which reads it at its start.
      await gengar.schedule.stop();
      gengar = openServer({ credit: { ...CREDIT, sizeUsd: 300 } });
    },
    body: 'The month’s credit is used up. Goes on',
  },
];

databaseTest.each(LIMITS)('a limit once a month: $limit', async ({ reach, body }) => {
  const loopId = await addLoop({ next_run_at: MORNING });
  await reach(loopId);
  const [shown, ...more] = await tick();
  expect(more).toEqual([]);
  expect(shown).toMatchObject({
    title: 'Loop at its limit: Free disk space',
    body: `${body} Mon 1 Feb 2027.`,
    navigate: `${ADDRESS}/loops/${loopId}`,
  });
  expect(await gengar.views.one(loopId)).toMatchObject({ stateLine: shown.body });
  expect(await tick()).toEqual([]);
  expect(await tickAt(kolkata('2027-01-31T21:00:00'))).toEqual([]);

  await setClock(NEXT_MONTH);
  await reach(loopId);
  expect(await tick()).toMatchObject([{ body: `${body} Mon 1 Mar 2027.` }]);
  expect(await tick()).toEqual([]);
});

databaseTest('a limit once a month: a run cut off at it', async () => {
  const loopId = await addLoop();
  await play(loopId, isCut);
  const body = 'At its limit of $5.00. Goes on Mon 1 Feb 2027.';
  expect(await tick()).toMatchObject([{ body, navigate: `${ADDRESS}/loops/${loopId}` }]);
  await pool.query('update loops set next_run_at = $1', [MORNING]);
  expect(await tick()).toEqual([]);
});

databaseTest('no limit told for a reserve', async () => {
  // The first run holds all that is left for all loops.
  await pool.query('update loop_settings set all_limit_usd = 5');
  await play(await addLoop({ name: 'Backup' }), holds, 'running');
  const held = await addLoop();
  const { loopRuns, replies } = gengar;
  expect(await loopRuns.start(held, replies.start)).toEqual({ refused: 'busy' });
  expect(await tick()).toEqual([]);

  // Cut off at the little that a reply of a chat left, when no limit is reached.
  await gengar.replies.stopAll();
  await pool.query('update loop_settings set all_limit_usd = 50');
  const chatId = await store.createChat();
  await pool.query(
    `insert into messages (chat_id, role, status, cost_so_far_usd)
     values ($1, 'assistant', 'running', 199)`,
    [chatId],
  );
  gengar = openServer();
  await play(held, isCut);
  expect(await readLoop(held)).toMatchObject({ tell_kind: 'limit' });
  expect(await tick()).toEqual([]);
  expect(await readLoop(held)).toMatchObject({ tell_kind: null });
});

databaseTest.each(LIMITS)('a limit raised meanwhile sends none: $limit', async (limit) => {
  await setClock(AT_NIGHT);
  const loopId = await addLoop({ next_run_at: AT_NIGHT });
  await limit.reach(loopId);
  expect(await tick()).toEqual([]);
  expect(await readLoop(loopId)).toMatchObject({ tell_kind: 'limit', told_at: null });
  await limit.raise(loopId);
  await pool.query('update loops set next_run_at = $1', [LATER]);
  expect(await tickAt(SEVEN)).toEqual([]);
  expect(await readLoop(loopId)).toMatchObject({ tell_kind: null });

  // The owner was not told of it in this month, so the raised one is told once it is reached.
  await spend(loopId, 300);
  await pool.query('update loops set next_run_at = $1 where id = $2', [SEVEN, loopId]);
  expect(await tick()).toHaveLength(1);
  expect(await tick()).toEqual([]);
});

databaseTest('a limit that gave way to newer words is told when it is reached again', async () => {
  await setClock(AT_NIGHT);
  const loopId = await addLoop({ next_run_at: AT_NIGHT });
  await spend(loopId, 5);
  expect(await tick()).toEqual([]);
  expect(await readLoop(loopId)).toMatchObject({ tell_kind: 'limit' });
  await pool.query('update loops set next_run_at = $1', [LATER]);
  await raiseLimit(loopId);
  await play(loopId, says(WORDS));
  expect(await tickAt(SEVEN)).toMatchObject([{ body: WORDS }]);
  await spend(loopId, 1);
  await pool.query('update loops set next_run_at = $1', [SEVEN]);
  const body = 'At its limit of $6.00. Goes on Mon 1 Feb 2027.';
  expect(await tick()).toMatchObject([{ body }]);
  expect(await tick()).toEqual([]);
});

/** A run says words at night, and then the loop falls due at its own limit. */
async function sayUnderLimit() {
  await setClock(kolkata('2027-01-31T23:00:00'));
  const loopId = await addLoop();
  const runId = await play(loopId, says(WORDS));
  await spend(loopId, 5);
  await pool.query('update loops set next_run_at = $1', [clock]);
  expect(await tick()).toEqual([]);
  expect(await readLoop(loopId)).toMatchObject({ tell_kind: 'limit', tell_run_id: runId });
  await pool.query('update loops set next_run_at = $1', [LATER]);
  return { loopId, runId };
}

// At 05:30 the next month of the credit begins.
const STILL_JANUARY = kolkata('2027-02-01T05:00:00');
const IN_FEBRUARY = kolkata('2027-02-01T07:00:00');

databaseTest.each<[string, (loopId: string) => Promise<unknown>, Date]>([
  ['raised', raiseLimit, STILL_JANUARY],
  ['of a paused loop', (loopId) => gengar.loops.pause(loopId), STILL_JANUARY],
  ['of the month before', async () => {}, IN_FEBRUARY],
])('words under a limit that is gone: %s', async (_name, act, at) => {
  const { loopId, runId } = await sayUnderLimit();
  await act(loopId);
  await gengar.pushDevices.setQuietHours({ from: '22:00', to: '04:00' });
  const navigate = `${ADDRESS}/loops/${loopId}/${runId}`;
  expect(await tickAt(at)).toMatchObject([{ body: WORDS, navigate }]);
  expect(await tick()).toEqual([]);
  // The limit was not told, so the next one is.
  expect(await readLoop(loopId)).toMatchObject({ tell_kind: 'said', limit_told_for: null });
});

databaseTest('words under a limit: read meanwhile, they are not told', async () => {
  const gone = await sayUnderLimit();
  await gengar.views.markRead(gone.loopId, gone.runId);
  await raiseLimit(gone.loopId);
  await gengar.pushDevices.setQuietHours(null);
  expect(await tickAt(STILL_JANUARY)).toEqual([]);
  expect(await readLoop(gone.loopId)).toMatchObject({ tell_kind: null });
});

databaseTest('words under a limit: read, they do not silence one that holds', async () => {
  const { loopId, runId } = await sayUnderLimit();
  await gengar.views.markRead(loopId, runId);
  await gengar.pushDevices.setQuietHours(null);
  const body = 'At its limit of $5.00. Goes on Mon 1 Feb 2027.';
  expect(await tickAt(STILL_JANUARY)).toMatchObject([{ body }]);
});

databaseTest('words under a limit: told already, they are not told again', async () => {
  const loopId = await addLoop();
  await play(loopId, says(WORDS));
  expect(await tick()).toHaveLength(1);
  await setClock(AT_NIGHT);
  await spend(loopId, 5);
  await pool.query('update loops set next_run_at = $1', [AT_NIGHT]);
  await tick();
  await pool.query('update loops set next_run_at = $1', [LATER]);
  await raiseLimit(loopId);
  expect(await tickAt(SEVEN)).toEqual([]);
});

databaseTest('the limit of a loop that the owner paused is told after Resume', async () => {
  await setClock(AT_NIGHT);
  const loopId = await addLoop({ next_run_at: AT_NIGHT });
  await spend(loopId, 5);
  await tick();
  await gengar.loops.pause(loopId);
  expect(await tickAt(SEVEN)).toEqual([]);
  await gengar.loops.resume(loopId);
  const body = 'At its limit of $5.00. Goes on Mon 1 Feb 2027.';
  expect(await tick()).toMatchObject([{ body }]);
});

databaseTest('ended', async () => {
  const loopId = await addLoop({ last_day: '2027-01-01' });
  // The day ends at midnight, and the morning tells it.
  expect(await tickAt(kolkata('2027-01-02T00:00:00'))).toEqual([]);
  const notification = {
    title: 'Loop ended: Free disk space',
    body: 'Its last day was Fri 1 Jan 2027.',
    navigate: `${ADDRESS}/loops/${loopId}`,
  };
  expect(await tickAt(SEVEN)).toMatchObject([notification]);
  expect(await tick()).toEqual([]);

  // The last run of this one goes on over midnight, until its limit cuts it off.
  const cut = await addLoop({ last_day: '2027-01-02' });
  await setClock(kolkata('2027-01-02T23:59:00'));
  const end = Promise.withResolvers<void>();
  await play(cut, async (call) => end.promise.then(() => isCut(call)), 'running');
  expect(await tickAt(kolkata('2027-01-03T00:00:00'))).toEqual([]);
  end.resolve();
  await isInState(cut, 'ended');
  expect(await tickAt(kolkata('2027-01-03T07:00:00'))).toMatchObject([
    { title: 'Loop ended: Free disk space', body: 'Its last day was Sat 2 Jan 2027.' },
  ]);
});

databaseTest('ended, and told before its last run is cut off', async () => {
  await gengar.pushDevices.setQuietHours(null);
  const loopId = await addLoop({ last_day: '2027-01-01' });
  await setClock(kolkata('2027-01-01T23:59:00'));
  const end = Promise.withResolvers<void>();
  await play(loopId, async (call) => end.promise.then(() => isCut(call)), 'running');
  expect(await tickAt(kolkata('2027-01-02T00:00:00'))).toMatchObject([
    { title: 'Loop ended: Free disk space' },
  ]);
  end.resolve();
  await isInState(loopId, 'ended');
  expect(await tick()).toEqual([]);
});

databaseTest('the end of a loop that was never confirmed names no loop', async () => {
  await addLoop({
    last_day: '2026-12-31',
    paused_at: MORNING,
    pause_reason: 'other_text',
    made_beside_other_text: true,
  });
  // At the further try as well.
  const { endWait } = holdTries();
  service.answerNext({ status: 503 });
  const ticking = gengar.schedule.tick();
  await endWait();
  await ticking;
  const hidden = { title: 'A loop has ended', body: 'Open Gengar to see it.' };
  expect(takeShown()).toMatchObject([hidden, hidden]);
});

databaseTest('paused after failures', async () => {
  const loopId = await addLoop();
  for (let run = 0; run < 3; run += 1) {
    expect(await tick()).toEqual([]);
    await play(loopId, fails);
  }
  expect(await tick()).toMatchObject([
    {
      title: 'Loop paused: Free disk space',
      body: '3 runs in a row failed.',
      navigate: `${ADDRESS}/loops/${loopId}`,
    },
  ]);
  expect(await tick()).toEqual([]);
});

/** One loop for each of the five kinds. */
async function addOneOfEach(): Promise<void> {
  await play(await addLoop(), says(WORDS));
  await play(await addLoop(), asks, 'waiting');
  await play(await addLoop(), isCut);
  await addLoop({ last_day: '2026-12-31' });
  const failing = await addLoop();
  for (let run = 0; run < 3; run += 1) await play(failing, fails);
}

databaseTest('hidden words', async () => {
  await gengar.pushDevices.setHideWords(true);
  await addOneOfEach();
  const shown = await tick();
  expect(shown.map(({ title }) => title).sort()).toEqual([
    'A loop has ended',
    'A loop has something to say',
    'A loop is at its limit',
    'A loop is paused',
    'A loop waits for you',
  ]);
  for (const secret of ['disk', 'nearly', COMMAND]) {
    expect(JSON.stringify(shown).toLowerCase()).not.toContain(secret);
  }
});

databaseTest('nothing in the log', async () => {
  await addOneOfEach();
  service.answerNext(...Array.from({ length: 5 }, () => ({ status: 500 })));
  await gengar.schedule.tick();
  expect(takeShown()).toHaveLength(5);

  await pool.query('update loops set told_at = null');
  const send = () => Promise.reject(new Error(`${WORDS}: Free disk space`));
  await openServer({ sender: { send } }).schedule.tick();
  await pool.query('update loops set told_at = null');
  await pool.query('alter table loops add check (told_at is null)');
  await gengar.schedule.tick();
  const lines = new Set(errorLines());
  expect(lines).toContain('A push service did not confirm a notification (status 500)');
  expect(lines).toContain('A notification of a loop was cut off (Error)');
  expect(lines).toContain('A loop could not be told of (23514)');
  const told = inspect(
    logs.map((log) => log.mock.calls),
    { depth: null },
  );
  for (const secret of ['Free disk space', WORDS, 'Look at each disk', COMMAND]) {
    expect(told).not.toContain(secret);
  }
});

databaseTest('one that cannot be told holds up no other', async () => {
  const broken = await addLoop({ name: 'Backup' });
  await play(broken, says(WORDS));
  await play(await addLoop(), says(WORDS));
  await pool.query("alter table loops add check (name <> 'Backup' or told_at is null)");
  await gengar.schedule.tick();
  expect(takeShown()).toMatchObject([{ title: 'Loop: Free disk space' }]);
  expect(errorLines()).toEqual(['A loop could not be told of (23514)']);
});

/** The act comes right after the next tick has read what is to be told. Returns whether it came. */
function actAfterTheLook(act: () => Promise<unknown>): () => boolean {
  const query = pool.query.bind(pool);
  let hasActed = false;
  vi.spyOn(pool, 'query').mockImplementation((async (...input: Parameters<typeof query>) => {
    const found = await query(...input);
    if (!hasActed && String(input[0]).includes('told_at is null')) {
      hasActed = true;
      expect((await act()) ?? {}).not.toHaveProperty('refused');
    }
    return found;
  }) as unknown as typeof pool.query);
  return () => hasActed;
}

databaseTest('words hidden between the look and the note', async () => {
  await play(await addLoop(), says(WORDS));
  const hasActed = actAfterTheLook(() => gengar.pushDevices.setHideWords(true));
  expect(await tick()).toMatchObject([{ body: 'Open Gengar to read it.' }]);
  expect(hasActed()).toBe(true);
});

databaseTest('a device turned off between the look and the note', async () => {
  await turnOn('laptop');
  await play(await addLoop(), says(WORDS));
  const { pushDevices } = gengar;
  const hasActed = actAfterTheLook(() => pushDevices.turnOffOthers(`${service.url}/laptop`));
  await gengar.schedule.tick();
  expect(hasActed()).toBe(true);
  expect(service.requests.map(({ path }) => path)).toEqual(['/laptop']);
});

databaseTest.each<[string, (loopId: string, runId: string) => Promise<unknown>, object[]]>([
  ['read', (loopId, runId) => gengar.views.markRead(loopId, runId), []],
  ['deleted', (loopId) => gengar.loops.delete(loopId), []],
  [
    'a newer run',
    (loopId) => play(loopId, says('It took 4 minutes')),
    [{ body: 'It took 4 minutes' }],
  ],
  [
    'another name',
    async (loopId) => gengar.loops.change(loopId, { ...(await readWish(loopId)), name: 'Backup' }),
    [{ title: 'Loop: Backup' }],
  ],
])('between the look and the note: %s', async (_name, act, shown) => {
  const loopId = await addLoop();
  const runId = await play(loopId, says(WORDS));
  const hasActed = actAfterTheLook(() => act(loopId, runId));
  expect(await tick()).toEqual([]);
  expect(hasActed()).toBe(true);
  expect(await tick()).toMatchObject(shown);
});

/** Holds the waits between two tries, until the test ends them. */
function holdTries() {
  const ends: (() => void)[] = [];
  const setTimer = globalThis.setTimeout;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((act: () => void, wait?: number) => {
    if (wait !== 5_000 && wait !== 30_000) return setTimer(act, wait);
    ends.push(act);
    return setTimer(() => {}, 0);
  }) as typeof setTimeout);
  return {
    async endWait() {
      await expect.poll(() => ends.length).toBe(1);
      ends.shift()?.();
    },
  };
}

databaseTest.each<[string, (loopId: string, runId: string) => Promise<unknown>, string[]]>([
  ['as it was', async () => {}, [WORDS]],
  ['read', (loopId, runId) => gengar.views.markRead(loopId, runId), []],
  ['deleted', (loopId) => gengar.loops.delete(loopId), []],
  ['quiet by now', () => setClock(AT_NIGHT), []],
  ['hidden by now', () => gengar.pushDevices.setHideWords(true), ['Open Gengar to read it.']],
  ['a newer run', (loopId) => play(loopId, says('It took 4 minutes')), []],
  // As when a run that was told to wait waits once more.
  ['noted anew', () => pool.query('update loops set told_at = null'), []],
])('a further try has what holds after the wait: %s', async (_name, act, bodies) => {
  const loopId = await addLoop();
  const runId = await play(loopId, says(WORDS));
  const { endWait } = holdTries();
  service.answerNext({ status: 503 });
  const ticking = gengar.schedule.tick();
  await expect.poll(() => service.requests.length).toBe(1);
  await act(loopId, runId);
  await endWait();
  await ticking;
  expect(takeShown().map(({ body }) => body)).toEqual([WORDS, ...bodies]);
});

databaseTest('a further try tells no limit that was raised', async () => {
  const loopId = await addLoop();
  await play(loopId, isCut);
  const { endWait } = holdTries();
  service.answerNext({ status: 503 });
  const ticking = gengar.schedule.tick();
  await expect.poll(() => service.requests.length).toBe(1);
  await raiseLimit(loopId);
  await endWait();
  await ticking;
  expect(takeShown()).toHaveLength(1);
});

databaseTest('a slow push service holds up no run, and a stop waits for it', async () => {
  const slow = Promise.withResolvers<void>();
  service.answerNext({ status: 201, after: slow.promise });
  await play(await addLoop(), says(WORDS));
  const { schedule } = gengar;
  const ticking = schedule.tick();
  await expect.poll(() => service.requests.length).toBe(1);

  const hanging = await addLoop();
  await play(hanging, holds, 'running');
  await setClock(new Date(MORNING.getTime() + 10 * MINUTE));
  await expect
    .poll(async () => {
      // The first tick may still run, and then this one is no other.
      void schedule.tick();
      return (await readRun(hanging)).state;
    })
    .toBe('ended');

  let isStopped = false;
  const stopping = schedule.stop().then(() => {
    isStopped = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(isStopped).toBe(false);
  slow.resolve();
  await stopping;
  await ticking;
});

databaseTest('a stop gives up a request without an answer after 4 seconds', async () => {
  service.answerNext('no answer');
  await play(await addLoop(), says(WORDS));
  const ticking = gengar.schedule.tick();
  await expect.poll(() => service.requests.length).toBe(1);
  const began = Date.now();
  await gengar.schedule.stop();
  await ticking;
  expect(Date.now() - began).toBeGreaterThanOrEqual(3_900);
  expect(Date.now() - began).toBeLessThan(10_000);
});

databaseTest('what a stop leaves untold is told after the next start', async () => {
  await play(await addLoop(), says(WORDS));
  const { pushDevices, openSchedule } = gengar;
  let stopping: Promise<void> | undefined;
  const schedule = openSchedule({
    ...pushDevices,
    settings() {
      stopping ??= schedule.stop();
      return pushDevices.settings();
    },
  });
  await schedule.tick();
  await stopping;
  expect(takeShown()).toEqual([]);
  expect(await tick()).toMatchObject([{ body: WORDS }]);
});

databaseTest('wired as main does', WHOLE_SERVER, async () => {
  const loopId = await addLoop();
  const runId = await play(loopId, says(WORDS));
  // The server has the real time, which may be at night.
  await gengar.pushDevices.setQuietHours(null);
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
  vi.stubEnv('GENGAR_DEV_NO_LOGIN', '1');
  vi.stubEnv('GENGAR_DEV_PUSH_SERVICE', service.url);
  await import('./main.ts');
  closings.push(async () => server.app?.close());
  await expect.poll(() => service.requests.length).toBe(1);
  expect(takeShown()).toMatchObject([
    { body: WORDS, navigate: `http://127.0.0.1:${port}/loops/${loopId}/${runId}` },
  ]);
  expect(errorLines()).toEqual([]);
});
