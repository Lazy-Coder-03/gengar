import { expect, test } from 'vitest';
import { isQuiet } from './quiet-hours.ts';

const ZONE = 'Asia/Kolkata';
const night = { from: '22:00', to: '07:00' };
const noon = { from: '12:30', to: '14:00' };
const kolkata = (timeOfDay: string) => new Date(`2027-01-01T${timeOfDay}+05:30`);

test.each([
  ['21:59:59', false],
  ['21:59:59.999', false],
  ['22:00:00', true],
  ['23:59:59', true],
  ['00:00:00', true],
  ['06:59:59', true],
  ['06:59:59.999', true],
  ['07:00:00', false],
  ['12:00:00', false],
])('over midnight: %s', (timeOfDay, quiet) => {
  expect(isQuiet(kolkata(timeOfDay), night, ZONE)).toBe(quiet);
});

test.each([
  ['12:29:59', false],
  ['12:30:00', true],
  ['13:59:59', true],
  ['14:00:00', false],
  ['00:00:00', false],
])('within a day: %s', (timeOfDay, quiet) => {
  expect(isQuiet(kolkata(timeOfDay), noon, ZONE)).toBe(quiet);
});

test('the clock is that of the zone', () => {
  const at = kolkata('22:00:00');
  expect(isQuiet(at, night, 'UTC')).toBe(false);
  expect(isQuiet(at, night, 'Asia/Tokyo')).toBe(true);
});

test('up to midnight, and from it', () => {
  expect(isQuiet(kolkata('23:59:59'), { from: '22:00', to: '00:00' }, ZONE)).toBe(true);
  expect(isQuiet(kolkata('00:00:00'), { from: '22:00', to: '00:00' }, ZONE)).toBe(false);
  expect(isQuiet(kolkata('00:00:00'), { from: '00:00', to: '07:00' }, ZONE)).toBe(true);
});

test('off is never quiet', () => {
  for (const timeOfDay of ['00:00:00', '06:59:59', '12:00:00', '22:00:00']) {
    expect(isQuiet(kolkata(timeOfDay), null, ZONE)).toBe(false);
  }
});
