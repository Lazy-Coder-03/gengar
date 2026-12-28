import { act, renderHook } from '@testing-library/react';
import { type KeyboardEvent, StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CommandName } from './commands.ts';
import { useCommandList } from './use-command-list.ts';

const every: CommandName[] = ['clear', 'compact', 'context', 'model', 'effort'];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

type Pressed = {
  shiftKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
};

function keyEvent(key: string, { isComposing = false, ...pressed }: Pressed = {}) {
  const event = { key, ...pressed, nativeEvent: { isComposing }, preventDefault: vi.fn() };
  return event as unknown as KeyboardEvent<HTMLTextAreaElement>;
}

function openList(text: string, hasFocus = true) {
  const onUse = vi.fn<(name: CommandName) => void>();
  const view = renderHook(
    (props: { chatKey: string; text: string; hasFocus: boolean }) =>
      useCommandList({ ...props, offered: every, onUse }),
    { initialProps: { chatKey: 'one', text, hasFocus }, wrapper: StrictMode },
  );
  let shown = { chatKey: 'one', text, hasFocus };
  return {
    onUse,
    get now() {
      return view.result.current;
    },
    show(next: Partial<typeof shown>) {
      shown = { ...shown, ...next };
      view.rerender(shown);
    },
    press(key: string, pressed?: Pressed) {
      const event = keyEvent(key, pressed);
      let isUsed = false;
      act(() => {
        isUsed = view.result.current.pressKey(event);
      });
      expect(event.preventDefault).toHaveBeenCalledTimes(isUsed ? 1 : 0);
      return isUsed;
    },
  };
}

function wait(milliseconds: number) {
  act(() => {
    vi.advanceTimersByTime(milliseconds);
  });
}

test('the mark goes round', () => {
  const list = openList('/c');
  expect(list.now.rows.map((row) => row.name)).toEqual(['clear', 'compact', 'context']);
  expect(list.now.markedName).toBe('clear');

  expect(list.press('ArrowUp')).toBe(true);
  expect(list.now.markedName).toBe('context');
  expect(list.press('ArrowDown')).toBe(true);
  expect(list.now.markedName).toBe('clear');
  list.press('ArrowDown');
  expect(list.now.markedName).toBe('compact');
});

test('the first match is marked after each change', () => {
  const list = openList('/c');
  list.press('ArrowDown');

  list.show({ text: '/co' });
  expect(list.now.markedName).toBe('compact');

  list.press('ArrowDown');
  list.show({ text: '/c' });
  expect(list.now.markedName).toBe('clear');
});

test('Enter uses the marked row', () => {
  // A phone, whose Enter otherwise starts a new line.
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
  const list = openList('/c');
  list.press('ArrowDown');

  expect(list.press('Enter')).toBe(true);
  expect(list.onUse.mock.calls).toEqual([['compact']]);
  vi.unstubAllGlobals();
});

test('a press on a row uses that row', () => {
  const list = openList('/');

  act(() => list.now.pressRow('effort'));

  expect(list.onUse.mock.calls).toEqual([['effort']]);
});

test('every other key is not the list’s', () => {
  const list = openList('/c');

  for (const key of ['a', 'Tab', 'Backspace', 'ArrowLeft', 'ArrowRight', 'Home', 'End']) {
    expect(list.press(key), key).toBe(false);
  }
  expect(list.press('Enter', { shiftKey: true })).toBe(false);
  expect(list.press('ArrowDown', { shiftKey: true })).toBe(false);
  expect(list.press('ArrowUp', { ctrlKey: true })).toBe(false);
  expect(list.press('ArrowUp', { altKey: true })).toBe(false);
  expect(list.press('ArrowDown', { metaKey: true })).toBe(false);
  expect(list.now.markedName).toBe('clear');
  expect(list.onUse).not.toHaveBeenCalled();
});

test('an input method’s Enter is not the list’s', () => {
  const list = openList('/c');

  for (const key of ['Enter', 'Escape', 'ArrowDown']) {
    expect(list.press(key, { isComposing: true }), key).toBe(false);
  }
  // Safari tells it only by the key code.
  expect(list.press('Enter', { keyCode: 229 })).toBe(false);
  expect(list.onUse).not.toHaveBeenCalled();
  expect(list.now.isOpen).toBe(true);
});

