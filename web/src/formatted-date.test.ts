import { afterEach, expect, test, vi } from 'vitest';
import { formattedDate, wholeDay } from './formatted-date.ts';

const DAY = { day: 'numeric', month: 'short' } as const;
const TIME = { hour: 'numeric', minute: '2-digit' } as const;
const NOON = new Date(2026, 0, 5, 12, 30);

afterEach(() => {
  vi.restoreAllMocks();
});

test('writes a date as the device does', () => {
  expect(formattedDate(NOON, DAY)).toBe(new Intl.DateTimeFormat(undefined, DAY).format(NOON));
  expect(formattedDate(NOON, TIME)).toBe(new Intl.DateTimeFormat(undefined, TIME).format(NOON));
});

test('makes one formatter for each form, however many dates are written', () => {
  const make = vi.spyOn(Intl, 'DateTimeFormat');
  const form = { ...DAY, weekday: 'short' } as const;
  for (let minute = 0; minute < 500; minute += 1) {
    formattedDate(new Date(2026, 0, 5, 12, minute), { ...form });
  }
  expect(make).toHaveBeenCalledTimes(1);
});

test('makes a new formatter once the device is in another time zone', () => {
  const form = { ...TIME, weekday: 'long' } as const;
  const offset = vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-330);
  formattedDate(NOON, form);
  const make = vi.spyOn(Intl, 'DateTimeFormat');
  offset.mockReturnValue(-60);
  formattedDate(NOON, form);
  expect(make).toHaveBeenCalledTimes(1);
});

test('a whole day has its month in full and its year, also this year', () => {
  const form = { day: 'numeric', month: 'long', year: 'numeric' } as const;
  const now = new Date();
  expect(wholeDay(now.toISOString())).toBe(new Intl.DateTimeFormat(undefined, form).format(now));
});
