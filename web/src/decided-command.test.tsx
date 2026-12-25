import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { DecidedCommand } from './decided-command.tsx';
import type { Command, ToolCall } from './types.ts';

const ROW_HEIGHT = 20;
const onShowWholeCommand = vi.fn();
const scrollIntoView = vi.fn();

// jsdom has no layout: each line of a command is one row, and a box shows as many as it is given.
function heightOf(element: HTMLElement) {
  const lines = element.querySelectorAll('.command-box-line').length;
  const mostLines = Number(element.dataset.mostLines ?? lines);
  return Math.min(lines, mostLines) * ROW_HEIGHT;
}

beforeEach(() => {
  onShowWholeCommand.mockReset();
  scrollIntoView.mockReset();
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
  vi.useFakeTimers({ now: new Date(2026, 11, 25, 15, 0) });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return new DOMRect(0, 0, 358, heightOf(this));
  });
  return () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  };
});

const DECIDED_AT = new Date(2026, 11, 25, 14, 32);
const TIME = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(
  DECIDED_AT,
);

function commandWith(changes: Partial<Command>): Command {
  return {
    id: 'command-1',
    replyId: 'reply-1',
    askedByToolCallId: 'asked',
    command: 'ls notes',
    timeout: null,
    status: 'used',
    isSudo: false,
    protectedService: null,
    waitsBecause: 'delete',
    warning: null,
    cannotRunMessage: null,
    canAlwaysAllow: true,
    isAlwaysAllowed: false,
    explanation: null,
    usedByToolCallId: 'used',
    createdAt: DECIDED_AT.toISOString(),
    decidedAt: DECIDED_AT.toISOString(),
    ...changes,
  };
}

function step(status: string): ToolCall {
  return {
    id: 'used',
    parentToolCallId: null,
    name: 'Bash',
    status,
    textPosition: 0,
    inputText: '',
    isInputCut: false,
    result: 'notes.txt',
    isResultCut: false,
  };
}

type Shown = {
  usedBy?: ToolCall;
  isReplyRunning?: boolean;
  notice?: string;
  isCommandWhole?: boolean;
};

function card(changes: Partial<Command>, shown: Shown = {}) {
  return (
    <DecidedCommand
      command={commandWith(changes)}
      usedBy={shown.usedBy}
      isReplyRunning={shown.isReplyRunning ?? false}
      notice={shown.notice}
      isCommandWhole={shown.isCommandWhole ?? false}
      onShowWholeCommand={onShowWholeCommand}
    />
  );
}

function heading() {
  return screen.getByRole('heading', { level: 3 });
}

const ALLOWED = `You allowed this command at ${TIME}.`;
const NOT_KNOWN = 'It is not known whether it ran.';

type State = [string, Partial<Command>, Shown, string, string];

test.each<State>([
  ['denied', { status: 'denied' }, {}, `You denied this command at ${TIME}.`, 'It did not run.'],
  [
    'allowed while a reply runs',
    { status: 'allowed' },
    { isReplyRunning: true },
    ALLOWED,
    'It has not run yet.',
  ],
  [
    'allowed and no reply runs',
    { status: 'allowed' },
    {},
    ALLOWED,
    'It has not run, and it can run only within 5 minutes of that.',
  ],
  [
    'used by a running step',
    {},
    { usedBy: step('running'), isReplyRunning: true },
    ALLOWED,
    'Gengar is working on it.',
  ],
  ['used by a done step', {}, { usedBy: step('done') }, ALLOWED, 'It ran.'],
  [
    'used by a failed step',
    {},
    { usedBy: step('failed') },
    ALLOWED,
    'It failed. It may have run in part, or not at all.',
  ],
  ['used by an interrupted step', {}, { usedBy: step('interrupted') }, ALLOWED, NOT_KNOWN],
  ['used by a missing step', {}, {}, ALLOWED, NOT_KNOWN],
  [
    'unknown',
    { status: 'postponed' },
    {},
    'This command no longer waits.',
    'This page does not know what came of it.',
  ],
])('each stored state has its line: %s', (_, changes, shown, decision, outcome) => {
  render(card(changes, shown));
  expect(heading().textContent).toBe(`${decision} ${outcome}`);
  expect(document.querySelector('.decided-command-decision')?.textContent).toBe(decision);
  expect(screen.getByRole('group', { name: `${decision} ${outcome}` })).toBeTruthy();
});

