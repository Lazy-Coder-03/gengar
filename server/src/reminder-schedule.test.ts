import { Pool, type PoolClient } from 'pg';
import { afterEach, beforeEach, expect, type MockInstance, test, vi } from 'vitest';
import { applyMigrations } from './migrate.ts';
import { createReminderSchedule } from './reminder-schedule.ts';
import { createReminders, type ReminderWish } from './reminders.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const SECOND = 1000;
const DAY = 24 * 60 * 60 * SECOND;
const TICK_PAUSE = 15 * SECOND;

const NOW = new Date('2026-12-31T12:34:00Z');
const kolkata = (dayAndTime: string) => new Date(`${dayAndTime}:00+05:30`);

const once: ReminderWish = {
  words: 'Call the electrician',
  day: '2027-01-01',
  timeOfDay: '09:00',
  repeat: 'none',
};
const daily: ReminderWish = { ...once, words: 'Water the basil', repeat: 'day' };

let pool: Pool;
let dropSchema: () => Promise<void>;
let clock: Date;
let reminders: ReturnType<typeof createReminders>;
let logged: MockInstance<typeof console.error>;

beforeEach(async () => {
  clock = NOW;
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  // Every write of a due time, also one of the time that stood there before.
  await pool.query(`
    create table claims (reminder_id bigint, due_at timestamptz);
    create function note_claim() returns trigger language plpgsql as $$
    begin
      insert into claims values (new.id, new.due_at);
      return null;
    end $$;
    create trigger note_claim after update of due_at on reminders
      for each row execute function note_claim()`);
  reminders = createReminders({ pool, now: () => clock });
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (url === undefined) return;
  await dropSchema();
});

const scheduleOn = (database: Pool) => createReminderSchedule({ pool: database, now: () => clock });

/** A tick logs its error and does not throw it, so the log is asked. */
async function tick(): Promise<void> {
  await scheduleOn(pool).tick();
  expect(logged).not.toHaveBeenCalled();
}

async function make(wish: ReminderWish): Promise<string> {
  const outcome = await reminders.make(wish);
  if ('refused' in outcome) throw new Error(outcome.sentence);
  return outcome.reminder.id;
}

async function makeMany(count: number, wish: ReminderWish): Promise<string[]> {
  const ids: string[] = [];
  for (let number = 0; number < count; number += 1) ids.push(await make(wish));
  return ids;
}

async function readRow(id: string) {
  const { rows } = await pool.query('select * from reminders where id = $1', [id]);
  return rows[0];
}

async function readClaims(): Promise<{ id: string; dueAt: Date }[]> {
  const { rows } = await pool.query(
    'select reminder_id as id, due_at as "dueAt" from claims order by due_at, reminder_id',
  );
  return rows;
}

databaseTest('claimed once: a due reminder becomes due once', async () => {
  const id = await make(once);
  const dueAt = kolkata('2027-01-01T09:00');

  clock = new Date(dueAt.getTime() - 1);
  await tick();
  expect(await readRow(id)).toMatchObject({ is_due: false, due_at: null, next_due_at: dueAt });

  clock = dueAt;
  await tick();
  const claimed = await readRow(id);
  expect(claimed).toMatchObject({
    is_due: true,
    is_late: false,
    due_at: dueAt,
    next_due_at: null,
    notify_at: dueAt,
    done_at: null,
    send_started_at: null,
    send_result: null,
    ended_at: null,
  });

  clock = new Date(dueAt.getTime() + DAY);
  await tick();
  expect(await readRow(id)).toEqual(claimed);
  expect(await readClaims()).toEqual([{ id, dueAt }]);
});

databaseTest('claimed once: a new time forgets what became of the last', async () => {
  const [sentId = '', doneId = ''] = await makeMany(2, daily);
  clock = kolkata('2027-01-01T09:00');
  await tick();
  await pool.query(
    `update reminders set is_late = true, send_started_at = $2, send_result = 'sent' where id = $1`,
    [sentId, clock],
  );
  await reminders.markDone(doneId, clock);

  const dueAt = kolkata('2027-01-02T09:00');
  clock = new Date(dueAt.getTime() + TICK_PAUSE);
  await tick();
  for (const id of [sentId, doneId]) {
    expect(await readRow(id)).toMatchObject({
      is_due: true,
      is_late: false,
      due_at: dueAt,
      next_due_at: kolkata('2027-01-03T09:00'),
      notify_at: dueAt,
      done_at: null,
      send_started_at: null,
      send_result: null,
    });
  }
});

