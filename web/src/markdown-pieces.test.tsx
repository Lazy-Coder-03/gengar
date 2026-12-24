import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { markdownPieces } from './markdown-pieces.ts';
import { ReplyMarkdown } from './reply-markdown.tsx';

const drawing = vi.hoisted(() => ({ isWhole: false }));

vi.mock('./markdown-pieces.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./markdown-pieces.ts')>();
  return {
    markdownPieces: (text: string) => (drawing.isWhole ? [text] : original.markdownPieces(text)),
  };
});

test.each([
  ['paragraphs', 'one\n\ntwo\n\n\nthree', ['one', 'two', 'three']],
  ['a list and what follows it', '- one\n\n- two\n\nafter', ['- one\n\n- two', 'after']],
  ['an indented part of a list item', '1. one\n\n   more\n\nafter', ['1. one\n\n   more', 'after']],
  [
    'a blank line in a code block',
    '```\none\n\ntwo\n```\n\nafter',
    ['```\none\n\ntwo\n```', 'after'],
  ],
  ['a code block that has not ended', 'one\n\n```\ntwo\n\nthree', ['one', '```\ntwo\n\nthree']],
  [
    'a code block in a list item',
    '- a\n\n  ```\n  b\n\n  c\n  ```\n\nafter',
    ['- a\n\n  ```\n  b\n\n  c\n  ```', 'after'],
  ],
])('%s: cut where a new block surely begins', (_, text, pieces) => {
  expect(markdownPieces(text)).toEqual(pieces);
});

test.each([
  ['the address of a link', '[a][b]\n\nwords\n\n[b]: https://b.example'],
  ['a footnote', 'words[^1]\n\nmore\n\n[^1]: note'],
  ['HTML that goes on over blank lines', '<!-- one\n\ntwo\n\n-->'],
  ['a carriage return', 'one\r\n\r\ntwo\n\nthree'],
])('a text with %s stays whole', (_, text) => {
  expect(markdownPieces(text)).toEqual([text]);
});

const lines = [
  ...['words', 'word *em* **b**', '**open', 'close**', '`code', 'code`', 'two  ', '\\', '&amp;'],
  ...['- item', '* star', '1. one', '2. two', '1) other', '-', '1.', '-\ttab', '-     code'],
  ...['  - nested', '   1. nested', '  two', '   three', '- [ ] task', '- a\n  - b\n\n    c'],
  ...['```', '```js', '````', '~~~', '  ```', '   ```', '- ```', '> ```', '``` a`b'],
  ...[
    '> quote',
    '> - q',
    '>',
    '# head',
    '---',
    '- - -',
    ' * * *',
    '===',
    '| a | b |',
    '|---|---|',
    '| 1 | 2 |',
  ],
  ...['<!-- c', '-->', '<pre>', '<div>', '<script>', '<?php', '- <pre>', '> <!-- q'],
  ...['[l](https://a.example)', '[r]', '[^1]', '[r]: https://b.example', '[^1]: note'],
];
const lineEnds = ['\n', '\n', '\n\n', '\n\n', '\n\n\n', '\n \n', '\n\t\n'];

test.each([
  ['spaces inside a line', `a-${' '.repeat(100_000)}b\n\nafter`],
  ['marks of a table', `${'- '.repeat(50_000)}b\n\nafter`],
  ['blank lines in a code block', `\`\`\`\na${'\n'.repeat(100_000)}b\n\`\`\`\n\nafter`],
  ['blank lines', `a${'\n \t'.repeat(50_000)}\nafter`],
])('a long run of %s is cut quickly', (_, text) => {
  const startedAt = performance.now();
  expect(markdownPieces(text)).toHaveLength(2);
  expect(performance.now() - startedAt).toBeLessThan(500);
});

test.each([
  [
    'a link whose address follows an uncertain fence',
    'Read [the guide][g].\n\n1. Install:\n\n  ```\n  npm ci\n  ```\n\n[g]: https://a.example/guide',
  ],
  ['a footnote whose words follow HTML', 'One[^1].\n\n<!-- a -->\n\ntwo\n\n[^1]: Words'],
  ['code after `- - -`', '- - -\n\n   ```\na\n\nb\n   ```'],
  ['code after `* * *` that ends a list', '- a\n* * *\n\n  ```\na\n\nb\n  ```\n\nc'],
  ['a fence inside HTML', '</div>\n```js\n1.\n \n````\n\n````'],
  [
    'a fence after a line that ends a list item',
    '2. a\n\n  - b\n\n  c\n   ```\n\n===\n***\n````\n\n```',
  ],
  ['an indented item before another', '  - nested\n  two\n\n\n- [ ] task'],
])('%s looks the same drawn in pieces and drawn whole', (_, text) => {
  expect(shownHtml(text, false)).toBe(shownHtml(text, true));
});

test('made-up texts look the same drawn in pieces and drawn whole', () => {
  const pick = numbersFrom(82);
  let cutTexts = 0;
  for (let count = 0; count < 400; count += 1) {
    let text = '';
    for (let line = 2 + pick(9); line > 0; line -= 1) {
      text += `${lines[pick(lines.length)]}${lineEnds[pick(lineEnds.length)]}`;
    }
    if (markdownPieces(text).length > 1) cutTexts += 1;
    expect(shownHtml(text, false), JSON.stringify(text)).toBe(shownHtml(text, true));
  }
  expect(cutTexts).toBeGreaterThan(150);
});

// The same numbers in every run (mulberry32).
function numbersFrom(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
}

// Without the white space that does not show: outside code, and at the end of a code block.
function shownHtml(text: string, isWhole: boolean): string {
  drawing.isWhole = isWhole;
  const html = renderToStaticMarkup(<ReplyMarkdown text={text} />);
  drawing.isWhole = false;
  const parts = html.split(/(<pre[\s\S]*?<\/pre>)/);
  const shown = parts.map((part, index) =>
    index % 2 === 1 ? part.replace(/\s+<\/code>/, '</code>') : part.replace(/\s+/g, ' '),
  );
  return shown.join('').replaceAll(' <', '<').replaceAll('> ', '>');
}
