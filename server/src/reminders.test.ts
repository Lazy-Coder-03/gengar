import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { applyMigrations } from './migrate.ts';
import { firstTimeAfter } from './reminder-calendar.ts';
import { createReminders, type Reminder, type ReminderWish, toolView } from './reminders.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Thursday 31 December 2026, 18:04 in Kolkata.
const NOW = new Date('2026-12-31T12:34:00Z');
const kolkata = (dayAndTime: string) => new Date(`${dayAndTime}:00+05:30`);

const once: ReminderWish = {
  words: 'Call the electrician',
  day: '2027-01-01',
  timeOfDay: '09:00',
  repeat: 'none',
};
const daily: ReminderWish = { ...once, words: 'Water the basil', repeat: 'day' };
const weekly: ReminderWish = { ...once, words: 'Bins out', repeat: 'week', weekDays: [1] };

let pool: Pool;
let dropSchema: () => Promise<void>;
let clock: Date;
let reminders: ReturnType<typeof createReminders>;

beforeEach(async () => {
  clock = NOW;
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  reminders = createReminders({ pool, now: () => clock });
});

afterEach(async () => {
  if (url === undefined) return;
  await dropSchema();
});

function accepted<Outcome extends object>(outcome: Outcome): Exclude<Outcome, { refused: string }> {
  if ('refused' in outcome) throw new Error(`Refused: ${JSON.stringify(outcome)}`);
  return outcome as Exclude<Outcome, { refused: string }>;
}

const make = async (wish: ReminderWish & { createId?: string }) =>
  accepted(await reminders.make(wish)).reminder;
const change = async (id: string, wish: ReminderWish) => accepted(await reminders.change(id, wish));
const listed = async () => (await reminders.list()).reminders;

async function readRow(id: string) {
  const { rows } = await pool.query('select * from reminders where id = $1', [id]);
  return rows[0];
}

/** Makes every time up to now due, as the schedule does. */
async function claim(): Promise<void> {
  const { reminders: all } = await reminders.list();
  for (const reminder of all) {
    const { id, nextDueAt, pausedAt, endedAt } = reminder;
    if (nextDueAt === null || nextDueAt > clock || pausedAt !== null || endedAt !== null) continue;
    const next = firstTimeAfter(reminder, nextDueAt);
    await pool.query(
      `update reminders set due_at = $2, next_due_at = $3, is_due = true, is_late = false,
         notify_at = $2, done_at = null, send_started_at = null, send_result = null
       where id = $1 and (due_at is null or due_at < $2)`,
      [id, nextDueAt, next],
    );
  }
}

async function makeDue(wish: ReminderWish): Promise<Reminder & { dueAt: Date }> {
  const { id, nextDueAt } = await make(wish);
  if (nextDueAt === null) throw new Error('The reminder has no next time');
  clock = new Date(nextDueAt.getTime() + MINUTE);
  await claim();
  const due = (await listed()).find((reminder) => reminder.id === id);
  if (due === undefined || due.dueAt === null) throw new Error('The reminder is not due');
  return { ...due, dueAt: due.dueAt };
}

const markSent = (id: string) =>
  pool.query("update reminders set send_started_at = $2, send_result = 'sent' where id = $1", [
    id,
    clock,
  ]);

databaseTest('a reminder is made with its words, its rule and its next time', async () => {
  const outcome = accepted(await reminders.make({ ...once, words: '  Call the electrician ' }));
  expect(outcome).toEqual({
    isNew: true,
    reminder: {
      id: expect.stringMatching(/^\d+$/),
      words: 'Call the electrician',
      day: '2027-01-01',
      timeOfDay: '09:00',
      timeZone: 'Asia/Kolkata',
      repeat: 'none',
      weekDays: null,
      nextDueAt: kolkata('2027-01-01T09:00'),
      dueAt: null,
      isDue: false,
      isLate: false,
      doneAt: null,
      notifyAt: null,
      sendResult: null,
      pausedAt: null,
      endedAt: null,
      madeBesideOtherText: false,
      state: 'coming',
      snoozeLengths: [],
    },
  });
  expect(await readRow(outcome.reminder.id)).toMatchObject({ made_at: NOW, create_id: null });
  expect(await reminders.list()).toEqual({
    nowWords: 'Thu 31 Dec 2026, 18:04',
    reminders: [outcome.reminder],
  });
});

databaseTest('a time that has passed', async () => {
  const refusal = {
    refused: 'wrong_field',
    sentence: 'Not saved: this time has passed. Choose one after Thu 31 Dec 2026, 18:04.',
  };
  for (const timeOfDay of ['18:03', '18:04']) {
    expect(await reminders.make({ ...once, day: '2026-12-31', timeOfDay })).toEqual(refusal);
  }
  expect(await listed()).toEqual([]);
  const next = await make({ ...once, day: '2026-12-31', timeOfDay: '18:05' });
  expect(next.nextDueAt).toEqual(kolkata('2026-12-31T18:05'));
  expect(await reminders.change(next.id, { ...once, day: '2026-12-30' })).toEqual(refusal);
  expect(await listed()).toEqual([next]);
});

