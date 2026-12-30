import { expect, test } from 'vitest';
import { strengthWord } from './strength-words.ts';

test('the word at each limit and one step under it', () => {
  expect(strengthWord(1, false)).toBe('Strong');
  expect(strengthWord(0.65, false)).toBe('Strong');
  expect(strengthWord(0.649999, false)).toBe('Clear');
  expect(strengthWord(0.4, false)).toBe('Clear');
  expect(strengthWord(0.399999, false)).toBe('Fading');
  expect(strengthWord(0.15, false)).toBe('Fading');
  expect(strengthWord(0.149999, false)).toBe('Faint');
  expect(strengthWord(0, false)).toBe('Faint');
});

test('a pinned one is Pinned, whatever its number', () => {
  for (const strength of [1, 0.65, 0.4, 0.15, 0]) {
    expect(strengthWord(strength, true)).toBe('Pinned');
  }
});
