import { expect, test } from 'vitest';
import type { LoopWhen } from './loop-when.ts';
import {
  costAfter,
  costInWords,
  type EndedRun,
  lastResultInWords,
  monthInWords,
  monthOfAllInWords,
  resultInWords,
  type ShownState,
  stateInWords,
  statusInWords,
  whenInWords,
} from './loop-words.ts';

const daily: LoopWhen = { kind: 'times', timeOfDay: '09:00', repeat: 'day' };

test.each<[string, LoopWhen]>([
  ['Every 15 minutes', { kind: 'interval', minutes: 15 }],
  ['Every 30 minutes', { kind: 'interval', minutes: 30 }],
  ['Every hour', { kind: 'interval', minutes: 60 }],
  ['Every 2 hours', { kind: 'interval', minutes: 120 }],
  ['Every 3 hours', { kind: 'interval', minutes: 180 }],
  ['Every 12 hours', { kind: 'interval', minutes: 720 }],
  ['Every day at 09:00', daily],
  ['Every Monday at 09:00', { ...daily, repeat: 'week', weekDays: [1] }],
  ['Monday to Friday at 09:00', { ...daily, repeat: 'week', weekDays: [1, 2, 3, 4, 5] }],
  ['Every month on the 5th at 09:00', { ...daily, repeat: 'month', monthDay: 5 }],
  [
    'Every month on the 31st, or the last day of a shorter month, at 09:00',
    { ...daily, repeat: 'month', monthDay: 31 },
  ],
  ['Gengar decides', { kind: 'self' }],
])('%s', (words, when) => {
  expect(whenInWords(when)).toBe(words);
});

test.each([
  ['$0.42', 0.42, false],
  ['$5.00', 4.999, false],
  ['$1234.50', 1234.5, false],
  ['$0.01', 0.01, false],
  // Rounded it would be $0.01, and it is less.
  ['under $0.01', 0.0099, false],
  ['under $0.01', 0.0000012, false],
  ['about $0.03', 0.03, true],
  ['about $0.01', 0.01, true],
  ['Cost not known', null, false],
  // Of a run that never called the model.
  ['$0.00', 0, false],
])('a cost is told as %s for %s', (words, costUsd, isEstimate) => {
  expect(costInWords({ costUsd, isEstimate })).toBe(words);
});

const KOLKATA = 'Asia/Kolkata';
const kolkata = (dayAndTime: string) => new Date(`${dayAndTime}:00+05:30`);
const goesOnAt = new Date('2027-02-01T00:00:00Z');
const lastDay = '2027-01-31';

test.each<[string, string, ShownState]>([
  [
    'coming up',
    'Next run Fri 1 Jan 2027, 12:00',
    { state: 'coming_up', nextRunAt: kolkata('2027-01-01T12:00'), lastDay },
  ],
  [
    'coming up, and its next run lies after its last day',
    'No more runs. Its last day is Sun 31 Jan 2027.',
    { state: 'coming_up', nextRunAt: null, lastDay },
  ],
  [
    'due, and held up',
    'Due since Fri 1 Jan 2027, 10:00. It starts once what is under way has ended.',
    { state: 'due', since: kolkata('2027-01-01T10:00'), isHeldUp: true, startsSoon: false },
  ],
  [
    'due, and nothing in its way',
    'Due since Fri 1 Jan 2027, 10:00',
    { state: 'due', since: kolkata('2027-01-01T10:00'), isHeldUp: false, startsSoon: false },
  ],
  [
    'due since a moment',
    'Starts in a moment',
    { state: 'due', since: kolkata('2027-01-01T10:00'), isHeldUp: false, startsSoon: true },
  ],
  [
    'running',
    'Running since Fri 1 Jan 2027, 10:18',
    { state: 'running', since: kolkata('2027-01-01T10:18') },
  ],
  ['waiting', 'A command waits for your answer. No run starts before that.', { state: 'waiting' }],
  [
    'at its limit',
    'At its limit of $5.00. Goes on Mon 1 Feb 2027.',
    { state: 'at_limit', limit: 'own', limitUsd: 5, goesOnAt, lastDay },
  ],
  [
    'all loops at theirs',
    'All loops are at their limit of $50.00. Goes on Mon 1 Feb 2027.',
    { state: 'at_limit', limit: 'all', limitUsd: 50, goesOnAt, lastDay },
  ],
  [
    'credit used up',
    'The month’s credit is used up. Goes on Mon 1 Feb 2027.',
    { state: 'at_limit', limit: 'credit', limitUsd: 200, goesOnAt, lastDay },
  ],
  [
    'at its limit until after its last day',
    'At its limit of $5.00. No more runs before its last day, Sun 31 Jan 2027.',
    { state: 'at_limit', limit: 'own', limitUsd: 5, goesOnAt: null, lastDay },
  ],
  [
    'all loops at theirs until after its last day',
    'All loops are at their limit of $50.00. No more runs before its last day, Sun 31 Jan 2027.',
    { state: 'at_limit', limit: 'all', limitUsd: 50, goesOnAt: null, lastDay },
  ],
  [
    'credit used up until after its last day',
    'The month’s credit is used up. No more runs before its last day, Sun 31 Jan 2027.',
    { state: 'at_limit', limit: 'credit', limitUsd: 200, goesOnAt: null, lastDay },
  ],
  ['paused', 'Paused by you', { state: 'paused', pauseReason: 'owner' }],
  [
    'paused after failures',
    'Paused: 3 runs in a row failed.',
    { state: 'paused', pauseReason: 'failures' },
  ],
  [
    'paused, made beside text of others',
    'Paused until you press Resume. It was made in a chat with text that is not yours.',
    { state: 'paused', pauseReason: 'other_text' },
  ],
  ['ended', 'Ended, its last day was Sun 31 Jan 2027', { state: 'ended', lastDay: '2027-01-31' }],
  [
    'deleted',
    'Deleted. Gone with its runs on Fri 8 Jan 2027, 10:20',
    { state: 'deleted', goneAt: kolkata('2027-01-08T10:20') },
  ],
])('the state line: %s', (_name, words, shown) => {
  expect(stateInWords(shown, KOLKATA)).toBe(words);
});

