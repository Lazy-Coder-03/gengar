import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { loginEnded, noConnection } from './memories-api-fake.ts';
import { createRemindersApiFake, reminder, remindersList } from './reminders-api-fake.ts';
import type { RemindersList } from './reminders-types.ts';
import type { Answer } from './types.ts';
import { useReminders } from './use-reminders.ts';

let api: ReturnType<typeof createRemindersApiFake>;
const onLoginEnded = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  api = createRemindersApiFake();
  onLoginEnded.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

async function settle() {
  await act(() => vi.advanceTimersByTimeAsync(0));
}

async function look() {
  act(() => void window.dispatchEvent(new Event('focus')));
  await settle();
}

async function arrive(isAtFirst = false) {
  const view = renderHook(
    (isAtReminders: boolean) => useReminders(api, isAtReminders, onLoginEnded),
    {
      initialProps: isAtFirst,
    },
  );
  await settle();
  return view;
}

/** Keeps every read waiting. Each is answered by its place in the list given back. */
function holdReads() {
  const held: ((answer: Answer<RemindersList>) => void)[] = [];
  api.readReminders.mockImplementation(() => new Promise((resolve) => held.push(resolve)));
  return held;
}

test('the reminders are read on arrival, once', async () => {
  api.readReminders.mockResolvedValue(remindersList([reminder('7')]));
  const { result } = await arrive();
  expect(api.readReminders).toHaveBeenCalledOnce();
  expect(result.current.list).toEqual(remindersList([reminder('7')]).value);
  expect(result.current.problem).toBeUndefined();
});

test('the reminders are read again at a look', async () => {
  api.readReminders.mockResolvedValue(remindersList([reminder('7')]));
  const { result } = await arrive();
  const reads = holdReads();
  await look();
  expect(api.readReminders).toHaveBeenCalledTimes(2);
  // Until the answer nothing changes.
  expect(result.current.list?.reminders).toEqual([reminder('7')]);
  await act(async () => reads[0]?.(remindersList([reminder('8')])));
  expect(result.current.list?.reminders).toEqual([reminder('8')]);

  act(() => void document.dispatchEvent(new Event('visibilitychange')));
  expect(api.readReminders).toHaveBeenCalledTimes(3);
});

test('each arrival at the reminders reads them, and nothing else about their page does', async () => {
  const { rerender } = await arrive();
  rerender(true);
  expect(api.readReminders).toHaveBeenCalledTimes(2);
  // From one reminder's address to another.
  rerender(true);
  rerender(false);
  expect(api.readReminders).toHaveBeenCalledTimes(2);
  rerender(true);
  expect(api.readReminders).toHaveBeenCalledTimes(3);
  await settle();
});

test('a page that loads at the reminders reads them once, and again on a return', async () => {
  const { rerender } = await arrive(true);
  expect(api.readReminders).toHaveBeenCalledOnce();
  rerender(false);
  rerender(true);
  expect(api.readReminders).toHaveBeenCalledTimes(2);
  await settle();
});

test('the answer of an arrival counts, and not a later one of the read before it', async () => {
  const reads = holdReads();
  const { result, rerender } = await arrive();
  rerender(true);
  await act(async () => reads[1]?.(remindersList([reminder('8')])));
  await act(async () => reads[0]?.(remindersList([reminder('7')])));
  expect(result.current.list?.reminders).toEqual([reminder('8')]);
});

test('a later read that failed keeps the old reminders', async () => {
  api.readReminders.mockResolvedValue(remindersList([reminder('7')]));
  const { result } = await arrive();
  api.readReminders.mockResolvedValue(noConnection);
  await look();
  expect(result.current.problem).toBe('failed');
  expect(result.current.list).toEqual(remindersList([reminder('7')]).value);

  api.readReminders.mockResolvedValue(loginEnded);
  await look();
  expect(result.current.problem).toBe('login-ended');
  expect(result.current.list?.reminders).toEqual([reminder('7')]);
  expect(onLoginEnded).toHaveBeenCalledOnce();

  api.readReminders.mockResolvedValue(remindersList([reminder('8')]));
  await look();
  expect(result.current.problem).toBeUndefined();
  expect(result.current.list?.reminders).toEqual([reminder('8')]);
});

test('a try takes the problem away until its own answer', async () => {
  api.readReminders.mockResolvedValue(remindersList([reminder('7')]));
  const { result } = await arrive();
  api.readReminders.mockResolvedValue(noConnection);
  await look();
  expect(result.current.problem).toBe('failed');
  const reads = holdReads();
  act(() => result.current.retry());
  expect(result.current.problem).toBeUndefined();
  expect(result.current.list?.reminders).toEqual([reminder('7')]);
  await act(async () => reads[0]?.(noConnection));
  expect(result.current.problem).toBe('failed');
});

test('the answer of an earlier read does not take the place of a later one', async () => {
  const reads = holdReads();
  const { result } = await arrive();
  await look();
  await act(async () => reads[1]?.(remindersList([reminder('8')])));
  await act(async () => reads[0]?.(remindersList([reminder('7')])));
  expect(result.current.list?.reminders).toEqual([reminder('8')]);
});

test.each([
  ['reminders', remindersList([reminder('7')])],
  ['no connection', noConnection],
  ['an ended login', loginEnded],
])('an answer after the page was left changes nothing: %s', async (_, late) => {
  const reads = holdReads();
  const { result, unmount } = renderHook(() => useReminders(api, false, onLoginEnded), {
    wrapper: StrictMode,
  });
  const before = result.current.list;
  expect(reads).not.toEqual([]);
  unmount();
  await act(async () => {
    for (const answer of reads) answer(late);
  });
  expect(result.current.list).toBe(before);
  expect(onLoginEnded).not.toHaveBeenCalled();
  await look();
  expect(api.readReminders).toHaveBeenCalledTimes(reads.length);
});
