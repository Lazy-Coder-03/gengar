import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { markdownPieces } from './markdown-pieces.ts';
import { ReplyMarkdown } from './reply-markdown.tsx';
import { withMarksClosed } from './unfinished-marks.ts';
import { usePacedText } from './use-paced-text.ts';

// The library starts each plugin once per parse, so the calls count the parses.
vi.mock('remark-gfm', async (importOriginal) => {
  const original = await importOriginal<typeof import('remark-gfm')>();
  return { default: vi.fn(original.default) };
});

// The calls tell which pieces were drawn.
vi.mock('react-markdown', async (importOriginal) => {
  const original = await importOriginal<typeof import('react-markdown')>();
  return { default: vi.fn(original.default) };
});

// What it returned tells how much of an arriving reply was let out.
vi.mock('./use-paced-text.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./use-paced-text.ts')>();
  return { ...original, usePacedText: vi.fn(original.usePacedText) };
});

beforeEach(() => {
  // React reports a wrong tree, such as a link inside a link, only on the console.
  vi.spyOn(console, 'error');
  // On this clock no drawing is slow. After a slow one the next text would wait.
  vi.useFakeTimers({ toFake: ['performance'] });
});

afterEach(() => {
  vi.useRealTimers();
  expect(console.error).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

function renderReply(text: string): HTMLElement {
  return render(<ReplyMarkdown text={text} />).container;
}

test.each([
  ['a script', '<script>window.ran = true</script>', 'script'],
  ['a script inside a sentence', 'before <script>window.ran = true</script> after', 'script'],
  ['an image with a handler', '<img src="x" onerror="window.ran = true">', 'img'],
  ['a frame', '<iframe src="https://example.com"></iframe>', 'iframe'],
  ['a style sheet', '<style>body { display: none }</style>', 'style'],
  ['a link', 'see <a href="https://example.com" onclick="run()">this</a>', 'a'],
])('raw HTML shows as text: %s', (_name, text, element) => {
  const reply = renderReply(text);
  expect(reply.querySelector(element)).toBeNull();
  expect(reply.textContent).toBe(text);
  expect(window).not.toHaveProperty('ran');
});

test.each([
  'http://example.com/a',
  'https://example.com/a?b=c#d',
  'HTTPS://example.com/',
  'mailto:someone@example.com',
  'MAILTO:someone@example.com',
])('only safe links: %s is a link that opens in a new tab', (address) => {
  renderReply(`[the text](${address})`);
  const link = screen.getByRole('link', { name: 'the text' });
  expect(link.getAttribute('href')).toBe(address);
  expect(link.getAttribute('target')).toBe('_blank');
  expect(link.getAttribute('rel')).toBe('noopener noreferrer');
});

const refusedAddresses = [
  `mailto:a?cc=${'%aa'.repeat(160)}`,
  'javascript:alert(1)',
  'JaVaScRiPt:alert(1)',
  '<  javascript:alert(1)>',
  '< https://example.com/>',
  '&#32;javascript:alert(1)',
  'java&#10;script:alert(1)',
  '&#1;javascript:alert(1)',
  'javascript:alert("https://example.com")',
  'javascript:alert("mailto:someone@example.com")',
  'javascript&colon;alert(1)',
  'data:text/html,hello',
  'DATA:text/html,hello',
  'vbscript:msgbox(1)',
  'file:///etc/hosts',
  'ircs://example.com/',
  'https:chats/1',
  'https://[broken',
  'mailto://a:99999999/',
  `https://${'a'.repeat(254)}/`,
  `mailto:${'a'.repeat(494)}`,
  'https://bank.example@evil.example/',
  'https://:word@evil.example/',
  'xhttps://example.com',
  '//example.com/a',
  '/api/chats',
  'chats/1',
  '#top',
];

test.each(refusedAddresses)('only safe links: %s shows its text with no link', (address) => {
  const reply = renderReply(`[the text](${address})`);
  expect(reply.querySelector('a')).toBeNull();
  expect(reply.textContent).toBe('the text');
});

test('only safe links: the longest host and the longest mail address allowed', () => {
  renderReply(`[one](https://${'a'.repeat(253)}/) [two](mailto:${'a'.repeat(493)})`);
  expect(screen.getAllByRole('link')).toHaveLength(2);
});

test('only safe links: an odd address leaves the rest of the reply formatted', () => {
  const reply = renderReply('**words** [a](mailto://a:99999999/) more');
  expect(reply.querySelector('strong')?.textContent).toBe('words');
  expect(reply.textContent).toBe('words a more');
});

test('only safe links: the rule holds for reference links and addresses in angle brackets', () => {
  const reply = renderReply('[one][a] <javascript:alert(1)>\n\n[a]: javascript:alert(1)');
  expect(reply.querySelector('a')).toBeNull();
  expect(reply.textContent).toBe('one javascript:alert(1)');
});

test('only safe links: a bare address in the text becomes a link', () => {
  renderReply('See https://example.com/a for more.');
  const link = screen.getByRole('link', { name: 'https://example.com/a' });
  expect(link.getAttribute('rel')).toBe('noopener noreferrer');
});

test('images are links to their address', () => {
  const reply = renderReply('![a red kite](https://example.com/kite.png)');
  const link = screen.getByRole('link', { name: 'Image: a red kite' });
  expect(link.getAttribute('href')).toBe('https://example.com/kite.png');
  expect(link.getAttribute('target')).toBe('_blank');
  expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  expect(reply.querySelector('img')).toBeNull();
});

test('images are links named "Image" when they have no description', () => {
  renderReply('![](https://example.com/kite.png)');
  expect(screen.getByRole('link', { name: 'Image' })).toBeDefined();
});

test.each(refusedAddresses)('images are links only to safe addresses: %s', (address) => {
  const reply = renderReply(`![a red kite](${address})`);
  expect(reply.querySelector('a, img')).toBeNull();
  expect(reply.textContent).toBe('Image: a red kite');
});

test('images are links, and one inside a link leaves the outer link', () => {
  const reply = renderReply('[![a red kite](https://example.com/kite.png)](https://example.com/)');
  expect(reply.querySelector('img')).toBeNull();
  const link = screen.getByRole('link', { name: 'Image: a red kite' });
  expect(link.getAttribute('href')).toBe('https://example.com/');
});

test.each([
  '[<https://d.example>](https://a.example)',
  '[**<https://d.example>**](https://a.example)',
  '[<me@d.example>](https://a.example)',
])('a link never holds another link: %s', (text) => {
  renderReply(text);
  const link = screen.getByRole('link');
  expect(link.getAttribute('href')).toBe('https://a.example');
});

test.each([
  ['[the bank](https://evil.example/a)', 'the bank (evil.example)'],
  ['[https://bank.example](https://evil.example)', 'https://bank.example (evil.example)'],
  [
    '[https://a.example.evil.example](https://a.example)',
    'https://a.example.evil.example (a.example)',
  ],
  [
    '[https://a.example@evil.example](https://a.example)',
    'https://a.example@evil.example (a.example)',
  ],
  ['[http://a.example](https://a.example)', 'http://a.example (a.example)'],
  ['[the port](https://a.example:8080/)', 'the port (a.example:8080)'],
  ['![chart](https://evil.example/?q=words)', 'Image: chart (evil.example)'],
  [
    '![https://evil.example/](https://evil.example/)',
    'Image: https://evil.example/ (evil.example)',
  ],
  [
    '[![https://bank.example/](https://b.example)https://a.example](https://a.example)',
    'Image: https://bank.example/https://a.example (a.example)',
  ],
  ['[write](mailto:me@a.example)', 'write (me@a.example)'],
  ['[write](MAILTO:me@a.example)', 'write (me@a.example)'],
  [
    '[me@a.example](mailto:me@a.example?bcc=b@b.example)',
    'me@a.example (me@a.example, bcc b@b.example)',
  ],
  [
    '[write](mailto:me@a.example?subject=Your%20order&CC=c@c.example&body=Hello%20there&cc=d+e@d.example&To=f@f.example)',
    'write (me@a.example, cc c@c.example, cc d+e@d.example, to f@f.example)',
  ],
  [
    '[write](mailto:?to=me%40a.example&%62cc=b@b.example)',
    'write (to me@a.example, bcc b@b.example)',
  ],
  [
    '[write](mailto:me@a.example?cc=%E2%80%AEb@b.example)',
    'write (me@a.example, cc %E2%80%AEb@b.example)',
  ],
  [
    '[write](mailto:me@a.example?subject=a#&bcc=b@b.example)',
    'write (me@a.example, bcc b@b.example)',
  ],
  ['[write](mailto:me@a.example?cc=%zz)', 'write (me@a.example, cc %25zz)'],
  ['[a.example.evil.example](https://a.example)', 'a.example.evil.example (a.example)'],
  ['[a.example](https://a.example:8080)', 'a.example (a.example:8080)'],
  ['[a.example](https://b.example)', 'a.example (b.example)'],
])('a link whose text hides where it leads is followed by it: %s', (text, shown) => {
  const reply = renderReply(text);
  expect(reply.textContent).toBe(shown);
  const destination = reply.querySelector('.reply-markdown-destination');
  expect(destination?.closest('a')).toBeNull();
  expect(shown.endsWith(destination?.textContent ?? 'missing')).toBe(true);
});

test.each([
  ['https://a.example/b?c=d', 'https://a.example/b?c=d'],
  ['HTTPS://A.example/b', 'HTTPS://A.example/b'],
  ['www.a.example/b', 'www.a.example/b'],
  ['<https://a.example>', 'https://a.example'],
  ['[**https://a.example**/b](https://a.example/b/c)', 'https://a.example/b'],
  ['[https://a.example?b](https://a.example?b)', 'https://a.example?b'],
  ['[https://a.example#b](https://a.example#b)', 'https://a.example#b'],
  ['[a.example](https://a.example/b)', 'a.example'],
  ['[A.example/b](https://a.example/b)', 'A.example/b'],
  ['[a.example?b](https://a.example?b)', 'a.example?b'],
  ['[a.example:8080/b](https://a.example:8080/b)', 'a.example:8080/b'],
  ['me@a.example', 'me@a.example'],
  ['[me@a.example](mailto:me@a.example?subject=Your%20order)', 'me@a.example'],
  ['[write](mailto:?subject=Your%20order)', 'write'],
  ['<mailto:me@a.example>', 'mailto:me@a.example'],
])('a link that names its own address shows nothing extra: %s', (text, shown) => {
  const reply = renderReply(text);
  expect(screen.getByRole('link').textContent).toBe(shown);
  expect(reply.textContent).toBe(shown);
});

test('images are links also inside a link that is refused', () => {
  renderReply('[![a red kite](https://example.com/kite.png)](javascript:alert(1))');
  const link = screen.getByRole('link', { name: 'Image: a red kite' });
  expect(link.getAttribute('href')).toBe('https://example.com/kite.png');
});

test('headings start at the third level and stay within the sixth', () => {
  const reply = renderReply('# a\n\n## b\n\n### c\n\n#### d\n\n##### e\n\n###### f');
  const headings = [...reply.querySelectorAll('h1, h2, h3, h4, h5, h6')];
  const shown = headings.map((heading) => `${heading.tagName} ${heading.textContent}`);
  expect(shown).toEqual(['H3 a', 'H4 b', 'H5 c', 'H6 d', 'H6 e', 'H6 f']);
});

test('lists keep their nesting, and task boxes are shown but not usable', () => {
  const reply = renderReply('1. one\n   - inner\n2. two\n\ntext\n\n- [x] done\n- [ ] open');
  expect(reply.querySelector('ol > li > ul > li')?.textContent).toBe('inner');
  const boxes = screen.getAllByRole<HTMLInputElement>('checkbox');
  expect(boxes.map((box) => box.checked)).toEqual([true, false]);
  expect(boxes.map((box) => box.disabled)).toEqual([true, true]);
  expect(screen.getByRole('checkbox', { name: 'Done' })).toBe(boxes[0]);
  expect(screen.getByRole('checkbox', { name: 'Not done' })).toBe(boxes[1]);
  // The stylesheet leaves the bullet out by this class.
  expect(reply.querySelectorAll('li.task-list-item')).toHaveLength(2);
});

test('a code block takes keyboard focus, inline code does not', () => {
  const reply = renderReply('Run `npm test`.\n\n```sh\nnpm test\n  <b>\n```');
  const block = screen.getByRole('group', { name: 'Code' });
  expect(block.tagName).toBe('PRE');
  expect(block.tabIndex).toBe(0);
  expect(block.textContent).toBe('npm test\n  <b>\n');
  expect(reply.querySelector('p > code')?.textContent).toBe('npm test');
  expect(reply.querySelectorAll('[tabindex]')).toHaveLength(1);
});

test('a table stands in its own box, which takes keyboard focus', () => {
  renderReply('| Name | Count |\n|---|--:|\n| pears | 3 |');
  const box = screen.getByRole('group', { name: 'Table' });
  expect(box.className).toBe('reply-markdown-table');
  expect(box.tabIndex).toBe(0);
  const table = within(box).getByRole('table');
  expect(within(table).getAllByRole('columnheader')).toHaveLength(2);
  expect(within(table).getByRole('cell', { name: 'pears' })).toBeDefined();
});

test('a quote is a quote', () => {
  const reply = renderReply('> quoted words');
  expect(reply.querySelector('blockquote')?.textContent?.trim()).toBe('quoted words');
});

test('a footnote shows its number and its words, with no link back', () => {
  const reply = renderReply('Kites glide.[^1]\n\n[^1]: Seen in spring.');
  expect(reply.querySelector('a')).toBeNull();
  expect(reply.querySelector('sup')?.textContent).toBe('1');
  expect(reply.querySelector('section li')?.textContent?.trim()).toBe('Seen in spring.');
  expect(reply.querySelector('h4')?.textContent).toBe('Footnotes');
  expect(reply.querySelector('[id]')).toBeNull();
});

test('half-arrived Markdown renders as far as it goes', () => {
  const whole =
    '# Title\n\n**bold** [text](https://example.com)\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nlet x;\n```';
  const { container, rerender } = render(<ReplyMarkdown text="" />);
  for (let length = 1; length <= whole.length; length += 1) {
    rerender(<ReplyMarkdown text={whole.slice(0, length)} />);
  }
  expect(container.querySelector('pre')?.textContent).toBe('let x;\n');

  rerender(<ReplyMarkdown text={'some **bold\n\n```js\nlet x'} />);
  expect(container.querySelector('p')?.textContent).toBe('some **bold');
  expect(container.querySelector('pre')?.textContent).toBe('let x\n');
});

function tableOf(columns: number, rows: number): string {
  const header = `${'|a'.repeat(columns)}|\n${'|-'.repeat(columns)}|\n`;
  return header + 'b\n'.repeat(rows - 1);
}

function expectPlainText(reply: HTMLElement, text: string) {
  const box = reply.querySelector('.reply-markdown');
  expect(box?.children).toHaveLength(2);
  expect(box?.firstElementChild?.className).toBe('reply-markdown-note');
  expect(box?.firstElementChild?.textContent).toBe(
    'This reply is too long or too complex to format, so it is shown as plain text.',
  );
  expect(box?.lastElementChild?.className).toBe('reply-markdown-plain');
  expect(box?.lastElementChild?.children).toHaveLength(0);
  expect(box?.lastElementChild?.textContent).toBe(text);
}

// React reports what an error boundary caught, so these tests expect that report.
function expectReportedFailure() {
  expect(console.error).toHaveBeenCalled();
  vi.mocked(console.error).mockClear();
}

test.each([
  ['a table of 300 by 600', tableOf(300, 600)],
  [
    'tables that pass the limit together',
    `${tableOf(50, 60)}\n> ${tableOf(50, 60).replaceAll('\n', '\n> ')}`,
  ],
  ['a table one cell over the limit', tableOf(3, 1667)],
])('a reply that cannot be drawn shows as plain text: %s', { timeout: 10_000 }, (_name, text) => {
  vi.mocked(console.error).mockImplementation(() => {});
  expectPlainText(renderReply(text), text);
  expectReportedFailure();
});

test.each(['*', '_', '~'])('a run of more than 200 %s is plain text, never parsed', (mark) => {
  vi.mocked(remarkGfm).mockClear();
  const text = `${mark.repeat(5000)}a${mark.repeat(5000)}`;
  expectPlainText(renderReply(text), text);
  const shortest = `one\ntwo ${mark.repeat(201)}`;
  expectPlainText(renderReply(shortest), shortest);
  expect(remarkGfm).not.toHaveBeenCalled();
});

// Each line goes on inside the lists of the line before and opens more.
function listsOverLines(indentation: string): string {
  const lines = Array.from({ length: 25 }, (_, line) => {
    return `${indentation.repeat(line)}${'- '.repeat(100)}x`;
  });
  return lines.join('\n');
}

test.each([
  ['2,500 lists', `${'- '.repeat(2500)}x`],
  ['2,500 numbered lists', `${'1. '.repeat(2500)}x`],
  ['5,000 quotes', `${'>'.repeat(5000)}x`],
  ['101 lists', `${'- '.repeat(101)}x`],
  ['101 quotes', `words\n\n${'> '.repeat(101)}x`],
  ['quotes and lists by turns', `${'> 1) + * '.repeat(26)}x`],
  ['lists opened over many lines, tabs', listsOverLines('\t'.repeat(50))],
  ['lists opened over many lines, spaces', listsOverLines(' '.repeat(200))],
  ['lists inside a footnote', `[^a]: ${'- '.repeat(2500)}x\n\n[^a]`],
  ['lists inside a footnote with a bracket in its name', `[^a\\]]: ${'- '.repeat(2500)}x`],
  ['lists after a byte order mark', `\uFEFF${'- '.repeat(2500)}x`],
])('deep nesting is plain text, never parsed: %s', { timeout: 1000 }, (_name, text) => {
  vi.mocked(remarkGfm).mockClear();
  expectPlainText(renderReply(text), text);
  expect(remarkGfm).not.toHaveBeenCalled();
});

test.each([
  ['20 lists', `${'- '.repeat(20)}x`, 'ul', 20],
  ['20 quotes', `${'>'.repeat(20)}x`, 'blockquote', 20],
  ['100 lists', `${'- '.repeat(100)}x`, 'ul', 100],
  ['100 numbered lists', `${'1. '.repeat(100)}x`, 'ol', 100],
  ['100 quotes', `${'> '.repeat(100)}x`, 'blockquote', 100],
  ['200 lists beside each other', '- x\n'.repeat(200), 'li', 200],
  ['a line of 150 dashes', '-'.repeat(150), 'hr', 1],
])('nesting within the limit is drawn: %s', (_name, text, element, count) => {
  expect(renderReply(text).querySelectorAll(element)).toHaveLength(count);
});

// A pattern that tries every way to read a line takes minutes on the last one.
test.each([
  ['spaces', ' '.repeat(199)],
  ['digits', '1'.repeat(300)],
  ['lists', `${' - '.repeat(66)}a`],
  ['open footnotes', '[^'.repeat(100)],
  ['backslashes', `[^${'\\'.repeat(32)}${'a'.repeat(200)}`],
])('the check for deep nesting is quick on a line of %s', { timeout: 1000 }, (_name, line) => {
  renderReply(`${line}\n`.repeat(5));
});

test('a banner of 120 marks in a code block leaves the reply formatted', () => {
  const reply = renderReply(`**a**\n\n\`\`\`\n${'*'.repeat(120)}\n\`\`\``);
  expect(reply.querySelector('strong')?.textContent).toBe('a');
  expect(reply.querySelector('pre')).not.toBeNull();
});

test('a run of 200 marks and one of 201 mixed marks are still drawn', () => {
  const reply = renderReply(`${'*'.repeat(200)}\n\n**a** ${'*_'.repeat(101)}`);
  expect(reply.querySelector('hr')).not.toBeNull();
  expect(reply.querySelector('strong')?.textContent).toBe('a');
});

test.each([
  [10, 50],
  [50, 100],
])('a table of %i by %i is drawn as a table', (columns, rows) => {
  const reply = renderReply(tableOf(columns, rows));
  expect(reply.querySelectorAll('tr')).toHaveLength(rows);
  expect(reply.querySelectorAll('th, td')).toHaveLength(columns * rows);
});

test('an arriving reply that can be drawn again is drawn again', async () => {
  vi.mocked(console.error).mockImplementation(() => {});
  const { container, rerender } = render(<ReplyMarkdown text="**one**" />);
  const costly = tableOf(50, 101);
  rerender(<ReplyMarkdown text={costly} />);
  expectPlainText(container, costly);
  expectReportedFailure();
  rerender(<ReplyMarkdown text="**two**" />);
  // The costly table can take long enough that the next text has to wait.
  expect((await screen.findByText('two')).tagName).toBe('STRONG');
});

test('an arriving reply keeps the elements it already has', () => {
  const { container, rerender } = render(<ReplyMarkdown text={'```\none'} />);
  const block = container.querySelector('pre');
  rerender(<ReplyMarkdown text={'```\none two'} />);
  expect(container.querySelector('pre')).toBe(block);
  expect(block?.textContent).toBe('one two\n');
});

test('a finished reply is not parsed again when the page around it changes', () => {
  vi.mocked(remarkGfm).mockClear();
  const { rerender } = render(<ReplyMarkdown text="words" />);
  expect(remarkGfm).toHaveBeenCalledTimes(1);
  rerender(<ReplyMarkdown text="words" />);
  expect(remarkGfm).toHaveBeenCalledTimes(1);
});

test('while a reply arrives, only its last part is parsed again', () => {
  const { container, rerender } = render(<ReplyMarkdown text={'one\n\n- two\n\nthree'} />);
  vi.mocked(remarkGfm).mockClear();
  rerender(<ReplyMarkdown text={'one\n\n- two\n\nthree four'} />);
  expect(remarkGfm).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain('three four');
});

test('a long run of spaces after a dash is drawn quickly', () => {
  vi.useRealTimers();
  const line = `a-${' '.repeat(50_000)}b`;
  const code = `\`\`\`\n${line}\n\`\`\``;
  const startedAt = performance.now();
  const formatted = renderReply(code);
  expect(performance.now() - startedAt).toBeLessThan(2000);
  expect(formatted.querySelector('pre')?.textContent).toBe(`${line}\n`);
  expect(formatted.querySelector('.reply-markdown-note')).toBeNull();

  const ofLineStartedAt = performance.now();
  const ofLine = renderReply(line);
  expect(performance.now() - ofLineStartedAt).toBeLessThan(2000);
  expect(ofLine.querySelector('p')?.textContent).toBe(line);
  expect(ofLine.querySelector('.reply-markdown-note')).toBeNull();
});

test('a reply near the limit for tables keeps its elements while more arrives', () => {
  const text = `one\n\n${'---\n\n'.repeat(16)}${tableOf(40, 90)}\n\n${tableOf(4, 90)}\n\n`;
  const { container, rerender } = render(<ReplyMarkdown text={text} />);
  const first = container.querySelector('p');
  rerender(<ReplyMarkdown text={`${text}two`} />);
  expect(container.querySelector('p')).toBe(first);
  expect(container.querySelectorAll('table')).toHaveLength(2);
});

test('the limit for tables is for all of a reply together', () => {
  vi.mocked(console.error).mockImplementation(() => {});
  const tables = `${tableOf(50, 60)}\n\n${tableOf(50, 60)}`;
  expectPlainText(renderReply(tables), tables);
  expectReportedFailure();
});

test('numbers in table columns line up', () => {
  const styles = readFileSync(join(import.meta.dirname, 'reply-markdown.css'), 'utf8');
  expect(styles).toMatch(/:is\(th, td\) \{[^}]*font-variant-numeric: tabular-nums;/);
});

describe('words that flow', () => {
  const flowing = { readLength: 0, isArriving: true, endsAtOnce: false };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  });

  afterEach(() => {
    vi.mocked(Markdown).mockReset();
    vi.useRealTimers();
  });

  function pass(milliseconds: number) {
    for (let passed = 0; passed < milliseconds; passed += 10) {
      act(() => vi.advanceTimersByTime(10));
    }
  }

  function fading(reply: HTMLElement): (string | null)[] {
    return [...reply.querySelectorAll('.reply-markdown-new')].map((word) => word.textContent);
  }

  function drawnPieces(): unknown[] {
    return vi.mocked(Markdown).mock.calls.map(([props]) => props.children);
  }

  test('what one drawing adds is one span, in its place in the text', () => {
    const { container } = render(<ReplyMarkdown text="Leeks grow slowly here." {...flowing} />);
    pass(60);
    expect(container.innerHTML).toBe(
      '<div class="reply-markdown"><p><span class="reply-markdown-new">Leeks</span></p></div>',
    );
    pass(40);
    expect(fading(container)).toEqual(['Leeks ', 'grow slowly']);
  });

  test('a later drawing does not start the fade of a word again', () => {
    const { container } = render(<ReplyMarkdown text="Leeks grow slowly here." {...flowing} />);
    pass(100);
    const grow = container.querySelectorAll('.reply-markdown-new')[1];
    pass(200);
    expect(fading(container)[0]).toBe('grow slowly ');
    expect(container.querySelector('.reply-markdown-new')).toBe(grow);
    expect(container.textContent).toBe('Leeks grow slowly here.');
  });

  test('words that will be bold are bold from their first moment, and no mark flashes', () => {
    const text =
      'Dry **soil and wind** hurt, so use `npm run water` or [the list](https://a.example/x) now.';
    const { container, rerender } = render(<ReplyMarkdown text="" {...flowing} />);
    for (let length = 3; length < text.length + 3; length += 3) {
      rerender(<ReplyMarkdown text={text.slice(0, length)} {...flowing} />);
      pass(30);
      expect(container.textContent).not.toMatch(/[*`]|https/);
      const bold = container.querySelector('strong')?.textContent ?? '';
      if (container.textContent?.includes('soil')) expect(bold).toMatch(/^soil/);
    }
    rerender(<ReplyMarkdown text={text} {...flowing} isArriving={false} />);
    pass(1000);
    expect(container.querySelector('strong')?.textContent).toBe('soil and wind');
    expect(container.querySelector('code')?.textContent).toBe('npm run water');
    expect(container.querySelector('a')?.getAttribute('href')).toBe('https://a.example/x');
  });

  test('once the reply has ended, an open mark shows as it was written', () => {
    const { container, rerender } = render(<ReplyMarkdown text="Dry **soil " {...flowing} />);
    pass(500);
    expect(container.querySelector('strong')?.textContent).toBe('soil');
    rerender(<ReplyMarkdown text="Dry **soil " {...flowing} isArriving={false} />);
    pass(1000);
    expect(container.innerHTML).toBe('<div class="reply-markdown"><p>Dry **soil</p></div>');
  });

  test('words go on with their fade when the link around them closes', () => {
    const { container, rerender } = render(<ReplyMarkdown text="Dry [soil and " {...flowing} />);
    pass(100);
    expect(container.querySelector('a')).toBeNull();
    rerender(<ReplyMarkdown text="Dry [soil and wind](https://a.example/x) hurt. " {...flowing} />);
    while (!container.querySelector('a')) pass(5);
    const inLink = [...container.querySelectorAll<HTMLElement>('a .reply-markdown-new')];
    expect(inLink[0]?.textContent).toMatch(/^soil/);
    expect(parseInt(inLink[0]?.style.animationDelay ?? '', 10)).toBeLessThanOrEqual(-40);
  });

  test('after the fade the words are plain text', () => {
    const { container } = render(<ReplyMarkdown text="Leeks grow slowly here." {...flowing} />);
    pass(1000);
    expect(container.innerHTML).toBe(
      '<div class="reply-markdown"><p>Leeks grow slowly here.</p></div>',
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  test.each([
    ['a code block', 'one\n\n```js\nlet js = 1;\n', 'pre > code'],
    ['a code block in a list', '- one\n\n  ```js\n  let js = 1;\n', 'li > pre > code'],
    ['a table', '| a | b |\n|---|---|\n| let js | 2 |\n', 'td'],
    ['inline code', 'one `let js` ', 'p > code'],
    ['bold text', 'one **let js** ', 'p > strong'],
    ['a link', 'one [let js](https://a.example/js) ', 'p > a'],
    ['a bare address', 'let https://a.example/js ', 'p > a'],
    ['text after a sign', 'one \\* &lt; &amp; let js ', 'p'],
  ])('words fade in the shape they have: %s', (_, text, place) => {
    const { container } = render(<ReplyMarkdown text={text} {...flowing} isArriving={false} />);
    let wordsFaded = '';
    for (let step = 0; step < 100; step += 1) {
      pass(10);
      const words = container.querySelectorAll(`${place} > .reply-markdown-new`);
      const shown = [...words].map((word) => word.textContent).join('');
      if (shown.includes('js')) wordsFaded = shown;
    }
    expect(wordsFaded).toMatch(/js/);
    expect(fading(container)).toEqual([]);
  });

  test.each([
    ['the language of a code block is not its text', '```js\n', 'js x', ['js x\n']],
    ['a word of a bare address comes again after it', 'b www.a.example ', 'a now', ['a now']],
    ['the same after a bracket that is not closed', '[b www.a.example ', 'a now', ['a now']],
    ['a heading that no Markdown holds', 'a[^1]\n\n', '[^1]: Fog', ['Fog ']],
    ['a sign that is no name', 'a ', '&foo; b', ['&foo; b']],
    ['the name of a sign comes again after it', '&amp;', 'amp', ['amp']],
    ['a line break in inline code', 'a ', '`b\nc`', ['b c']],
    ['two pieces that are the same', 'ab\n\n', 'ab', ['ab']],
    ['the end of a piece and the next piece', 'a', ' b\n\nc d', ['b', 'c d']],
    ['the rows of a table', '| a |\n|---|\n', '| b |\n', ['b']],
  ])('only new words fade: %s', (_, read, added, expected) => {
    const props = { ...flowing, readLength: read.length };
    const { container, rerender } = render(<ReplyMarkdown text={read} {...props} />);
    rerender(<ReplyMarkdown text={read + added} {...props} isArriving={false} />);
    pass(50);
    expect(fading(container)).toEqual(expected);
  });

  test('a finished piece is drawn once more at most, and one without new words never', () => {
    const read = 'First piece.\n\n';
    const { container, rerender } = render(
      <ReplyMarkdown text={read} {...flowing} readLength={read.length} />,
    );
    vi.mocked(Markdown).mockClear();
    const text = `${read}Second piece here.\n\nThird piece that goes on for a while longer.`;
    rerender(<ReplyMarkdown text={text} {...flowing} readLength={read.length} />);
    pass(1500);
    expect(fading(container)).toEqual([]);
    const drawn = drawnPieces();
    expect(drawn.filter((piece) => piece === 'First piece.')).toHaveLength(1);
    expect(drawn.filter((piece) => piece === 'Second piece here.')).toHaveLength(2);
    expect(drawn.at(-1)).toBe('Third piece that goes on for a while longer.');
  });

  test('a piece without new words keeps its props while others change', () => {
    const read = 'First piece.\n\nSecond piece.\n\nThird';
    const { rerender } = render(
      <ReplyMarkdown text={read} {...flowing} readLength={read.length} />,
    );
    vi.mocked(Markdown).mockClear();
    const text = `${read} piece that goes on for a while longer.`;
    rerender(<ReplyMarkdown text={text} {...flowing} readLength={read.length} />);
    pass(1500);
    expect(drawnPieces().length).toBeGreaterThan(4);
    for (const piece of drawnPieces()) expect(piece).toMatch(/^Third/);
  });

  test('onShown tells when there is a word on screen, and only when that changes', () => {
    const onShown = vi.fn();
    const draw = (text: string) => <ReplyMarkdown text={text} {...flowing} onShown={onShown} />;
    const { container, rerender } = render(draw(''));
    rerender(draw('Lee'));
    pass(100);
    expect(onShown).not.toHaveBeenCalled();
    onShown.mockImplementation(() => expect(container.textContent).toMatch(/^Leeks/));
    rerender(draw('Leeks grow slowly.'));
    pass(600);
    expect(onShown.mock.calls).toEqual([[true]]);
    onShown.mockReset();
    rerender(draw(''));
    expect(onShown.mock.calls).toEqual([[false]]);
  });

  test('onShown does not take an empty code block for a word', () => {
    const onShown = vi.fn();
    render(<ReplyMarkdown text={'```\n'} {...flowing} onShown={onShown} endsAtOnce />);
    expect(onShown).not.toHaveBeenCalled();
  });

  test('without the optional props a reply is whole at once, and nothing fades', () => {
    const { container, rerender } = render(<ReplyMarkdown text="one" />);
    rerender(<ReplyMarkdown text="one two **three** four" />);
    expect(container.innerHTML).toBe(
      '<div class="reply-markdown"><p>one two <strong>three</strong> four</p></div>',
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a reply too complex to format flows as plain text', () => {
    const text = `${'*'.repeat(201)} one two`;
    const { container } = render(<ReplyMarkdown text={text} {...flowing} />);
    pass(1500);
    expectPlainText(container, text);
  });

  test('a reply that grows past the limit turns plain once', () => {
    // The parser is not what is tested, and hundreds of long parses take seconds.
    vi.mocked(Markdown).mockImplementation(({ children }) => <p>{children}</p>);
    const text = 'At 7.30, no. 4. '.repeat(500).trim();
    const onShown = vi.fn();
    const draw = (length: number, isArriving: boolean) => (
      <StrictMode>
        <ReplyMarkdown
          text={text.slice(0, length)}
          {...flowing}
          isArriving={isArriving}
          onShown={onShown}
        />
      </StrictMode>
    );
    const { container, rerender } = render(draw(0, true));
    const looks: boolean[] = [];
    const look = () => {
      const isPlain = container.querySelector('.reply-markdown-note') !== null;
      if (looks.at(-1) !== isPlain) looks.push(isPlain);
    };
    for (let length = 50; length < text.length; length += 50) {
      rerender(draw(length, true));
      look();
      pass(50);
      look();
    }
    rerender(draw(text.length, false));
    look();
    for (let step = 0; step < 100; step += 1) {
      pass(10);
      look();
    }
    expect(looks).toEqual([false, true]);
    expectPlainText(container, text);
    expect(onShown.mock.calls).toEqual([[true]]);
  });

  const difficultLines = [
    ...['words go on', 'word *em* **b**ly', '**open words', 'close**', '`code', 'code`', 'two  '],
    ...[
      '\\*',
      'a &amp; b &lt;c',
      '- item',
      '* star',
      '1. one',
      '1) other',
      '-',
      '- a\n  - b\n\n    c',
    ],
    ...['  - nested', '  two', '- [ ] task', '```', '```js', '~~~', '  ```', '- ```', '> ```'],
    ...['> quote', '> - q', '# head', '---', '===', '| a | b |', '|---|---|', '| 1 word | 2 |'],
    ...[
      '<!-- c',
      '-->',
      '<div>',
      '<b>x y</b>',
      '[l](https://a.example/b?c=d)',
      '![i](https://a.b)',
    ],
    ...['[r]', '[^1]', '[r]: https://b.example', '[^1]: note', 'www.a.example', '😀 e\u0301'],
  ];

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

  function withoutSpans(reply: HTMLElement): string {
    const copy = reply.cloneNode(true) as HTMLElement;
    for (const word of copy.querySelectorAll('.reply-markdown-new')) {
      word.replaceWith(...word.childNodes);
    }
    return copy.innerHTML;
  }

  function expectNoSpanInsideWord(reply: HTMLElement, text: string) {
    for (const word of reply.querySelectorAll('.reply-markdown-new')) {
      const neighbour = word.previousSibling;
      // Both parts of `**bold**ly` can fade together.
      if (neighbour instanceof Element && neighbour.querySelector('.reply-markdown-new')) continue;
      const before = neighbour?.textContent ?? '';
      const joined = before.slice(-1) + (word.textContent ?? '').slice(0, 1);
      expect(joined, JSON.stringify(text)).not.toMatch(/^[\p{L}\p{N}]{2}$/u);
      expect(word.children).toHaveLength(0);
    }
  }

  test('made-up texts cut anywhere look at each step as they do drawn whole', () => {
    const pick = numbersFrom(109);
    let fadingSteps = 0;
    for (let count = 0; count < 50; count += 1) {
      let text = '';
      for (let line = 2 + pick(8); line > 0; line -= 1) {
        text += difficultLines[pick(difficultLines.length)] + '\n'.repeat(1 + pick(2));
      }
      const flown = render(<ReplyMarkdown text="" {...flowing} />);
      const whole = render(<ReplyMarkdown text="" />);
      const compare = () => {
        const shown = vi.mocked(usePacedText).mock.results.at(-1)?.value.shown;
        // The last piece is still written, so its open marks are drawn closed.
        const lastPiece = markdownPieces(shown).at(-1) ?? '';
        const before = shown.slice(0, shown.length - lastPiece.length);
        whole.rerender(<ReplyMarkdown text={before + withMarksClosed(lastPiece)} />);
        expect(withoutSpans(flown.container), JSON.stringify(shown)).toBe(
          whole.container.innerHTML,
        );
        expectNoSpanInsideWord(flown.container, shown);
        if (flown.container.querySelector('.reply-markdown-new')) fadingSteps += 1;
      };
      let length = 0;
      while (length < text.length) {
        length = Math.min(text.length, length + 1 + pick(40));
        flown.rerender(<ReplyMarkdown text={text.slice(0, length)} {...flowing} />);
        for (let step = pick(5); step > 0; step -= 1) {
          vi.mocked(usePacedText).mockClear();
          act(() => vi.advanceTimersByTime(40));
          if (vi.mocked(usePacedText).mock.results.length > 0) compare();
        }
      }
      flown.rerender(<ReplyMarkdown text={text} {...flowing} isArriving={false} />);
      for (let step = 0; step < 25; step += 1) act(() => vi.advanceTimersByTime(40));
      whole.rerender(<ReplyMarkdown text={text} />);
      expect(flown.container.innerHTML, JSON.stringify(text)).toBe(whole.container.innerHTML);
      flown.unmount();
      whole.unmount();
    }
    expect(fadingSteps).toBeGreaterThan(150);
    // About 2 s, and several times that on a busy machine.
  }, 30_000);
});
