import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { type StrengthInput, strengthOf } from './memory-strength.ts';

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;
const CREATED_AT = new Date('2030-01-01T12:00:00+05:30');

function memory(members: Partial<StrengthInput> = {}): StrengthInput {
  return {
    kind: 'decision',
    isPinned: false,
    endsOn: null,
    useCount: 0,
    lastUsedAt: null,
    createdAt: CREATED_AT,
    ...members,
  };
}

function daysAfter(start: Date, days: number): Date {
  return new Date(start.getTime() + days * DAY_MILLISECONDS);
}

// The clock moved on a week at a time, up to a year after the memory was made.
const WEEKS_OF_A_YEAR = Array.from({ length: 53 }, (_, week) => daysAfter(CREATED_AT, week * 7));

describe('over a year', () => {
  test('a dated plan keeps its strength until its date, and is nearly gone 60 days after', () => {
    const plan = memory({ kind: 'plan', endsOn: '2030-06-15' });
    const endOfDate = new Date('2030-06-16T00:00:00+05:30');
    for (const now of WEEKS_OF_A_YEAR) {
      const strength = strengthOf(plan, now);
      if (now <= endOfDate) expect(strength).toBe(0.5);
      else expect(strength).toBeLessThan(0.5);
      if (now >= daysAfter(endOfDate, 60)) expect(strength).toBeLessThan(0.05);
    }
    expect(strengthOf(plan, daysAfter(endOfDate, 14))).toBeCloseTo(0.25);
    expect(strengthOf(plan, daysAfter(endOfDate, 60))).toBeLessThan(0.05);
  });

  test('a plan without a date halves in 14 days', () => {
    const plan = memory({ kind: 'plan' });
    for (const now of WEEKS_OF_A_YEAR) {
      const ageDays = (now.getTime() - CREATED_AT.getTime()) / DAY_MILLISECONDS;
      expect(strengthOf(plan, now)).toBeCloseTo(0.5 * 0.5 ** (ageDays / 14), 10);
    }
  });

  test('a finished project halves in 120 days', () => {
    const project = memory({ kind: 'project', endsOn: '2030-02-01' });
    const endOfDate = new Date('2030-02-02T00:00:00+05:30');
    for (const now of WEEKS_OF_A_YEAR) {
      if (now <= endOfDate) expect(strengthOf(project, now)).toBe(0.5);
      else
        expect(strengthOf(project, daysAfter(now, 120))).toBeCloseTo(
          strengthOf(project, now) / 2,
          10,
        );
    }
    expect(strengthOf(project, daysAfter(endOfDate, 120))).toBe(0.25);
  });

  test.each([
    ['a project without a date', 'project', 730],
    ['a decision', 'decision', 365],
    ['a preference', 'preference', 3650],
    ['a person', 'person', 3650],
  ] as const)('%s halves in its own time', (_name, kind, halfLifeDays) => {
    const unused = memory({ kind });
    for (const now of WEEKS_OF_A_YEAR) {
      const ageDays = (now.getTime() - CREATED_AT.getTime()) / DAY_MILLISECONDS;
      expect(strengthOf(unused, now)).toBeCloseTo(0.5 * 0.5 ** (ageDays / halfLifeDays), 10);
    }
  });

  test('a preference loses under a tenth', () => {
    const preference = memory({ kind: 'preference' });
    for (const now of WEEKS_OF_A_YEAR) {
      expect(strengthOf(preference, now)).toBeGreaterThan(0.9 * 0.5);
    }
  });

  test('a pinned memory is 1 throughout', () => {
    const pinned = memory({ kind: 'plan', endsOn: '2030-01-05', isPinned: true });
    for (const now of WEEKS_OF_A_YEAR) {
      expect(strengthOf(pinned, now)).toBe(1);
    }
  });

  test('a use lifts a faded memory above its unused twin', () => {
    const usedAt = daysAfter(CREATED_AT, 200);
    const unused = memory({ kind: 'plan' });
    const used = memory({ kind: 'plan', useCount: 1, lastUsedAt: usedAt });
    for (const now of WEEKS_OF_A_YEAR.filter((week) => week >= usedAt)) {
      expect(strengthOf(used, now)).toBeGreaterThan(strengthOf(unused, now));
    }
    expect(strengthOf(used, usedAt)).toBe(0.75);
  });

  test.each(['person', 'project', 'preference', 'plan', 'decision'] as const)(
    'the strength of a %s stays from 0 to 1',
    (kind) => {
      for (const useCount of [0, 1, 10_000]) {
        const used = memory({ kind, useCount, endsOn: '2030-03-01' });
        for (const now of WEEKS_OF_A_YEAR) {
          expect(strengthOf(used, now)).toBeGreaterThanOrEqual(0);
          expect(strengthOf(used, now)).toBeLessThanOrEqual(1);
        }
      }
    },
  );
});

