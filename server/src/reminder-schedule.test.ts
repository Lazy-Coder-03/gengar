import { Pool, type PoolClient } from 'pg';
import { afterEach, beforeEach, expect, type MockInstance, test, vi } from 'vitest';
import { applyMigrations } from './migrate.ts';
import { createPushDevices } from './push-devices.ts';
import type { PushMode } from './push-endpoint.ts';
import { createPushKey, type PushKey } from './push-key.ts';
import { createPushSender, type PushSender } from './push-sender.ts';
import { createReminderSchedule } from './reminder-schedule.ts';
import { createReminders, type ReminderWish } from './reminders.ts';
import {
  createStandInDevice,
  createStandInPushService,
  type StandInDevice,
  type StandInPushRequest,
  type StandInPushService,
} from './stand-in-push-service.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const SECOND = 1000;
const DAY = 24 * 60 * 60 * SECOND;
const TICK_PAUSE = 15 * SECOND;
const MINUTE = 60 * SECOND;
const ADDRESS = 'https://gengar.example.com';

const realSetTimeout = globalThis.setTimeout;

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
let key: PushKey;
let service: StandInPushService;
let devices: Map<string, StandInDevice>;

beforeEach(async () => {
  clock = NOW;
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  key = await createPushKey({ pool }).read();
  service = await createStandInPushService();
  devices = new Map();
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
  // In this order, since a spy on a held timer puts the held one back.
  vi.restoreAllMocks();
  vi.useRealTimers();
  if (url !== undefined) {
    await service.close();
    await dropSchema();
  }
  expect(globalThis.setTimeout).toBe(realSetTimeout);
});

const pushMode = (): PushMode => ({ name: 'development', pushService: service.url });

/** The schedule of one server, built as at its start. */
function scheduleOn(
  database: Pool,
  sender: PushSender = createPushSender({
    key,
    publicAddress: ADDRESS,
    mode: pushMode(),
    now: () => clock,
  }),
) {
  const pushDevices = createPushDevices({ pool: database, mode: pushMode(), now: () => clock });
  return createReminderSchedule({
    pool: database,
    now: () => clock,
    devices: pushDevices,
    sender,
    publicAddress: ADDRESS,
  });
}

async function turnOn(...names: string[]): Promise<void> {
  const pushDevices = createPushDevices({ pool, mode: pushMode(), now: () => clock });
  for (const name of names) {
    const device = createStandInDevice();
    const { p256dh, auth } = device;
    const refusal = await pushDevices.turnOn({ endpoint: `${service.url}/${name}`, p256dh, auth });
    if (refusal) throw new Error(refusal.sentence);
    devices.set(`/${name}`, device);
  }
}

/** What the device shows for a request. */
function notificationIn({ path, body }: StandInPushRequest) {
  const text = devices.get(path)?.open(body);
  if (text === undefined) throw new Error('No device has this address');
  return JSON.parse(text).notification;
}

const askedPaths = () => service.requests.map(({ path }) => path).sort();
const shownTitles = () => service.requests.map((request) => notificationIn(request).title);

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
    send_started_at: dueAt,
    send_result: 'no_device',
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
      send_started_at: clock,
      send_result: 'no_device',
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
  // begin, select, an update for each of the two and commit; the settings, the devices, the note of
  // the sends and a result for each of the two; what was cut off, and the removal.
  expect(stopNumber).toBe(13);
  expect(logged).toHaveBeenCalledTimes(12);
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

const CLAIM = ['begin', 'select', 'update', 'commit'];
// The updates note what is sent and what was cut off.
const ONE_TICK = [...CLAIM, 'update', 'update', 'delete'];

/** The schedule of a server without devices, on a database that is not there. */
function scheduleOnFake(fakePool: Pool) {
  const settings = async () => ({ publicKey: '', hideWords: false, devicesOn: 0 });
  return createReminderSchedule({
    pool: fakePool,
    now: () => clock,
    devices: { settings, listOn: async () => [], stop: async () => {} },
    sender: { send: () => Promise.reject(new Error('Nothing is sent in this test')) },
    publicAddress: ADDRESS,
  });
}

