import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  allMemories,
  createMemoriesApiFake,
  loginEnded,
  memoryRow,
  noConnection,
} from './memories-api-fake.ts';
import type { AllMemories } from './memories-types.ts';
import type { Answer } from './types.ts';
import { useMemories } from './use-memories.ts';

const ARRIVED = new Date(2026, 5, 9, 14, 5);

let api: ReturnType<typeof createMemoriesApiFake>;
const onLoginEnded = vi.fn();

beforeEach(() => {
  vi.useFakeTimers({ now: ARRIVED });
  api = createMemoriesApiFake();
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

async function arrive() {
  const view = renderHook(() => useMemories(api, onLoginEnded));
  await settle();
  return view;
}

/** Keeps every read waiting. Each is answered by its place in the list given back. */
function holdReads() {
  const held: ((answer: Answer<AllMemories>) => void)[] = [];
  api.readMemories.mockImplementation(() => new Promise((resolve) => held.push(resolve)));
  return held;
}

test('the memories are read on arrival, once', async () => {
  api.readMemories.mockResolvedValue(allMemories([memoryRow('7')], 1));
  const { result } = await arrive();
  expect(api.readMemories).toHaveBeenCalledOnce();
  expect(result.current.all).toEqual({
    memories: [memoryRow('7')],
    count: 1,
    readAt: ARRIVED.toISOString(),
  });
  expect(result.current.problem).toBeUndefined();
});

test('the memories are read again at a look', async () => {
  api.readMemories.mockResolvedValue(allMemories([memoryRow('7')]));
  const { result } = await arrive();
  const reads = holdReads();
  await look();
  expect(api.readMemories).toHaveBeenCalledTimes(2);
  // Until the answer nothing changes.
  expect(result.current.all?.memories).toEqual([memoryRow('7')]);
  await act(async () => reads[0]?.(allMemories([memoryRow('8')])));
  expect(result.current.all?.memories).toEqual([memoryRow('8')]);

  act(() => void document.dispatchEvent(new Event('visibilitychange')));
  expect(api.readMemories).toHaveBeenCalledTimes(3);
});

test('a later read that failed keeps the old memories and the time of their read', async () => {
  api.readMemories.mockResolvedValue(allMemories([memoryRow('7')]));
  const { result } = await arrive();
  api.readMemories.mockResolvedValue(noConnection);
  vi.setSystemTime(new Date(2026, 5, 9, 15, 0));
  await look();
  expect(result.current.problem).toBe('failed');
  expect(result.current.all).toMatchObject({
    memories: [memoryRow('7')],
    readAt: ARRIVED.toISOString(),
  });

  api.readMemories.mockResolvedValue(loginEnded);
  await look();
  expect(result.current.problem).toBe('login-ended');
  expect(result.current.all?.memories).toEqual([memoryRow('7')]);
  expect(onLoginEnded).toHaveBeenCalledOnce();

  api.readMemories.mockResolvedValue(allMemories([memoryRow('8')]));
  await look();
  expect(result.current.problem).toBeUndefined();
  expect(result.current.all?.readAt).toBe(new Date(2026, 5, 9, 15, 0).toISOString());
});

test('a try takes the problem away until its own answer', async () => {
  api.readMemories.mockResolvedValue(noConnection);
  const { result } = await arrive();
  expect(result.current.problem).toBe('failed');
  const reads = holdReads();
  act(() => result.current.retry());
  expect(result.current.problem).toBeUndefined();
  await act(async () => reads[0]?.(noConnection));
  expect(result.current.problem).toBe('failed');
});

test('the answer of an earlier read does not take the place of a later one', async () => {
  const reads = holdReads();
  const { result } = await arrive();
  await look();
  await act(async () => reads[1]?.(allMemories([memoryRow('8')])));
  await act(async () => reads[0]?.(allMemories([memoryRow('7')])));
  expect(result.current.all?.memories).toEqual([memoryRow('8')]);
});

test.each([
  ['memories', allMemories([memoryRow('7')])],
  ['no connection', noConnection],
  ['an ended login', loginEnded],
])('an answer after the page was left changes nothing: %s', async (_, late) => {
  const reads = holdReads();
  const { result, unmount } = renderHook(() => useMemories(api, onLoginEnded), {
    wrapper: StrictMode,
  });
  const before = result.current.all;
  expect(reads).not.toEqual([]);
  unmount();
  await act(async () => {
    for (const answer of reads) answer(late);
  });
  expect(result.current.all).toBe(before);
  expect(onLoginEnded).not.toHaveBeenCalled();
  await look();
  expect(api.readMemories).toHaveBeenCalledTimes(reads.length);
});
