import { act, fireEvent, render, screen } from '@testing-library/react';
import { type ComponentProps, StrictMode } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { loopStep, madeAnswer } from './loop-line-test-answers.ts';
import { reminderStep, setAnswer } from './reminder-line-test-answers.ts';
import { Reply, type ReplyChat, type StepExplaining } from './reply.tsx';
import type { Command, MemorySave, ShownMessage, ToolCall } from './types.ts';

const markdown = vi.hoisted(() => ({ parsed: [] as string[] }));

// Counts what is parsed, and parses it all the same.
vi.mock('react-markdown', async (importOriginal) => {
  const original = await importOriginal<typeof import('react-markdown')>();
  function CountedMarkdown(props: Parameters<typeof original.default>[0]) {
    markdown.parsed.push(props.children ?? '');
    return original.default(props);
  }
  return { ...original, default: CountedMarkdown };
});

const { withCodes } = vi.hoisted(() => ({ withCodes: vi.fn<(text: string) => string>() }));

// Tells which texts are drawn, and draws them all the same.
vi.mock('./shown-characters.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./shown-characters.ts')>();
  withCodes.mockImplementation(original.withCodes);
  return { ...original, withCodes };
});

const decide = vi.fn<ReplyChat['decide']>();
const askExplanation = vi.fn<ReplyChat['askExplanation']>();
const retryCommandRead = vi.fn<ReplyChat['retryCommandRead']>();
const readStep = vi.fn<ReplyChat['readStep']>();
const openStepExplanation = vi.fn<StepExplaining['openStepExplanation']>();
const askStepExplanation = vi.fn<StepExplaining['askStepExplanation']>();
const explanations = { stepExplanations: {}, openStepExplanation, askStepExplanation };
const focus = vi.spyOn(HTMLElement.prototype, 'focus');

const ROW_HEIGHT = 20;

// jsdom has no layout: each line of a command is one row, and a box shows as many as it is given.
function heightOf(element: HTMLElement) {
  const lines = element.querySelectorAll('.command-box-line').length;
  const mostLines = Number(element.dataset.mostLines ?? lines);
  return Math.min(lines, mostLines) * ROW_HEIGHT;
}

beforeEach(() => {
  decide.mockReset();
  askExplanation.mockReset();
  retryCommandRead.mockReset();
  readStep.mockReset();
  openStepExplanation.mockReset();
  askStepExplanation.mockReset();
  focus.mockClear();
  markdown.parsed = [];
  vi.useFakeTimers();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
  rects.mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, 358, heightOf(this));
  });
  HTMLElement.prototype.scrollIntoView = () => {};
  return () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    rects.mockRestore();
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  };
});

function step(id: string, textPosition: number, status = 'failed'): ToolCall {
  return {
    id,
    parentToolCallId: null,
    name: 'Bash',
    status,
    textPosition,
    inputText: '{"command":"rm old.txt"}',
    isInputCut: false,
    result: null,
    isResultCut: false,
  };
}

function command(id: string, changes: Partial<Command> = {}): Command {
  return {
    id,
    replyId: '2',
    askedByToolCallId: null,
    command: `rm old-${id}.txt`,
    timeout: null,
    status: 'waiting',
    isSudo: false,
    protectedService: null,
    waitsBecause: 'delete',
    warning: null,
    cannotRunMessage: null,
    canAlwaysAllow: true,
    isAlwaysAllowed: false,
    explanation: 'It deletes a file.',
    usedByToolCallId: null,
    createdAt: '2026-01-05T09:30:00.000Z',
    decidedAt: null,
    ...changes,
  };
}

function reply(text: string, changes: Partial<ShownMessage> = {}): ShownMessage {
  return {
    id: '2',
    key: '2',
    readLength: text.length,
    role: 'assistant',
    text,
    status: 'done',
    error: null,
    files: [],
    toolCalls: [],
    commands: [],
    ...changes,
  };
}

const BEFORE = 'I remove it.';
const AFTER = 'Tell me.';

/** A reply with one command, asked for between two texts. */
function replyWith(changes: Partial<Command> = {}, id = '5') {
  return reply(`${BEFORE}${AFTER}`, {
    toolCalls: [step('4', BEFORE.length)],
    commands: [command(id, { askedByToolCallId: '4', ...changes })],
  });
}

function chatWith(messages: ShownMessage[], changes: Partial<ReplyChat> = {}): ReplyChat {
  return {
    messages,
    phase: 'idle',
    connectionLost: false,
    commandRead: 'none',
    retryCommandRead,
    explanations: {},
    askExplanation,
    decisions: {},
    commandNotices: {},
    decide,
    readStep,
    ...changes,
  };
}

/** Every reply of the chat, as the list of the page holds them. */
function page(messages: ShownMessage[], changes: Partial<ReplyChat> = {}) {
  const chat = chatWith(messages, changes);
  return (
    <StrictMode>
      <div className="message-list" tabIndex={-1}>
        {messages.map((message) => (
          <article key={message.key}>
            <Reply message={message} chat={chat} explanations={explanations} onNewChat={() => {}} />
          </article>
        ))}
      </div>
    </StrictMode>
  );
}

/** What stands in the first reply, in order: a text as it is, a card by its heading, lines by their words. */
function shownParts() {
  const parts = [...(document.querySelector('article')?.children ?? [])];
  return parts.map((part) => {
    if (part.matches('.reply-steps')) return wordsOfLines(part).join('');
    return part.querySelector('.reply-card h3')?.textContent ?? part.textContent;
  });
}

