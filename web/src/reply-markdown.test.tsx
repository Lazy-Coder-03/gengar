import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ReplyMarkdown } from './reply-markdown.tsx';

// React reports a wrong tree, such as a link inside a link, only on the console.
beforeEach(() => {
  vi.spyOn(console, 'error');
});

afterEach(() => {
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
])('only safe links: %s is a link that opens in a new tab', (address) => {
  renderReply(`[the text](${address})`);
  const link = screen.getByRole('link', { name: 'the text' });
  expect(link.getAttribute('href')).toBe(address);
  expect(link.getAttribute('target')).toBe('_blank');
  expect(link.getAttribute('rel')).toBe('noopener noreferrer');
});

const refusedAddresses = [
  'javascript:alert(1)',
  'JaVaScRiPt:alert(1)',
  '<  javascript:alert(1)>',
  '< https://example.com/>',
  '&#32;javascript:alert(1)',
  'java&#10;script:alert(1)',
  '&#1;javascript:alert(1)',
  'javascript:alert("https://example.com")',
  'javascript&colon;alert(1)',
  'data:text/html,hello',
  'DATA:text/html,hello',
  'vbscript:msgbox(1)',
  'file:///etc/hosts',
  'ircs://example.com/',
  'https:chats/1',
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
