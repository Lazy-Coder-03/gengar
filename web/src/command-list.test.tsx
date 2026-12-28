import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CommandList, commandRowId } from './command-list.tsx';
import { COMMANDS, NO_SUCH_COMMAND } from './commands.ts';

type Props = Parameters<typeof CommandList>[0];

let boxResized = () => {};
let viewport: EventTarget & { offsetTop: number };

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom has neither.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(resized: () => void) {
        boxResized = resized;
      }
      observe() {}
      disconnect() {}
    },
  );
  viewport = Object.assign(new EventTarget(), { offsetTop: 0 });
  vi.stubGlobal('visualViewport', viewport);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderList(changes: Partial<Props> = {}) {
  const props: Props = {
    id: 'commands',
    rows: COMMANDS,
    markedName: 'clear',
    onPressRow: vi.fn(),
    ...changes,
  };
  const view = render(<CommandList {...props} />);
  return {
    props,
    change(next: Partial<Props>) {
      Object.assign(props, next);
      view.rerender(<CommandList {...props} />);
    },
  };
}

function list() {
  return screen.getByRole('listbox', { name: 'Commands' });
}

function row(name: string) {
  return screen.getByRole('option', { name });
}

test('a list named Commands with a row for each command, read with its words', () => {
  renderList();
  expect(list().id).toBe('commands');
  expect(screen.getAllByRole('option').map((option) => option.getAttribute('aria-label'))).toEqual([
    '/clear, Start anew, keep the messages',
    '/compact, Go on from a summary (paid)',
    '/context, Context, cost and credit',
    '/model, Choose the model',
    '/effort, Choose the effort',
  ]);
  const compact = row('/compact, Go on from a summary (paid)');
  expect(compact.querySelector('code')?.textContent).toBe('/compact');
  expect(compact.querySelector('.command-list-words')?.textContent).toBe(
    'Go on from a summary (paid)',
  );
  expect(compact.id).toBe(commandRowId('commands', 'compact'));
});

test('the marked row alone is selected', () => {
  const { change } = renderList();
  const selected = () =>
    screen.getAllByRole('option').map((option) => option.getAttribute('aria-selected'));
  expect(selected()).toEqual(['true', 'false', 'false', 'false', 'false']);
  change({ markedName: 'compact' });
  expect(selected()).toEqual(['false', 'true', 'false', 'false', 'false']);
});

test('without a match the list is one line that says so', () => {
  renderList({ rows: [], markedName: undefined });
  expect(list().textContent).toBe(NO_SUCH_COMMAND);
  expect(screen.queryByRole('option')).toBeNull();
});

test('a press on a row uses it and leaves the focus in the field', () => {
  const { props } = renderList();
  const compact = row('/compact, Go on from a summary (paid)');
  // A prevented mousedown is how a browser is told to leave the focus where it is.
  expect(fireEvent.mouseDown(compact)).toBe(false);
  fireEvent.click(compact);
  expect(props.onPressRow).toHaveBeenCalledExactlyOnceWith('compact');
  // A row is no stop of Tab: the field has the keys.
  expect(compact.tabIndex).toBe(-1);
  expect(fireEvent.mouseDown(list())).toBe(false);
});

test('the same rows draw nothing again', () => {
  const rows = [...COMMANDS];
  const drawn = vi.spyOn(rows, 'map');
  const { change } = renderList({ rows });
  expect(drawn).toHaveBeenCalledTimes(1);
  change({});
  expect(drawn).toHaveBeenCalledTimes(1);
  change({ markedName: 'compact' });
  expect(drawn).toHaveBeenCalledTimes(2);
});

// The bottom of the list stands 4 px over the box.
function placeListBottom(bottom: () => number) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ bottom: bottom() }) as DOMRect,
  );
}

function room() {
  return list().style.getPropertyValue('--command-list-room');
}

test('the room over the box is measured from the top of the visible page', () => {
  let bottom = 500;
  placeListBottom(() => bottom);
  viewport.offsetTop = 40;
  renderList();
  expect(room()).toBe('460px');

  // The box grew by a line, or by a notice.
  bottom = 476;
  act(() => boxResized());
  expect(room()).toBe('436px');
});

test('the room is measured anew when the visible page changes, as over a keyboard', () => {
  let bottom = 700;
  placeListBottom(() => bottom);
  renderList();
  bottom = 360;
  viewport.dispatchEvent(new Event('resize'));
  act(() => vi.advanceTimersToNextFrame());
  expect(room()).toBe('360px');
  viewport.offsetTop = 60;
  viewport.dispatchEvent(new Event('scroll'));
  act(() => vi.advanceTimersToNextFrame());
  expect(room()).toBe('300px');
});

// Rows of 44 px under 4 px of padding, in a list that shows 100 px.
function giveRowsTheirPlace() {
  const rowIndex = (element: HTMLElement) =>
    [...(element.parentElement?.children ?? [])].indexOf(element);
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return 4 + 44 * rowIndex(this);
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(44);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
}

test('the marked row is kept in view', () => {
  giveRowsTheirPlace();
  const { change } = renderList();
  expect(list().scrollTop).toBe(0);
  change({ markedName: 'context' });
  // Its lower end and the padding under it end where the list does.
  expect(list().scrollTop).toBe(40);
  change({ markedName: 'compact' });
  expect(list().scrollTop).toBe(40);
  change({ markedName: 'clear' });
  expect(list().scrollTop).toBe(0);
});

test('a list that gets lower keeps the marked row in view', () => {
  giveRowsTheirPlace();
  renderList({ markedName: 'context' });
  list().scrollTop = 0;
  act(() => boxResized());
  expect(list().scrollTop).toBe(40);
});

test('of a row higher than the list, the start shows', () => {
  giveRowsTheirPlace();
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(30);
  const { change } = renderList();
  expect(list().scrollTop).toBe(0);
  change({ markedName: 'compact' });
  expect(list().scrollTop).toBe(44);
});