test('a start ticks at once and every 15 seconds until the stop', async () => {
  vi.useFakeTimers();
  clock = DUE_ROW.nextDueAt;
  const { fakePool, statements } = createFakePool();
  const schedule = scheduleOnFake(fakePool);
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
  const schedule = scheduleOnFake(createFakePool().fakePool);
  schedule.start();
  expect(setTimer).toHaveBeenCalledOnce();
  expect(setTimer.mock.results[0]?.value.hasRef()).toBe(false);
  await schedule.stop();
});

test('no tick beside a tick', async () => {
  vi.useFakeTimers();
  const slow = Promise.withResolvers<void>();
  const { fakePool, connect } = createFakePool(() => slow.promise);
  const schedule = scheduleOnFake(fakePool);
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
  const schedule = scheduleOnFake(fakePool);
  schedule.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(statements).toEqual([]);
  expect(logged.mock.calls).toEqual([['The schedule of the reminders failed (57P01)']]);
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
  const schedule = scheduleOnFake(fakePool);
  schedule.start();
  let isStopped = false;
  const stopping = schedule.stop().then(() => {
    isStopped = true;
  });
  await vi.advanceTimersByTimeAsync(2 * TICK_PAUSE);
  expect(isStopped).toBe(false);
  slow.resolve();
  await stopping;
  // What it claimed is left to the next start, which sends it.
  expect(statements).toEqual([...CLAIM, 'update', 'delete']);
});

const NINE = kolkata('2027-01-01T09:00');

/** Repeats the check until it holds, without a timer, since those are held in these tests. */
async function until(check: () => boolean): Promise<void> {
  while (!check()) await new Promise((resolve) => setImmediate(resolve));
}

/** Holds the timers, so that a wait between two tries ends when the test says so. */
function holdTimers() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const setTimer = vi.spyOn(globalThis, 'setTimeout');
  const waits = () =>
    setTimer.mock.calls.map(([, wait]) => wait).filter((wait) => wait === 5_000 || wait === 30_000);
  return {
    waits,
    /** Lets the wait of this number begin, then all but its last millisecond pass. */
    async nearlyPass(number: number) {
      await until(() => waits().length === number);
      const requestCount = service.requests.length;
      await vi.advanceTimersByTimeAsync((waits()[number - 1] ?? 0) - 1);
      expect(service.requests).toHaveLength(requestCount);
    },
    endWait: () => vi.advanceTimersByTimeAsync(1),
  };
}

databaseTest('one request for each device', async () => {
  await turnOn('phone', 'laptop', 'tablet');
  await pool.query("update push_devices set stopped_at = $1 where endpoint like '%tablet'", [NOW]);
  const id = await make(daily);
  clock = NINE;
  await tick();
  expect(askedPaths()).toEqual(['/laptop', '/phone']);
  for (const request of service.requests) {
    const { title, body, navigate, tag, data } = notificationIn(request);
    expect({ title, body }).toEqual({ title: 'Due Fri 1 Jan 2027, 09:00', body: daily.words });
    expect(navigate).toBe(`${ADDRESS}/reminders/${id}`);
    expect(data).toEqual({ reminderId: id, dueAt: NINE.toISOString() });
    expect(request.headers).toMatchObject({ topic: tag, ttl: '86400' });
  }
  expect(await readRow(id)).toMatchObject({
    is_late: false,
    send_started_at: NINE,
    send_result: 'sent',
  });
  for (const pause of [TICK_PAUSE, 10 * MINUTE]) {
    clock = new Date(NINE.getTime() + pause);
    await tick();
  }
  expect(service.requests).toHaveLength(2);
});

databaseTest('hidden words leave the server in no request', async () => {
  await turnOn('phone');
  await pool.query('update push_settings set hide_words = true');
  await make(once);
  clock = NINE;
  await tick();
  expect(service.requests.map(notificationIn)).toMatchObject([{ body: 'Open Gengar to read it.' }]);
});

databaseTest('only what is due and has not ended is sent', async () => {
  await turnOn('phone');
  await makeMany(2, once);
  await pool.query(
    `update reminders set next_due_at = null, due_at = $1, notify_at = $1,
       is_due = id % 2 = 0, ended_at = case when id % 2 = 0 then $1::timestamptz end`,
    [NOW],
  );
  await tick();
  expect(service.requests).toEqual([]);
});

