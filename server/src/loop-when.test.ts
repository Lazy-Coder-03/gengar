import { expect, test } from 'vitest';
import { firstRunAt, type LoopWhen, nextRunAfter, whyWrongWhen } from './loop-when.ts';

const KOLKATA = 'Asia/Kolkata';
const MINUTE = 60_000;
const kolkata = (dayAndTime: string) => new Date(`${dayAndTime}:00+05:30`);

const daily: LoopWhen = { kind: 'times', timeOfDay: '09:00', repeat: 'day' };
const weekly: LoopWhen = { kind: 'times', timeOfDay: '09:00', repeat: 'week', weekDays: [1, 4] };
const monthly: LoopWhen = { kind: 'times', timeOfDay: '09:00', repeat: 'month', monthDay: 31 };

test('interval: the next run is its minutes later', () => {
  const after = new Date('2027-01-01T04:50:07.250Z');
  for (const minutes of [15, 30, 60, 120, 180, 360, 720]) {
    const next = nextRunAfter({ kind: 'interval', minutes }, after, KOLKATA);
    expect(next.getTime() - after.getTime()).toBe(minutes * MINUTE);
  }
});

test('a loop that paces itself and names no time runs a day later', () => {
  const next = nextRunAfter({ kind: 'self' }, new Date('2027-01-01T04:50:00Z'), KOLKATA);
  expect(next).toEqual(new Date('2027-01-02T04:50:00Z'));
});

test.each<[string, LoopWhen, string, string]>([
  ['later the same day', daily, '2027-01-01T08:59', '2027-01-01T09:00'],
  ['the next day', daily, '2027-01-01T10:20', '2027-01-02T09:00'],
  // Friday 1 January 2027, then the Monday and the Thursday after it.
  ['the first weekday of the list', weekly, '2027-01-01T10:20', '2027-01-04T09:00'],
  ['the next weekday of the list', weekly, '2027-01-04T10:20', '2027-01-07T09:00'],
  ['the 31st', monthly, '2027-01-01T10:20', '2027-01-31T09:00'],
  ['the last day of February', monthly, '2027-01-31T10:20', '2027-02-28T09:00'],
  ['the last day of April', monthly, '2027-03-31T10:20', '2027-04-30T09:00'],
  ['the day of the month', { ...monthly, monthDay: 5 }, '2027-01-05T10:20', '2027-02-05T09:00'],
])('set time: %s', (_name, when, after, next) => {
  expect(nextRunAfter(when, kolkata(after), KOLKATA)).toEqual(kolkata(next));
});

test('set time: an hour that the zone skips comes right after the gap', () => {
  // New York goes from 02:00 to 03:00 on 14 March 2027.
  const when: LoopWhen = { ...daily, timeOfDay: '02:30' };
  const next = nextRunAfter(when, new Date('2027-03-13T12:00:00Z'), 'America/New_York');
  expect(next).toEqual(new Date('2027-03-14T07:00:00Z'));
});

test('the last second: a run at its very time gets the time after it', () => {
  const at = kolkata('2027-01-04T09:00');
  expect(nextRunAfter(daily, at, KOLKATA)).toEqual(kolkata('2027-01-05T09:00'));
  expect(nextRunAfter(weekly, at, KOLKATA)).toEqual(kolkata('2027-01-07T09:00'));
  const lastOfMonth = kolkata('2027-02-28T09:00');
  expect(nextRunAfter(monthly, lastOfMonth, KOLKATA)).toEqual(kolkata('2027-03-31T09:00'));
  // One second earlier it is still to come.
  expect(nextRunAfter(daily, new Date(at.getTime() - 1000), KOLKATA)).toEqual(at);
});

test('the first run is at once, or at the next set time', () => {
  const now = kolkata('2027-01-01T10:20');
  expect(firstRunAt({ kind: 'interval', minutes: 180 }, now, KOLKATA)).toEqual(now);
  expect(firstRunAt({ kind: 'self' }, now, KOLKATA)).toEqual(now);
  expect(firstRunAt(daily, now, KOLKATA)).toEqual(kolkata('2027-01-02T09:00'));
});

test('a when that a loop can have', () => {
  const possible: LoopWhen[] = [
    { kind: 'interval', minutes: 15 },
    { kind: 'interval', minutes: 720 },
    { kind: 'self' },
    { ...daily, timeOfDay: '23:59' },
    { ...weekly, weekDays: [1, 2, 3, 4, 5, 6, 7] },
    { ...monthly, monthDay: 1 },
    monthly,
  ];
  for (const when of possible) expect(whyWrongWhen(when), JSON.stringify(when)).toBeUndefined();
});

const NO_SUCH_INTERVAL = 'The interval is 15 or 30 minutes, or 1, 2, 3, 6 or 12 hours.';
const NO_SUCH_TIME = 'This time does not exist. A time is written as 09:00.';
const NO_SUCH_WEEKDAY = 'A weekday is a number from 1 for Monday to 7 for Sunday.';
const NO_SUCH_MONTH_DAY = 'The day of the month is a number from 1 to 31.';

test.each([
  ['an interval of 14 minutes', { kind: 'interval', minutes: 14 }, NO_SUCH_INTERVAL],
  ['an interval of 45 minutes', { kind: 'interval', minutes: 45 }, NO_SUCH_INTERVAL],
  ['an interval of 721 minutes', { kind: 'interval', minutes: 721 }, NO_SUCH_INTERVAL],
  ['the hour 24', { ...daily, timeOfDay: '24:00' }, NO_SUCH_TIME],
  ['a time with seconds', { ...daily, timeOfDay: '09:00:30' }, NO_SUCH_TIME],
  ['a year', { ...daily, repeat: 'year' }, 'A loop repeats every day, week or month.'],
  ['no weekday', { ...weekly, weekDays: [] }, 'Choose at least one weekday.'],
  ['weekdays left out', { ...daily, repeat: 'week' }, 'Choose at least one weekday.'],
  ['the weekday 0', { ...weekly, weekDays: [0] }, NO_SUCH_WEEKDAY],
  ['the weekday 8 beside a real one', { ...weekly, weekDays: [1, 8] }, NO_SUCH_WEEKDAY],
  ['weekdays without a week', { ...daily, weekDays: [1] }, 'Weekdays go only with every week.'],
  ['the day 0 of a month', { ...monthly, monthDay: 0 }, NO_SUCH_MONTH_DAY],
  ['the day 32 of a month', { ...monthly, monthDay: 32 }, NO_SUCH_MONTH_DAY],
  ['half a day of a month', { ...monthly, monthDay: 1.5 }, NO_SUCH_MONTH_DAY],
  ['a month without its day', { ...daily, repeat: 'month' }, NO_SUCH_MONTH_DAY],
  [
    'a day of the month without a month',
    { ...daily, monthDay: 1 },
    'A day of the month goes only with every month.',
  ],
])('%s is no when of a loop', (_name, when, sentence) => {
  expect(whyWrongWhen(when as LoopWhen)).toBe(sentence);
});
