import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cycleAt } from './credit.ts';
import { createLoopMoney, type LoopMoney, lockMoney } from './loop-money.ts';
import { createLoopRuns, type LoopRuns } from './loop-runs.ts';
import { createLoops } from './loops.ts';
import { applyMigrations } from './migrate.ts';
import { RUN_LIMIT_REACHED } from './model.ts';
import { ShuttingDownError } from './replies.ts';
import { createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const MINUTE = 60_000;
// The database stamps the end of a reply with its own time, so the tests have the real time too.
const NOW = new Date();
const isMiddleOfMonth = NOW.getUTCDate() >= 8 && NOW.getUTCDate() <= 22;
// A week or more from its start and its end, so that no test runs over the edge of a cycle.
const CREDIT = { sizeUsd: 200, cycleDay: isMiddleOfMonth ? 1 : 15 };
const TASK = 'Look at each disk.\nTell me which is nearly full.';
const totals = {
  inputTokens: 10,
  outputTokens: 20,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0.5,
};
const minutesAfter = (time: Date, minutes: number) => new Date(time.getTime() + minutes * MINUTE);

// A wait for a lock takes longer beside other work.
vi.setConfig({ testTimeout: 20_000, expect: { poll: { timeout: 10_000 } } });
const MANY_ROUNDS = { timeout: 120_000 };

type StartReply = Parameters<LoopRuns['start']>[1];

let pool: Pool;
let dropSchema: () => Promise<void>;
let clock: Date;
let store: Store;
let money: LoopMoney;
let loopRuns: LoopRuns;
const stopReply = vi.fn<(replyId: string) => Promise<boolean>>();

beforeEach(async () => {
  clock = NOW;
  stopReply.mockReset().mockResolvedValue(true);
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  store = createStore(pool);
  loopRuns = createServer();
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (url === undefined) return;
  try {
    await expectLifecycleRules();
  } finally {
    await dropSchema();
  }
});

/** The runs as a server has them that started now: it knows of no start under way. */
function createServer(credit = CREDIT): LoopRuns {
  money = createLoopMoney({ pool, credit, now: () => clock });
  return createLoopRuns({ pool, money, store, credit, stopReply, now: () => clock });
}

async function expectLifecycleRules() {
  const several = await pool.query(
    "select loop_id from loop_runs where state <> 'ended' group by loop_id having count(*) > 1",
  );
  expect(several.rows).toEqual([]);
  const holding = await pool.query(
    "select id from loop_runs where state <> 'running' and reserved_usd is not null",
  );
  expect(holding.rows).toEqual([]);
}

async function addLoop(changes: Record<string, unknown> = {}): Promise<string> {
  const loop = {
    name: 'Free disk space',
    task: TASK,
    when_kind: 'self',
    model: 'opus',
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
  const { rows } = await pool.query(
    "select *, to_char(limit_told_for, 'YYYY-MM-DD') as limit_told_for from loops where id = $1",
    [loopId],
  );
  return rows[0];
}

/** The newest run of the loop. */
async function readRun(loopId: string) {
  const { rows } = await pool.query(
    'select * from loop_runs where loop_id = $1 order by id desc limit 1',
    [loopId],
  );
  return rows[0];
}

async function countRows(table: string): Promise<number> {
  const { rows } = await pool.query(`select count(*)::int as count from ${table}`);
  return rows[0].count;
}

/** Stores the reply as `replies.start` does, without a model that answers. */
const storeReply: StartReply = async ({ model = 'haiku', effort = 'medium', ...message }) =>
  (await store.startReply({ ...message, model, effort })).replyId;

async function startRun(loopId: string) {
  expect(await loopRuns.start(loopId, storeReply)).toEqual({ started: expect.any(String) });
  await expectLifecycleRules();
  return readRun(loopId);
}

async function readReplyId(chatId: string): Promise<string> {
  const { rows } = await pool.query(
    "select max(id) as id from messages where chat_id = $1 and role = 'assistant'",
    [chatId],
  );
  return rows[0].id;
}

type End = {
  status?: 'done' | 'stopped' | 'failed';
  error?: string;
  /** What the agent gives to the tool that ends the run. Without it the tool is not called. */
  finish?: { say?: string; nextInMinutes?: number };
};

async function callFinish(chatId: string, finish: NonNullable<End['finish']>, status = 'done') {
  const run = await loopRuns.ofChat(chatId);
  await run?.onFinish(finish);
  await pool.query(
    `insert into tool_calls (reply_id, name, input, status)
     values ($1, 'mcp__run__finish', '{}', $2)`,
    [await readReplyId(chatId), status],
  );
}

async function endReply(chatId: string, { status = 'done', error, finish }: End = {}) {
  if (finish) await callFinish(chatId, finish);
  const session = { sessionId: 'session-1', totals };
  await store.finishReply({ replyId: await readReplyId(chatId), status, error, session });
}

async function settle(chatId: string) {
  await loopRuns.settle(chatId);
  await expectLifecycleRules();
}

/** One run from its start to its end. */
async function runOnce(loopId: string, end?: End) {
  const { chat_id: chatId } = await startRun(loopId);
  await endReply(chatId, end);
  await settle(chatId);
  return readRun(loopId);
}

const askToStop = () => pool.query('update loop_runs set stop_asked_at = $1', [NOW]);

async function addWaitingCommand(chatId: string, command = 'rm old.txt') {
  await store.addWaitingCommand({
    chatId,
    replyId: await readReplyId(chatId),
    callId: 'call-1',
    input: { command },
    command,
    isSudo: command.startsWith('sudo '),
    protectedService: null,
    waitsBecause: 'delete',
    isCodeNoted: false,
  });
}

/** As the start of the server does it, after a crash or a stop. */
async function restart() {
  await store.markRunningRepliesInterrupted();
  loopRuns = createServer();
  await loopRuns.markCutOff();
  await expectLifecycleRules();
}

const spend = async (loopId: string | null, costUsd: number, at = clock) => {
  const chat = await pool.query('insert into chats (loop_id) values ($1) returning id', [loopId]);
  await pool.query(
    `insert into messages (chat_id, role, status, cost_usd, finished_at)
     values ($1, 'assistant', 'done', $2, $3)`,
    [chat.rows[0].id, costUsd, at],
  );
};

databaseTest('a start claims the run and stores the task as its one message', async () => {
  const loopId = await addLoop({ when_kind: 'interval', interval_minutes: 180 });
  const startReply = vi.fn(storeReply);
  const outcome = await loopRuns.start(loopId, startReply);

  const run = await readRun(loopId);
  expect(outcome).toEqual({ started: run.id });
  expect(run).toMatchObject({ state: 'running', started_at: NOW, reserved_usd: '5' });
  expect(startReply.mock.calls).toEqual([
    [
      {
        chatId: run.chat_id,
        text: TASK,
        sendId: expect.any(String),
        model: 'opus',
        effort: 'medium',
      },
    ],
  ]);
  const chat = await pool.query('select loop_id from chats where id = $1', [run.chat_id]);
  expect(chat.rows).toEqual([{ loop_id: loopId }]);
  expect((await readLoop(loopId)).next_run_at).toEqual(minutesAfter(NOW, 180));
  expect(stopReply).not.toHaveBeenCalled();
});

databaseTest.each([
  ['each day', { repeat: 'day' }, '2027-01-02T09:00+05:30'],
  ['on weekdays', { repeat: 'week', week_days: [1, 3] }, '2027-01-04T09:00+05:30'],
  ['each month', { repeat: 'month', month_day: 31 }, '2027-01-31T09:00+05:30'],
])('the next run of a loop at a set time, %s', async (_name, when, next) => {
  // A Friday.
  clock = new Date('2027-01-01T10:20:00+05:30');
  const loopId = await addLoop({ when_kind: 'times', time_of_day: '09:00', ...when });
  await startRun(loopId);
  expect((await readLoop(loopId)).next_run_at).toEqual(new Date(next));
});

databaseTest('one run from two starts', MANY_ROUNDS, async () => {
  const errors: unknown[] = [];
  for (let round = 0; round < 100; round += 1) {
    const loopId = await addLoop();
    const outcomes = await Promise.all(
      [1, 2].map(() =>
        loopRuns.start(loopId, storeReply).catch((error) => {
          errors.push(error);
        }),
      ),
    );
    expect(outcomes).toContainEqual({ refused: 'state' });
    expect(outcomes).toContainEqual({ started: expect.any(String) });
    const { chat_id: chatId } = await readRun(loopId);
    await pool.query("update messages set status = 'done', cost_usd = 0 where id = $1", [
      await readReplyId(chatId),
    ]);
    // The store deletes the chat of a run only once its loop is gone.
    await pool.query("update loops set deleted_at = now() - interval '7 days' where id = $1", [
      loopId,
    ]);
    // They take the same rows.
    const atOnce = await Promise.allSettled([
      loopRuns.settle(chatId),
      loopRuns.settle(chatId),
      loopRuns.start(loopId, storeReply),
      store.deleteChat(chatId),
    ]);
    for (const act of atOnce) if (act.status === 'rejected') errors.push(act.reason);
    // The next round needs the money that this one may still hold.
    await pool.query('update loop_runs set reserved_usd = null');
  }
  expect(errors).toEqual([]);
  expect(await countRows('loops')).toBe(100);
});

databaseTest('two loops that start at once never get the same money', MANY_ROUNDS, async () => {
  const loopIds = [await addLoop({ month_limit_usd: 50 }), await addLoop({ month_limit_usd: 50 })];
  for (let round = 0; round < 30; round += 1) {
    const outcomes = await Promise.all(loopIds.map((id) => loopRuns.start(id, storeReply)));
    expect(outcomes).toContainEqual({ refused: 'busy' });
    await pool.query(
      `update loop_runs set state = 'ended', result = 'nothing', ended_at = $1, reserved_usd = null
       where state <> 'ended'`,
      [NOW],
    );
  }
});

databaseTest('a settle waits for the transaction that counts the money', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await endReply(chatId, { finish: {} });
  const other = await pool.connect();
  try {
    await other.query('begin');
    await lockMoney(other);
    const settled = loopRuns.settle(chatId);
    const late = new Promise((resolve) => setTimeout(resolve, 500, 'late'));
    expect(await Promise.race([settled, late])).toBe('late');
    await other.query('commit');
    await settled;
  } finally {
    other.release();
  }
  expect((await readRun(loopId)).result).toBe('nothing');
});

databaseTest.each(['paused', 'ended', 'deleted', 'running', 'waiting', 'unknown'])(
  'no start in each state: %s',
  async (state) => {
    const loopId = await addLoop();
    if (state === 'paused') {
      await pool.query("update loops set paused_at = $1, pause_reason = 'owner'", [NOW]);
    }
    if (state === 'ended') await changeLoop(loopId, 'ended_at', NOW);
    if (state === 'deleted') await changeLoop(loopId, 'deleted_at', NOW);
    if (state === 'running' || state === 'waiting') {
      const { chat_id: chatId } = await startRun(loopId);
      if (state === 'waiting') {
        await addWaitingCommand(chatId);
        await endReply(chatId);
        await settle(chatId);
      }
    }
    const before = [await readLoop(loopId), await countRows('chats'), await countRows('loop_runs')];
    const startReply = vi.fn(storeReply);
    const asked = state === 'unknown' ? '999999' : loopId;
    expect(await loopRuns.start(asked, startReply)).toEqual({ refused: 'state' });
    expect(startReply).not.toHaveBeenCalled();
    expect([
      await readLoop(loopId),
      await countRows('chats'),
      await countRows('loop_runs'),
    ]).toEqual(before);
  },
);

databaseTest('a start of a loop that is due starts nothing twice', async () => {
  const loopId = await addLoop({ when_kind: 'interval', interval_minutes: 15 });
  const startDue = () => loopRuns.start(loopId, storeReply, { onlyWhenDue: true });
  clock = new Date(NOW.getTime() - 1);
  expect(await startDue()).toEqual({ refused: 'state' });
  clock = NOW;
  expect(await startDue()).toEqual({ started: expect.any(String) });
  const { chat_id: chatId } = await readRun(loopId);
  await endReply(chatId, { finish: {} });
  await settle(chatId);
  expect(await startDue()).toEqual({ refused: 'state' });
  expect(await countRows('loop_runs')).toBe(1);

  clock = minutesAfter(NOW, 15);
  expect(await startDue()).toEqual({ started: expect.any(String) });
});

databaseTest('a start does not wait for a loop that another transaction holds', async () => {
  const loopId = await addLoop();
  const other = await pool.connect();
  try {
    await other.query('begin');
    await other.query('select from loops where id = $1 for update', [loopId]);
    const late = new Promise((resolve) => setTimeout(resolve, 5_000, 'late'));
    const outcome = loopRuns.start(loopId, storeReply);
    expect(await Promise.race([outcome, late])).toEqual({ refused: 'state' });
  } finally {
    await other.query('rollback');
    other.release();
  }
});

databaseTest.each(['own', 'all', 'credit'])(
  'a refusal at a limit is noted once a cycle: %s',
  async (limit) => {
    // Every cost of this test has the time of this clock.
    clock = new Date('2027-01-20T05:00:00Z');
    loopRuns = createServer({ ...CREDIT, cycleDay: 10 });
    const loopId = await addLoop({ told_at: NOW, tell_kind: 'said', tell_run_id: 7 });
    const startReply = vi.fn(storeReply);
    const reachLimit = async () => {
      if (limit === 'own') await spend(loopId, 5);
      if (limit === 'all') await spend(await addLoop(), 50);
      if (limit === 'credit') await spend(null, 200);
    };
    await reachLimit();
    expect(await loopRuns.start(loopId, startReply)).toEqual({ refused: limit });
    const noted = { tell_kind: 'limit', tell_run_id: null, told_at: null, next_run_at: NOW };
    expect(await readLoop(loopId)).toMatchObject({ ...noted, limit_told_for: '2027-01-10' });

    await pool.query('update loops set tell_kind = null, told_at = $1', [NOW]);
    clock = new Date('2027-02-09T23:00:00Z');
    expect(await loopRuns.start(loopId, startReply)).toEqual({ refused: limit });
    expect(await readLoop(loopId)).toMatchObject({ tell_kind: null, told_at: NOW });

    clock = new Date('2027-02-10T05:00:00Z');
    await reachLimit();
    expect(await loopRuns.start(loopId, startReply)).toEqual({ refused: limit });
    expect(await readLoop(loopId)).toMatchObject({ ...noted, limit_told_for: '2027-02-10' });
    expect(startReply).not.toHaveBeenCalled();
    expect(await countRows('loop_runs')).toBe(0);
  },
);

databaseTest('busy notes nothing', async () => {
  await startRun(await addLoop({ month_limit_usd: 50 }));
  const loopId = await addLoop();
  const before = await readLoop(loopId);
  const chatsBefore = await countRows('chats');
  expect(await loopRuns.start(loopId, storeReply)).toEqual({ refused: 'busy' });
  expect(await readLoop(loopId)).toEqual(before);
  expect(await countRows('chats')).toBe(chatsBefore);
});

databaseTest('a reserve that throws starts nothing', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const loopId = await addLoop();
  const other = await addLoop();
  await spend(other, Number.NaN);
  const before = await readLoop(loopId);
  const chatsBefore = await countRows('chats');
  const startReply = vi.fn(storeReply);
  await expect(loopRuns.start(loopId, startReply)).rejects.toThrow();
  expect(startReply).not.toHaveBeenCalled();
  expect(await readLoop(loopId)).toEqual(before);
  expect(before.next_run_at).toEqual(NOW);
  expect([await countRows('chats'), await countRows('loop_runs')]).toEqual([chatsBefore, 0]);
  expect(log.mock.calls).toEqual([['A run of a loop could not be claimed (Error)']]);
});