databaseTest('what cannot be sent for want of the devices is sent by the next tick', async () => {
  await turnOn('phone');
  const id = await make(once);
  clock = NINE;
  await pool.query('alter table push_devices rename auth to away');
  await scheduleOn(pool).tick();
  expect(logged.mock.calls).toEqual([['The schedule of the reminders failed (42703)']]);
  logged.mockClear();
  expect(await readRow(id)).toMatchObject({ is_due: true, send_started_at: null });
  await pool.query('alter table push_devices rename away to auth');
  await tick();
  expect(shownTitles()).toEqual(['Due Fri 1 Jan 2027, 09:00']);
});

databaseTest('a due reminder that an act holds is sent by the next tick', async () => {
  await turnOn('phone');
  const [heldId = '', otherId = ''] = await makeMany(2, once);
  clock = NINE;
  await pool.query(
    'update reminders set is_due = true, due_at = $1, notify_at = $1, next_due_at = null',
    [NINE],
  );
  const sentIds = () => service.requests.map((request) => notificationIn(request).data.reminderId);
  const holder = await pool.connect();
  try {
    await holder.query('begin');
    await holder.query('select from reminders where id = $1 for update', [heldId]);
    // A tick that waits for the row runs into the limit of the test.
    await tick();
    expect(sentIds()).toEqual([otherId]);
    await holder.query('commit');
  } finally {
    holder.release(true);
  }
  await tick();
  expect(sentIds()).toEqual([otherId, heldId]);
});

databaseTest('the send is noted before the request', async () => {
  await turnOn('phone');
  const id = await make(once);
  clock = NINE;
  const noted: unknown[] = [];
  const schedule = scheduleOn(pool, {
    async send() {
      const row = await readRow(id);
      noted.push(row.send_started_at, row.send_result);
      return 'taken';
    },
  });
  await schedule.tick();
  expect(noted).toEqual([NINE, null]);
});

databaseTest('a device that is gone is stopped, and the others are told', async () => {
  // The first one asked has an address between those of the others.
  await turnOn('phone', 'laptop', 'tablet');
  const id = await make(daily);
  clock = NINE;
  service.answerNext({ status: 410 });
  await tick();
  const { rows } = await pool.query('select endpoint from push_devices where stopped_at = $1', [
    NINE,
  ]);
  expect(rows).toEqual([{ endpoint: `${service.url}${service.requests[0]?.path}` }]);
  expect(await readRow(id)).toMatchObject({ send_result: 'sent' });

  // The others go as well, and then there is none.
  service.answerNext({ status: 404 }, { status: 404 });
  clock = new Date(NINE.getTime() + DAY);
  await tick();
  expect(await readRow(id)).toMatchObject({ send_result: 'not_delivered' });
  clock = new Date(NINE.getTime() + 2 * DAY);
  await tick();
  expect(await readRow(id)).toMatchObject({ send_result: 'no_device' });
  expect(service.requests).toHaveLength(5);
});

databaseTest('a device that is gone and cannot be stopped holds up no other', async () => {
  await turnOn('phone', 'laptop', 'tablet');
  const id = await make(daily);
  clock = NINE;
  await pool.query(
    'alter table push_devices add constraint never_stopped check (stopped_at is null)',
  );
  const { nearlyPass, endWait } = holdTimers();
  service.answerNext({ status: 410 }, { status: 503 }, { status: 201 });
  const ticking = scheduleOn(pool).tick();
  await nearlyPass(1);
  await endWait();
  await ticking;
  expect(service.requests).toHaveLength(4);
  expect(service.requests[3]?.path).toBe(service.requests[1]?.path);
  expect(await readRow(id)).toMatchObject({ send_result: 'sent' });
  expect(logged.mock.calls).toContainEqual(['A device that is gone could not be stopped (23514)']);
});

databaseTest('tried again only when not taken', async () => {
  await turnOn('phone');
  const id = await make(daily);
  clock = NINE;
  const { waits, nearlyPass, endWait } = holdTimers();
  service.answerNext({ status: 503 }, { status: 429 }, { status: 201 });
  const ticking = scheduleOn(pool).tick();
  await nearlyPass(1);
  await endWait();
  await nearlyPass(2);
  await endWait();
  await ticking;
  expect(waits()).toEqual([5_000, 30_000]);
  expect(service.requests).toHaveLength(3);
  expect(await readRow(id)).toMatchObject({ send_started_at: NINE, send_result: 'sent' });
});

