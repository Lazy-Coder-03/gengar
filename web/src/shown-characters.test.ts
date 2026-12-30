import { expect, test } from 'vitest';
import { codeOf, withCodes } from './shown-characters.ts';

test('a character that turns the writing direction is drawn as its code', () => {
  for (const code of ['061C', '200E', '200F', '202A', '202E', '2066', '2069']) {
    const character = String.fromCodePoint(Number.parseInt(code, 16));
    expect(withCodes(`a${character}b${character}`)).toBe(`a[U+${code}]b[U+${code}]`);
  }
});

test('a text without a visible character is drawn as codes', () => {
  expect(withCodes('\u200B')).toBe('[U+200B]');
  expect(withCodes('\u3164\u00A0 ')).toBe('[U+3164][U+00A0][U+0020]');
  expect(withCodes('\u2800\n')).toBe('[U+2800][U+000A]');
  expect(withCodes('\u{E0041}')).toBe('[U+E0041]');
  expect(withCodes('')).toBe('');
});

test('a run of three that shows nothing is drawn as codes inside a text', () => {
  expect(withCodes('tea\u{E0061}\u{E0062}\u{E0063}')).toBe('tea[U+E0061][U+E0062][U+E0063]');
  expect(withCodes('a\u200B\u200C\uFE00 b')).toBe('a[U+200B][U+200C][U+FE00] b');
  // More than the flag of a region needs, behind a black flag.
  const hidden = '\u{E0061}'.repeat(7);
  expect(withCodes(`🏴${hidden}\u{E007F}`)).toBe(`🏴${'[U+E0061]'.repeat(7)}[U+E007F]`);
});

test('every other text stays as it is', () => {
  // The joiners belong to the word or the emoji they stand in.
  for (const text of [
    'leeks and mint',
    'می\u200Cخواهم',
    '👩\u200D🌾',
    'a\u200Bb',
    '👁\uFE0F\u200D🗨\uFE0F',
    '🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}',
    'مرحبا',
    'x\u0301',
  ]) {
    expect(withCodes(text)).toBe(text);
  }
});

test('the code of a character has at least four digits', () => {
  expect(codeOf('\n')).toBe('[U+000A]');
  expect(codeOf('\u{E0041}')).toBe('[U+E0041]');
});