databaseTest('cut inside the claim', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const loopId = await addLoop();
  const before = await readLoop(loopId);
  // The last statement of the claim fails, after the chat and the run were written.
  await pool.query('alter table loops add constraint no_next_run check (next_run_at <= made_at)');
  const startReply = vi.fn(storeReply);
  await expect(loopRuns.start(loopId, startReply)).rejects.toThrow();
  expect(startReply).not.toHaveBeenCalled();
  expect([await countRows('chats'), await countRows('loop_runs')]).toEqual([0, 0]);
  expect(await readLoop(loopId)).toEqual(before);

  await pool.query('alter table loops drop constraint no_next_run');
  await startRun(loopId);
});

databaseTest('the server shuts down at the start', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const loopId = await addLoop();
  const outcome = await loopRuns.start(loopId, async () => {
    throw new ShuttingDownError('The server is shutting down');
  });
  const run = await readRun(loopId);
  expect(outcome).toEqual({ started: run.id });
  expect(run).toMatchObject({ state: 'running', reserved_usd: '5' });
  expect(log).not.toHaveBeenCalled();

  await settle(run.chat_id);
  expect(await readRun(loopId)).toEqual(run);
  await restart();
  expect(await readRun(loopId)).toMatchObject({ state: 'ended', result: 'server_stopped' });
});