databaseTest('tried again only when not taken: at most three times', async () => {
  await turnOn('phone');
  const id = await make(daily);
  clock = NINE;
  const { waits, nearlyPass, endWait } = holdTimers();
  service.answerNext(...Array.from({ length: 4 }, () => ({ status: 503 })));
  const ticking = scheduleOn(pool).tick();
  for (const number of [1, 2]) {
    await nearlyPass(number);
    await endWait();
  }
  await ticking;
  expect(waits()).toHaveLength(2);
  expect(service.requests).toHaveLength(3);
  expect(await readRow(id)).toMatchObject({ send_result: 'not_delivered' });
});

databaseTest('tried again only when not taken: only at the device that did not', async () => {
  await turnOn('phone', 'laptop', 'tablet');
  const id = await make(daily);
  clock = NINE;
  const { nearlyPass, endWait } = holdTimers();
  service.answerNext({ status: 503 }, { status: 201 }, { status: 500 });
  const ticking = scheduleOn(pool).tick();
  await nearlyPass(1);
  await endWait();
  await ticking;
  const [first, , , again, ...more] = service.requests.map(({ path }) => path);
  expect(again).toBe(first);
  expect(more).toEqual([]);
  expect(await readRow(id)).toMatchObject({ send_result: 'sent' });
});

databaseTest.each([
  ['a server error', { status: 500 }],
  ['a refusal', { status: 400 }],
  ['a broken connection', 'broken connection'],
] as const)('never tried again after %s, which leaves it unknown', async (_name, answer) => {
  await turnOn('phone');
  const id = await make(daily);
  clock = NINE;
  const { waits } = holdTimers();
  service.answerNext(answer);
  await scheduleOn(pool).tick();
  expect(waits()).toEqual([]);
  expect(service.requests).toHaveLength(1);
  expect(await readRow(id)).toMatchObject({ send_result: 'not_delivered' });
});

databaseTest.each<[string, (id: string) => Promise<object>, object]>([
  ['done', (id) => reminders.markDone(id, NINE), { is_due: false, send_result: 'not_delivered' }],
  [
    'a snooze',
    (id) => reminders.snooze(id, { dueAt: NINE, length: '30-minutes' }),
    { is_due: true, send_started_at: null, send_result: null },
  ],
  [
    'a change',
    (id) => reminders.change(id, { ...daily, timeOfDay: '10:00' }),
    { is_due: false, send_started_at: null, send_result: null },
  ],
  ['a delete', (id) => reminders.delete(id), { is_due: false }],
  [
    // As after a clock that was set back.
    'a newer time sent at the same moment',
    (id) =>
      pool.query("update reminders set due_at = due_at + interval '1 day' where id = $1", [id]),
    { is_due: true, send_result: null },
  ],
])('done during the wait: %s ends the round', async (_name, act, left) => {
  await turnOn('phone');
  const id = await make(daily);
  clock = NINE;
  const { waits, nearlyPass, endWait } = holdTimers();
  service.answerNext({ status: 503 });
  const ticking = scheduleOn(pool).tick();
  await nearlyPass(1);
  expect(await act(id)).not.toHaveProperty('refused');
  await endWait();
  await ticking;
  expect(waits()).toHaveLength(1);
  expect(service.requests).toHaveLength(1);
  expect(await readRow(id)).toMatchObject(left);
});

databaseTest.each<[string, (id: string) => Promise<unknown>, string]>([
  [
    'hidden words',
    () => pool.query('update push_settings set hide_words = true'),
    'Open Gengar to read it.',
  ],
  [
    'new words',
    (id) => reminders.change(id, { ...daily, words: 'Water the mint' }),
    'Water the mint',
  ],
])('a further try has what holds after the wait: %s', async (_name, act, body) => {
  await turnOn('phone');
  const id = await make(daily);
  clock = NINE;
  const { nearlyPass, endWait } = holdTimers();
  service.answerNext({ status: 503 });
  const ticking = scheduleOn(pool).tick();
  await nearlyPass(1);
  await act(id);
  await endWait();
  await ticking;
  expect(service.requests.map((request) => notificationIn(request).body)).toEqual([
    daily.words,
    body,
  ]);
  expect(await readRow(id)).toMatchObject({ send_result: 'sent' });
});