test('without a match only Escape is the list’s', () => {
  const list = openList('/zz');
  expect(list.now).toMatchObject({ isOpen: true, rows: [], markedName: undefined });

  for (const key of ['Enter', 'ArrowDown', 'ArrowUp']) {
    expect(list.press(key), key).toBe(false);
  }
  expect(list.press('Escape')).toBe(true);
  expect(list.now.isOpen).toBe(false);
});

test('Escape closes until the slash is typed again', () => {
  const list = openList('/c');

  expect(list.press('Escape')).toBe(true);
  expect(list.now).toMatchObject({ isOpen: false, rows: [], markedName: undefined });
  expect(list.press('Enter')).toBe(false);
  expect(list.press('Escape')).toBe(false);

  list.show({ text: '/co' });
  list.show({ hasFocus: false });
  list.show({ hasFocus: true });
  expect(list.now.isOpen).toBe(false);

  list.show({ text: '' });
  list.show({ text: '/' });
  expect(list.now.isOpen).toBe(true);
});

test('a slash typed over the whole text opens the list again', () => {
  const list = openList('/c');
  list.press('Escape');

  list.show({ text: '/' });

  expect(list.now.isOpen).toBe(true);
});

test('typing on after Escape keeps it closed', () => {
  const list = openList('/c');
  list.press('Escape');

  list.show({ text: '/co' });
  list.show({ text: '/context' });
  expect(list.now.isOpen).toBe(false);

  // The same for a slash that stands alone already.
  list.show({ text: '/' });
  list.press('Escape');
  list.show({ text: '/m' });
  expect(list.now.isOpen).toBe(false);
});

test('a text that was sent after Escape comes back with its list closed', () => {
  const list = openList('/mo');
  list.press('Escape');

  list.show({ text: '' });
  list.show({ text: '/mo' });

  expect(list.now.isOpen).toBe(false);
});

test('Escape in one chat does not close the list of the next', () => {
  const list = openList('/c');
  list.press('Escape');

  list.show({ chatKey: 'two', text: '/mod' });

  expect(list.now.isOpen).toBe(true);
});

test('a change of chat drops the mark the arrows set', () => {
  const list = openList('/c');
  list.press('ArrowDown');

  list.show({ chatKey: 'two' });

  expect(list.now.markedName).toBe('clear');
});

test('the rows are the same array until they change', () => {
  const list = openList('/c');
  const openRows = list.now.rows;
  list.show({});
  expect(list.now.rows).toBe(openRows);

  list.show({ hasFocus: false });
  const closedRows = list.now.rows;
  list.show({});
  expect(list.now.rows).toBe(closedRows);
});

test('closed without the focus', () => {
  const list = openList('/c', false);
  expect(list.now).toMatchObject({ isOpen: false, rows: [], markedName: undefined });
  expect(list.press('Enter')).toBe(false);

  list.show({ hasFocus: true });
  expect(list.now.isOpen).toBe(true);
});

test('closed for a text that shows no list', () => {
  const list = openList('/etc/hosts');

  expect(list.now.isOpen).toBe(false);
  expect(list.press('Enter')).toBe(false);
});

test('the count is said after half a second', () => {
  const list = openList('/');
  expect(list.now.said).toBe('');
  wait(499);
  expect(list.now.said).toBe('');
  wait(1);
  expect(list.now.said).toBe('5 commands');

  list.show({ text: '/c' });
  wait(400);
  list.show({ text: '/co' });
  wait(400);
  list.show({ text: '/com' });
  wait(499);
  expect(list.now.said).toBe('5 commands');
  wait(1);
  expect(list.now.said).toBe('1 command');

  list.show({ text: '/comx' });
  wait(500);
  expect(list.now.said).toBe('No such command. Send sends it as text.');

  list.show({ text: '/comx ' });
  expect(list.now.said).toBe('');
});

test('a list that closes says nothing when it opens again until the half second is over', () => {
  const list = openList('/');
  wait(500);

  list.show({ hasFocus: false });
  expect(list.now.said).toBe('');
  list.show({ hasFocus: true });
  expect(list.now.said).toBe('');
  wait(500);
  expect(list.now.said).toBe('5 commands');
});
