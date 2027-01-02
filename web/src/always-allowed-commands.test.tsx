import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode, useEffect, useRef } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { AlwaysAllowedCommands } from './always-allowed-commands.tsx';
import type { AlwaysAllowedCommand, Answer, Api } from './types.ts';
import { type AlwaysAllowedList, useAlwaysAllowedCommands } from './use-always-allowed-commands.ts';
import {
  alreadyRemoved,
  done,
  loginEnded,
  noConnection,
  refused,
} from './use-always-allowed-commands-test-answers.ts';

const NOW = new Date(2026, 11, 25, 18, 0);
const PAUSE_MILLISECONDS = 400;
const ROW_HEIGHT = 20;
const scrollIntoView = vi.fn();

const notAllowed = refused(403, 'This account is not allowed');

// Three entries as the server gives them, oldest first.
const oldest = entry('1', 'rm one.txt', new Date(2025, 2, 3, 12, 0));
const middle = entry('2', 'rm two.txt', new Date(2026, 2, 3, 12, 0));
const newest = entry('3', 'rm three.txt', new Date(2026, 11, 25, 9, 5));

function entry(id: string, command: string, created: Date): AlwaysAllowedCommand {
  return { id, command, createdAt: created.toISOString() };
}

// jsdom has no layout: each line of a command is one row, and a box shows as many as it is given.
function heightOf(element: HTMLElement) {
  const lines = element.querySelectorAll('.command-box-line').length;
  const mostLines = Number(element.dataset.mostLines ?? lines);
  return Math.min(lines, mostLines) * ROW_HEIGHT;
}

beforeEach(() => {
  scrollIntoView.mockReset();
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
  vi.useFakeTimers({ now: NOW });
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
    return new DOMRect(0, 0, 272, heightOf(this));
  });
  return () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  };
});

type HostProps = {
  api: Api;
  isReloading?: boolean;
  isOpen?: boolean;
  onBack(): void;
  onDrawn(list: AlwaysAllowedList): void;
};

function Host({ api, isReloading = false, isOpen = true, onBack, onDrawn }: HostProps) {
  const list = useAlwaysAllowedCommands({ api, onLoginEnded: () => {}, onGone: () => {} });
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => onDrawn(list));
  if (!isOpen) return null;
  return (
    <AlwaysAllowedCommands
      list={list}
      isReloading={isReloading}
      backRef={backRef}
      onBack={onBack}
    />
  );
}

// The view on its own reads. Each request waits until the test answers it, numbered from 0.
function setUp() {
  const waitingReads: ((answer: Answer<AlwaysAllowedCommand[]>) => void)[] = [];
  const waitingRemovals: ((answer: Answer<undefined>) => void)[] = [];
  const removeAlwaysAllowedCommand = vi.fn<Api['removeAlwaysAllowedCommand']>(
    () => new Promise((resolve) => waitingRemovals.push(resolve)),
  );
  const api = {
    listAlwaysAllowedCommands: () => new Promise((resolve) => waitingReads.push(resolve)),
    removeAlwaysAllowedCommand,
  } as unknown as Api;
  const onBack = vi.fn();
  let drawn: AlwaysAllowedList | undefined;
  const hostProps: HostProps = {
    api,
    onBack,
    onDrawn: (list) => {
      drawn = list;
    },
  };
  const view = render(<Host {...hostProps} />, { wrapper: StrictMode });
  return {
    removeAlwaysAllowedCommand,
    onBack,
    container: view.container,
    read: () => act(() => void drawn?.read()),
    reloadForLogin: () => view.rerender(<Host {...hostProps} isReloading />),
    close: () => view.rerender(<Host {...hostProps} isOpen={false} />),
    open: () => view.rerender(<Host {...hostProps} />),
    answerRead: (read: number, answer: Answer<AlwaysAllowedCommand[]>) =>
      act(async () => waitingReads[read]?.(answer)),
    answerRemoval: (removal: number, answer: Answer<undefined>) =>
      act(async () => waitingRemovals[removal]?.(answer)),
  };
}

function pass(milliseconds: number) {
  act(() => void vi.advanceTimersByTime(milliseconds));
}

