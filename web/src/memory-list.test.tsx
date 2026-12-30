import { act, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { formattedDate } from './formatted-date.ts';
import { createMemoriesApiFake, memoryRow } from './memories-api-fake.ts';
import type { MemoryRow } from './memories-types.ts';
import { MemoryList } from './memory-list.tsx';
import { createMemoryPins } from './memory-pin.tsx';

const FIFTH = '2026-01-05T09:30:00.000Z';
const NINTH = '2026-03-09T09:30:00.000Z';
const DAY = { day: 'numeric', month: 'short' } as const;

const onOpenMemory = vi.fn();
const onRowCount = vi.fn();
let api: ReturnType<typeof createMemoriesApiFake>;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 31, 18, 0) });
  onOpenMemory.mockClear();
  onRowCount.mockClear();
  api = createMemoriesApiFake();
});

afterEach(() => {
  vi.useRealTimers();
});

function show(
  memories: MemoryRow[],
  rowsMovedAt = Number.NEGATIVE_INFINITY,
  firstRowCount?: number,
) {
  const rowsMovedAtRef = { current: rowsMovedAt };
  const pins = createMemoryPins({ onRead: () => {}, onGone: () => {} });
  const pinning = { pins, api: pins.watch(api), say: () => {}, takeBack: () => {} };
  return render(
    <MemoryList
      memories={memories}
      onOpenMemory={onOpenMemory}
      rowsMovedAtRef={rowsMovedAtRef}
      pinning={pinning}
      today={new Date().toDateString()}
      firstRowCount={firstRowCount}
      onRowCount={onRowCount}
    />,
  );
}

/** Each group's heading, and the ids of the memories in the list under it. */
function groups() {
  return screen.getAllByRole('heading', { level: 2 }).map((heading) => {
    const list = heading.nextElementSibling;
    expect(list?.tagName).toBe('UL');
    const links = Array.from(list?.querySelectorAll('li > a') ?? []);
    return [
      heading.textContent,
      links.map((link) => link.getAttribute('href')?.replace('/memories/', '')),
    ];
  });
}

/** The line under each memory. */
function facts() {
  return screen
    .getAllByRole('listitem')
    .map((row) => row.querySelector('a')?.nextElementSibling?.textContent);
}

test('the groups stand by strength, the strongest first and equal ones newest first', () => {
  show([
    memoryRow('1', { strength: 0.1 }),
    memoryRow('2', { strength: 0.5 }),
    memoryRow('3', { strength: 0.2 }),
    memoryRow('4', { strength: 0.7, createdAt: FIFTH }),
    memoryRow('5', { strength: 0.7, createdAt: NINTH }),
    memoryRow('6', { strength: 0.9 }),
    memoryRow('7', { strength: 1, isPinned: true, createdAt: FIFTH }),
    memoryRow('8', { strength: 1, isPinned: true, createdAt: NINTH }),
  ]);
  expect(groups()).toEqual([
    ['Pinned, 2', ['8', '7']],
    ['Strong, 3', ['6', '5', '4']],
    ['Clear, 1', ['2']],
    ['Fading, 1', ['3']],
    ['Faint, 1', ['1']],
  ]);
});

test('a group without a memory is left out', () => {
  show([memoryRow('1', { strength: 0.1 }), memoryRow('2', { strength: 0.7 })]);
  expect(groups()).toEqual([
    ['Strong, 1', ['2']],
    ['Faint, 1', ['1']],
  ]);
});

test('a row has the memory, and under it its strength, kind, day and topics', () => {
  const day = formattedDate(new Date(FIFTH), DAY);
  show([
    memoryRow('7', { isPinned: true, strength: 1, kind: 'decision' }),
    memoryRow('8', { strength: 0.7, topics: ['tea', 'market'] }),
  ]);
  expect(facts()).toEqual([
    `Pinned, decision, ${day}`,
    `Strong, preference, ${day}. Topics: tea, market`,
  ]);
  expect(screen.getAllByText('Pinned').map(({ tagName }) => tagName)).toEqual(['STRONG']);
});

describe('the pin of a row', () => {
  async function press(name: string) {
    act(() => vi.advanceTimersByTime(400));
    fireEvent.click(screen.getByRole('button', { name }));
    await act(() => vi.advanceTimersByTimeAsync(0));
  }

  test('a pinned row keeps its place', async () => {
    show([memoryRow('1', { strength: 0.7 }), memoryRow('2'), memoryRow('3', { strength: 0.2 })]);
    const before = groups();
    await press('Pin Waters bed 3 on dry days');
    expect(groups()).toEqual(before);
    expect(facts()[2]).toMatch(/^Pinned, preference/);
    // Its word is that of a pinned one, though no read has told so yet.
    expect(facts()[0]).toMatch(/^Strong/);
  });

  test('draws no other row', async () => {
    let draws = 0;
    const counted = {
      ...memoryRow('1'),
      get topics() {
        draws += 1;
        return [];
      },
    };
    show([counted, memoryRow('2')]);
    draws = 0;
    await press('Pin Waters bed 2 on dry days');
    expect(api.setMemoryPinned).toHaveBeenCalledExactlyOnceWith('2', true);
    expect(draws).toBe(0);
  });

  test('takes no press within 400 ms after the rows moved', async () => {
    show([memoryRow('7')], performance.now() + 300);
    await press('Pin Waters bed 7 on dry days');
    expect(api.setMemoryPinned).not.toHaveBeenCalled();
  });
});

