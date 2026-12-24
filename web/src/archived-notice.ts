import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Move, useLoadedChats } from './loaded-chats.ts';
import type { ChatSummary, Failure, Notice } from './types.ts';

const ARCHIVED = 'This chat is archived. A new message puts it back in the list.';

const PUT_BACK = 'Put back';

type StatusLine = { words: string; say(words: string): void };

type LoadedList = ReturnType<typeof useLoadedChats>;

// What is kept of a press on Put back or Try again until the put back has ended.
type PutBack = { pressedLabel: string; showedRing: boolean };

/** The put backs under way, by chat: what was pressed, and what is said and done as each ends. */
export function usePutBacks(
  chatId: string | undefined,
  { chats, archivedChats, moves, putBack, settleMoves }: LoadedList,
  { words, say }: StatusLine,
) {
  // By chat id. The owner can go on to another chat, and put that back too, before the answer.
  const [putBacks, setPutBacks] = useState(() => new Map<string, PutBack>());
  const move = chatId ? moves[chatId] : undefined;
  // A settling of the moves would take it off the screen.
  const isResultShown = move?.step === 'failed' || move?.step === 'gone';

  useEffect(() => {
    const everyChat = [...chats, ...archivedChats];
    const goingOn = new Map(putBacks);
    for (const [id, { showedRing }] of putBacks) {
      const listed = everyChat.find((one) => one.id === id);
      const end = endOfPutBack(listed, moves[id]);
      if (!end || (end === 'back' && isResultShown)) continue;
      goingOn.delete(id);
      if (end === 'back') settleMoves();
      if (id !== chatId || end === 'given-up') continue;
      // Words that came since the press, such as Replying, are newer than the press.
      if (end === 'back' && words === '') say('Put back');
      // The button had the focus and is gone. Whoever writes meanwhile keeps the focus.
      if (document.activeElement === document.body) focusMessageList(showedRing);
    }
    if (goingOn.size === putBacks.size) return;
    // One that was pressed since this drawing stays.
    setPutBacks((now) => {
      const isOver = (id: string) => putBacks.get(id) === now.get(id) && !goingOn.has(id);
      return new Map([...now].filter(([id]) => !isOver(id)));
    });
  }, [putBacks, chats, archivedChats, moves, isResultShown, chatId, words, settleMoves, say]);

  const press = useCallback(
    (chatId: string, label: string) => {
      const pressed = { pressedLabel: label, showedRing: noticeButtonShowsRing() };
      say('');
      setPutBacks((before) => new Map(before).set(chatId, pressed));
      putBack(chatId);
    },
    [say, putBack],
  );

  return { underWay: putBacks, press };
}

/** What the message box says of an archived chat, and what its Put back does. */
export function useArchivedNotice(
  chatId: string | undefined,
  { chats, archivedChats, moves }: LoadedList,
  { underWay, press }: ReturnType<typeof usePutBacks>,
  isReloading: boolean,
): Notice | undefined {
  const chat = [...chats, ...archivedChats].find(({ id }) => id === chatId);
  const move = chat && moves[chat.id];
  const isArchived = chat !== undefined && chat.archivedAt !== null;
  const pressedLabel = (chatId && underWay.get(chatId)?.pressedLabel) || PUT_BACK;
  // One object until its words change, because the message box tells notices apart by identity.
  return useMemo(() => {
    if (chatId === undefined) return undefined;
    function onPutBack(label: string) {
      if (chatId !== undefined) press(chatId, label);
    }
    return noticeOfArchivedChat({ isArchived, move, isReloading, pressedLabel, onPutBack });
  }, [chatId, isArchived, move, isReloading, pressedLabel, press]);
}

/** How a put back ended, and nothing while it is asked or its failure is shown. */
function endOfPutBack(chat: ChatSummary | undefined, move: Move | undefined) {
  if (move?.step === 'gone') return 'gone';
  if (move?.step === 'asking') return undefined;
  if (chat?.archivedAt === null) return 'back';
  // The owner went on after a failure.
  return move ? undefined : 'given-up';
}

type NoticeInput = {
  isArchived: boolean;
  move: Move | undefined;
  isReloading: boolean;
  pressedLabel: string;
  onPutBack(label: string): void;
};

export function noticeOfArchivedChat(chat: NoticeInput): Notice | undefined {
  const { isArchived, move, pressedLabel, onPutBack } = chat;
  if (move?.step === 'gone') return { text: 'This chat was already deleted.', tone: 'plain' };
  // The page is about to load anew, so it does not say that the put back failed.
  const isAsked = move?.step === 'asking' || (move?.step === 'failed' && chat.isReloading);
  if (move?.act === 'put-back' && isAsked) {
    const action = { ...actionOf(pressedLabel, onPutBack), busyWord: 'Putting back' };
    return { text: ARCHIVED, tone: 'plain', action };
  }
  if (!isArchived) return undefined;
  if (move?.act === 'put-back' && move.failure) return notPutBackNotice(move.failure, onPutBack);
  return { text: ARCHIVED, tone: 'plain', action: actionOf(PUT_BACK, onPutBack) };
}

function actionOf(label: string, onPutBack: NoticeInput['onPutBack']) {
  return { label, onPress: () => onPutBack(label) };
}

function notPutBackNotice(failure: Failure, onPutBack: NoticeInput['onPutBack']): Notice {
  if (failure.kind === 'login-ended') return { text: 'Not put back. Your login has ended.' };
  const action = actionOf('Try again', onPutBack);
  if (failure.kind === 'no-connection') {
    return { text: 'Not put back: no connection to the server.', action };
  }
  return { text: `Not put back. ${failure.sentence}.`, action };
}

function noticeButtonShowsRing() {
  return document.querySelector('.ledge-notice button:focus-visible') !== null;
}

/** After a tap nothing had the focus, and the browser would draw a ring around the whole list. */
function focusMessageList(focusVisible: boolean) {
  document.querySelector<HTMLElement>('.message-list')?.focus({ focusVisible });
}
