import { useCallback, useEffect, useRef, useState } from 'react';
import { DELETED, DONE, endOfMove, failureSentence, NOT_DONE } from './archived-notice.ts';
import type { Act, Move } from './loaded-chats.ts';
import type { ChatSummary, Failure } from './types.ts';

type ListStatusLineProps = {
  chats: ChatSummary[];
  archivedChats: ChatSummary[];
  moves: Record<string, Move>;
  spokenByPage: ReadonlyMap<string, unknown>;
  isReloading: boolean;
  onMove(chatId: string, act: Act): void;
};

type OwnPress = { act: Act; saidFailure?: Failure };

/**
 * The status line of one list. It tells how the presses made in this list ended, and no other: the
 * column and the drawer are two lists on one page.
 */
export function useListStatusLine(props: ListStatusLineProps) {
  const { chats, archivedChats, moves, spokenByPage, isReloading } = props;
  // By chat id.
  const pressedHereRef = useRef(new Map<string, OwnPress>());
  // A count, so that the same word said twice is heard twice.
  const [said, setSaid] = useState({ words: '', count: 0 });
  const say = useCallback((words: string) => {
    setSaid((before) => ({ words, count: before.count + 1 }));
  }, []);

  useEffect(() => {
    const everyChat = [...chats, ...archivedChats];
    for (const [chatId, pressed] of pressedHereRef.current) {
      const move = moves[chatId];
      if (spokenByPage.has(chatId)) {
        pressedHereRef.current.delete(chatId);
        continue;
      }
      if (move?.step === 'failed') {
        if (isReloading || pressed.saidFailure === move.failure || !move.failure) continue;
        pressed.saidFailure = move.failure;
        say(failureSentence(NOT_DONE[pressed.act], move.failure));
        continue;
      }
      const chat = everyChat.find(({ id }) => id === chatId);
      // It matters only for a chat that no list holds, and the chat of a pressed row is in one.
      const hasFailed = false;
      const end = endOfMove(pressed.act, chat, move, hasFailed);
      if (!end) continue;
      pressedHereRef.current.delete(chatId);
      if (end === 'done') say(DONE[pressed.act]);
      if (end === 'gone') say(DELETED);
    }
  }, [chats, archivedChats, moves, spokenByPage, isReloading, say]);

  function moveChat(chatId: string, act: Act) {
    pressedHereRef.current.set(chatId, { act });
    say('');
    props.onMove(chatId, act);
  }

  return { said, say, moveChat };
}
