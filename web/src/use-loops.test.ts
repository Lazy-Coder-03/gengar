import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { LoopsPlace } from './chat-address.ts';
import { createLoopsApiFake, loopRow, loopsList } from './loops-api-fake.ts';
import type { LoopsList } from './loops-types.ts';
import { loginEnded, noConnection } from './memories-api-fake.ts';
import type { Answer } from './types.ts';
import { useLoops } from './use-loops.ts';

let api: ReturnType<typeof createLoopsApiFake>;
const onLoginEnded = vi.fn();

const coming = loopRow('1');
const running = loopRow('2', { state: 'running', runningRunId: '9' });

beforeEach(() => {
  vi.useFakeTimers();
  api = createLoopsApiFake();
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

async function wait(milliseconds: number) {
  await act(() => vi.advanceTimersByTimeAsync(milliseconds));
}

async function arrive(placeAtFirst?: LoopsPlace) {
  const view = renderHook((place: LoopsPlace | undefined) => useLoops(api, place, onLoginEnded), {
    initialProps: placeAtFirst,
  });
  await settle();
  return view;
}

/** Keeps every read waiting. Each is answered by its place in the list given back. */
function holdReads() {
  const held: ((answer: Answer<LoopsList>) => void)[] = [];
  api.readLoops.mockImplementation(() => new Promise((resolve) => held.push(resolve)));
  return held;
}

test('the loops are read on arrival and again at a look', async () => {
  api.readLoops.mockResolvedValue(loopsList([coming]));
  const { result } = await arrive();
  expect(api.readLoops).toHaveBeenCalledOnce();
  expect(result.current.list).toEqual(loopsList([coming]).value);
  await look();
  expect(api.readLoops).toHaveBeenCalledTimes(2);
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
  expect(api.readLoops).toHaveBeenCalledTimes(3);
});

test('each step to an address of the loops reads them, and nothing else about it does', async () => {
  const { rerender } = await arrive();
  const place = {};
  rerender(place);
  rerender(place);
  rerender(undefined);
  expect(api.readLoops).toHaveBeenCalledTimes(2);
  rerender({ loopId: '1' });
  expect(api.readLoops).toHaveBeenCalledTimes(3);
});

test('a start at an address of the loops reads once', async () => {
  await arrive({ loopId: '1' });
  expect(api.readLoops).toHaveBeenCalledOnce();
});

test.each<[string, LoopsPlace | undefined]>([
  ['in a chat', undefined],
  ['at the list', {}],
  ['at one loop', { loopId: '1' }],
])('each minute, %s, while no loop in sight runs', async (_, place) => {
  api.readLoops.mockResolvedValue(loopsList([coming]));
  const { unmount } = await arrive(place);
  await wait(59_999);
  expect(api.readLoops).toHaveBeenCalledOnce();
  await wait(1);
  expect(api.readLoops).toHaveBeenCalledTimes(2);
  await wait(3 * 60_000);
  expect(api.readLoops).toHaveBeenCalledTimes(5);
  unmount();
  await wait(3 * 60_000);
  expect(api.readLoops).toHaveBeenCalledTimes(5);
});

test.each<[string, LoopsPlace]>([
  ['at the list', {}],
  ['at the loop that runs', { loopId: '2' }],
  ['at its run', { loopId: '2', runId: '9' }],
])('5 s while one runs, %s', async (_, place) => {
  api.readLoops.mockResolvedValue(loopsList([coming, running]));
  await arrive(place);
  await wait(4_999);
  expect(api.readLoops).toHaveBeenCalledOnce();
  await wait(1);
  expect(api.readLoops).toHaveBeenCalledTimes(2);
  await wait(10_000);
  expect(api.readLoops).toHaveBeenCalledTimes(4);
});

test.each<[string, LoopsPlace | undefined]>([
  ['in a chat', undefined],
  ['at another loop', { loopId: '1' }],
])('a running loop out of sight, %s, is read each minute', async (_, place) => {
  api.readLoops.mockResolvedValue(loopsList([coming, running]));
  await arrive(place);
  await wait(59_999);
  expect(api.readLoops).toHaveBeenCalledOnce();
  await wait(1);
  expect(api.readLoops).toHaveBeenCalledTimes(2);
});

test('when the run ends the loops are read each minute again', async () => {
  api.readLoops.mockResolvedValue(loopsList([running]));
  await arrive({});
  api.readLoops.mockResolvedValue(loopsList([coming]));
  await wait(5_000);
  expect(api.readLoops).toHaveBeenCalledTimes(2);
  await wait(59_999);
  expect(api.readLoops).toHaveBeenCalledTimes(2);
  await wait(1);
  expect(api.readLoops).toHaveBeenCalledTimes(3);
});

test('a hidden page reads nothing by itself', async () => {
  api.readLoops.mockResolvedValue(loopsList([running]));
  await arrive({});
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await wait(3 * 60_000);
  expect(api.readLoops).toHaveBeenCalledOnce();
});

test('none is read by itself beside a read that waits for its answer', async () => {
  const reads = holdReads();
  await arrive();
  await wait(3 * 60_000);
  expect(reads).toHaveLength(1);
  await act(async () => reads[0]?.(loopsList([coming])));
  await wait(60_000);
  expect(reads).toHaveLength(2);
});

test.each([
  ['failed', noConnection],
  ['login-ended', loginEnded],
])('a failed read keeps the list and says %s', async (problem, failure) => {
  api.readLoops.mockResolvedValue(loopsList([coming]));
  const { result } = await arrive();
  api.readLoops.mockResolvedValue(failure);
  await look();
  expect(result.current.list?.loops).toEqual([coming]);
  expect(result.current.problem).toBe(problem);
  api.readLoops.mockResolvedValue(loopsList([running]));
  await look();
  expect(result.current.list?.loops).toEqual([running]);
  expect(result.current.problem).toBeUndefined();
});

test('a failed read keeps the list, and an ended login is told at a look but not at a timer', async () => {
  const { result } = await arrive();
  api.readLoops.mockResolvedValue(loginEnded);
  await wait(60_000);
  expect(result.current.list?.loops).toEqual([]);
  expect(result.current.problem).toBe('login-ended');
  expect(onLoginEnded).not.toHaveBeenCalled();
  await look();
  expect(onLoginEnded).toHaveBeenCalledOnce();
});

test('Try again takes the notice away and reads', async () => {
  api.readLoops.mockResolvedValue(noConnection);
  const { result } = await arrive();
  const reads = holdReads();
  act(() => result.current.retry());
  expect(result.current.problem).toBeUndefined();
  await act(async () => reads[0]?.(loopsList([coming])));
  expect(result.current.list?.loops).toEqual([coming]);
});

test('a late answer is dropped, after a newer one', async () => {
  const reads = holdReads();
  const { result } = await arrive();
  await look();
  await act(async () => reads[1]?.(loopsList([running])));
  await act(async () => reads[0]?.(loopsList([coming])));
  expect(result.current.list?.loops).toEqual([running]);
});

test('a late answer is dropped, after the page left', async () => {
  const reads = holdReads();
  const { unmount } = renderHook(() => useLoops(api, undefined, onLoginEnded), {
    wrapper: StrictMode,
  });
  unmount();
  await act(async () => {
    for (const answer of reads) answer(loginEnded);
  });
  expect(onLoginEnded).not.toHaveBeenCalled();
});

const due = (id: string) => loopRow(id, { state: 'due' });

/** In steps, since what a timer changes is drawn only at the end of each. */
async function readsIn(seconds: number) {
  const before = api.readLoops.mock.calls.length;
  for (let passed = 0; passed < seconds; passed += 1) await wait(1_000);
  return api.readLoops.mock.calls.length - before;
}

test.each<[string, LoopsPlace]>([
  ['at the list', {}],
  ['at the loop that is due', { loopId: '3' }],
])('5 s in the first minute that one is due, %s', async (_, place) => {
  api.readLoops.mockResolvedValue(loopsList([coming, due('3')]));
  await arrive(place);
  expect(await readsIn(59)).toBe(11);
  expect(await readsIn(600)).toBe(10);
  // Another one that becomes due has a minute of its own.
  api.readLoops.mockResolvedValue(loopsList([coming, due('3'), due('4')]));
  await look();
  // Out of sight it changes nothing: the one read is that of the minute.
  expect(await readsIn(20)).toBe(place.loopId ? 1 : 4);
});

test.each<[string, LoopsPlace | undefined]>([
  ['in a chat', undefined],
  ['at another loop', { loopId: '1' }],
])('a loop that is due out of sight, %s, is read each minute', async (_, place) => {
  api.readLoops.mockResolvedValue(loopsList([coming, due('3')]));
  await arrive(place);
  expect(await readsIn(59)).toBe(0);
  expect(await readsIn(1)).toBe(1);
});
