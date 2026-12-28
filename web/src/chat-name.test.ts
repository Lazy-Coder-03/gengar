import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { chatName, firstWordsOf, isListed, madeName, nameKey, ownName } from './chat-name.ts';

const device = vi.hoisted(() => ({ language: 'en-GB' }));

// The device's language decides how the page writes a date. It is British unless a test says else.
vi.mock('./formatted-date.ts', () => ({
  formattedDate: (date: Date, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(device.language, options).format(date),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 27, 12));
});

afterEach(() => {
  device.language = 'en-GB';
  vi.useRealTimers();
});

function ofFilesAlone(createdAt: Date) {
  const words = { title: null, firstWords: '', beganWithFilesAlone: true };
  return { ...words, createdAt: createdAt.toISOString() };
}

// What a chat that did not begin with files alone has beside its words.
const withWords = { beganWithFilesAlone: false, createdAt: '' };
const christmasEve = ofFilesAlone(new Date(2026, 11, 24, 9, 5));

test('Chat from 24 Dec, 09:05 in British English', () => {
  expect(madeName(christmasEve, 'short')).toBe('Chat from 24 Dec, 09:05');
  expect(chatName(christmasEve)).toBe('Chat from 24 Dec, 09:05');
  expect(ownName(christmasEve)).toBeUndefined();
  expect(isListed(christmasEve)).toBe(true);
});

test('with the year of another year', () => {
  const chat = ofFilesAlone(new Date(2025, 11, 24, 9, 5));
  expect(madeName(chat, 'short')).toBe('Chat from 24 Dec 2025, 09:05');
  expect(madeName(chat, 'long')).toBe('the chat from 24 December 2025, 09:05');
});

test('the long form', () => {
  expect(madeName(christmasEve, 'long')).toBe('the chat from 24 December, 09:05');
});

test('no line ends inside the time', () => {
  device.language = 'en-US';
  expect(madeName(christmasEve, 'short')).toBe('Chat from Dec 24, 9:05\u00a0AM');
});

test('no made name for an empty chat', () => {
  const chat = { ...christmasEve, beganWithFilesAlone: false };
  expect(madeName(chat, 'short')).toBeUndefined();
  expect(chatName(chat)).toBe('Chat');
  expect(isListed(chat)).toBe(false);
});

test('a title takes the place of a made name', () => {
  expect(chatName({ ...christmasEve, title: 'Seed list' })).toBe('Seed list');
});

test('blanks beside files are not words that name a chat', () => {
  expect(chatName({ ...christmasEve, firstWords: ' \n ' })).toBe('Chat from 24 Dec, 09:05');
});

test('a title names the chat', () => {
  const chat = { ...withWords, title: 'Leek soup', firstWords: 'What can I cook with leeks?' };
  expect(chatName(chat)).toBe('Leek soup');
  expect(ownName(chat)).toBe('Leek soup');
});

test('a chat without a title is named by its first words', () => {
  expect(chatName({ ...withWords, title: null, firstWords: 'Fix the gate' })).toBe('Fix the gate');
});

test('first words of 80 characters end with …', () => {
  expect(chatName({ ...withWords, title: null, firstWords: 'a'.repeat(80) })).toBe(
    `${'a'.repeat(80)}…`,
  );
  expect(chatName({ ...withWords, title: null, firstWords: 'a'.repeat(79) })).toBe('a'.repeat(79));
});

test('a title is never given a …', () => {
  expect(chatName({ ...withWords, title: 'a'.repeat(80), firstWords: '' })).toBe('a'.repeat(80));
});

test('a chat with neither is named Chat', () => {
  const chat = { ...withWords, title: null, firstWords: '' };
  expect(chatName(chat)).toBe('Chat');
  expect(ownName(chat)).toBeUndefined();
});

test('an emoji at the cut stays whole', () => {
  const cut = firstWordsOf(`${'🥕'.repeat(79)}bcd`);
  expect(cut).toBe(`${'🥕'.repeat(79)}b`);
  // 80 characters as the server counts them, though 159 as a string's length.
  expect(chatName({ ...withWords, title: null, firstWords: cut })).toBe(`${cut}…`);
  // 40 emoji have a length of 80 and are not cut.
  expect(chatName({ ...withWords, title: null, firstWords: '🥕'.repeat(40) })).toBe(
    '🥕'.repeat(40),
  );
});

test('a line break counts as a blank', () => {
  expect(chatName({ ...withWords, title: null, firstWords: 'one\ntwo\r\nthree\rfour' })).toBe(
    'one two three four',
  );
  expect(chatName({ ...withWords, title: 'Leek\nsoup', firstWords: '' })).toBe('Leek soup');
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
