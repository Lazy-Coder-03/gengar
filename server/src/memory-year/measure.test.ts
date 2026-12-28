import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { MATCH_LIMITS, type MatchLimits } from '../memory-match-limits.ts';
import {
  type Asked,
  causeOf,
  chooseLimits,
  GRID,
  KEPT_HEADING,
  type Measurement,
  type Miss,
  refuseReplaced,
  reportOf,
  scoreOf,
  withLimits,
} from './measure.ts';
import type { Language, Message, Question } from './questions.ts';
import { ANSWERS, CHANGED_ANSWERS, OLD_ANSWERS } from './year.ts';

const LIMITS: MatchLimits = {
  wordLikeness: 0.6,
  meaningWithWord: 0.8,
  meaningAlone: 0.9,
  meaningGap: 0.02,
  strengthWeight: 0.05,
};

// A held-out part of the test's own, so that a change of the real questions leaves these cases.
// 15 ask about a changed fact, the first of them first, 10 about an old one and 25 about the rest.
const ASKED_ANSWERS = [
  ...ANSWERS.slice(0, 15),
  ...ANSWERS.slice(CHANGED_ANSWERS, CHANGED_ANSWERS + 10),
  ...ANSWERS.slice(CHANGED_ANSWERS + OLD_ANSWERS).slice(0, 25),
];

// 10 in Bengali and the last one in Hindi.
function languageAt(place: number): Language {
  if (place < 10) return 'bengali';
  if (place === 49) return 'hindi';
  return 'english';
}

const QUESTIONS: Question[] = ASKED_ANSWERS.map(({ key }, place) => ({
  key,
  language: languageAt(place),
  text: `question ${place}`,
  form: 'as written',
}));

const OTHER_MESSAGES: Message[] = Array.from({ length: 20 }, (_, place) => ({
  language: 'english',
  text: `message ${place}`,
}));

/** The held-out part with an answer for the first `hits` questions and no note for the first `quiet`. */
function heldOut(hits: number, quiet: number): Asked {
  return {
    questions: QUESTIONS.map((question, place) => ({
      question,
      answerId: `${place}`,
      givenIds: place < hits ? ['900', `${place}`] : ['900'],
    })),
    others: OTHER_MESSAGES.map((message, place) => ({
      message,
      givenIds: place < quiet ? [] : ['900'],
    })),
  };
}

const missOf = (members: Partial<Miss> = {}): Miss => ({
  question: QUESTIONS.at(-1) as Question,
  meaning: 0.7,
  place: 40,
  tenthMeaning: 0.85,
  sharesWord: true,
  notes: 1,
  ...members,
});

function measured(members: Partial<Measurement> = {}): Measurement {
  return {
    setting: ['Measured on a day.'],
    limits: LIMITS,
    tuning: { hits: 28, questions: 30, quiet: 10, others: 10 },
    held: heldOut(50, 20),
    misses: [],
    lookupMilliseconds: [100, 120, 140],
    firstLookups: [{ milliseconds: 2_500, byMeaning: true }],
    loadLines: ['Loading took 400 s.'],
    ...members,
  };
}

test('the score adds the share of answers to the share of other messages without a note', () => {
  expect(scoreOf(heldOut(50, 20))).toBe(2);
  expect(scoreOf(heldOut(25, 5))).toBe(0.75);
});

test('the limits with the best score are chosen, away from an edge, then with fewer notes', async () => {
  const grid = {
    wordLikeness: [0.6],
    meaningWithWord: [1, 2, 3, 4, 5],
    meaningAlone: [0.9],
    meaningGap: [0],
    strengthWeight: [0, 1],
  };
  const ask = vi.fn(async ({ meaningWithWord, strengthWeight }: MatchLimits) => {
    const asked = heldOut(meaningWithWord === 1 || meaningWithWord === 5 ? 10 : 50, 20);
    if (strengthWeight === 0) asked.questions[0]?.givenIds.push('901');
    return asked;
  });
  expect(await chooseLimits(grid, ask)).toEqual({
    wordLikeness: 0.6,
    meaningWithWord: 3,
    meaningAlone: 0.9,
    meaningGap: 0,
    strengthWeight: 1,
  });
  expect(ask).toHaveBeenCalledTimes(10);
});

