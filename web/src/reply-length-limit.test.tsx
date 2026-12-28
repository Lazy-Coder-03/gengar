import { render } from '@testing-library/react';
import Markdown from 'react-markdown';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { markdownPieces } from './markdown-pieces.ts';
import { Reply, type ReplyChat } from './reply.tsx';
import { ReplyMarkdown } from './reply-markdown.tsx';
import type { ShownMessage } from './types.ts';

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
  const longest = words(5999);
  expect(longest).toHaveLength(5999);
  expectParsed(renderReply(longest), [longest]);

  const two = [words(4241), words(4241)];
  vi.mocked(Markdown).mockClear();
  expectParsed(renderReply(two.join('\n\n')), two);

  vi.mocked(Markdown).mockClear();
  const tooLong = words(6000);
  expect(tooLong).toHaveLength(6000);
  expectNeverParsed(renderReply(tooLong), tooLong);
  const twoTooLong = `${words(4242)}\n\n${words(4242)}`;
  expectNeverParsed(renderReply(twoTooLong), twoTooLong);
});

test('just under and just over the limit for text directly under code', () => {
  const code = codeOf(20_000);
  expect(code).toHaveLength(20_009);
  const longest = `${code}\n${words(1659)}`;
  expectParsed(renderReply(longest), [longest]);

  vi.mocked(Markdown).mockClear();
  const tooLong = `${code}\n${words(1660)}`;
  expectNeverParsed(renderReply(tooLong), tooLong);
});

test('a reply exactly at the limit is formatted', () => {
  // 1,000 characters after 34,993 of code: 1,000 times 35,993, and 7,000 for the piece.
  const text = `\`\`\`\n${'a'.repeat(34_985)}\n\`\`\`\n${words(999)}`;
  expect(text).toHaveLength(35_993);
  expectParsed(renderReply(text), [text]);
});