databaseTest('missed many times: only the last of 40 times is claimed', async () => {
  const id = await make(daily);
  // The 40th time has come at this very moment.
  const dueAt = kolkata('2027-02-09T09:00');
  clock = dueAt;
  await tick();
  expect(await readRow(id)).toMatchObject({
    is_due: true,
    due_at: dueAt,
    notify_at: dueAt,
    next_due_at: kolkata('2027-02-10T09:00'),
  });
  expect(await readClaims()).toEqual([{ id, dueAt }]);
});

databaseTest(
  'missed many times: weekdays and the zone of the row decide the last time',
  async () => {
    const weeklyId = await make({ ...once, repeat: 'week', weekDays: [1, 4] });
    const newYorkId = await make(daily);
    await pool.query("update reminders set time_zone = 'America/New_York' where id = $1", [
      newYorkId,
    ]);
    // New York changed its clocks on Sunday 14 March, so 09:00 is 13:00 UTC from then on.
    clock = new Date('2027-03-16T14:00:00Z');
    await tick();
    expect(await readRow(weeklyId)).toMatchObject({
      due_at: kolkata('2027-03-15T09:00'),
      next_due_at: kolkata('2027-03-18T09:00'),
    });
    expect(await readRow(newYorkId)).toMatchObject({
      due_at: new Date('2027-03-16T13:00:00Z'),
      next_due_at: new Date('2027-03-17T13:00:00Z'),
    });
  },
);

databaseTest('more than a batch: 120 due ones in one tick', async () => {
  const ids = await makeMany(120, once);
  // A changed row lies behind the others in the table, and still belongs to the first batch.
  await reminders.change(ids[0] ?? '', { ...once, words: 'Call the plumber' });
  const dueAt = kolkata('2027-01-01T09:00');
  clock = dueAt;
  await tick();
  expect(await readClaims()).toEqual(ids.map((id) => ({ id, dueAt })));
});

databaseTest('a paused or an ended one is never claimed', async () => {
  const pausedId = await make(daily);
  const deletedId = await make(daily);
  await reminders.pause(pausedId);
  await reminders.delete(deletedId);
  const before = [await readRow(pausedId), await readRow(deletedId)];
  clock = kolkata('2027-01-03T10:00');
  await tick();
  expect([await readRow(pausedId), await readRow(deletedId)]).toEqual(before);
  expect(await readClaims()).toEqual([]);
});

databaseTest('a time up to the newest claimed one is refused and not taken again', async () => {
  const dueAt = kolkata('2027-01-01T09:00');
  const refusedIds = await makeMany(60, once);
  await pool.query('update reminders set due_at = $1', [kolkata('2027-01-05T09:00')]);
  await pool.query('update reminders set due_at = $2 where id = $1', [refusedIds[0], dueAt]);
  await pool.query('delete from claims');
  const id = await make(once);
  clock = dueAt;
  // Without an end of its batches this tick runs into the limit of the test.
  await tick();
  expect(await readClaims()).toEqual([{ id, dueAt }]);
});

databaseTest('a reminder that an act holds is left to the next tick', async () => {
  const [heldId = '', otherId = ''] = await makeMany(2, once);
  const dueAt = kolkata('2027-01-01T09:00');
  clock = dueAt;
  const holder = await pool.connect();
  try {
    await holder.query('begin');
    await holder.query('select from reminders where id = $1 for update', [heldId]);
    // A tick that waits for the row runs into the limit of the test.
    await tick();
    expect(await readClaims()).toEqual([{ id: otherId, dueAt }]);
    await holder.query('commit');
  } finally {
    holder.release(true);
  }
  await tick();
  expect(await readClaims()).toEqual([
    { id: heldId, dueAt },
    { id: otherId, dueAt },
  ]);
});

