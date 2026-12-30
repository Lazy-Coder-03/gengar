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

test('characters that can hide words in a text are drawn as codes', () => {
  expect(withCodes('a\u200B\u200C\uFE00 b')).toBe('a[U+200B][U+200C][U+FE00] b');
  // One behind each letter that is seen.
  expect(withCodes('t\u{E0061}ea\u{E0062}')).toBe('t[U+E0061]ea[U+E0062]');
  expect(withCodes('t\u{E0101}ea')).toBe('t[U+E0101]ea');
  // A flag that no region has.
  expect(withCodes('🏴\u{E0068}\u{E0069}\u{E007F}')).toBe('🏴[U+E0068][U+E0069][U+E007F]');
  const second = '\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}';
  expect(withCodes(`🏴${second}${second}`)).toBe(`🏴${second}${[...second].map(codeOf).join('')}`);
});

test('every other text stays as it is', () => {
  // The joiners belong to the word or the emoji they stand in.
  for (const text of [
    'leeks and mint',
    'می\u200Cخواهم',
    '👩\u200D🌾',
    'a\u200Bb',
    '👁\uFE0F\u200D🗨\uFE0F',
    '🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}',
    '🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}',
    '🏴\u{E0067}\u{E0062}\u{E0077}\u{E006C}\u{E0073}\u{E007F}',
    '葛\u{E0100}城',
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
