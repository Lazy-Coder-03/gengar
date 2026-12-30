import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, createEvent, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import type { MemoriesPlace } from './chat-address.ts';
import { formattedDate } from './formatted-date.ts';
import {
  allMemories,
  createMemoriesApiFake,
  loginEnded,
  memoryMissing,
  memoryRow,
  noConnection,
  oneMemory,
} from './memories-api-fake.ts';
import { createVisits, forgetMemory, MemoriesPage, shownSentence } from './memories-page.tsx';
import type { AllMemories, MemoryRow, OneMemory } from './memories-types.ts';
import type { Answer } from './types.ts';

const ARRIVED = new Date(2026, 5, 9, 14, 5);
const READ_AGAIN_FAILED = `The memories were not read again. What you see is from ${formattedDate(
  ARRIVED,
  { hour: 'numeric', minute: '2-digit' },
)}.`;

let api: ReturnType<typeof createMemoriesApiFake>;
let visits: ReturnType<typeof createVisits>;
const say = vi.fn();
const takeBack = vi.fn();
const onOpenMemory = vi.fn();

beforeEach(() => {
  vi.useFakeTimers({ now: ARRIVED });
  vi.clearAllMocks();
  api = createMemoriesApiFake();
  visits = createVisits();
  // jsdom has none, and no layout that one could tell of.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  history.replaceState(null, '', '/memories');
});

afterEach(() => {
  vi.useRealTimers();
});

function page(place: MemoriesPlace, changes: Partial<ComponentProps<typeof MemoriesPage>> = {}) {
  return (
    <MemoriesPage
      place={place}
      api={api}
      visits={visits}
      chats={[]}
      areChatsLoading={false}
      isReloading={false}
      say={say}
      takeBack={takeBack}
      onLoginEnded={() => {}}
      onOpenAll={() => {}}
      onOpenMemory={onOpenMemory}
      onOpenChat={() => {}}
      {...changes}
    />
  );
}

async function settle(milliseconds = 0) {
  await act(() => vi.advanceTimersByTimeAsync(milliseconds));
}

async function look() {
  act(() => void window.dispatchEvent(new Event('focus')));
  await settle();
}

async function show(place: MemoriesPlace = { view: 'auto' }) {
  const view = render(page(place));
  await settle();
  return view;
}

function region() {
  return screen.getByRole('group', { name: 'Memories' });
}

// jsdom has no layout and runs no animation, so this reads the stylesheet itself.
test('the page fades in over the time in which a chat does', () => {
  const styles = readFileSync(join(import.meta.dirname, 'memories-page.css'), 'utf8');
  expect(styles).toContain('animation: memories-page-fade var(--motion-transition);');
  expect(styles).toMatch(/@keyframes memories-page-fade \{\s*from \{\s*opacity: 0;\s*\}\s*\}/);
});

