import { expect, test } from 'vitest';
import type { LoopWhen } from './loop-when.ts';
import { costInWords, whenInWords } from './loop-words.ts';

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
