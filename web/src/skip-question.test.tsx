import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SkipQuestion } from './skip-question.tsx';

const NEVER = Number.NEGATIVE_INFINITY;
const linesChangedAt = { current: NEVER };
const latestGoneAt = { current: NEVER };
const onSkip = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  onSkip.mockReset();
  linesChangedAt.current = NEVER;
  latestGoneAt.current = NEVER;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function drawn(isShown: boolean) {
  return (
    <StrictMode>
      <div className="message-list" tabIndex={-1}>
        <SkipQuestion
          isShown={isShown}
          linesChangedAt={linesChangedAt}
          latestGoneAt={latestGoneAt}
          onSkip={onSkip}
        />
      </div>
    </StrictMode>
  );
}

function skip() {
  return screen.getByRole('button', { name: 'Skip this question' });
}

function pass(milliseconds: number) {
  act(() => vi.advanceTimersByTime(milliseconds));
}

test('a press skips, but not in the 400 ms after it has appeared', () => {
  const { rerender } = render(drawn(true));
  expect(skip().dataset.shown).toBe('true');
  pass(399);
  fireEvent.click(skip());
  expect(onSkip).not.toHaveBeenCalled();
  pass(1);
  fireEvent.click(skip());
  expect(onSkip).toHaveBeenCalledOnce();

  rerender(drawn(false));
  pass(1000);
  rerender(drawn(true));
  pass(399);
  fireEvent.click(skip());
  expect(onSkip).toHaveBeenCalledOnce();
  pass(1);
  fireEvent.click(skip());
  expect(onSkip).toHaveBeenCalledTimes(2);
});

test.each([
  ['"Go to latest" has gone', latestGoneAt],
  ['the lines have moved', linesChangedAt],
])('a press right after %s does not skip', (_, changedAt) => {
  render(drawn(true));
  pass(1000);
  changedAt.current = performance.now();
  pass(399);
  fireEvent.click(skip());
  expect(onSkip).not.toHaveBeenCalled();
  pass(1);
  fireEvent.click(skip());
  expect(onSkip).toHaveBeenCalledOnce();
});

test('while it fades out it takes no press, nor the end of one that began then', () => {
  const { rerender } = render(drawn(false));
  pass(1000);
  expect(skip().dataset.shown).toBe('false');
  fireEvent.click(skip());
  fireEvent.pointerDown(skip());
  rerender(drawn(true));
  pass(1000);
  fireEvent.click(skip(), { detail: 1 });
  expect(onSkip).not.toHaveBeenCalled();
});

test('a tap leaves the focus where it was', () => {
  render(drawn(true));
  const press = createEvent.mouseDown(skip());
  fireEvent(skip(), press);
  expect(press.defaultPrevented).toBe(true);
});

test('the focus on it goes to the messages when it hides', () => {
  const { rerender } = render(drawn(true));
  skip().focus();
  rerender(drawn(false));
  expect(document.activeElement).toBe(document.querySelector('.message-list'));
});