databaseTest('a start that fails', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const loopId = await addLoop();
  const outcome = await loopRuns.start(loopId, async () => {
    throw new Error('Failing row contains (Look at each disk)');
  });
  const run = await readRun(loopId);
  expect(outcome).toEqual({ started: run.id });
  expect(run).toMatchObject({
    state: 'ended',
    result: 'failed',
    ended_at: NOW,
    reserved_usd: null,
  });
  expect(await readLoop(loopId)).toMatchObject({ failed_in_a_row: 1, tell_kind: null });
  expect(await money.monthOf(loopId)).toBe(0);
  expect(log.mock.calls).toEqual([['The reply of a run could not be started (Error)']]);
  await startRun(loopId);
});

/** Makes each change of a loop against the condition fail. Gives what ends that. */
async function refuseAllBut(condition: string) {
  await pool.query(`alter table loops add constraint refusing check (${condition})`);
  return async () => {
    await pool.query('alter table loops drop constraint refusing');
  };
}
const NOT_SETTLED = ['A run of a loop could not be settled (23514)'];

databaseTest('a start that fails, and so does the save of that', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const loopId = await addLoop();
  let allowAll = async () => {};
  const outcome = await loopRuns.start(loopId, async () => {
    allowAll = await refuseAllBut('failed_in_a_row = 0');
    throw new Error('No connection');
  });
  const run = await readRun(loopId);
  expect(outcome).toEqual({ started: run.id });
  expect(run.state).toBe('running');
  expect(log.mock.calls).toEqual([
    ['The reply of a run could not be started (Error)'],
    NOT_SETTLED,
  ]);
  await allowAll();
  await settle(run.chat_id);
  expect(await readRun(loopId)).toMatchObject({ result: 'failed', reserved_usd: null });
});

