import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { RunFoot } from './run-foot.tsx';
import type { Answer } from './types.ts';

const onStop = vi.fn<() => Promise<Answer<undefined>>>();
let answerStop: (answer: Answer<undefined>) => void;

beforeEach(() => {
  vi.useFakeTimers();
  onStop.mockReset();
  onStop.mockImplementation(() => new Promise((resolve) => (answerStop = resolve)));
});

afterEach(() => vi.useRealTimers());

type PageProps = { hasFoot?: boolean; name?: string; replyCount?: number };

function Page({ hasFoot = true, name = 'Free disk space', replyCount = 0 }: PageProps) {
  return (
    <StrictMode>
      {/* biome-ignore lint/a11y/useSemanticElements: as the list of messages is */}
      <div className="message-list" role="group" aria-label="Messages" tabIndex={-1} />
      {hasFoot && <RunFoot loopName={name} replyCount={replyCount} onStop={onStop} />}
    </StrictMode>
  );
}

async function wait(milliseconds: number) {
  await act(() => vi.advanceTimersByTimeAsync(milliseconds));
}

/** The button has stood long enough for a press. */
async function showFoot() {
  const view = render(<Page />);
  await wait(400);
  return view;
}

function button() {
  return screen.getByRole('button');
}

/** What is drawn in the button. */
function word() {
  return button().querySelector('[aria-hidden="true"]')?.textContent;
}

async function answer(given: Answer<undefined>) {
  await act(async () => answerStop(given));
}

test('Stop has the name of the loop, which no browser translates', async () => {
  const { rerender } = render(<Page name={'Disk \u202Eecaps'} />);
  expect(screen.getByRole('button', { name: 'Stop, Disk [U+202E]ecaps' })).toBe(button());
  expect(word()).toBe('Stop');
  expect(button().querySelector('bdi')?.getAttribute('translate')).toBe('no');
  // The name is read apart from the run, and can be missing.
  rerender(
    <StrictMode>
      <RunFoot loopName={undefined} replyCount={1} onStop={onStop} />
    </StrictMode>,
  );
  expect(screen.getByRole('button', { name: 'Stop' })).toBe(button());
});

test('Stop says Stopping after 200 ms, asks once and keeps the focus', async () => {
  await showFoot();
  button().focus();
  fireEvent.click(button());
  expect(onStop).toHaveBeenCalledOnce();
  expect(button().getAttribute('aria-disabled')).toBe('true');
  await wait(199);
  expect(word()).toBe('Stop');
  await wait(1);
  expect(word()).toBe('Stopping');
  expect(screen.getByRole('button', { name: 'Stopping, Free disk space' })).toBe(button());
  expect(document.activeElement).toBe(button());
  fireEvent.click(button());
  // It is stopped, and the foot stays until the page knows how the run ended.
  await answer({ ok: true, value: undefined });
  fireEvent.click(button());
  await wait(5_000);
  expect(word()).toBe('Stopping');
  expect(onStop).toHaveBeenCalledOnce();
});

test('Stopping holds for the reply it was pressed for', async () => {
  const { rerender } = await showFoot();
  fireEvent.click(button());
  await answer({ ok: true, value: undefined });
  await wait(200);
  // Pressed before the reply began, it is meant for the one that begins, and for no later one.
  rerender(<Page replyCount={1} />);
  expect(word()).toBe('Stopping');
  rerender(<Page replyCount={2} />);
  expect(word()).toBe('Stop');
});

test('another reply can be stopped anew', async () => {
  const { rerender } = render(<Page replyCount={1} />);
  await wait(400);
  button().focus();
  fireEvent.click(button());
  await answer({ ok: true, value: undefined });
  await wait(200);
  expect(word()).toBe('Stopping');
  rerender(<Page replyCount={2} />);
  expect(word()).toBe('Stop');
  expect(document.activeElement).toBe(button());
  fireEvent.click(button());
  expect(onStop).toHaveBeenCalledTimes(2);
});

test('a tap meant for what stood there before does not stop the run', async () => {
  render(<Page />);
  await wait(399);
  fireEvent.click(button());
  expect(onStop).not.toHaveBeenCalled();
  await wait(1);
  fireEvent.click(button());
  expect(onStop).toHaveBeenCalledOnce();
});

test.each<[string, Answer<undefined>, string]>([
  [
    'a lost answer',
    { ok: false, failure: { kind: 'no-connection' } },
    'Not stopped: no connection to the server. Press Stop to try again.',
  ],
  [
    'a refusal',
    { ok: false, failure: { kind: 'refused', status: 500, sentence: 'The server answered 500' } },
    'Not stopped. The server answered 500.',
  ],
  [
    'a refusal with its full stop',
    { ok: false, failure: { kind: 'refused', status: 404, sentence: 'This run does not exist.' } },
    'Not stopped. This run does not exist.',
  ],
])('%s is told beside Stop, which can be pressed again', async (_, failed, sentence) => {
  await showFoot();
  fireEvent.click(button());
  await wait(300);
  await answer(failed);
  expect(screen.getByRole('alert').textContent).toBe(sentence);
  expect(word()).toBe('Stop');
  expect(button().getAttribute('aria-disabled')).toBe('false');
  fireEvent.click(button());
  expect(onStop).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a login that ended is told in the list, and not here', async () => {
  await showFoot();
  fireEvent.click(button());
  await answer({ ok: false, failure: { kind: 'login-ended' } });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(button().getAttribute('aria-disabled')).toBe('false');
});

test('the focus of Stop goes to the list with the foot, and no other focus moves', async () => {
  const { rerender } = await showFoot();
  button().focus();
  rerender(<Page hasFoot={false} />);
  expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Messages' }));

  rerender(<Page />);
  (document.activeElement as HTMLElement).blur();
  rerender(<Page hasFoot={false} />);
  expect(document.activeElement).toBe(document.body);
});
