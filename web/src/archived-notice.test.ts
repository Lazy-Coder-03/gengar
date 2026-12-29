import { act, renderHook } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { noticeOfArchivedChat, useArchivedNotice, useMovesUnderWay } from './archived-notice.ts';
import type { Move } from './loaded-chats.ts';
import type { ChatSummary } from './types.ts';

const ARCHIVED = 'This chat is archived. A new message puts it back in the list.';

const ARCHIVED_HERE = 'Archived. A new message puts this chat back in the list.';

function noticeOf(
  isArchived: boolean,
  move?: Move,
  { isReloading = false, wasArchivedHere = false, retried = false, isFromMenu = false } = {},
) {
  const notice = noticeOfArchivedChat({
    isArchived,
    wasArchivedHere,
    isStatusLineFree: true,
    move,
    isReloading,
    pressedLabel: isFromMenu ? undefined : 'Try again',
    retriedFailure: retried ? { kind: 'no-connection' } : undefined,
    onArchive() {},
    onPutBack() {},
  });
  if (!notice) return undefined;
  const { text, tone, action } = notice;
  return [text, tone, action?.label, action?.busyWord];
}

const failed = (failure: Move['failure']): Move => ({ act: 'put-back', step: 'failed', failure });
const notArchived = (failure: Move['failure']): Move => ({
  act: 'archive',
  step: 'failed',
  failure,
});

test.each<[string, boolean, Move | undefined, unknown]>([
  ['a chat in the main list', false, undefined, undefined],
  ['a chat put back', false, { act: 'put-back', step: 'done' }, undefined],
  ['an archived chat', true, undefined, [ARCHIVED, 'plain', 'Put back', undefined]],
  [
    'a chat being put back, with the word that was pressed',
    true,
    { act: 'put-back', step: 'asking' },
    [ARCHIVED, 'plain', 'Try again', 'Putting back'],
  ],
  [
    'a put back without a connection',
    true,
    failed({ kind: 'no-connection' }),
    ['Not put back: no connection to the server.', undefined, 'Try again', undefined],
  ],
  [
    'a refused put back',
    true,
    failed({ kind: 'refused', status: 500, sentence: 'The server is busy' }),
    ['Not put back. The server is busy.', undefined, 'Try again', undefined],
  ],
  [
    'an ended login',
    true,
    failed({ kind: 'login-ended' }),
    ['Not put back. Your login has ended.', undefined, undefined, undefined],
  ],
  [
    'a deleted chat',
    true,
    { act: 'put-back', step: 'gone' },
    ['This chat was already deleted.', 'plain', undefined, undefined],
  ],
])('the notice of %s', (_name, isArchived, move, notice) => {
  expect(noticeOf(isArchived, move)).toEqual(notice);
});

test('a page that is about to load anew tells no failure', () => {
  const words = [ARCHIVED, 'plain', 'Try again', 'Putting back'];
  expect(noticeOf(true, failed({ kind: 'login-ended' }), { isReloading: true })).toEqual(words);
  const archive = notArchived({ kind: 'login-ended' });
  const asked = [ARCHIVED_HERE, 'plain', 'Undo', undefined];
  expect(noticeOf(false, archive, { isReloading: true })).toEqual(asked);
});

const here = { wasArchivedHere: true };
const retried = { retried: true };

