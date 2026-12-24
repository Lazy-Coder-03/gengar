import { act, fireEvent, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { useLoadedChats } from './loaded-chats.ts';
import type { Answer, Api, ChatSummary } from './types.ts';

function chat(id: string, firstWords: string): ChatSummary {
  const createdAt = '2026-12-24T09:00:00.000Z';
  return { id, title: null, firstWords, createdAt, archivedAt: null };
}

const garden = chat('1', 'Plan the garden');
const gate = chat('2', 'Fix the gate');

const lost: Answer<never> = { ok: false, failure: { kind: 'no-connection' } };
const loginEnded: Answer<never> = { ok: false, failure: { kind: 'login-ended' } };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function loaded(...chats: ChatSummary[]): Answer<ChatSummary[]> {
  return { ok: true, value: chats };
}

// Each load waits until the test answers it, so that the order of answers is the test's choice.
function setUp(strict = false) {
  const waiting: ((answer: Answer<ChatSummary[]>) => void)[] = [];
  const listChats = vi.fn(
    () => new Promise<Answer<ChatSummary[]>>((resolve) => waiting.push(resolve)),
  );
  const api = { listChats } as unknown as Api;
  const onLoginEnded = vi.fn();
  // A new function at every render, as a caller that writes it inline passes.
  const view = renderHook(() => useLoadedChats(api, () => onLoginEnded()), {
    wrapper: strict ? StrictMode : undefined,
  });

  const answer = async (load: number, value: Answer<ChatSummary[]>) => {
    await act(async () => waiting[load]?.(value));
  };
  const reload = () => {
    act(() => {
      view.result.current.reload();
    });
  };
  return { listChats, onLoginEnded, answer, reload, result: view.result, unmount: view.unmount };
}

test('it loads at once', () => {
  const { listChats, result } = setUp();
  expect(listChats).toHaveBeenCalledTimes(1);
  expect(result.current).toMatchObject({ status: 'loading', chats: [], refreshFailed: false });
});

test('archived chats are kept apart from the main list', async () => {
  const { answer, result } = setUp();
  const archived = { ...chat('3', 'Sort the shed'), archivedAt: '2026-12-24T10:00:00.000Z' };
  await answer(0, loaded(garden, archived, gate));
  expect(result.current).toMatchObject({
    status: 'loaded',
    chats: [garden, gate],
    archivedChats: [archived],
    refreshFailed: false,
  });
});

test('a chat with a title and no first words is listed', async () => {
  const { answer, result } = setUp();
  const titled = { ...chat('3', ''), title: 'Seed catalogue' };
  await answer(0, loaded(titled));
  expect(result.current.chats).toEqual([titled]);
});

test('a chat with neither is left out', async () => {
  const { answer, result } = setUp();
  const archived = { ...chat('4', ''), archivedAt: '2026-12-24T10:00:00.000Z' };
  await answer(0, loaded(garden, chat('3', ''), archived));
  expect(result.current).toMatchObject({ chats: [garden], archivedChats: [] });
});

test('a first load that fails is failed, and another try shows loading again', async () => {
  const { answer, reload, listChats, result } = setUp();
  await answer(0, lost);
  expect(result.current).toMatchObject({ status: 'failed', chats: [], refreshFailed: false });
  reload();
  expect(listChats).toHaveBeenCalledTimes(2);
  expect(result.current.status).toBe('loading');
  await answer(1, loaded(garden));
  expect(result.current).toMatchObject({ status: 'loaded', chats: [garden] });
});

test('a later load that fails keeps the rows, and the next good one clears that', async () => {
  const { answer, reload, result } = setUp();
  await answer(0, loaded(garden));
  reload();
  expect(result.current.status).toBe('loaded');
  await answer(1, lost);
  expect(result.current).toMatchObject({ status: 'loaded', chats: [garden], refreshFailed: true });
  reload();
  await answer(2, loaded(garden, gate));
  expect(result.current).toMatchObject({ chats: [garden, gate], refreshFailed: false });
});

test('another try after a failed refresh takes the failure away while it waits', async () => {
  const { answer, reload, result } = setUp();
  await answer(0, loaded(garden));
  reload();
  await answer(1, lost);
  reload();
  expect(result.current).toMatchObject({
    status: 'loaded',
    chats: [garden],
    refreshFailed: false,
  });
  await answer(2, lost);
  expect(result.current.refreshFailed).toBe(true);
});

test('the answer of an older load that arrives late is dropped', async () => {
  const { answer, reload, result } = setUp();
  reload();
  await answer(1, loaded(gate));
  await answer(0, loaded(garden));
  expect(result.current.chats).toEqual([gate]);
});

test('an older load cannot end the login or fail the list late', async () => {
  const { answer, reload, onLoginEnded, result } = setUp();
  reload();
  reload();
  await answer(2, loaded(gate));
  await answer(0, loginEnded);
  await answer(1, lost);
  expect(onLoginEnded).not.toHaveBeenCalled();
  expect(result.current).toMatchObject({ status: 'loaded', refreshFailed: false });
});

test('a first load refused for the login is reported and failed', async () => {
  const { answer, onLoginEnded, result } = setUp();
  await answer(0, loginEnded);
  expect(onLoginEnded).toHaveBeenCalledTimes(1);
  expect(result.current).toMatchObject({ status: 'failed', chats: [], refreshFailed: false });
});

test('a later load refused for the login is reported and keeps the rows', async () => {
  const { answer, reload, onLoginEnded, result } = setUp();
  await answer(0, loaded(garden));
  reload();
  await answer(1, loginEnded);
  expect(onLoginEnded).toHaveBeenCalledTimes(1);
  expect(result.current).toMatchObject({ status: 'loaded', chats: [garden], refreshFailed: true });
});

test('the callback of the latest render is the one that is told', async () => {
  const api = { listChats: vi.fn(async () => loginEnded) } as unknown as Api;
  const first = vi.fn();
  const latest = vi.fn();
  const { result, rerender } = renderHook((onLoginEnded) => useLoadedChats(api, onLoginEnded), {
    initialProps: first,
  });
  await act(async () => {});
  first.mockClear();
  rerender(latest);
  await act(async () => result.current.reload());
  expect(latest).toHaveBeenCalledTimes(1);
  expect(first).not.toHaveBeenCalled();
});

test('another Api is loaded from at once', async () => {
  const first = { listChats: async () => loaded(garden) } as unknown as Api;
  const other = { listChats: async () => loaded(gate) } as unknown as Api;
  const { result, rerender } = renderHook((api) => useLoadedChats(api, () => {}), {
    initialProps: first,
  });
  await act(async () => {});
  await act(async () => rerender(other));
  expect(result.current.chats).toEqual([gate]);
});

test('the list loads in strict mode, which runs the first load twice', async () => {
  const { answer, listChats, result } = setUp(true);
  expect(listChats).toHaveBeenCalledTimes(2);
  await answer(1, loaded(garden));
  expect(result.current.status).toBe('loaded');
});

function see(state: DocumentVisibilityState) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  fireEvent(document, new Event('visibilitychange'));
}

test('the list is read again when the page is seen again', async () => {
  const { answer, listChats, result } = setUp();
  await answer(0, loaded(garden));
  see('hidden');
  expect(listChats).toHaveBeenCalledTimes(1);
  see('visible');
  expect(listChats).toHaveBeenCalledTimes(2);
  await answer(1, loaded(gate));
  expect(result.current.chats).toEqual([gate]);
});

test('the list is read again when the window gets the focus', async () => {
  const { answer, listChats, result } = setUp();
  await answer(0, loaded(garden));
  fireEvent(window, new FocusEvent('focus'));
  expect(listChats).toHaveBeenCalledTimes(2);
  await answer(1, loaded(gate));
  expect(result.current.chats).toEqual([gate]);
});

test('a list whose answer never comes is asked for anew when the page is seen again', async () => {
  const { answer, result } = setUp();
  see('hidden');
  see('visible');
  await answer(1, loaded(garden));
  expect(result.current).toMatchObject({ status: 'loaded', chats: [garden] });
});

test('a page that is gone reads nothing', () => {
  const { listChats, unmount } = setUp();
  unmount();
  see('visible');
  fireEvent(window, new FocusEvent('focus'));
  expect(listChats).toHaveBeenCalledTimes(1);
});
