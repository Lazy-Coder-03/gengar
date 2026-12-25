import { act, fireEvent, render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, test, vi } from 'vitest';
import { CommandCard } from './command-card.tsx';
import type { ExplanationState } from './explanation-state.ts';
import type { Command, Decision } from './types.ts';

const ROW_HEIGHT = 20;
const onDecide = vi.fn();
const onAskExplanation = vi.fn();
const onShowWholeCommand = vi.fn();
const scrollIntoView = vi.fn();

// jsdom has no layout: each line of a command is one row, and a box shows as many as it is given.
function heightOf(element: HTMLElement) {
  const lines = element.querySelectorAll('.command-box-line').length;
  const mostLines = Number(element.dataset.mostLines ?? lines);
  return Math.min(lines, mostLines) * ROW_HEIGHT;
}

beforeEach(() => {
  onDecide.mockReset();
  onAskExplanation.mockReset();
  onShowWholeCommand.mockReset();
  vi.useFakeTimers();
  scrollIntoView.mockReset();
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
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

const WAITING: Command = {
  id: 'command-1',
  replyId: 'reply-1',
  askedByToolCallId: 'asked',
  command: 'ls notes',
  timeout: null,
  status: 'waiting',
  isSudo: false,
  protectedService: null,
  waitsBecause: 'delete',
  warning: null,
  cannotRunMessage: null,
  canAlwaysAllow: true,
  isAlwaysAllowed: false,
  explanation: 'It lists the files.',
  usedByToolCallId: null,
  createdAt: '2026-12-25T09:00:00.000Z',
  decidedAt: null,
};

const PRINTER: Partial<Command> = {
  protectedService: 'printer',
  waitsBecause: 'protected_service',
  warning: 'This command touches printer, a protected service',
};
const PRINTER_WARNING =
  'This command touches printer, a protected service. It could stop or change that service, and this page may depend on it.';
const LONG_COMMAND = Array.from({ length: 13 }, (_, index) => `echo ${index}`).join('\n');

type Shown = {
  place?: { index: number; count: number };
  isChatBusy?: boolean;
  isOtherDecisionPending?: boolean;
  explanation?: ExplanationState;
  pending?: Decision;
  notice?: string;
  isCommandWhole?: boolean;
};

function card(changes: Partial<Command> = {}, shown: Shown = {}) {
  return (
    <CommandCard
      command={{ ...WAITING, ...changes }}
      place={shown.place ?? { index: 0, count: 1 }}
      isChatBusy={shown.isChatBusy ?? false}
      isOtherDecisionPending={shown.isOtherDecisionPending ?? false}
      explanation={shown.explanation}
      onAskExplanation={onAskExplanation}
      pending={shown.pending}
      notice={shown.notice}
      isCommandWhole={shown.isCommandWhole ?? false}
      onShowWholeCommand={onShowWholeCommand}
      onDecide={onDecide}
    />
  );
}

function group() {
  return screen.getByRole('group');
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

function isReady(name: string) {
  return button(name).getAttribute('aria-disabled') === 'false';
}

function wait(milliseconds: number) {
  act(() => vi.advanceTimersByTime(milliseconds));
}

function tap(element: Element) {
  fireEvent.pointerDown(element);
  fireEvent.pointerUp(element);
  fireEvent.click(element, { detail: 1 });
}

function rowSentence() {
  return document.querySelector('.decision-buttons-sentence')?.textContent;
}

/** What a screen reader says after the name of a button. An id that is not there is passed over. */
function descriptionOf(name: string) {
  const ids = button(name).getAttribute('aria-describedby')?.trim().split(/\s+/) ?? [];
  return ids.map((id) => document.getElementById(id)?.textContent).filter(Boolean);
}

/** Allow says why it waits, and neither a tap nor a key on it counts, however late. */
function expectAllowWaits(sentence: string) {
  wait(5000);
  expect(rowSentence()).toBe(sentence);
  expect(isReady('Allow')).toBe(false);
  tap(button('Allow'));
  fireEvent.keyDown(button('Allow'), { key: 'Enter' });
  expect(onDecide).not.toHaveBeenCalled();
}

/** Allow can be pressed, 800 ms after the last thing it waited for. */
function expectAllowCounts() {
  expect(rowSentence()).toBe('');
  expect(isReady('Allow')).toBe(false);
  wait(800);
  tap(button('Allow'));
  expect(onDecide.mock.calls).toEqual([['allow']]);
}

test('a waiting card shows its parts in order', () => {
  render(
    card(
      { ...PRINTER, waitsBecause: 'delete', timeout: 90_000 },
      { place: { index: 1, count: 3 }, notice: 'Not allowed. The command still waits.' },
    ),
  );
  const parts = [...group().children].map((part) => part.textContent);
  expect(parts).toEqual([
    'Gengar wants to run a command2 of 3Waiting command 2 of 3',
    'It lists the files.Written by a small model. It can be wrong: what counts is the command below.',
    'ls notes',
    'Time limit: 90 seconds',
    'It waits because it may delete files or lose work. It may do more than that.',
    PRINTER_WARNING,
    'DenyAllow',
    'Not allowed. The command still waits.',
  ]);
  expect(screen.getByRole('heading', { level: 3 }).textContent).toBe(
    'Gengar wants to run a command',
  );
  expect(screen.getByRole('alert').textContent).toBe('Not allowed. The command still waits.');
  expect(screen.getByText('2 of 3').getAttribute('aria-hidden')).toBe('true');
  expect(screen.getByText('Waiting command 2 of 3').className).toBe('visually-hidden');
});

test('a waiting card shows its parts in order: what does not apply leaves nothing behind', () => {
  render(card({ waitsBecause: null }));
  expect(group().children).toHaveLength(4);
  expect(screen.queryByText(/ of 1/)).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(document.querySelector('svg')).toBeNull();
});

test('a protected service is warned of before the buttons', () => {
  render(card(PRINTER));
  const warning = document.querySelector('.command-card-warning') as HTMLElement;
  expect(warning.textContent).toBe(PRINTER_WARNING);
  expect(warning.querySelector('svg')).not.toBeNull();
  expect(warning.nextElementSibling?.className).toBe('decision-buttons');
  for (const name of ['Deny', 'Allow']) {
    expect(descriptionOf(name)).toEqual([
      'It waits because of the warning below. It may do more than that.',
      PRINTER_WARNING,
    ]);
  }
});

test('the buttons are described by the reason, the warning and why Allow waits', () => {
  render(card({ ...PRINTER, waitsBecause: 'send' }, { isChatBusy: true }));
  for (const name of ['Deny', 'Allow']) {
    expect(descriptionOf(name)).toEqual([
      'It waits because it may send mail.',
      PRINTER_WARNING,
      'You can allow it once the reply has ended.',
    ]);
  }
});

test('an unknown reason still asks', () => {
  render(card({ waitsBecause: 'full_moon' }));
  expect(descriptionOf('Allow')).toEqual(['It waits for your decision.']);
  expectAllowCounts();
});

test('Allow waits for the reply to end', () => {
  const { rerender } = render(card({}, { isChatBusy: true }));
  expectAllowWaits('You can allow it once the reply has ended.');
  rerender(card());
  expectAllowCounts();
});

test('Allow waits for a decision about another command', () => {
  const { rerender } = render(card({}, { isOtherDecisionPending: true }));
  expectAllowWaits('You can allow it once your other decision has arrived.');
  rerender(card());
  expectAllowCounts();
});

test.each<[string, ExplanationState | undefined]>([
  ['no state of a try', undefined],
  ['on its way', { kind: 'on-its-way' }],
])('Allow waits for the explanation: %s', (_, explanation) => {
  const { rerender } = render(card({ explanation: null }, { explanation }));
  expect(screen.getByText('The explanation is on its way.')).toBeTruthy();
  expectAllowWaits('You can allow it once there is an explanation.');
  rerender(card({}, { explanation }));
  expectAllowCounts();
});

test.each(['', ' \n '])('Allow waits for the explanation: one without words, %j', (text) => {
  render(card({ explanation: text }));
  expect(screen.getByText('The explanation is on its way.')).toBeTruthy();
  expect(document.body.textContent).not.toContain('Written by a small model.');
  expectAllowWaits('You can allow it once there is an explanation.');
});

test.each<ExplanationState>([
  { kind: 'none' },
  { kind: 'no-answer' },
  { kind: 'refused', sentence: 'The credit is used up', canAskAgain: true },
  { kind: 'refused', sentence: 'It is too long to explain', canAskAgain: false },
])('Allow stays off after a try that failed: $kind', (explanation) => {
  render(card({ explanation: null }, { explanation }));
  expectAllowWaits('You can allow it once there is an explanation.');
});

test('Allow waits until the whole command is shown', () => {
  const { rerender } = render(card({ command: LONG_COMMAND }));
  expect(document.querySelector<HTMLElement>('.command-box-command')?.dataset.mostLines).toBe('12');
  expectAllowWaits('Show the whole command before you allow it.');
  fireEvent.click(button('Show the whole command'));
  expect(onShowWholeCommand).toHaveBeenCalledTimes(1);
  rerender(card({ command: LONG_COMMAND }, { isCommandWhole: true }));
  expectAllowCounts();
});

test('Allow waits until the whole command is shown: a box without a size counts as cut', () => {
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(new DOMRect());
  render(card());
  expectAllowWaits('Show the whole command before you allow it.');
});

// Markup alone runs no effect, so nothing has measured the box.
test('Allow waits until the whole command is shown: it starts as cut', () => {
  expect(renderToStaticMarkup(card())).toContain('Show the whole command before you allow it.');
});

test('a long command says how long it is beside the buttons', () => {
  const { rerender } = render(card({ ...PRINTER, command: LONG_COMMAND }));
  const expectLength = () => {
    const sentence = screen.getByText('The command has 13 lines.');
    expect(sentence.previousElementSibling?.className).toBe('command-card-warning');
    expect(sentence.nextElementSibling?.className).toBe('decision-buttons');
    for (const name of ['Deny', 'Allow']) {
      expect(descriptionOf(name)).toContain('The command has 13 lines.');
    }
  };
  expectLength();
  rerender(card({ ...PRINTER, command: LONG_COMMAND }, { isCommandWhole: true }));
  expectLength();
  rerender(card({ command: 'ls notes' }));
  expect(screen.queryByText(/The command has/)).toBeNull();
});

test('one long line says how many characters it has beside the buttons', () => {
  render(card({ command: 'a'.repeat(501) }));
  const sentence = screen.getByText('The command has 501 characters.');
  expect(sentence.nextElementSibling?.className).toBe('decision-buttons');
  expect(descriptionOf('Allow')).toContain('The command has 501 characters.');
});

// As a server that sends less than this page expects.
test.each(['', '  ', null, undefined])('a missing warning leaves its part out: %j', (warning) => {
  const missing = { warning, timeout: undefined } as unknown as Partial<Command>;
  render(card({ ...PRINTER, ...missing }));
  expect(document.querySelector('.command-card-warning')).toBeNull();
  expect(document.querySelector('svg')).toBeNull();
  expect(document.body.textContent).not.toContain('Time limit');
  expect(descriptionOf('Allow')).toEqual(['It waits for your decision.']);
});

test('a notice is brought into view', () => {
  const { rerender } = render(card({}, { pending: 'allow' }));
  expect(scrollIntoView).not.toHaveBeenCalled();
  rerender(card({}, { notice: 'Not allowed. The command still waits.' }));
  const first = screen.getByRole('alert');
  expect(scrollIntoView.mock.contexts).toEqual([first]);
  expect(scrollIntoView.mock.calls).toEqual([[{ block: 'nearest' }]]);
  // Later drawings leave the list where the owner scrolled it.
  rerender(card({}, { notice: 'Not allowed. The command still waits.', isChatBusy: true }));
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
  rerender(card({}, { notice: 'Not denied. The command still waits.' }));
  expect(scrollIntoView).toHaveBeenCalledTimes(2);
});

test('Deny is offered at once', () => {
  render(card({ command: LONG_COMMAND, explanation: null }, { isChatBusy: true }));
  expect(isReady('Deny')).toBe(false);
  wait(800);
  expect(isReady('Deny')).toBe(true);
  expect(isReady('Allow')).toBe(false);
  tap(button('Deny'));
  expect(onDecide.mock.calls).toEqual([['deny']]);
});

test('Ask again asks and gives the focus to the card', () => {
  render(card({ explanation: null }, { explanation: { kind: 'none' } }));
  const focus = vi.spyOn(group(), 'focus');
  button('Ask again').focus();
  fireEvent.click(button('Ask again'));
  expect(onAskExplanation).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(group());
  // The list must not move under the thumb.
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
});

const CANNOT_RUN: Partial<Command> = {
  cannotRunMessage: 'Gengar has no sudo helper yet',
  waitsBecause: 'sudo',
};

test('a command that cannot run has no buttons', () => {
  render(card({ ...PRINTER, ...CANNOT_RUN, timeout: 90_000 }, { place: { index: -1, count: 2 } }));
  const parts = [...group().children].map((part) => part.textContent);
  expect(parts).toEqual([
    'Gengar wanted to run a command',
    'It lists the files.Written by a small model. It can be wrong: what counts is the command below.',
    'ls notes',
    'Time limit: 90 seconds',
    PRINTER_WARNING,
    'Gengar has no sudo helper yet, so this command cannot be allowed. It has not run.',
  ]);
  expect(screen.queryAllByRole('button')).toHaveLength(0);
  expect(document.querySelector('.decision-buttons')).toBeNull();
  // Its length belongs to the buttons.
  render(card({ ...CANNOT_RUN, command: LONG_COMMAND }));
  expect(screen.queryByText(/The command has/)).toBeNull();
});

test.each(['allowed', 'denied', 'used', 'something new'])(
  'a card given a command that no longer waits offers no decision: %s',
  (status) => {
    render(card({ status }));
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  },
);

test('a decision on its way is shown in its button', () => {
  const { rerender } = render(card({}, { pending: 'allow' }));
  wait(5000);
  expect(isReady('Allowing')).toBe(false);
  expect(isReady('Deny')).toBe(false);
  // The button says it, whatever else Allow would wait for.
  rerender(card({ explanation: null }, { pending: 'allow', isChatBusy: true }));
  expect(rowSentence()).toBe('');
  rerender(card({}, { pending: 'deny' }));
  expect(isReady('Denying')).toBe(false);
});

test('an Always allow on its way is shown as an allow', () => {
  render(card({}, { pending: 'always-allow' }));
  wait(5000);
  expect(isReady('Allowing')).toBe(false);
  expect(isReady('Deny')).toBe(false);
});

test('another command in the same place gets a wait of its own', () => {
  const { rerender } = render(card());
  wait(800);
  expect(isReady('Allow')).toBe(true);
  rerender(card({ id: 'command-2', command: 'ls letters' }));
  tap(button('Allow'));
  expect(onDecide).not.toHaveBeenCalled();
  expectAllowCounts();
});

test('a first press on a new card counts after the wait', () => {
  render(card());
  wait(180);
  fireEvent.animationEnd(group());
  wait(619);
  expect(isReady('Allow')).toBe(false);
  wait(1);
  expect(isReady('Allow')).toBe(true);
  tap(button('Allow'));
  expect(onDecide.mock.calls).toEqual([['allow']]);
});

test('the card is named by its heading and its place', () => {
  const { rerender } = render(card({}, { place: { index: 1, count: 3 } }));
  const named = (name: string) => screen.getByRole('group', { name });
  expect(named('Gengar wants to run a command, Waiting command 2 of 3')).toBe(group());
  expect(group().dataset.commandId).toBe(WAITING.id);
  // One alone has no place, and one that can never be allowed does not wait.
  rerender(card());
  expect(named('Gengar wants to run a command')).toBe(group());
  rerender(
    card({ cannotRunMessage: 'Gengar has no sudo helper yet' }, { place: { index: -1, count: 2 } }),
  );
  expect(named('Gengar wanted to run a command')).toBe(group());
  expect(group().dataset.commandId).toBeUndefined();
});