databaseTest('a repeating one gets the first time after now', async () => {
  const past = { day: '2026-11-30', timeOfDay: '09:00' };
  const nextOf = async (wish: ReminderWish) => (await make(wish)).nextDueAt;
  expect(await nextOf({ ...daily, ...past })).toEqual(kolkata('2027-01-01T09:00'));
  expect(await nextOf({ ...weekly, ...past })).toEqual(kolkata('2027-01-04T09:00'));
  expect(await nextOf({ ...daily, ...past, repeat: 'month' })).toEqual(kolkata('2027-01-30T09:00'));
  expect(await nextOf({ ...daily, ...past, repeat: 'year' })).toEqual(kolkata('2027-11-30T09:00'));
  expect(await nextOf({ ...daily, day: '2027-02-01' })).toEqual(kolkata('2027-02-01T09:00'));
});

databaseTest('weekdays are kept once each and in order', async () => {
  const { id, weekDays } = await make({ ...weekly, weekDays: [5, 1, 5] });
  expect(weekDays).toEqual([1, 5]);
  // In another order they are the same rule, so nothing of a due time is lost.
  clock = kolkata('2027-01-01T09:01');
  await claim();
  const changed = await change(id, { ...weekly, words: 'Bins', weekDays: [5, 1] });
  expect(changed).toMatchObject({ words: 'Bins', state: 'due' });
});

const NO_SUCH_TIME = 'Not saved: this time does not exist. A time is written as 09:00.';
const NO_SUCH_WEEKDAY = 'Not saved: a weekday is a number from 1 for Monday to 7 for Sunday.';

databaseTest.each([
  ['an impossible day', { day: '2027-02-30' }, 'Not saved: this day does not exist.'],
  ['a month that is none', { day: '2027-13-01' }, 'Not saved: this day does not exist.'],
  ['the year 0', { day: '0000-01-01' }, 'Not saved: this day does not exist.'],
  ['a day without its month', { day: '2027' }, 'Not saved: this day does not exist.'],
  ['a month without its day', { day: '2027-01' }, 'Not saved: this day does not exist.'],
  ['a year of six digits', { day: '+012027-01-01' }, 'Not saved: this day does not exist.'],
  ['the hour 24', { timeOfDay: '24:00' }, NO_SUCH_TIME],
  ['the minute 60', { timeOfDay: '09:60' }, NO_SUCH_TIME],
  ['an hour of one digit', { timeOfDay: '9:00' }, NO_SUCH_TIME],
  ['a time with seconds', { timeOfDay: '09:00:30' }, NO_SUCH_TIME],
  ['the weekday 0', { repeat: 'week', weekDays: [0] }, NO_SUCH_WEEKDAY],
  ['the weekday 8 beside a real one', { repeat: 'week', weekDays: [1, 8] }, NO_SUCH_WEEKDAY],
  ['half a weekday', { repeat: 'week', weekDays: [1.5, 1] }, NO_SUCH_WEEKDAY],
  [
    'a repeat that does not exist',
    { repeat: 'hour' },
    'Not saved: a reminder repeats every day, week, month or year, or not at all.',
  ],
  ['no weekday', { repeat: 'week', weekDays: [] }, 'Not saved: choose at least one weekday.'],
  ['weekdays left out', { repeat: 'week' }, 'Not saved: choose at least one weekday.'],
  [
    'weekdays without a week',
    { repeat: 'day', weekDays: [1] },
    'Not saved: weekdays go only with a reminder that repeats every week.',
  ],
  ['no words', { words: ' \n ' }, 'Not saved: the reminder has no words.'],
  [
    'too many words',
    { words: 'ক'.repeat(201) },
    'Not saved: the words are longer than 200 characters. Shorten them.',
  ],
] as const)('%s is refused at a make and at a change', async (_name, wrong, sentence) => {
  const wish = { ...once, ...wrong } as unknown as ReminderWish;
  const refusal = { refused: 'wrong_field', sentence };
  expect(await reminders.make(wish)).toEqual(refusal);
  const kept = await make(once);
  expect(await reminders.change(kept.id, wish)).toEqual(refusal);
  expect(await listed()).toEqual([kept]);
});

const NOT_ONE_LINE =
  'Not saved: the words hold a line break or a control character. Write them in one line.';
const TURNS_TEXT =
  'Not saved: the words hold a hidden character that turns the direction of text. Leave it out.';
const HOLDS_HIDDEN =
  'Not saved: the words hold a hidden character that shows nothing. Leave it out.';
const HOLDS_TAG = 'Not saved: the words hold a hidden tag character. Leave it out.';

