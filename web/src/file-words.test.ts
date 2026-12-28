import { expect, test } from 'vitest';
import { cleanName, fileWords, nameParts, withEnding } from './file-words.ts';

test('a name is cleaned', () => {
  expect(cleanName('leeks.txt')).toBe('leeks.txt');
  expect(cleanName('le\u0000e\nk\u001Fs\u007F.txt')).toBe('leeks.txt');
  expect(cleanName('a b\u0080 \u202Eé.txt')).toBe('a b\u0080 \u202Eé.txt');
  expect(cleanName('')).toBe('file');
  expect(cleanName('\u0000\t\u007F')).toBe('file');
});

test('a long name keeps its ending', () => {
  expect(cleanName(`${'a'.repeat(251)}.pdf`)).toBe(`${'a'.repeat(251)}.pdf`);
  expect(cleanName(`${'a'.repeat(252)}.pdf`)).toBe(`${'a'.repeat(251)}.pdf`);
  expect(cleanName('a'.repeat(300))).toBe('a'.repeat(255));
  // What follows a full stop is an ending only while it is short.
  expect(cleanName(`a.${'b'.repeat(300)}`)).toBe(`a.${'b'.repeat(253)}`);
  // The server counts an emoji as one character, and half of one is no character.
  expect(cleanName(`${'🥬'.repeat(300)}.png`)).toBe(`${'🥬'.repeat(251)}.png`);
});

test('the two parts of a name', () => {
  expect(nameParts('holiday in the hills.jpg')).toEqual({
    start: 'holiday in the h',
    end: 'ills.jpg',
  });
  expect(nameParts('leek.txt')).toEqual({ start: '', end: 'leek.txt' });
  expect(nameParts('a.md')).toEqual({ start: '', end: 'a.md' });
  expect(nameParts('two 🥬🥬🥬🥬.png')).toEqual({ start: 'two ', end: '🥬🥬🥬🥬.png' });
});

test.each([
  // Bengali: a vowel sign stays with its letter.
  ['বাগানের কবিতা.jpeg', 'বাগানের ', 'কবিতা.jpeg'],
  // Letters written from right to left: the cut falls where the direction changes.
  ['קובץ של החשבון.pdf', 'קובץ של החשבון', '.pdf'],
  ['report של יוסי final.pdf', 'report של יוסי final', '.pdf'],
  ['ملف الحساب', 'ملف الحساب', ''],
  // An emoji of several parts is one sign.
  ['our garden 👨‍👩‍👧‍👦.png', 'our gard', 'en 👨‍👩‍👧‍👦.png'],
  ['a long name without an ending', 'a long name without a', 'n ending'],
  ['a.md', '', 'a.md'],
  ['i love ❤️', '', 'i love ❤️'],
])('the parts of %s', (name, start, end) => {
  expect(nameParts(name)).toEqual({ start, end });
});

// A code that stands for a character, as `withCodes` writes it, is one sign and is never cut.
test('a code stays whole in the end part', () => {
  expect(nameParts('invoice for the garden and the shed[U+202E]gnp.txt')).toEqual({
    start: 'invoice for the garden and the shed',
    end: '[U+202E]gnp.txt',
  });
});

// Without an ending, what follows the last letter written from right to left stands apart.
const blanks = ' '.repeat(60);
test.each([
  [`א the offer.pdf${blanks}.exe_`, `א the offer.pdf${' '.repeat(57)}`, '   .exe_'],
  ['א the offer.ex-e', 'א the of', 'fer.ex-e'],
  ['א the offer.exe[U+202E]', 'א the of', 'fer.exe[U+202E]'],
  ['ملف v_2', 'ملف', ' v_2'],
])('a name from right to left without an ending: %j', (name, start, end) => {
  expect(nameParts(name)).toEqual({ start, end });
});

// An ending that begins with a digit is torn by a cut among these too.
test.each([
  ['offer\u0640.7z', 'offer\u0640', '.7z'],
  ['\u{10D00}\u{10D01}.7z', '\u{10D00}\u{10D01}', '.7z'],
])('the ending stands apart in %j', (name, start, end) => {
  expect(nameParts(name)).toEqual({ start, end });
});

// Such characters have no shape: after the ending they would push it out of sight.
test.each([
  [`the offer.exe${'\u200B'.repeat(8)}`, 'the o', 'ffer.exe[U+200B]'],
  [`the offer.exe${'\u3164'.repeat(8)}`, 'the o', 'ffer.exe[U+3164]'],
  ['the offer.exe ', 'the o', 'ffer.exe[U+0020]'],
  ['חשבון.exe\u200B', 'חשבון', '.exe[U+200B]'],
])('a name that ends in what cannot be seen: %j', (name, start, end) => {
  expect(nameParts(name)).toEqual({ start, end });
});

test('a name gets another ending', () => {
  expect(withEnding('IMG_4211.HEIC', 'jpg')).toBe('IMG_4211.jpg');
  expect(withEnding('garden.one.webp', 'png')).toBe('garden.one.png');
  expect(withEnding('garden', 'jpg')).toBe('garden.jpg');
  expect(withEnding('.hidden', 'jpg')).toBe('.hidden.jpg');
  expect(withEnding('Mr. Leek at home', 'jpg')).toBe('Mr. Leek at home.jpg');
});

test('the words at each limit', () => {
  expect(fileWords('text/plain', 1)).toBe('Text, 1 byte');
  expect(fileWords('text/plain', 300)).toBe('Text, 300 bytes');
  expect(fileWords('text/plain', 999)).toBe('Text, 999 bytes');
  expect(fileWords('text/plain', 1000)).toBe('Text, 1 kB');
  expect(fileWords('text/plain', 12_300)).toBe('Text, 12 kB');
  expect(fileWords('image/png', 999_499)).toBe('Picture, 999 kB');
  expect(fileWords('image/png', 999_500)).toBe('Picture, 1.0 MB');
  expect(fileWords('image/jpeg', 2_100_000)).toBe('Picture, 2.1 MB');
  expect(fileWords('application/pdf', 1_240_000)).toBe('PDF, 1.2 MB');
  expect(fileWords('image/webp', 7 * 1024 * 1024)).toBe('Picture, 7.3 MB');
});
