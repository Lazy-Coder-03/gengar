import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, createEvent, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { type MemoriesPlace, useChatAddress } from './chat-address.ts';
import { formattedDate } from './formatted-date.ts';
import {
  allMemories,
  createMemoriesApiFake,
  loginEnded,
  memoryMissing,
  memoryRow,
  noConnection,
  oneMemory,
  pinRefused,
} from './memories-api-fake.ts';
import {
  createVisits,
  forgetMemories,
  forgetMemory,
  MemoriesPage,
  returnToOpened,
  shownSentence,
} from './memories-page.tsx';
import type { AllMemories, MemoryRow, OneMemory } from './memories-types.ts';
import type { Answer } from './types.ts';

const ARRIVED = new Date(2026, 5, 9, 14, 5);
const READ_AGAIN_FAILED = `The memories were not read again. What you see is from ${formattedDate(
  ARRIVED,
  { hour: 'numeric', minute: '2-digit' },
)}.`;

let api: ReturnType<typeof createMemoriesApiFake>;
let visits: ReturnType<typeof createVisits>;
let isWide: boolean;
const say = vi.fn();
const takeBack = vi.fn();
const onOpenMemory = vi.fn();

// A dialog remembers its last change from one test to the next. A browser's clock never goes back, so
// each test starts later than any one before it ended.
const LONGER_THAN_A_TEST = 60_000;
let testCount = 0;

