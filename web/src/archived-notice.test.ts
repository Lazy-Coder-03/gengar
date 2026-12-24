import { expect, test } from 'vitest';
import { noticeOfArchivedChat } from './archived-notice.ts';
import type { Move } from './loaded-chats.ts';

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
