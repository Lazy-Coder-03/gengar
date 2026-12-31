import { expect, test } from 'vitest';
import type { ReminderRule } from './reminder-calendar.ts';
import { repeatInWords, timeInWords } from './reminder-words.ts';

function wordsOf(changes: Partial<ReminderRule>): string | null {
  return repeatInWords({
    day: '2027-01-04',
    timeOfDay: '09:00',
    timeZone: 'Asia/Kolkata',
    repeat: 'day',
    weekDays: null,
    ...changes,
  });
}

test.each([
  { instant: '2027-01-01T03:30:00Z', zone: 'Asia/Kolkata', words: 'Fri 1 Jan 2027, 09:00' },
  { instant: '2026-12-31T12:34:59Z', zone: 'Asia/Kolkata', words: 'Thu 31 Dec 2026, 18:04' },
  { instant: '2026-12-31T18:30:00Z', zone: 'Asia/Kolkata', words: 'Fri 1 Jan 2027, 00:00' },
  { instant: '2026-12-31T18:30:00Z', zone: 'Europe/Berlin', words: 'Thu 31 Dec 2026, 19:30' },
  { instant: '2027-07-04T03:30:00Z', zone: 'Europe/Berlin', words: 'Sun 4 Jul 2027, 05:30' },
  { instant: '0027-01-01T03:07:00Z', zone: 'Asia/Kolkata', words: 'Fri 1 Jan 27, 09:00' },
  { instant: '+010000-01-01T03:30:00Z', zone: 'Asia/Kolkata', words: 'Sat 1 Jan 10000, 09:00' },
])('$instant in $zone is $words', ({ instant, zone, words }) => {
  expect(timeInWords(new Date(instant), zone)).toBe(words);
});

test('every month and every weekday of a time', () => {
  const days: string[] = [];
  for (let month = 0; month < 12; month++) {
    days.push(timeInWords(new Date(Date.UTC(2027, month, 1, 6)), 'Asia/Kolkata'));
  }
  expect(days).toEqual([
    'Fri 1 Jan 2027, 11:30',
    'Mon 1 Feb 2027, 11:30',
    'Mon 1 Mar 2027, 11:30',
    'Thu 1 Apr 2027, 11:30',
    'Sat 1 May 2027, 11:30',
    'Tue 1 Jun 2027, 11:30',
    'Thu 1 Jul 2027, 11:30',
    'Sun 1 Aug 2027, 11:30',
    'Wed 1 Sep 2027, 11:30',
    'Fri 1 Oct 2027, 11:30',
    'Mon 1 Nov 2027, 11:30',
    'Wed 1 Dec 2027, 11:30',
  ]);
});

test('every day', () => {
  expect(wordsOf({})).toBe('Every day at 09:00');
  expect(wordsOf({ timeOfDay: '18:05' })).toBe('Every day at 18:05');
});

test.each([
  { weekDays: [1], words: 'Every Monday at 09:00' },
  { weekDays: [7], words: 'Every Sunday at 09:00' },
  { weekDays: [1, 4], words: 'Every Monday and Thursday at 09:00' },
  { weekDays: [4, 1], words: 'Every Monday and Thursday at 09:00' },
  { weekDays: [2, 3, 6], words: 'Every Tuesday, Wednesday and Saturday at 09:00' },
  { weekDays: [1, 2, 3, 4, 5], words: 'Monday to Friday at 09:00' },
  { weekDays: [5, 4, 3, 2, 1], words: 'Monday to Friday at 09:00' },
  {
    weekDays: [1, 2, 3, 4, 6],
    words: 'Every Monday, Tuesday, Wednesday, Thursday and Saturday at 09:00',
  },
])('the weekdays $weekDays are "$words"', ({ weekDays, words }) => {
  const asGiven = [...weekDays];
  expect(wordsOf({ repeat: 'week', weekDays })).toBe(words);
  expect(weekDays, 'the rule stays as it is').toEqual(asGiven);
});

test.each([
  { day: '2027-01-01', words: 'Every month on the 1st at 09:00' },
  { day: '2027-01-02', words: 'Every month on the 2nd at 09:00' },
  { day: '2027-01-03', words: 'Every month on the 3rd at 09:00' },
  { day: '2027-01-04', words: 'Every month on the 4th at 09:00' },
  { day: '2027-01-11', words: 'Every month on the 11th at 09:00' },
  { day: '2027-01-12', words: 'Every month on the 12th at 09:00' },
  { day: '2027-01-13', words: 'Every month on the 13th at 09:00' },
  { day: '2027-01-21', words: 'Every month on the 21st at 09:00' },
  { day: '2027-01-22', words: 'Every month on the 22nd at 09:00' },
  { day: '2027-01-23', words: 'Every month on the 23rd at 09:00' },
  { day: '2027-01-28', words: 'Every month on the 28th at 09:00' },
  {
    day: '2027-01-29',
    words: 'Every month on the 29th, or the last day of a shorter month, at 09:00',
  },
  {
    day: '2027-01-30',
    words: 'Every month on the 30th, or the last day of a shorter month, at 09:00',
  },
  {
    day: '2027-01-31',
    words: 'Every month on the 31st, or the last day of a shorter month, at 09:00',
  },
])('a month from $day is "$words"', ({ day, words }) => {
  expect(wordsOf({ day, repeat: 'month' })).toBe(words);
});

test.each([
  { day: '2027-03-14', words: 'Every year on 14 March at 09:00' },
  { day: '2027-02-28', words: 'Every year on 28 February at 09:00' },
  { day: '2027-01-29', words: 'Every year on 29 January at 09:00' },
  { day: '2027-12-31', words: 'Every year on 31 December at 09:00' },
  {
    day: '2028-02-29',
    words: 'Every year on 29 February, or 28 February in other years, at 09:00',
  },
])('a year from $day is "$words"', ({ day, words }) => {
  expect(wordsOf({ day, repeat: 'year' })).toBe(words);
});

test('one that does not repeat has no words for a repeat', () => {
  expect(wordsOf({ repeat: 'none' })).toBeNull();
});

test('a week without a weekday throws', () => {
  for (const weekDays of [null, []]) {
    expect(() => wordsOf({ repeat: 'week', weekDays })).toThrow('A weekly repeat has no weekday');
  }
});