databaseTest.each([
  ['a line break', ['\n', '\r', '\u2028', '\u2029'], NOT_ONE_LINE],
  ['a control character', ['\u0000', '\t', '\u001b', '\u007f', '\u0085', '\u009f'], NOT_ONE_LINE],
  ['a direction mark', ['\u061c', '\u200e', '\u200f'], TURNS_TEXT],
  ['a direction override', ['\u202a', '\u202b', '\u202c', '\u202d', '\u202e'], TURNS_TEXT],
  ['a direction isolate', ['\u2066', '\u2067', '\u2068', '\u2069'], TURNS_TEXT],
  ['a tag character', ['\u{e0001}', '\u{e0020}', '\u{e0061}', '\u{e007f}'], HOLDS_TAG],
  ['a blank that shows nothing', ['\u200b', '\u2060', '\u3164', '\u2800'], HOLDS_HIDDEN],
  ['a selector of forms', ['\ufe00', '\u{e0100}', '\u{e01ef}'], HOLDS_HIDDEN],
  ['another hidden character', ['\u00ad', '\ufeff', '\u206a', '\u200d'], HOLDS_HIDDEN],
  ['a character without a sign of its own', ['\ufffc', '\ue000'], HOLDS_HIDDEN],
  ['two joiners after an emoji that is a letter', ['ℹ\u200d\u200d❤'], HOLDS_HIDDEN],
])('%s', async (_name, characters, sentence) => {
  for (const character of characters) {
    const wish = { ...once, words: `Call${character}the electrician` };
    expect(await reminders.make(wish)).toEqual({ refused: 'wrong_field', sentence });
  }
  expect(await listed()).toEqual([]);
});

databaseTest('words that show nothing at all are refused', async () => {
  for (const words of ['\u200b', '\u200d', '\u3164', '\u180e', '\u2800']) {
    const refusal = { refused: 'wrong_field', sentence: HOLDS_HIDDEN };
    expect(await reminders.make({ ...once, words })).toEqual(refusal);
  }
});

databaseTest('joiners stay', async () => {
  // As many emoji as fit, a conjunct held apart, one held together, and a family of three.
  const longest = '🌿'.repeat(200);
  for (const words of [
    longest,
    'অক্\u200cষর',
    'র\u200d্যাম',
    '👩\u200d👩\u200d👧 to school',
    'ℹ\u200d❤',
    '❤\ufe0f',
  ]) {
    expect((await make({ ...once, words })).words).toBe(words);
  }
});

databaseTest.each([
  ['at the end of the text', 'বাহ্\u200c', 'বাহ্'],
  ['before a space', 'কাজ্\u200c শেষ', 'কাজ্ শেষ'],
  ['before a full stop', 'কাজ্\u200c.', 'কাজ্.'],
  ['in two words', 'বাহ্\u200c, কাজ্\u200d শেষ', 'বাহ্, কাজ্ শেষ'],
  ['beside one inside a word', 'অক্\u200cষর বাহ্\u200c', 'অক্\u200cষর বাহ্'],
  ['beside a joined emoji', 'বাহ্\u200c ❤\ufe0f\u200d🔥', 'বাহ্ ❤\ufe0f\u200d🔥'],
])('a joiner after a word is left out: %s', async (_name, words, stored) => {
  const made = await make({ ...once, words });
  expect(made.words).toBe(stored);
  expect(await change(made.id, { ...once, words })).toEqual(made);
});

databaseTest('two makes with one id', async () => {
  for (let round = 0; round < 20; round++) {
    const wish = { ...once, createId: randomUUID() };
    const [one, other] = await Promise.all([reminders.make(wish), reminders.make(wish)]);
    expect(accepted(one).reminder).toEqual(accepted(other).reminder);
    expect([accepted(one).isNew, accepted(other).isNew].sort()).toEqual([false, true]);
  }
  expect(await listed()).toHaveLength(20);
});

databaseTest('a make sent again after its time finds the reminder', async () => {
  const wish = { ...once, createId: randomUUID() };
  const { id } = await make(wish);
  clock = kolkata('2027-01-01T09:01');
  expect(accepted(await reminders.make(wish))).toMatchObject({ isNew: false, reminder: { id } });
});