test('text the agent wrote shows its codes, each topic in a box with its comma', () => {
  show([memoryRow('7', { text: 'Pays \u202Eeht rent', topics: ['a\u202Eb', 'شاي'] })]);
  const link = screen.getByRole('link', { name: 'Pays [U+202E]eht rent' });
  expect(link.querySelector('bdi')?.getAttribute('translate')).toBe('no');
  const topics = Array.from(document.querySelectorAll('.memory-list-topic'));
  expect(topics.map(({ textContent }) => textContent)).toEqual(['a[U+202E]b,', 'شاي']);
  expect(topics.map((topic) => topic.querySelector('bdi')?.textContent)).toEqual([
    'a[U+202E]b',
    'شاي',
  ]);
});

test('a press opens the memory here, and one with a modifier key is left to the browser', () => {
  show([memoryRow('7')]);
  const link = screen.getByRole('link');
  expect(link.getAttribute('href')).toBe('/memories/7');
  for (const key of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey']) {
    const click = createEvent.click(link, { [key]: true });
    let wasLeft = false;
    // jsdom follows no link, and says so for each one that is left to it.
    window.addEventListener(
      'click',
      (event) => {
        wasLeft = !event.defaultPrevented;
        event.preventDefault();
      },
      { once: true },
    );
    fireEvent(link, click);
    expect(wasLeft, key).toBe(true);
  }
  expect(onOpenMemory).not.toHaveBeenCalled();
  expect(fireEvent.click(link)).toBe(false);
  expect(onOpenMemory).toHaveBeenCalledExactlyOnceWith('7');
});

test('a press within 400 ms after the rows moved opens nothing', () => {
  show([memoryRow('7')], performance.now());
  vi.advanceTimersByTime(399);
  expect(fireEvent.click(screen.getByRole('link'))).toBe(false);
  expect(onOpenMemory).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  fireEvent.click(screen.getByRole('link'));
  expect(onOpenMemory).toHaveBeenCalledOnce();
});

test('the days are written anew at midnight', () => {
  show([memoryRow('7')]);
  const day = formattedDate(new Date(FIFTH), DAY);
  act(() => vi.advanceTimersByTime(6 * 3_600_000 - 1));
  expect(facts()).toEqual([`Clear, preference, ${day}`]);
  act(() => vi.advanceTimersByTime(1));
  const dayWithYear = formattedDate(new Date(FIFTH), { ...DAY, year: 'numeric' });
  expect(facts()).toEqual([`Clear, preference, ${dayWithYear}`]);
});

test('a held Enter that came with the focus opens nothing', () => {
  show([memoryRow('7')]);
  const link = screen.getByRole('link');
  // The browser makes no click of a key that was stopped.
  expect(fireEvent.keyDown(link, { key: 'Enter', repeat: true })).toBe(false);
  expect(fireEvent.keyDown(link, { key: 'Enter' })).toBe(true);
});

describe('100 rows at a time', () => {
  /** 80 strong ones, then clear ones, by their ids. */
  function manyRows(count: number) {
    return Array.from({ length: count }, (_, index) =>
      memoryRow(String(index + 1), { strength: index < 80 ? 0.7 : 0.5 }),
    );
  }

  function showMore() {
    return screen.queryByRole('button', { name: /^Show \d+ more$/ });
  }

  function press(button: HTMLElement | null) {
    if (!button) throw new Error('There is no button for more rows');
    fireEvent.click(button);
  }

  test('the first 100 stand under headings with the whole numbers, then a way to more', () => {
    show(manyRows(250));
    expect(groups().map(([heading, ids]) => [heading, ids?.length])).toEqual([
      ['Strong, 80', 80],
      ['Clear, 170', 20],
    ]);
    const button = screen.getByRole('button', { name: 'Show 100 more' });
    expect(button.nextElementSibling?.textContent).toBe('100 of 250 are shown');
    press(button);
    expect(screen.getAllByRole('link')).toHaveLength(200);
    expect(screen.getByText('200 of 250 are shown')).toBeDefined();
    press(screen.getByRole('button', { name: 'Show 50 more' }));
    expect(screen.getAllByRole('link')).toHaveLength(250);
    expect(showMore()).toBeNull();
    expect(screen.queryByText(/are shown/)).toBeNull();
  });

  test('100 memories need no button, and a group none of whose rows is shown has no heading', () => {
    const { unmount } = show(manyRows(100));
    expect(screen.getAllByRole('link')).toHaveLength(100);
    expect(showMore()).toBeNull();
    unmount();
    show([...manyRows(100), memoryRow('101', { strength: 0.1 })]);
    expect(groups()).toHaveLength(2);
  });

  test('the focus goes to the first new row, and no row takes a press for 400 ms', () => {
    show(manyRows(250));
    press(showMore());
    const firstNew = screen.getAllByRole('link')[100] as HTMLElement;
    expect(document.activeElement).toBe(firstNew);
    vi.advanceTimersByTime(399);
    fireEvent.click(firstNew);
    expect(onOpenMemory).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    fireEvent.click(firstNew);
    expect(onOpenMemory).toHaveBeenCalledExactlyOnceWith('101');
  });

  test('rows that were drawn are not drawn again', () => {
    let draws = 0;
    const [first, ...others] = manyRows(250) as [MemoryRow, ...MemoryRow[]];
    const counted = {
      ...first,
      get topics() {
        draws += 1;
        return [];
      },
    };
    show([counted, ...others]);
    expect(draws).toBeGreaterThan(0);
    draws = 0;
    press(showMore());
    expect(draws).toBe(0);
  });

  test('the number of rows is told, and a list drawn anew starts with it', () => {
    const { unmount } = show(manyRows(250));
    press(showMore());
    expect(onRowCount).toHaveBeenCalledExactlyOnceWith(200);
    unmount();
    show(manyRows(250), undefined, 200);
    expect(screen.getAllByRole('link')).toHaveLength(200);
  });
});