databaseTest('gone after 7 days', async () => {
  const deletedId = await make(daily);
  const keptId = await make({ ...once, day: '2028-01-01' });
  await reminders.delete(deletedId);

  clock = new Date(NOW.getTime() + 7 * DAY - SECOND);
  await tick();
  expect(await readRow(deletedId)).toMatchObject({ words: daily.words, ended_at: NOW });

  clock = new Date(NOW.getTime() + 7 * DAY + 1);
  await tick();
  expect(await readRow(deletedId)).toBeUndefined();
  expect(await readRow(keptId)).toMatchObject({ ended_at: null });
});

databaseTest('two servers claim once', { timeout: 60_000 }, async () => {
  const otherPool = new Pool({ connectionString: url, options: pool.options.options });
  try {
    const schedules = [scheduleOn(pool), scheduleOn(otherPool)];
    const ids = await makeMany(60, daily);
    for (let round = 0; round < 100; round += 1) {
      clock = new Date(kolkata('2027-01-01T09:00').getTime() + round * DAY);
      // Both servers also have the same rows to remove.
      await pool.query(
        `insert into reminders (words, day, time_of_day, repeat, made_at, ended_at)
         select 'Ended', '2026-01-01', '09:00', 'none', $1, $1 from generate_series(1, 20)`,
        [new Date(clock.getTime() - 8 * DAY)],
      );
      await Promise.all(schedules.map((schedule) => schedule.tick()));
      const { rows } = await pool.query(
        'select reminder_id as id from claims where due_at = $1 order by reminder_id',
        [clock],
      );
      expect(rows.map(({ id }) => id)).toEqual(ids);
    }
    // A deadlock would be logged as 40P01.
    expect(logged).not.toHaveBeenCalled();
    expect(await readClaims()).toHaveLength(60 * 100);
    const { rows } = await pool.query('select from reminders');
    expect(rows).toHaveLength(60);
  } finally {
    await otherPool.end();
  }
});

/** The pool of a server that ends before its statement of this number. */
function poolCutOffBefore(stopNumber: number) {
  let count = 0;
  async function run(client: PoolClient, statement: string, values?: unknown[]) {
    count += 1;
    if (count === stopNumber) {
      // Ends once the database has rolled back and let go of its locks, as after a crash.
      await client.end();
      throw new Error('Cut off');
    }
    return client.query(statement, values);
  }
  async function connect() {
    const client = await pool.connect();
    return {
      on: () => client,
      removeListener: () => client,
      release: (error?: boolean) => client.release(error),
      query: (statement: string, values?: unknown[]) => run(client, statement, values),
    };
  }
  async function query(statement: string, values?: unknown[]) {
    const client = await connect();
    try {
      return await client.query(statement, values);
    } finally {
      client.release(true);
    }
  }
  return { cutOffPool: { connect, query } as unknown as Pool, isCutOff: () => count >= stopNumber };
}

databaseTest('a claim cut off', { timeout: 30_000 }, async () => {
  let stopNumber = 1;
  for (; ; stopNumber += 1) {
    await pool.query('truncate reminders, claims');
    clock = NOW;
    const endedId = await make(daily);
    await reminders.delete(endedId);
    clock = new Date(NOW.getTime() + 8 * DAY);
    const ids = await makeMany(2, { ...daily, day: '2027-01-10' });
    const dueAt = kolkata('2027-01-10T09:00');
    clock = dueAt;

    const { cutOffPool, isCutOff } = poolCutOffBefore(stopNumber);
    await scheduleOn(cutOffPool).tick();
    if (!isCutOff()) break;
    const claimedBefore = await readClaims();
    expect([0, 2], `cut off before statement ${stopNumber}`).toContain(claimedBefore.length);

    await scheduleOn(pool).tick();
    expect(await readClaims()).toEqual(ids.map((id) => ({ id, dueAt })));
    expect(await readRow(endedId)).toBeUndefined();
  }
  // begin, select, an update for each of the two, commit and the removal.
  expect(stopNumber).toBe(7);
  expect(logged).toHaveBeenCalledTimes(6);
});