const ended = { words: null, limitUsd: null, failure: null };
const brokeOff = { hasText: true, error: null };

test.each<[string, string | null, EndedRun]>([
  ['Disk C is nearly full', null, { ...ended, result: 'said', words: 'Disk C is nearly full' }],
  ['Nothing to say', 'Nothing to say.', { ...ended, result: 'nothing' }],
  [
    'Ended without a result. Read the run.',
    'It did not say whether there is something to tell you.',
    { ...ended, result: 'no_result' },
  ],
  ['Ended after you denied a command', null, { ...ended, result: 'denied' }],
  [
    'Ended with the loop. Its command did not run.',
    'Ended with the loop. Its command did not run.',
    { ...ended, result: 'closed' },
  ],
  ['Stopped by you', 'Stopped by you.', { ...ended, result: 'stopped' }],
  [
    'Cut off at the limit of $5.00',
    'Cut off at the limit of $5.00.',
    { ...ended, result: 'limit', limitUsd: 5 },
  ],
  // Of a limit that was raised since.
  ['Cut off at the limit', 'Cut off at the limit.', { ...ended, result: 'limit' }],
  [
    'Failed. The reply broke off.',
    'Failed. The reply broke off.',
    { ...ended, result: 'failed', failure: brokeOff },
  ],
  [
    'Failed. No reply. The model could not reply.',
    'Failed. No reply. The model could not reply.',
    { ...ended, result: 'failed', failure: { hasText: false, error: 'The model could not reply' } },
  ],
  // Its reply was never begun, or it took too long.
  ['Failed', 'Failed.', { ...ended, result: 'failed' }],
  [
    'Cut off when the server stopped',
    'Cut off when the server stopped.',
    { ...ended, result: 'server_stopped' },
  ],
])('the result: %s', (inList, statusLine, run) => {
  expect(resultInWords(run)).toBe(inList);
  expect(statusInWords(run)).toBe(statusLine);
});

test.each<[string, EndedRun]>([
  ['Fri 1 Jan 2027, 09:00: nothing to say', { ...ended, result: 'nothing' }],
  ['Fri 1 Jan 2027, 09:00: Disk C is full', { ...ended, result: 'said', words: 'Disk C is full' }],
  ['Fri 1 Jan 2027, 09:00: stopped by you', { ...ended, result: 'stopped' }],
  [
    'Fri 1 Jan 2027, 09:00: ended with the loop. Its command did not run.',
    { ...ended, result: 'closed' },
  ],
])('the last result: %s', (words, run) => {
  const startedAt = kolkata('2027-01-01T09:00');
  expect(lastResultInWords({ ...run, startedAt }, KOLKATA)).toBe(words);
});

test('without a run there is no last result', () => {
  expect(lastResultInWords(undefined, KOLKATA)).toBe('No run yet');
});

test('the cost lines of a loop and of all', () => {
  expect(monthInWords(0.42, 5)).toBe('$0.42 of $5.00');
  expect(monthInWords(0, 5)).toBe('$0.00 of $5.00');
  expect(monthInWords(0.004, 5)).toBe('under $0.01 of $5.00');
  const all = { usedUsd: 3.1, limitUsd: 50, goesOnAt, timeZone: KOLKATA };
  const nextMonth = 'The next month starts on Mon 1 Feb 2027.';
  expect(monthOfAllInWords(all)).toBe(`$3.10 of $50.00 used this month. ${nextMonth}`);
  expect(monthOfAllInWords({ ...all, usedUsd: 0.004 })).toBe(
    `Under $0.01 of $50.00 used this month. ${nextMonth}`,
  );
});

test('a cost after a sentence starts with a capital', () => {
  const estimate = { costUsd: 0.03, isEstimate: true };
  expect(costAfter('Failed. The reply broke off.', estimate)).toBe('About $0.03');
  expect(costAfter('Nothing to say.', { costUsd: 0.001, isEstimate: false })).toBe('Under $0.01');
  expect(costAfter('Nothing to say.', { costUsd: null, isEstimate: false })).toBe('Cost not known');
  expect(costAfter('Nothing to say.', { costUsd: 0.01, isEstimate: false })).toBe('$0.01');
  // It stands alone, so it begins no sentence.
  expect(costAfter(null, estimate)).toBe('about $0.03');
});