test.each<[string, boolean, Move | undefined, Parameters<typeof noticeOf>[2], unknown]>([
  ['a chat archived here', true, undefined, here, [ARCHIVED_HERE, 'plain', 'Undo', undefined]],
  [
    'a chat archived here, after its answer',
    true,
    { act: 'archive', step: 'done' },
    here,
    [ARCHIVED_HERE, 'plain', 'Undo', undefined],
  ],
  [
    'an Undo pressed in the menu',
    true,
    { act: 'put-back', step: 'asking' },
    { wasArchivedHere: true, isFromMenu: true },
    [ARCHIVED_HERE, 'plain', 'Undo', 'Putting back'],
  ],
  [
    'a first try to archive',
    false,
    { act: 'archive', step: 'asking' },
    here,
    [ARCHIVED_HERE, 'plain', 'Undo', undefined],
  ],
  [
    'a second try to archive',
    false,
    { act: 'archive', step: 'asking' },
    retried,
    ['Not archived: no connection to the server.', undefined, 'Try again', 'Archiving'],
  ],
  [
    'an archive without a connection',
    false,
    notArchived({ kind: 'no-connection' }),
    here,
    ['Not archived: no connection to the server.', undefined, 'Try again', undefined],
  ],
  [
    'a refused archive',
    false,
    notArchived({ kind: 'refused', status: 500, sentence: 'The server is busy' }),
    here,
    ['Not archived. The server is busy.', undefined, 'Try again', undefined],
  ],
  [
    'an archive with an ended login',
    false,
    notArchived({ kind: 'login-ended' }),
    here,
    ['Not archived. Your login has ended.', undefined, undefined, undefined],
  ],
  [
    'a chat another device archived before the answer came',
    true,
    notArchived({ kind: 'no-connection' }),
    here,
    [ARCHIVED_HERE, 'plain', 'Undo', undefined],
  ],
])('the notice of %s', (_name, isArchived, move, how, notice) => {
  expect(noticeOf(isArchived, move, how)).toEqual(notice);
});

test('a Put back pressed while another one ends is not forgotten', () => {
  const chatOf = (id: string, archivedAt: string | null): ChatSummary => {
    return {
      id,
      title: `Chat ${id}`,
      firstWords: '',
      beganWithFilesAlone: false,
      hasRunningReply: false,
      createdAt: '2026-12-24T09:00:00Z',
      archivedAt,
    };
  };
  const archivedAt = '2026-12-24T10:00:00Z';
  const status = { words: '', say: vi.fn() };
  const list = {
    status: 'loaded' as const,
    chats: [] as ChatSummary[],
    archivedChats: [chatOf('4', archivedAt), chatOf('5', archivedAt)],
    moves: {} as Record<string, Move>,
    refreshFailed: false,
    listsRead: 1,
    reload: vi.fn(),
    archive: vi.fn(),
    putBack: vi.fn(),
    markDeleted: vi.fn(),
    settleMoves: vi.fn(),
    settleMove: vi.fn(),
    releaseFailedMove: vi.fn(),
  };
  const { result, rerender } = renderHook(
    ({ chatId, list }) => {
      const underWay = useMovesUnderWay(chatId, list, status, false);
      return useArchivedNotice(chatId, list, underWay, status.words, false);
    },
    { initialProps: { chatId: '4', list } },
  );
  // The press and its request are one step.
  act(() => {
    result.current?.action?.onPress();
    rerender({ chatId: '4', list: { ...list, moves: { 4: { act: 'put-back', step: 'asking' } } } });
  });
  rerender({ chatId: '5', list: { ...list, moves: { 4: { act: 'put-back', step: 'asking' } } } });

  // The page settles the move as chat 4 is back, and at that moment the owner presses in chat 5.
  const afterFirst = {
    ...list,
    chats: [chatOf('4', null)],
    archivedChats: [chatOf('5', archivedAt)],
    moves: { 4: { act: 'put-back', step: 'done' } } as Record<string, Move>,
  };
  list.settleMove.mockImplementationOnce(() => {
    result.current?.action?.onPress();
    rerender({
      chatId: '5',
      list: { ...afterFirst, moves: { 5: { act: 'put-back', step: 'asking' } } },
    });
  });
  rerender({ chatId: '5', list: afterFirst });
  expect(list.putBack).toHaveBeenLastCalledWith('5');

  rerender({
    chatId: '5',
    list: { ...list, chats: [chatOf('4', null), chatOf('5', null)], archivedChats: [] },
  });
  expect(status.say).toHaveBeenLastCalledWith('Put back');
});