databaseTest('a start whose last settle fails', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const loopId = await addLoop();
  let allowAll = async () => {};
  const outcome = await loopRuns.start(loopId, async (message) => {
    const replyId = await storeReply(message);
    await endReply(message.chatId, { finish: ownWords });
    allowAll = await refuseAllBut('tell_kind is null');
    return replyId;
  });
  const run = await readRun(loopId);
  expect(outcome).toEqual({ started: run.id });
  expect(run.state).toBe('running');
  expect(log.mock.calls).toEqual([NOT_SETTLED]);
  await allowAll();
  await settle(run.chat_id);
  expect((await readRun(loopId)).result).toBe('said');
});

databaseTest.each([
  ['it was asked for', true, 'stopped'],
  ['it was not', false, 'server_stopped'],
])('a start that cannot read whether to stop stops: %s', async (_name, isAsked, result) => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const loopId = await addLoop();
  stopReply.mockImplementation(async () => {
    await endReply((await readRun(loopId)).chat_id, { status: 'stopped' });
    return true;
  });
  const outcome = await loopRuns.start(loopId, async (message) => {
    if (isAsked) await askToStop();
    const replyId = await storeReply(message);
    vi.spyOn(pool, 'query').mockImplementationOnce(() => Promise.reject(new Error('Gone')));
    return replyId;
  });
  const run = await readRun(loopId);
  expect(outcome).toEqual({ started: run.id });
  expect(stopReply).toHaveBeenCalledOnce();
  expect(run).toMatchObject({ state: 'ended', result });
  expect(log.mock.calls).toEqual([['Whether a run is to stop could not be read (Error)']]);
});

const ownWords = { say: 'The disk is nearly full' };

databaseTest.each<[string, End, object, string | null]>([
  ['said', { finish: ownWords }, { words: ownWords.say }, 'said'],
  ['nothing', { finish: {} }, {}, null],
  ['no_result', {}, {}, 'said'],
  ['limit', { status: 'failed', error: RUN_LIMIT_REACHED, finish: ownWords }, {}, 'limit'],
  ['failed', { status: 'failed', error: 'The model could not reply', finish: {} }, {}, null],
  ['server_stopped', { status: 'stopped', finish: ownWords }, {}, null],
])('the result of a reply: %s', async (result, end, changes, tellKind) => {
  const loopId = await addLoop({ told_at: NOW });
  const { chat_id: chatId } = await startRun(loopId);
  await endReply(chatId, end);
  clock = minutesAfter(NOW, 2);
  await settle(chatId);
  const run = await readRun(loopId);
  expect(run).toMatchObject({
    state: 'ended',
    result,
    ended_at: clock,
    words: null,
    reserved_usd: null,
    next_in_minutes: null,
    ...changes,
  });
  expect(await readLoop(loopId)).toMatchObject({
    tell_kind: tellKind,
    tell_run_id: tellKind === null ? null : run.id,
    told_at: tellKind === null ? NOW : null,
  });
});

databaseTest('a stop that the owner asked for ends the run as stopped', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await askToStop();
  await endReply(chatId, { status: 'stopped', finish: ownWords });
  await settle(chatId);
  expect(await readRun(loopId)).toMatchObject({ result: 'stopped', words: null });
  expect(await readLoop(loopId)).toMatchObject({ tell_kind: null, failed_in_a_row: 0 });
});

databaseTest('a stopped run is no failure when the first save of its end failed', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await askToStop();
  await endReply(chatId, { status: 'failed', error: 'The reply could not be saved' });
  await settle(chatId);
  expect((await readRun(loopId)).result).toBe('stopped');
  expect((await readLoop(loopId)).failed_in_a_row).toBe(0);
});

databaseTest('a run whose command waits goes on waiting, without a reserve', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await addWaitingCommand(chatId);
  await endReply(chatId, { finish: ownWords });
  await settle(chatId);
  const run = await readRun(loopId);
  expect(run).toMatchObject({
    state: 'waiting',
    result: null,
    ended_at: null,
    reserved_usd: null,
    words: null,
  });
  expect(await readLoop(loopId)).toMatchObject({ tell_kind: 'waits', tell_run_id: run.id });
  await settle(chatId);
  expect(await readRun(loopId)).toEqual(run);
});

