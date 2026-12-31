import { expect, test, vi } from 'vitest';
import { firstTimeAfter, instantOf, type ReminderRule } from './reminder-calendar.ts';

const KOLKATA = 'Asia/Kolkata';
const BERLIN = 'Europe/Berlin';

function ruleWith(changes: Partial<ReminderRule>): ReminderRule {
  return {
    day: '2027-01-01',
    timeOfDay: '09:00',
    timeZone: KOLKATA,
    repeat: 'day',
    weekDays: null,
    ...changes,
  };
}

/** The first times of a rule, each found from the one before it. */
function timesOf(rule: ReminderRule, count: number, after = '2026-12-31T00:00:00Z'): string[] {
  const times: string[] = [];
  let last = new Date(after);
  while (times.length < count) {
    const next = firstTimeAfter(rule, last);
    if (next === null) break;
    times.push(next.toISOString());
    last = next;
  }
  return times;
}

function daysOf(rule: ReminderRule, count: number, after?: string): string[] {
  // At 09:00 in Kolkata the day in UTC is the same one.
  return timesOf(rule, count, after).map((time) => time.slice(0, 10));
}

test.each([
  { day: '2027-01-01', time: '09:00', zone: KOLKATA, instant: '2027-01-01T03:30:00.000Z' },
  { day: '2027-01-01', time: '00:00', zone: KOLKATA, instant: '2026-12-31T18:30:00.000Z' },
  { day: '2027-12-31', time: '23:59', zone: KOLKATA, instant: '2027-12-31T18:29:00.000Z' },
  { day: '2027-01-15', time: '09:00', zone: BERLIN, instant: '2027-01-15T08:00:00.000Z' },
  { day: '2027-07-15', time: '09:00', zone: BERLIN, instant: '2027-07-15T07:00:00.000Z' },
  {
    day: '2027-07-15',
    time: '09:00',
    zone: 'America/New_York',
    instant: '2027-07-15T13:00:00.000Z',
  },
])('$day $time in $zone is $instant', ({ day, time, zone, instant }) => {
  expect(instantOf(day, time, zone).toISOString()).toBe(instant);
});

test.each([
  { time: '01:59', instant: '2027-03-28T00:59:00.000Z' },
  { time: '02:00', instant: '2027-03-28T01:00:00.000Z' },
  { time: '02:30', instant: '2027-03-28T01:00:00.000Z' },
  { time: '02:59', instant: '2027-03-28T01:00:00.000Z' },
  { time: '03:00', instant: '2027-03-28T01:00:00.000Z' },
  { time: '03:01', instant: '2027-03-28T01:01:00.000Z' },
])('the skipped hour in Berlin: $time is $instant', ({ time, instant }) => {
  expect(instantOf('2027-03-28', time, BERLIN).toISOString()).toBe(instant);
});

test.each([
  { time: '01:59', instant: '2027-10-30T23:59:00.000Z' },
  { time: '02:00', instant: '2027-10-31T00:00:00.000Z' },
  { time: '02:30', instant: '2027-10-31T00:30:00.000Z' },
  { time: '02:59', instant: '2027-10-31T00:59:00.000Z' },
  { time: '03:00', instant: '2027-10-31T02:00:00.000Z' },
])('the doubled hour in Berlin: $time is $instant, the earlier one', ({ time, instant }) => {
  expect(instantOf('2027-10-31', time, BERLIN).toISOString()).toBe(instant);
});

test('a time on a day that the zone skipped is the first instant of the next day', () => {
  // Samoa crossed the date line and had no 30 December 2011.
  const zone = 'Pacific/Apia';
  const firstOfNextDay = '2011-12-30T10:00:00.000Z';
  expect(instantOf('2011-12-31', '00:00', zone).toISOString()).toBe(firstOfNextDay);
  expect(instantOf('2011-12-30', '00:00', zone).toISOString()).toBe(firstOfNextDay);
  expect(instantOf('2011-12-30', '23:59', zone).toISOString()).toBe(firstOfNextDay);
});

test('what is no day, no time or no zone throws', () => {
  expect(() => instantOf('soon', '09:00', KOLKATA)).toThrow(RangeError);
  expect(() => instantOf('2027-01-01', '25:00', KOLKATA)).toThrow(RangeError);
  expect(() => instantOf('2027-01-01', '09:00', 'Asia/Nowhere')).toThrow(RangeError);
});