test.each(['running', 'failed', 'interrupted', 'taken_back', 'something new', undefined])(
  'only a finished step says it ran: %s',
  (status) => {
    const usedBy = status === undefined ? undefined : step(status);
    const { rerender } = render(card({}, { usedBy }));
    expect(heading().textContent).not.toContain('It ran.');
    rerender(card({}, { usedBy, isReplyRunning: true }));
    expect(heading().textContent).not.toContain('It ran.');
    rerender(card({}, { usedBy: step('done') }));
    expect(heading().textContent).toContain('It ran.');
  },
);

test.each(['denied', 'allowed', 'used', 'postponed'])(
  'a decided card cannot decide again: %s',
  (status) => {
    render(card({ status }));
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    const text = document.body.textContent;
    expect(text).not.toContain('Gengar want');
    expect(text).not.toContain('It waits');
    expect(text).not.toContain('xplanation');
  },
);

test('a stored explanation opens on a decided card', () => {
  render(card({ explanation: 'It lists the files.' }));
  const line = screen.getByRole('button', { name: 'Explanation' });
  expect(line.textContent).toBe('ExplanationShow');
  expect(line.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText('It lists the files.')).toBeNull();

  fireEvent.click(line);
  expect(line.textContent).toBe('ExplanationHide');
  expect(line.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByText('It lists the files.')).toBeTruthy();
  expect(
    screen.getByText(
      'Written by a small model. It can be wrong: what counts is the command above.',
    ),
  ).toBeTruthy();

  fireEvent.click(line);
  expect(line.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText('It lists the files.')).toBeNull();
});

test('a decided card keeps the time limit and the warning', () => {
  const warning = 'This command touches printer, a protected service';
  render(card({ timeout: 600_000, warning, explanation: 'It lists the files.' }));
  const parts = [...screen.getByRole('group').children].map((part) => part.textContent);
  expect(parts).toEqual([
    `${ALLOWED} ${NOT_KNOWN}`,
    'ls notes',
    'Time limit: 10 minutes',
    `${warning}.`,
    'ExplanationShow',
  ]);
  expect(document.querySelector('svg')).toBeNull();
});

// As a server that sends less than this page expects.
test.each(['', '  ', undefined])('a missing warning leaves its part out: %j', (warning) => {
  const missing = { warning, explanation: warning, timeout: undefined };
  render(card(missing as unknown as Partial<Command>));
  const parts = [...screen.getByRole('group').children].map((part) => part.textContent);
  expect(parts).toEqual([`${ALLOWED} ${NOT_KNOWN}`, 'ls notes']);
});

test('a decided card can take the focus', () => {
  render(card({}));
  const group = screen.getByRole('group');
  group.focus();
  expect(document.activeElement).toBe(group);
  expect(group.tabIndex).toBe(-1);
});

test('a notice is brought into view', () => {
  const { rerender } = render(card({}));
  expect(scrollIntoView).not.toHaveBeenCalled();
  rerender(card({}, { notice: 'This had already been decided.' }));
  expect(scrollIntoView.mock.contexts).toEqual([screen.getByRole('alert')]);
  expect(scrollIntoView.mock.calls).toEqual([[{ block: 'nearest' }]]);
});

test('a notice stands directly under the line and is told', () => {
  render(card({}, { notice: 'This had already been decided.' }));
  const notice = screen.getByRole('alert');
  expect(notice.textContent).toBe('This had already been decided.');
  expect(notice.previousElementSibling).toBe(heading());
  expect(document.querySelector('svg')).toBeNull();
});

test('the command is cut after 3 lines until it is shown whole', () => {
  const command = 'echo 1\necho 2\necho 3\necho 4';
  const { rerender } = render(card({ command }));
  expect(document.querySelector<HTMLElement>('.command-box-command')?.dataset.mostLines).toBe('3');
  fireEvent.click(screen.getByRole('button', { name: 'Show the whole command' }));
  expect(onShowWholeCommand).toHaveBeenCalledTimes(1);
  rerender(card({ command }, { isCommandWhole: true }));
  expect(screen.queryByText('More follows below.')).toBeNull();
});

test('allowed once and not always is said in plain text', () => {
  const notice = 'It is not always allowed. This decision covers one run.';
  render(card({ status: 'allowed' }, { notice }));
  expect(screen.getByRole('alert').textContent).toBe(notice);
  expect(document.querySelector('svg')).toBeNull();
  expect(heading().textContent).not.toContain('always');
});
