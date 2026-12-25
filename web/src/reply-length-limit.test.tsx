import { render } from '@testing-library/react';
import Markdown from 'react-markdown';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { markdownPieces } from './markdown-pieces.ts';
import { ReplyMarkdown } from './reply-markdown.tsx';

// The calls tell which texts reached the parser.
vi.mock('react-markdown', async (importOriginal) => {
  const original = await importOriginal<typeof import('react-markdown')>();
  return { default: vi.fn(original.default) };
});

vi.mock('./markdown-pieces.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./markdown-pieces.ts')>();
  return { ...original, markdownPieces: vi.fn(original.markdownPieces) };
});

// On a slow machine a drawing waits for the one before, and each test looks at every drawing.
vi.mock('./use-paced-text.ts', () => ({
  usePacedText: (text: string) => ({ shown: text, newFrom: [] }),
}));

beforeEach(() => {
  vi.mocked(Markdown).mockReset();
  vi.mocked(markdownPieces).mockClear();
  vi.spyOn(console, 'error');
});

afterEach(() => {
  expect(console.error).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

function renderReply(text: string, isArriving = false): HTMLElement {
  return render(<ReplyMarkdown text={text} isArriving={isArriving} />).container;
}

function expectPlainText(reply: HTMLElement, text: string) {
  const box = reply.querySelector('.reply-markdown');
  expect(box?.children).toHaveLength(2);
  expect(box?.firstElementChild?.textContent).toBe(
    'This reply is too long or too complex to format, so it is shown as plain text.',
  );
  expect(box?.lastElementChild?.children).toHaveLength(0);
  expect(box?.lastElementChild?.textContent).toBe(text);
}

function expectNeverParsed(reply: HTMLElement, text: string) {
  expectPlainText(reply, text);
  expect(Markdown).not.toHaveBeenCalled();
}

function parsedTexts() {
  return vi.mocked(Markdown).mock.calls.map(([props]) => props.children);
}

function expectParsed(reply: HTMLElement, texts: string[]) {
  expect(reply.querySelector('.reply-markdown-note')).toBeNull();
  expect(parsedTexts()).toEqual(texts);
}

function repeated(unit: string, length: number): string {
  return unit.repeat(Math.floor(length / unit.length));
}

/** Words of exactly this length, without a blank at the end. */
function words(length: number): string {
  return `${'leek '.repeat(length / 5 + 1).slice(0, length - 1)}s`;
}

function codeOf(length: number): string {
  return `\`\`\`ts\n${repeated('const a = b(c);\n', length)}\`\`\``;
}

function nestedImages(length: number): string {
  const depth = Math.floor(length / 6);
  return `${'!['.repeat(depth)}a${'](b)'.repeat(depth)}`;
}

function nestedEmphasis(length: number): string {
  const depth = Math.floor(length / 6);
  return `${'*a '.repeat(depth)}a${' a*'.repeat(depth)}`;
}

test('just under and just over the limit', () => {
  const longest = words(6000);
  expect(longest).toHaveLength(6000);
  expectParsed(renderReply(longest), [longest]);

  const two = [words(4242), words(4242)];
  vi.mocked(Markdown).mockClear();
  expectParsed(renderReply(two.join('\n\n')), two);

  vi.mocked(Markdown).mockClear();
  const tooLong = words(6001);
  expect(tooLong).toHaveLength(6001);
  expectNeverParsed(renderReply(tooLong), tooLong);
  const twoTooLong = `${words(4243)}\n\n${words(4243)}`;
  expectNeverParsed(renderReply(twoTooLong), twoTooLong);
});

const slowPatterns: [string, (length: number) => string][] = [
  ['nested images', nestedImages],
  ['nested emphasis', nestedEmphasis],
  ['a web address with signs', (length) => `www.a.b${repeated('&a;', length - 8)}x`],
  ['*a_', (length) => repeated('*a_', length)],
  ['~a', (length) => repeated('~a', length)],
  ['underlined headings', (length) => repeated('a\n=\n', length)],
  ['**a', (length) => repeated('**a', length)],
  ['***a', (length) => repeated('***a', length)],
  ['numbered lists', (length) => repeated('1)\n', length)],
  ['[a][', (length) => repeated('[a][', length)],
];
const slowReplies = slowPatterns.flatMap(([name, textOf]) => [
  { name, length: 10_000, textOf },
  { name, length: 20_000, textOf },
]);

test.each(slowReplies)('a reply made to be slow is plain text: $name, $length', (slow) => {
  const text = slow.textOf(slow.length);
  expect(text.length).toBeGreaterThan(slow.length - 10);
  expectNeverParsed(renderReply(text), text);
});

test('many slow pieces are plain text together', () => {
  const text = Array<string>(41).fill(nestedImages(990)).join('\n\n');
  expect(text.length).toBeGreaterThan(40_000);
  expectNeverParsed(renderReply(text), text);
});

test('the last piece counts as it is handed to the parser', () => {
  const longerWhenClosed = `${'ab '.repeat(1998)}**bold`;
  expect(longerWhenClosed).toHaveLength(6000);
  expectNeverParsed(renderReply(longerWhenClosed, true), longerWhenClosed);
  expectParsed(renderReply(longerWhenClosed), [longerWhenClosed]);

  vi.mocked(Markdown).mockClear();
  const shorterWhenClosed = `${'ab '.repeat(1997)}[a](https://example.com/abcdefgh`;
  expect(shorterWhenClosed).toHaveLength(6023);
  const reply = renderReply(shorterWhenClosed, true);
  expect(reply.querySelector('.reply-markdown-note')).toBeNull();
  expect(parsedTexts().map((text) => text?.length)).toEqual([5994]);
});

test('a reply drawn whole counts as one piece', () => {
  const address = '[1]: https://example.com';
  const paragraphs = (length: number) => `${words(98)}\n\n`.repeat(length / 100);
  const withAddress = (length: number) => {
    const start = `${address}\n\n${paragraphs(5900)}`;
    return start + words(length - start.length);
  };
  const withCarriageReturn = (length: number) => {
    const start = `one\r\n\r\n${paragraphs(5900)}`;
    return start + words(length - start.length);
  };
  for (const textOf of [withAddress, withCarriageReturn]) {
    vi.mocked(Markdown).mockClear();
    const short = textOf(5990);
    expect(short).toHaveLength(5990);
    expectParsed(renderReply(short), [short]);
    vi.mocked(Markdown).mockClear();
    const long = textOf(6010);
    expect(long).toHaveLength(6010);
    expectNeverParsed(renderReply(long), long);
  }

  const codeFirst = `${codeOf(20_000)}\n\nSee [the guide][1].\n\n${address}`;
  expectParsed(renderReply(codeFirst), [codeFirst]);
});

test('code at the start of a piece does not count', () => {
  const closed = codeOf(20_000);
  const open = closed.slice(0, -4);
  for (const text of [closed, open]) {
    const reply = renderReply(text);
    expect(reply.querySelectorAll('pre')).toHaveLength(1);
    expect(reply.querySelector('.reply-markdown-note')).toBeNull();
  }

  const { container, rerender } = render(<ReplyMarkdown text="" isArriving />);
  for (let step = 1; step <= 10; step += 1) {
    const text = closed.slice(0, Math.ceil((closed.length * step) / 10));
    rerender(<ReplyMarkdown text={text} isArriving />);
    expect(container.querySelectorAll('pre')).toHaveLength(1);
    expect(container.querySelector('.reply-markdown-note')).toBeNull();
  }

  vi.mocked(Markdown).mockClear();
  const shortEnd = `${closed}\n${words(5990)}`;
  expectParsed(renderReply(shortEnd), [shortEnd]);
  vi.mocked(Markdown).mockClear();
  const longEnd = `${closed}\n${words(6001)}`;
  expectNeverParsed(renderReply(longEnd), longEnd);
});

test('an ordinary long reply stays formatted', () => {
  const text = [
    '# Plans for the garden',
    ...Array<string>(8).fill(repeated('Water the **leeks** and the `mint` early. ', 700)),
    repeated('- one bed of leeks\n', 1500),
    `| Bed | Plant |\n|---|---|\n${repeated('| north | leeks and mint |\n', 1500)}`,
    codeOf(1500),
  ].join('\n\n');
  expect(text.length).toBeGreaterThan(9900);
  const reply = renderReply(text);
  expect(reply.querySelector('.reply-markdown-note')).toBeNull();
  for (const element of ['h3', 'ul', 'table', 'pre']) {
    expect(reply.querySelectorAll(element)).toHaveLength(1);
  }
});

test('a refused reply stays plain while it grows', () => {
  // The real parser takes seconds for this text.
  vi.mocked(Markdown).mockImplementation(({ children }) => <p>{children}</p>);
  const whole = '*a_ '.repeat(5000);
  const { container, rerender } = render(<ReplyMarkdown text="" isArriving />);
  let refusedSteps = 0;
  for (let step = 1; step <= 40; step += 1) {
    vi.mocked(Markdown).mockClear();
    vi.mocked(markdownPieces).mockClear();
    const text = whole.slice(0, step * 500);
    rerender(<ReplyMarkdown text={text} isArriving />);
    if (container.querySelector('.reply-markdown-note') === null) {
      expect(refusedSteps).toBe(0);
      expect(parsedTexts()).toHaveLength(1);
      expect(parsedTexts()[0]?.length).toBeLessThanOrEqual(6000);
      continue;
    }
    expectNeverParsed(container, text);
    if (refusedSteps > 0) expect(markdownPieces).not.toHaveBeenCalled();
    refusedSteps += 1;
  }
  // The twelfth step is as long as the limit, and the next one passes it.
  expect(refusedSteps).toBe(28);

  vi.mocked(markdownPieces).mockClear();
  rerender(<ReplyMarkdown text={whole} />);
  expectNeverParsed(container, whole);
  expect(markdownPieces).not.toHaveBeenCalled();

  rerender(<ReplyMarkdown text="short" />);
  expectParsed(container, ['short']);
});