test('the ring of the page is drawn inside it, where the page does not cut it off', () => {
  const styles = readFileSync(join(import.meta.dirname, 'memories-page.css'), 'utf8');
  expect(styles).toMatch(/\.memories-page:focus-visible \{\s*outline-offset: -2px;/);
});

test('a file dropped on the memories does not take their place in the browser', () => {
  render(page({ view: 'auto' }));
  const drop = createEvent.drop(window, { dataTransfer: { types: ['Files'], items: [] } });
  fireEvent(window, drop);
  expect(drop.defaultPrevented).toBe(true);
});

test('what scrolls takes the focus on arrival, without a ring, and later only a lost one', () => {
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  onTestFinished(() => focus.mockRestore());
  const { rerender } = render(page({ view: 'auto' }));
  const all = screen.getByRole('group', { name: 'Memories' });
  expect(document.activeElement).toBe(all);
  expect(all.tabIndex).toBe(-1);
  expect(focus).toHaveBeenLastCalledWith({ focusVisible: false });

  rerender(page({ memoryId: '7' }));
  expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Memory' }));

  const elsewhere = document.body.appendChild(document.createElement('button'));
  onTestFinished(() => elsewhere.remove());
  elsewhere.focus();
  rerender(page({ memoryId: '8' }));
  expect(document.activeElement).toBe(elsewhere);
});

test.each<MemoriesPlace>([{ view: 'auto' }, { view: 'map' }, { view: 'list' }])(
  'all memories stand at the address of $view',
  async (place) => {
    api.readMemories.mockResolvedValue(allMemories([memoryRow('7'), memoryRow('8')]));
    await show(place);
    expect(screen.getByRole('heading', { level: 2, name: 'Clear, 2' })).toBeDefined();
    expect(screen.getAllByRole('link')).toHaveLength(2);
    expect(screen.queryByText(/are shown/)).toBeNull();
  },
);

test('nothing shows for 300 ms, then five grey rows, and the status line says what loads', async () => {
  let answer = (_answer: ReturnType<typeof allMemories>) => {};
  api.readMemories.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  const { container } = await show();
  await settle(299);
  expect(region().textContent).toBe('');
  expect(container.querySelectorAll('.skeleton')).toHaveLength(0);
  expect(say).not.toHaveBeenCalled();
  await settle(1);
  expect(container.querySelectorAll('.skeleton')).toHaveLength(5);
  expect(say).toHaveBeenCalledExactlyOnceWith('Loading the memories');
  answer(allMemories([memoryRow('7')]));
  await settle();
  expect(container.querySelectorAll('.skeleton')).toHaveLength(0);
  expect(takeBack).toHaveBeenLastCalledWith('Loading the memories');
});

test('without a memory the page says how they come', async () => {
  await show();
  expect(Array.from(region().querySelectorAll('p'), ({ textContent }) => textContent)).toEqual([
    'Nothing is remembered yet.',
    'Gengar saves what is worth keeping as you talk. Each save shows in the chat, with Undo.',
  ]);
});

test('memories that did not load are read again by Try again, which leaves its focus', async () => {
  api.readMemories.mockResolvedValue(noConnection);
  await show();
  expect(screen.getByRole('alert').textContent).toBe('The memories did not load.');
  api.readMemories.mockResolvedValue(allMemories([memoryRow('7')]));
  screen.getByRole('button', { name: 'Try again' }).focus();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(document.activeElement).toBe(region());
  await settle();
  expect(screen.getByRole('link', { name: 'Waters bed 7 on dry days' })).toBeDefined();
});

test('a later read that failed keeps the old memories under the time of their read', async () => {
  api.readMemories.mockResolvedValue(allMemories([memoryRow('7')]));
  await show();
  api.readMemories.mockResolvedValue(noConnection);
  await look();
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toBe(READ_AGAIN_FAILED);
  const row = screen.getByRole('link');
  expect(alert.compareDocumentPosition(row)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

  // The notice moved the row, which takes no press at first.
  await settle(399);
  fireEvent.click(row);
  expect(onOpenMemory).not.toHaveBeenCalled();

  // The same holds when the notice leaves.
  await settle(1000);
  api.readMemories.mockResolvedValue(allMemories([memoryRow('7')]));
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(screen.getByRole('link')).toBe(row);
  await settle(399);
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('link'));
  expect(onOpenMemory).not.toHaveBeenCalled();
  await settle(1);
  fireEvent.click(screen.getByRole('link'));
  expect(onOpenMemory).toHaveBeenCalledExactlyOnceWith('7');
});

test('an ended login is told where the read stands, but not while the page loads anew', async () => {
  const reload = vi.fn();
  vi.stubGlobal('location', { reload });
  onTestFinished(() => void vi.unstubAllGlobals());
  api.readMemories.mockResolvedValue(loginEnded);
  const place: MemoriesPlace = { view: 'auto' };
  const { rerender } = render(page(place, { isReloading: true }));
  await settle(300);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(say).toHaveBeenLastCalledWith('Loading the memories');
  rerender(page(place));
  expect(screen.getByRole('alert').textContent).toBe('Your login has ended.');
  fireEvent.click(screen.getByRole('button', { name: 'Log in again' }));
  expect(reload).toHaveBeenCalledOnce();
});

test('a login that ended later is told over the old memories', async () => {
  api.readMemories.mockResolvedValue(allMemories([memoryRow('7')]));
  await show();
  api.readMemories.mockResolvedValue(loginEnded);
  await look();
  expect(screen.getByRole('alert').textContent).toBe('Your login has ended.');
  expect(screen.getByRole('button', { name: 'Log in again' })).toBeDefined();
  expect(screen.getByRole('link')).toBeDefined();
});

test('when not all are listed, the page says how many there are', async () => {
  api.readMemories.mockResolvedValue(allMemories([memoryRow('7'), memoryRow('8')], 2431));
  await show();
  expect(screen.getByText(shownSentence(2, 2431))).toBeDefined();
  const sentence = 'The 2,000 strongest of 2,431 are shown. A search finds the others.';
  expect(shownSentence(2000, 2431)).toBe(sentence);
});

test('a focus that a later read took away with its row goes to what scrolls', async () => {
  api.readMemories.mockResolvedValue(allMemories([memoryRow('7'), memoryRow('8')]));
  await show();
  screen.getByRole('link', { name: /bed 7/ }).focus();
  api.readMemories.mockResolvedValue(allMemories([memoryRow('7'), memoryRow('9')]));
  await look();
  expect(document.activeElement).toBe(screen.getByRole('link', { name: /bed 7/ }));
  api.readMemories.mockResolvedValue(allMemories([memoryRow('9')]));
  await look();
  expect(document.activeElement).toBe(region());
});

test('from midnight on, the time of the last read is its day', async () => {
  api.readMemories.mockResolvedValue(allMemories([memoryRow('7')]));
  await show();
  api.readMemories.mockResolvedValue(noConnection);
  await look();
  await settle(new Date(2026, 5, 10).getTime() - Date.now());
  const day = formattedDate(ARRIVED, { day: 'numeric', month: 'short' });
  const sentence = `The memories were not read again. What you see is from ${day}.`;
  expect(screen.getByRole('alert').textContent).toBe(sentence);
});

test('a try over the old memories says that they load once it is no quick one', async () => {
  api.readMemories.mockResolvedValue(allMemories([memoryRow('7')]));
  const { container } = await show();
  api.readMemories.mockResolvedValue(noConnection);
  await look();
  let answer = (_answer: Answer<AllMemories>) => {};
  api.readMemories.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  say.mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await settle(299);
  expect(screen.queryByText('Loading the memories')).toBeNull();
  expect(say).not.toHaveBeenCalled();
  await settle(1);
  const words = screen.getByText('Loading the memories');
  const row = screen.getByRole('link');
  expect(words.compareDocumentPosition(row)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(container.querySelectorAll('.skeleton')).toHaveLength(0);
  expect(say).toHaveBeenCalledExactlyOnceWith('Loading the memories');

  // The words moved the row, which takes no press at first.
  await settle(399);
  fireEvent.click(row);
  expect(onOpenMemory).not.toHaveBeenCalled();

  answer(noConnection);
  await settle();
  expect(screen.queryByText('Loading the memories')).toBeNull();
  expect(takeBack).toHaveBeenLastCalledWith('Loading the memories');
  expect(screen.getByRole('alert').textContent).toBe(READ_AGAIN_FAILED);
});

test('a look that reads while the old memories stand says nothing of it', async () => {
  api.readMemories.mockResolvedValue(allMemories([memoryRow('7')]));
  await show();
  api.readMemories.mockReturnValue(new Promise(() => {}));
  await look();
  await settle(1000);
  expect(screen.queryByText('Loading the memories')).toBeNull();
  expect(say).not.toHaveBeenCalled();
});

const seven = memoryRow('7');
const eight = memoryRow('8');

test.each([
  ['takes a row away', allMemories([eight])],
  ['adds a row', allMemories([memoryRow('6'), seven, eight])],
  ['orders them anew', allMemories([eight, seven])],
  ['puts one into another group', allMemories([seven, { ...eight, strength: 0.2 }])],
  ['brings the sentence over them', allMemories([seven, eight], 2431)],
])('a later read that %s holds back a press for 400 ms', async (_, later) => {
  api.readMemories.mockResolvedValue(allMemories([seven, eight]));
  await show();
  api.readMemories.mockResolvedValue(later);
  await look();
  await settle(399);
  fireEvent.click(screen.getByRole('link', { name: /bed 8/ }));
  expect(onOpenMemory).not.toHaveBeenCalled();
  await settle(1);
  fireEvent.click(screen.getByRole('link', { name: /bed 8/ }));
  expect(onOpenMemory).toHaveBeenCalledExactlyOnceWith('8');
});

test('rows take a press at once on arrival, and after a read that moved none', async () => {
  api.readMemories.mockResolvedValue(allMemories([seven, eight]));
  await show();
  fireEvent.click(screen.getByRole('link', { name: /bed 7/ }));
  expect(onOpenMemory).toHaveBeenCalledOnce();
  api.readMemories.mockResolvedValue(allMemories([{ ...seven }, { ...eight, strength: 0.45 }]));
  await look();
  fireEvent.click(screen.getByRole('link', { name: /bed 8/ }));
  expect(onOpenMemory).toHaveBeenCalledTimes(2);
});

test('a look that fails in a new year writes the year, also when no timer fired', async () => {
  api.readMemories.mockResolvedValue(allMemories([memoryRow('7')]));
  await show();
  expect(screen.queryByText(/2026/)).toBeNull();
  vi.setSystemTime(new Date(2027, 0, 1, 9, 0));
  api.readMemories.mockResolvedValue(noConnection);
  await look();
  expect(document.querySelector('.memory-list-day')?.textContent).toContain('2026');
});

test('the old memories stand at once on return, and a read that fails is told over them', async () => {
  api.readMemories.mockResolvedValue(allMemories([seven, eight]));
  const { unmount } = await show();
  unmount();
  api.readMemories.mockResolvedValue(noConnection);
  render(page({ view: 'auto' }));
  expect(screen.getAllByRole('link')).toHaveLength(2);
  await settle();
  expect(screen.getByRole('alert').textContent).toBe(READ_AGAIN_FAILED);
  expect(screen.getAllByRole('link')).toHaveLength(2);
});

function shownIds() {
  const links = screen.queryAllByRole('link');
  return links.map((link) => link.getAttribute('href')?.replace('/memories/', ''));
}

describe('a memory that is forgotten', () => {
  const all = ['8', '7', '6'].map((id) => memoryRow(id));

  test('leaves the open list at once, and a read from before does not bring it back', async () => {
    api.readMemories.mockResolvedValue(allMemories(all));
    await show();
    const older = Promise.withResolvers<Answer<AllMemories>>();
    api.readMemories.mockReturnValueOnce(older.promise);
    await look();
    api.readMemories.mockReturnValueOnce(new Promise(() => {}));
    act(() => forgetMemory(visits, '7'));
    expect(shownIds()).toEqual(['8', '6']);
    older.resolve(allMemories(all));
    await settle();
    expect(shownIds()).toEqual(['8', '6']);
    fireEvent.click(screen.getByRole('link', { name: /bed 6/ }));
    expect(onOpenMemory).not.toHaveBeenCalled();
  });

  test('comes back with a later read that has it', async () => {
    api.readMemories.mockResolvedValue(allMemories(all));
    await show();
    act(() => forgetMemory(visits, '7'));
    await settle();
    expect(shownIds()).toEqual(['8', '7', '6']);
  });

  test('leaves what a search found without a new search', async () => {
    api.readMemories.mockResolvedValue(allMemories(all));
    api.searchMemories.mockResolvedValue({ ok: true, value: all });
    await show();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'beds' } });
    fireEvent.submit(screen.getByRole('searchbox'));
    await settle();
    region().scrollTop = 40;
    act(() => forgetMemory(visits, '7'));
    await settle();
    expect(shownIds()).toEqual(['8', '6']);
    expect(region().scrollTop).toBe(40);
    expect(api.searchMemories).toHaveBeenCalledOnce();
  });

  test('is not brought back by a search that was under way', async () => {
    api.readMemories.mockResolvedValue(allMemories(all));
    await show();
    const older = Promise.withResolvers<Answer<MemoryRow[]>>();
    api.searchMemories.mockReturnValueOnce(older.promise);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'beds' } });
    fireEvent.submit(screen.getByRole('searchbox'));
    api.searchMemories.mockResolvedValue({ ok: true, value: [memoryRow('8')] });
    act(() => forgetMemory(visits, '7'));
    older.resolve({ ok: true, value: all });
    await settle();
    expect(shownIds()).toEqual(['8']);
  });

  test('is read anew when its own read was under way, and not kept', async () => {
    const older = Promise.withResolvers<Answer<OneMemory>>();
    api.readMemory.mockReturnValueOnce(older.promise);
    await show({ memoryId: '7' });
    forgetMemory(visits, '7');
    api.readMemory.mockResolvedValue(memoryMissing);
    older.resolve({ ok: true, value: oneMemory('7') });
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('This memory is gone.');
    expect(visits.memories.size).toBe(0);
  });
});