const DUE_ROW = {
  id: '7',
  day: '2027-01-01',
  timeOfDay: '09:00',
  timeZone: 'Asia/Kolkata',
  repeat: 'none',
  weekDays: null,
  nextDueAt: kolkata('2027-01-01T09:00'),
};

/** A database with one due reminder. `answer` is waited for before each connection. */
function createFakePool(answer: () => Promise<void> = async () => {}) {
  const statements: string[] = [];
  const query = vi.fn(async (statement: string) => {
    statements.push(statement.trim().split(/\s/)[0] ?? '');
    return { rows: statement.trim().startsWith('select') ? [DUE_ROW] : [] };
  });
  const connect = vi.fn(async () => {
    await answer();
    return { query, on: () => {}, removeListener: () => {}, release: () => {} };
  });
  return { fakePool: { connect, query } as unknown as Pool, connect, statements };
}

const ONE_TICK = ['begin', 'select', 'update', 'commit', 'delete'];

test('a start ticks at once and every 15 seconds until the stop', async () => {
  vi.useFakeTimers();
  clock = DUE_ROW.nextDueAt;
  const { fakePool, statements } = createFakePool();
  const schedule = scheduleOn(fakePool);
  schedule.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(statements).toEqual(ONE_TICK);
  await vi.advanceTimersByTimeAsync(TICK_PAUSE - 1);
  expect(statements).toEqual(ONE_TICK);
  await vi.advanceTimersByTimeAsync(1);
  expect(statements).toEqual([...ONE_TICK, ...ONE_TICK]);
  await schedule.stop();
  expect(vi.getTimerCount()).toBe(0);
});

test('the timer is unreferenced', async () => {
  vi.useFakeTimers();
  const setTimer = vi.spyOn(globalThis, 'setInterval');
  const schedule = scheduleOn(createFakePool().fakePool);
  schedule.start();
  expect(setTimer).toHaveBeenCalledOnce();
  expect(setTimer.mock.results[0]?.value.hasRef()).toBe(false);
  await schedule.stop();
});

test('no tick beside a tick', async () => {
  vi.useFakeTimers();
  const slow = Promise.withResolvers<void>();
  const { fakePool, connect } = createFakePool(() => slow.promise);
  const schedule = scheduleOn(fakePool);
  schedule.start();
  await vi.advanceTimersByTimeAsync(3 * TICK_PAUSE);
  expect(connect).toHaveBeenCalledOnce();
  slow.resolve();
  await vi.advanceTimersByTimeAsync(TICK_PAUSE);
  expect(connect).toHaveBeenCalledTimes(2);
  await schedule.stop();
});

test('a failed tick is logged without its text, and the next one claims', async () => {
  vi.useFakeTimers();
  clock = DUE_ROW.nextDueAt;
  const { fakePool, connect, statements } = createFakePool();
  const failure = Object.assign(new Error('Call the electrician'), { code: '57P01' });
  connect.mockRejectedValueOnce(failure);
  const schedule = scheduleOn(fakePool);
  schedule.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(statements).toEqual([]);
  expect(logged.mock.calls).toEqual([['Reminders could not be claimed or removed (57P01)']]);
  await vi.advanceTimersByTimeAsync(TICK_PAUSE);
  expect(statements).toEqual(ONE_TICK);
  expect(logged).toHaveBeenCalledOnce();
  await schedule.stop();
});

test('stop waits for the tick', async () => {
  vi.useFakeTimers();
  clock = DUE_ROW.nextDueAt;
  const slow = Promise.withResolvers<void>();
  const { fakePool, statements } = createFakePool(() => slow.promise);
  const schedule = scheduleOn(fakePool);
  schedule.start();
  let isStopped = false;
  const stopping = schedule.stop().then(() => {
    isStopped = true;
  });
  await vi.advanceTimersByTimeAsync(2 * TICK_PAUSE);
  expect(isStopped).toBe(false);
  slow.resolve();
  await stopping;
  expect(statements).toEqual(ONE_TICK);
});
