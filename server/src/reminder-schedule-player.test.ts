import { randomInt } from 'node:crypto';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, type MockInstance, test, vi } from 'vitest';
import { applyMigrations } from './migrate.ts';
import { createPushDevices, type PushDevices } from './push-devices.ts';
import type { PushMode } from './push-endpoint.ts';
import { createPushKey } from './push-key.ts';
import { createPushSender, type PushSender } from './push-sender.ts';
import { createReminderSchedule } from './reminder-schedule.ts';
import {
  createReminders,
  type Reminder,
  type ReminderRefusal,
  type ReminderWish,
  type SnoozeLength,
} from './reminders.ts';
import {
  createStandInDevice,
  createStandInPushService,
  type StandInDevice,
  type StandInPushAnswer,
  type StandInPushService,
} from './stand-in-push-service.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Kolkata has had this one offset since 1945. */
const KOLKATA_OFFSET = 5.5 * HOUR;

const START = new Date('2027-01-01T03:00:00Z').getTime();
const END = new Date('2029-01-01T03:00:00Z').getTime();
const LIVES = 4;
/** More than any draw needs until each step has come often enough. */
const MOST_LIVES = 10;
/** Few enough that each is acted on often, and enough that each repeat is there. */
const REMINDERS = 6;

const REPEATS: ReminderWish['repeat'][] = ['none', 'day', 'month', 'year'];
const TIMES = ['00:00', '09:00', '23:59'];
const SNOOZE_LENGTHS: SnoozeLength[] = ['30-minutes', '2-hours', 'tomorrow-morning'];

/** Often enough of each kind, and seldom enough that most rounds end with the first request. */
const ANSWERS: StandInPushAnswer[] = [
  ...Array.from({ length: 12 }, () => ({ status: 201 })),
  { status: 503 },
  { status: 503 },
  { status: 503 },
  { status: 429 },
  { status: 500 },
  { status: 410 },
  'broken connection',
];
const DEVICES = 2;

let pool: Pool;
let dropSchema: () => Promise<void>;
let logged: MockInstance<typeof console.error>;
let service: StandInPushService;
let sender: PushSender;
let pushDevices: PushDevices;
/** By the path of its address. */
let devices: Map<string, StandInDevice>;
/** What each request got, in the order of the requests. */
let answers: StandInPushAnswer[];

beforeEach(async () => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  service = await createStandInPushService();
  const mode: PushMode = { name: 'development', pushService: service.url };
  const parts = { mode, now: () => new Date(START) };
  const key = await createPushKey({ pool }).read();
  sender = createPushSender({ key, publicAddress: 'https://gengar.example.com', ...parts });
  pushDevices = createPushDevices({ pool, ...parts });
  devices = new Map();
  answers = [];
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (url === undefined) return;
  await service.close();
  await dropSchema();
});

/** Numbers from 0 to below 1, the same ones for the same seed (mulberry32). */
function drawsFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const dayTextOf = (shown: number) => new Date(shown).toISOString().slice(0, 10);

/** The times around `now`, counted day by day here and not by the calendar under test. */
function timesAround({ day, timeOfDay, repeat }: Reminder, now: number) {
  const firstDay = new Date(`${day}T00:00:00Z`);
  const timeAt = (dayStart: number) =>
    new Date(`${dayTextOf(dayStart)}T${timeOfDay}:00Z`).getTime() - KOLKATA_OFFSET;
  const fallsOn = (dayStart: number) => {
    const date = new Date(dayStart);
    if (repeat === 'none') return dayStart === firstDay.getTime();
    if (repeat === 'day') return true;
    if (repeat === 'year' && date.getUTCMonth() !== firstDay.getUTCMonth()) return false;
    const isLastOfMonth = new Date(dayStart + DAY).getUTCDate() === 1;
    const isShorter = date.getUTCDate() < firstDay.getUTCDate();
    return date.getUTCDate() === firstDay.getUTCDate() || (isLastOfMonth && isShorter);
  };
  let last: number | null = null;
  // A yearly one has its next time within a year and a day.
  for (let dayStart = firstDay.getTime(); dayStart < now + 367 * DAY; dayStart += DAY) {
    if (!fallsOn(dayStart)) continue;
    const time = timeAt(dayStart);
    if (time > now) return { last, next: time };
    last = time;
  }
  return { last, next: null };
}

