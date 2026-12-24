import { useEffect, useMemo, useState } from 'react';
import type { Move, useLoadedChats } from './loaded-chats.ts';
import type { ChatSummary, Failure, Notice } from './types.ts';

const ARCHIVED = 'This chat is archived. A new message puts it back in the list.';

type StatusLine = { say(words: string): void };

/** What the message box says of an archived chat, and what its Put back does. */
export function useArchivedNotice(
  chatId: string | undefined,
  { chats, archivedChats, moves, putBack, settleMoves }: ReturnType<typeof useLoadedChats>,
  { say }: StatusLine,
  isReloading: boolean,
): Notice | undefined {
  const everyChat = [...chats, ...archivedChats];
  // The chat whose Put back was pressed, until that has ended.
  const [putBackId, setPutBackId] = useState<string>();
  const putBackEnd = endOfPutBack(
    everyChat.find(({ id }) => id === putBackId),
    putBackId ? moves[putBackId] : undefined,
  );
  useEffect(() => {
    if (!putBackId || !putBackEnd) return;
    setPutBackId(undefined);
    if (putBackEnd === 'given-up') return;
    if (putBackEnd === 'back') settleMoves();
    if (putBackId !== chatId) return;
    if (putBackEnd === 'back') say('Put back');
    // The button had the focus and is gone. Whoever writes meanwhile keeps the focus.
    if (document.activeElement === document.body) focusMessageList();
  }, [putBackEnd, putBackId, chatId, settleMoves, say]);

  const chat = everyChat.find(({ id }) => id === chatId);
  const move = chat && moves[chat.id];
  const isArchived = chat !== undefined && chat.archivedAt !== null;
  // One object until its words change, because the message box tells notices apart by identity.
  return useMemo(() => {
    if (chatId === undefined) return undefined;
    return noticeOfArchivedChat(isArchived, move, isReloading, () => {
      say('');
      setPutBackId(chatId);
      putBack(chatId);
    });
  }, [chatId, isArchived, move, isReloading, say, putBack]);
}

/** How a put back ended, and nothing while it is asked or its failure is shown. */
function endOfPutBack(chat: ChatSummary | undefined, move: Move | undefined) {
  if (move?.step === 'gone') return 'gone';
  if (move?.step === 'asking') return undefined;
  if (chat?.archivedAt === null) return 'back';
  // The owner went on after a failure.
  return move ? undefined : 'given-up';
}

function noticeOfArchivedChat(
  isArchived: boolean,
  move: Move | undefined,
  isReloading: boolean,
  onPutBack: () => void,
): Notice | undefined {
  if (move?.step === 'gone') return { text: 'This chat was already deleted.', tone: 'plain' };
  // The page is about to load anew, so it does not say that the put back failed.
  const isAsked = move?.step === 'asking' || (move?.step === 'failed' && isReloading);
  if (move?.act === 'put-back' && isAsked) {
    const action = { label: 'Put back', onPress: onPutBack, busyWord: 'Putting back' };
    return { text: ARCHIVED, tone: 'plain', action };
  }
  if (!isArchived) return undefined;
  if (move?.act === 'put-back' && move.failure) return notPutBackNotice(move.failure, onPutBack);
  return { text: ARCHIVED, tone: 'plain', action: { label: 'Put back', onPress: onPutBack } };
}

function notPutBackNotice(failure: Failure, onPutBack: () => void): Notice {
  if (failure.kind === 'login-ended') return { text: 'Not put back. Your login has ended.' };
  const action = { label: 'Try again', onPress: onPutBack };
  if (failure.kind === 'no-connection') {
    return { text: 'Not put back: no connection to the server.', action };
  }
  return { text: `Not put back. ${failure.sentence}.`, action };
}

function focusMessageList() {
  document.querySelector<HTMLElement>('.message-list')?.focus();
}