databaseTest('at most 200 have not ended', async () => {
  const createId = randomUUID();
  const { id } = await make({ ...once, createId });
  await pool.query(
    `insert into reminders (words, day, time_of_day, repeat, next_due_at, made_at)
     select 'Filler', '2027-01-01', '09:00', 'none', $1, $2 from generate_series(1, 197)`,
    [kolkata('2027-01-01T09:00'), NOW],
  );
  const ended = await make(once);
  accepted(await reminders.delete(ended.id));
  const refusal = {
    refused: 'not_possible',
    sentence: 'Not saved: there are 200 reminders already. Delete one first.',
  };

  // With every connection open already, the makes run at once and not one after another.
  await Promise.all(Array.from({ length: 8 }, () => pool.query('select pg_sleep(0.1)')));
  const outcomes = await Promise.all(Array.from({ length: 8 }, () => reminders.make(once)));
  expect(outcomes.filter((outcome) => !('refused' in outcome))).toHaveLength(2);
  expect(outcomes).toContainEqual(refusal);
  // One that is there already is found, changed and ended as ever.
  expect(accepted(await reminders.make({ ...once, createId }))).toMatchObject({ isNew: false });
  await change(id, { ...once, timeOfDay: '10:00' });
  expect(await reminders.change(ended.id, once)).toEqual(refusal);
  accepted(await reminders.delete(id));
  expect(await change(ended.id, once)).toMatchObject({ state: 'coming' });

  // One place is free, and several are brought back at once.
  await pool.query(
    `update reminders set ended_at = $1 where id in
       (select id from reminders where ended_at is null order by id limit 8)`,
    [NOW],
  );
  const { rows } = await pool.query('select id from reminders where ended_at is not null');
  for (let made = 0; made < 7; made++) await make(once);
  const broughtBack = await Promise.all(rows.map((row) => reminders.change(row.id, once)));
  expect(broughtBack.filter((outcome) => !('refused' in outcome))).toHaveLength(1);
});

databaseTest('the list has the order of its parts', async () => {
  const at = (day: string, timeOfDay: string) => ({ day, timeOfDay });
  const dueFirst = await make({ ...once, words: 'due first', ...at('2027-01-01', '09:00') });
  await make({ ...once, words: 'due second', ...at('2027-01-01', '10:00') });
  const snoozed = await make({ ...once, words: 'snoozed', ...at('2027-01-01', '08:00') });
  await make({ ...once, words: 'in a month', ...at('2027-02-01', '09:00') });
  await make({ ...once, words: 'in an hour', ...at('2027-01-01', '11:30') });
  await make({ ...once, words: 'in minutes', ...at('2027-01-01', '10:40') });
  const paused = await make({ ...daily, words: 'paused', ...at('2027-01-02', '09:00') });
  const endedFirst = await make({ ...once, words: 'ended first' });
  const endedLast = await make({ ...once, words: 'ended last' });
  accepted(await reminders.delete(endedFirst.id));
  clock = kolkata('2027-01-01T08:01');
  accepted(await reminders.delete(endedLast.id));
  accepted(await reminders.pause(paused.id));
  clock = kolkata('2027-01-01T10:30');
  await claim();
  const { due_at: dueAt } = await readRow(snoozed.id);
  accepted(await reminders.snooze(snoozed.id, { dueAt, length: '30-minutes' }));

  const list = await listed();
  expect(list.map(({ words, state }) => `${state}: ${words}`)).toEqual([
    'due: due second',
    'due: due first',
    'coming: in minutes',
    'snoozed: snoozed',
    'coming: in an hour',
    'coming: in a month',
    'paused: paused',
    'deleted: ended last',
    'deleted: ended first',
  ]);
  expect(list[1]?.id).toBe(dueFirst.id);
});

databaseTest('a list has at most 500, and leaves out those that ended first', async () => {
  const { id } = await make(once);
  await pool.query(
    `insert into reminders (words, day, time_of_day, repeat, made_at, ended_at)
     select 'Ended ' || number, '2026-12-01', '09:00', 'none', $1, $1::timestamptz - number * interval '1 minute'
     from generate_series(1, 505) as number`,
    [NOW],
  );
  const list = await listed();
  expect(list).toHaveLength(500);
  expect(list[0]?.id).toBe(id);
  expect(list.at(-1)?.words).toBe('Ended 499');
});

databaseTest('edit brings an ended one back', async () => {
  const due = await makeDue(once);
  await markSent(due.id);
  accepted(await reminders.markDone(due.id, due.dueAt));
  const inTenDays = { ...once, day: '2027-01-11' };
  expect(await change(due.id, inTenDays)).toMatchObject({
    day: '2027-01-11',
    state: 'coming',
    nextDueAt: kolkata('2027-01-11T09:00'),
    dueAt: due.dueAt,
    isDue: false,
    doneAt: null,
    notifyAt: null,
    sendResult: null,
    endedAt: null,
  });
  expect(await readRow(due.id)).toMatchObject({ send_started_at: null });

  clock = new Date(clock.getTime() + 8 * DAY);
  await pool.query("delete from reminders where ended_at < $1::timestamptz - interval '7 days'", [
    clock,
  ]);
  clock = kolkata('2027-01-11T09:01');
  await claim();
  expect(await listed()).toMatchObject([
    { id: due.id, state: 'due', dueAt: kolkata('2027-01-11T09:00') },
  ]);
});

