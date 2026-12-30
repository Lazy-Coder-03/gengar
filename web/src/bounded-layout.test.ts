import { render } from '@testing-library/react';
import { expect, test } from 'vitest';
import { isSlowToLayOut, withBoundedLayout } from './bounded-layout.ts';

test.each([
  ['Bengali', '\u0997\u09be\u099b\u09c7 \u099c\u09b2 \u09a6\u09bf\u0987\u0964 ', 8500],
  ['Bengali and English words in turn', 'mint \u0997\u09be\u099b ', 13_000],
  ['Latin and Hebrew letters in turn', 'a\u05d0', 10_100],
  ['direction marks', 'a\u200f', 10_100],
  ['emoji', 'mint \u{1f331} ', 14_200],
  ['Latin and Cyrillic letters in turn', 'a\u0436', 7100],
  ['Greek and Cyrillic letters in turn', '\u03bb\u0436', 7100],
  ['control characters', ' \u0001', 10_100],
  ['later control characters', ' \u0080', 10_100],
  ['a progress bar of a terminal', '\u001b[2K\u001b[1G\u001b[32m#\u001b[0m 12% ', 17_500],
  ['Coptic letters', ' \u03e2', 10_100],
  ['Latin and Greek words in turn', 'mint \u03bc\u03ae\u03bb\u03bf ', 16_000],
])('slow from a certain length on: %s', (_, unit, length) => {
  const text = unit.repeat(length / unit.length);
  expect(isSlowToLayOut(text)).toBe(true);
  expect(isSlowToLayOut(text.slice(0, text.length * 0.9))).toBe(false);
});

test.each([
  ['English', 'Water the leeks early. '],
  ['English with dashes and quotation marks', 'Leeks \u2013 \u201cearly\u201d\u2026 '],
  ['French', '\u00e9t\u00e9 '],
  ['Greek', '\u03b8\u03c5\u03bc\u03ac\u03c1\u03b9 '],
  ['Russian', '\u043c\u044f\u0442\u0430, '],
  ['Russian with a few English words', `${'\u043c\u044f\u0442\u0430 '.repeat(200)}mint `],
  ['digits', '12,345.6;78\n'],
  ['tabs and line ends', '1\t2\r\n'],
  ['English with a few words of Bengali', `${'Water the leeks. '.repeat(100)}\u0997\u09be\u099b `],
])('never slow: %s', (_, unit) => {
  const text = unit.repeat(100_000 / unit.length);
  expect(isSlowToLayOut(text)).toBe(false);
  expect(withBoundedLayout(text)).toBe(text);
});

test.each([
  ['no blanks', 'a\u05d0', 2000],
  ['words', 'mint \u05d0\u05d1 ', 2000],
  ['lines', 'a\u05d0 b\u05d1\n', 1998],
  ['letters of two halves', '\u{1f331}a\u05d0', 2000],
  ['a cut that would fall inside a letter', '\u{1f331}', 2000],
])('the pieces hold the whole text: %s', (_, unit, longest) => {
  const text = `x${unit.repeat(8000)}`;
  const { container } = render(withBoundedLayout(text));
  const pieces = [...container.children].map((piece) => piece.textContent);
  expect(pieces.join('')).toBe(text);
  expect(pieces.length).toBeGreaterThan(2);
  for (const piece of pieces.slice(0, -1)) {
    expect(piece.length).toBeLessThanOrEqual(2000);
    expect(piece.length).toBeGreaterThan(longest - 20);
    expect(piece).not.toMatch(/[\ud800-\udbff]$/);
    if (unit.includes('\n')) expect(piece.endsWith('\n')).toBe(true);
    else if (unit.includes(' ')) expect(piece.endsWith(' ')).toBe(true);
  }
});