databaseTest.each(['done', 'stopped'] as const)(
  'a stop of the owner ends the run also when a command waits: %s',
  async (status) => {
    const loopId = await addLoop();
    const { chat_id: chatId } = await startRun(loopId);
    await addWaitingCommand(chatId);
    await askToStop();
    await endReply(chatId, { status, finish: ownWords });
    await settle(chatId);
    expect(await readRun(loopId)).toMatchObject({
      state: 'ended',
      result: 'stopped',
      reserved_usd: null,
      words: null,
    });
    expect((await readLoop(loopId)).tell_kind).toBeNull();
    await startRun(loopId);
  },
);

databaseTest.each([
  ['ended_at', 'closed'],
  ['deleted_at', 'stopped'],
])('a command that waits keeps no run of a loop with %s open', async (column, result) => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await addWaitingCommand(chatId);
  await changeLoop(loopId, column, NOW);
  await endReply(chatId);
  await settle(chatId);
  expect(await readRun(loopId)).toMatchObject({ state: 'ended', result });
  expect((await readLoop(loopId)).tell_kind).toBeNull();
});

async function denyCommand(chatId: string) {
  const { rows } = await pool.query(
    "select id from commands where chat_id = $1 and status = 'waiting'",
    [chatId],
  );
  await store.denyCommand(rows[0].id, NOW);
}

databaseTest.each<[string, End]>([
  ['the run was not ended', {}],
  ['it had nothing to say', { finish: {} }],
])('denied before the reply ended: %s', async (_name, end) => {
  const loopId = await addLoop({ failed_in_a_row: 2 });
  const { chat_id: chatId } = await startRun(loopId);
  await addWaitingCommand(chatId);
  await denyCommand(chatId);
  await endReply(chatId, end);
  await settle(chatId);
  expect(await readRun(loopId)).toMatchObject({ state: 'ended', result: 'denied' });
  expect(await readLoop(loopId)).toMatchObject({ tell_kind: null, failed_in_a_row: 0 });
});

databaseTest('a run that paces itself does so also after a denial', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await addWaitingCommand(chatId);
  await denyCommand(chatId);
  await endReply(chatId, { finish: { nextInMinutes: 45 } });
  await settle(chatId);
  expect((await readRun(loopId)).result).toBe('denied');
  expect((await readLoop(loopId)).next_run_at).toEqual(minutesAfter(NOW, 45));
});

databaseTest('denied, and the run said something', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await addWaitingCommand(chatId);
  await denyCommand(chatId);
  await endReply(chatId, { finish: ownWords });
  await settle(chatId);
  expect(await readRun(loopId)).toMatchObject({ result: 'said', words: ownWords.say });
});

databaseTest.each<[string, End]>([
  ['stopped', { status: 'stopped' }],
  ['stopped', {}],
  ['limit', { status: 'failed', error: RUN_LIMIT_REACHED }],
  ['failed', { status: 'failed', error: 'The model could not reply' }],
])('denied in a reply that failed: %s, %o', async (result, end) => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await addWaitingCommand(chatId);
  await denyCommand(chatId);
  if (result === 'stopped') await askToStop();
  await endReply(chatId, end);
  await settle(chatId);
  expect((await readRun(loopId)).result).toBe(result);
});

databaseTest('a denial of an earlier reply', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await addWaitingCommand(chatId);
  await denyCommand(chatId);
  await endReply(chatId);
  await storeReply({ chatId, text: TASK, sendId: 'send-2' });
  await endReply(chatId, { finish: {} });
  await settle(chatId);
  expect((await readRun(loopId)).result).toBe('nothing');
});

databaseTest('a sudo command makes no run wait', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await addWaitingCommand(chatId, 'sudo reboot');
  await endReply(chatId, { finish: ownWords });
  await settle(chatId);
  expect(await readRun(loopId)).toMatchObject({ result: 'said', words: ownWords.say });
  await startRun(loopId);
});

databaseTest('a sudo command beside one that waits', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await addWaitingCommand(chatId, 'sudo reboot');
  await addWaitingCommand(chatId);
  await endReply(chatId);
  await settle(chatId);
  expect((await readRun(loopId)).state).toBe('waiting');
  expect((await readLoop(loopId)).tell_kind).toBe('waits');

  // With that one answered, nothing is left that the owner could allow.
  await pool.query("update commands set status = 'denied', decided_at = now() where not is_sudo");
  await settle(chatId);
  expect((await readRun(loopId)).result).toBe('denied');
});

databaseTest('only a finish of the last reply that was kept counts', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await addWaitingCommand(chatId);
  await endReply(chatId, { finish: ownWords });
  await settle(chatId);
  // What Allow does: the run has a reserve again, and a second reply goes on.
  const { rows } = await pool.query('select id from commands');
  await pool.query("update loop_runs set state = 'running', reserved_usd = 1");
  await store.allowCommand({ commandId: rows[0].id, chatId, alwaysAllow: false, now: NOW });
  await callFinish(chatId, {}, 'taken_back');
  await endReply(chatId);
  await settle(chatId);
  expect(await readRun(loopId)).toMatchObject({ result: 'no_result', words: null });
});

databaseTest('the last finish counts', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await callFinish(chatId, ownWords);
  await endReply(chatId, { finish: {} });
  await settle(chatId);
  expect(await readRun(loopId)).toMatchObject({ result: 'nothing', words: null });
});

databaseTest('a run that paces itself sets the next one from its end', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  expect((await readLoop(loopId)).next_run_at).toEqual(minutesAfter(NOW, 24 * 60));
  await endReply(chatId, { finish: { nextInMinutes: 45 } });
  clock = minutesAfter(NOW, 5);
  await settle(chatId);
  expect(await readRun(loopId)).toMatchObject({ result: 'nothing', next_in_minutes: 45 });
  expect((await readLoop(loopId)).next_run_at).toEqual(minutesAfter(NOW, 50));

  clock = minutesAfter(NOW, 60);
  await runOnce(loopId, { finish: {} });
  expect((await readLoop(loopId)).next_run_at).toEqual(minutesAfter(clock, 24 * 60));
});

