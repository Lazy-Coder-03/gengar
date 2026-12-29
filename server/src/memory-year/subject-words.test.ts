import { expect, test } from 'vitest';
import { contentWords } from '../memory-words.ts';
import type { Message } from './questions.ts';
import { TUNING_NAME_MESSAGES, TUNING_SUBJECT_WORD_MESSAGES } from './subject-words.ts';
import { HELD_OUT_SUBJECT_WORD_MESSAGES } from './subject-words-held-out.ts';
import { madeUpYear, SUBJECTS, TOPICS } from './year.ts';

const SCRIPT = /[\p{Script=Bengali}\p{Script=Devanagari}]/u;
const subjectsOfYear = new Set(madeUpYear(1).flatMap(({ subjects }) => subjects));
const areas = [...new Set(TOPICS.map(({ area }) => area))];
const names = [...SUBJECTS.person, ...SUBJECTS.place];

/** Whether the words of the phrase stand beside each other in the text. */
function holds(text: string, phrase: string): boolean {
  const words = text.toLowerCase().match(/[\p{L}\p{M}\p{Nd}]+/gu) ?? [];
  return ` ${words.join(' ')} `.includes(` ${phrase.toLowerCase()} `);
}

const inHindiOrBengali = (messages: Message[]) =>
  messages.filter(({ language }) => language !== 'english');

test('the messages with an ordinary word are enough, and hold a subject of the year', () => {
  expect(TUNING_SUBJECT_WORD_MESSAGES.length).toBeGreaterThanOrEqual(120);
  const held = TUNING_SUBJECT_WORD_MESSAGES.map(({ text }) =>
    areas.filter((area) => holds(text, area)),
  );
  expect(TUNING_SUBJECT_WORD_MESSAGES.filter((_, place) => held[place]?.length === 0)).toEqual([]);
  const words = new Set(held.flat());
  for (const word of ['time', 'money', 'talk', 'food']) expect(words).toContain(word);
  expect(words.size).toBeGreaterThanOrEqual(10);
  for (const word of words) expect(subjectsOfYear).toContain(word);
});

test('at least 10 of them are long and hold such a word in the sentence at their end', () => {
  const trailing = TUNING_SUBJECT_WORD_MESSAGES.filter(({ text }) => {
    const lastSentence = text.replace(/\.$/, '').split(/[.?] /).at(-1) as string;
    const isLong = contentWords(text).size >= 12 && lastSentence.length < text.length / 2;
    return isLong && areas.some((area) => holds(lastSentence, area));
  });
  expect(trailing.length).toBeGreaterThanOrEqual(10);
});

test('the names are enough, and each is a subject of the year', () => {
  expect(TUNING_NAME_MESSAGES.length).toBeGreaterThanOrEqual(16);
  const places = TUNING_NAME_MESSAGES.filter(({ subject }) => SUBJECTS.place.includes(subject));
  expect(places.length).toBeGreaterThanOrEqual(4);
  for (const { text, subject } of TUNING_NAME_MESSAGES) {
    expect(names).toContain(subject);
    expect(subjectsOfYear).toContain(subject);
    expect(holds(text, subject), text).toBe(true);
  }
});

test('both are often enough in Hindi or Bengali, in script and in Latin letters', () => {
  for (const [messages, atLeast] of [
    [TUNING_SUBJECT_WORD_MESSAGES, 30],
    [TUNING_NAME_MESSAGES, 5],
  ] as const) {
    const others = inHindiOrBengali([...messages]);
    expect(others.length).toBeGreaterThanOrEqual(atLeast);
    expect(new Set(others.map(({ language }) => language)).size).toBe(2);
    expect(new Set(others.map(({ text }) => SCRIPT.test(text))).size).toBe(2);
  }
});

test('no message with an ordinary word names a person or a place', () => {
  for (const { text } of TUNING_SUBJECT_WORD_MESSAGES) {
    expect(
      names.filter((name) => holds(text, name)),
      text,
    ).toEqual([]);
  }
});

test('no text stands twice, or is held out', () => {
  const tuning = [...TUNING_SUBJECT_WORD_MESSAGES, ...TUNING_NAME_MESSAGES].map(({ text }) => text);
  expect(new Set(tuning).size).toBe(tuning.length);
  const heldOut = new Set(HELD_OUT_SUBJECT_WORD_MESSAGES.map(({ text }) => text));
  // The count alone, so that a failure prints no text that is held out.
  expect(tuning.filter((text) => heldOut.has(text)).length).toBe(0);
});