test('a replaced memory among any notes fails the run', () => {
  const asked = heldOut(50, 19);
  expect(() => refuseReplaced(asked, new Set(['901']))).not.toThrow();
  expect(() => refuseReplaced(asked, new Set(['900']))).toThrow(
    'Replaced memories were given: 900',
  );
  const onlyOther = { questions: [], others: asked.others };
  expect(() => refuseReplaced(onlyOther, new Set(['900']))).toThrow('were given');
});

test.each([
  [{ meaning: 0.79 }, 'shares a word, but its meaning is below'],
  [{ meaning: 0.89, sharesWord: false }, 'shares no word, and its meaning is below'],
  [{ meaning: 0.91, tenthMeaning: 0.9, sharesWord: false }, 'does not stand out'],
  [{ meaning: 0.95, notes: 5 }, 'token estimate'],
  [{ meaning: 0.95, notes: 8 }, 'crowded out'],
])('the cause of a miss: %o', (members, cause) => {
  expect(causeOf(missOf(members), LIMITS)).toContain(cause);
});

test('a report with every target reached starts with its title', () => {
  const report = reportOf(measured(), '');
  expect(report).toMatch(/^# How well/);
  expect(report).toContain('| all | 50 of 50 |');
  expect(report).toContain('| kind of answer: changed | 15 of 15 |');
  expect(report).toContain('| kind of answer: eleven months old | 10 of 10 |');
  expect(report).toContain('| kind of answer: the rest | 25 of 25 |');
  expect(report).toContain('| language: bengali | 10 of 10 |');
  expect(report).toContain('Changed facts: 15 of 15');
  expect(report).toContain('without a note: 20 of 20');
  expect(report).toContain('120 ms in the middle, 140 ms at worst');
  expect(report).toContain('2,500 ms at worst over 1 starts, 0 of them without');
});

test('not reached', () => {
  const report = reportOf(
    measured({
      held: heldOut(44, 19),
      misses: [missOf(), missOf({ meaning: 0.95 })],
      lookupMilliseconds: [100, 120, 201],
    }),
    '',
  );
  const [first] = report.split('\n');
  expect(first).toMatch(/^Not reached: 45 of 50 held-out questions .* Measured: 44\./);
  expect(report).toContain('1 × hindi, word rule: shares a word');
  expect(report).toContain('1 × hindi, token estimate');
  expect(report).toContain('Not reached: 20 of 20 other messages get no note. Measured: 19.');
  expect(report).toContain(`- "${OTHER_MESSAGES.at(-1)?.text}" got 1`);
  expect(report).toContain('Not reached: every lookup within 200 ms. Measured: 201 ms at worst');
  expect(report).toContain('Options: ');
  expect(report).toContain('| all | 44 of 50 |');
});

test('a changed fact that is not found is not reached, though 45 answers are', () => {
  const held = heldOut(50, 20);
  held.questions[0]?.givenIds.pop();
  const report = reportOf(measured({ held, misses: [missOf()] }), '');
  expect(report).toMatch(
    /^Not reached: every question about a changed fact .* Measured: 14 of 15\./,
  );
  expect(report).not.toContain('Not reached: 45 of 50');
});

test('a new report keeps what is written by hand below its heading', () => {
  const report = reportOf(measured(), `old\n${KEPT_HEADING}\n\nBy hand.\n`);
  expect(report).toMatch(new RegExp(`\n\n${KEPT_HEADING}\n\nBy hand.\n$`));
  expect(report).not.toContain('old\n');
});

test('the five numbers are written into their file', () => {
  const source = readFileSync(new URL('../memory-match-limits.ts', import.meta.url), 'utf8');
  const written = withLimits(source, { ...LIMITS, meaningAlone: 0.123 });
  expect(written).toContain('  meaningAlone: 0.123,\n');
  expect(withLimits(written, MATCH_LIMITS)).toBe(source);
  expect(() => withLimits('', LIMITS)).toThrow('wordLikeness has no line of its own');
});

test('the two numbers that are not chosen are fixed, and the report gives only their reasons', () => {
  expect(GRID.wordLikeness).toEqual([0.6]);
  expect(GRID.meaningAlone).toEqual([0.87]);
  const report = reportOf(measured(), '');
  expect(report).toContain('The two with one value are not chosen on the tuning part');
  // The counts of one run of the grid, which another run would not repeat.
  expect(report).not.toMatch(/16 of 30|9 of 10|the same result/);
});

test('the limits in use are a step of the grid', () => {
  for (const [name, value] of Object.entries(MATCH_LIMITS)) {
    expect(GRID[name as keyof MatchLimits]).toContain(value);
  }
});
