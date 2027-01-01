import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { inTransaction } from './database.ts';
import { createLoopMoney, type LoopMoney, lockMoney } from './loop-money.ts';
import { createLoops } from './loops.ts';
import { applyMigrations } from './migrate.ts';
import { createStore } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const CREDIT_USD = 200;
// The cycle starts on the 10th, so it is no month of the calendar.
const CYCLE_START = new Date('2027-01-10T00:00:00Z');
const CYCLE_END = new Date('2027-02-10T00:00:00Z');
const NOW = new Date('2027-01-20T05:00:00Z');
const MANY_ROUNDS = { timeout: 90_000 };
const secondBefore = (time: Date) => new Date(time.getTime() - 1000);

// A test of many rounds takes longer beside other work, and so does the wait for a lock.
vi.setConfig({ testTimeout: 20_000, expect: { poll: { timeout: 10_000 } } });

let pool: Pool;
let dropSchema: () => Promise<void>;
let clock: Date;
let money: LoopMoney;

beforeEach(async () => {
  clock = NOW;
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  money = createLoopMoney({
    pool,
    credit: { sizeUsd: CREDIT_USD, cycleDay: 10 },
    now: () => clock,
  });
});

afterEach(async () => {
  if (url === undefined) return;
  await dropSchema();
});

async function addLoop(monthLimitUsd = 5): Promise<string> {
  const { rows } = await pool.query(
    `insert into loops (name, task, when_kind, last_day, next_run_at, made_at, month_limit_usd)
     values ('Free disk space', 'Look at each disk.', 'self', '2027-03-31', $1, $1, $2)
     returning id`,
    [NOW, monthLimitUsd],
  );
  return rows[0].id;
}

/** A chat of the owner, or that of a run when it has a loop. */
async function addChat(loopId: string | null = null): Promise<string> {
  const { rows } = await pool.query('insert into chats (loop_id) values ($1) returning id', [
    loopId,
  ]);
  return rows[0].id;
}

async function addEndedRun(loopId: string): Promise<string> {
  const chatId = await addChat(loopId);
  await pool.query(
    `insert into loop_runs (loop_id, chat_id, started_at, ended_at, state, result)
     values ($1, $2, $3, $3, 'ended', 'said')`,
    [loopId, chatId, NOW],
  );
  return chatId;
}

/** A run under way that may still spend this much. */
async function addReserve(loopId: string, reservedUsd: number): Promise<string> {
  const { rows } = await pool.query(
    `insert into loop_runs (loop_id, chat_id, started_at, state, reserved_usd)
     values ($1, $2, $3, 'running', $4) returning id`,
    [loopId, await addChat(loopId), NOW, reservedUsd],
  );
  return rows[0].id;
}

const addReply = (chatId: string, costUsd: number | null, finishedAt = NOW) =>
  pool.query(
    `insert into messages (chat_id, role, status, model, cost_usd, finished_at)
     values ($1, 'assistant', 'done', 'haiku', $2, $3)`,
    [chatId, costUsd, finishedAt],
  );

const addRunningReply = (chatId: string, costSoFarUsd: number | null) =>
  pool.query(
    `insert into messages (chat_id, role, status, model, cost_so_far_usd)
     values ($1, 'assistant', 'running', 'opus', $2)`,
    [chatId, costSoFarUsd],
  );

const endRunningReplies = () =>
  pool.query(
    `update messages set status = 'done', cost_usd = cost_so_far_usd, finished_at = $1
     where status = 'running'`,
    [NOW],
  );

const addExplanation = (chatId: string, costUsd: number, finishedAt = NOW) =>
  pool.query(
    `insert into side_calls (chat_id, kind, model, cost_usd, finished_at)
     values ($1, 'explanation', 'haiku', $2, $3)`,
    [chatId, costUsd, finishedAt],
  );

const spend = async (loopId: string, costUsd: number) =>
  addReply(await addEndedRun(loopId), costUsd);

const reserveFor = (loopId: string) =>
  inTransaction(pool, async (client) => {
    await lockMoney(client);
    return money.reserveFor(client, loopId);
  });