// The time runs from the picture, which comes with the next frame.
function paint() {
  act(() => {
    vi.advanceTimersToNextFrame();
    vi.advanceTimersByTime(1);
  });
}

function passThePause() {
  paint();
  pass(PAUSE_MILLISECONDS);
}

const NONE_YET =
  'No command is always allowed. You can choose it on the card of a waiting command.';

/** The view with these entries, long enough after they came for a press to count. */
async function setUpWith(...entries: AlwaysAllowedCommand[]) {
  const view = setUp();
  view.read();
  await view.answerRead(0, { ok: true, value: entries });
  passThePause();
  return view;
}

function listOf(...entries: AlwaysAllowedCommand[]) {
  return { ok: true, value: entries } as const;
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

function entries() {
  return screen.queryAllByRole('listitem');
}

function entryOf({ command }: AlwaysAllowedCommand) {
  const found = entries().find((item) => item.textContent.includes(command));
  if (!found) throw new Error(`No entry shows ${command}`);
  return found;
}

function statusLine() {
  return screen.getByRole('status').textContent;
}

function skeletonRows(container: HTMLElement) {
  return container.querySelectorAll('.skeleton').length;
}

const INTRODUCTION =
  'These run without asking, in every chat and every run of a loop that has read no code.';

test('the view is a region with a list under its heading', async () => {
  const { onBack, read, answerRead } = setUp();
  // There before the first word, or a screen reader may miss it.
  expect(statusLine()).toBe('');
  read();
  await answerRead(0, listOf(oldest, middle, newest));
  const region = screen.getByRole('region', { name: 'Always allowed commands' });
  const heading = within(region).getByRole('heading', { level: 2 });
  expect(heading.getAttribute('tabindex')).toBe('-1');
  expect(region.firstElementChild).toBe(button('Back'));
  expect(button('Back').nextElementSibling).toBe(heading);

  const box = heading.nextElementSibling;
  expect(box?.firstElementChild?.textContent).toBe(INTRODUCTION);
  expect(box?.contains(within(region).getByRole('list'))).toBe(true);
  expect(entries()).toEqual([entryOf(newest), entryOf(middle), entryOf(oldest)]);

  fireEvent.click(button('Back'));
  expect(onBack).toHaveBeenCalledTimes(1);
});

test('at midnight the time an entry was added becomes its day', async () => {
  await setUpWith(newest);
  act(() => vi.advanceTimersByTime(6 * 3_600_000));
  const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
  const added = entries()[0]?.querySelector('time')?.textContent;
  expect(added).toBe(day.format(new Date(newest.createdAt)));
});

test('an entry shows its command, when it was added and Remove', async () => {
  const long = { ...newest, command: 'one\ntwo\nthree\nfour' };
  await setUpWith(oldest, middle, long);
  const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
  const dayAndYear = new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  const added = entries().map((item) => item.querySelector('time')?.parentElement?.textContent);
  expect(added).toEqual([
    `Added ${time.format(new Date(newest.createdAt))}`,
    `Added ${day.format(new Date(middle.createdAt))}`,
    `Added ${dayAndYear.format(new Date(oldest.createdAt))}`,
  ]);
  expect(button('Remove rm one.txt').textContent).toBe('Remove');

  // Only the long one is cut, after 3 lines, and it opens in place.
  const command = entries()[0]?.querySelector<HTMLElement>('.command-box-command');
  expect(command?.dataset.mostLines).toBe('3');
  fireEvent.click(button('Show the whole command'));
  expect(command?.dataset.mostLines).toBeUndefined();
  expect(screen.queryByRole('button', { name: 'Show the whole command' })).toBeNull();
});

test('a failure stands under its entry', async () => {
  const { answerRemoval } = await setUpWith(oldest, newest);
  fireEvent.click(button('Remove rm one.txt'));
  await answerRemoval(0, notAllowed);
  const failure = within(entryOf(oldest)).getByText('Not removed. This account is not allowed.');
  const line = failure.closest('p');
  expect(line?.querySelector('svg')).not.toBeNull();
  expect(line?.previousElementSibling?.contains(button('Remove rm one.txt'))).toBe(true);
  expect(entryOf(newest).querySelector('svg')).toBeNull();
  // It is brought into view, and the status line alone says it.
  expect(scrollIntoView.mock.contexts.at(-1)).toBe(line);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(statusLine()).toBe('Not removed. This account is not allowed.');
});

test('Remove is named by its command, short and safe', async () => {
  const turning = { ...newest, command: `echo \u202E${'😀'.repeat(80)}` };
  const { answerRemoval } = await setUpWith(turning);
  // The words and the code take 13 of the 80 characters.
  const name = `echo [U+202E]${'😀'.repeat(67)}…`;
  expect(screen.getAllByRole('button').at(-1)?.getAttribute('aria-label')).toBe(`Remove ${name}`);
  fireEvent.click(button(`Remove ${name}`));
  expect(button(`Removing ${name}`).textContent).toBe('Removing');
  await answerRemoval(0, noConnection);
  expect(button(`Remove ${name}`)).toBeDefined();
});

test('a slow load shows the skeleton rows', async () => {
  const { container, read, answerRead } = setUp();
  read();
  expect(screen.getByText(INTRODUCTION)).toBeDefined();
  pass(299);
  expect(skeletonRows(container)).toBe(0);
  pass(1);
  expect(skeletonRows(container)).toBe(5);
  await answerRead(0, listOf(newest));
  expect(skeletonRows(container)).toBe(0);
});

test('the empty list says so', async () => {
  await setUpWith();
  const heading = screen.getByRole('heading', { level: 2 });
  expect(heading.nextElementSibling?.textContent).toBe(NONE_YET);
  expect(screen.queryByRole('list')).toBeNull();
});

test('an empty list that is read again says nothing until the answer', async () => {
  const { container, read, answerRead } = await setUpWith();
  read();
  expect(screen.queryByText(INTRODUCTION)).toBeNull();
  expect(screen.queryByText(NONE_YET)).toBeNull();
  pass(300);
  expect(skeletonRows(container)).toBe(5);
  read();
  expect(screen.queryByText(INTRODUCTION)).toBeNull();
  await answerRead(2, listOf(newest));
  expect(screen.getByText(INTRODUCTION)).toBeDefined();
});

test('a list emptied while it is read says nothing, and after a failed read it is not known', async () => {
  const { read, answerRead, answerRemoval } = await setUpWith(newest);
  fireEvent.click(button('Remove rm three.txt'));
  read();
  await answerRemoval(0, done);
  expect(screen.queryByText(INTRODUCTION)).toBeNull();
  await answerRead(1, noConnection);
  read();
  expect(screen.getByText(INTRODUCTION)).toBeDefined();
});

test('a list that did not load can be tried again', async () => {
  const { read, answerRead } = await setUpWith(newest);
  read();
  await answerRead(1, noConnection);
  expect(screen.getByRole('alert').textContent).toBe('The list did not load.');
  expect(screen.getByRole('alert').querySelector('svg')).not.toBeNull();
  expect(entries()).toEqual([]);
  expect(screen.queryByText(INTRODUCTION)).toBeNull();

  const retry = button('Try again');
  retry.focus();
  fireEvent.click(retry);
  expect(document.activeElement).toBe(button('Back'));
  expect(screen.queryByRole('alert')).toBeNull();
  await answerRead(2, listOf(newest));
  expect(entries()).toHaveLength(1);
});

test('a reload for a login shows no failure', async () => {
  const view = await setUpWith(newest);
  const { container, reloadForLogin, read, answerRead, answerRemoval } = view;
  fireEvent.click(button('Remove rm three.txt'));
  await answerRemoval(0, loginEnded);
  expect(statusLine()).toBe('Not removed. Your login has ended.');
  reloadForLogin();
  expect(statusLine()).toBe('');
  expect(screen.queryByText('Not removed. Your login has ended.')).toBeNull();
  // Nothing says that it was removed, and nothing offers another try while the page goes.
  expect(button('Removing rm three.txt').getAttribute('aria-disabled')).toBe('true');
  passThePause();
  fireEvent.click(button('Removing rm three.txt'));
  expect(view.removeAlwaysAllowedCommand).toHaveBeenCalledTimes(1);

  read();
  await answerRead(1, loginEnded);
  expect(screen.queryByRole('alert')).toBeNull();
  pass(300);
  expect(skeletonRows(container)).toBe(5);
});

test('Removing keeps the focus and takes no press', async () => {
  const { removeAlwaysAllowedCommand } = await setUpWith(newest);
  const remove = button('Remove rm three.txt');
  expect(remove.getAttribute('aria-disabled')).toBe('false');
  remove.focus();
  fireEvent.click(remove);
  expect(remove.textContent).toBe('Removing');
  expect(remove.getAttribute('aria-disabled')).toBe('true');
  expect(document.activeElement).toBe(remove);
  pass(PAUSE_MILLISECONDS);
  fireEvent.click(remove);
  expect(removeAlwaysAllowedCommand.mock.calls).toEqual([['3']]);
});

test('a removed entry is announced once', async () => {
  const { close, open, answerRead, answerRemoval } = await setUpWith(oldest, middle, newest);
  fireEvent.click(button('Remove rm three.txt'));
  fireEvent.click(button('Remove rm two.txt'));
  await answerRemoval(0, done);
  expect(entries()).toEqual([entryOf(middle), entryOf(oldest)]);
  expect(statusLine()).toBe('Removed');
  const word = screen.getByRole('status').firstElementChild;

  // The same word for the second entry is a new one, and a read adds none.
  await answerRemoval(1, alreadyRemoved);
  const secondWord = screen.getByRole('status').firstElementChild;
  expect(secondWord?.textContent).toBe('Removed');
  expect(secondWord).not.toBe(word);
  await answerRead(1, listOf());
  expect(screen.getByRole('status').firstElementChild).toBe(secondWord);

  // The view opened again does not say it anew.
  close();
  open();
  expect(statusLine()).toBe('');
});

test('the focus moves on from a removed entry', async () => {
  const { read, answerRead, answerRemoval } = await setUpWith(oldest, middle, newest);
  button('Remove rm two.txt').focus();
  fireEvent.click(button('Remove rm two.txt'));
  await answerRemoval(0, done);
  expect(document.activeElement).toBe(button('Remove rm one.txt'));

  // The last one has none after it.
  passThePause();
  fireEvent.click(button('Remove rm one.txt'));
  await answerRemoval(1, done);
  expect(document.activeElement).toBe(button('Remove rm three.txt'));

  read();
  await answerRead(1, listOf());
  expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2 }));
});