databaseTest('a run of a loop at an interval cannot move the next one', async () => {
  const loopId = await addLoop({ when_kind: 'interval', interval_minutes: 30 });
  const run = await runOnce(loopId, { finish: { nextInMinutes: 10_080 } });
  expect(run.next_in_minutes).toBeNull();
  expect((await readLoop(loopId)).next_run_at).toEqual(minutesAfter(NOW, 30));
});

const failure: End = { status: 'failed', error: 'The model could not reply' };

databaseTest('three failures', async () => {
  const loopId = await addLoop();
  await runOnce(loopId, failure);
  await runOnce(loopId, failure);
  expect(await readLoop(loopId)).toMatchObject({ failed_in_a_row: 2, paused_at: null });
  await runOnce(loopId, { finish: {} });
  expect((await readLoop(loopId)).failed_in_a_row).toBe(0);

  await runOnce(loopId, failure);
  await runOnce(loopId, { status: 'stopped' });
  await runOnce(loopId, failure);
  expect(await readLoop(loopId)).toMatchObject({ failed_in_a_row: 2, paused_at: null });
  const third = await runOnce(loopId, failure);
  expect(await readLoop(loopId)).toMatchObject({
    failed_in_a_row: 3,
    paused_at: NOW,
    pause_reason: 'failures',
    tell_kind: 'paused',
    tell_run_id: third.id,
  });
  expect(await loopRuns.start(loopId, storeReply)).toEqual({ refused: 'state' });
});

databaseTest('a third failure leaves a pause of the owner as it is', async () => {
  const loopId = await addLoop({ failed_in_a_row: 2 });
  const { chat_id: chatId } = await startRun(loopId);
  const loops = createLoops({ pool, now: () => clock, creditSizeUsd: CREDIT.sizeUsd });
  await loops.pause(loopId);
  await endReply(chatId, failure);
  await settle(chatId);
  expect(await readLoop(loopId)).toMatchObject({ pause_reason: 'owner', tell_kind: null });
});

databaseTest('settled twice', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await endReply(chatId, failure);
  await Promise.all([settle(chatId), settle(chatId)]);
  const settled = [await readLoop(loopId), await readRun(loopId)];
  clock = minutesAfter(NOW, 30);
  await settle(chatId);
  expect([await readLoop(loopId), await readRun(loopId)]).toEqual(settled);
  expect(settled[0]).toMatchObject({ failed_in_a_row: 1 });
});

databaseTest('a settle leaves a reply that runs and a chat of the owner alone', async () => {
  const loopId = await addLoop();
  const run = await startRun(loopId);
  await settle(run.chat_id);
  await settle(await store.createChat());
  expect(await readRun(loopId)).toEqual(run);
});

databaseTest.each([
  ['10 minutes', 'failed', 1],
  ['9 minutes 59 seconds', 'server_stopped', 0],
])('ten minutes counts as a failure: %s', async (length, result, failedInARow) => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await endReply(chatId, { status: 'stopped' });
  await pool.query(
    "update messages set created_at = finished_at - $1::interval where status = 'stopped'",
    [length],
  );
  await settle(chatId);
  expect((await readRun(loopId)).result).toBe(result);
  expect((await readLoop(loopId)).failed_in_a_row).toBe(failedInARow);
});

databaseTest('a long run that the owner stopped is no failure', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await askToStop();
  await endReply(chatId, { status: 'stopped' });
  await pool.query(
    "update messages set created_at = finished_at - interval '11 minutes' where status = 'stopped'",
  );
  await settle(chatId);
  expect((await readRun(loopId)).result).toBe('stopped');
});

databaseTest('a start under way is left alone', async () => {
  const loopId = await addLoop();
  const isAsked = Promise.withResolvers<void>();
  const goesOn = Promise.withResolvers<void>();
  const outcome = loopRuns.start(loopId, async (message) => {
    isAsked.resolve();
    await goesOn.promise;
    const replyId = await storeReply(message);
    // So fast that its end comes before the start knows of it.
    await endReply(message.chatId, { finish: ownWords });
    await settle(message.chatId);
    expect((await readRun(loopId)).state).toBe('running');
    return replyId;
  });
  await isAsked.promise;
  const run = await readRun(loopId);
  await settle(run.chat_id);
  expect(await readRun(loopId)).toEqual(run);
  expect(run).toMatchObject({ state: 'running', reserved_usd: '5' });

  goesOn.resolve();
  expect(await outcome).toEqual({ started: run.id });
  expect(await readRun(loopId)).toMatchObject({ state: 'ended', result: 'said' });
});

databaseTest.each([
  ['a stop', 'update loop_runs set stop_asked_at = now()'],
  ['a delete', 'update loops set deleted_at = now()'],
])('stopped before the reply was stored: %s', async (_name, note) => {
  const loopId = await addLoop();
  stopReply.mockImplementation(async () => {
    await endReply((await readRun(loopId)).chat_id, { status: 'stopped' });
    return true;
  });
  await loopRuns.start(loopId, async (message) => {
    await pool.query(note);
    return storeReply(message);
  });
  const run = await readRun(loopId);
  expect(stopReply.mock.calls).toEqual([[await readReplyId(run.chat_id)]]);
  expect(run).toMatchObject({ state: 'ended', result: 'stopped' });
});