test('a finished Put back settles its own chat only', () => {
  const chatOf = (id: string, archivedAt: string | null): ChatSummary => {
    return {
      id,
      title: `Chat ${id}`,
      firstWords: '',
      beganWithFilesAlone: false,
      hasRunningReply: false,
      createdAt: '2026-12-24T09:00:00Z',
      archivedAt,
    };
  };
  const list = {
    status: 'loaded' as const,
    chats: [chatOf('5', null)],
    archivedChats: [chatOf('4', '2026-12-24T10:00:00Z')],
    moves: {} as Record<string, Move>,
    refreshFailed: false,
    listsRead: 1,
    reload: vi.fn(),
    archive: vi.fn(),
    putBack: vi.fn(),
    markDeleted: vi.fn(),
    settleMoves: vi.fn(),
    settleMove: vi.fn(),
    releaseFailedMove: vi.fn(),
  };
  const status = { words: '', say: vi.fn() };
  const { result, rerender } = renderHook(
    ({ list }) => useMovesUnderWay('4', list, status, false),
    { initialProps: { list } },
  );
  // The failure of another row stands.
  const other: Move = { act: 'archive', step: 'failed', failure: { kind: 'no-connection' } };
  act(() => {
    result.current.press('4', { act: 'put-back' });
    rerender({ list: { ...list, moves: { 4: { act: 'put-back', step: 'asking' }, 5: other } } });
  });
  rerender({
    list: {
      ...list,
      chats: [chatOf('4', null), chatOf('5', null)],
      archivedChats: [],
      moves: { 4: { act: 'put-back', step: 'done' }, 5: other },
    },
  });
  expect(list.settleMove).toHaveBeenCalledWith('4');
  expect(list.settleMoves).not.toHaveBeenCalled();
});

test("a gone move's notice leaves with the chat", () => {
  const shelf: ChatSummary = {
    id: '4',
    title: 'Paint the shelf',
    firstWords: '',
    beganWithFilesAlone: false,
    hasRunningReply: false,
    createdAt: '2026-12-24T09:00:00Z',
    archivedAt: '2026-12-24T10:00:00Z',
  };
  const list = {
    status: 'loaded' as const,
    chats: [shelf],
    archivedChats: [] as ChatSummary[],
    moves: { 4: { act: 'archive', step: 'done' } } as Record<string, Move>,
    refreshFailed: false,
    listsRead: 1,
    reload: vi.fn(),
    archive: vi.fn(),
    putBack: vi.fn(),
    markDeleted: vi.fn(),
    settleMoves: vi.fn(),
    settleMove: vi.fn(),
    releaseFailedMove: vi.fn(),
  };
  const { result, rerender } = renderHook(
    ({ list }) => {
      const underWay = useMovesUnderWay('4', list, { words: '', say: vi.fn() }, false);
      return useArchivedNotice('4', list, underWay, '', false);
    },
    { initialProps: { list } },
  );
  expect(result.current?.text).toBe(ARCHIVED_HERE);
  rerender({ list: { ...list, moves: { 4: { act: 'put-back', step: 'gone' } } } });
  expect(result.current).toMatchObject({ text: 'This chat was already deleted.', tone: 'plain' });
  rerender({ list: { ...list, chats: [], moves: {} } });
  expect(result.current).toBeUndefined();
});

test("a forgotten chat's press says nothing", () => {
  const shelf: ChatSummary = {
    id: '4',
    title: 'Paint the shelf',
    firstWords: '',
    beganWithFilesAlone: false,
    hasRunningReply: false,
    createdAt: '2026-12-24T09:00:00Z',
    archivedAt: '2026-12-24T10:00:00Z',
  };
  const list = {
    status: 'loaded' as const,
    chats: [] as ChatSummary[],
    archivedChats: [shelf],
    moves: {} as Record<string, Move>,
    refreshFailed: false,
    listsRead: 1,
    reload: vi.fn(),
    archive: vi.fn(),
    putBack: vi.fn(),
    markDeleted: vi.fn(),
    settleMoves: vi.fn(),
    settleMove: vi.fn(),
    releaseFailedMove: vi.fn(),
  };
  const status = { words: '', say: vi.fn() };
  const asking = { 4: { act: 'put-back', step: 'asking' } } as Record<string, Move>;
  const { result, rerender } = renderHook(
    ({ list }) => useMovesUnderWay('4', list, status, false),
    { initialProps: { list } },
  );
  act(() => {
    result.current.press('4', { act: 'put-back' });
    result.current.press('5', { act: 'put-back' });
    rerender({ list: { ...list, moves: { ...asking, 5: { act: 'put-back', step: 'asking' } } } });
  });
  status.say.mockClear();
  act(() => {
    result.current.forget('4');
    rerender({ list: { ...list, archivedChats: [], moves: {} } });
  });
  expect(status.say).not.toHaveBeenCalled();
  expect(result.current.underWay.has('4')).toBe(false);

  act(() => {
    result.current.pressInList('6', 'archive');
    result.current.pressInList('7', 'archive');
  });
  act(() => result.current.forget('6'));
  expect([...result.current.begunInList]).toEqual(['7']);
});

