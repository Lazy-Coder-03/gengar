import { randomInt } from 'node:crypto';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, type MockInstance, test, vi } from 'vitest';
import { applyMigrations } from './migrate.ts';
import { createReminderSchedule } from './reminder-schedule.ts';
import {
  createReminders,
  type Reminder,
  type ReminderRefusal,
  type ReminderWish,
  type SnoozeLength,
} from './reminders.ts';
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
/** Few enough that each is acted on often, and enough that each repeat is there. */
const REMINDERS = 6;

const REPEATS: ReminderWish['repeat'][] = ['none', 'day', 'month', 'year'];
const TIMES = ['00:00', '09:00', '23:59'];
const SNOOZE_LENGTHS: SnoozeLength[] = ['30-minutes', '2-hours', 'tomorrow-morning'];

let pool: Pool;
let dropSchema: () => Promise<void>;
let logged: MockInstance<typeof console.error>;

beforeEach(async () => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (url === undefined) return;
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

async function playTwoYears(draw: () => number, counts: Map<string, number>): Promise<void> {
  let now = START;
  const clock = () => new Date(now);
  const reminders = createReminders({ pool, now: clock });
  const schedule = createReminderSchedule({ pool, now: clock });
  const newestDueAt = new Map<string, number>();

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
    countOutcome(name, await acts[name]());
  }

  function passTime() {
    const drawn = draw();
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

  async function tick() {
    const before = await listed();
    await schedule.tick();
    expect(logged).not.toHaveBeenCalled();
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
      if (!isComing || nextDueAt.getTime() > now) {
        expect(left).toEqual(reminder);
        continue;
      }
      count(`claimed ${reminder.repeat}`);
      const { last, next } = timesAround(reminder, now);
      if (last !== nextDueAt.getTime()) count('missed more than once');
      expect(left).toMatchObject({ isDue: true, doneAt: null, sendResult: null });
      expect(left.dueAt?.getTime()).toBe(last);
      expect(left.notifyAt).toEqual(left.dueAt);
      expect(left.nextDueAt?.getTime() ?? null).toBe(next);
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
    passTime();
    if (draw() < 0.8) {
      await tick();
      await expectRules(true);
    }
    const notEnded = (await listed()).filter(({ endedAt }) => endedAt === null);
    if (notEnded.length < REMINDERS) await make();
    if (draw() < 0.6) await act();
    await expectRules(false);
  }
}

databaseTest('two years of reminders in a drawn order', { timeout: 60_000 }, async () => {
  const seed = Number(process.env.REMINDER_PLAYER_SEED ?? randomInt(2 ** 31));
  console.info(`The years are drawn from REMINDER_PLAYER_SEED=${seed}`);
  const draw = drawsFrom(seed);
  const counts = new Map<string, number>();
  for (let life = 0; life < LIVES; life += 1) {
    await playTwoYears(draw, counts);
    await pool.query('truncate reminders');
  }
  // The rules mean little for a step that never came to pass.
  const wanted =
    'make, claimed none, claimed day, claimed month, claimed year, missed more than once, removed, done, snooze, pause, resume, change, delete, clock set back, down for months';
  for (const what of wanted.split(', ')) expect(counts.get(what), what).toBeGreaterThan(10);
});