databaseTest.each(['said', 'waits', 'a third failure', 'limit'])(
  'nothing to tell of a deleted loop: %s',
  async (what) => {
    const loopId = await addLoop({ failed_in_a_row: 2 });
    const { chat_id: chatId } = await startRun(loopId);
    await changeLoop(loopId, 'deleted_at', NOW);
    if (what === 'said') await endReply(chatId, { finish: ownWords });
    if (what === 'waits') {
      await addWaitingCommand(chatId);
      await endReply(chatId);
    }
    if (what === 'a third failure') await endReply(chatId, failure);
    if (what === 'limit') await endReply(chatId, { status: 'failed', error: RUN_LIMIT_REACHED });
    await settle(chatId);
    expect((await readRun(loopId)).state).toBe('ended');
    expect(await readLoop(loopId)).toMatchObject({ tell_kind: null, tell_run_id: null });
  },
);

databaseTest('a claim without a reply runs after the restart', async () => {
  const loopId = await addLoop({ when_kind: 'times', time_of_day: '09:00', repeat: 'day' });
  void loopRuns.start(loopId, () => new Promise(() => {}));
  await expect.poll(() => readRun(loopId)).toMatchObject({ state: 'running' });
  clock = minutesAfter(NOW, 1);
  await restart();
  expect(await readRun(loopId)).toMatchObject({
    state: 'ended',
    result: 'server_stopped',
    reserved_usd: null,
  });
  expect(await money.monthOf(loopId)).toBe(0);
  expect(await readLoop(loopId)).toMatchObject({ next_run_at: clock, failed_in_a_row: 0 });
  await startRun(loopId);
});

databaseTest('a claim that the owner stopped does not run again after the restart', async () => {
  const loopId = await addLoop();
  void loopRuns.start(loopId, () => new Promise(() => {}));
  await expect.poll(() => readRun(loopId)).toMatchObject({ state: 'running' });
  await askToStop();
  const { next_run_at: nextRunAt } = await readLoop(loopId);
  clock = minutesAfter(NOW, 1);
  await restart();
  expect(await readRun(loopId)).toMatchObject({ result: 'stopped', reserved_usd: null });
  expect((await readLoop(loopId)).next_run_at).toEqual(nextRunAt);
});

databaseTest('allowed but not started waits again', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await addWaitingCommand(chatId);
  await endReply(chatId);
  await settle(chatId);
  await pool.query("update loop_runs set state = 'running', reserved_usd = 1");
  await restart();
  expect(await readRun(loopId)).toMatchObject({ state: 'waiting', reserved_usd: null });
});

databaseTest('a denial whose settle was lost ends the run at the restart', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await addWaitingCommand(chatId);
  await endReply(chatId);
  await settle(chatId);
  await denyCommand(chatId);
  await restart();
  expect(await readRun(loopId)).toMatchObject({ state: 'ended', result: 'denied' });
  expect((await readLoop(loopId)).tell_kind).toBeNull();
});

databaseTest('after a restart', async () => {
  const cutLoopId = await addLoop();
  const waitingLoopId = await addLoop();
  await startRun(cutLoopId);
  const { chat_id: waitingChatId } = await startRun(waitingLoopId);
  await addWaitingCommand(waitingChatId);
  await endReply(waitingChatId);
  await settle(waitingChatId);
  const waiting = await readRun(waitingLoopId);
  const nextRunAt = (await readLoop(cutLoopId)).next_run_at;

  await restart();
  expect(await readRun(cutLoopId)).toMatchObject({ state: 'ended', result: 'server_stopped' });
  expect(await readLoop(cutLoopId)).toMatchObject({
    next_run_at: nextRunAt,
    failed_in_a_row: 0,
    tell_kind: null,
  });
  expect(await money.monthOf(cutLoopId)).toBe(0.01);
  expect(await readRun(waitingLoopId)).toEqual(waiting);
});

const cutAtBudget: End = { status: 'failed', error: RUN_LIMIT_REACHED };

databaseTest('cut at the budget is a limit, not a failure', async () => {
  const loopId = await addLoop({ failed_in_a_row: 1 });
  const first = await runOnce(loopId, cutAtBudget);
  expect(first.result).toBe('limit');
  expect(await readLoop(loopId)).toMatchObject({
    failed_in_a_row: 1,
    tell_kind: 'limit',
    tell_run_id: first.id,
    limit_told_for: cycleAt(NOW, CREDIT.cycleDay).cycleStart.toISOString().slice(0, 10),
  });
  await pool.query('update loops set tell_kind = null');
  await runOnce(loopId, cutAtBudget);
  expect((await readLoop(loopId)).tell_kind).toBeNull();
});

const refuseAtLimit = async (loopId: string) =>
  expect(await loopRuns.start(loopId, storeReply)).toEqual({ refused: 'own' });

databaseTest('a limit keeps the run whose words were not told yet', async () => {
  for (const finish of [ownWords, undefined]) {
    const refused = await addLoop();
    const said = await runOnce(refused, { finish });
    await spend(refused, 5);
    await refuseAtLimit(refused);
    const noted = { tell_kind: 'limit', told_at: null };
    expect(await readLoop(refused)).toMatchObject({ ...noted, tell_run_id: said.id });
    // Also over the limit of the month before, which was not told either.
    await pool.query("update loops set limit_told_for = '2020-01-01'");
    await refuseAtLimit(refused);
    expect(await readLoop(refused)).toMatchObject({ ...noted, tell_run_id: said.id });

    const cut = await addLoop();
    const before = await runOnce(cut, { finish });
    await runOnce(cut, cutAtBudget);
    expect(await readLoop(cut)).toMatchObject({ ...noted, tell_run_id: before.id });
  }
});

