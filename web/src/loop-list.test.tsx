import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LoopList } from './loop-list.tsx';
import { loopRow } from './loops-api-fake.ts';
import type { LoopRow } from './loops-types.ts';

const one = loopRow('1', { name: 'One' });
const two = loopRow('2', { name: 'Two' });
const onOpen = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

function pass(milliseconds: number) {
  act(() => void vi.advanceTimersByTime(milliseconds));
}

function show(loops: LoopRow[]) {
  const { rerender } = render(<LoopList loops={loops} onOpen={onOpen} />);
  pass(1000);
  return (next: LoopRow[]) => rerender(<LoopList loops={next} onOpen={onOpen} />);
}

/** Whether the press opened the loop. A press that does not is also not followed by the browser. */
function press(name: string): boolean {
  onOpen.mockClear();
  const wasNotPrevented = fireEvent.click(screen.getByRole('link', { name }));
  expect(wasNotPrevented).toBe(false);
  return onOpen.mock.calls.length === 1;
}

test.each<[string, LoopRow[]]>([
  ['changes part', [{ ...two, part: 'paused' }, one]],
  ['changes place in its part', [two, one]],
  ['comes', [loopRow('3', { name: 'Three' }), one, two]],
  ['goes', [two]],
])('400 ms: a row that %s does so at once, and no press counts for that long', (_, next) => {
  const redraw = show([one, two]);
  redraw(next);
  const names = next.map((row) => screen.getByRole('link', { name: row.name }).textContent);
  expect(names).toHaveLength(next.length);
  pass(399);
  expect(press('Two')).toBe(false);
  // The press began the rest anew: steady taps are all meant for what stood there before.
  pass(399);
  expect(press('Two')).toBe(false);
  pass(400);
  expect(press('Two')).toBe(true);
});

test('400 ms: new words in a row that stays hold no press back', () => {
  const redraw = show([one, two]);
  redraw([{ ...one, lastLine: 'Fri 1 Jan 2027, 09:00: nothing to say' }, two]);
  expect(press('Two')).toBe(true);
});

test('400 ms: the list as it arrives takes a press at once', () => {
  render(<LoopList loops={[one, two]} onOpen={onOpen} />);
  expect(press('Two')).toBe(true);
});