describe('at the edges', () => {
  test('nothing has faded before the memory was made', () => {
    expect(strengthOf(memory(), daysAfter(CREATED_AT, -30))).toBe(0.5);
  });

  test('a use count of 0 gives a half and one of 10,000 gives the whole', () => {
    expect(strengthOf(memory({ useCount: 0 }), CREATED_AT)).toBe(0.5);
    expect(strengthOf(memory({ useCount: 10_000 }), CREATED_AT)).toBe(1);
  });

  test('the date of a memory that is no plan or project changes nothing', () => {
    const later = daysAfter(CREATED_AT, 100);
    const dated = memory({ kind: 'decision', endsOn: '2030-06-15' });
    expect(strengthOf(dated, later)).toBe(strengthOf(memory({ kind: 'decision' }), later));
  });
});

test.each([
  ['an empty string', ''],
  ['infinity', 'infinity'],
  ['a day its month does not have', '2027-02-30'],
  ['a month the year does not have', '2027-13-01'],
  ['a month without a day', '2027-03'],
  ['a day with a time', '2027-03-31T00:00:00'],
  ['a day without leading zeros', '2027-3-31'],
  ['a `Date`, as `pg` reads a date column', new Date('2027-03-31') as unknown as string],
])('an end date that is %s is refused by name', (_name, endsOn) => {
  for (const members of [{ kind: 'plan' }, { kind: 'decision' }, { isPinned: true }] as const) {
    expect(() => strengthOf(memory({ ...members, endsOn }), CREATED_AT)).toThrow(
      `endsOn is not a day of the form YYYY-MM-DD: "${endsOn}"`,
    );
  }
});

// The end of a date is a moment in India, whatever time zone the process runs in.
describe.each([
  ['Asia/Kolkata', -330],
  ['America/Los_Angeles', 480],
])('the end of a date, with the process in %s', (timeZone, minutesBehindUtc) => {
  const timeZoneBefore = process.env.TZ;

  beforeAll(() => {
    process.env.TZ = timeZone;
    // Without this the cases below could pass because the zone never changed.
    expect(new Date('2030-01-01T00:00:00Z').getTimezoneOffset()).toBe(minutesBehindUtc);
  });

  afterAll(() => {
    if (timeZoneBefore === undefined) delete process.env.TZ;
    else process.env.TZ = timeZoneBefore;
  });

  test.each([
    ['the day before the date', '2030-06-14T23:59:59+05:30', 0],
    ['the start of the date', '2030-06-15T00:00:00+05:30', 0],
    ['the last second of the date in India', '2030-06-15T23:59:59+05:30', 0],
    ['the midnight that ends it', '2030-06-16T00:00:00+05:30', 0],
    ['an hour into the day after', '2030-06-16T01:00:00+05:30', 1 / 24],
    ['the end of the day after', '2030-06-17T00:00:00+05:30', 1],
  ])('a plan on %s', (_name, now, fadedDays) => {
    const plan = memory({ kind: 'plan', endsOn: '2030-06-15' });
    expect(strengthOf(plan, new Date(now))).toBeCloseTo(0.5 * 0.5 ** (fadedDays / 14), 10);
  });

  test('a finished project fades from the end of its date, not from an earlier use', () => {
    const project = memory({ kind: 'project', endsOn: '2030-06-15', lastUsedAt: CREATED_AT });
    const dayAfter = new Date('2030-06-17T00:00:00+05:30');
    expect(strengthOf(project, dayAfter)).toBeCloseTo(0.5 * 0.5 ** (1 / 120), 10);
  });

  test('a use after the date is what a plan fades from', () => {
    const usedAt = new Date('2030-07-01T12:00:00+05:30');
    const plan = memory({ kind: 'plan', endsOn: '2030-06-15', useCount: 1, lastUsedAt: usedAt });
    expect(strengthOf(plan, daysAfter(usedAt, 14))).toBeCloseTo(0.375, 10);
  });
});
