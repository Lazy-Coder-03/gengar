import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { usePacedText } from './use-paced-text.ts';

let drawingMilliseconds = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
});

afterEach(() => {
  vi.useRealTimers();
});

function showText() {
  let drawn = 'one';
  return renderHook(
    ({ text }) => {
      const shown = usePacedText(text);
      if (shown !== drawn) vi.advanceTimersByTime(drawingMilliseconds);
      drawn = shown;
      return shown;
    },
    { initialProps: { text: 'one' } },
  );
}

test('a text that is quick to draw is shown at once', () => {
  drawingMilliseconds = 49;
  const { result, rerender } = showText();
  for (const text of ['one two', 'one two three']) {
    rerender({ text });
    expect(result.current).toBe(text);
  }
});

test('after a slow drawing the next waits twice as long, and then shows the newest text', () => {
  drawingMilliseconds = 100;
  const { result, rerender } = showText();
  rerender({ text: 'two' });
  expect(result.current).toBe('two');
  rerender({ text: 'three' });
  act(() => vi.advanceTimersByTime(150));
  rerender({ text: 'four' });
  act(() => vi.advanceTimersByTime(49));
  expect(result.current).toBe('two');
  act(() => vi.advanceTimersByTime(1));
  expect(result.current).toBe('four');
});