/** Lets no time pass between two tries. */
function skipWaits() {
  const setTimer = globalThis.setTimeout;
  // `fetch` has timers of its own, whose act takes the values behind the wait.
  const withoutWait = (act: () => void, wait?: number, ...values: []) =>
    setTimer(act, wait === 5_000 || wait === 30_000 ? 0 : wait, ...values);
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(withoutWait as typeof setTimeout);
}

const isNotTaken = (answer: StandInPushAnswer | undefined) =>
  typeof answer === 'object' && [429, 503].includes(answer.status);
const isTaken = (answer: StandInPushAnswer) => typeof answer === 'object' && answer.status === 201;

/** The answers to each request from this one on, for each reminder and each device. */
function askedSince(first: number) {
  const asked = new Map<string, { dueAt: string; tries: Map<string, StandInPushAnswer[]> }>();
  for (const [index, { path, body }] of service.requests.entries()) {
    const answer = answers[index];
    if (index < first || answer === undefined) continue;
    const { reminderId, dueAt } = JSON.parse(devices.get(path)?.open(body) ?? '').notification.data;
    const ofReminder = asked.get(reminderId) ?? { dueAt, tries: new Map() };
    expect(dueAt).toBe(ofReminder.dueAt);
    ofReminder.tries.set(path, [...(ofReminder.tries.get(path) ?? []), answer]);
    asked.set(reminderId, ofReminder);
  }
  return asked;
}

async function readPathsOn(): Promise<string[]> {
  return (await pushDevices.listOn()).map(({ endpoint }) => new URL(endpoint).pathname);
}

async function turnOnMissingDevices(): Promise<string[]> {
  const pathsOn = await readPathsOn();
  while (pathsOn.length < DEVICES) {
    const path = `/device-${devices.size}`;
    const device = createStandInDevice();
    const { p256dh, auth } = device;
    const refusal = await pushDevices.turnOn({ endpoint: `${service.url}${path}`, p256dh, auth });
    expect(refusal).toBeUndefined();
    devices.set(path, device);
    pathsOn.push(path);
  }
  return pathsOn;
}