databaseTest('a further try goes only to the devices that are still on', async () => {
  await turnOn('phone', 'laptop');
  const id = await make(daily);
  clock = NINE;
  const { waits, nearlyPass, endWait } = holdTimers();
  service.answerNext(...Array.from({ length: 3 }, () => ({ status: 503 })));
  const ticking = scheduleOn(pool).tick();
  await nearlyPass(1);
  const pushDevices = createPushDevices({ pool, mode: pushMode(), now: () => clock });
  await pushDevices.turnOffOthers(`${service.url}/laptop`);
  // One that comes on meanwhile had no first try.
  await turnOn('tablet');
  await endWait();
  await nearlyPass(2);
  await pushDevices.turnOff(`${service.url}/laptop`);
  await endWait();
  await ticking;
  expect(askedPaths()).toEqual(['/laptop', '/laptop', '/phone']);
  expect(waits()).toHaveLength(2);
  expect(await readRow(id)).toMatchObject({ send_result: 'not_delivered' });
});

databaseTest('a further try is sealed with the new keys of a device', async () => {
  await turnOn('phone');
  await make(daily);
  clock = NINE;
  const { nearlyPass, endWait } = holdTimers();
  service.answerNext({ status: 503 });
  const ticking = scheduleOn(pool).tick();
  await nearlyPass(1);
  // The same address again, with keys of its own.
  await turnOn('phone');
  await endWait();
  await ticking;
  const [, again] = service.requests;
  expect(notificationIn(again as StandInPushRequest).body).toBe(daily.words);
});

databaseTest('an error before a further try keeps what another device took', async () => {
  await turnOn('phone', 'laptop');
  const id = await make(daily);
  clock = NINE;
  const pushDevices = createPushDevices({ pool, mode: pushMode(), now: () => clock });
  const listOn = vi.fn(pushDevices.listOn);
  const failure = Object.assign(new Error(daily.words), { code: '57P01' });
  listOn.mockImplementationOnce(pushDevices.listOn).mockRejectedValueOnce(failure);
  const schedule = createReminderSchedule({
    pool,
    now: () => clock,
    devices: { ...pushDevices, listOn },
    sender: createPushSender({
      key,
      publicAddress: ADDRESS,
      mode: pushMode(),
      now: () => clock,
    }),
    publicAddress: ADDRESS,
  });
  const { nearlyPass, endWait } = holdTimers();
  service.answerNext({ status: 201 }, { status: 503 });
  const ticking = schedule.tick();
  await nearlyPass(1);
  await endWait();
  await ticking;
  expect(service.requests).toHaveLength(2);
  expect(await readRow(id)).toMatchObject({ send_result: 'sent' });
  expect(logged.mock.calls.at(-1)).toEqual(['A notification was not tried again (57P01)']);
});

databaseTest('done during the wait: the next time takes the place of the round', async () => {
  await turnOn('phone');
  const id = await make(daily);
  clock = NINE;
  const { nearlyPass, endWait } = holdTimers();
  service.answerNext({ status: 503 });
  const ticking = scheduleOn(pool).tick();
  await nearlyPass(1);
  clock = new Date(NINE.getTime() + DAY);
  await scheduleOn(pool).tick();
  await endWait();
  await ticking;
  expect(shownTitles()).toEqual(['Due Fri 1 Jan 2027, 09:00', 'Due Sat 2 Jan 2027, 09:00']);
  // The older round ended without a word about the newer one.
  expect(await readRow(id)).toMatchObject({ due_at: clock, send_result: 'sent' });
});

databaseTest('an old round writes no result into a newer one', async () => {
  await turnOn('phone');
  const id = await make(daily);
  clock = NINE;
  const answer = Promise.withResolvers<'taken'>();
  const asked = Promise.withResolvers<void>();
  const ticking = scheduleOn(pool, {
    send() {
      asked.resolve();
      return answer.promise;
    },
  }).tick();
  await asked.promise;
  // The next day is claimed at the same moment of a clock that was set back, and is not sent yet.
  await pool.query(
    'update reminders set due_at = $2, send_started_at = $3, send_result = null where id = $1',
    [id, new Date(NINE.getTime() + DAY), NINE],
  );
  answer.resolve('taken');
  await ticking;
  expect(await readRow(id)).toMatchObject({ send_result: null });

  await pool.query('update reminders set due_at = $2, send_started_at = null where id = $1', [
    id,
    NINE,
  ]);
  clock = new Date(NINE.getTime() + MINUTE);
  await scheduleOn(pool, {
    async send() {
      await reminders.snooze(id, { dueAt: NINE, length: '30-minutes' });
      return 'taken';
    },
  }).tick();
  expect(await readRow(id)).toMatchObject({ is_due: true, send_result: null });
});