test('an older version goes with any memory that is forgotten, kept or on show', async () => {
  // Its newer version was replaced in turn after this read.
  const older = oneMemory('7', { state: 'older', newerId: '8' });
  api.readMemory.mockResolvedValue({ ok: true, value: older });
  await show({ memoryId: '7' });
  expect(visits.memories.has('7')).toBe(true);
  api.readMemory.mockResolvedValue(memoryMissing);
  act(() => forgetMemory(visits, '9'));
  expect(visits.memories.size).toBe(0);
  await settle();
  expect(screen.getByRole('alert').textContent).toContain('This memory is gone.');
});

describe('the place in the list after a read without some rows', () => {
  const ROW_HEIGHT = 100;
  const rows = Array.from({ length: 12 }, (_, index) => memoryRow(String(index)));

  /** Rows 3 to 5 fill the view. */
  async function showFromRow3() {
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(3 * ROW_HEIGHT);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const index = screen.queryAllByRole('link').indexOf(this);
      if (index === -1) return new DOMRect(0, 0, 390, 3 * ROW_HEIGHT);
      return new DOMRect(0, index * ROW_HEIGHT - region().scrollTop, 390, ROW_HEIGHT);
    });
    onTestFinished(() => void vi.restoreAllMocks());
    api.readMemories.mockResolvedValue(allMemories(rows));
    await show();
    region().scrollTop = 3 * ROW_HEIGHT;
  }

  test('goes on at the next row when none in view is left', async () => {
    await showFromRow3();
    api.readMemories.mockResolvedValue(allMemories([...rows.slice(0, 1), ...rows.slice(7)]));
    await look();
    // Row 7 stands second now, where row 3 stood.
    expect(region().scrollTop).toBe(ROW_HEIGHT);
  });

  test('is left to the browser when one in view stays', async () => {
    await showFromRow3();
    api.readMemories.mockResolvedValue(allMemories(rows.slice(5)));
    await look();
    expect(region().scrollTop).toBe(3 * ROW_HEIGHT);
  });
});