async function playTwoYears(draw: () => number, counts: Map<string, number>): Promise<void> {
  let now = START;
  const clock = () => new Date(now);
  const reminders = createReminders({ pool, now: clock });
  const openSchedule = () =>
    createReminderSchedule({
      pool,
      now: clock,
      devices: pushDevices,
      sender,
      publicAddress: 'https://gengar.example.com',
    });
  const schedule = openSchedule();
  const newestDueAt = new Map<string, number>();
  /** The due time and the time to notify that each reminder was sent for last. */
  const sentFor = new Map<string, string>();

  const oneOf = <Item>(items: Item[]): Item => items[Math.floor(draw() * items.length)] as Item;
  const count = (what: string) => counts.set(what, (counts.get(what) ?? 0) + 1);
  const listed = async () => (await reminders.list()).reminders;

  function countOutcome(act: string, outcome: object | ReminderRefusal) {
    count('refused' in outcome ? `${act} refused` : act);
  }

  function drawWish(repeat = oneOf(REPEATS)): ReminderWish {
    const from = now + KOLKATA_OFFSET;
    const monthOfFirstDay = `${2027 + Math.floor(draw() * 2)}-${oneOf(['01', '05', '12'])}`;
    // A one-off can lie behind now, and is refused then.
    const day = repeat === 'month' ? `${monthOfFirstDay}-31` : dayTextOf(from + draw() * 40 * DAY);
    return { words: 'Water the basil', day, timeOfDay: oneOf(TIMES), repeat };
  }

  async function make(repeat?: ReminderWish['repeat']) {
    countOutcome('make', await reminders.make(drawWish(repeat)));
  }

  async function act() {
    const reminder = oneOf(await listed());
    if (reminder === undefined) return;
    const { id, dueAt } = reminder;
    const acts = {
      done: () => reminders.markDone(id, dueAt ?? clock()),
      snooze: () =>
        reminders.snooze(id, { dueAt: dueAt ?? clock(), length: oneOf(SNOOZE_LENGTHS) }),
      pause: () => reminders.pause(id),
      resume: () => reminders.resume(id),
      delete: () => reminders.delete(id),
      change: () => reminders.change(id, drawWish()),
    };
    // A delete is drawn seldom, so that the others find reminders that have not ended.
    const drawn: (keyof typeof acts)[] = [
      'done',
      'done',
      'done',
      'snooze',
      'snooze',
      'pause',
      'resume',
      'resume',
      'change',
      'change',
      'delete',
    ];
    const name = oneOf(drawn);
    const outcome = await acts[name]();
    countOutcome(name, outcome);
    // A snooze asks for one notification more, also when it ends at the same time as the last.
    if (name === 'snooze' && !('refused' in outcome)) sentFor.delete(id);
  }

  async function passTime() {
    const drawn = draw();
    const lateness = draw() * 15_000;
    if (drawn >= 0.45 && drawn < 0.6) {
      // To the tick after the next time, as on a server that runs without a stop.
      const times = (await listed()).flatMap(({ isDue, notifyAt, nextDueAt, pausedAt, endedAt }) =>
        endedAt === null ? [isDue ? notifyAt : null, pausedAt === null ? nextDueAt : null] : [],
      );
      const ahead = times.map((time) => time?.getTime() ?? 0).filter((time) => time > now);
      if (ahead.length > 0) now = Math.min(...ahead) + lateness;
      return;
    }
    if (drawn < 0.03) {
      count('clock set back');
      now -= draw() < 0.5 ? HOUR : DAY;
    } else if (drawn < 0.45) now += draw() * 10 * MINUTE;
    else if (drawn < 0.75) now += draw() * 12 * HOUR;
    else if (drawn < 0.97) now += draw() * 5 * DAY;
    else {
      count('down for months');
      now += (30 + draw() * 60) * DAY;
    }
  }

  async function tick(draws: { isStopped: boolean; answerSeed: number }) {
    const pathsOn = await turnOnMissingDevices();
    const requestCount = service.requests.length;
    // More than one tick can use. Drawn apart, since their number depends on which request is first.
    const drawAnswer = drawsFrom(draws.answerSeed);
    while (answers.length < requestCount + 100) {
      const answer = ANSWERS[Math.floor(drawAnswer() * ANSWERS.length)] as StandInPushAnswer;
      answers.push(answer);
      service.answerNext(answer);
    }
    const before = await listed();
    if (draws.isStopped) {
      const stopped = openSchedule();
      await stopped.stop();
      await stopped.tick();
    } else await schedule.tick();
    for (const [line] of logged.mock.calls) expect(line).toMatch(/^A push service /);
    logged.mockClear();

    const asked = askedSince(requestCount);
    const pathsStillOn = await readPathsOn();
    const after = new Map((await listed()).map((reminder) => [reminder.id, reminder]));
    for (const reminder of before) {
      const { id, nextDueAt, pausedAt, endedAt } = reminder;
      const left = after.get(id);
      const isGone = endedAt !== null && endedAt.getTime() < now - 7 * DAY;
      expect(left === undefined).toBe(isGone);
      if (left === undefined) {
        count('removed');
        continue;
      }
      const isComing = nextDueAt !== null && pausedAt === null && endedAt === null;
      const isClaimed = isComing && nextDueAt.getTime() <= now;
      const { isLate, sendResult } = isClaimed ? { isLate: false, sendResult: null } : reminder;
      const isSent = expectSent(left, { isLate, pathsOn, tries: asked.get(id)?.tries });
      if (!isSent) expect(left).toMatchObject({ isLate, sendResult });
      if (!isClaimed) {
        const { isLate, sendResult } = left;
        expect(left).toEqual({ ...reminder, isLate, sendResult });
        continue;
      }
      count(`claimed ${reminder.repeat}`);
      const { last, next } = timesAround(reminder, now);
      if (last !== nextDueAt.getTime()) count('missed more than once');
      expect(left).toMatchObject({ isDue: true, doneAt: null });
      expect(left.dueAt?.getTime()).toBe(last);
      expect(left.notifyAt).toEqual(left.dueAt);
      expect(left.nextDueAt?.getTime() ?? null).toBe(next);
      if (isSent) expect(asked.get(id)?.dueAt).toBe(left.dueAt?.toISOString());
    }

    /** Whether this tick had to send it. Then it had one round, and no request without one. */
    function expectSent(
      { id, isDue, isLate, dueAt, notifyAt, sendResult }: Reminder,
      seen: {
        isLate: boolean;
        pathsOn: string[];
        tries: Map<string, StandInPushAnswer[]> | undefined;
      },
    ): boolean {
      const times = `${dueAt?.getTime()} ${notifyAt?.getTime()}`;
      const isToSend = isDue && notifyAt !== null && notifyAt.getTime() <= now;
      if (draws.isStopped || !isToSend || sentFor.get(id) === times) {
        expect(seen.tries).toBeUndefined();
        if (isToSend && sentFor.get(id) !== times) count('left unsent by a stop');
        return false;
      }
      sentFor.set(id, times);
      expect([...(seen.tries?.keys() ?? [])].sort()).toEqual([...seen.pathsOn].sort());
      const given = [...(seen.tries?.values() ?? [])];
      for (const [path, tries] of seen.tries ?? []) {
        const last = tries.at(-1);
        expect(tries.slice(0, -1).every(isNotTaken)).toBe(true);
        expect(tries.length).toBeLessThanOrEqual(3);
        // Another reminder can have found the device gone during the wait.
        if (isNotTaken(last) && pathsStillOn.includes(path)) expect(tries).toHaveLength(3);
        if (tries.length > 1) count('tried again');
      }
      const result = given.flat().some(isTaken) ? 'sent' : 'not_delivered';
      expect(sendResult).toBe(result);
      expect(isLate).toBe(seen.isLate || notifyAt.getTime() < now - 5 * MINUTE);
      count(result);
      count(isLate ? 'late' : 'in time');
      return true;
    }
  }

  async function expectRules(isAfterTick: boolean) {
    for (const { id, nextDueAt, dueAt, isDue, pausedAt, endedAt } of await listed()) {
      const next = nextDueAt?.getTime() ?? Infinity;
      const newest = dueAt?.getTime() ?? -Infinity;
      expect(next).toBeGreaterThan(newest);
      expect(newest).toBeGreaterThanOrEqual(newestDueAt.get(id) ?? -Infinity);
      newestDueAt.set(id, newest);
      if (endedAt !== null) expect(isDue).toBe(false);
      if (isAfterTick && pausedAt === null && endedAt === null) {
        expect(next).toBeGreaterThan(now);
      }
    }
  }

  for (const repeat of REPEATS) await make(repeat);
  while (now < END) {
    await passTime();
    if (draw() < 0.8) {
      await tick({ isStopped: draw() < 0.1, answerSeed: Math.floor(draw() * 2 ** 31) });
      await expectRules(true);
    }
    const notEnded = (await listed()).filter(({ endedAt }) => endedAt === null);
    if (notEnded.length < REMINDERS) await make();
    if (draw() < 0.6) await act();
    await expectRules(false);
  }
}

databaseTest('two years of reminders in a drawn order', { timeout: 120_000 }, async () => {
  const seed = Number(process.env.REMINDER_PLAYER_SEED ?? randomInt(2 ** 31));
  console.info(`The years are drawn from REMINDER_PLAYER_SEED=${seed}`);
  const draw = drawsFrom(seed);
  const counts = new Map<string, number>();
  skipWaits();
  // The rules mean little for a step that never came to pass.
  const wanted =
    'make, claimed none, claimed day, claimed month, claimed year, missed more than once, removed, done, snooze, pause, resume, change, delete, clock set back, down for months, sent, not_delivered, tried again, late, in time, left unsent by a stop';
  const tooSeldom = () => wanted.split(', ').filter((what) => (counts.get(what) ?? 0) <= 10);
  // How often a step comes is drawn too, so a seldom one gets more years.
  for (let life = 0; life < LIVES || (tooSeldom().length > 0 && life < MOST_LIVES); life += 1) {
    await playTwoYears(draw, counts);
    await pool.query('truncate reminders');
  }
  expect(tooSeldom()).toEqual([]);
});
