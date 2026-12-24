import { describe, expect, test } from 'vitest';
import { withMarksClosed } from './unfinished-marks.ts';

describe('marks open at the end are closed', () => {
  test.each([
    ['Here **quite an', 'Here **quite an**'],
    ['Here **quite an ', 'Here **quite an**'],
    ['an *important', 'an *important*'],
    ['an _important', 'an _important_'],
    ['~~old', '~~old~~'],
    ['***both', '***both***'],
    ['**bold with *more', '**bold with *more***'],
    ['**bold with *more* and', '**bold with *more* and**'],
    ['use `npm run', 'use `npm run`'],
    ['use ``a ` b', 'use ``a ` b``'],
    ['**see `a*b', '**see `a*b`**'],
    ['- one\n- **two', '- one\n- **two**'],
    ['1. **two', '1. **two**'],
    ['> **two', '> **two**'],
    ['| a | b |\n|---|---|\n| **c', '| a | b |\n|---|---|\n| **c**'],
    ['one\n\n**two\nthree', 'one\n\n**two\nthree**'],
    ['(**two', '(**two**'],
    ['```js\nlet a;\n```\n\n**two', '```js\nlet a;\n```\n\n**two**'],
  ])('%j', (text, closed) => {
    expect(withMarksClosed(text)).toBe(closed);
  });
});

describe('marks without a word yet do not show', () => {
  test.each([
    ['Here **', 'Here '],
    ['Here `', 'Here '],
    ['**bold*', '**bold**'],
    ['an *important thing* and *', 'an *important thing* and '],
    ['[the list](https://garden.exam', '[the list]'],
    ['**see [the list](https://gar', '**see [the list]**'],
  ])('%j', (text, closed) => {
    expect(withMarksClosed(text)).toBe(closed);
  });
});

describe('what is whole or no mark stays as it is', () => {
  test.each([
    'plain words',
    '**bold** and *more*',
    '**bold**',
    'use `npm`',
    '[the list](https://garden.example/leeks)',
    '2 * 3 and 2*3 and a_long_name',
    '* one\n* two',
    '\\*not bold',
    '**left open above\n\nand a new paragraph',
    '- **left open\n- two',
    '```js\nconst a = **b',
    '~~~\n**b',
    '- one\n  ```js\n  let `a = *b',
    '```\n**b\n~~~\n`c',
    '    indented **code',
    'about ~5 days',
    '',
  ])('%j', (text) => {
    expect(withMarksClosed(text)).toBe(text);
  });
});

test('a long text is quick', () => {
  const text = `${'word **bold** `code` '.repeat(5000)}**open`;
  const startedAt = performance.now();
  expect(withMarksClosed(text)).toBe(`${text}**`);
  // Closed, it would be emphasis nested 20,000 times.
  expect(withMarksClosed('*a '.repeat(20_000))).toBe('*a '.repeat(20_000));
  expect(withMarksClosed('['.repeat(20_000) + ']('.repeat(20_000)).length).toBeGreaterThan(0);
  expect(performance.now() - startedAt).toBeLessThan(1000);
});
