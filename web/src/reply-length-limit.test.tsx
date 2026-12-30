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

/** Its text may be drawn in pieces. */
function expectPlain(reply: HTMLElement, text: string) {
  expect(reply.querySelector('.reply-markdown-note')).not.toBeNull();
  expect(reply.querySelector('.reply-markdown-plain')?.textContent).toBe(text);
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

/** A text of this length in which every second character is a mark. */
function dotted(length: number): string {
  return 'a.'.repeat(length / 2 + 1).slice(0, length);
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
  // Exactly 12,000,000: 2,390 marks times 4,780, 120 for each character, and 2,200 for the piece.
  const longest = dotted(4780);
  expectParsed(renderReply(longest), [longest]);

  const two = [dotted(3345), dotted(3345)];
  vi.mocked(Markdown).mockClear();
  expectParsed(renderReply(two.join('\n\n')), two);

  vi.mocked(Markdown).mockClear();
  const tooLong = dotted(4781);
  expectNeverParsed(renderReply(tooLong), tooLong);
  const twoTooLong = `${dotted(3346)}\n\n${dotted(3346)}`;
  expectNeverParsed(renderReply(twoTooLong), twoTooLong);
});

test('just under and just over the limit for words without marks', () => {
  vi.mocked(Markdown).mockImplementation(({ children }) => <p>{children}</p>);
  const longest = words(99_981);
  expect(longest).toHaveLength(99_981);
  expectParsed(renderReply(longest), [longest]);

  vi.mocked(Markdown).mockClear();
  const tooLong = words(99_982);
  expectNeverParsed(renderReply(tooLong), tooLong);
});

test('letters of any script, their signs and digits are no marks', () => {
  vi.mocked(Markdown).mockImplementation(({ children }) => <p>{children}</p>);
  const text = repeated('বাগানে ৩টি गाजर é 12 ', 7000);
  expectParsed(renderReply(text), [text]);
});

test('just under and just over the limit for text directly under code', () => {
  const code = codeOf(20_000);
  expect(code).toHaveLength(20_009);
  const longest = `${code}\n${dotted(1121)}`;
  expectParsed(renderReply(longest), [longest]);

  vi.mocked(Markdown).mockClear();
  const tooLong = `${code}\n${dotted(1122)}`;
  expectNeverParsed(renderReply(tooLong), tooLong);
});

