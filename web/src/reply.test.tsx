import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { Reply, type ReplyChat } from './reply.tsx';
import type { Command, ShownMessage, ToolCall } from './types.ts';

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

const decide = vi.fn<ReplyChat['decide']>();
const askExplanation = vi.fn<ReplyChat['askExplanation']>();
const retryCommandRead = vi.fn<ReplyChat['retryCommandRead']>();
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
            <Reply message={message} chat={chat} onNewChat={() => {}} />
          </article>
        ))}
      </div>
    </StrictMode>
  );
}

/** What stands in the first reply, in order: a text as it is, a card by its heading. */
function shownParts() {
  const parts = [...(document.querySelector('article')?.children ?? [])];
  return parts.map((part) => part.querySelector('.reply-card h3')?.textContent ?? part.textContent);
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

test('a reply without commands is drawn as before', () => {
  render(page([reply('First.\n\nThen.', { status: 'stopped', toolCalls: [step('4', 6)] })]));
  expect(document.querySelectorAll('.reply-markdown')).toHaveLength(1);
  expect(document.querySelector('.reply-card')).toBeNull();
  expect(shownParts()).toEqual(['First.\nThen.', 'Stopped']);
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
  expect(shownParts()).toEqual([`${BEFORE}${AFTER}`]);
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
  expect(rows()).toEqual(['', '']);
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