databaseTest('a snooze that ends gets one request more', async () => {
  await turnOn('phone');
  const id = await make(once);
  clock = NINE;
  await tick();
  await reminders.snooze(id, { dueAt: NINE, length: '30-minutes' });
  clock = new Date(NINE.getTime() + 30 * MINUTE - 1);
  await tick();
  expect(service.requests).toHaveLength(1);
  for (const pause of [30 * MINUTE, 31 * MINUTE]) {
    clock = new Date(NINE.getTime() + pause);
    await tick();
  }
  expect(shownTitles()).toEqual(['Due Fri 1 Jan 2027, 09:00', 'Due Fri 1 Jan 2027, 09:00']);
  expect(await readRow(id)).toMatchObject({ is_late: false, send_result: 'sent' });
});

databaseTest('three days, three requests', async () => {
  await turnOn('phone');
  await make(daily);
  for (let hour = 0; hour <= 60; hour += 1) {
    clock = new Date(NINE.getTime() + hour * 60 * MINUTE);
    await tick();
  }
  expect(shownTitles()).toEqual([
    'Due Fri 1 Jan 2027, 09:00',
    'Due Sat 2 Jan 2027, 09:00',
    'Due Sun 3 Jan 2027, 09:00',
  ]);
});

databaseTest('late after downtime: a snooze that ended meanwhile', async () => {
  await turnOn('phone');
  const id = await make({ ...once, timeOfDay: '18:00' });
  const dueAt = kolkata('2027-01-01T18:00');
  clock = dueAt;
  await tick();
  await reminders.snooze(id, { dueAt, length: '30-minutes' });
  clock = kolkata('2027-01-01T22:00');
  await tick();
  await tick();
  expect(shownTitles()).toEqual([
    'Due Fri 1 Jan 2027, 18:00',
    'Late, was due Fri 1 Jan 2027, 18:00',
  ]);
  expect(await readRow(id)).toMatchObject({ is_late: true, send_result: 'sent' });
});

databaseTest('late after downtime: claimed just before a stop', async () => {
  await turnOn('phone');
  const id = await make(once);
  clock = NINE;
  const stopped = scheduleOn(pool);
  const stopping = stopped.stop();
  await stopped.tick();
  await stopping;
  expect(await readRow(id)).toMatchObject({ is_due: true, send_started_at: null });
  expect(service.requests).toEqual([]);
  clock = kolkata('2027-01-01T12:00');
  await tick();
  await tick();
  // One that was late stays so after a snooze that ends in time.
  await reminders.snooze(id, { dueAt: NINE, length: '30-minutes' });
  clock = kolkata('2027-01-01T12:30');
  await tick();
  expect(shownTitles()).toEqual(
    Array.from({ length: 2 }, () => 'Late, was due Fri 1 Jan 2027, 09:00'),
  );
});

databaseTest('late after downtime: a stop while the devices are read', async () => {
  await turnOn('phone');
  const id = await make(once);
  clock = NINE;
  let stopping: Promise<void> | undefined;
  const pushDevices = createPushDevices({ pool, mode: pushMode(), now: () => clock });
  const schedule = createReminderSchedule({
    pool,
    now: () => clock,
    devices: {
      ...pushDevices,
      listOn() {
        stopping = schedule.stop();
        return pushDevices.listOn();
      },
    },
    sender: { send: () => Promise.reject(new Error('Nothing is sent after the stop')) },
    publicAddress: ADDRESS,
  });
  await schedule.tick();
  await stopping;
  expect(await readRow(id)).toMatchObject({ is_due: true, send_started_at: null });
  clock = kolkata('2027-01-01T12:00');
  await tick();
  expect(shownTitles()).toEqual(['Late, was due Fri 1 Jan 2027, 09:00']);
});

databaseTest('late is more than 5 minutes', async () => {
  await turnOn('phone');
  for (const pause of [5 * MINUTE, 5 * MINUTE + 1]) {
    clock = NOW;
    await make(once);
    clock = new Date(NINE.getTime() + pause);
    await tick();
  }
  expect(shownTitles()).toEqual([
    'Due Fri 1 Jan 2027, 09:00',
    'Late, was due Fri 1 Jan 2027, 09:00',
  ]);
});