beforeEach(() => {
  vi.useFakeTimers();
  testCount += 1;
  vi.advanceTimersByTime(testCount * LONGER_THAN_A_TEST);
  vi.setSystemTime(ARRIVED);
  vi.clearAllMocks();
  api = createMemoriesApiFake();
  visits = createVisits();
  isWide = false;
  // jsdom has neither, and no layout that one could tell of.
  vi.stubGlobal('matchMedia', (query: string) =>
    Object.assign(new EventTarget(), { matches: query === '(min-width: 56.25em)' && isWide }),
  );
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
      hasLoginEnded={false}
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

async function show(place: MemoriesPlace = { view: 'list' }) {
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

test('all memories stand in their list, without a sentence on others', async () => {
  api.readMemories.mockResolvedValue(allMemories([memoryRow('7'), memoryRow('8')]));
  await show();
  expect(screen.getByRole('heading', { level: 2, name: 'Clear, 2' })).toBeDefined();
  expect(screen.getAllByRole('link')).toHaveLength(2);
  expect(screen.queryByText(/are shown/)).toBeNull();
});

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
  render(page({ view: 'list' }));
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
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    tryAgain.getBoundingClientRect = () => new DOMRect(0, 100, 100, 44);
    // The browser would scroll up to Map.
    expect(fireEvent.keyDown(region(), { key: 'Tab' })).toBe(false);
    expect(document.activeElement).toBe(tryAgain);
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

/** The page at the address of the browser, as the app shows it. */
function PageAtAddress() {
  const { memories, replaceMemories, openMemory } = useChatAddress();
  if (!memories) return null;
  return page(memories, {
    onOpenAll: (view) => replaceMemories({ view: view ?? 'auto' }),
    onOpenMemory: openMemory,
  });
}

function rows(count: number) {
  return Array.from({ length: count }, (_, index) => memoryRow(String(count - index)));
}

/** At most 2,000 of them are listed. */
async function openAt(address: string, count: number) {
  api.readMemories.mockResolvedValue(allMemories(rows(Math.min(count, 2000)), count));
  history.replaceState(null, '', address);
  const view = render(<PageAtAddress />);
  await settle();
  return view;
}

/** Once the choice between the two takes presses, which it does not as it comes. */
async function choose(word: 'Map' | 'List') {
  await settle(400);
  const button = screen.getByRole('button', { name: word });
  button.focus();
  fireEvent.click(button);
  await settle();
  return button;
}

async function goBack() {
  history.back();
  // jsdom goes there by a timer.
  await settle(20);
}

function standInForScrollIntoView() {
  // jsdom has none.
  HTMLElement.prototype.scrollIntoView = () => {};
  onTestFinished(() => void Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView'));
}

function shownView() {
  const [pressed] = screen.getAllByRole('button', { pressed: true });
  const isMap = document.querySelector('.memory-map') !== null;
  expect(isMap).toBe(document.querySelector('.memory-list-link') === null);
  expect(pressed?.textContent).toBe(isMap ? 'Map' : 'List');
  return isMap ? 'map' : 'list';
}

describe('the choice between map and list', () => {
  test.each([
    ['/memories', 'phone', 50, 'map'],
    ['/memories', 'phone', 51, 'list'],
    ['/memories', 'desktop', 51, 'map'],
    ['/memories/map', 'phone', 51, 'map'],
    ['/memories/list', 'desktop', 1, 'list'],
  ])('%s on a %s with %s memories opens with the %s', async (address, device, count, view) => {
    isWide = device === 'desktop';
    await openAt(address, count);
    expect(shownView()).toBe(view);
    expect(screen.getByRole('group', { name: 'Show as' }).children).toHaveLength(2);
    expect(document.location.pathname).toBe(address);
  });

  test.each([
    [50, 51, 'map'],
    [51, 50, 'list'],
  ])('is taken once: from %s memories to %s it stays the %s', async (before, later, view) => {
    await openAt('/memories', before);
    api.readMemories.mockResolvedValue(allMemories(rows(later)));
    await look();
    expect(shownView()).toBe(view);
    isWide = !isWide;
    await look();
    expect(shownView()).toBe(view);
  });

  test('stays on the way back from a memory, though there are fewer by then', async () => {
    await openAt('/memories', 51);
    await settle(400);
    fireEvent.click(screen.getByRole('link', { name: /bed 51 / }));
    await settle();
    expect(document.location.pathname).toBe('/memories/51');
    api.readMemories.mockResolvedValue(allMemories(rows(40)));
    await goBack();
    expect(shownView()).toBe('list');
  });

  test('replaces the address without a step, and the focus stays on the button', async () => {
    await openAt('/memories', 3);
    const steps = history.length;
    const before = region();
    for (const [word, address] of [
      ['List', '/memories/list'],
      ['Map', '/memories/map'],
    ] as const) {
      const button = await choose(word);
      expect(shownView()).toBe(word.toLowerCase());
      expect(document.location.pathname).toBe(address);
      expect(document.activeElement).toBe(button);
    }
    expect(history.length).toBe(steps);
    expect(region()).toBe(before);
    // The one that is chosen already stays, under its own address.
    await choose('Map');
    expect(shownView()).toBe('map');
    expect(api.readMemories).toHaveBeenCalledOnce();
  });

  test('takes no press in the moment in which it comes, and then each one at once', async () => {
    await openAt('/memories', 3);
    const button = () => screen.getByRole('button', { name: 'List' });
    await settle(399);
    fireEvent.click(button());
    expect(shownView()).toBe('map');
    await settle(1);
    fireEvent.click(button());
    expect(shownView()).toBe('list');
    // The rows came in the place of the map, and the choice stood still.
    fireEvent.click(screen.getByRole('link', { name: /bed 3 / }));
    expect(document.location.pathname).toBe('/memories/list');
    fireEvent.click(screen.getByRole('button', { name: 'Map' }));
    expect(shownView()).toBe('map');
  });

  test('is not there without a memory, nor before the first read', async () => {
    for (const address of ['/memories', '/memories/map', '/memories/list']) {
      api.readMemories.mockReturnValueOnce(new Promise(() => {}));
      const { unmount } = await openAt(address, 0);
      expect(screen.queryByRole('group', { name: 'Show as' })).toBeNull();
      await look();
      expect(screen.getByText('Nothing is remembered yet.')).toBeDefined();
      expect(screen.queryByRole('group', { name: 'Show as' })).toBeNull();
      expect(document.querySelector('.memory-map')).toBeNull();
      unmount();
    }
  });

  test('goes with the last memory, and its focus to what scrolls', async () => {
    await openAt('/memories', 1);
    await choose('Map');
    api.readMemories.mockReturnValue(new Promise(() => {}));
    act(() => forgetMemory(visits, '1'));
    expect(screen.queryByRole('group', { name: 'Show as' })).toBeNull();
    expect(document.activeElement).toBe(region());
  });
});

describe('Export as md', () => {
  // jsdom has no modal dialog and no object URLs.
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function show() {
      this.open = true;
      this.querySelector('input')?.focus();
    };
    HTMLDialogElement.prototype.close = function hide() {
      this.open = false;
      // What had the focus in it keeps that a moment longer, as in Chrome.
    };
    URL.createObjectURL = () => 'blob:1';
    URL.revokeObjectURL = revoke;
    api.exportMemories.mockResolvedValue({
      zip: { name: 'gengar-memories-2026-06-09.zip', bytes: new Blob(['invented']) },
    });
  });
  const revoke = vi.fn();

  function opener() {
    return screen.getByRole('button', { name: 'Export as md' });
  }

  function sheet() {
    return screen.queryByRole('dialog', { name: 'Export as md' });
  }

  async function openSheet() {
    await settle(400);
    fireEvent.click(opener());
    await settle(400);
  }

  async function press(name: string) {
    fireEvent.click(screen.getByRole('button', { name }));
    await settle();
  }

  function isMade() {
    return screen.queryByRole('link', { name: 'Save the file' }) !== null;
  }

  test('opens from the row of Map and List, and Close leads back to it', async () => {
    await openAt('/memories', 3);
    expect(opener().closest('.all-memories-row')?.textContent).toBe('MapListExport as md');
    // It can have come in the place of what was tapped twice.
    await settle(399);
    fireEvent.click(opener());
    expect(sheet()).toBeNull();
    await openSheet();
    expect(sheet()?.contains(document.activeElement)).toBe(true);
    expect(opener().getAttribute('aria-expanded')).toBe('true');
    await press('Close');
    expect(sheet()).toBeNull();
    // Though the press gave it no focus, as in Safari.
    expect(document.activeElement).toBe(opener());
    expect(document.location.pathname).toBe('/memories');
  });

  test('is not there without a memory', async () => {
    await openAt('/memories', 0);
    expect(screen.queryByRole('button', { name: 'Export as md' })).toBeNull();
  });

  test('keeps its file over a look at the page, also one that finds no memory any more', async () => {
    await openAt('/memories/list', 3);
    await openSheet();
    await press('Make the file');
    for (const answer of [allMemories(rows(2)), noConnection, loginEnded, allMemories([])]) {
      api.readMemories.mockResolvedValue(answer);
      await look();
      expect(isMade()).toBe(true);
    }
    expect(revoke).not.toHaveBeenCalled();
    expect(api.exportMemories).toHaveBeenCalledOnce();
    expect(opener()).toBeDefined();
    await press('Close');
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:1');
    expect(screen.queryByRole('button', { name: 'Export as md' })).toBeNull();
    expect(document.activeElement).toBe(region());
  });

  test('goes with Back, and frees its file', async () => {
    await openAt('/memories/list', 3);
    act(() => history.pushState(null, '', '/memories'));
    await act(async () => void window.dispatchEvent(new PopStateEvent('popstate')));
    await openSheet();
    await press('Make the file');
    expect(isMade()).toBe(true);
    await act(goBack);
    expect(document.location.pathname).toBe('/memories/list');
    expect(sheet()).toBeNull();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:1');
    expect(document.activeElement).toBe(region());
  });

  test('its keys stay with the browser, and lead to no row under it', async () => {
    await openAt('/memories/list', 3);
    await openSheet();
    // Scrolled out of sight in the sheet, over the top of the list.
    const close = screen.getByRole('button', { name: 'Close' });
    const place = vi.spyOn(Element.prototype, 'getBoundingClientRect');
    onTestFinished(() => place.mockRestore());
    place.mockImplementation(function placeOf(this: Element) {
      return new DOMRect(0, this === close ? -500 : 0, 100, 48);
    });
    expect(fireEvent.keyDown(close, { key: 'Tab' })).toBe(true);
  });
});

test('words over the list go also when their memory is found gone as they come', async () => {
  await openAt('/memories/list', 3);
  act(() => {
    visits.showWords?.({ words: 'Not corrected:', ofText: 'Waters no bed', memoryIds: ['2'] });
    forgetMemory(visits, '2');
  });
  expect(region().textContent).not.toContain('Not corrected');
});

describe('each view is found again as it was left', () => {
  async function search(words: string) {
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: words } });
    fireEvent.submit(screen.getByRole('searchbox'));
    await settle();
  }

  function field() {
    return screen.getByRole<HTMLInputElement>('searchbox');
  }

  test('its scroll and its rows', async () => {
    await openAt('/memories/list', 150);
    fireEvent.click(screen.getByRole('button', { name: 'Show 50 more' }));
    region().scrollTop = 900;
    await choose('Map');
    expect(region().scrollTop).toBe(0);
    region().scrollTop = 40;
    await choose('List');
    expect(region().scrollTop).toBe(900);
    expect(screen.getAllByRole('link')).toHaveLength(150);
    await choose('Map');
    expect(region().scrollTop).toBe(40);
  });

  test('the zoom of the map, which a new visit does not have', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
    onTestFinished(() => void vi.restoreAllMocks());
    const isZoomed = () =>
      screen.getByRole('button', { name: 'Zoom out' }).getAttribute('aria-disabled') === 'false';
    const { unmount } = await openAt('/memories/map', 3);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    await choose('List');
    await choose('Map');
    expect(isZoomed()).toBe(true);
    await act(async () => history.pushState(null, '', '/memories/2'));
    await goBack();
    expect(isZoomed()).toBe(true);
    unmount();
    await openAt('/memories/map', 3);
    expect(isZoomed()).toBe(false);
  });

  test('also over a memory, and over Back and Forward', async () => {
    await openAt('/memories/list', 3);
    region().scrollTop = 900;
    await choose('Map');
    region().scrollTop = 40;
    // Another page, and back.
    await act(async () => history.pushState(null, '', '/memories/2'));
    await goBack();
    expect(shownView()).toBe('map');
    expect(region().scrollTop).toBe(40);
    await choose('List');
    expect(region().scrollTop).toBe(900);
    await settle(400);
    fireEvent.click(screen.getByRole('link', { name: /bed 2 / }));
    await settle();
    await goBack();
    expect(document.location.pathname).toBe('/memories/list');
    expect(region().scrollTop).toBe(900);
  });

  test('words that were typed and not sent', async () => {
    await openAt('/memories/list', 3);
    fireEvent.change(field(), { target: { value: 'leeks' } });
    await choose('Map');
    await choose('List');
    expect(field().value).toBe('leeks');
    expect(api.searchMemories).not.toHaveBeenCalled();
  });

  test('words that were typed over what a search found', async () => {
    api.searchMemories.mockResolvedValue({ ok: true, value: rows(2) });
    await openAt('/memories/list', 3);
    await search('beds');
    fireEvent.change(field(), { target: { value: 'leeks' } });
    await choose('Map');
    await choose('List');
    expect(field().value).toBe('leeks');
    expect(shownIds()).toEqual(['2', '1']);
  });

  test('what a search found, with its place, and the groups under it', async () => {
    api.searchMemories.mockResolvedValue({ ok: true, value: rows(2) });
    await openAt('/memories/list', 3);
    region().scrollTop = 500;
    await search('beds');
    region().scrollTop = 70;
    await choose('Map');
    await choose('List');
    expect(shownIds()).toEqual(['2', '1']);
    expect(field().value).toBe('beds');
    expect(region().scrollTop).toBe(70);
    expect(api.searchMemories).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(region().scrollTop).toBe(500);
  });

  test('a search that ends on the map is told on the list, and leaves both places', async () => {
    const answer = Promise.withResolvers<Answer<MemoryRow[]>>();
    api.searchMemories.mockReturnValue(answer.promise);
    await openAt('/memories/list', 3);
    region().scrollTop = 500;
    await search('beds');
    await choose('Map');
    region().scrollTop = 40;
    answer.resolve({ ok: true, value: rows(2) });
    await settle();
    expect(region().scrollTop).toBe(40);
    expect(say).not.toHaveBeenCalledWith('2 memories, the closest first.');
    await choose('List');
    expect(say).toHaveBeenLastCalledWith('2 memories, the closest first.');
    expect(shownIds()).toEqual(['2', '1']);
    expect(region().scrollTop).toBe(0);
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(region().scrollTop).toBe(500);
  });

  test('after a search that failed, the map tells what came of a memory that was left', async () => {
    api.searchMemories.mockResolvedValue(noConnection);
    await openAt('/memories/list', 3);
    await search('beds');
    await choose('Map');
    act(() => visits.openList?.tell('The memory you left was corrected.'));
    expect(say).toHaveBeenLastCalledWith('The memory you left was corrected.');
  });

  test.each([
    ['go with it', ['2'], ''],
    ['stay when they name none', undefined, 'Not corrected. '],
  ])('words about a memory that a failed search repeats %s', async (_, memoryIds, stillSaid) => {
    api.searchMemories.mockResolvedValue(noConnection);
    await openAt('/memories/list', 3);
    await search('beds');
    act(() => visits.openList?.tell('Not corrected.', memoryIds));
    const failure = 'The search did not work. Press Search to try again.';
    expect(say).toHaveBeenLastCalledWith(`Not corrected. ${failure}`);
    api.readMemories.mockResolvedValue(allMemories([memoryRow('3'), memoryRow('1')]));
    await look();
    await choose('Map');
    await choose('List');
    expect(say).toHaveBeenLastCalledWith(`${stillSaid}${failure}`);
  });

  test('words about a memory are taken back by Try again', async () => {
    await openAt('/memories/map', 3);
    act(() => visits.openList?.tell('Not corrected: “Waters bed 2”.', ['2']));
    api.readMemories.mockResolvedValueOnce(noConnection);
    await look();
    await settle(400);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(takeBack).toHaveBeenCalledWith('Not corrected: “Waters bed 2”.');
  });

  test('without a found memory that a pin found deleted', async () => {
    standInForScrollIntoView();
    api.searchMemories.mockResolvedValue({ ok: true, value: rows(3) });
    await openAt('/memories/list', 3);
    await search('beds');
    await settle(400);
    region().scrollTop = 70;
    api.setMemoryPinned.mockResolvedValue(pinRefused);
    fireEvent.click(screen.getByRole('button', { name: 'Pin Waters bed 2 on dry days' }));
    await settle();
    await choose('Map');
    await choose('List');
    expect(shownIds()).toEqual(['3', '1']);
    expect(region().scrollTop).toBe(70);
    expect(api.searchMemories).toHaveBeenCalledOnce();
  });

  test('after a chat was deleted beside the map, the list searches anew once it is shown', async () => {
    api.searchMemories.mockResolvedValue({ ok: true, value: rows(3) });
    await openAt('/memories/list', 3);
    await search('beds');
    await choose('Map');
    act(() => forgetMemories(visits));
    await settle();
    expect(api.searchMemories).toHaveBeenCalledOnce();
    const answer = Promise.withResolvers<Answer<MemoryRow[]>>();
    api.searchMemories.mockReturnValue(answer.promise);
    await choose('List');
    // One of those that were found can have gone with the chat.
    expect(shownIds()).toEqual([]);
    answer.resolve({ ok: true, value: rows(1) });
    await settle();
    expect(shownIds()).toEqual(['1']);
    expect(api.searchMemories).toHaveBeenCalledTimes(2);
  });

  test('a list far down stands at its rows, also when a read failed meanwhile', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(100);
    onTestFinished(() => void vi.restoreAllMocks());
    await openAt('/memories/list', 3);
    region().scrollTop = 900;
    await choose('Map');
    api.readMemories.mockResolvedValue(noConnection);
    await look();
    await choose('List');
    expect(region().scrollTop).toBe(1000);
  });
});