test('the focus skips the entries that go together', async () => {
  const { read, answerRead } = await setUpWith(oldest, middle, newest);
  button('Remove rm three.txt').focus();
  read();
  await answerRead(1, listOf(oldest));
  expect(document.activeElement).toBe(button('Remove rm one.txt'));
});

test('a focus elsewhere stays there', async () => {
  const { answerRemoval } = await setUpWith(oldest, newest);
  fireEvent.click(button('Remove rm three.txt'));
  button('Back').focus();
  await answerRemoval(0, done);
  expect(document.activeElement).toBe(button('Back'));
});

test('the focus goes to the heading when the whole list goes', async () => {
  const { read, answerRead } = await setUpWith(oldest, newest);
  button('Remove rm one.txt').focus();
  read();
  await answerRead(1, noConnection);
  const heading = screen.getByRole('heading', { level: 2 });
  expect(document.activeElement).toBe(heading);

  // Try again goes when something else has the list read.
  button('Try again').focus();
  read();
  expect(document.activeElement).toBe(heading);
});

/** Remove of the oldest entry counts from the 400th millisecond after the picture on. */
function expectPauseOf(remove: ReturnType<typeof vi.fn>) {
  const before = remove.mock.calls.length;
  fireEvent.click(button('Remove rm one.txt'));
  paint();
  pass(PAUSE_MILLISECONDS - 1);
  fireEvent.click(button('Remove rm one.txt'));
  expect(remove).toHaveBeenCalledTimes(before);
  pass(1);
  fireEvent.click(button('Remove rm one.txt'));
  expect(remove).toHaveBeenCalledTimes(before + 1);
  expect(remove).toHaveBeenLastCalledWith('1');
}