const stoppedBy = (limit: 'own' | 'all' | 'credit') => ({ stoppedBy: limit, goesOnAt: CYCLE_END });

databaseTest("a loop's month", async () => {
  const loopId = await addLoop();
  const otherLoopId = await addLoop();
  expect(await money.monthOf(loopId)).toBe(0);

  const chatId = await addEndedRun(loopId);
  await addReply(chatId, 0.1);
  await addReply(chatId, 0.2);
  await addReply(chatId, null);
  await addExplanation(chatId, 0.05);
  await spend(loopId, 1);
  await spend(otherLoopId, 2);
  await addReply(await addChat(), 4);
  expect(await money.monthOf(loopId)).toBe(1.35);
  expect(await money.monthOf(otherLoopId)).toBe(2);
});

databaseTest("all loops' month", async () => {
  expect(await money.monthOfAll()).toBe(0);
  const chatId = await addEndedRun(await addLoop());
  await addReply(chatId, 0.1);
  await addExplanation(chatId, 0.2);
  await spend(await addLoop(), 1);
  const ownersChatId = await addChat();
  await addReply(ownersChatId, 4);
  await addExplanation(ownersChatId, 8);
  // What deleted chats have left: that of a run, and that of the owner.
  await pool.query(
    `insert into side_calls (kind, model, cost_usd, finished_at)
     values ('loop_run', 'haiku', 0.5, $1), ('reply', 'haiku', 16, $1)`,
    [NOW],
  );
  expect(await money.monthOfAll()).toBe(1.8);
});

databaseTest('the reserve', async () => {
  const loopId = await addLoop(5);
  await spend(loopId, 1.5);
  // All that is left of the smallest of the three.
  expect(await reserveFor(loopId)).toEqual({ budgetUsd: 3.5 });
  await money.setAllLimit(3);
  expect(await reserveFor(loopId)).toEqual({ budgetUsd: 1.5 });
  await addReply(await addChat(), 198);
  expect(await reserveFor(loopId)).toEqual({ budgetUsd: 0.5 });

  const runId = await addReserve(await addLoop(), 0.2);
  expect(await reserveFor(loopId)).toEqual({ budgetUsd: 0.3 });
  await inTransaction(pool, async (client) => {
    await lockMoney(client);
    await money.release(client, runId);
  });
  expect(await reserveFor(loopId)).toEqual({ budgetUsd: 0.5 });

  await expect(reserveFor('999')).rejects.toThrow('Loop 999 does not exist');
});

databaseTest('a release leaves the reserves of other runs', async () => {
  const runId = await addReserve(await addLoop(), 1);
  const otherRunId = await addReserve(await addLoop(), 2);
  await inTransaction(pool, (client) => money.release(client, runId));
  const { rows } = await pool.query(
    'select id, reserved_usd::float as "reservedUsd" from loop_runs order by id',
  );
  expect(rows).toEqual([
    { id: runId, reservedUsd: null },
    { id: otherRunId, reservedUsd: 2 },
  ]);
});

databaseTest('the last cent of its own limit', async () => {
  const loopId = await addLoop(5);
  await spend(loopId, 4.99);
  expect(await reserveFor(loopId)).toEqual({ budgetUsd: 0.01 });
  await spend(loopId, 0.0001);
  expect(await reserveFor(loopId)).toEqual(stoppedBy('own'));
  await spend(loopId, 0.0099);
  expect(await reserveFor(loopId)).toEqual(stoppedBy('own'));
  // Another loop has its own month.
  expect(await reserveFor(await addLoop(5))).toEqual({ budgetUsd: 5 });
});

databaseTest('the last cent of the limit for all', async () => {
  const loopId = await addLoop(5);
  const otherLoopId = await addLoop(50);
  await spend(otherLoopId, 49.99);
  expect(await reserveFor(loopId)).toEqual({ budgetUsd: 0.01 });
  await spend(otherLoopId, 0.01);
  expect(await reserveFor(loopId)).toEqual(stoppedBy('all'));
});

