import { expect, test } from 'vitest';
import { chatName, firstWordsOf, ownName } from './chat-name.ts';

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
