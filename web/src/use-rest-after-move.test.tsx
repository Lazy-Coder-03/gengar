import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useRestAfterMove } from './use-rest-after-move.ts';

// As tall as they are, since jsdom draws nothing.
type Row = { name: string; height: number };

const onPress = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    let top = 0;
    for (let one = this.previousElementSibling; one; one = one.previousElementSibling) {
      top += Number(one.getAttribute('data-height'));
    }
    return { top } as DOMRect;
  });
});
afterEach(() => {
  cleanup();
  onPress.mockClear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function Region({ rows }: { rows: Row[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const refusePressTooSoon = useRestAfterMove(ref);
  return (
    <div ref={ref} onClickCapture={refusePressTooSoon}>
      {rows.map(({ name, height }) => (
        <button key={name} type="button" data-height={height} onClick={() => onPress(name)}>
          {name}
        </button>
      ))}
    </div>
  );
}

const first = [
  { name: 'All loops', height: 40 },
  { name: 'Run 9', height: 50 },
  { name: 'Run 8', height: 50 },
];

function press(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

test.each<[string, Row[]]>([
  ['a row that grew above it', [first[0], { name: 'Run 9', height: 90 }, first[2]] as Row[]],
  ['a new row above it', [first[0], { name: 'Run 10', height: 50 }, ...first.slice(1)] as Row[]],
  ['a row that is gone', [first[0], first[2]] as Row[]],
])('after %s a row takes no press for a moment', (_name, rows) => {
  const { rerender } = render(<Region rows={first} />);
  rerender(<Region rows={rows} />);
  press('Run 8');
  expect(onPress).not.toHaveBeenCalled();
  // It has not moved, so a press there was meant for it.
  press('All loops');
  expect(onPress.mock.calls).toEqual([['All loops']]);

  act(() => void vi.advanceTimersByTime(400));
  press('Run 8');
  expect(onPress).toHaveBeenLastCalledWith('Run 8');
});

test('a later move of another row leaves the time of the first one', () => {
  const grown = { name: 'Run 9', height: 90 };
  const last = { name: 'Run 7', height: 50 };
  const { rerender } = render(<Region rows={[...first, last]} />);
  rerender(<Region rows={[first[0], grown, first[2], last] as Row[]} />);
  act(() => void vi.advanceTimersByTime(50));
  rerender(<Region rows={[first[0], grown, { name: 'Run 8', height: 70 }, last] as Row[]} />);
  press('Run 8');
  expect(onPress).not.toHaveBeenCalled();

  act(() => void vi.advanceTimersByTime(350));
  press('Run 8');
  press('Run 7');
  expect(onPress.mock.calls).toEqual([['Run 8']]);
});

test('the first rows, and rows that only follow, hold nothing back', () => {
  const { rerender } = render(<Region rows={first} />);
  press('Run 8');
  rerender(<Region rows={[...first, { name: 'Run 7', height: 50 }]} />);
  press('Run 8');
  expect(onPress).toHaveBeenCalledTimes(2);
});

test('what a press itself has moved is no move of the next read', () => {
  const { rerender } = render(<Region rows={first} />);
  press('Run 9');
  // As an opened part does, without a render of the region.
  screen.getByRole('button', { name: 'Run 9' }).setAttribute('data-height', '90');
  act(() => void vi.advanceTimersByTime(20));
  rerender(<Region rows={[first[0], { name: 'Run 9', height: 90 }, first[2]] as Row[]} />);
  press('Run 8');
  expect(onPress).toHaveBeenLastCalledWith('Run 8');
});