databaseTest('the last cent of the credit', async () => {
  const loopId = await addLoop(5);
  const ownersChatId = await addChat();
  await addReply(ownersChatId, 199.99);
  expect(await reserveFor(loopId)).toEqual({ budgetUsd: 0.01 });
  await addReply(ownersChatId, 0.01);
  expect(await reserveFor(loopId)).toEqual(stoppedBy('credit'));
});

databaseTest(
  'of several limits the widest is named, since raising another helps nothing',
  async () => {
    const loopId = await addLoop(5);
    await spend(loopId, 5);
    await money.setAllLimit(5);
    expect(await reserveFor(loopId)).toEqual(stoppedBy('all'));
    await addReply(await addChat(), 195);
    expect(await reserveFor(loopId)).toEqual(stoppedBy('credit'));
  },
);

databaseTest('the last second', async () => {
  const loopId = await addLoop(5);
  const chatId = await addEndedRun(loopId);
  await addReply(chatId, 1, secondBefore(CYCLE_START));
  await addReply(chatId, 2, CYCLE_START);
  await addExplanation(chatId, 0.5, secondBefore(CYCLE_END));
  await addReply(chatId, 0.25, CYCLE_END);
  await addExplanation(chatId, 0.125, CYCLE_END);

  clock = secondBefore(CYCLE_END);
  expect(await money.monthOf(loopId)).toBe(2.5);
  expect(await money.monthOfAll()).toBe(2.5);
  expect(await reserveFor(loopId)).toEqual({ budgetUsd: 2.5 });
  clock = CYCLE_END;
  expect(await money.monthOf(loopId)).toBe(0.375);
  expect(await money.monthOfAll()).toBe(0.375);
  expect(await reserveFor(loopId)).toEqual({ budgetUsd: 4.625 });
});

/** Until a transaction waits for an advisory lock that this connection holds. */
async function untilOneWaitsFor(processId: number): Promise<void> {
  const waiting = `select from pg_locks where locktype = 'advisory' and not granted
    and $1 = any(pg_blocking_pids(pid))`;
  await expect.poll(async () => (await pool.query(waiting, [processId])).rowCount).toBe(1);
}

databaseTest('two reserves at once', async () => {
  const first = await addLoop();
  const second = await addLoop();
  await spend(await addLoop(50), 49.99);

  let secondAnswer: ReturnType<typeof reserveFor> | undefined;
  const firstAnswer = await inTransaction(pool, async (client) => {
    await lockMoney(client);
    const answer = await money.reserveFor(client, first);
    const { rows } = await client.query('select pg_backend_pid() as pid');
    // The second asks while the reserve of the first is not stored yet.
    secondAnswer = reserveFor(second);
    await untilOneWaitsFor(rows[0].pid);
    await client.query(
      `with chat as (insert into chats (loop_id) values ($1) returning id)
       insert into loop_runs (loop_id, chat_id, started_at, state, reserved_usd)
       select $1, id, $2, 'running', 0.01 from chat`,
      [first, NOW],
    );
    return answer;
  });
  expect(firstAnswer).toEqual({ budgetUsd: 0.01 });
  expect(await secondAnswer).toEqual({ busy: true });
});

databaseTest('an act on a loop waits for the end of a reserve', async () => {
  const loopId = await addLoop();
  const loops = createLoops({ pool, now: () => clock, creditSizeUsd: CREDIT_USD });
  for (const act of [() => loops.pause(loopId), () => money.setAllLimit(40)]) {
    let outcome: Promise<unknown> | undefined;
    await inTransaction(pool, async (client) => {
      await lockMoney(client);
      await money.reserveFor(client, loopId);
      const { rows } = await client.query('select pg_backend_pid() as pid');
      outcome = act();
      await untilOneWaitsFor(rows[0].pid);
    });
    expect(await outcome).not.toHaveProperty('refused');
  }
});