/** The moves of two chats whose drawer has closed, while the chat 4 is open. */
function renderMovesOfClosedDrawer() {
  const chatOf = (id: string, title: string): ChatSummary => ({
    id,
    title,
    firstWords: '',
    beganWithFilesAlone: false,
    hasRunningReply: false,
    createdAt: '2026-12-24T09:00:00Z',
    archivedAt: null,
  });
  const list = {
    status: 'loaded' as const,
    chats: [chatOf('5', 'Build a kite'), chatOf('6', 'Paint the shelf')],
    archivedChats: [] as ChatSummary[],
    moves: {
      5: { act: 'archive', step: 'asking' },
      6: { act: 'archive', step: 'asking' },
    } as Record<string, Move>,
    refreshFailed: false,
    listsRead: 1,
    reload: vi.fn(),
    archive: vi.fn(),
    putBack: vi.fn(),
    markDeleted: vi.fn(),
    settleMoves: vi.fn(),
    settleMove: vi.fn(),
    releaseFailedMove: vi.fn(),
  };
  const say = vi.fn();
  const { result, rerender } = renderHook(
    ({ list, words }) => useMovesUnderWay('4', list, { words, say }, false),
    { initialProps: { list, words: '' } },
  );
  act(() => result.current.pressInList('5', 'archive'));
  act(() => result.current.pressInList('6', 'archive'));
  act(() => result.current.takeOverFromList());
  say.mockClear();
  return { list, say, result, rerender };
}

test('the ends of moves of other chats are each told once, whatever the line holds', () => {
  const { list, say, rerender } = renderMovesOfClosedDrawer();
  const failed: Move = { act: 'archive', step: 'failed', failure: { kind: 'no-connection' } };
  rerender({ list: { ...list, moves: { 5: failed, 6: failed } }, words: 'Replying' });
  const sentence = 'Not archived: no connection to the server.';
  expect(say.mock.calls).toEqual([[`Build a kite: ${sentence} Paint the shelf: ${sentence}`]]);

  // The one is tried again and works. Of the other nothing new is known.
  rerender({
    list: { ...list, moves: { 5: { act: 'archive', step: 'done' }, 6: failed } },
    words: 'Reply finished',
  });
  expect(say.mock.calls.slice(1)).toEqual([['Build a kite: Archived.']]);
});

test.each<{ act: Move['act']; said: string }>([
  { act: 'archive', said: 'Archived. Undo is above the message box.' },
  { act: 'put-back', said: 'Put back.' },
])('the $act of the open chat is told before the moves that end with it', ({ act: name, said }) => {
  const { list, say, result, rerender } = renderMovesOfClosedDrawer();
  act(() => {
    result.current.press('4', { act: name });
    const moves = { ...list.moves, 4: { act: name, step: 'asking' as const } };
    rerender({ list: { ...list, moves }, words: '' });
  });
  say.mockClear();
  const moves: Record<string, Move> = {
    4: { act: name, step: 'done' },
    5: { act: 'archive', step: 'done' },
    6: { act: 'archive', step: 'gone' },
  };
  rerender({ list: { ...list, moves }, words: '' });
  expect(say.mock.calls).toEqual([
    [`${said} Build a kite: Archived. Paint the shelf: This chat was already deleted.`],
  ]);
});

test('the notice stays quiet when the line tells of its archive and of others', () => {
  const { list, result } = renderMovesOfClosedDrawer();
  const moves: Record<string, Move> = { 4: { act: 'archive', step: 'done' } };
  const noticeBeside = (words: string) =>
    renderHook(() => useArchivedNotice('4', { ...list, moves }, result.current, words, false))
      .result.current;
  const archived = 'Archived. Undo is above the message box.';
  expect(noticeBeside(`${archived} Build a kite: Archived.`)?.isSaidByStatusLine).toBe(true);
  expect(noticeBeside('Build a kite: Archived.')?.isSaidByStatusLine).toBe(false);
});
