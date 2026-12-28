import { afterEach, expect, test, vi } from 'vitest';
import {
  creditSize,
  dayInUtc,
  dollars,
  percent,
  tokensAbout,
  tokensShort,
} from './figure-words.ts';

afterEach(() => {
  vi.unstubAllEnvs();
});

test('dollars', () => {
  expect(dollars(0)).toBe('$0.00');
  expect(dollars(1.27)).toBe('$1.27');
  expect(dollars(41.2)).toBe('$41.20');
  expect(dollars(1204.5)).toBe('$1,204.50');
  expect(dollars(0.001)).toBe('under $0.01');
  expect(dollars(0.00999)).toBe('under $0.01');
  expect(dollars(0.01)).toBe('$0.01');
});

test('the size of the credit', () => {
  expect(creditSize(200)).toBe('$200');
  expect(creditSize(0)).toBe('$0');
  expect(creditSize(1500)).toBe('$1,500');
  expect(creditSize(200.5)).toBe('$200.50');
});

test('tokens in a row at each limit and one below it', () => {
  expect(tokensShort(0)).toBe('0');
  expect(tokensShort(640)).toBe('640');
  expect(tokensShort(999)).toBe('999');
  expect(tokensShort(1000)).toBe('1k');
  expect(tokensShort(3000)).toBe('3k');
  expect(tokensShort(3100)).toBe('3.1k');
  expect(tokensShort(9949)).toBe('9.9k');
  expect(tokensShort(9999)).toBe('10k');
  expect(tokensShort(10_000)).toBe('10k');
  expect(tokensShort(84_200)).toBe('84k');
  expect(tokensShort(999_499)).toBe('999k');
  expect(tokensShort(999_500)).toBe('1.0M');
  expect(tokensShort(1_200_000)).toBe('1.2M');
});

test('tokens in a sentence', () => {
  expect(tokensAbout(640)).toBe('640');
  expect(tokensAbout(8234)).toBe('8,200');
  expect(tokensAbout(84_200)).toBe('84,000');
  expect(tokensAbout(123_456)).toBe('120,000');
});

test('percent at each edge', () => {
  expect(percent(0, 200)).toBe('0%');
  expect(percent(1, 200_000)).toBe('1%');
  expect(percent(84_000, 200_000)).toBe('42%');
  expect(percent(199_999, 200_000)).toBe('99%');
  expect(percent(200_000, 200_000)).toBe('100%');
  expect(percent(200.31, 200)).toBe('100%');
  // Nothing of a credit of nothing.
  expect(percent(0, 0)).toBe('0%');
});

test('the day in UTC, with the zone set west and east', () => {
  const turn = '2027-01-01T00:00:00.000Z';
  for (const [zone, minutesBehindUtc] of [
    ['America/Los_Angeles', 480],
    ['Pacific/Auckland', -780],
  ] as const) {
    vi.stubEnv('TZ', zone);
    // The zone took hold, so the day below does not follow it.
    expect(new Date(turn).getTimezoneOffset()).toBe(minutesBehindUtc);
    expect(dayInUtc(turn)).toMatch(/^(1 January|January 1)$/);
    expect(dayInUtc('2026-12-31T23:59:59.000Z')).toMatch(/^(31 December|December 31)$/);
  }
});
