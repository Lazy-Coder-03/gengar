import { expect, test } from 'vitest';
import { chatName, firstWordsOf, nameKey, ownName } from './chat-name.ts';

test('a title names the chat', () => {
  const chat = { title: 'Leek soup', firstWords: 'What can I cook with leeks?' };
  expect(chatName(chat)).toBe('Leek soup');
  expect(ownName(chat)).toBe('Leek soup');
});

test('a chat without a title is named by its first words', () => {
  expect(chatName({ title: null, firstWords: 'Fix the gate' })).toBe('Fix the gate');
});

test('first words of 80 characters end with …', () => {
  expect(chatName({ title: null, firstWords: 'a'.repeat(80) })).toBe(`${'a'.repeat(80)}…`);
  expect(chatName({ title: null, firstWords: 'a'.repeat(79) })).toBe('a'.repeat(79));
});

test('a title is never given a …', () => {
  expect(chatName({ title: 'a'.repeat(80), firstWords: '' })).toBe('a'.repeat(80));
});

test('a chat with neither is named Chat', () => {
  const chat = { title: null, firstWords: '' };
  expect(chatName(chat)).toBe('Chat');
  expect(ownName(chat)).toBeUndefined();
});

test('an emoji at the cut stays whole', () => {
  const cut = firstWordsOf(`${'🥕'.repeat(79)}bcd`);
  expect(cut).toBe(`${'🥕'.repeat(79)}b`);
  // 80 characters as the server counts them, though 159 as a string's length.
  expect(chatName({ title: null, firstWords: cut })).toBe(`${cut}…`);
  // 40 emoji have a length of 80 and are not cut.
  expect(chatName({ title: null, firstWords: '🥕'.repeat(40) })).toBe('🥕'.repeat(40));
});

test('a line break counts as a blank', () => {
  expect(chatName({ title: null, firstWords: 'one\ntwo\r\nthree\rfour' })).toBe(
    'one two three four',
  );
  expect(chatName({ title: 'Leek\nsoup', firstWords: '' })).toBe('Leek soup');
});

test.each([
  ['several blanks', 'Build  a\t kite'],
  ['a blank at each end', ' Build a kite '],
  ['a no-break space', 'Build a\u00a0kite'],
  ['a zero-width space', 'Build a ki\u200bte'],
  ['a direction character', '\u202eBuild a kite\u2066'],
  ['an invisible character between blanks', 'Build \u200b a kite'],
  ['a wide letter', '\uff22uild a kite'],
  ['letter case', 'BUILD a Kite'],
])('names that look the same have one key: %s', (_, name) => {
  expect(nameKey(name)).toBe(nameKey('Build a kite'));
});

test('names that look different have different keys', () => {
  expect(nameKey('Build a kite')).not.toBe(nameKey('Build a site'));
  expect(nameKey('Build a kite')).not.toBe(nameKey('Build akite'));
  expect(nameKey(undefined)).toBeUndefined();
});