test.each([
  ['a 204', done],
  ['a 404', alreadyRemoved],
])('Remove takes no press just after the list changed: %s', async (_name, answer) => {
  const view = await setUpWith(oldest, newest);
  fireEvent.click(button('Remove rm three.txt'));
  pass(1000);
  await view.answerRemoval(0, answer);
  expectPauseOf(view.removeAlwaysAllowedCommand);
});

test.each([
  ['an entry went', [oldest]],
  ['an entry came', [oldest, middle, newest]],
  ['one went and another came', [oldest, middle]],
])('Remove takes no press just after the list changed: a read, %s', async (_name, entriesRead) => {
  const { read, answerRead, removeAlwaysAllowedCommand } = await setUpWith(oldest, newest);
  read();
  await answerRead(1, listOf(...entriesRead));
  expectPauseOf(removeAlwaysAllowedCommand);
});

test('Remove takes no press just after the view opened or first showed the list', async () => {
  const { read, answerRead, close, open, removeAlwaysAllowedCommand } = setUp();
  read();
  pass(1000);
  await answerRead(0, listOf(oldest));
  // Nothing is sent, so the entry stands as it was when the view opens again.
  fireEvent.click(button('Remove rm one.txt'));
  expect(removeAlwaysAllowedCommand).not.toHaveBeenCalled();
  pass(1000);
  close();
  open();
  expectPauseOf(removeAlwaysAllowedCommand);
});