test('just under and just over the limit for the number of pieces', () => {
  // Thousands of real parses take seconds.
  vi.mocked(Markdown).mockImplementation(({ children }) => <p>{children}</p>);
  const most = Array<string>(5142).fill('a');
  expectParsed(renderReply(most.join('\n\n')), most);

  vi.mocked(Markdown).mockClear();
  const tooMany = Array<string>(5143).fill('a').join('\n\n');
  expectNeverParsed(renderReply(tooMany), tooMany);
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

test('many pieces of one letter are plain text together', () => {
  const text = repeated('a\n\n', 36_000);
  expectNeverParsed(renderReply(text), text);
});

const longCode = `\`\`\`\n${repeated('a\n', 100_000)}\`\`\``;
const slowHeadings = repeated('a\n=\n', 5900);

test.each([
  ['in one piece', `${longCode}\n${slowHeadings}`],
  ['in a reply drawn whole', `${longCode}\n\n${slowHeadings}\n[a]: b`],
])('slow text under long code is plain text, %s', (_, text) => {
  expectNeverParsed(renderReply(text), text);
});

test('the last piece counts as it is handed to the parser', () => {
  const longerWhenClosed = `${'ab '.repeat(1997)}**bolder`;
  expect(longerWhenClosed).toHaveLength(5999);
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

test('code alone stays formatted at any length', () => {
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

  const veryLong = codeOf(200_000);
  expect(renderReply(veryLong).querySelectorAll('pre')).toHaveLength(1);

  // After a blank line the text is a piece of its own.
  vi.mocked(Markdown).mockClear();
  const text = words(5900);
  expectParsed(renderReply(`${closed}\n\n${text}`), [closed, text]);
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

test('an ordinary reply of 100 short paragraphs stays formatted', () => {
  const paragraphs = Array<string>(100).fill(repeated('Water the **leeks** early. ', 120));
  const reply = renderReply(paragraphs.join('\n\n'));
  expect(reply.querySelector('.reply-markdown-note')).toBeNull();
  expect(reply.querySelectorAll('p')).toHaveLength(100);
  expect(reply.querySelectorAll('strong')).toHaveLength(400);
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
      expect(parsedTexts()[0]?.length).toBeLessThan(6000);
      continue;
    }
    expectNeverParsed(container, text);
    if (refusedSteps > 0) expect(markdownPieces).not.toHaveBeenCalled();
    refusedSteps += 1;
  }
  // The twelfth step has 6,000 characters.
  expect(refusedSteps).toBe(29);

  vi.mocked(markdownPieces).mockClear();
  rerender(<ReplyMarkdown text={whole} />);
  expectNeverParsed(container, whole);
  expect(markdownPieces).not.toHaveBeenCalled();

  rerender(<ReplyMarkdown text="short" />);
  expectParsed(container, ['short']);
});

const chat: ReplyChat = {
  messages: [],
  phase: 'idle',
  connectionLost: false,
  commandRead: 'none',
  retryCommandRead() {},
  explanations: {},
  askExplanation() {},
  decisions: {},
  commandNotices: {},
  decide() {},
  readStep: async () => ({ ok: false, failure: { kind: 'no-connection' } }),
};

const emptyReply: ShownMessage = {
  id: '2',
  key: '2',
  role: 'assistant',
  text: '',
  readLength: 0,
  status: 'done',
  error: null,
  files: [],
  toolCalls: [],
  commands: [],
};

/** A reply of these texts with a step after each. */
function replyOf(texts: string[]): ShownMessage {
  let text = '';
  const toolCalls: ShownMessage['toolCalls'] = [];
  for (const [index, part] of texts.entries()) {
    text += part;
    toolCalls.push({
      id: String(index),
      parentToolCallId: null,
      name: 'Read',
      status: 'done',
      textPosition: text.length,
      inputText: '{}',
      isInputCut: false,
      result: null,
      isResultCut: false,
    });
  }
  return { ...emptyReply, text, readLength: text.length, toolCalls };
}

function replyView(message: ShownMessage) {
  return <Reply message={message} chat={chat} onNewChat={() => {}} />;
}

function renderReplyOf(texts: string[]): HTMLElement[] {
  const { container } = render(replyView(replyOf(texts)));
  const parts = [...container.querySelectorAll<HTMLElement>('.reply-markdown')];
  expect(parts).toHaveLength(texts.length);
  return parts;
}

function isPlain(part: HTMLElement) {
  return part.querySelector('.reply-markdown-note') !== null;
}

test('slow parts of a reply add up', () => {
  // The real parser takes most of a second for the first of these texts.
  vi.mocked(Markdown).mockImplementation(({ children }) => <p>{children}</p>);
  const slow = nestedImages(5990);
  const parts = renderReplyOf(Array<string>(8).fill(slow));
  expect(parts.map(isPlain)).toEqual([false, ...Array<boolean>(7).fill(true)]);
  expect(new Set(parsedTexts())).toEqual(new Set([slow]));
  expect(parts[1]?.querySelector('.reply-markdown-plain')?.textContent).toBe(slow);
});

test('the sum of slow parts has the same limit as one part', () => {
  vi.mocked(Markdown).mockImplementation(({ children }) => <p>{children}</p>);
  const half = words(4241);
  expect(renderReplyOf([half, 'Then.', words(4242)]).map(isPlain)).toEqual([false, false, false]);
  expect(renderReplyOf([half, 'Then.', words(4243)]).map(isPlain)).toEqual([false, false, true]);
  // Text after a plain part is formatted when it is no slow one.
  expect(renderReplyOf([half, half, half, 'Then.']).map(isPlain)).toEqual([
    false,
    false,
    true,
    false,
  ]);
});

test('the only text of a running reply counts as it is handed to the parser', () => {
  const text = `${'ab '.repeat(1997)}[a](https://example.com/abcdefgh`;
  const message: ShownMessage = { ...emptyReply, text, readLength: text.length, status: 'running' };
  const { container } = render(replyView(message));
  expect(container.querySelector('.reply-markdown-note')).toBeNull();
  expect(parsedTexts().map((parsed) => parsed?.length)).toEqual([5994]);
});

test('ordinary parts are never counted', () => {
  const list = repeated('- one bed of leeks\n', 700);
  const ordinary = `${repeated('Water the **leeks** and the `mint` early. ', 700)}\n\n${list}`;
  const parts = renderReplyOf(Array<string>(30).fill(ordinary));
  expect(parts.filter(isPlain)).toEqual([]);
  expect(parts.filter((part) => part.querySelector('ul') === null)).toEqual([]);

  vi.mocked(Markdown).mockImplementation(({ children }) => <p>{children}</p>);
  // Just under a quarter of the limit: 2,998 characters squared and 7,000.
  const underQuarter = Array<string>(8).fill(words(2998));
  expect(renderReplyOf(underQuarter).some(isPlain)).toBe(false);
  const overQuarter = Array<string>(5).fill(words(2999));
  expect(renderReplyOf(overQuarter).map(isPlain)).toEqual([false, false, false, true, true]);
});

test('the last text after others counts as it is handed to the parser', () => {
  const text = `Go.${'ab '.repeat(1997)}[a](https://example.com/abcdefgh`;
  const toolCalls = replyOf(['Go.']).toolCalls;
  const message: ShownMessage = { ...emptyReply, text, readLength: text.length, toolCalls };
  const { container } = render(replyView({ ...message, status: 'running' }));
  expect(container.querySelector('.reply-markdown-note')).toBeNull();
});

test('300 ordinary parts of 1,000 characters stay formatted', () => {
  vi.mocked(Markdown).mockImplementation(({ children }) => <p>{children}</p>);
  expect(renderReplyOf(Array<string>(300).fill(words(1000))).some(isPlain)).toBe(false);
});

test('parts under a quarter of the limit add up to twice the limit', () => {
  vi.mocked(Markdown).mockImplementation(({ children }) => <p>{children}</p>);
  // Each is 8,995,004, so eight are under 72,000,000 and nine are over it.
  const parts = renderReplyOf([...Array<string>(9).fill(words(2998)), 'Then.', words(1200)]);
  expect(parts.map(isPlain)).toEqual([...Array<boolean>(8).fill(false), true, false, true]);
  // 1,092 characters are just under a thirtieth of the limit, and 1,093 just over it.
  expect(renderReplyOf(Array<string>(70).fill(words(1092))).some(isPlain)).toBe(false);
  const over = renderReplyOf(Array<string>(70).fill(words(1093))).map(isPlain);
  expect(over.indexOf(true)).toBe(59);
});

test('the cells of tables add up with the rest', () => {
  vi.mocked(Markdown).mockImplementation(({ children }) => <p>{children}</p>);
  const table = `${'|a'.repeat(50)}|\n${'|-'.repeat(50)}|\n${'|\n'.repeat(97)}`;
  const plain = renderReplyOf(Array<string>(40).fill(table)).map(isPlain);
  const first = plain.indexOf(true);
  expect(first).toBeGreaterThanOrEqual(20);
  expect(plain.slice(first)).not.toContain(false);
  // An ordinary table is not counted.
  const small = `| Bed | Plant |\n|---|---|\n${'| north | leeks |\n'.repeat(20)}`;
  expect(renderReplyOf(Array<string>(300).fill(small)).some(isPlain)).toBe(false);
});

test('in a growing reply no part changes its look but the last, which turns plain once', () => {
  vi.mocked(Markdown).mockImplementation(({ children }) => <p>{children}</p>);
  const texts = [words(4241), 'Then.', words(4600)];
  const whole = replyOf(texts);
  const start = whole.toolCalls[1]?.textPosition ?? 0;
  const show = (text: string, toolCalls = whole.toolCalls.slice(0, 2)) =>
    replyView({ ...whole, text, readLength: text.length, toolCalls, status: 'running' });
  const { container, rerender } = render(show(whole.text.slice(0, start)));
  const looks: string[] = [];
  for (let end = start + 100; end <= whole.text.length; end += 100) {
    rerender(show(whole.text.slice(0, end)));
    const parts = [...container.querySelectorAll<HTMLElement>('.reply-markdown')];
    looks.push(parts.map((part) => (isPlain(part) ? 'p' : 'f')).join(''));
  }
  expect([...new Set(looks)]).toEqual(['fff', 'ffp']);
  // A step known late cuts the plain part, and what is left of it keeps its look.
  const late = { ...whole.toolCalls[0], id: '9', textPosition: start + 2000 };
  rerender(show(whole.text, [...whole.toolCalls.slice(0, 2), late as (typeof whole.toolCalls)[0]]));
  const parts = [...container.querySelectorAll<HTMLElement>('.reply-markdown')];
  expect(parts.map(isPlain)).toEqual([false, false, true, false]);
});

test('the work of a text is worked out once while others arrive', () => {
  vi.mocked(Markdown).mockImplementation(({ children }) => <p>{children}</p>);
  const whole = replyOf(['One bed.', 'Two beds.', 'Three beds.']);
  const show = (text: string) => replyView({ ...whole, text, readLength: text.length });
  const { rerender } = render(show(whole.text));
  vi.mocked(markdownPieces).mockClear();
  rerender(show(`${whole.text}And`));
  rerender(show(`${whole.text}And more`));
  const cut = new Set(vi.mocked(markdownPieces).mock.calls.map(([text]) => text));
  expect(cut).toEqual(new Set(['And', 'And more']));
});

test('a part that turned plain stays plain when more of it takes less work', () => {
  vi.mocked(Markdown).mockImplementation(({ children }) => <p>{children}</p>);
  // A line that may begin a list item belongs to the list, and is a piece of its own once it does not.
  const texts = [words(4241), `- ${words(4238)}\n\n-`];
  const { container, rerender } = render(replyView(replyOf(texts)));
  const looks = () => [...container.querySelectorAll<HTMLElement>('.reply-markdown')].map(isPlain);
  expect(looks()).toEqual([false, true]);
  const longer = replyOf([texts[0] ?? '', `${texts[1]}x`]);
  rerender(replyView(longer));
  expect(looks()).toEqual([false, true]);
  // Read whole, the same text is under the limit.
  expect(renderReplyOf([texts[0] ?? '', `${texts[1]}x`]).map(isPlain)).toEqual([false, false]);
});

test('lines that only look like a wide table do not make a text plain', () => {
  vi.mocked(Markdown).mockImplementation(({ children }) => <p>{children}</p>);
  const text = `${'a\n'.repeat(700)}${'|'.repeat(200)}-`;
  expect(renderReplyOf([text, 'Then.']).map(isPlain)).toEqual([false, false]);
});
