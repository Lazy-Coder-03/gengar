import { expect, test } from 'vitest';
import {
  storedLine,
  storedWords,
  whyWrongName,
  whyWrongRunWords,
  whyWrongTask,
  whyWrongWords,
} from './stored-words.ts';

const HIDDEN = 'a hidden character that shows nothing';
const TURNS_TEXT = 'a hidden character that turns the direction of text';

const HIDDEN_CHARACTERS: [string, string[], string][] = [
  ['a direction mark', ['\u061c', '\u200e', '\u200f', '\u202e', '\u2066'], TURNS_TEXT],
  ['a tag character', ['\u{e0001}', '\u{e0061}', '\u{e007f}'], 'a hidden tag character'],
  ['a joiner between letters that need none', ['\u200c', '\u200d'], HIDDEN],
  ['a character without width', ['\u200b', '\u2060', '\ufeff'], HIDDEN],
  ['another blank that shows nothing', ['\u3164', '\u2800', '\u00ad'], HIDDEN],
  ['an unassigned character', ['\u0378', '\u{e0080}'], HIDDEN],
  ['a private character', ['\ue000', '\u{f0000}'], HIDDEN],
];

test.each(HIDDEN_CHARACTERS)('%s is refused everywhere', (_name, characters, hidden) => {
  for (const character of characters) {
    const text = `Free${character}disk space`;
    expect(whyWrongWords(text)).toBe(`Not saved: the words hold ${hidden}. Leave it out.`);
    expect(whyWrongRunWords(text)).toBe(`Not saved: the words hold ${hidden}. Leave it out.`);
    expect(whyWrongName(text)).toBe(`The name holds ${hidden}. Leave it out.`);
    expect(whyWrongTask(text)).toBe(`The task holds ${hidden}. Leave it out.`);
  }
});

test('a blank that only looks like a space is refused in a loop', () => {
  for (const blank of ['\u00a0', '\u2003', '\u202f', '\u3000']) {
    const text = `Free${blank}disk space`;
    const held = 'a blank that only looks like a space. Write a plain space.';
    expect(whyWrongName(text)).toBe(`The name holds ${held}`);
    expect(whyWrongTask(text)).toBe(`The task holds ${held}`);
    expect(whyWrongRunWords(text)).toBe(`Not saved: the words hold ${held}`);
    expect(whyWrongWords(text)).toBeUndefined();
  }
});

test('a combining mark without a letter is refused in a loop', () => {
  const held = 'an accent or vowel sign without its letter. Leave it out.';
  for (const text of ['\u0301', '\u0301Free', 'Free \u0301disk', 'Free \u0301\u0302', 'চা \u09be']) {
    expect(whyWrongName(text), text).toBe(`The name holds ${held}`);
    expect(whyWrongTask(text), text).toBe(`The task holds ${held}`);
    expect(whyWrongRunWords(text), text).toBe(`Not saved: the words hold ${held}`);
    expect(whyWrongWords(text), text).toBeUndefined();
  }
  expect(whyWrongTask('Free\n\u0301disk')).toBe(`The task holds ${held}`);
});

test('marks and joiners that belong to their letter or emoji stay', () => {
  for (const text of [
    'e\u0301te\u0301',
    'অক্\u200cষর',
    'র\u200d্যাম',
    '👩\u200d👧',
    '❤\ufe0f',
    '1\ufe0f\u20e3',
  ]) {
    expect(storedWords(text)).toBe(text);
    for (const whyWrong of [whyWrongWords, whyWrongRunWords, whyWrongName, whyWrongTask]) {
      expect(whyWrong(text), text).toBeUndefined();
    }
  }
});

test('blanks at the ends and a joiner after a word are not stored', () => {
  expect(storedWords('  Free disk space \n')).toBe('Free disk space');
  expect(storedWords('কাজ্\u200c শেষ')).toBe('কাজ্ শেষ');
});

test('several spaces in a row are one in a name and in the words of a run', () => {
  const text = ` Done.${' '.repeat(60)}Gengar: your  login`;
  expect(storedLine(text)).toBe('Done. Gengar: your login');
  expect(storedWords(text)).toBe(text.trim());
  // Counted as they are stored.
  const long = ' '.repeat(200);
  expect(whyWrongName(`Free${long}disk`)).toBeUndefined();
  expect(whyWrongRunWords(`Free${long}disk`)).toBeUndefined();
  expect(whyWrongWords(`Free${long}disk`)).toBe(
    'Not saved: the words are longer than 200 characters. Shorten them.',
  );
});

test('a name is one line, and a task keeps its line breaks', () => {
  const task = 'Look at each disk.\n\n- Tell me which is full.';
  expect(storedWords(task)).toBe(task);
  expect(whyWrongTask(task)).toBeUndefined();
  for (const character of ['\n', '\r', '\t', '\u0000', '\u0085', '\u2028', '\u2029']) {
    expect(whyWrongName(`Free${character}disk`)).toBe(
      'The name holds a line break or a control character. Write it in one line.',
    );
    expect(whyWrongWords(`Free${character}disk`)).toBe(
      'Not saved: the words hold a line break or a control character. Write them in one line.',
    );
  }
  for (const character of ['\r', '\t', '\u0000', '\u0085', '\u2028', '\u2029']) {
    expect(whyWrongTask(`Free${character}disk`)).toBe(
      'The task holds a control character. Leave it out.',
    );
  }
});

test('the lengths, counted with an emoji as one', () => {
  for (const letter of ['x', '🌿']) {
    expect(whyWrongName(letter.repeat(80))).toBeUndefined();
    expect(whyWrongName(letter.repeat(81))).toBe(
      'The name is longer than 80 characters. Shorten it.',
    );
    expect(whyWrongTask(letter.repeat(2000))).toBeUndefined();
    expect(whyWrongTask(letter.repeat(2001))).toBe(
      'The task is longer than 2,000 characters. Shorten it.',
    );
    expect(whyWrongWords(letter.repeat(200))).toBeUndefined();
    expect(whyWrongWords(letter.repeat(201))).toBe(
      'Not saved: the words are longer than 200 characters. Shorten them.',
    );
  }
  // The blanks that are not stored do not count.
  expect(whyWrongName(` ${'x'.repeat(80)} `)).toBeUndefined();
});

test('a text of blanks alone is none', () => {
  for (const text of ['', ' \n ']) {
    expect(whyWrongName(text)).toBe('The loop has no name.');
    expect(whyWrongTask(text)).toBe('The loop has no task.');
    expect(whyWrongWords(text)).toBe('Not saved: the reminder has no words.');
  }
});
