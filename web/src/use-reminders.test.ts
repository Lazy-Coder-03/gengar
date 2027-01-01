import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { RemindersPlace } from './chat-address.ts';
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
  vi.restoreAllMocks();
});

async function settle() {
  await act(() => vi.advanceTimersByTimeAsync(0));
}

async function look() {
  act(() => void window.dispatchEvent(new Event('focus')));
  await settle();
}

async function waitMinutes(minutes: number) {
  await act(() => vi.advanceTimersByTimeAsync(minutes * 60_000));
}

async function arrive(placeAtFirst?: RemindersPlace) {
  const view = renderHook(
    (place: RemindersPlace | undefined) => useReminders(api, place, onLoginEnded),
    { initialProps: placeAtFirst },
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

test('while the page is in front the reminders are read once a minute', async () => {
  const { result, unmount } = await arrive();
  api.readReminders.mockResolvedValue(remindersList([reminder('7')]));
  await act(() => vi.advanceTimersByTimeAsync(59_999));
  expect(api.readReminders).toHaveBeenCalledOnce();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(api.readReminders).toHaveBeenCalledTimes(2);
  expect(result.current.list?.reminders).toEqual([reminder('7')]);
  await waitMinutes(3);
  expect(api.readReminders).toHaveBeenCalledTimes(5);
  unmount();
  await waitMinutes(3);
  expect(api.readReminders).toHaveBeenCalledTimes(5);
});

test('a hidden page reads nothing, and a look at it reads at once', async () => {
  await arrive();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await waitMinutes(3);
  expect(api.readReminders).toHaveBeenCalledOnce();
  visibility.mockReturnValue('visible');
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
  expect(api.readReminders).toHaveBeenCalledTimes(2);
  await waitMinutes(1);
  expect(api.readReminders).toHaveBeenCalledTimes(3);
});

test('at the reminders none is read by itself', async () => {
  const { rerender } = await arrive({});
  await waitMinutes(3);
  expect(api.readReminders).toHaveBeenCalledOnce();
  rerender(undefined);
  await waitMinutes(1);
  expect(api.readReminders).toHaveBeenCalledTimes(2);
});

test('none is read by itself beside a read that waits for its answer', async () => {
  const reads = holdReads();
  const { result } = await arrive();
  await waitMinutes(2);
  expect(reads).toHaveLength(1);
  // A look reads also then, and the earlier answer leaves one that waits.
  await look();
  await act(async () => reads[0]?.(remindersList([reminder('7')])));
  await waitMinutes(1);
  expect(reads).toHaveLength(2);
  await act(async () => reads[1]?.(remindersList([reminder('8')])));
  expect(result.current.list?.reminders).toEqual([reminder('8')]);
  await waitMinutes(1);
  expect(reads).toHaveLength(3);
});

test('a read by itself that fails asks for no login, and the next look does', async () => {
  const { result } = await arrive();
  api.readReminders.mockResolvedValue(loginEnded);
  await waitMinutes(1);
  expect(result.current.problem).toBe('login-ended');
  expect(onLoginEnded).not.toHaveBeenCalled();
  await look();
  expect(onLoginEnded).toHaveBeenCalledOnce();
});

test('each step to an address of the reminders reads them, and nothing else about it does', async () => {
  const { rerender } = await arrive();
  const place = {};
  rerender(place);
  expect(api.readReminders).toHaveBeenCalledTimes(2);
  rerender(place);
  rerender(undefined);
  expect(api.readReminders).toHaveBeenCalledTimes(2);
  // From one reminder's address to another, which can be newer than the list.
  rerender({ reminderId: '7' });
  rerender({ reminderId: '8' });
  expect(api.readReminders).toHaveBeenCalledTimes(4);
  await settle();
});

test('a page that loads at the reminders reads them once, and again on a return', async () => {
  const place = {};
  const { rerender } = await arrive(place);
  expect(api.readReminders).toHaveBeenCalledOnce();
  rerender(undefined);
  rerender(place);
  expect(api.readReminders).toHaveBeenCalledTimes(2);
  await settle();
});

test('the list names the place that it was asked for at', async () => {
  const first = { reminderId: '7' };
  const { result, rerender } = await arrive(first);
  expect(result.current.listedAt).toBe(first);
  const reads = holdReads();
  const second = { reminderId: '8' };
  rerender(second);
  expect(result.current.listedAt).toBe(first);
  await act(async () => reads[0]?.(remindersList([])));
  expect(result.current.listedAt).toBe(second);
});

test('a change is there after its own read, a later one, or without any', async () => {
  api.readReminders.mockResolvedValue(remindersList([reminder('7'), reminder('8')]));
  const { result } = await arrive();
  const words = () => result.current.list?.reminders.map((one) => one.words);
  const changed = reminder('8', { words: 'Changed' });

  // The read after it fails.
  api.readReminders.mockResolvedValue(noConnection);
  await act(() => result.current.readAfterChange(changed));
  expect(words()).toEqual(['Water bed 7', 'Changed']);
  expect(result.current.problem).toBe('failed');

  // A later read has answered before it.
  const reads = holdReads();
  let after: Promise<void> | undefined;
  act(() => {
    after = result.current.readAfterChange(reminder('8', { words: 'Changed again' }));
  });
  await look();
  await act(async () => reads[1]?.(remindersList([reminder('8', { words: 'Newer' })])));
  await act(async () => {
    reads[0]?.(remindersList([reminder('7')]));
    await after;
  });
  expect(words()).toEqual(['Newer']);
});

test('the answer of an arrival counts, and not a later one of the read before it', async () => {
  const reads = holdReads();
  const { result, rerender } = await arrive();
  rerender({});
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
  const { result, unmount } = renderHook(() => useReminders(api, undefined, onLoginEnded), {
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