test('just under and just over the limit for the number of pieces', () => {
  // Thousands of real parses take seconds.
  vi.mocked(Markdown).mockImplementation(({ children }) => <p>{children}</p>);
  const most = Array<string>(5172).fill('a');
  expectParsed(renderReply(most.join('\n\n')), most);

  vi.mocked(Markdown).mockClear();
  const tooMany = Array<string>(5173).fill('a').join('\n\n');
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

// The parser's time for these grows with the cube of their length.
test.each([
  ['closing brackets', ']'.repeat(3500)],
  ['closing brackets with marks', repeated(']*!`', 4000)],
])('a short text made to be slow is plain text: %s', (_, text) => {
  expectNeverParsed(renderReply(text), text);
});

test.each([
  ['a ', 6800],
  ['Water the leeks early, and the mint. ', 25_000],
  ['a ', 99_000],
  ['water the leeks early ', 99_000],
])('an open bracket before many words is plain text: %j, %i', (unit, length) => {
  for (const bracket of ['[', '![', '*[']) {
    const text = `${bracket}${repeated(unit, length)}`;
    expectNeverParsed(renderReply(text), text);
  }
});

test('an open bracket counts the words up to the next blank line', () => {
  const part = `See [the plan] first. ${repeated('Water the leeks early ', 6000)}`.trim();
  const text = Array<string>(5).fill(part).join('\n\n');
  expectParsed(renderReply(text), Array<string>(5).fill(part));
  // In a list the parts are one piece, and still blocks of their own.
  const list = Array<string>(5).fill(`- ${part}`).join('\n\n');
  vi.mocked(Markdown).mockClear();
  expectParsed(renderReply(list), [list]);
});

const bengali = (length: number) => repeated('গাছে জল দিই ', length).trim();

test.each([
  ['one paragraph', bengali(12_000)],
  ['lines of a list that ends no paragraph', `a\n${repeated(`2. ${bengali(1500)}\n`, 12_000)}`],
  ['a line that ends like a table', `${bengali(6000)} -\n${bengali(6000)}`],
  ['lines with a mark that starts no list', repeated(`${bengali(1500)}\n     - `, 12_000)],
  ['raw HTML', repeated(`<p>${bengali(1500)}\n`, 12_000)],
  ['code', `\`\`\`\n${repeated('- গাছ\n', 12_000)}\`\`\``],
])('a long block in letters of another font is plain: %s', (_, text) => {
  vi.mocked(console.error).mockImplementation(() => {});
  expectPlain(renderReply(text), text);
  expect(console.error).toHaveBeenCalled();
  vi.mocked(console.error).mockClear();
});

test('a reply with too long a block stays plain while it grows, and is not parsed again', () => {
  vi.mocked(console.error).mockImplementation(() => {});
  const text = bengali(12_000);
  const { container, rerender } = render(<ReplyMarkdown text={text} isArriving />);
  expectPlain(container, text);
  vi.mocked(Markdown).mockClear();
  rerender(<ReplyMarkdown text={`${text}\n\nDone.`} isArriving />);
  expectPlain(container, `${text}\n\nDone.`);
  expect(Markdown).not.toHaveBeenCalled();
  rerender(<ReplyMarkdown text="Another reply." />);
  expect(container.querySelector('.reply-markdown-note')).toBeNull();
  vi.mocked(console.error).mockClear();
});

test.each([
  ['paragraphs', Array<string>(8).fill(bengali(3000)).join('\n\n')],
  ['a list', repeated(`- ${bengali(700)}\n`, 16_000)],
  ['raw HTML in a list', repeated(`- <p>${bengali(3000)}\n`, 16_000)],
  ['blocks of code', repeated(`\`\`\`\n${bengali(3000)}\n\`\`\`\n`, 16_000)],
  [
    'a table',
    `| a | b |\n|---|---|\n${repeated(`| ${bengali(120)} | ${bengali(120)} |\n`, 11_000)}`,
  ],
])('a long reply in Bengali keeps its look: %s', (_, text) => {
  expect(renderReply(text).querySelector('.reply-markdown-note')).toBeNull();
});

test('tabs are marks', () => {
  const text = `[${repeated('a\t', 6000)}`;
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
  const longerWhenClosed = `${dotted(4771)} **bolder`;
  expectNeverParsed(renderReply(longerWhenClosed, true), longerWhenClosed);
  expectParsed(renderReply(longerWhenClosed), [longerWhenClosed]);

  vi.mocked(Markdown).mockClear();
  const shorterWhenClosed = `${dotted(4760)} [a](https://example.com/abcdefgh`;
  expectNeverParsed(renderReply(shorterWhenClosed), shorterWhenClosed);
  const reply = renderReply(shorterWhenClosed, true);
  expect(reply.querySelector('.reply-markdown-note')).toBeNull();
  expect(parsedTexts().map((text) => text?.length)).toEqual([4764]);
});

test('a reply drawn whole counts as one piece', () => {
  const address = '[1]: https://example.com';
  const paragraphs = (length: number) => `${words(98)}\n\n`.repeat(length / 100);
  const withAddress = (length: number) => {
    const start = `${address}\n\n${paragraphs(2000)}`;
    return start + dotted(length - start.length);
  };
  const withCarriageReturn = (length: number) => {
    const start = `one\r\n\r\n${paragraphs(2000)}`;
    return start + dotted(length - start.length);
  };
  for (const textOf of [withAddress, withCarriageReturn]) {
    vi.mocked(Markdown).mockClear();
    const short = textOf(5800);
    expect(short).toHaveLength(5800);
    expectParsed(renderReply(short), [short]);
    vi.mocked(Markdown).mockClear();
    const long = textOf(5820);
    expect(long).toHaveLength(5820);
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

test('a long numbered list with its marks stays formatted', () => {
  const step =
    'Now open the **shed**, take the `hoe` and see [the plan](https://garden.example/plan). ';
  const items = Array.from({ length: 34 }, (_, index) => `${index + 1}. ${step.repeat(2)}`);
  const text = items.join('\n\n');
  expect(text.length).toBeGreaterThan(6_000);
  const reply = renderReply(text);
  expect(reply.querySelector('.reply-markdown-note')).toBeNull();
  expect(reply.querySelectorAll('ol > li')).toHaveLength(34);
});

test('a long table of sentences stays formatted', () => {
  const row = `| 2026-12-24 | ${words(120)} | ${words(280)} |\n`;
  const text = `| Date | Decision | Reason |\n|---|---|---|\n${row.repeat(40)}`;
  expect(text.length).toBeGreaterThan(16_000);
  const reply = renderReply(text);
  expect(reply.querySelector('.reply-markdown-note')).toBeNull();
  expect(reply.querySelectorAll('tr')).toHaveLength(41);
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
      expect(parsedTexts()[0]?.length).toBeLessThan(5000);
      continue;
    }
    expectNeverParsed(container, text);
    if (refusedSteps > 0) expect(markdownPieces).not.toHaveBeenCalled();
    refusedSteps += 1;
  }
  // The tenth step has 5,000 characters.
  expect(refusedSteps).toBe(31);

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
  const slow = nestedImages(3400);
  const parts = renderReplyOf(Array<string>(8).fill(slow));
  expect(parts.map(isPlain)).toEqual([false, ...Array<boolean>(7).fill(true)]);
  expect(new Set(parsedTexts())).toEqual(new Set([slow]));
  expect(parts[1]?.querySelector('.reply-markdown-plain')?.textContent).toBe(slow);
});

test('the sum of slow parts has the same limit as one part', () => {
  vi.mocked(Markdown).mockImplementation(({ children }) => <p>{children}</p>);
  const half = dotted(3345);
  expect(renderReplyOf([half, 'Then.', dotted(3347)]).map(isPlain)).toEqual([false, false, false]);
  expect(renderReplyOf([half, 'Then.', dotted(3348)]).map(isPlain)).toEqual([false, false, true]);
  // Text after a plain part is formatted when it is no slow one.
  expect(renderReplyOf([half, half, half, 'Then.']).map(isPlain)).toEqual([
    false,
    false,
    true,
    false,
  ]);
});

test('the only text of a running reply counts as it is handed to the parser', () => {
  const text = `${dotted(4760)} [a](https://example.com/abcdefgh`;
  const message: ShownMessage = { ...emptyReply, text, readLength: text.length, status: 'running' };
  const { container } = render(replyView(message));
  expect(container.querySelector('.reply-markdown-note')).toBeNull();
  expect(parsedTexts().map((parsed) => parsed?.length)).toEqual([4764]);
});

test('ordinary parts are never counted', () => {
  const list = repeated('- one bed of leeks\n', 700);
  const ordinary = `${repeated('Water the **leeks** and the `mint` early. ', 700)}\n\n${list}`;
  const parts = renderReplyOf(Array<string>(30).fill(ordinary));
  expect(parts.filter(isPlain)).toEqual([]);
  expect(parts.filter((part) => part.querySelector('ul') === null)).toEqual([]);

  vi.mocked(Markdown).mockImplementation(({ children }) => <p>{children}</p>);
  // Just under a quarter of the limit: 2,331 characters come to 2,997,535.
  const underQuarter = Array<string>(8).fill(dotted(2331));
  expect(renderReplyOf(underQuarter).some(isPlain)).toBe(false);
  const overQuarter = Array<string>(5).fill(dotted(2332));
  expect(renderReplyOf(overQuarter).map(isPlain)).toEqual([false, false, false, true, true]);
});

test('the last text after others counts as it is handed to the parser', () => {
  const text = `Go.${dotted(4760)} [a](https://example.com/abcdefgh`;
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
  // Each is 2,997,535, so eight are under 24,000,000 and nine are over it.
  const parts = renderReplyOf([...Array<string>(9).fill(dotted(2331)), 'Then.', dotted(1200)]);
  expect(parts.map(isPlain)).toEqual([...Array<boolean>(8).fill(false), true, false, true]);
  // 780 characters are exactly a thirtieth of the limit, and 781 are over it.
  expect(renderReplyOf(Array<string>(70).fill(dotted(780))).some(isPlain)).toBe(false);
  const over = renderReplyOf(Array<string>(70).fill(dotted(781))).map(isPlain);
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
  const texts = [dotted(3345), 'Then.', dotted(3600)];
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
  const texts = [dotted(3345), `- ${dotted(3342)}\n\n-`];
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