databaseTest('new words alone bring an ended one back too', async () => {
  const { id } = await make(once);
  accepted(await reminders.delete(id));
  expect(await change(id, { ...once, words: 'Call the plumber' })).toMatchObject({
    words: 'Call the plumber',
    state: 'coming',
    nextDueAt: kolkata('2027-01-01T09:00'),
  });
  const repeating = await makeDue(daily);
  accepted(await reminders.delete(repeating.id));
  expect(await change(repeating.id, daily)).toMatchObject({
    state: 'coming',
    nextDueAt: kolkata('2027-01-02T09:00'),
  });
});

databaseTest('an ended one whose time has passed needs a new time', async () => {
  const due = await makeDue(once);
  accepted(await reminders.markDone(due.id, due.dueAt));
  expect(await reminders.change(due.id, { ...once, words: 'Call the plumber' })).toEqual({
    refused: 'wrong_field',
    sentence: 'Not saved: this time has passed. Choose one after Fri 1 Jan 2027, 09:01.',
  });
  expect(await listed()).toMatchObject([{ state: 'done', words: once.words }]);
});

databaseTest('no pause without a repeat', async () => {
  const { id } = await make(weekly);
  accepted(await reminders.pause(id));
  expect(await change(id, { ...weekly, timeOfDay: '10:00' })).toMatchObject({
    state: 'paused',
    pausedAt: NOW,
    nextDueAt: kolkata('2027-01-04T10:00'),
  });
  expect(await change(id, once)).toMatchObject({ state: 'coming', pausedAt: null, weekDays: null });
  clock = kolkata('2027-01-01T09:01');
  await claim();
  expect(await listed()).toMatchObject([{ state: 'due' }]);
});

databaseTest('new words leave what is due', async () => {
  const due = await makeDue(daily);
  const before = await readRow(due.id);
  const words = 'Water the basil and the mint';
  expect(await change(due.id, { ...daily, words })).toEqual({ ...due, words });
  expect(await readRow(due.id)).toEqual({ ...before, words });
  // What the send looks for.
  expect(before).toMatchObject({
    is_due: true,
    notify_at: kolkata('2027-01-01T09:00'),
    send_started_at: null,
  });

  await markSent(due.id);
  const sent = await readRow(due.id);
  await change(due.id, daily);
  expect(await readRow(due.id)).toEqual({ ...sent, words: daily.words });
});

databaseTest.each<[string, ReminderWish, Partial<ReminderWish>, string]>([
  ['day', daily, { day: '2027-01-03' }, '2027-01-03T09:00'],
  ['time', daily, { timeOfDay: '10:00' }, '2027-01-01T10:00'],
  ['repeat', daily, { repeat: 'month' }, '2027-02-01T09:00'],
  ['weekdays', weekly, { weekDays: [1, 6] }, '2027-01-09T09:00'],
])('a change of the %s ends what was due', async (_name, start, wish, next) => {
  const due = await makeDue(start);
  await markSent(due.id);
  await pool.query('update reminders set is_late = true');
  expect(await change(due.id, { ...start, ...wish })).toMatchObject({
    state: 'coming',
    nextDueAt: kolkata(next),
    dueAt: due.dueAt,
    isLate: false,
    notifyAt: null,
    sendResult: null,
  });
  expect(await readRow(due.id)).toMatchObject({ send_started_at: null });
});

databaseTest('never before the claimed time', async () => {
  const due = await makeDue(once);
  const repeating = await makeDue({ ...daily, day: '2027-01-02' });
  // The clock of the machine is set back by two hours.
  clock = kolkata('2027-01-01T07:00');
  await pool.query('update reminders set due_at = $2 where id = $1', [
    repeating.id,
    kolkata('2027-01-01T09:00'),
  ]);
  for (const timeOfDay of ['08:30', '09:00']) {
    // The day differs from the stored one, so that the same time of day is a change too.
    await pool.query("update reminders set day = '2026-12-01' where id = $1", [due.id]);
    expect(await reminders.change(due.id, { ...once, timeOfDay })).toEqual({
      refused: 'wrong_field',
      sentence: 'Not saved: this time has passed. Choose one after Fri 1 Jan 2027, 09:00.',
    });
  }
  expect(await change(due.id, { ...once, timeOfDay: '09:01' })).toMatchObject({
    nextDueAt: kolkata('2027-01-01T09:01'),
  });
  expect(await change(repeating.id, { ...daily, timeOfDay: '08:00' })).toMatchObject({
    nextDueAt: kolkata('2027-01-02T08:00'),
  });
  accepted(await reminders.pause(repeating.id));
  expect(accepted(await reminders.resume(repeating.id))).toMatchObject({
    nextDueAt: kolkata('2027-01-02T08:00'),
  });
});

