import { render } from '@testing-library/react';
import { expect, test } from 'vitest';
import { turnsTooOften, withBoundedLayout } from './turning-text.ts';

test.each([
  ['Latin and Hebrew letters in turn', 'a\u05d0', 5004],
  ['a line end after each pair', 'a\u05d0\n', 7506],
  ['digits between Arabic letters', '\u0628 1 ', 10_004],
  ['direction marks', 'a\u200f', 5002],
  ['a Hebrew sign', 'a\u05be', 5004],
  ['an Arabic full stop', 'a\u06d4', 5004],
  ['Arabic digits', 'a\u0663', 5004],
  ['N\u2019Ko, a script of its own', 'a\u07ca', 5004],
  ['a raised digit', '\u05d0\u00b2', 5002],
  ['a sign written from left to right', '\u05d0\u0964', 5002],
  ['a vowel sign written from left to right', '\u05d0\u0cc6', 5002],
  ['Braille', '\u05d0\u2801', 5002],
])('many turns: %s', (_, unit, length) => {
  const text = unit.repeat(length / unit.length);
  expect(turnsTooOften(text)).toBe(true);
  expect(turnsTooOften(text.slice(0, -unit.length))).toBe(false);
});

test.each([
  ['Hebrew', '\u05e9\u05dc\u05d5\u05dd, \u05e2\u05d5\u05dc\u05dd. '],
  [
    'Hebrew with an English word in each long sentence',
    `${'\u05e9\u05dc\u05d5\u05dd '.repeat(20)}leeks `,
  ],
  ['Persian, with its unseen joiners', '\u0645\u06cc\u200c\u0631\u0648\u0645\u060c '],
  ['Hebrew with signs', '\u05d0. \u05d1 \u2013 (\u05d2) \u201c\u05d3\u201d'],
  ['English', 'Water the leeks early. '],
  ['Bengali and digits', '\u0997\u09be\u099b 12 '],
])('ordinary text is left alone: %s', (_, unit) => {
  const text = unit.repeat(100_000 / unit.length);
  expect(turnsTooOften(text)).toBe(false);
  expect(withBoundedLayout(text)).toBe(text);
});

test('a long run of marks is counted in one pass', () => {
  for (const run of ['\u05b0', '\u05d0'.padEnd(50, '\u05b0'), '\u05d0 ', '\u05be', '\u0640.']) {
    const text = run.repeat(100_000 / run.length);
    const startedAt = performance.now();
    expect(turnsTooOften(text)).toBe(false);
    expect(performance.now() - startedAt).toBeLessThan(500);
  }
});

test.each([
  ['no blanks', 'a\u05d0', 2000],
  ['words', 'mint \u05d0\u05d1 ', 2000],
  ['lines', 'a\u05d0 b\u05d1\n', 1998],
  ['letters of two halves', '\u{1f331}a\u05d0', 2000],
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
