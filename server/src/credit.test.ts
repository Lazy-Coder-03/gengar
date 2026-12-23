import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createCredit } from './credit.ts';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(() => {
  vi.useRealTimers();
});

function creditWith(usedUsd: number, cycleDay = 1) {
  const readCostSince = vi.fn(async (_: Date) => usedUsd);
  return { credit: createCredit({ readCostSince }, { sizeUsd: 200, cycleDay }), readCostSince };
}

test.each([
  { now: '2026-12-24T05:00:00Z', day: 1, start: '2026-12-01', end: '2027-01-01' },
  { now: '2026-12-24T05:00:00Z', day: 24, start: '2026-12-24', end: '2027-01-24' },
  { now: '2026-12-23T23:59:59Z', day: 24, start: '2026-11-24', end: '2026-12-24' },
  { now: '2027-01-05T00:00:00Z', day: 28, start: '2026-12-28', end: '2027-01-28' },
  { now: '2027-01-01T00:00:00Z', day: 1, start: '2027-01-01', end: '2027-02-01' },
])('at $now a cycle from day $day runs from $start to $end', async ({ now, day, start, end }) => {
  vi.setSystemTime(now);
  const { credit, readCostSince } = creditWith(12.5, day);
  const cycleStart = new Date(`${start}T00:00:00Z`);
  const cycleEnd = new Date(`${end}T00:00:00Z`);
  expect(await credit.read()).toEqual({ usedUsd: 12.5, sizeUsd: 200, cycleStart, cycleEnd });
  expect(readCostSince.mock.calls).toEqual([[cycleStart]]);
});

test('paid calls stop once the count reaches the credit', async () => {
  vi.setSystemTime('2026-12-24T05:00:00Z');
  expect(await creditWith(199.99).credit.whyUsedUp()).toBeUndefined();
  expect(await creditWith(200).credit.whyUsedUp()).toBe(
    "This cycle's credit of $200 is used up. The next cycle starts on 2027-01-01",
  );
});