databaseTest('new words are the words of the owner', async () => {
  const { id } = await make(once);
  await pool.query('update reminders set made_beside_other_text = true');
  expect(await change(id, { ...once, timeOfDay: '10:00' })).toMatchObject({
    madeBesideOtherText: true,
  });
  const words = 'Call the plumber';
  expect(await change(id, { ...once, timeOfDay: '10:00', words })).toMatchObject({
    madeBesideOtherText: false,
  });
  await pool.query('update reminders set made_beside_other_text = true');
  expect(await change(id, { ...once, timeOfDay: '11:00' })).toMatchObject({
    madeBesideOtherText: false,
  });
});

databaseTest('stored words saved again with another time keep the mark', async () => {
  for (const typed of ['ℹ\u200d❤', 'বাহ্\u200c, কাজ্\u200d শেষ', 'অক্\u200cষর ❤\ufe0f\u200d🔥']) {
    const { id, words } = await make({ ...once, words: typed });
    await pool.query('update reminders set made_beside_other_text = true where id = $1', [id]);
    const changed = await change(id, { ...once, words, timeOfDay: '10:00' });
    expect(changed).toMatchObject({ words, madeBesideOtherText: true });
  }
});

databaseTest('an old time ends nothing newer', async () => {
  const first = await makeDue(daily);
  clock = kolkata('2027-01-02T09:01');
  await claim();
  const [second] = await listed();
  const { dueAt } = first;
  expect(await reminders.markDone(first.id, dueAt)).toEqual({
    refused: 'not_possible',
    sentence: 'Not marked as done: this time of the reminder is no longer due.',
  });
  expect(await reminders.snooze(first.id, { dueAt, length: '30-minutes' })).toEqual({
    refused: 'not_possible',
    sentence: 'Not snoozed: this time of the reminder is no longer due.',
  });
  expect(await listed()).toEqual([second]);
  expect(second).toMatchObject({ state: 'due', dueAt: kolkata('2027-01-02T09:00') });

  // The newer time is done, which says nothing of the older one.
  accepted(await reminders.markDone(first.id, kolkata('2027-01-02T09:00')));
  expect(await reminders.markDone(first.id, dueAt)).toMatchObject({ refused: 'not_possible' });
});

databaseTest('done twice', async () => {
  const due = await makeDue(once);
  const first = accepted(await reminders.markDone(due.id, due.dueAt));
  expect(first).toMatchObject({
    wasDoneAlready: false,
    reminder: { state: 'done', doneAt: clock, endedAt: clock },
  });
  clock = new Date(clock.getTime() + HOUR);
  const second = accepted(await reminders.markDone(due.id, due.dueAt));
  expect(second).toEqual({ wasDoneAlready: true, reminder: first.reminder });

  const repeating = await makeDue({ ...daily, day: '2027-01-05' });
  const done = accepted(await reminders.markDone(repeating.id, repeating.dueAt));
  expect(done).toMatchObject({
    wasDoneAlready: false,
    reminder: { state: 'coming', isDue: false, notifyAt: null, endedAt: null, doneAt: clock },
  });
  const again = accepted(await reminders.markDone(repeating.id, repeating.dueAt));
  expect(again.wasDoneAlready).toBe(true);
  // One time of it was done, and the reminder itself was deleted.
  expect(accepted(await reminders.delete(repeating.id))).toMatchObject({ state: 'deleted' });
});

databaseTest('what was changed or deleted is not told as done', async () => {
  const changed = await makeDue(once);
  await change(changed.id, { ...once, timeOfDay: '10:00' });
  const deleted = await makeDue({ ...once, timeOfDay: '09:30' });
  accepted(await reminders.delete(deleted.id));
  for (const { id, dueAt } of [changed, deleted]) {
    expect(await reminders.markDone(id, dueAt)).toMatchObject({ refused: 'not_possible' });
  }
  expect((await listed()).map(({ state }) => state)).toEqual(['coming', 'deleted']);
});

databaseTest('ended means not sent', async () => {
  const done = await makeDue(once);
  accepted(await reminders.markDone(done.id, done.dueAt));
  const snoozed = await makeDue({ ...once, day: '2027-01-02' });
  const { id, dueAt } = snoozed;
  accepted(await reminders.snooze(id, { dueAt, length: '2-hours' }));
  expect(accepted(await reminders.delete(id))).toMatchObject({ state: 'deleted', endedAt: clock });
  const endedAt = clock;
  const repeating = await makeDue({ ...daily, day: '2027-01-03' });
  expect(accepted(await reminders.delete(repeating.id))).toMatchObject({ state: 'deleted' });
  for (const ended of [done, snoozed, repeating]) {
    expect(await readRow(ended.id)).toMatchObject({ is_due: false, notify_at: null });
  }

  clock = new Date(clock.getTime() + DAY);
  expect(accepted(await reminders.delete(id))).toMatchObject({ state: 'deleted', endedAt });
  for (const act of [reminders.pause, reminders.resume]) {
    expect(await act(repeating.id)).toMatchObject({ refused: 'not_possible' });
  }
});