/** The words of the lines and rows, without their Show. */
function wordsOfLines(part: ParentNode = document) {
  return [...part.querySelectorAll('.step-line-words')].map(({ textContent }) => textContent);
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

function isReady(element: HTMLElement) {
  return element.getAttribute('aria-disabled') === 'false';
}

function wait(milliseconds: number) {
  act(() => vi.advanceTimersByTime(milliseconds));
}

/** Each drawing asks for the next one. */
function letWordsFlow() {
  for (let drawings = 0; drawings < 40; drawings += 1) wait(40);
}

function tap(element: Element) {
  fireEvent.pointerDown(element);
  fireEvent.pointerUp(element);
  fireEvent.click(element, { detail: 1 });
}

const ASKS = 'Gengar wants to run a command';

test('a reply without steps is drawn as before', () => {
  render(page([reply('First.\n\nThen.', { status: 'stopped' })]));
  const parts = [...(document.querySelector('article')?.children ?? [])];
  expect(parts.map(({ className }) => className)).toEqual(['reply-markdown', 'messages-status']);
  expect(shownParts()).toEqual(['First.\nThen.', 'Stopped']);
});

test('lines stand between the text before and after them', () => {
  const toolCalls = [step('4', 6), { ...step('5', 8, 'done'), name: 'Read' }, step('6', 13)];
  render(page([reply('First.\n\nThen.', { status: 'stopped', toolCalls })]));
  expect(shownParts()).toEqual([
    'First.',
    'A command failedRead a file',
    'Then.',
    'A command failed',
    'Stopped',
  ]);
  const [run] = document.querySelectorAll('.reply-steps');
  expect(wordsOfLines(run)).toEqual(['A command failed', 'Read a file']);
});

test('the step that ran an allowed command says so', () => {
  const later = (status: string) => {
    const toolCalls = [step('7', 0, 'done'), step('8', 0, 'done')];
    const first = replyWith({ status, usedByToolCallId: '8' });
    return [first, reply('', { id: '9', key: '9', toolCalls })];
  };
  const { rerender } = render(page(later('used')));
  expect(wordsOfLines()).toEqual(['Ran a command', 'Ran the command you allowed']);
  rerender(page(later('always_allowed')));
  expect(wordsOfLines()).toEqual(['A command failed', 'Ran 2\u00A0commands']);
});

test('it says so also in the row of a whole run', () => {
  const names = ['Bash', 'Read', 'Bash', 'Read', 'Bash'];
  const toolCalls = names.map((name, at) => otherStep(String(at + 10), name));
  const first = replyWith({ status: 'used', usedByToolCallId: '12' });
  render(page([first, reply('', { id: '9', key: '9', toolCalls })]));
  fireEvent.click(button('5\u00A0steps'));
  expect(wordsOfLines()).toEqual([
    '5\u00A0steps',
    'Ran a command',
    'Read a file',
    'Ran the command you allowed',
    'Read a file',
    'Ran a command',
  ]);
});

test('the line of a subagent counts the steps of that subagent', () => {
  const subagent = { ...step('4', 0, 'running'), name: 'Agent' };
  const under = ['5', '6'].map((id) => ({ ...step(id, 0, 'done'), parentToolCallId: '4' }));
  const deeper = { ...step('7', 0, 'done'), parentToolCallId: '5' };
  const toolCalls = [subagent, ...under, deeper];
  render(page([reply('', { status: 'running', toolCalls })], { phase: 'running' }));
  expect(shownParts()[0]).toBe('A subagent is working, 2\u00A0steps so far');
});

function running(text: string, toolCalls: ToolCall[], changes: Partial<ShownMessage> = {}) {
  return reply(text, { status: 'running', toolCalls, ...changes });
}

function commandStep(id: string, command: string, status = 'running'): ToolCall {
  return { ...step(id, 6, status), inputText: JSON.stringify({ command }) };
}

test('the live row names the newest step', () => {
  const row = () => document.querySelector('.messages-live-row');
  const first = commandStep('4', 'ls notes');
  const { rerender } = render(page([running('First.', [first])], { phase: 'running' }));
  expect(shownParts()).toEqual(['First.', 'Working on a command', 'ls notes']);
  const subject = row()?.querySelector('.messages-live-subject');
  expect(subject?.getAttribute('dir')).toBe('ltr');
  expect(subject?.getAttribute('translate')).toBe('no');

  const second = commandStep('5', '<b>wc</b> notes');
  rerender(page([running('First.', [first, second])], { phase: 'running' }));
  expect(row()?.textContent).toBe('<b>wc</b> notes');
  // The older one still runs when the newer one has ended.
  rerender(page([running('First.', [first, { ...second, status: 'done' }])], { phase: 'running' }));
  expect(row()?.textContent).toBe('ls notes');

  // A step under a subagent is newer than the subagent's own.
  const under = { ...commandStep('6', 'cat leeks.md'), parentToolCallId: '5' };
  rerender(
    page([running('First.', [first, { ...second, name: 'Agent' }, under])], { phase: 'running' }),
  );
  expect(row()?.textContent).toBe('cat leeks.md');
});

test('the live row does not name a step whose details are open', () => {
  const steps = [commandStep('4', 'ls notes', 'done'), commandStep('5', 'wc notes')];
  const { unmount } = render(page([running('First.', steps)], { phase: 'running' }));
  const row = () => shownParts().at(-1);
  const line = button('2\u00A0commands: 1\u00A0done, 1\u00A0running');
  fireEvent.click(line);
  expect(row()).toBe('wc notes');
  fireEvent.click(screen.getByRole('button', { name: /^wc notes/ }));
  expect(row()).toBe('Working');
  // Its details are out of sight with the line.
  fireEvent.click(line);
  expect(row()).toBe('wc notes');
  unmount();
  // Under a subagent, it is in sight only while both are open.
  const subagent = { ...step('4', 6, 'running'), name: 'Agent' };
  const inSubagent = { ...commandStep('5', 'wc notes'), parentToolCallId: '4' };
  const nested = render(page([running('First.', [subagent, inSubagent])], { phase: 'running' }));
  const subagentLine = button('A subagent is working, 1\u00A0step so far');
  fireEvent.click(subagentLine);
  expect(row()).toBe('wc notes');
  fireEvent.click(button('Working on a command'));
  expect(row()).toBe('Working');
  fireEvent.click(subagentLine);
  expect(row()).toBe('wc notes');
  nested.unmount();
  // A step that has a line of its own, which opens its details at once.
  render(page([running('First.', steps.slice(1))], { phase: 'running' }));
  fireEvent.click(screen.getAllByRole('button', { expanded: false }).at(-1) as HTMLElement);
  expect(row()).toBe('Working');
});

test('the live row shows a word of the page as such', () => {
  const unreadable = { ...step('4', 6, 'running'), inputText: '{"comm' };
  render(page([running('First.', [unreadable])], { phase: 'running' }));
  expect(document.querySelector('.messages-live-row')?.textContent).toBe('Command');
  expect(document.querySelector('.messages-live-subject')).toBeNull();
});

test('the live row says Working between steps', () => {
  const done = commandStep('4', 'ls notes', 'done');
  const compaction = { ...step('5', 6, 'running'), name: 'compact' };
  const { rerender } = render(page([running('First.', [done])], { phase: 'running' }));
  expect(shownParts()).toEqual(['First.', 'Ran a command', 'Working']);
  rerender(page([running('First.', [done, compaction])], { phase: 'running' }));
  expect(shownParts()).toEqual(['First.', 'Ran a command', 'Compacting the chat', 'Working']);
  // A reply that begins with a step has no word yet, and still only one row.
  rerender(page([running('', [{ ...done, textPosition: 0 }])], { phase: 'running' }));
  expect(shownParts()).toEqual(['Ran a command', 'Working']);
});

test('a lost connection stops the live row', () => {
  const messages = [running('First.', [commandStep('4', 'ls notes')])];
  render(page(messages, { phase: 'running', connectionLost: true }));
  expect(document.querySelector('.messages-live-row')).toBeNull();
  expect(document.querySelector('.working-line')?.getAttribute('data-still')).toBe('true');
  expect(shownParts().at(-1)).toMatch(/^Connection lost\./);
});

test("the row goes with the reply's end", () => {
  const lastParts = () => shownParts().slice(1);
  const live = commandStep('4', 'ls notes');
  const done = { ...live, status: 'done' };
  const { rerender } = render(page([running('First.', [live])], { phase: 'running' }));
  expect(lastParts()).toEqual(['Working on a command', 'ls notes']);
  rerender(page([running('First. Then.', [done])], { phase: 'running' }));
  letWordsFlow();
  expect(lastParts()).toEqual(['Ran a command', 'Then.']);
  const asked = { commands: [command('5', { askedByToolCallId: '6' })] };
  rerender(page([running('First.', [done, step('6', 6)], asked)], { phase: 'running' }));
  expect(lastParts()).toEqual(['Ran a command', ASKS, 'Working']);
  rerender(page([reply('First.', { toolCalls: [done] })]));
  expect(lastParts()).toEqual(['Ran a command']);
  rerender(page([reply('First.', { toolCalls: [done], status: 'stopped' })]));
  expect(lastParts()).toEqual(['Ran a command', 'Stopped']);
});

test('a reply of steps and blanks that has ended shows no row', () => {
  const live = { ...running('\n', [step('4', 1, 'done')]), readLength: 0 };
  const { rerender } = render(page([live], { phase: 'running' }));
  rerender(page([{ ...live, status: 'done' }]));
  expect(shownParts()).toEqual(['Ran a command']);
});

test('a step does not make shown words flow again', () => {
  const live = running('', []);
  const show = (text: string, toolCalls: ToolCall[]) =>
    page([{ ...live, text, toolCalls }], { phase: 'running' });
  const { rerender } = render(show('', []));
  rerender(show('I look around first. ', []));
  letWordsFlow();
  expect(shownParts()[0]).toBe('I look around first.');

  // The text after the step comes with it, and flows from where it starts.
  const after = step('4', 21, 'done');
  rerender(show('I look around first. Then I write.', [after]));
  expect(shownParts()).toEqual(['I look around first.', 'Ran a command', '', 'Working']);
  letWordsFlow();
  expect(shownParts()).toEqual(['I look around first.', 'Ran a command', 'Then I write.']);

  // A step known late cuts words on screen, which stay there, while new ones flow.
  const late = step('5', 26, 'done');
  rerender(show('I look around first. Then I write. And I end.', [after, late]));
  const cut = ['I look around first.', 'Ran a command', 'Then', 'Ran a command'];
  expect(shownParts()).toEqual([...cut, 'I write.']);
  letWordsFlow();
  expect(shownParts()).toEqual([...cut, 'I write. And I end.']);
});

test.each<[string, Partial<ShownMessage>, string]>([
  ['a step', { toolCalls: [step('4', 6, 'done')] }, 'Ran a command'],
  [
    'a card',
    { toolCalls: [step('4', 6)], commands: [command('5', { askedByToolCallId: '4' })] },
    ASKS,
  ],
])('the row stays after %s until the next text has a word on screen', (_, changes, between) => {
  const show = (text: string, status: ShownMessage['status'], chat: Partial<ReplyChat> = {}) =>
    page([reply(text, { ...changes, status, readLength: 6 })], { phase: 'running', ...chat });
  const waiting = ['First.', between, '', 'Working'];
  const { rerender } = render(show('First.', 'running'));
  expect(shownParts()).toEqual(['First.', between, 'Working']);
  rerender(show('First.Then', 'running'));
  expect(shownParts()).toEqual(waiting);
  // One word alone waits for what follows it.
  wait(200);
  expect(shownParts()).toEqual(waiting);
  const row = document.querySelector('.working-line');
  letWordsFlow();
  expect(shownParts()).toEqual(['First.', between, 'Then']);
  expect(row?.isConnected).toBe(false);
  for (const text of ['First.Then I', 'First.Then I end. It is done.']) {
    rerender(show(text, 'running'));
    for (let looks = 0; looks < 40; looks += 1) {
      expect(document.querySelector('.working-line')).toBeNull();
      wait(20);
    }
  }
});

test('no row waits below words when a text is the last one again', () => {
  const steps = { toolCalls: [step('4', 6, 'done')], status: 'running' as const };
  const first = reply('First.', { status: 'running' });
  const { rerender } = render(page([first], { phase: 'running' }));
  rerender(page([reply('First.Then.', steps)], { phase: 'running' }));
  letWordsFlow();
  expect(shownParts()).toEqual(['First.', 'Ran a command', 'Then.']);
  rerender(page([first], { phase: 'running' }));
  expect(shownParts()).toEqual(['First.']);
});

test('the row that waits for a word goes with Stop and a failure, and stands still offline', () => {
  const show = (text: string, status: ShownMessage['status'], chat: Partial<ReplyChat> = {}) =>
    page([reply(text, { toolCalls: [step('4', 6, 'done')], status, readLength: 6 })], {
      phase: 'running',
      ...chat,
    });
  const waiting = () => {
    const view = render(show('First.', 'running'));
    view.rerender(show('First.Then', 'running'));
    expect(shownParts().at(-1)).toBe('Working');
    return view;
  };
  const stopped = waiting();
  stopped.rerender(show('First.Then', 'stopped', { phase: 'idle' }));
  expect(shownParts()).toEqual(['First.', 'Ran a command', 'Then', 'Stopped']);
  stopped.unmount();
  const failed = waiting();
  failed.rerender(show('First.Then', 'failed', { phase: 'idle' }));
  expect(shownParts().slice(2)).toEqual(['Then', 'The reply broke off.']);
  failed.unmount();
  const offline = waiting();
  offline.rerender(show('First.Then', 'running', { connectionLost: true }));
  expect(shownParts()[2]).toBe('Then');
  expect(document.querySelector('.working-line')?.getAttribute('data-still')).toBe('true');
  offline.unmount();
  // A reply that ends by itself keeps the row until its last word shows.
  const done = waiting();
  done.rerender(show('First.Then', 'done', { phase: 'idle' }));
  expect(shownParts()).toEqual(['First.', 'Ran a command', '', 'Working']);
  letWordsFlow();
  expect(shownParts()).toEqual(['First.', 'Ran a command', 'Then']);
});

/** A step of a kind of its own, at the start of the reply. */
function otherStep(id: string, name: string, status = 'done'): ToolCall {
  return { ...step(id, 0, status), name, inputText: '{}' };
}

function showSteps(toolCalls: ToolCall[], changes: Partial<ShownMessage> = {}) {
  return page([running('', toolCalls, changes)], { phase: 'running' });
}

test('an opened line ends its run', () => {
  const [bash, read, grep] = [
    otherStep('4', 'Bash'),
    otherStep('5', 'Read'),
    otherStep('6', 'Grep'),
  ] as const;
  const { rerender } = render(showSteps([bash, read]));
  // A line that is not the last one, so the whole run ends and not the line alone.
  const line = button('Ran a command');
  fireEvent.click(line);
  expect(line.getAttribute('aria-expanded')).toBe('true');

  // The next step is of the kind of the last line, and does not join it.
  const later = [otherStep('7', 'Read'), grep, otherStep('8', 'Write')];
  rerender(showSteps([bash, read, ...later]));
  const lines = ['Ran a command', 'Read a file'];
  expect(wordsOfLines()).toEqual([...lines, 'Read a file', 'Searched files', 'Changed a file']);
  expect(document.querySelectorAll('.reply-steps')).toHaveLength(2);
  // The run after it folds by itself.
  rerender(showSteps([bash, read, ...later, otherStep('9', 'WebFetch')]));
  expect(wordsOfLines()).toEqual([...lines, '4\u00A0steps']);
  expect(line.isConnected).toBe(true);
  expect(document.querySelectorAll('.step-details')).toHaveLength(1);

  // Closed again it does not join either, which would take it from under the finger.
  fireEvent.click(line);
  expect(document.querySelectorAll('.step-details')).toHaveLength(0);
  expect(wordsOfLines()).toEqual([...lines, '4\u00A0steps']);
});

test('the focus of a line that folds goes to the line in its place', () => {
  const steps = ['Bash', 'Read', 'Grep'].map((name, index) => otherStep(String(index + 4), name));
  const { rerender } = render(showSteps(steps));
  button('Read a file').focus();
  focus.mockClear();
  rerender(showSteps([...steps, otherStep('7', 'Write')]));
  expect(document.activeElement).toBe(button('4\u00A0steps'));
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
});

test('the lines tell the list whether their reply runs', () => {
  const isRunning = () => document.querySelector('.reply-steps[data-running]') !== null;
  const toolCalls = [otherStep('4', 'Read')];
  const { rerender } = render(showSteps(toolCalls));
  expect(isRunning()).toBe(true);
  rerender(page([reply('', { toolCalls })]));
  expect(isRunning()).toBe(false);
});

test('a read keeps what was opened', async () => {
  const steps = [otherStep('4', 'Read', 'running'), otherStep('5', 'Read', 'running')];
  const { rerender } = render(showSteps(steps));
  fireEvent.click(button('Reading 2\u00A0files'));
  const result = { result: 'le', isResultCut: true };
  const ended = steps.map((one) => ({ ...one, status: 'done', ...result }));
  rerender(showSteps(ended));
  const rows = screen.getAllByRole('button', { name: 'Read' });
  fireEvent.click(rows[1] as HTMLElement);
  const value = { id: '5', replyId: '2', parentToolCallId: null, name: 'Read', input: {} };
  readStep.mockResolvedValue({ ok: true, value: { ...value, status: 'done', result: 'leeks' } });
  await act(async () => fireEvent.click(button('Show all')));
  expect(readStep.mock.calls).toEqual([['5']]);

  // The chat read again gives steps of the same ids, here after the reply's end.
  const again = ended.map((one) => ({ ...one }));
  rerender(page([reply('Done.', { toolCalls: again })]));
  expect(document.querySelectorAll('.step-details')).toHaveLength(1);
  expect(document.querySelector('.step-details')?.textContent).toContain('leeksShow less');
  expect(button('Read 2\u00A0files').getAttribute('aria-expanded')).toBe('true');
});

test('the last row of a line stays as the owner left it when the other one asked for a command', () => {
  const steps = [step('4', 0), step('5', 0, 'done')];
  const asked = { commands: [command('9', { askedByToolCallId: '4' })] };
  for (const isRowOpen of [false, true]) {
    openStepExplanation.mockReset();
    const { rerender, unmount } = render(showSteps(steps));
    fireEvent.click(button('2\u00A0commands: 1\u00A0done, 1\u00A0failed'));
    if (isRowOpen) fireEvent.click(button('rm old.txt'));
    rerender(showSteps(steps, asked));
    // Its details never open by themselves, since they can cost a paid request.
    expect(button('Ran a command').getAttribute('aria-expanded')).toBe(String(isRowOpen));
    expect(document.querySelectorAll('.step-details')).toHaveLength(isRowOpen ? 1 : 0);
    expect(openStepExplanation.mock.calls).toEqual(isRowOpen ? [['5']] : []);
    unmount();
  }
});

test('nothing is asked for before a step is opened', () => {
  const inSubagent = { ...otherStep('8', 'Bash'), parentToolCallId: '7' };
  const notStored = { ...otherStep('9', 'Bash'), inputText: '{"notStored":"too_large"}' };
  const steps = [otherStep('4', 'Bash', 'running'), otherStep('5', 'Bash')];
  const others = [otherStep('6', 'Read'), otherStep('7', 'Agent'), inSubagent];
  const all = [...steps, ...others];
  const { rerender } = render(showSteps(all));
  const line = button('2\u00A0commands: 1\u00A0done, 1\u00A0running');
  const asked = () => openStepExplanation.mock.calls.flat();

  // Rows that are only shown, other steps, and a line that closes and opens again.
  for (let press = 0; press < 3; press += 1) fireEvent.click(line);
  fireEvent.click(button('Read a file'));
  fireEvent.click(button('A subagent did a task'));
  // The steps come again from the server, and the reply ends.
  const ended = all.map((one) => ({ ...one, status: 'done' }));
  rerender(showSteps(ended));
  rerender(page([reply('Done.', { toolCalls: ended })]));
  expect(asked()).toEqual([]);

  const [row] = screen.getAllByRole('button', { name: 'Command' });
  fireEvent.click(row as HTMLElement);
  expect(asked()).toEqual(['4']);
  // Neither closing it, nor drawing it again, nor the line around it.
  fireEvent.click(row as HTMLElement);
  rerender(page([reply('Done, now.', { toolCalls: ended })]));
  fireEvent.click(line);
  expect(asked()).toEqual(['4']);

  fireEvent.click(button('Ran a command'));
  expect(asked()).toEqual(['4', '8']);
  rerender(page([reply('', { toolCalls: [notStored] })]));
  fireEvent.click(button('Ran a command'));
  expect(document.querySelector('.step-details')?.textContent).toBe(
    'InputThe input was too large to keep.',
  );
  expect(asked()).toEqual(['4', '8']);
  expect(askStepExplanation).not.toHaveBeenCalled();
});

function compaction(status: string, input: object = {}): ToolCall {
  return { ...step('4', 0, status), name: 'compact', inputText: JSON.stringify(input) };
}

test('a compaction asked for is a marker', () => {
  const counts = { trigger: 'manual', tokensBefore: 120_000, tokensAfter: 8000 };
  const { rerender } = render(page([reply('', { toolCalls: [compaction('done', counts)] })]));
  const compacted =
    'Chat compacted, from about 120,000 to 8,000 tokens. Gengar goes on from a summary of what is above.';
  expect(shownParts()).toEqual([compacted]);
  expect(document.querySelector('.marker')).not.toBeNull();

  const cutOff = [compaction('interrupted')];
  rerender(page([reply('', { status: 'interrupted', toolCalls: cutOff })]));
  const notCompacted = 'The chat was not compacted.';
  expect(shownParts()).toEqual([notCompacted, 'Cut off when the server restarted.']);
  // Without a step, only its status is known.
  const error = 'The chat could not be compacted';
  rerender(page([reply('', { status: 'failed', error })]));
  expect(shownParts()).toEqual([`No reply. ${error}.`]);
});

test('a compaction that still runs', () => {
  const { rerender } = render(page([running('', [])], { phase: 'running' }));
  expect(shownParts()).toEqual(['Working']);
  rerender(page([running('', [compaction('running')])], { phase: 'running' }));
  // Nothing else in the chat moves meanwhile.
  expect(shownParts()).toEqual(['Compacting the chat', 'Working']);
  rerender(
    page([running('', [compaction('running')])], { phase: 'running', connectionLost: true }),
  );
  // The working line stands still, without its word.
  expect(shownParts().slice(1)).toEqual([
    '',
    'Connection lost. The reply carries on, and this page is reconnecting.',
  ]);
  rerender(page([running('', [compaction('done')])], { phase: 'running' }));
  expect(shownParts()).toEqual([expect.stringMatching(/^Chat compacted\./), 'Working']);
});

test('a command that is always allowed says why it did not ask', () => {
  const ran = command('5', { status: 'always_allowed', usedByToolCallId: '4' });
  const messages = [reply('', { toolCalls: [step('4', 0, 'done')], commands: [ran] })];
  render(page(messages));
  fireEvent.click(button('Ran a command'));
  expect(screen.getByText(/^You always allow this command/)).toBeDefined();
});

test('a command that ran without asking and has no step draws nothing', () => {
  const ran = command('5', { status: 'always_allowed', isAlwaysAllowed: true });
  render(page([reply(BEFORE, { commands: [ran] })]));
  expect(shownParts()).toEqual([BEFORE]);
  expect(screen.queryByRole('group')).toBeNull();
});

test('text that a step follows is whole at once', () => {
  const live = running('', []);
  const { rerender } = render(page([live], { phase: 'running' }));
  const text = 'I look around first.';
  rerender(page([{ ...live, text, toolCalls: [step('4', 20, 'done')] }], { phase: 'running' }));
  expect(shownParts()).toEqual([text, 'Ran a command', 'Working']);
});

test('a reply that is empty shows only its status', () => {
  render(page([reply('', { status: 'running' })], { phase: 'running' }));
  expect(shownParts()).toEqual(['Working']);
});

test('a card stands between the text before and after it', () => {
  const { rerender } = render(page([{ ...replyWith(), status: 'stopped' }]));
  expect(shownParts()).toEqual([BEFORE, ASKS, AFTER, 'Stopped']);

  rerender(page([replyWith({ cannotRunMessage: 'Gengar has no sudo helper yet' })]));
  expect(shownParts()).toEqual([BEFORE, 'Gengar wanted to run a command', AFTER]);

  rerender(page([replyWith({ status: 'denied' })]));
  expect(shownParts()).toEqual([BEFORE, 'You denied this command. It did not run.', AFTER]);

  rerender(page([replyWith({ status: 'always_allowed' })]));
  expect(shownParts()).toEqual([BEFORE, 'A command failed', AFTER]);
});

test('a decided card finds the step that used its command in a later reply', () => {
  const first = replyWith({ status: 'used', usedByToolCallId: '8' });
  const later = reply('', { id: '9', key: '9', status: 'running' });
  const { rerender } = render(
    page([first, { ...later, toolCalls: [step('8', 0, 'running')] }], { phase: 'running' }),
  );
  expect(shownParts()[1]).toBe('You allowed this command. Gengar is working on it.');
  rerender(page([first, { ...later, toolCalls: [step('8', 0, 'done')], status: 'done' }]));
  expect(shownParts()[1]).toBe('You allowed this command. It ran.');
});

test.each<[ReplyChat['phase'], string]>([
  ['idle', 'It has not run, and it can run only within 5 minutes of that.'],
  ['sending', 'It has not run, and it can run only within 5 minutes of that.'],
  ['running', 'It has not run yet.'],
  ['stopping', 'It has not run yet.'],
])('an allowed command that was not used, while the chat is %s', (phase, outcome) => {
  render(page([replyWith({ status: 'allowed' })], { phase }));
  expect(shownParts()[1]).toBe(`You allowed this command. ${outcome}`);
});

test('text after a card parses only its own piece', () => {
  const running = { ...replyWith(), status: 'running' as const };
  const { rerender } = render(page([running], { phase: 'running' }));
  markdown.parsed = [];
  rerender(page([{ ...running, text: `${running.text} Or later.` }], { phase: 'running' }));
  letWordsFlow();
  expect(document.querySelectorAll('.reply-markdown')[1]?.textContent).toBe(`${AFTER} Or later.`);
  expect(markdown.parsed.length).toBeGreaterThan(0);
  for (const parsed of markdown.parsed) expect(`${AFTER} Or later.`).toContain(parsed);
});

test('only the text after the last card flows', () => {
  const text = 'I look around first.';
  const running = reply('', { status: 'running' });
  const { rerender } = render(page([running], { phase: 'running' }));
  rerender(page([{ ...running, text }], { phase: 'running' }));
  // The words have come, and none is on screen yet.
  expect(shownParts()).toEqual(['', 'Working']);

  // The card cuts the text, and all that had come is whole at once, on both sides of it.
  const cut = 'I look'.length;
  const asked = {
    ...running,
    text,
    toolCalls: [step('4', cut)],
    commands: [command('5', { askedByToolCallId: '4' })],
  };
  rerender(page([asked], { phase: 'running' }));
  expect(shownParts()).toEqual(['I look', ASKS, 'around first.']);

  rerender(page([{ ...asked, text: `${text} Then I ask.` }], { phase: 'running' }));
  expect(shownParts()).toEqual(['I look', ASKS, 'around first.']);
  letWordsFlow();
  expect(shownParts()).toEqual(['I look', ASKS, 'around first. Then I ask.']);
});

test('no word flows in above a card at the end of a reply', () => {
  const running = reply('I look', { status: 'running', commands: [command('5')] });
  const { rerender } = render(page([running], { phase: 'running' }));
  rerender(page([{ ...running, text: 'I look around first.' }], { phase: 'running' }));
  expect(shownParts()).toEqual(['I look around first.', ASKS]);
});

test('a press of Allow asks the chat to allow that command', () => {
  const messages = [replyWith(), { ...replyWith({}, '6'), id: '3', key: '3' }];
  render(page(messages));
  const [, second] = screen.getAllByRole('button', { name: 'Allow' });
  if (!second) throw new Error('There is no second card');
  tap(second);
  wait(799);
  tap(second);
  expect(decide).not.toHaveBeenCalled();
  wait(1);
  tap(second);
  expect(decide.mock.calls).toEqual([['6', 'allow']]);
});

test('a press of Deny asks the chat to deny that command', () => {
  render(page([replyWith()]));
  wait(800);
  tap(button('Deny'));
  expect(decide.mock.calls).toEqual([['5', 'deny']]);
});

// A card, its message and the whole chat fade in where they stand.
test('the first tap on a card that has just faded in counts', () => {
  render(page([replyWith()]));
  for (const milliseconds of [180, 100]) {
    wait(milliseconds);
    fireEvent.animationEnd(screen.getByRole('group'));
  }
  wait(519);
  expect(isReady(button('Allow'))).toBe(false);
  wait(1);
  expect(isReady(button('Allow'))).toBe(true);
  tap(button('Allow'));
  expect(decide.mock.calls).toEqual([['5', 'allow']]);
});

test('nothing but Deny and Allow sends a decision', () => {
  const longCommand = Array.from({ length: 13 }, (_, line) => `rm old-${line}.txt`).join('\n');
  const { rerender } = render(
    page([replyWith({ command: longCommand, explanation: null })], {
      explanations: { '5': { kind: 'none' } },
    }),
  );
  wait(5000);
  tap(button('Ask again'));
  tap(button('Show the whole command'));
  expect(askExplanation.mock.calls).toEqual([['5']]);
  rerender(page([replyWith({ command: longCommand })], { commandRead: 'failed' }));
  wait(5000);
  tap(button('Try again'));
  tap(screen.getByRole('group'));
  fireEvent.keyDown(screen.getByRole('group'), { key: 'Enter' });
  expect(decide).not.toHaveBeenCalled();
});

test.each<[string, Partial<ReplyChat>, Partial<Command>]>([
  ['a message is on its way', { phase: 'sending' }, {}],
  ['a reply runs', { phase: 'running' }, {}],
  ['a reply is being stopped', { phase: 'stopping' }, {}],
  ['a decision about another command is on its way', { decisions: { '7': 'deny' } }, {}],
  ['its own decision is on its way', { decisions: { '5': 'allow' } }, {}],
  ['it has no explanation', {}, { explanation: null }],
  ['its explanation has no words', {}, { explanation: ' \n' }],
  ['a part of it is not shown', {}, { command: 'echo\n'.repeat(13) }],
])('Allow stays off while %s', (_, chat, changes) => {
  render(page([replyWith(changes)], chat));
  wait(5000);
  const [, allow] = document.querySelectorAll<HTMLElement>('.decision-buttons button');
  if (!allow) throw new Error('There is no Allow');
  expect(isReady(allow)).toBe(false);
  tap(allow);
  fireEvent.keyDown(allow, { key: 'Enter' });
  expect(decide).not.toHaveBeenCalled();
});

test('the second waiting card is 2 of 2', () => {
  const cannotRun = command('4', { cannotRunMessage: 'Gengar has no sudo helper yet' });
  render(
    page([
      reply('', { id: '1', key: '1', commands: [command('3', { status: 'denied' }), cannotRun] }),
      reply('', { commands: [command('5')] }),
      reply('', { id: '3', key: '3', commands: [command('6')] }),
    ]),
  );
  const places = screen.getAllByText(/^Waiting command/).map((place) => place.textContent);
  expect(places).toEqual(['Waiting command 1 of 2', 'Waiting command 2 of 2']);
  expect(document.querySelectorAll('.reply-card')).toHaveLength(4);
});

test('each card has its own notice, decision and explanation', () => {
  const commands = [command('5', { explanation: null }), command('6', { explanation: null })];
  render(
    page([reply('', { commands })], {
      decisions: { '5': 'deny' },
      commandNotices: { '6': 'Not denied. The command still waits.' },
      explanations: { '5': { kind: 'none' } },
    }),
  );
  const [first, second] = screen.getAllByRole('group').map((card) => card.textContent);
  expect(first).toContain('Denying');
  expect(first).toContain('There is no explanation.');
  expect(first).not.toContain('Not denied.');
  expect(second).not.toContain('Denying');
  expect(second).toContain('The explanation is on its way.');
  expect(second).toContain('Not denied. The command still waits.');
});

test('no card tells of a running reply while only a decision is on its way', () => {
  const messages = [reply('', { commands: [command('5'), command('6')] })];
  const rows = () =>
    [...document.querySelectorAll('.decision-buttons-sentence')].map((row) => row.textContent);
  const { rerender } = render(page(messages, { decisions: { '5': 'deny' } }));
  expect(rows()).toEqual(['', 'You can allow it once your other decision has arrived.']);
  rerender(page(messages, { decisions: { '5': 'deny', '6': 'deny' } }));
  expect(rows()).toEqual(['', '']);
  rerender(page(messages));
  expect(rows()).toEqual(['Always allow this command', 'Always allow this command']);
});

test('a decided card shows its notice', () => {
  render(
    page([replyWith({ status: 'denied' })], {
      commandNotices: { '5': 'This had already been decided.' },
    }),
  );
  expect(screen.getByRole('alert').textContent).toBe('This had already been decided.');
});

test('a command shown whole stays whole once decided', () => {
  const longCommand = Array.from({ length: 13 }, (_, line) => `rm old-${line}.txt`).join('\n');
  const isCut = () => screen.queryByRole('button', { name: 'Show the whole command' }) !== null;
  const { rerender } = render(page([replyWith({ command: longCommand })]));
  expect(isCut()).toBe(true);
  fireEvent.click(button('Show the whole command'));
  expect(isCut()).toBe(false);
  rerender(page([replyWith({ command: longCommand, status: 'denied' })]));
  expect(shownParts()[1]).toContain('You denied');
  expect(isCut()).toBe(false);
  // Another command in its place was not opened.
  rerender(page([replyWith({ command: longCommand }, '6')]));
  expect(isCut()).toBe(true);
});

test('another command in the same place waits anew', () => {
  const { rerender } = render(page([replyWith()]));
  wait(800);
  expect(isReady(button('Allow'))).toBe(true);
  const card = screen.getByRole('group');
  rerender(page([replyWith({}, '6')]));
  expect(screen.getByRole('group')).not.toBe(card);
  tap(button('Allow'));
  expect(decide).not.toHaveBeenCalled();
  wait(800);
  tap(button('Allow'));
  expect(decide.mock.calls).toEqual([['6', 'allow']]);
});

test('the decided card takes the focus of the waiting one without a scroll', () => {
  const { rerender } = render(page([replyWith()]));
  wait(800);
  button('Allow').focus();
  tap(button('Allow'));
  rerender(page([replyWith()], { decisions: { '5': 'allow' } }));
  focus.mockClear();
  rerender(page([replyWith({ status: 'allowed' })]));
  expect(document.activeElement).toBe(screen.getByRole('group', { name: /^You allowed/ }));
  expect(focus).toHaveBeenCalled();
  for (const call of focus.mock.calls) expect(call).toEqual([{ preventScroll: true }]);
});

test('a card decided elsewhere takes no focus from where it is', () => {
  const { rerender } = render(page([replyWith()]));
  const list = document.querySelector<HTMLElement>('.message-list');
  list?.focus();
  rerender(page([replyWith({ status: 'denied' })]));
  expect(document.activeElement).toBe(list);
});

test('the last reply tells of a command that did not load', () => {
  const messages = [reply('One.', { id: '1', key: '1' }), reply('Two.', { status: 'stopped' })];
  const { rerender } = render(page(messages, { commandRead: 'reading' }));
  expect(screen.queryByRole('alert')).toBeNull();
  rerender(page(messages, { commandRead: 'failed' }));
  const articles = [...document.querySelectorAll('article')].map(({ lastChild }) => lastChild);
  expect(articles.map((last) => last?.textContent)).toEqual([
    'One.',
    'A command waits for your decision, but it did not load.Try again',
  ]);
  button('Try again').focus();
  fireEvent.click(button('Try again'));
  expect(retryCommandRead).toHaveBeenCalledTimes(1);
  // The button goes with its press.
  expect(document.activeElement?.className).toBe('message-list');
});

function rememberStep(id: string, textPosition: number, status = 'done'): ToolCall {
  return { ...step(id, textPosition, status), name: 'mcp__memory__remember' };
}

function save(id: string, toolCallId: string | null, text: string): MemorySave {
  return {
    id,
    replyId: '2',
    toolCallId,
    memoryId: `1${id}`,
    text,
    isRepeat: false,
    leftOut: [],
    replaced: [],
    tookOverPin: false,
    state: 'current',
    replacedByText: null,
    canUndo: true,
    isPinned: false,
    isPinSuggested: false,
  };
}

const onUndo = vi.fn<(save: MemorySave) => void>();
const linesChangedAt = { current: Number.NEGATIVE_INFINITY };

type Memories = NonNullable<ComponentProps<typeof Reply>['memories']>;

/** One reply of a chat whose saves are read. */
function replyWithMemories(message: ShownMessage, memories: Partial<Memories>) {
  const none = { saves: [], unreadStepIds: new Set<string>() };
  const given = { ...none, onUndo, linesChangedAt, ...memories };
  return (
    <div className="message-list" tabIndex={-1}>
      <article>
        <Reply
          message={message}
          chat={chatWith([message])}
          explanations={explanations}
          memories={given}
          onNewChat={() => {}}
        />
      </article>
    </div>
  );
}

test('without saves a remember step is drawn as a step line', () => {
  render(page([reply('First.', { toolCalls: [rememberStep('4', 6)] })]));
  expect(shownParts()).toEqual(['First.', 'Used memory: remember']);
});

test('a save has a line of its own at the place of its step', () => {
  const toolCalls = [step('3', 6), rememberStep('4', 6), step('5', 6)];
  const message = reply('First.Then.', { toolCalls });
  const saves = [save('31', '4', 'Drinks tea without milk')];
  render(replyWithMemories(message, { saves }));
  expect(shownParts()).toEqual([
    'First.',
    'A command failed',
    'Remembered: Drinks tea without milkUndo',
    'A command failed',
    'Then.',
  ]);
  wait(400);
  fireEvent.click(button('Undo Drinks tea without milk'));
  expect(onUndo.mock.calls).toEqual([[saves[0]]]);
});

test('the line stands from the start of the step, and the working line under it', () => {
  const message = running('First.', [rememberStep('4', 6, 'running')]);
  const { rerender } = render(replyWithMemories(message, {}));
  expect(shownParts()).toEqual(['First.', 'Saving a memory', 'Working']);
  const line = document.querySelector('.remembered-line');

  const finished = running('First.', [rememberStep('4', 6)]);
  rerender(replyWithMemories(finished, { unreadStepIds: new Set(['4']) }));
  expect(shownParts()).toEqual(['First.', 'Saving a memory', 'Working']);
  rerender(replyWithMemories(finished, { saves: [save('31', '4', 'Speaks Welsh')] }));
  expect(shownParts()).toEqual(['First.', 'Remembered: Speaks WelshUndo', 'Working']);
  expect(document.querySelector('.remembered-line')).toBe(line);
});

test('the live row leaves out a save, which its own line tells', () => {
  const saving = rememberStep('4', 6, 'running');
  const read = { ...step('5', 6, 'done'), name: 'Read' };
  const { rerender } = render(replyWithMemories(running('First.', [saving, read]), {}));
  expect(shownParts()).toEqual(['First.', 'Saving a memory', 'Read a file', 'Working']);
  // An older step that runs as well has no such line, so the row names it.
  const older = commandStep('3', 'ls notes');
  rerender(replyWithMemories(running('First.', [older, saving, read]), {}));
  expect(shownParts().at(-1)).toBe('ls notes');
});

test('the working line stands also under a save without a step', () => {
  const saves = [save('31', null, 'Speaks Welsh')];
  const { rerender } = render(replyWithMemories(running('First.', []), { saves }));
  expect(shownParts()).toEqual(['First.', 'Remembered: Speaks WelshUndo', 'Working']);
  rerender(replyWithMemories(reply('First.'), { saves }));
  expect(shownParts()).toEqual(['First.', 'Remembered: Speaks WelshUndo']);
});

test('a focused line that gives way to a step line leaves the focus in the list', () => {
  const message = reply('First.', { toolCalls: [rememberStep('4', 6)] });
  const { rerender } = render(replyWithMemories(message, { unreadStepIds: new Set(['4']) }));
  document.querySelector<HTMLElement>('.remembered-line-words')?.focus();
  rerender(replyWithMemories(message, {}));
  expect(shownParts()).toEqual(['First.', 'Used memory: remember']);
  expect(document.activeElement?.className).toBe('message-list');
});

test('a new read of one save draws its line, and not that of another', () => {
  const toolCalls = [rememberStep('4', 6), rememberStep('5', 6)];
  const message = reply('First.', { toolCalls });
  const tea = save('31', '4', 'Drinks tea without milk');
  const welsh = save('32', '5', 'Speaks Welsh');
  const { rerender } = render(replyWithMemories(message, { saves: [tea, welsh] }));
  withCodes.mockClear();
  const undone: MemorySave = { ...welsh, state: 'undone', canUndo: false };
  rerender(replyWithMemories(message, { saves: [tea, undone] }));
  expect(shownParts().at(-1)).toBe('Undone: Speaks Welsh');
  expect(withCodes.mock.calls).toEqual([['Speaks Welsh']]);
});

test('a reminder has a line of its own at the place of its step, with the working line under it', () => {
  const toolCalls = [step('3', 6), reminderStep('set', setAnswer, { id: '4', textPosition: 6 })];
  const line = 'Reminder set: Call the electricianFri 1\u00a0Jan 2027, 09:00Show reminder';
  const { rerender } = render(replyWithMemories(running('First.', toolCalls), {}));
  expect(shownParts()).toEqual(['First.', 'A command failed', line, 'Working']);
  rerender(replyWithMemories(reply('First.Then.', { toolCalls }), {}));
  expect(shownParts()).toEqual(['First.', 'A command failed', line, 'Then.']);
});

test('while it runs a reminder step is a step line', () => {
  const changes = { id: '4', textPosition: 6 };
  const begun = reminderStep('set', setAnswer, { ...changes, status: 'running', result: null });
  const { rerender } = render(replyWithMemories(running('First.', [begun]), {}));
  expect(shownParts()).toEqual(['First.', 'Using reminders: set', 'reminders: set']);
  const cutOff = { ...begun, status: 'interrupted' };
  rerender(replyWithMemories(reply('First.', { toolCalls: [cutOff] }), {}));
  expect(shownParts()).toEqual(['First.', 'This was cut off. Check Reminders.']);
});

test('the links of reminders ask the page to open them', () => {
  const set = reminderStep('set', setAnswer, { id: '4', textPosition: 6 });
  const cutOff = reminderStep('delete', {}, { id: '5', status: 'interrupted', result: null });
  const message = reply('First.', { toolCalls: [set, cutOff] });
  const onOpenReminders = vi.fn<(reminderId?: string) => void>();
  render(
    <Reply
      message={message}
      chat={chatWith([message])}
      onOpenReminders={onOpenReminders}
      onNewChat={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole('link', { name: 'Show reminder' }));
  fireEvent.click(screen.getByRole('link', { name: 'Reminders' }));
  expect(onOpenReminders.mock.calls).toEqual([['7'], []]);
});

test('a loop has a line of its own at the place of its step, with the working line under it', () => {
  const toolCalls = [step('3', 6), loopStep('make', madeAnswer, { id: '4', textPosition: 6 })];
  const line = [
    'Loop made: Free disk space',
    'Every 3 hours',
    'First run Fri 1\u00a0Jan 2027, 10:20',
    'Haiku, at most $5.00 a month, last day Sun 31\u00a0Jan 2027',
    'Task: Look how full the disk is.',
    'Show loop',
  ].join('');
  const { rerender } = render(replyWithMemories(running('First.', toolCalls), {}));
  expect(shownParts()).toEqual(['First.', 'A command failed', line, 'Working']);
  rerender(replyWithMemories(reply('First.Then.', { toolCalls }), {}));
  expect(shownParts()).toEqual(['First.', 'A command failed', line, 'Then.']);
});

test('the links of loops ask the page to open them', () => {
  const made = loopStep('make', madeAnswer, { id: '4', textPosition: 6 });
  const cutOff = loopStep('delete', {}, { id: '5', status: 'interrupted', result: null });
  const message = reply('First.', { toolCalls: [made, cutOff] });
  const onOpenLoops = vi.fn<(loopId?: string) => void>();
  render(
    <Reply
      message={message}
      chat={chatWith([message])}
      onOpenLoops={onOpenLoops}
      onNewChat={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole('link', { name: 'Show loop' }));
  fireEvent.click(screen.getByRole('link', { name: 'Loops' }));
  expect(onOpenLoops.mock.calls).toEqual([['7'], []]);
});