describe('Tab', () => {
  /** jsdom has no layout: the region is 700 high, and each row 100 below the one before. */
  function place(scrolled: number, noticeHeight = 0) {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(
      this: HTMLElement,
    ) {
      if (this.matches('.memories-page')) return new DOMRect(0, 50, 390, 700);
      if (this.matches('.all-memories-notice')) return new DOMRect(0, 50, 390, noticeHeight);
      const index = screen.getAllByRole('link').indexOf(this);
      return new DOMRect(0, 50 + index * 100 - scrolled, 390, 100);
    });
    region().scrollTop = scrolled;
  }

  beforeEach(async () => {
    const rows = Array.from({ length: 30 }, (_, index) => memoryRow(String(30 - index)));
    api.readMemories.mockResolvedValue(allMemories(rows));
    await show();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function focusedRow() {
    return screen.getAllByRole('link').indexOf(document.activeElement as HTMLElement);
  }

  test('from the scrolled list goes to the first row that is whole in view', () => {
    place(550);
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    expect(fireEvent.keyDown(region(), { key: 'Tab' })).toBe(false);
    expect(focusedRow()).toBe(6);
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
    // From a row on, the browser goes to the next one.
    expect(fireEvent.keyDown(document.activeElement as Element, { key: 'Tab' })).toBe(true);
  });

  test('from a row out of sight goes to a row in view, and else to the next', () => {
    place(550);
    screen.getAllByRole('link')[2]?.focus();
    expect(fireEvent.keyDown(document.activeElement as Element, { key: 'Tab' })).toBe(false);
    expect(focusedRow()).toBe(6);
    screen.getAllByRole('link')[25]?.focus();
    expect(fireEvent.keyDown(document.activeElement as Element, { key: 'Tab' })).toBe(false);
    expect(focusedRow()).toBe(6);
    // At the top too, after Home.
    place(0);
    screen.getAllByRole('link')[25]?.focus();
    expect(fireEvent.keyDown(document.activeElement as Element, { key: 'Tab' })).toBe(false);
    expect(focusedRow()).toBe(0);
    screen.getAllByRole('link')[3]?.focus();
    expect(fireEvent.keyDown(document.activeElement as Element, { key: 'Tab' })).toBe(true);
    expect(focusedRow()).toBe(3);
  });

  test('is left to the browser at the top, and with Shift', () => {
    place(0);
    expect(fireEvent.keyDown(region(), { key: 'Tab' })).toBe(true);
    place(550);
    expect(fireEvent.keyDown(region(), { key: 'Tab', shiftKey: true })).toBe(true);
    expect(document.activeElement).toBe(region());
  });

  test('goes from the list to Try again, and from there to the first row below the notice', async () => {
    api.readMemories.mockResolvedValue(noConnection);
    await look();
    place(550, 120);
    expect(fireEvent.keyDown(region(), { key: 'Tab' })).toBe(true);
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    tryAgain.focus();
    expect(fireEvent.keyDown(tryAgain, { key: 'Tab' })).toBe(false);
    expect(focusedRow()).toBe(7);
  });

  test('a page key leaves out the notice, and any other key does not', async () => {
    api.readMemories.mockResolvedValue(noConnection);
    await look();
    place(550, 120);
    for (const key of ['PageDown', 'PageUp', ' ']) {
      expect(fireEvent.keyDown(region(), { key })).toBe(true);
      expect(region().style.scrollPaddingTop, key).toBe('120px');
      fireEvent.keyDown(region(), { key: 'Tab', shiftKey: true });
      expect(region().style.scrollPaddingTop).toBe('');
    }
  });
});