databaseTest('at most 20 reminders are sent in one tick, the oldest first', async () => {
  await turnOn('phone');
  const ids = await makeMany(45, once);
  clock = NINE;
  const sentCounts: number[] = [];
  for (let round = 0; round < 4; round += 1) {
    await tick();
    sentCounts.push(service.requests.length);
  }
  expect(sentCounts).toEqual([20, 40, 45, 45]);
  const sentIds = service.requests.map((request) => notificationIn(request).data.reminderId);
  expect(new Set(sentIds.slice(0, 20))).toEqual(new Set(ids.slice(0, 20)));
  expect(new Set(sentIds)).toEqual(new Set(ids));
});

databaseTest('two servers send once', { timeout: 60_000 }, async () => {
  const otherPool = new Pool({ connectionString: url, options: pool.options.options });
  try {
    await turnOn('phone', 'laptop');
    const ids = await makeMany(6, daily);
    const schedules = [scheduleOn(pool), scheduleOn(otherPool)];
    for (let round = 0; round < 100; round += 1) {
      clock = new Date(NINE.getTime() + round * DAY);
      service.requests.length = 0;
      await Promise.all(schedules.map((schedule) => schedule.tick()));
      // The one that came first may have claimed what the other then passed over.
      await schedules[0]?.tick();
      const asked = service.requests.map((request) => {
        const { reminderId, dueAt } = notificationIn(request).data;
        return `${request.path} ${reminderId} ${dueAt}`;
      });
      const wanted = ids.flatMap((id) =>
        ['/phone', '/laptop'].map((path) => `${path} ${id} ${clock.toISOString()}`),
      );
      expect(asked.sort()).toEqual(wanted.sort());
    }
    // A deadlock would be logged as 40P01.
    expect(logged).not.toHaveBeenCalled();
  } finally {
    await otherPool.end();
  }
});

/** The pool of a server that a crash ends before it writes a result. */
function poolWithoutResults(): Pool {
  const query = async (statement: string, values?: unknown[]) => {
    if (statement.includes('set send_result = $4')) throw new Error('Cut off');
    return pool.query(statement, values);
  };
  return { connect: () => pool.connect(), query } as unknown as Pool;
}

databaseTest.each([
  ['before the request', 0],
  ['after the request', 1],
])('a round that a crash cut off %s', async (_name, requestCount) => {
  await turnOn('phone');
  const id = await make(once);
  clock = NINE;
  const crashed =
    requestCount === 0
      ? scheduleOn(pool, { send: () => Promise.reject(new Error('Cut off')) })
      : scheduleOn(poolWithoutResults());
  await crashed.tick();
  expect(logged.mock.calls).toEqual([['A notification was cut off (Error)']]);
  logged.mockClear();
  expect(await readRow(id)).toMatchObject({ send_started_at: NINE, send_result: null });

  for (const [pause, result] of [
    [TICK_PAUSE, null],
    [3 * MINUTE - SECOND, null],
    [3 * MINUTE, null],
    [3 * MINUTE + 1, 'not_delivered'],
    [10 * MINUTE, 'not_delivered'],
  ] as const) {
    clock = new Date(NINE.getTime() + pause);
    await tick();
    expect(await readRow(id)).toMatchObject({ send_started_at: NINE, send_result: result });
  }
  expect(service.requests).toHaveLength(requestCount);
});

databaseTest('what was cut off tells nothing of one that is done or was sent', async () => {
  await turnOn('phone');
  const doneId = await make(daily);
  const sentId = await make(daily);
  clock = NINE;
  await tick();
  await pool.query('update reminders set send_result = null where id = $1', [doneId]);
  await reminders.markDone(doneId, NINE);
  clock = new Date(NINE.getTime() + 10 * MINUTE);
  await tick();
  expect(await readRow(doneId)).toMatchObject({ send_result: null });
  expect(await readRow(sentId)).toMatchObject({ send_result: 'sent' });
});

