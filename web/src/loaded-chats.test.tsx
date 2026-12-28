import { act, fireEvent, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { type ChatListView, useLoadedChats } from './loaded-chats.ts';
import type { Answer, Api, ChatSummary } from './types.ts';

function chat(id: string, firstWords: string): ChatSummary {
  const createdAt = '2026-12-24T09:00:00.000Z';
  return {
    id,
    title: null,
    firstWords,
    beganWithFilesAlone: false,
    hasRunningReply: false,
    createdAt,
    archivedAt: null,
  };
}

function archived(chat: ChatSummary): ChatSummary {
  return { ...chat, archivedAt: '2026-12-24T10:00:00.000Z' };
}

const garden = chat('1', 'Plan the garden');
const gate = chat('2', 'Fix the gate');
const shed = chat('3', 'Sort the shed');

const lost: Answer<never> = { ok: false, failure: { kind: 'no-connection' } };
const loginEnded: Answer<never> = { ok: false, failure: { kind: 'login-ended' } };
const done: Answer<undefined> = { ok: true, value: undefined };

function refused(status: number, sentence: string): Answer<never> {
  return { ok: false, failure: { kind: 'refused', status, sentence } };
}

const noSuchChat = refused(404, 'This chat does not exist');

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function ids(chats: ChatSummary[]): string[] {
  return chats.map(({ id }) => id);
}

function loaded(...chats: ChatSummary[]): Answer<ChatSummary[]> {
  return { ok: true, value: chats };
}

type Resolve<Value> = (answer: Answer<Value>) => void;

// Each request waits until the test answers it, so that the order of answers is the test's choice.
function setUp(strict = false) {
  const waiting: Resolve<ChatSummary[]>[] = [];
  const listChats = vi.fn(
    () => new Promise<Answer<ChatSummary[]>>((resolve) => waiting.push(resolve)),
  );
  const waitingMoves: Resolve<undefined>[] = [];
  const askToMove = () => new Promise<Answer<undefined>>((resolve) => waitingMoves.push(resolve));
  const archiveChat = vi.fn(askToMove);
  const unarchiveChat = vi.fn(askToMove);
  const api = { listChats, archiveChat, unarchiveChat } as unknown as Api;
  const onLoginEnded = vi.fn();
  // A new function at every render, as a caller that writes it inline passes.
  const view = renderHook(() => useLoadedChats(api, () => onLoginEnded()), {
    wrapper: strict ? StrictMode : undefined,
  });
  const { result, unmount } = view;

  const answer = async (load: number, value: Answer<ChatSummary[]>) => {
    await act(async () => waiting[load]?.(value));
  };
  // Archive and put back count together, in the order of their presses.
  const answerMove = async (move: number, value: Answer<undefined>) => {
    await act(async () => waitingMoves[move]?.(value));
  };
  const reload = () => {
    act(() => {
      result.current.reload();
    });
  };
  const archive = (chatId: string) => act(() => result.current.archive(chatId));
  const putBack = (chatId: string) => act(() => result.current.putBack(chatId));
  const settleMoves = (view: ChatListView) => act(() => result.current.settleMoves(view));
  const settleMove = (chatId: string) => act(() => result.current.settleMove(chatId));
  const markDeleted = (chatId: string) => act(() => result.current.markDeleted(chatId));
  const requests = { listChats, archiveChat, unarchiveChat };
  const releaseFailedMove = (chatId: string) => act(() => result.current.releaseFailedMove(chatId));
  const presses = { reload, archive, putBack, settleMoves, settleMove, releaseFailedMove };
  const calls = { ...requests, ...presses, markDeleted, onLoginEnded };
  return { ...calls, answer, answerMove, result, unmount };
}

test('it loads at once', () => {
  const { listChats, result } = setUp();
  expect(listChats).toHaveBeenCalledTimes(1);
  expect(result.current).toMatchObject({ status: 'loading', chats: [], refreshFailed: false });
});

test('archived chats are kept apart from the main list', async () => {
  const { answer, result } = setUp();
  await answer(0, loaded(garden, archived(shed), gate));
  expect(result.current).toMatchObject({
    status: 'loaded',
    chats: [garden, gate],
    archivedChats: [archived(shed)],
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
  await answer(0, loaded(garden, chat('3', ''), archived(chat('4', ''))));
  expect(result.current).toMatchObject({ chats: [garden], archivedChats: [] });
});

test('a chat of files alone is listed', async () => {
  const { answer, result } = setUp();
  const files = { ...chat('3', ''), beganWithFilesAlone: true };
  await answer(0, loaded(files, archived({ ...files, id: '4' })));
  expect(result.current.chats).toEqual([files]);
  expect(ids(result.current.archivedChats)).toEqual(['4']);
});

test('an empty chat is left out', async () => {
  const { answer, result } = setUp();
  await answer(0, loaded(garden, chat('3', '')));
  expect(result.current.chats).toEqual([garden]);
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

test('coming back to the page moves no row before the list is answered', async () => {
  const { answer, reload, result } = setUp();
  await answer(0, loaded(garden));
  reload();
  await answer(1, lost);
  fireEvent(window, new FocusEvent('focus'));
  see('visible');
  expect(result.current.refreshFailed).toBe(true);
  await answer(3, loaded(garden));
  expect(result.current.refreshFailed).toBe(false);
});

test('coming back to a list that did not load keeps its Try again until the answer', async () => {
  const { answer, result } = setUp();
  await answer(0, lost);
  fireEvent(window, new FocusEvent('focus'));
  expect(result.current.status).toBe('failed');
  await answer(1, loaded(garden));
  expect(result.current).toMatchObject({ status: 'loaded', chats: [garden] });
});

test('a list whose answer never comes is asked for anew when the page is seen again', async () => {
  const { answer, result } = setUp();
  see('hidden');
  see('visible');
  await answer(1, loaded(garden));
  expect(result.current).toMatchObject({ status: 'loaded', chats: [garden] });
});

test('it counts the lists it has read, and nothing else', async () => {
  const { answer, answerMove, reload, archive, markDeleted, result } = setUp();
  expect(result.current.listsRead).toBe(0);
  await answer(0, loaded(garden, gate));
  expect(result.current.listsRead).toBe(1);
  archive('1');
  await answerMove(0, done);
  markDeleted('2');
  expect(result.current.listsRead).toBe(1);

  reload();
  await answer(1, lost);
  expect(result.current.listsRead).toBe(1);
  reload();
  reload();
  // Dropped, because a later one was asked for.
  await answer(2, loaded(garden));
  expect(result.current.listsRead).toBe(1);
  // The same chats again are still another list.
  await answer(3, loaded(garden));
  expect(result.current.listsRead).toBe(2);
});

test('a page that is gone reads nothing', () => {
  const { listChats, unmount } = setUp();
  unmount();
  see('visible');
  fireEvent(window, new FocusEvent('focus'));
  expect(listChats).toHaveBeenCalledTimes(1);
});

test('an archive is done only after the answer', async () => {
  const { answer, answerMove, archive, settleMoves, archiveChat, listChats, result } = setUp();
  await answer(0, loaded(garden, gate));
  expect(result.current.moves).toEqual({});
  archive('1');
  expect(archiveChat.mock.calls).toEqual([['1']]);
  expect(result.current.moves).toEqual({ 1: { act: 'archive', step: 'asking' } });
  expect(result.current.chats).toEqual([garden, gate]);

  await answerMove(0, done);
  expect(result.current.moves).toEqual({ 1: { act: 'archive', step: 'done' } });
  expect(ids(result.current.chats)).toEqual(['1', '2']);
  expect(result.current.chats[0]?.archivedAt).not.toBeNull();
  expect(result.current.archivedChats).toEqual([]);

  settleMoves('chats');
  expect(result.current.moves).toEqual({});
  expect(result.current.chats).toEqual([gate]);
  expect(ids(result.current.archivedChats)).toEqual(['1']);
  expect(archiveChat).toHaveBeenCalledTimes(1);
  expect(listChats).toHaveBeenCalledTimes(1);
});

test('a chat put back from the archive stays there until the moves are settled', async () => {
  const { answer, answerMove, putBack, settleMoves, unarchiveChat, result } = setUp();
  await answer(0, loaded(garden, archived(shed)));
  putBack('3');
  expect(unarchiveChat.mock.calls).toEqual([['3']]);
  expect(result.current.moves).toEqual({ 3: { act: 'put-back', step: 'asking' } });
  await answerMove(0, done);
  expect(result.current.moves).toEqual({ 3: { act: 'put-back', step: 'done' } });
  expect(result.current).toMatchObject({ chats: [garden], archivedChats: [shed] });
  settleMoves('archived');
  expect(result.current).toMatchObject({ chats: [garden, shed], archivedChats: [], moves: {} });
});

test('Undo of a put back leaves the chat in the archive', async () => {
  const { answer, answerMove, archive, putBack, archiveChat, result } = setUp();
  await answer(0, loaded(archived(shed)));
  putBack('3');
  await answerMove(0, done);
  archive('3');
  expect(archiveChat.mock.calls).toEqual([['3']]);
  expect(result.current.moves).toEqual({ 3: { act: 'archive', step: 'asking' } });
  expect(ids(result.current.archivedChats)).toEqual(['3']);
  await answerMove(1, done);
  expect(result.current.moves).toEqual({});
  expect(ids(result.current.archivedChats)).toEqual(['3']);
  expect(result.current.archivedChats[0]?.archivedAt).not.toBeNull();
});

test('a second press while asking sends nothing', async () => {
  const { answer, answerMove, archive, putBack, archiveChat, unarchiveChat, result } = setUp();
  await answer(0, loaded(garden));
  act(() => {
    result.current.archive('1');
    result.current.archive('1');
  });
  archive('1');
  putBack('1');
  expect(archiveChat).toHaveBeenCalledTimes(1);
  expect(unarchiveChat).not.toHaveBeenCalled();
  expect(result.current.moves).toEqual({ 1: { act: 'archive', step: 'asking' } });

  await answerMove(0, done);
  putBack('1');
  expect(unarchiveChat).toHaveBeenCalledTimes(1);
});

test('three archived chats are put back in any order', async () => {
  const { answer, answerMove, archive, putBack, archiveChat, unarchiveChat, result } = setUp();
  await answer(0, loaded(garden, gate, shed));
  archive('1');
  archive('2');
  archive('3');
  await answerMove(2, done);
  await answerMove(0, done);
  expect(result.current.moves[2]).toEqual({ act: 'archive', step: 'asking' });
  await answerMove(1, done);

  putBack('2');
  putBack('3');
  putBack('1');
  expect(ids(result.current.chats)).toEqual(['1', '2', '3']);
  await answerMove(4, done);
  expect(Object.keys(result.current.moves)).toEqual(['1', '2']);
  await answerMove(5, done);
  await answerMove(3, done);
  expect(archiveChat.mock.calls).toEqual([['1'], ['2'], ['3']]);
  expect(unarchiveChat.mock.calls).toEqual([['2'], ['3'], ['1']]);
  expect(result.current).toMatchObject({ chats: [garden, gate, shed], archivedChats: [] });
  expect(result.current.moves).toEqual({});
});

test('an hour changes no move', async () => {
  vi.useFakeTimers();
  const { answer, answerMove, archive, result } = setUp();
  await answer(0, loaded(garden, gate, shed));
  archive('1');
  archive('2');
  archive('3');
  await answerMove(0, done);
  await answerMove(1, lost);
  const { moves } = result.current;
  expect(Object.values(moves).map(({ step }) => step)).toEqual(['done', 'failed', 'asking']);
  await act(async () => vi.advanceTimersByTime(3_600_000));
  expect(result.current.moves).toEqual(moves);
  expect(ids(result.current.chats)).toEqual(['1', '2', '3']);
});

test.each([
  ['no connection', lost],
  ['a server error', refused(503, 'The server answered 503')],
  ['a 2xx that was not read', refused(200, 'The server answered 200')],
  ['a refusal', refused(400, 'The chat id is not a number')],
])('a failed move keeps its failure and reads the list: %s', async (_name, failed) => {
  const { answer, answerMove, archive, listChats, onLoginEnded, result } = setUp();
  await answer(0, loaded(garden, gate));
  archive('1');
  await answerMove(0, failed);
  const failure = failed.ok ? undefined : failed.failure;
  const failedMove = { 1: { act: 'archive', step: 'failed', failure } };
  expect(result.current.moves).toEqual(failedMove);
  expect(listChats).toHaveBeenCalledTimes(2);
  await answer(1, loaded(garden, gate));
  expect(result.current.moves).toEqual(failedMove);
  expect(result.current.chats).toEqual([garden, gate]);
  expect(onLoginEnded).not.toHaveBeenCalled();
});

test('a list that shows the chat archived ends the failure', async () => {
  const { answer, answerMove, archive, settleMoves, result } = setUp();
  await answer(0, loaded(garden, gate));
  archive('1');
  await answerMove(0, lost);
  await answer(1, loaded(archived(garden), gate));
  expect(result.current.moves).toEqual({ 1: { act: 'archive', step: 'done' } });
  expect(result.current).toMatchObject({ chats: [archived(garden), gate], archivedChats: [] });
  settleMoves('chats');
  expect(result.current).toMatchObject({ chats: [gate], archivedChats: [archived(garden)] });
});

test('a put back that failed stays with its chat in the archive', async () => {
  const { answer, answerMove, putBack, result } = setUp();
  await answer(0, loaded(garden, archived(shed)));
  putBack('3');
  await answerMove(0, lost);
  await answer(1, loaded(garden, archived(shed)));
  expect(result.current.moves[3]).toMatchObject({ act: 'put-back', step: 'failed' });
  expect(result.current).toMatchObject({ chats: [garden], archivedChats: [archived(shed)] });
});

test('an Undo that failed keeps the chat in its place until a list shows it back', async () => {
  const { answer, answerMove, archive, putBack, reload, result } = setUp();
  await answer(0, loaded(garden));
  archive('1');
  await answerMove(0, done);
  putBack('1');
  await answerMove(1, lost);
  await answer(1, loaded(archived(garden)));
  expect(result.current.moves[1]).toMatchObject({ act: 'put-back', step: 'failed' });
  expect(result.current).toMatchObject({ chats: [archived(garden)], archivedChats: [] });
  reload();
  await answer(2, loaded(garden));
  expect(result.current).toMatchObject({ chats: [garden], archivedChats: [] });
  expect(result.current.moves).toEqual({});
});

test('an ended login is told', async () => {
  const { answer, answerMove, archive, listChats, onLoginEnded, result } = setUp();
  await answer(0, loaded(garden));
  archive('1');
  await answerMove(0, loginEnded);
  expect(onLoginEnded).toHaveBeenCalledTimes(1);
  const failure = { kind: 'login-ended' };
  expect(result.current.moves).toEqual({ 1: { act: 'archive', step: 'failed', failure } });
  expect(listChats).toHaveBeenCalledTimes(2);
});

test('a chat that is gone is gone', async () => {
  const { answer, answerMove, archive, settleMoves, result } = setUp();
  await answer(0, loaded(garden, gate));
  archive('1');
  await answerMove(0, noSuchChat);
  expect(result.current.moves).toEqual({ 1: { act: 'archive', step: 'gone' } });
  await answer(1, loaded(gate));
  expect(result.current.moves).toEqual({ 1: { act: 'archive', step: 'gone' } });
  expect(ids(result.current.chats).toSorted()).toEqual(['1', '2']);
  settleMoves('chats');
  expect(result.current).toMatchObject({ chats: [gate], archivedChats: [], moves: {} });
});

test('a chat that is gone leaves also when no list came after it', async () => {
  const { answer, answerMove, archive, settleMoves, result } = setUp();
  await answer(0, loaded(garden, gate));
  archive('1');
  await answerMove(0, noSuchChat);
  await answer(1, lost);
  settleMoves('chats');
  expect(result.current.chats).toEqual([gate]);
});

test('a chat deleted elsewhere after its move is gone', async () => {
  const { answer, answerMove, archive, reload, settleMoves, result } = setUp();
  await answer(0, loaded(garden, gate));
  archive('1');
  await answerMove(0, done);
  reload();
  await answer(1, loaded(gate));
  expect(result.current.moves).toEqual({ 1: { act: 'archive', step: 'gone' } });
  expect(ids(result.current.chats).toSorted()).toEqual(['1', '2']);
  settleMoves('chats');
  expect(result.current).toMatchObject({ chats: [gate], archivedChats: [] });
});

test('Try again asks again', async () => {
  const { answer, answerMove, archive, archiveChat, result } = setUp();
  await answer(0, loaded(garden));
  archive('1');
  await answerMove(0, lost);
  archive('1');
  expect(archiveChat.mock.calls).toEqual([['1'], ['1']]);
  expect(result.current.moves).toEqual({ 1: { act: 'archive', step: 'asking' } });
  await answerMove(1, done);
  expect(result.current.moves).toEqual({ 1: { act: 'archive', step: 'done' } });
});

test('an older list undoes no archive', async () => {
  const { answer, answerMove, archive, reload, listChats, result } = setUp();
  await answer(0, loaded(garden));
  reload();
  archive('1');
  await answerMove(0, done);
  await answer(1, loaded(garden, gate));
  expect(result.current.moves).toEqual({ 1: { act: 'archive', step: 'done' } });
  expect(ids(result.current.chats)).toEqual(['1']);
  expect(result.current.chats[0]?.archivedAt).not.toBeNull();

  // What the dropped list was asked for is still wanted.
  expect(listChats).toHaveBeenCalledTimes(3);
  await answer(2, loaded(archived(garden), gate));
  expect(result.current.moves).toEqual({ 1: { act: 'archive', step: 'done' } });
  expect(result.current.chats).toEqual([archived(garden), gate]);
});

test('a list read while a move is asked for does not end the move', async () => {
  const { answer, answerMove, archive, reload, result } = setUp();
  await answer(0, loaded(garden, gate));
  archive('1');
  archive('2');
  reload();
  // The server has the first one already, and not the second one yet.
  await answer(1, loaded(archived(garden), gate));
  expect(result.current.moves).toEqual({
    1: { act: 'archive', step: 'asking' },
    2: { act: 'archive', step: 'asking' },
  });
  expect(ids(result.current.chats)).toEqual(['1', '2']);
  await answerMove(1, done);
  await answerMove(0, done);
  expect(Object.values(result.current.moves).map(({ step }) => step)).toEqual(['done', 'done']);
  expect(ids(result.current.chats)).toEqual(['1', '2']);
});

test('a list read while a move was asked for is read again after it', async () => {
  const { answer, answerMove, archive, reload, listChats, result } = setUp();
  await answer(0, loaded(garden));
  archive('1');
  // A message put the chat back after the archive, and its list overtakes the archive's answer.
  reload();
  await answer(1, loaded(garden));
  await answerMove(0, done);
  expect(listChats).toHaveBeenCalledTimes(3);
  await answer(2, loaded(garden));
  expect(result.current).toMatchObject({ chats: [garden], archivedChats: [] });
  expect(result.current.moves).toEqual({});
});

test('an archive of a chat that the archive has already leaves it there', async () => {
  const { answer, answerMove, archive, result } = setUp();
  await answer(0, loaded(archived(shed)));
  archive('3');
  expect(result.current).toMatchObject({ chats: [], archivedChats: [archived(shed)] });
  await answerMove(0, done);
  expect(ids(result.current.archivedChats)).toEqual(['3']);
  expect(result.current.moves).toEqual({});
});

test('a list that shows the chat put back elsewhere ends the archive', async () => {
  const { answer, answerMove, archive, reload, result } = setUp();
  await answer(0, loaded(garden));
  archive('1');
  await answerMove(0, done);
  reload();
  await answer(1, loaded(garden));
  expect(result.current).toMatchObject({ chats: [garden], archivedChats: [] });
  expect(result.current.moves).toEqual({});
});

test('a chat archived before the list has loaded has its Undo in the main list', async () => {
  const { answer, answerMove, archive, settleMoves, result } = setUp();
  archive('1');
  await answerMove(0, done);
  await answer(0, loaded(garden));
  expect(result.current).toMatchObject({ status: 'loading', chats: [] });
  await answer(1, loaded(archived(garden)));
  expect(result.current.moves).toEqual({ 1: { act: 'archive', step: 'done' } });
  expect(result.current).toMatchObject({ chats: [archived(garden)], archivedChats: [] });
  settleMoves('chats');
  expect(result.current).toMatchObject({ chats: [], archivedChats: [archived(garden)] });
});

test('a chat put back before the list has loaded has its Undo in the archive', async () => {
  const { answer, answerMove, putBack, result } = setUp();
  putBack('1');
  await answerMove(0, done);
  await answer(1, loaded(garden));
  expect(result.current.moves).toEqual({ 1: { act: 'put-back', step: 'done' } });
  expect(result.current).toMatchObject({ chats: [], archivedChats: [garden] });
});

test('a chat without a name to be listed by is not taken for gone', async () => {
  const { answer, answerMove, archive, result } = setUp();
  const unnamed = chat('4', '');
  await answer(0, loaded(unnamed));
  archive('4');
  await answerMove(0, lost);
  await answer(1, loaded(archived(unnamed)));
  expect(result.current.moves).toEqual({ 4: { act: 'archive', step: 'done' } });
});

test('settling leaves a move that is still asked for, and lets go of a failed one', async () => {
  const { answer, answerMove, archive, settleMoves, result } = setUp();
  await answer(0, loaded(garden, gate));
  archive('1');
  archive('2');
  await answerMove(1, lost);
  settleMoves('chats');
  expect(result.current.moves).toEqual({ 1: { act: 'archive', step: 'asking' } });
  expect(result.current.chats).toEqual([garden, gate]);
  await answerMove(0, done);
  expect(result.current.moves).toEqual({ 1: { act: 'archive', step: 'done' } });
  expect(ids(result.current.chats)).toEqual(['1', '2']);
});

test('the always allowed view settles moves as the main list does', async () => {
  const { answer, answerMove, archive, putBack, settleMoves, result } = setUp();
  await answer(0, loaded(garden, archived(shed)));
  archive('1');
  putBack('3');
  await answerMove(0, done);
  await answerMove(1, done);
  settleMoves('always-allowed');
  expect(result.current.moves).toEqual({ 3: { act: 'put-back', step: 'done' } });
  expect(ids(result.current.chats)).toEqual([]);
  expect(ids(result.current.archivedChats).toSorted()).toEqual(['1', '3']);
});

test('what the always allowed view hid of the main list waits to be seen', async () => {
  const { answer, answerMove, archive, settleMoves, result } = setUp();
  await answer(0, loaded(garden, gate));
  archive('1');
  archive('2');
  await answerMove(0, loginEnded);
  await answerMove(1, noSuchChat);
  settleMoves('always-allowed');
  expect(result.current.moves).toMatchObject({ 1: { step: 'failed' }, 2: { step: 'gone' } });
  settleMoves('chats');
  expect(result.current.moves).toEqual({});
});

test('settling one chat leaves the moves of the others', async () => {
  const { answer, answerMove, archive, settleMove, result } = setUp();
  await answer(0, loaded(garden, gate, shed));
  archive('1');
  archive('2');
  archive('3');
  await answerMove(0, done);
  await answerMove(1, lost);
  settleMove('1');
  expect(Object.keys(result.current.moves)).toEqual(['2', '3']);
  expect(ids(result.current.chats)).toEqual(['2', '3']);
  settleMove('3');
  expect(result.current.moves[3]).toEqual({ act: 'archive', step: 'asking' });
});

test('settling one chat that is gone takes only that one away', async () => {
  const { answer, answerMove, archive, settleMove, result } = setUp();
  await answer(0, loaded(garden, gate));
  archive('1');
  archive('2');
  await answerMove(0, noSuchChat);
  await answerMove(1, noSuchChat);
  settleMove('1');
  expect(ids(result.current.chats)).toEqual(['2']);
  expect(result.current.moves).toEqual({ 2: { act: 'archive', step: 'gone' } });
});

test('a 404 from something in front of the server is a failed move', async () => {
  const { answer, answerMove, archive, settleMoves, result } = setUp();
  await answer(0, loaded(garden, gate));
  archive('1');
  const notFound = refused(404, 'The server answered 404');
  await answerMove(0, notFound);
  const failure = { kind: 'refused', status: 404, sentence: 'The server answered 404' };
  expect(result.current.moves).toEqual({ 1: { act: 'archive', step: 'failed', failure } });
  await answer(1, lost);
  settleMoves('chats');
  expect(result.current.chats).toEqual([garden, gate]);
});

test('a deleted chat leaves the list', async () => {
  const { answer, markDeleted, listChats, result } = setUp();
  await answer(0, loaded(garden, gate, archived(shed)));
  markDeleted('1');
  expect(result.current).toMatchObject({ chats: [gate], archivedChats: [archived(shed)] });
  markDeleted('3');
  expect(result.current).toMatchObject({ chats: [gate], archivedChats: [] });
  markDeleted('9');
  expect(result.current).toMatchObject({ status: 'loaded', chats: [gate], archivedChats: [] });
  expect(listChats).toHaveBeenCalledTimes(1);
});

test('a deleted chat takes its Undo and its failure with it', async () => {
  const { answer, answerMove, archive, putBack, reload, markDeleted, result } = setUp();
  const hinges = archived(chat('4', 'Oil the hinges'));
  await answer(0, loaded(garden, gate, archived(shed), hinges));
  archive('1');
  archive('2');
  putBack('3');
  putBack('4');
  await answerMove(0, done);
  await answerMove(1, lost);
  await answerMove(2, noSuchChat);
  await answer(2, loaded(archived(garden), gate, hinges));
  const steps = Object.values(result.current.moves).map(({ step }) => step);
  expect(steps).toEqual(['done', 'failed', 'gone', 'asking']);

  for (const chatId of ['1', '2', '3', '4']) {
    markDeleted(chatId);
    expect(result.current.moves[chatId]).toBeUndefined();
  }
  expect(result.current).toMatchObject({ chats: [], archivedChats: [], moves: {} });
  // A read that lacks a chat keeps it while it has a move. No deleted chat may still have one.
  reload();
  await answer(3, loaded());
  expect(result.current).toMatchObject({ chats: [], archivedChats: [], moves: {} });
});

test('an older list brings no deleted chat back', async () => {
  const { answer, reload, markDeleted, listChats, result } = setUp();
  await answer(0, loaded(garden, gate));
  reload();
  markDeleted('1');
  expect(listChats).toHaveBeenCalledTimes(3);
  await answer(1, loaded(garden, gate));
  expect(result.current.chats).toEqual([gate]);

  // What the dropped list was asked for is still wanted.
  await answer(2, loaded(gate, shed));
  expect(result.current.chats).toEqual([gate, shed]);
});

test('a chat deleted before the first list came is not in it', async () => {
  const { answer, markDeleted, result } = setUp();
  markDeleted('1');
  await answer(0, loaded(garden, gate));
  expect(result.current).toMatchObject({ status: 'loading', chats: [] });
  await answer(1, loaded(gate));
  expect(result.current).toMatchObject({ status: 'loaded', chats: [gate] });
});

test.each([
  ['done', done],
  ['lost', lost],
  ['gone', noSuchChat],
])('a move answered after the delete changes nothing: %s', async (_name, moveAnswer) => {
  const { answer, answerMove, archive, reload, markDeleted, listChats, result } = setUp();
  await answer(0, loaded(garden, gate));
  archive('1');
  reload();
  await answer(1, lost);
  markDeleted('1');
  expect(result.current.refreshFailed).toBe(true);
  await answerMove(0, moveAnswer);
  expect(result.current).toMatchObject({ chats: [gate], archivedChats: [], moves: {} });
  // The line about the failed read stays until somebody asks for the list.
  expect(result.current.refreshFailed).toBe(true);
  expect(listChats).toHaveBeenCalledTimes(2);
});

test('an ended login is told also by a move answered after the delete', async () => {
  const { answer, answerMove, archive, markDeleted, onLoginEnded } = setUp();
  await answer(0, loaded(garden));
  archive('1');
  markDeleted('1');
  await answerMove(0, loginEnded);
  expect(onLoginEnded).toHaveBeenCalledTimes(1);
});

/** The same numbers for the same seed (mulberry32). */
function randomNumbers(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
}

type RequestOnItsWay = {
  kind: 'list' | 'move' | 'message';
  chatId?: string;
  arrive(): void; // the server does what is asked, once
  answer(): void;
  lose(): void;
};

// The server handles a request at one moment between the press and the answer, which the test picks.
function setUpServer() {
  const chats = new Map(
    [garden, gate, archived(shed), archived(chat('4', 'Oil the hinges'))].map((one) => [
      one.id,
      one,
    ]),
  );
  const onItsWay: RequestOnItsWay[] = [];

  function send<Value>(
    kind: RequestOnItsWay['kind'],
    handle: () => Answer<Value>,
    chatId?: string,
  ): Promise<Answer<Value>> {
    return new Promise((resolve) => {
      let handled: Answer<Value> | undefined;
      const arrive = () => {
        handled ??= handle();
        return handled;
      };
      const answer = () => resolve(arrive());
      onItsWay.push({ kind, chatId, arrive, answer, lose: () => resolve(lost) });
    });
  }

  function change(chatId: string, isArchived: boolean): Answer<undefined> {
    const before = chats.get(chatId);
    if (!before) return noSuchChat;
    chats.set(chatId, isArchived ? archived(before) : { ...before, archivedAt: null });
    return done;
  }

  const api = {
    listChats: () => send('list', () => loaded(...chats.values())),
    archiveChat: (id: string) => send('move', () => change(id, true), id),
    unarchiveChat: (id: string) => send('move', () => change(id, false), id),
  } as unknown as Api;
  const sendMessage = (id: string) => send('message', () => change(id, false), id);
  return { api, chats, onItsWay, change, sendMessage };
}

/**
 * With `elsewhere`, other tabs change chats too, and a request whose answer was lost can reach the
 * server late. The page learns of both when it is seen again, so it is seen again at the end.
 */
async function playInRandomOrder(seed: number, elsewhere: boolean) {
  const random = randomNumbers(seed);
  const server = setUpServer();
  const { chats, onItsWay } = server;
  const late: RequestOnItsWay[] = [];
  const deletedHere = new Set<string>();
  const { result, unmount } = renderHook(() => useLoadedChats(server.api, () => {}));
  const note = `seed ${seed}`;

  function listsNow() {
    return { main: ids(result.current.chats), archive: ids(result.current.archivedChats) };
  }

  function take(): RequestOnItsWay | undefined {
    return onItsWay.splice(random(onItsWay.length || 1), 1)[0];
  }

  async function answerAll() {
    while (onItsWay.length > 0) await act(async () => take()?.answer());
  }

  async function sendMessage(chatId: string) {
    const answer = await server.sendMessage(chatId);
    if (answer.ok) result.current.reload();
  }

  function leaveAndReturn() {
    // The answers of the lists that were asked for never come.
    const others = onItsWay.filter(({ kind }) => kind !== 'list');
    onItsWay.splice(0, onItsWay.length, ...others);
    see('hidden');
    see('visible');
  }

  function deleteHere(chatId: string) {
    chats.delete(chatId);
    deletedHere.add(chatId);
    result.current.markDeleted(chatId);
  }

  function doSomething() {
    const chatId = String(1 + random(4));
    const choice = random(elsewhere ? 17 : 15);
    // Nothing on the page names a deleted chat any more.
    if (deletedHere.has(chatId)) return;
    if (random(20) === 0) return deleteHere(chatId);
    if (choice < 2) result.current.archive(chatId);
    else if (choice < 4) result.current.putBack(chatId);
    else if (choice < 5) result.current.reload();
    else if (choice < 6) {
      if (random(2) === 0) result.current.settleMoves(random(2) === 0 ? 'chats' : 'archived');
      else result.current.settleMove(chatId);
    } else if (choice < 7) sendMessage(chatId);
    else if (choice < 10) onItsWay[random(onItsWay.length || 1)]?.arrive();
    else if (choice < 13) take()?.answer();
    else if (choice < 14) loseOne();
    else if (choice < 15) leaveAndReturn();
    else if (choice < 16) server.change(chatId, random(2) === 0);
    else if (random(4) === 0) chats.delete(chatId);
  }

  function loseOne() {
    const request = take();
    if (!request) return;
    // The chat's own visit takes care of a message whose answer was lost.
    if (request.kind === 'message') return request.answer();
    request.lose();
    if (elsewhere) late.push(request);
  }

  // A short play ends with little read after its last move.
  const steps = 1 + random(40);
  for (let step = 0; step < steps; step += 1) {
    const before = { ...listsNow(), moves: result.current.moves };
    await act(async () => doSomething());
    const { main, archive } = listsNow();
    const { moves } = result.current;

    const listed = [...main, ...archive, ...Object.keys(moves)];
    expect(
      listed.filter((chatId) => deletedHere.has(chatId)),
      note,
    ).toEqual([]);

    const onTheirWay = onItsWay.filter(({ kind }) => kind === 'move').map(({ chatId }) => chatId);
    const asked = onTheirWay.filter((chatId) => chatId && !deletedHere.has(chatId));
    const asking = Object.keys(moves).filter((chatId) => moves[chatId]?.step === 'asking');
    expect(asked.toSorted(), note).toEqual(asking.toSorted());
    // A chat with a move stays in the list it was in, and no chat is in both.
    const held = Object.keys(moves).filter((chatId) => before.moves[chatId]);
    const heldInMain = before.main.filter((id) => held.includes(id));
    const heldInArchive = before.archive.filter((id) => held.includes(id));
    expect(main, note).toEqual(expect.arrayContaining(heldInMain));
    expect(archive, note).toEqual(expect.arrayContaining(heldInArchive));
    expect(new Set([...main, ...archive]).size, note).toBe(main.length + archive.length);
  }

  await answerAll();
  for (const request of late) request.arrive();
  if (elsewhere) act(leaveAndReturn);
  // The owner presses Try again under the list.
  else if (result.current.refreshFailed || result.current.status === 'failed') {
    act(() => void result.current.reload());
  }
  await answerAll();

  for (const [chatId, { act: wanted, step }] of Object.entries(result.current.moves)) {
    const onServer = chats.get(chatId);
    const isAsWanted = onServer && (onServer.archivedAt !== null) === (wanted === 'archive');
    const expected = isAsWanted ? 'done' : 'failed';
    expect(step, `${note}, chat ${chatId}`).toBe(onServer ? expected : 'gone');
  }
  act(() => {
    result.current.settleMoves('chats');
    result.current.settleMoves('archived');
  });
  const onServer = [...chats.values()];
  const { main, archive } = listsNow();
  expect(main, note).toEqual(ids(onServer.filter(({ archivedAt }) => archivedAt === null)));
  expect(archive, note).toEqual(ids(onServer.filter(({ archivedAt }) => archivedAt !== null)));
  expect(result.current, note).toMatchObject({ status: 'loaded', moves: {} });
  unmount();
}

test.each([
  ['with this page alone', false],
  ['with other tabs and late requests', true],
])('page and server agree after any order of events, %s', async (_name, elsewhere) => {
  for (let seed = 1; seed <= 100; seed += 1) await playInRandomOrder(seed, elsewhere);
});

test('settling one list leaves the moves of the other', async () => {
  const { answer, answerMove, archive, putBack, settleMoves, result } = setUp();
  await answer(0, loaded(garden, gate, archived(shed)));
  archive('1');
  putBack('3');
  await answerMove(0, done);
  await answerMove(1, done);
  settleMoves('archived');
  expect(Object.keys(result.current.moves)).toEqual(['1']);
  settleMoves('chats');
  expect(result.current.moves).toEqual({});
});

test('a failed move that is released goes with its chat to the list it belongs in', async () => {
  const { answer, answerMove, archive, putBack, releaseFailedMove, result } = setUp();
  await answer(0, loaded(archived(shed)));
  putBack('3');
  await answerMove(0, done);
  archive('3');
  releaseFailedMove('3');
  // Still asked for, so it stays.
  expect(ids(result.current.archivedChats)).toEqual(['3']);
  await answerMove(1, lost);
  releaseFailedMove('3');
  expect(ids(result.current.chats)).toEqual(['3']);
  expect(result.current.moves['3']).toMatchObject({ act: 'archive', step: 'failed' });
});
