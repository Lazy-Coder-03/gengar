import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, test, vi } from 'vitest';
import {
  ALWAYS_ALLOW_STEP_CLOSED,
  ALWAYS_ALLOW_STEP_OPENED,
  useAlwaysAllowStep,
} from './always-allow-step-state.ts';
import { CommandCard } from './command-card.tsx';
import { InLoopRun } from './command-card-state.ts';
import { createDrafts } from './drafts.ts';
import type { ExplanationState } from './explanation-state.ts';
import { Reply } from './reply.tsx';
import type { Answer, Api, ChatMessage, Command, Decision } from './types.ts';
import { useChat } from './use-chat.ts';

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

type CardProps = { changes: Partial<Command>; shown: Shown };

function Card({ changes, shown }: CardProps) {
  const command = { ...WAITING, ...changes };
  const step = useAlwaysAllowStep(command, shown.pending);
  return (
    <CommandCard
      command={command}
      alwaysAllowStep={step}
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

function card(changes: Partial<Command> = {}, shown: Shown = {}) {
  return <Card changes={changes} shown={shown} />;
}

function group() {
  return screen.getByRole('group', { name: /^Gengar want/ });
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

const OPENS_STEP = 'Always allow this command';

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
  expect(rowSentence()).toBe(OPENS_STEP);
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
    'DenyAllowAlways allow this command',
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
  // Its start again, for a view that is lower than the notice.
  expect(scrollIntoView.mock.contexts).toEqual([first, first.querySelector('[data-start]')]);
  expect(scrollIntoView.mock.calls).toEqual([[{ block: 'nearest' }], [{ block: 'nearest' }]]);
  // Later drawings leave the list where the owner scrolled it.
  rerender(card({}, { notice: 'Not allowed. The command still waits.', isChatBusy: true }));
  expect(scrollIntoView).toHaveBeenCalledTimes(2);
  rerender(card({}, { notice: 'Not denied. The command still waits.' }));
  expect(scrollIntoView).toHaveBeenCalledTimes(4);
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

test('an Always allow on its way shows its step', () => {
  const { rerender } = render(card({}, { pending: 'always-allow' }));
  wait(5000);
  expect(isReady('Allowing')).toBe(false);
  expect(isReady('Cancel')).toBe(false);
  expect(rowSentence()).toBe('');
  expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  // The button says it, whatever else Always allow would wait for.
  rerender(card({}, { pending: 'always-allow', isChatBusy: true }));
  expect(rowSentence()).toBe('');
  expect(scrollIntoView).not.toHaveBeenCalled();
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

const CONSEQUENCE =
  'It runs now, and from then on without asking, in every chat and every run of a loop that has read no code. This covers exactly this text. If it starts a script, the script also runs after it was changed.';
const WAY_BACK =
  'To be asked again, remove it under “Always allowed commands”, below the chat list.';

function openStep() {
  fireEvent.click(button(OPENS_STEP));
}

function namesOfButtons() {
  return screen.getAllByRole('button').map((each) => each.textContent);
}

test('a card without the offer of Always allow says why', () => {
  const { rerender } = render(card({ ...PRINTER, canAlwaysAllow: false }));
  wait(800);
  expect(rowSentence()).toBe('A command like this always asks.');
  expect(namesOfButtons()).toEqual(['Deny', 'Allow']);
  rerender(card({ waitsBecause: 'code_was_read', canAlwaysAllow: false }));
  expect(rowSentence()).toBe('It cannot be always allowed in a chat that has read code.');
  expect(namesOfButtons()).toEqual(['Deny', 'Allow']);
  rerender(card({ isAlwaysAllowed: true }));
  const sentence = 'You always allow this command now, but this one asked before that.';
  expect(rowSentence()).toBe(sentence);
  expect(namesOfButtons()).toEqual(['Deny', 'Allow']);
  expect(descriptionOf('Allow')).toContain(sentence);
});

test('the step says its consequence over Cancel and Always allow', () => {
  render(card());
  openStep();
  expect(onDecide).not.toHaveBeenCalled();
  const step = screen.getByRole('group', { name: OPENS_STEP });
  expect(group().contains(step)).toBe(true);
  expect([...step.children].map((part) => part.textContent)).toEqual([
    `${CONSEQUENCE}${WAY_BACK}`,
    'CancelAlways allow',
  ]);
  expect(namesOfButtons()).toEqual(['Cancel', 'Always allow']);
  for (const name of ['Cancel', 'Always allow']) {
    expect(descriptionOf(name)).toEqual([CONSEQUENCE, WAY_BACK]);
  }
  expect(screen.getByText('ls notes')).toBeDefined();
  // The second one matters where the step is higher than the view.
  const start = step.querySelector('[data-start]');
  expect(scrollIntoView.mock.contexts).toEqual([step, start]);
});

test('a held Enter opens the step once', () => {
  render(card());
  const opener = button(OPENS_STEP);
  // `fireEvent` gives false where the default, which is the click, was prevented.
  expect(fireEvent.keyDown(opener, { key: 'Enter' })).toBe(true);
  expect(fireEvent.keyDown(opener, { key: 'Enter', repeat: true })).toBe(false);
  opener.focus();
  fireEvent.click(opener);
  wait(5000);
  fireEvent.keyDown(document.activeElement as Element, { key: 'Enter', repeat: true });
  expect(namesOfButtons()).toEqual(['Cancel', 'Always allow']);
  expect(onDecide).not.toHaveBeenCalled();
});

test('a Space opens the step only where it went down', () => {
  render(card());
  const opener = button(OPENS_STEP);
  // One that is held on Cancel closes the step, and goes on here.
  expect(fireEvent.keyDown(opener, { key: ' ', repeat: true })).toBe(false);
  expect(fireEvent.keyUp(opener, { key: ' ' })).toBe(false);
  expect(fireEvent.keyDown(opener, { key: ' ' })).toBe(true);
  expect(fireEvent.keyUp(opener, { key: ' ' })).toBe(true);
  expect(fireEvent.keyUp(opener, { key: ' ' })).toBe(false);
  expect(fireEvent.keyUp(opener, { key: 'Tab' })).toBe(true);
});

/** Whatever way a press can come. */
function pressInEveryWay(name: string) {
  tap(button(name));
  fireEvent.keyDown(button(name), { key: 'Enter' });
  fireEvent.keyDown(button(name), { key: ' ' });
  fireEvent.click(button(name));
}

// Every button stands at the same place here, so only their coming makes them wait.
test('no button counts for 800 ms after the step opened', () => {
  render(card());
  wait(5000);
  openStep();
  wait(799);
  pressInEveryWay('Cancel');
  pressInEveryWay('Always allow');
  expect(namesOfButtons()).toEqual(['Cancel', 'Always allow']);
  expect(onDecide).not.toHaveBeenCalled();
  wait(800);
  tap(button('Always allow'));
  tap(button('Always allow'));
  expect(onDecide.mock.calls).toEqual([['always-allow']]);
});

const click = (element: Element) => fireEvent.click(element, { detail: 1 });
const enter = { key: 'Enter' };
const space = { key: ' ' };
// How each begins, and how it ends.
const waysToPress: [string, (element: Element) => void, (element: Element) => void][] = [
  ['a click', fireEvent.pointerDown, click],
  ['no click, as on a phone', fireEvent.pointerDown, fireEvent.pointerUp],
  ['a scroll', fireEvent.pointerDown, fireEvent.pointerCancel],
  ['Enter', (each) => fireEvent.keyDown(each, enter), (each) => fireEvent.keyUp(each, enter)],
  ['Space', (each) => fireEvent.keyDown(each, space), (each) => fireEvent.keyUp(each, space)],
];

test.each(waysToPress)('Always allow counts only after 800 ms without a press: %s', (_, press) => {
  render(card());
  openStep();
  for (const gap of [799, 400, 400, 400, 200, 200, 200, 200, 200, 799]) {
    wait(gap);
    press(button('Always allow'));
  }
  expect(isReady('Cancel')).toBe(true);
  wait(400);
  fireEvent.keyDown(button('Always allow'), { key: 'Tab' });
  wait(399);
  expect(isReady('Always allow')).toBe(false);
  expect(onDecide).not.toHaveBeenCalled();
  wait(1);
  tap(button('Always allow'));
  expect(onDecide.mock.calls).toEqual([['always-allow']]);
});

test.each(waysToPress)('a long early press ends with a new wait: %s', (_, begin, end) => {
  render(card());
  openStep();
  wait(700);
  begin(button('Always allow'));
  wait(900);
  end(button('Always allow'));
  wait(799);
  tap(button('Always allow'));
  wait(800);
  // The page came back meanwhile, so this one does not count either.
  fireEvent.pointerDown(button('Always allow'));
  fireEvent(window, new Event('focus'));
  wait(900);
  click(button('Always allow'));
  wait(799);
  expect(isReady('Always allow')).toBe(false);
  expect(onDecide).not.toHaveBeenCalled();
});

test('an early press on Cancel, Deny or Allow does not start its wait anew', () => {
  render(card());
  openStep();
  wait(700);
  tap(button('Cancel'));
  wait(100);
  tap(button('Cancel'));
  wait(700);
  tap(button('Deny'));
  tap(button('Allow'));
  wait(100);
  expect(isReady('Deny')).toBe(true);
  tap(button('Allow'));
  expect(onDecide.mock.calls).toEqual([['allow']]);
});

test('no button counts for 800 ms after the step opened: nor after Cancel', () => {
  render(card());
  openStep();
  wait(5000);
  tap(button('Cancel'));
  expect(namesOfButtons()).toEqual(['Deny', 'Allow', OPENS_STEP]);
  wait(799);
  pressInEveryWay('Deny');
  pressInEveryWay('Allow');
  expect(onDecide).not.toHaveBeenCalled();
  wait(1);
  tap(button('Allow'));
  expect(onDecide.mock.calls).toEqual([['allow']]);
});

test('a double tap opens the step and allows nothing', () => {
  render(card());
  wait(5000);
  tap(button(OPENS_STEP));
  for (const name of ['Always allow', 'Cancel', 'Always allow']) {
    wait(250);
    tap(button(name));
  }
  expect(namesOfButtons()).toEqual(['Cancel', 'Always allow']);
  expect(onDecide).not.toHaveBeenCalled();
});

test('Escape closes only the step', () => {
  const notice = 'Not allowed. The command still waits.';
  const { rerender } = render(card({}, { notice }));
  openStep();
  fireEvent.keyDown(document.body, { key: 'Escape' });
  fireEvent.keyDown(group(), { key: 'Tab' });
  expect(namesOfButtons()).toEqual(['Cancel', 'Always allow']);
  // At once, and from anywhere in the card.
  group().focus();
  fireEvent.keyDown(group(), { key: 'Escape' });
  expect(namesOfButtons()).toEqual(['Deny', 'Allow', OPENS_STEP]);
  expect(document.activeElement).toBe(button(OPENS_STEP));
  expect(screen.getByRole('alert').textContent).toBe(notice);

  rerender(card({}, { pending: 'always-allow' }));
  button('Allowing').focus();
  fireEvent.keyDown(button('Allowing'), { key: 'Escape' });
  expect(namesOfButtons()).toEqual(['Cancel', 'Allowing']);
  expect(document.activeElement).toBe(button('Allowing'));
});

test('the focus goes to Cancel and back', () => {
  render(card());
  button(OPENS_STEP).focus();
  openStep();
  expect(document.activeElement).toBe(button('Cancel'));
  wait(800);
  fireEvent.keyDown(button('Cancel'), { key: 'Enter' });
  expect(document.activeElement).toBe(button(OPENS_STEP));
});

test('the step closes when its command gets on the list elsewhere', () => {
  const { rerender } = render(card());
  button(OPENS_STEP).focus();
  openStep();
  const focus = vi.spyOn(group(), 'focus');
  rerender(card({ isAlwaysAllowed: true }));
  expect(namesOfButtons()).toEqual(['Deny', 'Allow']);
  expect(rowSentence()).toMatch(/^You always allow this command now/);
  // The way back is not there now, so the card takes the focus and the list stays.
  expect(document.activeElement).toBe(group());
  expect(focus.mock.calls).not.toEqual([]);
  for (const [options] of focus.mock.calls) expect(options).toEqual({ preventScroll: true });
  // A removal elsewhere opens nothing.
  rerender(card());
  expect(namesOfButtons()).toEqual(['Deny', 'Allow', OPENS_STEP]);

  rerender(card({ isAlwaysAllowed: true }, { pending: 'always-allow' }));
  expect(namesOfButtons()).toEqual(['Cancel', 'Allowing']);
});

test('the focus goes to Cancel and back: a focus elsewhere stays', () => {
  const field = document.createElement('input');
  document.body.append(field);
  field.focus();
  render(card());
  openStep();
  expect(document.activeElement).toBe(field);
  wait(800);
  tap(button('Cancel'));
  expect(document.activeElement).toBe(field);
  field.remove();
  openStep();
  expect(document.activeElement).toBe(document.body);
});

test('the focus goes to Cancel and back: after a refusal', () => {
  const { rerender } = render(card());
  openStep();
  button('Always allow').focus();
  rerender(card({}, { pending: 'always-allow' }));
  expect(document.activeElement).toBe(button('Allowing'));
  rerender(card({}, { notice: 'Not allowed. The command still waits.' }));
  expect(namesOfButtons()).toEqual(['Deny', 'Allow', OPENS_STEP]);
  expect(document.activeElement).toBe(button(OPENS_STEP));
  // The button that opens the step can go as well.
  rerender(card({}, { isChatBusy: true }));
  expect(document.activeElement).toBe(group());
});

test.each<[string, Partial<Command>, Shown]>([
  ['You can allow it once the reply has ended.', {}, { isChatBusy: true }],
  ['You can allow it once your other decision has arrived.', {}, { isOtherDecisionPending: true }],
  ['You can allow it once there is an explanation.', { explanation: null }, {}],
  ['Show the whole command before you allow it.', { command: LONG_COMMAND }, {}],
])('an open step says why it is blocked: %s', (sentence, changes, shown) => {
  const { rerender } = render(card());
  openStep();
  wait(800);
  expect(isReady('Always allow')).toBe(true);
  rerender(card(changes, shown));
  expect(rowSentence()).toBe(sentence);
  expect(descriptionOf('Always allow')).toEqual([CONSEQUENCE, WAY_BACK, sentence]);
  wait(5000);
  pressInEveryWay('Always allow');
  expect(isReady('Always allow')).toBe(false);
  expect(isReady('Cancel')).toBe(true);
  expect(onDecide).not.toHaveBeenCalled();

  rerender(card());
  expect(rowSentence()).toBe('');
  wait(799);
  pressInEveryWay('Always allow');
  expect(onDecide).not.toHaveBeenCalled();
  wait(800);
  tap(button('Always allow'));
  expect(onDecide.mock.calls).toEqual([['always-allow']]);
});

test('two cards open side by side', () => {
  render(
    <>
      <div data-testid="one">{card({ id: 'command-1' })}</div>
      <div data-testid="two">{card({ id: 'command-2' })}</div>
    </>,
  );
  const inCard = (id: string) => within(screen.getByTestId(id));
  const open = (id: string) =>
    fireEvent.click(inCard(id).getByRole('button', { name: OPENS_STEP }));
  open('one');
  expect(inCard('two').queryByText(CONSEQUENCE)).toBeNull();
  open('two');
  expect(screen.getAllByText(CONSEQUENCE)).toHaveLength(2);
  fireEvent.keyDown(inCard('one').getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
  expect(inCard('one').queryByText(CONSEQUENCE)).toBeNull();
  expect(inCard('two').getByText(CONSEQUENCE)).toBeDefined();
});

test('the step tells of its coming and going, and of nothing else', () => {
  const told: string[] = [];
  const hear = ({ type }: Event) => told.push(type);
  const events = [ALWAYS_ALLOW_STEP_OPENED, ALWAYS_ALLOW_STEP_CLOSED];
  for (const type of events) document.addEventListener(type, hear);
  const { rerender, unmount } = render(card());
  openStep();
  rerender(card({}, { pending: 'always-allow' }));
  expect(told).toEqual([ALWAYS_ALLOW_STEP_OPENED]);
  rerender(card());
  expect(told).toEqual(events);
  unmount();
  // As in a chat that is opened again.
  render(card({}, { pending: 'always-allow' }));
  expect(told).toEqual(events);
  for (const type of events) document.removeEventListener(type, hear);
});

function cardInRun(changes: Partial<Command> = {}, shown: Shown = {}) {
  return <InLoopRun value={true}>{card(changes, shown)}</InLoopRun>;
}

function cardOfLoop() {
  return screen.getByRole('group', { name: /^This loop want/ });
}

test('the card of a loop says who asks, and that its run has read code', () => {
  const { rerender } = render(cardInRun({ waitsBecause: 'code_was_read' }));
  expect(screen.getByRole('heading', { level: 3 }).textContent).toBe(
    'This loop wants to run a command',
  );
  expect(cardOfLoop().textContent).toContain(
    'It waits because this run has read code from a repository. Every command in it asks first.',
  );
  rerender(card({ waitsBecause: 'code_was_read' }));
  expect(group().textContent).toContain(
    'It waits because this chat has read code from a repository. Every command here asks first until the chat is cleared.',
  );
});

test("a run's card names no chat", () => {
  const reasons = ['code_was_read', 'delete', 'send', 'asked_by_agent'];
  for (const waitsBecause of reasons) {
    const { unmount } = render(cardInRun({ waitsBecause, canAlwaysAllow: false }));
    wait(800);
    expect(rowSentence()).toBe('It cannot be always allowed in a run that has read code.');
    expect(cardOfLoop().textContent).not.toContain('chat');
    unmount();
  }
});

test.each<[string, NonNullable<Command['loopClosed']>, string]>([
  ['the loop ended', 'ended', 'The loop has ended'],
  ['the loop was deleted', 'deleted', 'The loop was deleted'],
  ['the run ended', 'run_ended', 'This run has ended'],
])('%s', (_, loopClosed, reason) => {
  const notice = `Not allowed. ${reason}, so this command cannot be allowed. The command still waits.`;
  const { rerender } = render(cardInRun({}, { notice }));
  expect(namesOfButtons()).toEqual(['Deny', 'Allow', OPENS_STEP]);
  rerender(cardInRun({ loopClosed }, { notice }));
  wait(5000);
  expect(screen.queryAllByRole('button')).toHaveLength(0);
  const parts = [...cardOfLoop().children].map((part) => part.textContent);
  // It no longer waits, so neither the notice nor the reason why it waited stays.
  expect(parts).toEqual([
    'This loop wanted to run a command',
    'It lists the files.Written by a small model. It can be wrong: what counts is the command below.',
    'ls notes',
    `${reason}, so this command cannot be allowed. It has not run.`,
  ]);
  // The owner who pressed Allow hears why, and nobody else is told.
  expect(screen.getByRole('alert').textContent).toBe(parts.at(-1));
  rerender(cardInRun({ loopClosed }));
  expect(screen.queryByRole('alert')).toBeNull();
});

test('sudo in a run', () => {
  const sentence =
    'Gengar has no sudo helper yet, so this command cannot be allowed. It has not run.';
  const { rerender } = render(cardInRun(CANNOT_RUN));
  expect(screen.queryAllByRole('button')).toHaveLength(0);
  expect(cardOfLoop().lastChild?.textContent).toBe(sentence);
  // The reason that held all along, also once the run has ended.
  rerender(cardInRun({ ...CANNOT_RUN, loopClosed: 'run_ended' }));
  expect(screen.queryAllByRole('button')).toHaveLength(0);
  expect(cardOfLoop().lastChild?.textContent).toBe(sentence);
});

const decideCommand = vi.fn<Api['decideCommand']>();
const drafts = createDrafts();

/** The reply of a run with its card, in a chat whose server refuses each Allow. */
function ReplyOfRun() {
  const asked: ChatMessage = {
    id: '2',
    role: 'assistant',
    text: '',
    status: 'done',
    error: null,
    lastEventNumber: null,
    sendId: null,
    createdAt: WAITING.createdAt,
    files: [],
    toolCalls: [],
    commands: [WAITING],
    model: null,
    effort: null,
    costUsd: null,
    usage: null,
    contextUse: null,
  };
  const api: Partial<Api> = {
    readChat: async () => ({ ok: true, value: [asked] }),
    readMemorySaves: async () => ({ ok: true, value: [] }),
    decideCommand,
  };
  const chat = useChat('40', {
    api: api as Api,
    openReplyStream: () => () => {},
    drafts,
    newSendId: () => 'never sent',
    onChatCreated() {},
    onLoginEnded() {},
  });
  return (
    <InLoopRun value={true}>
      {chat.messages.map((message) => (
        <Reply key={message.key} message={message} chat={chat} onNewChat={() => {}} />
      ))}
    </InLoopRun>
  );
}

async function pass(milliseconds: number) {
  await act(() => vi.advanceTimersByTimeAsync(milliseconds));
}

/** Presses Allow in a run whose server answers 409 with this sentence. */
async function pressRefusedAllow(sentence: string) {
  const refused: Answer<never> = {
    ok: false,
    failure: { kind: 'refused', status: 409, sentence },
  };
  decideCommand.mockReset();
  decideCommand.mockResolvedValue(refused);
  render(<ReplyOfRun />);
  await pass(0);
  await pass(800);
  tap(button('Allow'));
  await pass(0);
  expect(decideCommand).toHaveBeenCalledOnce();
}

const AT_OWN_LIMIT =
  'This loop is at its limit of $5.00. Raise it under Edit, then press Allow again';
const MONEY_IS_HELD =
  'A run or a reply under way holds the money that is left. Press Allow again when it has ended';
const REFUSALS = [
  AT_OWN_LIMIT,
  'All loops are at their limit of $50.00. Raise it under Loops, then press Allow again',
  'The credit of this month is used up. Press Allow again from Mon 1 Feb 2027, 05:30',
  MONEY_IS_HELD,
];

test.each([
  ['at its limit', AT_OWN_LIMIT],
  ['a run or a reply under way holds the money', MONEY_IS_HELD],
])('%s', async (_, sentence) => {
  await pressRefusedAllow(sentence);
  expect(screen.getByRole('alert').textContent).toBe(
    `Not allowed. ${sentence}. The command still waits.`,
  );
  expect(namesOfButtons()).toEqual(['Deny', 'Allow', OPENS_STEP]);
  await pass(800);
  tap(button('Allow'));
  await pass(0);
  expect(decideCommand).toHaveBeenCalledTimes(2);
});

test.each(REFUSALS)('no Not allowed twice and no two full stops: %s', async (sentence) => {
  await pressRefusedAllow(sentence);
  const words = screen.getByRole('alert').textContent ?? '';
  expect(words.match(/not allowed/gi)).toHaveLength(1);
  expect(words).not.toMatch(/\.\s*\./);
});