databaseTest('stop during a try: the wait ends, and what is known is written', async () => {
  await turnOn('phone', 'laptop');
  const [sentId = ''] = await makeMany(1, once);
  clock = NINE;
  const { waits } = holdTimers();
  service.answerNext({ status: 503 }, { status: 201 });
  const schedule = scheduleOn(pool);
  schedule.start();
  await until(() => waits().length === 1);
  await schedule.stop();
  expect(service.requests).toHaveLength(2);
  expect(await readRow(sentId)).toMatchObject({ send_result: 'sent' });
});

databaseTest.each([
  [201, 'sent'],
  [503, 'not_delivered'],
])(
  'stop during a try: an answer of %i just after the stop is waited for',
  async (status, result) => {
    await turnOn('phone');
    const id = await make(once);
    clock = NINE;
    const { waits } = holdTimers();
    const { promise: after, resolve: answer } = Promise.withResolvers<void>();
    service.answerNext({ status, after });
    const schedule = scheduleOn(pool);
    schedule.start();
    await until(() => service.requests.length === 1);
    const stopped = schedule.stop();
    await vi.advanceTimersByTimeAsync(3_999);
    expect(service.requests[0]?.isConnectionClosed()).toBe(false);
    answer();
    await stopped;
    expect(await readRow(id)).toMatchObject({ send_result: result });
    expect(waits()).toEqual([]);
  },
);

databaseTest('stop during a try: a request without an answer is given up', async () => {
  await turnOn('phone', 'laptop');
  const id = await make(once);
  clock = NINE;
  const { waits } = holdTimers();
  service.answerNext({ status: 503 }, 'no answer');
  const schedule = scheduleOn(pool);
  schedule.start();
  await until(() => service.requests.length === 2 && logged.mock.calls.length === 1);
  const stopped = schedule.stop();
  await vi.advanceTimersByTimeAsync(4_000);
  await stopped;
  // The one that did not take it is not tried again either.
  expect(waits()).toEqual([]);
  expect(service.requests).toHaveLength(2);
  expect(await readRow(id)).toMatchObject({ send_result: 'not_delivered' });
});

databaseTest('stop during a try: none follows when it comes as the devices are read', async () => {
  await turnOn('phone');
  const id = await make(once);
  clock = NINE;
  const { waits, endWait, nearlyPass } = holdTimers();
  service.answerNext({ status: 503 });
  const pushDevices = createPushDevices({ pool, mode: pushMode(), now: () => clock });
  let stopped: Promise<void> | undefined;
  let readCount = 0;
  const schedule = createReminderSchedule({
    pool,
    now: () => clock,
    devices: {
      ...pushDevices,
      listOn() {
        readCount += 1;
        if (readCount === 2) stopped = schedule.stop();
        return pushDevices.listOn();
      },
    },
    sender: createPushSender({
      key,
      publicAddress: ADDRESS,
      mode: pushMode(),
      now: () => clock,
    }),
    publicAddress: ADDRESS,
  });
  schedule.start();
  await nearlyPass(1);
  await endWait();
  await until(() => stopped !== undefined);
  await stopped;
  expect(waits()).toHaveLength(1);
  expect(service.requests).toHaveLength(1);
  expect(await readRow(id)).toMatchObject({ send_result: 'not_delivered' });
});

databaseTest('a round ends itself after 90 seconds', async () => {
  await turnOn('phone');
  const id = await make(once);
  clock = NINE;
  const limits: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds) => {
    limits.push(milliseconds);
    return timeout(50);
  });
  const { waits } = holdTimers();
  await scheduleOn(pool, {
    send: async () => 'not-taken',
  }).tick();
  expect(limits).toEqual([90_000]);
  expect(waits()).toEqual([5_000]);
  expect(await readRow(id)).toMatchObject({ send_result: 'not_delivered' });
});

databaseTest('a round that waits holds up no other reminder', async () => {
  await turnOn('phone');
  await make(once);
  const laterId = await make({ ...once, timeOfDay: '09:01' });
  clock = NINE;
  const { waits } = holdTimers();
  service.answerNext({ status: 503 });
  const schedule = scheduleOn(pool);
  schedule.tick();
  await until(() => waits().length === 1);
  clock = kolkata('2027-01-01T09:01');
  await until(() => {
    // The first tick may still run, and then this one is no other.
    schedule.tick();
    return service.requests.length === 2;
  });
  expect(notificationIn(service.requests[1] as StandInPushRequest).data.reminderId).toBe(laterId);
  await schedule.stop();
});