describe('the map', () => {
  function mapNamed(name: string) {
    return screen.queryByRole('group', { name });
  }

  test('has the rows of the list: one that is forgotten leaves it, and no late read brings it back', async () => {
    await openAt('/memories/map', 3);
    expect(mapNamed('Map of 3 memories')).not.toBeNull();
    const older = Promise.withResolvers<Answer<AllMemories>>();
    api.readMemories.mockReturnValueOnce(older.promise);
    await look();
    api.readMemories.mockReturnValueOnce(new Promise(() => {}));
    act(() => forgetMemory(visits, '2'));
    expect(mapNamed('Map of 2 memories')).not.toBeNull();
    older.resolve(allMemories(rows(3)));
    await settle();
    expect(mapNamed('Map of 2 memories')).not.toBeNull();
    await choose('List');
    expect(shownIds()).toEqual(['3', '1']);
  });

  test.each([
    ['/memories', 'desktop', true],
    ['/memories/map', 'phone', true],
    ['/memories', 'phone', false],
  ])('at %s on a %s, whether You stands there while they load: %s', async (address, device, is) => {
    isWide = device === 'desktop';
    api.readMemories.mockReturnValueOnce(new Promise(() => {}));
    await openAt(address, 3);
    await settle(299);
    expect(region().textContent).toBe('');
    expect(document.querySelector('canvas')).toBeNull();
    await settle(1);
    expect(document.querySelector('canvas') !== null).toBe(is);
    expect(document.querySelector('.skeleton') === null).toBe(is);
    expect(say).toHaveBeenCalledExactlyOnceWith('Loading the memories');
  });

  test('has no memory that a pin found deleted, and neither has the list after it', async () => {
    standInForScrollIntoView();
    await openAt('/memories/list', 3);
    await settle(400);
    api.setMemoryPinned.mockResolvedValue(pinRefused);
    fireEvent.click(screen.getByRole('button', { name: 'Pin Waters bed 2 on dry days' }));
    await settle();
    expect(shownIds()).toEqual(['3', '2', '1']);
    await choose('Map');
    expect(mapNamed('Map of 2 memories')).not.toBeNull();
    await choose('List');
    expect(shownIds()).toEqual(['3', '1']);
  });

  /** The strongest of all. */
  async function chooseByNext() {
    await settle(400);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await settle(400);
  }

  function chosenLine() {
    return document.querySelector('.map-strip-facts')?.textContent;
  }

  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500);
    // jsdom has no canvas.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    return () => void vi.restoreAllMocks();
  });

  test('keeps its choice over the list, and over a memory that Open leads to', async () => {
    await openAt('/memories/map', 3);
    await chooseByNext();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await choose('List');
    await choose('Map');
    expect(chosenLine()).toBe('Clear, preference. 2 of 3');
    await settle(400);
    api.readMemory.mockResolvedValue({ ok: true, value: oneMemory('2') });
    fireEvent.click(screen.getByRole('link', { name: 'Open Waters bed 2 on dry days' }));
    await settle();
    expect(document.location.pathname).toBe('/memories/2');
    say.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'All memories' }));
    await settle(20);
    expect(document.location.pathname).toBe('/memories/map');
    expect(chosenLine()).toBe('Clear, preference. 2 of 3');
    // As the app does at each step.
    act(() => returnToOpened(visits));
    expect(document.activeElement).toBe(screen.getByRole('link', { name: /^Open/ }));
    expect(say).not.toHaveBeenCalled();
  });

  test('has nothing chosen after a delete, goes on beside it, and starts anew at a visit', async () => {
    // jsdom has none.
    HTMLDialogElement.prototype.showModal = function show() {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = () => {};
    const { unmount } = await openAt('/memories/map', 3);
    await chooseByNext();
    await chooseByNext();
    api.readMemory.mockResolvedValue({ ok: true, value: oneMemory('2') });
    api.readMemories.mockResolvedValue(allMemories([memoryRow('3'), memoryRow('1')]));
    fireEvent.click(screen.getByRole('link', { name: 'Open Waters bed 2 on dry days' }));
    await settle(400);
    fireEvent.click(screen.getByRole('button', { name: 'Delete this memory' }));
    await settle(850);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await settle(20);
    expect(chosenLine()).toBeUndefined();
    expect(region().textContent).not.toContain('bed 2');
    // As the app does at each step.
    act(() => returnToOpened(visits));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Next' }));
    await chooseByNext();
    expect(chosenLine()).toBe('Clear, preference. 2 of 2');
    unmount();
    await openAt('/memories/map', 3);
    expect(chosenLine()).toBeUndefined();
  });

  test('goes on beside a chosen one that went with a deleted chat', async () => {
    await openAt('/memories/map', 3);
    await chooseByNext();
    await chooseByNext();
    api.readMemories.mockResolvedValue(allMemories([memoryRow('3'), memoryRow('1')]));
    act(() => forgetMemories(visits));
    await settle();
    expect(chosenLine()).toBeUndefined();
    await chooseByNext();
    expect(chosenLine()).toBe('Clear, preference. 2 of 2');
  });

  test('says under it when it has not all memories, and has the room of its strip while they load', async () => {
    api.readMemories.mockReturnValueOnce(new Promise(() => {}));
    await openAt('/memories/map', 2431);
    await settle(300);
    expect(document.querySelector('.map-strip[inert]')).not.toBeNull();
    await look();
    expect(document.querySelector('.map-strip[inert]')).toBeNull();
    const resting = document.querySelector('.map-strip-resting');
    expect(resting?.textContent).toContain(shownSentence(2000, 2431));
  });

  test('stands under a read that failed', async () => {
    await openAt('/memories/map', 3);
    api.readMemories.mockResolvedValue(noConnection);
    await look();
    expect(screen.getByRole('alert').textContent).toBe(READ_AGAIN_FAILED);
    expect(mapNamed('Map of 3 memories')).not.toBeNull();
  });
});

// jsdom has no layout, so this reads the stylesheet itself.
test('the map takes the room under the bar, and what stands over it the reading column', () => {
  const styles = readFileSync(join(import.meta.dirname, 'memories-page.css'), 'utf8');
  const map = /\.all-memories\[data-shows="map"\] \{([^}]*)\}/.exec(styles)?.[1];
  expect(map).toContain('max-width: none;');
  expect(map).toContain('min-height: 100cqh;');
  expect(styles).toMatch(
    /\[data-shows="map"\] > :not\(\.memory-map\) \{[^}]*max-width: calc\(600px \+ 2 \* var\(--space-16\)\);/,
  );
});
