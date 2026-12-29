import { describe, expect, test } from 'vitest';
import { HELD_OUT_SUBJECT_WORD_MESSAGES as MESSAGES } from './subject-words-held-out.ts';
import { madeUpYear, SUBJECTS } from './year.ts';

const YEAR = madeUpYear(1);
const AREAS = [
  ...new Set(YEAR.flatMap(({ subject, subjects }) => subjects.filter((one) => one !== subject))),
];
const YEAR_SUBJECTS = new Set(YEAR.flatMap(({ subjects }) => subjects));
const NAMES = [...SUBJECTS.person, ...SUBJECTS.place].filter((name) => YEAR_SUBJECTS.has(name));
// The first word of a place is the invented one, so it names the place on its own.
const NAME_WORDS = NAMES.map((name) => name.split(' ')[0] as string);

// A vowel sign is a mark and not a letter, and without it a word in a script would fall apart.
const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
const holds = (text: string, phrase: string) =>
  ` ${wordsOf(text).join(' ')} `.includes(` ${wordsOf(phrase).join(' ')} `);
const letterCount = (word: string) => word.match(/\p{L}/gu)?.length ?? 0;

/** The places in the list, so that a failure names a message without printing it. */
const placesWhere = (isMatch: (text: string) => boolean) =>
  MESSAGES.flatMap(({ text }, place) => (isMatch(text) ? [place] : []));

describe('the held-out messages with a subject word', () => {
  test('are at least 30, all different', () => {
    const texts = MESSAGES.map(({ text }) => wordsOf(text).join(' '));

    expect(MESSAGES.length).toBeGreaterThanOrEqual(30);
    expect(texts.flatMap((text, place) => (texts.indexOf(text) < place ? [place] : []))).toEqual(
      [],
    );
  });

  test.each([
    ['hindi', /\p{Script=Devanagari}/u],
    ['bengali', /\p{Script=Bengali}/u],
  ] as const)('are in %s both in its script and romanised', (language, script) => {
    const inScript = MESSAGES.filter((one) => one.language === language).map(({ text }) =>
      script.test(text),
    );

    expect(inScript).toContain(true);
    expect(inScript).toContain(false);
  });

  test('are in Hindi or Bengali at least 10 times', () => {
    const mixed = MESSAGES.filter(({ language }) => language !== 'english');

    expect(mixed.length).toBeGreaterThanOrEqual(10);
  });

  test('are long at least 8 times', () => {
    const long = placesWhere(
      (text) => wordsOf(text).filter((word) => letterCount(word) > 3).length >= 12,
    );

    expect(long.length).toBeGreaterThanOrEqual(8);
  });

  test('each hold an area of the year as a word', () => {
    expect(placesWhere((text) => !AREAS.some((area) => holds(text, area)))).toEqual([]);
  });

  test('spread over at least 8 areas, with 3 messages or more for each', () => {
    const spread = AREAS.filter((area) => placesWhere((text) => holds(text, area)).length >= 3);

    expect(spread.length).toBeGreaterThanOrEqual(8);
  });

  test('hold no person and no place of the year', () => {
    expect(NAMES.length).toBeGreaterThan(0);
    expect(placesWhere((text) => NAME_WORDS.some((name) => holds(text, name)))).toEqual([]);
  });
});
