import { expect, test } from 'vitest';
import {
  booleanField,
  dateField,
  listField,
  numberField,
  ownMember,
  PATCH_CHARACTERS_LIMIT,
  textField,
} from './fields.ts';

const NOT_AN_OBJECT = [undefined, null, 'title', 3, true];

test('members of the right type are read', () => {
  const row = {
    title: 'A title',
    number: 116,
    draft: true,
    updated_at: '2026-12-26T21:21:47Z',
    files: [{ filename: 'a.ts' }],
  };
  expect(textField(row, 'title')).toBe('A title');
  expect(numberField(row, 'number')).toBe(116);
  expect(booleanField(row, 'draft')).toBe(true);
  expect(dateField(row, 'updated_at')).toBe('2026-12-26T21:21:47Z');
  expect(listField(row, 'files')).toEqual([{ filename: 'a.ts' }]);
});

test('a missing member gives an empty value', () => {
  expectEmptyValues({}, 'title');
});

test.each(NOT_AN_OBJECT)('a member of %j gives an empty value', (source) => {
  expectEmptyValues(source, 'title');
});

test('a member of another type gives an empty value', () => {
  for (const value of [null, 3, true, {}, ['a']]) expect(textField({ value }, 'value')).toBe('');
  for (const value of [null, '3', true, {}, [3]]) expect(numberField({ value }, 'value')).toBe(0);
  for (const value of [null, 'true', 1, {}]) expect(booleanField({ value }, 'value')).toBe(false);
  for (const value of [null, 'a', 3, { length: 1 }]) {
    expect(listField({ value }, 'value')).toEqual([]);
  }
});

// JSON.parse reads 1e999 as Infinity, which JSON.stringify would turn into null.
test('a number too large for JSON is 0', () => {
  expect(numberField(JSON.parse('{ "size": 1e999 }'), 'size')).toBe(0);
});

test('a member named __proto__ or constructor changes nothing', () => {
  const inherited = '{ "title": "x", "number": 3, "draft": true, "files": [1] }';
  for (const name of ['__proto__', 'constructor', 'prototype']) {
    const row = JSON.parse(`{ "${name}": ${inherited} }`);
    for (const member of ['title', 'number', 'draft', 'files']) expectEmptyValues(row, member);
  }
  expectEmptyValues({}, 'title');
});

test('an inherited member is not read', () => {
  const row = Object.create({ title: 'x', number: 3, draft: true, files: [1] });
  for (const member of ['title', 'number', 'draft', 'files', 'constructor', '__proto__']) {
    expect(ownMember(row, member), member).toBeUndefined();
    expectEmptyValues(row, member);
  }
});

test('a text of 20,000 characters is whole, and a longer one is cut there', () => {
  const longest = 'a'.repeat(20_000);
  expect(textField({ body: longest }, 'body')).toBe(longest);
  expect(textField({ body: `${longest}b` }, 'body')).toBe(`${longest}\n[cut]`);
});

test('a patch of 8,000 characters is whole, and a longer one is cut there', () => {
  const longest = 'a'.repeat(8_000);
  expect(textField({ patch: longest }, 'patch', PATCH_CHARACTERS_LIMIT)).toBe(longest);
  const cut = textField({ patch: `${longest}b` }, 'patch', PATCH_CHARACTERS_LIMIT);
  expect(cut).toBe(`${longest}\n[cut]`);
});

test('a cut leaves no half of a character', () => {
  expect(textField({ body: 'ab\u{1f600}c' }, 'body', 3)).toBe('ab\n[cut]');
  expect(textField({ body: 'ab\u{1f600}c' }, 'body', 4)).toBe('ab\u{1f600}\n[cut]');
});

test('NUL, escape sequences and line breaks stay as they are', () => {
  const body = 'a\0b\u001b[31mred\u001b[0m\r\nc\u202e';
  expect(textField({ body }, 'body')).toBe(body);
});

test.each([
  '2026-12-26',
  '2026-12-26T21:21:47',
  '2026-12-26T21:21:47+01:00',
  '2026-12-26T21:21:47.123Z',
  '2026-12-26T21:21:47Z\n',
  ' 2026-12-26T21:21:47Z',
  '26-12-26T21:21:47Z',
  1_798_320_107,
  null,
])('date %j is left empty', (value) => {
  expect(dateField({ value }, 'value')).toBe('');
});

function expectEmptyValues(source: unknown, name: string) {
  expect(textField(source, name)).toBe('');
  expect(numberField(source, name)).toBe(0);
  expect(booleanField(source, name)).toBe(false);
  expect(dateField(source, name)).toBe('');
  expect(listField(source, name)).toEqual([]);
}
