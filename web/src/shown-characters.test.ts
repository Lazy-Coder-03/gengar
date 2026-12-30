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
  expect(withCodes('\u{1D159} \u{13442}')).toBe('[U+1D159][U+0020][U+13442]');
  expect(withCodes('')).toBe('');
});

test('a character that shows nothing is drawn as its code inside a text', () => {
  const codes = ['0081', '007F', '00AD', '200B', '200C', '200D', '2800', 'FE00', 'FE0F', 'FFF9'];
  for (const code of [...codes, '1D159', '13441', '16FE4', 'E0061', 'E0101']) {
    const character = String.fromCodePoint(Number.parseInt(code, 16));
    expect(withCodes(`te${character}a`)).toBe(`te[U+${code}]a`);
    expect(withCodes(`t${character.repeat(2)}ea`)).toBe(`t${`[U+${code}]`.repeat(2)}ea`);
  }
  // Beside a word or an emoji that needs one, and no part of it.
  expect(withCodes('می\u200C\u200Cخواهم')).toBe('می[U+200C][U+200C]خواهم');
  expect(withCodes('👁\uFE0F\uFE0F')).toBe('👁\uFE0F[U+FE0F]');
  // A flag that no region has, and letters behind one that a region has.
  expect(withCodes('🏴\u{E0068}\u{E0069}\u{E007F}')).toBe('🏴[U+E0068][U+E0069][U+E007F]');
  const scotland = '🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}';
  expect(withCodes(`${scotland}\u{E0061}`)).toBe(`${scotland}[U+E0061]`);
});

test('every other text stays as it is', () => {
  for (const text of [
    'leeks and\tmint, two\r\nlines',
    'می\u200Cخواهم',
    'क्\u200Dष',
    'র\u200D্যাম',
    '👩\u200D🌾',
    '🕵🏻\u200D♂\uFE0F',
    '👁\uFE0F\u200D🗨\uFE0F',
    '1\uFE0F\u20E3',
    '🇮🇳',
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