databaseTest.each([
  ['told', 'update loops set told_at = now()'],
  ['read', 'update loop_runs set read_at = now()'],
])('a limit keeps no run whose words were %s already', async (_name, statement) => {
  const refused = await addLoop();
  await runOnce(refused, { finish: ownWords });
  const cut = await addLoop();
  await runOnce(cut, { finish: ownWords });
  await pool.query(statement);
  await spend(refused, 5);
  await refuseAtLimit(refused);
  expect(await readLoop(refused)).toMatchObject({ tell_kind: 'limit', tell_run_id: null });
  const { id } = await runOnce(cut, cutAtBudget);
  expect(await readLoop(cut)).toMatchObject({ tell_kind: 'limit', tell_run_id: id });
});

databaseTest.each<[string, (loopId: string) => Promise<unknown>, string]>([
  ['words', (loopId) => runOnce(loopId, { finish: ownWords }), 'said'],
  [
    'a command that waits',
    async (loopId) => {
      const { chat_id: chatId } = await startRun(loopId);
      await addWaitingCommand(chatId);
      await endReply(chatId);
      await settle(chatId);
    },
    'waits',
  ],
])(
  'a limit that gave way untold to %s is noted when it is reached again',
  async (_name, act, kind) => {
    for (const isTold of [false, true]) {
      const loopId = await addLoop();
      await spend(loopId, 5);
      await refuseAtLimit(loopId);
      if (isTold) await changeLoop(loopId, 'told_at', NOW);
      await changeLoop(loopId, 'month_limit_usd', 6);
      await act(loopId);
      const row = await readLoop(loopId);
      expect(row.tell_kind).toBe(kind);
      expect(row.limit_told_for === null, `told: ${isTold}`).toBe(!isTold);
    }
  },
);

databaseTest('a loop deleted and set again tells its limit, and no words from before', async () => {
  const loops = createLoops({ pool, now: () => clock, creditSizeUsd: CREDIT.sizeUsd });
  const loopId = await addLoop({ last_day: '2027-12-31' });
  await runOnce(loopId, { finish: ownWords });
  await loops.delete(loopId);
  // As Set again leaves it.
  await changeLoop(loopId, 'deleted_at', null);
  await spend(loopId, 5);
  await refuseAtLimit(loopId);
  expect(await readLoop(loopId)).toMatchObject({ tell_kind: 'limit', tell_run_id: null });
  await loops.delete(loopId);
  await changeLoop(loopId, 'deleted_at', null);
  await refuseAtLimit(loopId);
  expect(await readLoop(loopId)).toMatchObject({ tell_kind: 'limit', told_at: null });
});

databaseTest('a loop that has ended notes no limit', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await pool.query(
    "update loops set ended_at = $1, tell_kind = 'ended', tell_run_id = null, told_at = $1",
    [NOW],
  );
  await endReply(chatId, cutAtBudget);
  await settle(chatId);
  expect((await readRun(loopId)).result).toBe('limit');
  expect(await readLoop(loopId)).toMatchObject({
    tell_kind: 'ended',
    tell_run_id: null,
    told_at: NOW,
    limit_told_for: null,
  });
});

databaseTest('three at the limit do not pause', async () => {
  const loopId = await addLoop({ failed_in_a_row: 2 });
  for (let round = 0; round < 3; round += 1) await runOnce(loopId, cutAtBudget);
  expect(await readLoop(loopId)).toMatchObject({ failed_in_a_row: 2, paused_at: null });
});

databaseTest('another failure is a failure', async () => {
  const loopId = await addLoop();
  const run = await runOnce(loopId, { status: 'failed', error: 'The reply could not be saved' });
  expect(run.result).toBe('failed');
  expect((await readLoop(loopId)).failed_in_a_row).toBe(1);
});

databaseTest('at the limit, settled after a restart', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await endReply(chatId, cutAtBudget);
  await restart();
  expect(await readRun(loopId)).toMatchObject({ result: 'limit', reserved_usd: null });
  expect((await readLoop(loopId)).failed_in_a_row).toBe(0);
});

databaseTest('the run of a chat: its budget, its zone and the run before', async () => {
  const loopId = await addLoop();
  await runOnce(await addLoop(), { finish: { say: 'Words of another loop' } });
  const first = await startRun(loopId);
  expect(await loopRuns.ofChat(first.chat_id)).toEqual({
    budgetUsd: 5,
    timeZone: 'Asia/Kolkata',
    runBefore: undefined,
    onFinish: expect.any(Function),
  });
  await endReply(first.chat_id, { finish: ownWords });
  await settle(first.chat_id);
  clock = minutesAfter(NOW, 10);
  const second = await startRun(loopId);
  expect(await loopRuns.ofChat(second.chat_id)).toMatchObject({
    budgetUsd: 4.5,
    runBefore: { at: NOW, result: 'said', words: ownWords.say },
  });
});

databaseTest(
  'the run of a chat: none for a chat of the owner, and no run without money',
  async () => {
    expect(await loopRuns.ofChat(await store.createChat())).toBeUndefined();
    const loopId = await addLoop();
    const { chat_id: chatId } = await startRun(loopId);
    await pool.query('update loop_runs set reserved_usd = null');
    await expect(loopRuns.ofChat(chatId)).rejects.toThrow('no money');
  },
);

databaseTest('a finish after the end of the run is not kept', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  const run = await loopRuns.ofChat(chatId);
  await endReply(chatId);
  await settle(chatId);
  await expect(run?.onFinish(ownWords)).rejects.toThrow('has ended');
  expect((await readRun(loopId)).words).toBeNull();
});

databaseTest('a settle that is cut off changes nothing', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId);
  await endReply(chatId, { finish: ownWords });
  // The last statement of the settle fails.
  await pool.query('alter table loops add constraint no_telling check (tell_kind is null)');
  await expect(loopRuns.settle(chatId)).rejects.toThrow('no_telling');
  expect(await readRun(loopId)).toMatchObject({ state: 'running', reserved_usd: '5' });
  await pool.query('alter table loops drop constraint no_telling');
  await settle(chatId);
  expect((await readRun(loopId)).result).toBe('said');
});