databaseTest('the lengths a row may take', async () => {
  const lengthsOf = async (id: string) =>
    (await listed()).find((reminder) => reminder.id === id)?.snoozeLengths;
  const all = ['30-minutes', '2-hours', 'tomorrow-morning'];
  const alone = await makeDue(once);
  expect(alone.snoozeLengths).toEqual(all);
  const repeating = await makeDue({ ...daily, day: '2027-01-02' });
  // Tomorrow at 09:00 it comes again by itself.
  expect(repeating.snoozeLengths).toEqual(['30-minutes', '2-hours']);
  const { id, dueAt } = repeating;

  clock = kolkata('2027-01-03T07:00');
  expect(await lengthsOf(id)).toEqual(['30-minutes']);
  expect(await reminders.snooze(id, { dueAt, length: '2-hours' })).toEqual({
    refused: 'not_possible',
    sentence: 'Not snoozed: the reminder comes again before that.',
  });
  clock = kolkata('2027-01-03T08:30');
  expect(await lengthsOf(id)).toEqual([]);
  clock = kolkata('2027-01-03T08:29');
  expect(await lengthsOf(id)).toEqual(['30-minutes']);
  // A paused one does not come again by itself.
  accepted(await reminders.pause(id));
  expect(await lengthsOf(id)).toEqual(all);
  accepted(await reminders.markDone(id, dueAt));
  expect(await lengthsOf(id)).toEqual([]);
});

databaseTest.each([
  ['30-minutes', '2027-01-01T09:31'],
  ['2-hours', '2027-01-01T11:01'],
  ['tomorrow-morning', '2027-01-02T09:00'],
] as const)('a snooze of %s', async (length, until) => {
  const { id, dueAt } = await makeDue(once);
  await markSent(id);
  expect(accepted(await reminders.snooze(id, { dueAt, length }))).toMatchObject({
    state: 'snoozed',
    isDue: true,
    dueAt,
    notifyAt: kolkata(until),
    sendResult: null,
  });
  expect(await readRow(id)).toMatchObject({ send_started_at: null });
  clock = kolkata(until);
  expect(await listed()).toMatchObject([{ state: 'due' }]);
});

databaseTest('tomorrow morning is counted from the day in Kolkata', async () => {
  const { id, dueAt } = await makeDue(once);
  // Still 1 January in UTC.
  clock = kolkata('2027-01-02T00:30');
  const snoozed = accepted(await reminders.snooze(id, { dueAt, length: 'tomorrow-morning' }));
  expect(snoozed.notifyAt).toEqual(kolkata('2027-01-03T09:00'));
});

databaseTest('a pause holds the times back and a resume goes on after now', async () => {
  const { id } = await make(daily);
  expect(accepted(await reminders.pause(id))).toMatchObject({ state: 'paused', pausedAt: NOW });
  clock = kolkata('2027-01-05T12:00');
  expect(accepted(await reminders.pause(id))).toMatchObject({ pausedAt: NOW });
  await claim();
  expect(await listed()).toMatchObject([{ state: 'paused', isDue: false }]);
  expect(accepted(await reminders.resume(id))).toMatchObject({
    state: 'coming',
    pausedAt: null,
    nextDueAt: kolkata('2027-01-06T09:00'),
  });

  // Its time has come and no tick has claimed it yet, so a second resume must not jump over it.
  clock = kolkata('2027-01-06T09:01');
  expect(accepted(await reminders.resume(id))).toMatchObject({
    nextDueAt: kolkata('2027-01-06T09:00'),
  });

  // The next time lies after now, however old the last one is.
  await claim();
  accepted(await reminders.pause(id));
  clock = kolkata('2027-01-10T12:00');
  expect(await change(id, { ...daily, timeOfDay: '10:00' })).toMatchObject({
    nextDueAt: kolkata('2027-01-11T10:00'),
  });
  clock = kolkata('2027-01-20T12:00');
  expect(accepted(await reminders.resume(id))).toMatchObject({
    nextDueAt: kolkata('2027-01-21T10:00'),
  });
  const alone = await make({ ...once, day: '2027-02-01' });
  expect(await reminders.pause(alone.id)).toEqual({
    refused: 'not_possible',
    sentence: 'Not paused: only a reminder that repeats and has not ended can be paused.',
  });
});

databaseTest('one that is not there is refused by every act', async () => {
  const refusal = { refused: 'unknown_reminder', sentence: 'This reminder does not exist.' };
  const answers = await Promise.all([
    reminders.change('7', once),
    reminders.delete('7'),
    reminders.markDone('7', NOW),
    reminders.snooze('7', { dueAt: NOW, length: '30-minutes' }),
    reminders.pause('7'),
    reminders.resume('7'),
  ]);
  expect(answers).toEqual(answers.map(() => refusal));
});