test.each([
  // The clocks of India were 5:53:28 ahead then, which counts as 5:53.
  { day: '0001-01-01', instant: '0001-01-01T03:07:00.000Z' },
  { day: '0027-01-01', instant: '0027-01-01T03:07:00.000Z' },
  { day: '0099-12-31', instant: '0099-12-31T03:07:00.000Z' },
  { day: '9999-12-31', instant: '9999-12-31T03:30:00.000Z' },
])('09:00 on $day is $instant', ({ day, instant }) => {
  expect(instantOf(day, '09:00', KOLKATA).toISOString()).toBe(instant);
  const once = ruleWith({ day, repeat: 'none' });
  expect(firstTimeAfter(once, new Date(instant))).toBeNull();
});

test('a repeat from the year 27 on goes on today', () => {
  const now = new Date('2027-01-01T03:30:00Z');
  const next = new Date('2027-01-02T03:30:00Z');
  expect(firstTimeAfter(ruleWith({ day: '0027-01-01' }), now)).toEqual(next);
});

test('February of the year 0 has 29 days', () => {
  const rule = ruleWith({ day: '0000-01-31', repeat: 'month' });
  const afterJanuary = new Date('0000-02-01T00:00:00Z');
  expect(firstTimeAfter(rule, afterJanuary)?.toISOString()).toBe('0000-02-29T03:07:00.000Z');
});

test.each(['day', 'week', 'month', 'year'] as const)(
  'a repeat by %s ends or throws at the far ends of what a date can hold',
  (repeat) => {
    const rule = ruleWith({ repeat, weekDays: repeat === 'week' ? [5] : null });
    const first = new Date('2027-01-01T03:30:00Z');
    expect(firstTimeAfter(rule, new Date(-8.64e15))).toEqual(first);
    expect(() => firstTimeAfter(rule, new Date(8.64e15))).toThrow();
  },
);

test('after the last day of 9999 comes the year 10000', () => {
  const lastTime = new Date('9999-12-31T03:30:00Z');
  const next = new Date('+010000-01-01T03:30:00Z');
  expect(firstTimeAfter(ruleWith({}), lastTime)).toEqual(next);
});

test('a clock that never settles throws', () => {
  let year = 2000;
  const read = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts').mockImplementation(() => {
    // Fails the test where the code would go on for ever.
    if (year > 10_000) throw new Error('it did not end');
    year += 1;
    const others = ['month', 'day', 'hour', 'minute'] as const;
    return [{ type: 'year', value: String(year) }, ...others.map((type) => ({ type, value: '1' }))];
  });
  try {
    expect(() => instantOf('2027-01-01', '09:00', KOLKATA)).toThrow('No instant');
  } finally {
    read.mockRestore();
  }
});

test('the 31st in a shorter month', () => {
  const days = daysOf(ruleWith({ day: '2027-01-31', repeat: 'month' }), 72);
  expect(days.slice(0, 14)).toEqual([
    '2027-01-31',
    '2027-02-28',
    '2027-03-31',
    '2027-04-30',
    '2027-05-31',
    '2027-06-30',
    '2027-07-31',
    '2027-08-31',
    '2027-09-30',
    '2027-10-31',
    '2027-11-30',
    '2027-12-31',
    '2028-01-31',
    '2028-02-29',
  ]);
  expect(days.at(-1)).toBe('2032-12-31');
});

test.each([29, 30, 31])('the %ith of each month from 2027 to 2032', (dayOfMonth) => {
  const expected: string[] = [];
  for (let year = 2027; year <= 2032; year++) {
    for (let month = 1; month <= 12; month++) {
      // Day 0 of the next month is the last one of this month.
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const day = String(Math.min(dayOfMonth, lastDay));
      expected.push(`${year}-${String(month).padStart(2, '0')}-${day}`);
    }
  }
  const rule = ruleWith({ day: `2027-01-${dayOfMonth}`, repeat: 'month' });
  expect(daysOf(rule, 72)).toEqual(expected);
});

test('a month on the 4th', () => {
  const rule = ruleWith({ day: '2027-11-04', repeat: 'month' });
  expect(daysOf(rule, 3)).toEqual(['2027-11-04', '2027-12-04', '2028-01-04']);
});

test('29 February', () => {
  const rule = ruleWith({ day: '2028-02-29', repeat: 'year' });
  expect(daysOf(rule, 5)).toEqual([
    '2028-02-29',
    '2029-02-28',
    '2030-02-28',
    '2031-02-28',
    '2032-02-29',
  ]);
  // The first day may lie in the past, where a leap year came before.
  const olderRule = ruleWith({ day: '2024-02-29', repeat: 'year' });
  expect(daysOf(olderRule, 6)).toEqual([
    '2027-02-28',
    '2028-02-29',
    '2029-02-28',
    '2030-02-28',
    '2031-02-28',
    '2032-02-29',
  ]);
});

test('a year on 14 March', () => {
  const rule = ruleWith({ day: '2027-03-14', repeat: 'year' });
  expect(daysOf(rule, 3)).toEqual(['2027-03-14', '2028-03-14', '2029-03-14']);
});

