import { act, renderHook } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { noticeOfArchivedChat, useArchivedNotice, usePutBacks } from './archived-notice.ts';
import type { Move } from './loaded-chats.ts';
import type { ChatSummary } from './types.ts';

const ARCHIVED = 'This chat is archived. A new message puts it back in the list.';

function noticeOf(isArchived: boolean, move?: Move, isReloading = false) {
  const notice = noticeOfArchivedChat({
    isArchived,
    move,
    isReloading,
    pressedLabel: 'Try again',
    onPutBack() {},
  });
  if (!notice) return undefined;
  const { text, tone, action } = notice;
  return [text, tone, action?.label, action?.busyWord];
}

const failed = (failure: Move['failure']): Move => ({ act: 'put-back', step: 'failed', failure });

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
  expect(noticeOf(true, failed({ kind: 'login-ended' }), true)).toEqual(words);
});

test('a Put back pressed while another one ends is not forgotten', () => {
  const chatOf = (id: string, archivedAt: string | null): ChatSummary => {
    return {
      id,
      title: `Chat ${id}`,
      firstWords: '',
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
    reload: vi.fn(),
    archive: vi.fn(),
    putBack: vi.fn(),
    settleMoves: vi.fn(),
  };
  const { result, rerender } = renderHook(
    ({ chatId, list }) => {
      return useArchivedNotice(chatId, list, usePutBacks(chatId, list, status), false);
    },
    { initialProps: { chatId: '4', list } },
  );
  // The press and its request are one step.
  act(() => {
    result.current?.action?.onPress();
    rerender({ chatId: '4', list: { ...list, moves: { 4: { act: 'put-back', step: 'asking' } } } });
  });
  rerender({ chatId: '5', list: { ...list, moves: { 4: { act: 'put-back', step: 'asking' } } } });

  // The page settles the moves as chat 4 is back, and at that moment the owner presses in chat 5.
  const afterFirst = {
    ...list,
    chats: [chatOf('4', null)],
    archivedChats: [chatOf('5', archivedAt)],
  };
  list.settleMoves.mockImplementationOnce(() => {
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
