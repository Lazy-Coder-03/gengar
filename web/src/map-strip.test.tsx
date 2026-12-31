import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Choice } from './map-choice.ts';
import { MapStrip, type ShownMemory } from './map-strip.tsx';
import { createMemoriesApiFake, memoryRow } from './memories-api-fake.ts';
import type { MemoryRow } from './memories-types.ts';
import { createMemoryPins, type Pinning } from './memory-pin.tsx';

const AT_REST = 'Tap a dot to read it, or press Next.';
const KEY =
  'Close, large and violet is strong. Far, small and grey is faint. A hole marks a pinned one.';
const THIRD: Choice = { from: 'all', ids: ['4', '5', '7'], index: 2 };

let pinning: Pinning;
const onPrevious = vi.fn();
const onNext = vi.fn();
const onOpenMemory = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  pinning = {
    pins: createMemoryPins({ onRead() {}, onGone() {} }),
    api: createMemoriesApiFake(),
    say: vi.fn(),
    takeBack: vi.fn(),
  };
});

afterEach(() => {
  vi.useRealTimers();
});

function strip(shown?: ShownMemory) {
  return (
    <MapStrip
      shown={shown}
      isLoading={false}
      pinning={pinning}
      onPrevious={onPrevious}
      onNext={onNext}
      onOpenMemory={onOpenMemory}
    />
  );
}

function chosen(changes: Partial<MemoryRow> = {}, choice: Choice = THIRD): ShownMemory {
  return { memory: memoryRow('7', changes), choice };
}

function words() {
  const lines = document.querySelectorAll('.map-strip-facts, .map-strip-memory');
  return Array.from(lines, ({ textContent }) => textContent);
}

function resting() {
  return document.querySelector('.map-strip-resting') as HTMLElement;
}

test('at rest it says what to do and what a dot tells, and only Next can be pressed', () => {
  render(strip());
  const lines = Array.from(resting().children, ({ textContent }) => textContent);
  expect(lines).toEqual([AT_REST, KEY, 'The list has the same memories.']);
  expect(resting().getAttribute('aria-hidden')).toBe('false');

  const buttons = screen.getAllByRole('button');
  const pressable = buttons.filter((button) => button.getAttribute('aria-disabled') !== 'true');
  expect(buttons.map(({ textContent }) => textContent).join()).toBe('Previous,Next,Pin,Open');
  expect(pressable.map(({ textContent }) => textContent)).toEqual(['Next']);
  for (const button of buttons) fireEvent.click(button);
  expect(onNext).toHaveBeenCalledOnce();
  expect(onPrevious).not.toHaveBeenCalled();
  expect(onOpenMemory).not.toHaveBeenCalled();
});

const ONLY = { ids: ['7'], index: 0 };
const TEA = { from: 'topic', topic: { key: 'tea', name: 'Tea' }, ...ONLY } as const;

test.each<[string, Partial<MemoryRow>, Choice]>([
  ['Pinned, strong, decision. 3 of 3', { isPinned: true, strength: 1, kind: 'decision' }, THIRD],
  ['Strong, preference. 1 of 1 here', { strength: 0.7 }, { from: 'here', ...ONLY }],
  ['Faint, plan. 1 of 1 in Tea', { strength: 0.1, kind: 'plan' }, TEA],
])('with a chosen one line 1 says "%s", over the memory', (line, changes, choice) => {
  render(strip(chosen(changes, choice)));
  expect(words()).toEqual([line, 'Waters bed 7 on dry days']);
  expect(document.querySelector('strong')?.textContent).toBe(
    changes.isPinned ? 'Pinned' : undefined,
  );
  // What was said at rest stays out of sight and gives the strip its height.
  expect(resting().getAttribute('aria-hidden')).toBe('true');
});

test('a text and a topic that turn or hide letters are drawn as codes, and neither is markup', () => {
  const topic = { key: 'x', name: '\u202Ex<b>' };
  const text = '\u202E<img src=x>';
  render(strip(chosen({ text }, { ...TEA, topic })));
  expect(words()).toEqual(['Clear, preference. 1 of 1 in [U+202E]x<b>', '[U+202E]<img src=x>']);
  expect(document.querySelectorAll('.map-strip bdi.memory-text[translate="no"]')).toHaveLength(2);
  expect(document.querySelector('.map-strip :is(img, b)')).toBeNull();
});

test('Open opens the chosen memory, but not in the moment in which another was chosen', () => {
  const { rerender } = render(strip(chosen()));
  const open = () => screen.getByRole('link', { name: 'Open Waters bed 7 on dry days' });
  expect(open().getAttribute('href')).toBe('/memories/7');
  act(() => void vi.advanceTimersByTime(399));
  expect(fireEvent.click(open())).toBe(false);
  expect(onOpenMemory).not.toHaveBeenCalled();
  act(() => void vi.advanceTimersByTime(1));
  fireEvent.click(open());
  expect(onOpenMemory).toHaveBeenCalledExactlyOnceWith('7');

  const other = { memory: memoryRow('4'), choice: { ...THIRD, index: 0 } };
  rerender(strip(other));
  fireEvent.click(screen.getByRole('link', { name: 'Open Waters bed 4 on dry days' }));
  expect(onOpenMemory).toHaveBeenCalledOnce();
  // The browser opens a new tab for this one.
  act(() => void vi.advanceTimersByTime(400));
  expect(fireEvent.click(screen.getByRole('link'), { ctrlKey: true })).toBe(true);
  expect(onOpenMemory).toHaveBeenCalledOnce();
});

test('Previous and Next keep the focus from one memory to the next', () => {
  const { rerender } = render(strip());
  const next = screen.getByRole('button', { name: 'Next' });
  next.focus();
  rerender(strip(chosen()));
  rerender(strip({ memory: memoryRow('4'), choice: { ...THIRD, index: 0 } }));
  expect(document.activeElement).toBe(next);
  expect(words()).toEqual(['Clear, preference. 1 of 3', 'Waters bed 4 on dry days']);
  fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
  expect(onPrevious).toHaveBeenCalledOnce();
});

// jsdom has no layout, so this reads the stylesheet itself. The browser test measures it.
test('it is as high as at rest, whatever is chosen', () => {
  const styles = readFileSync(join(import.meta.dirname, 'map-strip.css'), 'utf8');
  expect(styles).toMatch(/\.map-strip \{[^}]*background: var\(--color-surface\);/);
  expect(styles).toMatch(
    /\[data-is-unchosen="true"\]\)\[aria-disabled="true"\] \{\s*color: var\(--color-text-muted\);/,
  );
  expect(styles).toMatch(/\.map-strip-resting \{[^}]*min-height: 4\.5rem;/);
  expect(styles).toMatch(/\.map-strip-memory \{[^}]*contain: size;/);
  expect(styles).toMatch(/\.map-strip-memory > \.memory-text \{[^}]*-webkit-line-clamp: 2;/);
});