databaseTest('a reserve waits for the end of an act on a loop', async () => {
  const loopId = await addLoop();
  const loops = createLoops({ pool, now: () => clock, creditSizeUsd: CREDIT_USD });
  let act: Promise<unknown> | undefined;
  let reserve: Promise<unknown> | undefined;
  await inTransaction(pool, async (client) => {
    // The act has the money lock and stands still at the row of its loop.
    await client.query('select id from loops where id = $1 for update', [loopId]);
    const { rows } = await client.query('select pg_backend_pid() as pid');
    act = loops.pause(loopId);
    const blocked = 'select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid))';
    const readBlocked = async () => (await pool.query(blocked, [rows[0].pid])).rows;
    await expect.poll(readBlocked).toHaveLength(1);
    const [acting] = await readBlocked();
    reserve = reserveFor(loopId);
    await untilOneWaitsFor(acting.pid);
  });
  expect(await act).not.toHaveProperty('refused');
  expect(await reserve).toEqual({ budgetUsd: 5 });
});

databaseTest('held only by a reserve: the limit for all', async () => {
  const loopId = await addLoop();
  const otherLoopId = await addLoop(50);
  await spend(otherLoopId, 20);
  const runId = await addReserve(otherLoopId, 30);
  expect(await reserveFor(loopId)).toEqual({ busy: true });

  // The same sum, spent.
  await inTransaction(pool, (client) => money.release(client, runId));
  await spend(otherLoopId, 30);
  expect(await reserveFor(loopId)).toEqual(stoppedBy('all'));
});

databaseTest('held only by a reserve: the credit', async () => {
  const loopId = await addLoop();
  const otherLoopId = await addLoop(50);
  await addReply(await addChat(), 170);
  const runId = await addReserve(otherLoopId, 30);
  expect(await reserveFor(loopId)).toEqual({ busy: true });

  await inTransaction(pool, (client) => money.release(client, runId));
  await spend(otherLoopId, 30);
  expect(await reserveFor(loopId)).toEqual(stoppedBy('credit'));
});

databaseTest('held only by a running reply of a chat: the credit', async () => {
  const loopId = await addLoop();
  const ownersChatId = await addChat();
  await addReply(ownersChatId, 195);
  await addRunningReply(await addChat(), null);
  expect(await reserveFor(loopId)).toEqual({ budgetUsd: 5 });
  await addRunningReply(ownersChatId, 4);
  expect(await reserveFor(loopId)).toEqual({ budgetUsd: 1 });
  // A reply that has ended keeps its cost so far, which must not count beside its cost.
  await endRunningReplies();
  expect(await reserveFor(loopId)).toEqual({ budgetUsd: 1 });
  // What the reply of a run has cost so far is within its reserve.
  await addRunningReply(await addChat(await addLoop()), 0.5);
  expect(await reserveFor(loopId)).toEqual({ budgetUsd: 1 });
  await addRunningReply(await addChat(), 1);
  expect(await reserveFor(loopId)).toEqual({ busy: true });

  await endRunningReplies();
  expect(await reserveFor(loopId)).toEqual(stoppedBy('credit'));
});

databaseTest('a cost that is no number gives no budget', async () => {
  const loopId = await addLoop();
  const otherLoopId = await addLoop();
  const broken = [
    async () => addReply(await addChat(), Number.NaN),
    () => spend(otherLoopId, Number.NaN),
    () => spend(loopId, Number.NaN),
    async () => addRunningReply(await addChat(), Number.NaN),
    () => addReserve(otherLoopId, Number.NaN),
  ];
  for (const addBroken of broken) {
    await pool.query('delete from messages');
    expect(await reserveFor(loopId)).toEqual({ budgetUsd: 5 });
    await addBroken();
    await expect(reserveFor(loopId)).rejects.toThrow('A stored cost is no number');
  }
});

databaseTest('held only by a reserve: the last cent of all three', async () => {
  const loopId = await addLoop(5);
  await spend(loopId, 4.99);
  await money.setAllLimit(5);
  await addReply(await addChat(), 195);
  await addReserve(await addLoop(), 0.01);
  expect(await reserveFor(loopId)).toEqual({ busy: true });
});

databaseTest(
  'a loop at its own limit is at it, also while another run holds the rest',
  async () => {
    const loopId = await addLoop(5);
    await spend(loopId, 5);
    await addReserve(await addLoop(50), 45);
    expect(await reserveFor(loopId)).toEqual(stoppedBy('own'));
  },
);

