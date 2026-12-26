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