type Act = (reminder: Reminder & { dueAt: Date }) => Promise<unknown>;
const acts: [string, Act][] = [
  ['Done', ({ id, dueAt }) => reminders.markDone(id, dueAt)],
  ['Delete', ({ id }) => reminders.delete(id)],
  ['Snooze', ({ id, dueAt }) => reminders.snooze(id, { dueAt, length: '30-minutes' })],
  ['Pause', ({ id }) => reminders.pause(id)],
  ['Resume', ({ id }) => reminders.resume(id)],
];

databaseTest.each(acts)(
  'two acts at once: %s and a change',
  async (name, act) => {
    const changes: [string, ReminderWish][] = [
      ['another time', { ...daily, timeOfDay: '10:00' }],
      ['no repeat', { ...once, day: '2027-02-01' }],
      ['new words', { ...daily, words: 'Water the mint' }],
    ];
    const template = await makeDue(daily);
    if (name === 'Resume') await reminders.pause(template.id);
    const copy = async () => {
      const { rows } = await pool.query(
        `insert into reminders (words, day, time_of_day, repeat, next_due_at, due_at, is_due,
         notify_at, paused_at, made_at)
       select words, day, time_of_day, repeat, next_due_at, due_at, is_due, notify_at, paused_at,
         made_at from reminders where id = $1 returning id`,
        [template.id],
      );
      return { ...template, id: rows[0].id };
    };
    const outcomeOf = async (id: string) => {
      const { id: _id, ...row } = await readRow(id);
      await pool.query('delete from reminders where id = $1', [id]);
      return row;
    };

    for (const [, wish] of changes) {
      const actFirst = await copy();
      await act(actFirst);
      await reminders.change(actFirst.id, wish);
      const changeFirst = await copy();
      await reminders.change(changeFirst.id, wish);
      await act(changeFirst);
      const explained = [await outcomeOf(actFirst.id), await outcomeOf(changeFirst.id)];

      for (let round = 0; round < 100; round++) {
        const both = await copy();
        const change = () => reminders.change(both.id, wish);
        if (round % 2 === 0) await Promise.all([act(both), change()]);
        else await Promise.all([change(), act(both)]);
        expect(explained).toContainEqual(await outcomeOf(both.id));
      }
    }
  },
  60_000,
);

databaseTest('an act waits for a change under way and reads what it left', async () => {
  const due = await makeDue(daily);
  await reminders.pause(due.id);
  const { id, dueAt } = due;
  /** Starts the act while another transaction holds the row, then lets that one commit. */
  async function besideAnother<Outcome>(update: string, act: () => Promise<Outcome>) {
    const holder = await pool.connect();
    try {
      await holder.query('begin');
      await holder.query(`update reminders set ${update}`);
      const { rows } = await holder.query('select pg_backend_pid() as pid');
      const outcome = act();
      await expect
        .poll(async () => {
          const waiting = await pool.query(
            'select from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
            [rows[0].pid],
          );
          return waiting.rowCount;
        })
        .toBe(1);
      await holder.query('commit');
      return await outcome;
    } finally {
      holder.release(true);
    }
  }

  const resumed = await besideAnother("time_of_day = '10:00'", () => reminders.resume(id));
  expect(resumed).toMatchObject({ timeOfDay: '10:00', nextDueAt: kolkata('2027-01-01T10:00') });
  const snooze = () => reminders.snooze(id, { dueAt, length: '30-minutes' });
  expect(await besideAnother('is_due = false, notify_at = null', snooze)).toMatchObject({
    refused: 'not_possible',
  });
});

databaseTest('what a tool may say', async () => {
  const { id } = await make(weekly);
  const shown = {
    id,
    words: 'Bins out',
    time: 'Mon 4 Jan 2027, 09:00',
    repeat: 'Every Monday at 09:00',
    state: 'coming',
    isPaused: false,
  };
  const read = async () => {
    const [reminder] = await listed();
    if (reminder === undefined) throw new Error('No reminder is there');
    return reminder;
  };
  for (const isChatMarked of [true, false]) {
    expect(toolView(await read(), isChatMarked)).toEqual(shown);
  }

  await pool.query('update reminders set made_beside_other_text = true');
  expect(toolView(await read(), true)).toEqual(shown);
  const { words: _words, ...others } = shown;
  expect(toolView(await read(), false)).toEqual({
    ...others,
    wordsNotShown: "words not shown: set beside text that is not the owner's",
  });

  accepted(await reminders.delete(id));
  for (const isChatMarked of [true, false]) {
    expect(toolView(await read(), isChatMarked)).toBeNull();
  }
});

databaseTest('a tool is told the time that is due, and no repeat where there is none', async () => {
  const due = await makeDue(daily);
  expect(toolView(due, false)).toMatchObject({ time: 'Fri 1 Jan 2027, 09:00', state: 'due' });
  const alone = await make({ ...once, day: '2027-01-02' });
  expect(toolView(alone, false)).toMatchObject({ time: 'Sat 2 Jan 2027, 09:00', repeat: null });
});