test('the chosen weekdays', () => {
  // 1 January 2027 is a Friday.
  const mondays = ruleWith({ repeat: 'week', weekDays: [1] });
  expect(daysOf(mondays, 3)).toEqual(['2027-01-04', '2027-01-11', '2027-01-18']);
  const mondaysAndThursdays = ruleWith({ repeat: 'week', weekDays: [4, 1] });
  expect(daysOf(mondaysAndThursdays, 4)).toEqual([
    '2027-01-04',
    '2027-01-07',
    '2027-01-11',
    '2027-01-14',
  ]);
  const fridaysAndSundays = ruleWith({ repeat: 'week', weekDays: [5, 7] });
  expect(daysOf(fridaysAndSundays, 3)).toEqual(['2027-01-01', '2027-01-03', '2027-01-08']);
});

test('a week without a weekday throws', () => {
  const start = new Date('2027-01-01T00:00:00Z');
  for (const weekDays of [null, [], [8]]) {
    expect(() => firstTimeAfter(ruleWith({ repeat: 'week', weekDays }), start)).toThrow(
      'No day fits the repeat',
    );
  }
});

test('strictly after', () => {
  const daily = ruleWith({});
  const first = new Date('2027-01-01T03:30:00Z');
  const justBefore = new Date(first.getTime() - 1);
  expect(firstTimeAfter(daily, justBefore)).toEqual(first);
  expect(firstTimeAfter(daily, first)).toEqual(new Date('2027-01-02T03:30:00Z'));

  const yearly = ruleWith({ repeat: 'year' });
  expect(firstTimeAfter(yearly, first)).toEqual(new Date('2028-01-01T03:30:00Z'));
  // 366 days, the longest way from one time to the next.
  const inLeapYear = new Date('2028-01-01T03:30:00Z');
  expect(firstTimeAfter(yearly, inLeapYear)).toEqual(new Date('2029-01-01T03:30:00Z'));
});

test('no time comes before the first day', () => {
  const longBefore = new Date('2020-05-05T00:00:00Z');
  const first = new Date('2027-01-01T03:30:00Z');
  for (const repeat of ['none', 'day', 'month', 'year'] as const) {
    expect(firstTimeAfter(ruleWith({ repeat }), longBefore)).toEqual(first);
  }
});

test('one that does not repeat has one time', () => {
  const once = ruleWith({ repeat: 'none' });
  expect(timesOf(once, 2)).toEqual(['2027-01-01T03:30:00.000Z']);
  expect(firstTimeAfter(once, new Date('2027-01-01T03:30:00Z'))).toBeNull();
});

test('the last minute of a year', () => {
  const rule = ruleWith({ day: '2027-12-31', timeOfDay: '23:59' });
  expect(timesOf(rule, 2)).toEqual(['2027-12-31T18:29:00.000Z', '2028-01-01T18:29:00.000Z']);
  // In Kolkata this instant is already in 2028, in UTC still in 2027.
  const newYear = new Date('2027-12-31T18:30:00Z');
  expect(firstTimeAfter(ruleWith({ repeat: 'year' }), newYear)).toEqual(
    new Date('2028-01-01T03:30:00Z'),
  );
  expect(firstTimeAfter({ ...rule, repeat: 'year' }, newYear)).toEqual(
    new Date('2028-12-31T18:29:00Z'),
  );
});

test('09:00 stays 09:00', () => {
  const daily = ruleWith({ day: '2027-03-27', timeZone: BERLIN });
  expect(timesOf(daily, 3)).toEqual([
    '2027-03-27T08:00:00.000Z',
    '2027-03-28T07:00:00.000Z',
    '2027-03-29T07:00:00.000Z',
  ]);
  expect(timesOf(daily, 3, '2027-10-30T00:00:00Z')).toEqual([
    '2027-10-30T07:00:00.000Z',
    '2027-10-31T08:00:00.000Z',
    '2027-11-01T08:00:00.000Z',
  ]);
});

test('a daily time in the skipped and in the doubled hour comes once a day', () => {
  const daily = ruleWith({ day: '2027-03-27', timeOfDay: '02:30', timeZone: BERLIN });
  expect(timesOf(daily, 3)).toEqual([
    '2027-03-27T01:30:00.000Z',
    '2027-03-28T01:00:00.000Z',
    '2027-03-29T00:30:00.000Z',
  ]);
  expect(timesOf(daily, 3, '2027-10-30T00:00:00Z')).toEqual([
    '2027-10-30T00:30:00.000Z',
    '2027-10-31T00:30:00.000Z',
    '2027-11-01T01:30:00.000Z',
  ]);
});