/** A press that the browser handles so late that the 400 ms would be over. */
function pressLate(name: string) {
  const now = performance.now() + 500;
  const clock = vi.spyOn(performance, 'now').mockReturnValue(now);
  fireEvent.click(button(name));
  clock.mockRestore();
}

test('no press on Remove counts before the changed list is painted', async () => {
  const view = await setUpWith(oldest, middle, newest);
  fireEvent.click(button('Remove rm three.txt'));
  fireEvent.click(button('Remove rm two.txt'));
  await view.answerRemoval(0, done);
  pressLate('Remove rm one.txt');

  // The second change comes between the frame of the first and its picture.
  act(() => void vi.advanceTimersToNextFrame());
  await view.answerRemoval(1, done);
  pass(1);
  pressLate('Remove rm one.txt');
  expect(view.removeAlwaysAllowedCommand.mock.calls).toEqual([['3'], ['2']]);
  expectPauseOf(view.removeAlwaysAllowedCommand);
});

test('a read that changes nothing holds back no press', async () => {
  const { read, answerRead, removeAlwaysAllowedCommand } = await setUpWith(oldest, newest);
  read();
  await answerRead(1, listOf(oldest, newest));
  fireEvent.click(button('Remove rm one.txt'));
  expect(removeAlwaysAllowedCommand).toHaveBeenCalledTimes(1);
});

test('nor after a failure or an opened box', async () => {
  const long = { ...newest, command: 'one\ntwo\nthree\nfour' };
  const { answerRemoval, removeAlwaysAllowedCommand } = await setUpWith(oldest, middle, long);
  fireEvent.click(button('Remove rm two.txt'));
  await answerRemoval(0, notAllowed);
  expectPauseOf(removeAlwaysAllowedCommand);
  await answerRemoval(1, notAllowed);

  // A press on another entry takes its failure away.
  passThePause();
  fireEvent.click(button('Remove rm two.txt'));
  expectPauseOf(removeAlwaysAllowedCommand);
  await answerRemoval(3, notAllowed);

  passThePause();
  fireEvent.click(button('Show the whole command'));
  expectPauseOf(removeAlwaysAllowedCommand);
});

test('a held Enter removes one entry', async () => {
  await setUpWith(oldest, newest);
  const remove = button('Remove rm three.txt');
  // `fireEvent` gives false where the default, which is the click, was prevented.
  expect(fireEvent.keyDown(remove, { key: 'Enter' })).toBe(true);
  expect(fireEvent.keyDown(remove, { key: 'Enter', repeat: true })).toBe(false);
  expect(fireEvent.keyDown(button('Back'), { key: 'Enter', repeat: true })).toBe(false);
});

test('the empty list says how to fill it', async () => {
  await setUpWith();
  expect(screen.getByText(NONE_YET)).toBeDefined();
});