databaseTest('counted after the removal', async () => {
  const store = createStore(pool);
  const loopId = await addLoop();
  const chatId = await addEndedRun(loopId);
  await addReply(chatId, 1);
  await addReply(chatId, 2, secondBefore(CYCLE_START));
  await addExplanation(chatId, 0.5);
  const ownersChatId = await addChat();
  await addReply(ownersChatId, 4);
  await addExplanation(ownersChatId, 8);
  expect(await money.monthOfAll()).toBe(1.5);
  expect(await store.readCostSince(CYCLE_START)).toBe(13.5);

  await store.deleteChat(chatId);
  await store.deleteChat(ownersChatId);
  expect(await money.monthOfAll()).toBe(1.5);
  expect(await store.readCostSince(CYCLE_START)).toBe(13.5);
});

databaseTest('a removal and the acts on its loop at once, 100 rounds', MANY_ROUNDS, async () => {
  const store = createStore(pool);
  const loopId = await addLoop(50);
  for (let round = 0; round < 100; round += 1) {
    const chatId = await addEndedRun(loopId);
    await addReply(chatId, 0.01);
    const release = inTransaction(pool, async (client) => {
      await lockMoney(client);
      await client.query('select id from loops where id = $1 for update', [loopId]);
      await money.reserveFor(client, loopId);
      const { rows } = await client.query('select id from loop_runs where chat_id = $1', [chatId]);
      if (rows[0]) await money.release(client, rows[0].id);
    });
    await Promise.all([release, store.deleteChat(chatId)]);
  }
  expect(await money.monthOfAll()).toBe(1);
});

// At once the act is mostly over before the removal comes to the row of the run.
databaseTest('a removal waits for no row of a loop but that of the run', async () => {
  const store = createStore(pool);
  const loopId = await addLoop();
  const firstChatId = await addEndedRun(loopId);
  const secondChatId = await addEndedRun(loopId);
  let isFirstGone = false;
  let secondRemoval: Promise<void> | undefined;
  await inTransaction(pool, async (client) => {
    await lockMoney(client);
    await client.query('select id from loops where id = $1 for update', [loopId]);
    void store.deleteChat(firstChatId).then(() => {
      isFirstGone = true;
    });
    await expect.poll(() => isFirstGone).toBe(true);

    const { rows } = await client.query(
      `select id, pg_backend_pid() as pid from loop_runs where chat_id = $1 for update`,
      [secondChatId],
    );
    secondRemoval = store.deleteChat(secondChatId);
    const blocked = 'select from pg_stat_activity where $1 = any(pg_blocking_pids(pid))';
    await expect.poll(async () => (await pool.query(blocked, [rows[0].pid])).rowCount).toBe(1);
    // The removal holds the chat and its messages by now, and the act must need neither.
    await money.reserveFor(client, loopId);
    await money.release(client, rows[0].id);
  });
  await secondRemoval;
  expect((await pool.query('select from loop_runs')).rowCount).toBe(0);
});

databaseTest('limit for all at its edges', async () => {
  const readLimit = async () =>
    (await pool.query('select all_limit_usd from loop_settings')).rows[0].all_limit_usd;
  for (const usd of [1, CREDIT_USD]) {
    expect(await money.setAllLimit(usd)).toEqual({ limitUsd: usd });
    expect(await readLimit()).toBe(usd);
  }
  for (const usd of [0, -1, 1.5, CREDIT_USD + 1, Number.NaN]) {
    expect(await money.setAllLimit(usd)).toEqual({
      refused: 'wrong_field',
      sentence:
        'The limit for all loops is in whole dollars, from $1.00 up to the credit, $200.00.',
    });
  }
  expect(await readLimit()).toBe(CREDIT_USD);
});

databaseTest('lowered under what is used', async () => {
  const loopId = await addLoop();
  const otherLoopId = await addLoop();
  await spend(loopId, 3);
  expect(await reserveFor(otherLoopId)).toEqual({ budgetUsd: 5 });
  await money.setAllLimit(2);
  expect(await reserveFor(loopId)).toEqual(stoppedBy('all'));
  expect(await reserveFor(otherLoopId)).toEqual(stoppedBy('all'));
});
