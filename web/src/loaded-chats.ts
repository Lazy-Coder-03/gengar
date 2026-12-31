import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isChatGone } from './api.ts';
import { isListed } from './chat-name.ts';
import type { Answer, Api, ChatSummary, Failure } from './types.ts';

export type Act = 'archive' | 'put-back';

// The two lists a chat can stand in, and the commands that take the place of the main one.
export type ChatListView = 'chats' | 'archived' | 'always-allowed';

export type Move = {
  act: Act;
  step: 'asking' | 'done' | 'failed' | 'gone';
  failure?: Failure; // with failed only
};

// Until the moves are settled, a chat with one stays in the list it was in.
type HeldMove = { move: Move; staysInArchive: boolean };

type LoadedChats = {
  status: 'loading' | 'loaded' | 'failed';
  everyChat: ChatSummary[];
  heldMoves: Map<string, HeldMove>;
  refreshFailed: boolean;
  listsRead: number; // a move changes the chats too, and proves no new list
};

export function useLoadedChats(
  api: Api,
  onLoginEnded: () => void,
  onReadAtLook?: () => void, // stays the same function between two draws
) {
  const [list, setList] = useState<LoadedChats>({
    status: 'loading',
    everyChat: [],
    heldMoves: new Map(),
    refreshFailed: false,
    listsRead: 0,
  });
  const newestLoad = useRef(0);
  const answeredLoad = useRef(0);
  // A second press can come before the first one has rendered.
  const askingChatIds = useRef(new Set<string>());
  // Kept apart from reload, so that a new callback does not start a new load.
  const loginEndedRef = useRef(onLoginEnded);
  useEffect(() => {
    loginEndedRef.current = onLoginEnded;
  });

  const readList = useCallback(async () => {
    newestLoad.current += 1;
    const load = newestLoad.current;
    const answer = await api.listChats();
    // A later load has started, so this answer may be older than what is shown.
    if (load !== newestLoad.current) return;
    answeredLoad.current = load;

    if (answer.ok) {
      setList((before) => withChatsRead(before, answer.value));
      return true;
    }
    if (answer.failure.kind === 'login-ended') loginEndedRef.current();
    setList((before) => {
      if (before.status === 'loaded') return { ...before, refreshFailed: true };
      return { ...before, status: 'failed' };
    });
  }, [api]);

  const reload = useCallback(() => {
    // The failure line goes while a try is under way, so that a second failure is told anew.
    setList((before) => {
      const status = before.status === 'failed' ? 'loading' : before.status;
      return { ...before, status, refreshFailed: false };
    });
    return readList();
  }, [readList]);

  const askToMove = useCallback(
    async (chatId: string, act: Act) => {
      // Two requests for one chat could reach the server in the other order.
      if (askingChatIds.current.has(chatId)) return;
      askingChatIds.current.add(chatId);
      setList((before) => withMoveAsked(before, chatId, act));

      const answeredLoadAtPress = answeredLoad.current;
      const ask = act === 'archive' ? api.archiveChat : api.unarchiveChat;
      const answer = await ask(chatId);
      const isStillAwaited = askingChatIds.current.delete(chatId);
      setList((before) => withMoveAnswered(before, chatId, answer));

      if (!answer.ok && answer.failure.kind === 'login-ended') loginEndedRef.current();
      // The chat was deleted meanwhile, so the lists have nothing to learn from this answer.
      if (!isStillAwaited) return;
      // The numbers differ when a list was being read at the press or has been asked for since. Such
      // a list may be from before the move or after it. A new load also drops the answer of one that
      // is still to come.
      const overlapsLoad = newestLoad.current !== answeredLoadAtPress;
      if (!answer.ok || overlapsLoad) reload();
    },
    [api, reload],
  );

  const archive = useCallback((chatId: string) => void askToMove(chatId, 'archive'), [askToMove]);
  const putBack = useCallback((chatId: string) => void askToMove(chatId, 'put-back'), [askToMove]);
  /**
   * Lets the chats of one view go to the list they belong in, but those whose move has no answer
   * yet. The other view's chats keep what they have to tell. The always allowed commands hide the
   * main list, so of its moves only the done ones settle there, and the rest waits to be seen.
   */
  const settleMoves = useCallback((view: ChatListView) => {
    const isArchivedView = view === 'archived';
    setList((before) =>
      withMovesSettled(before, (_, { move, staysInArchive }) => {
        if (view === 'always-allowed' && move.step !== 'done') return false;
        return staysInArchive === isArchivedView;
      }),
    );
  }, []);
  /** Settles one chat and leaves the Undo and the failure of the others. */
  const settleMove = useCallback(
    (chatId: string) => setList((before) => withMovesSettled(before, (id) => id === chatId)),
    [],
  );

  /** Lets a chat whose move failed go to the list it belongs in, its failure with it. */
  const releaseFailedMove = useCallback((chatId: string) => {
    setList((before) => {
      const held = before.heldMoves.get(chatId);
      const chat = before.everyChat.find(({ id }) => id === chatId);
      if (held?.move.step !== 'failed' || !chat) return before;
      const released = { ...held, staysInArchive: isArchived(chat) };
      return { ...before, heldMoves: new Map(before.heldMoves).set(chatId, released) };
    });
  }, []);

  /** Takes a chat that was deleted out of both lists, and what its move had to tell with it. */
  const markDeleted = useCallback(
    (chatId: string) => {
      askingChatIds.current.delete(chatId);
      setList((before) => withoutChat(before, chatId));
      // A list that is being read may be from before the delete.
      if (newestLoad.current !== answeredLoad.current) reload();
    },
    [reload],
  );

  useEffect(() => {
    reload();
  }, [reload]);

  // Another tab may have changed the chats while this one was not looked at. Until the answer
  // nothing changes: the click that brings the window back can be on a row.
  const readAtLook = useCallback(async () => {
    if (await readList()) onReadAtLook?.();
  }, [readList, onReadAtLook]);
  useReadAtEachLook(readAtLook);

  const { status, everyChat, heldMoves, refreshFailed, listsRead } = list;
  const shown = useMemo(() => shownChats(everyChat, heldMoves), [everyChat, heldMoves]);
  const changes = { reload, archive, putBack, markDeleted };
  const settling = { settleMoves, settleMove, releaseFailedMove };
  return { status, ...shown, refreshFailed, listsRead, ...changes, ...settling };
}

/** Reads when the page is looked at again. `read` stays the same function between two draws. */
export function useReadAtEachLook(read: () => void) {
  useEffect(() => {
    function handleVisibility() {
      if (document.visibilityState === 'visible') read();
    }
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', read);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', read);
    };
  }, [read]);
}

function shownChats(everyChat: ChatSummary[], heldMoves: Map<string, HeldMove>) {
  const chats: ChatSummary[] = []; // without the archived ones
  const archivedChats: ChatSummary[] = [];
  for (const chat of everyChat) {
    if (!isListed(chat)) continue;
    const isInArchive = heldMoves.get(chat.id)?.staysInArchive ?? isArchived(chat);
    if (isInArchive) archivedChats.push(chat);
    else chats.push(chat);
  }

  const moves: Record<string, Move> = {};
  for (const [chatId, { move }] of heldMoves) moves[chatId] = move;
  return { chats, archivedChats, moves };
}

function isArchived(chat: ChatSummary): boolean {
  return chat.archivedAt !== null;
}

function withMoveAsked(list: LoadedChats, chatId: string, act: Act): LoadedChats {
  const chat = list.everyChat.find(({ id }) => id === chatId);
  // A chat the list does not have yet was where the act takes it from.
  const wasInArchive = chat ? isArchived(chat) : act === 'put-back';
  const staysInArchive = list.heldMoves.get(chatId)?.staysInArchive ?? wasInArchive;
  const asked: HeldMove = { move: { act, step: 'asking' }, staysInArchive };
  return { ...list, heldMoves: new Map(list.heldMoves).set(chatId, asked) };
}

function withMoveAnswered(
  list: LoadedChats,
  chatId: string,
  answer: Answer<undefined>,
): LoadedChats {
  const held = list.heldMoves.get(chatId);
  if (!held) return list;
  const { act } = held.move;
  if (!answer.ok) {
    const { failure } = answer;
    const isGone = isChatGone(failure);
    const move: Move = isGone ? { act, step: 'gone' } : { act, step: 'failed', failure };
    return { ...list, heldMoves: new Map(list.heldMoves).set(chatId, { ...held, move }) };
  }

  const heldMoves = new Map(list.heldMoves);
  const next = afterDone(held);
  if (next) heldMoves.set(chatId, next);
  else heldMoves.delete(chatId);
  // The answer names no time. The next list brings the server's.
  const archivedAt = act === 'archive' ? new Date().toISOString() : null;
  const everyChat = list.everyChat.map((chat) =>
    chat.id === chatId ? { ...chat, archivedAt } : chat,
  );
  return { ...list, everyChat, heldMoves };
}

/** A chat that is back in the list it never left has nothing more to tell, as after an Undo. */
function afterDone(held: HeldMove): HeldMove | undefined {
  const { act } = held.move;
  if (held.staysInArchive === (act === 'archive')) return undefined;
  return { ...held, move: { act, step: 'done' } };
}

function withoutChat(list: LoadedChats, chatId: string): LoadedChats {
  const everyChat = list.everyChat.filter(({ id }) => id !== chatId);
  const heldMoves = new Map(list.heldMoves);
  heldMoves.delete(chatId);
  return { ...list, everyChat, heldMoves };
}

function withChatsRead(list: LoadedChats, chatsRead: ChatSummary[]): LoadedChats {
  const readById = new Map(chatsRead.map((chat) => [chat.id, chat]));
  const heldMoves = new Map<string, HeldMove>();
  for (const [chatId, held] of list.heldMoves) {
    const next = afterRead(held, readById.get(chatId));
    if (next) heldMoves.set(chatId, next);
  }
  // Whoever shows the rows sorts them by date, so these keep their place at the end too.
  const goneButHeld = list.everyChat.filter(({ id }) => heldMoves.has(id) && !readById.has(id));
  const everyChat = [...chatsRead, ...goneButHeld];
  const listsRead = list.listsRead + 1;
  return { status: 'loaded', everyChat, heldMoves, refreshFailed: false, listsRead };
}

function afterRead(held: HeldMove, chat: ChatSummary | undefined): HeldMove | undefined {
  const { act, step } = held.move;
  // The list may be from before the move, and only the move's own answer tells.
  if (step === 'asking') return held;
  if (!chat) return { ...held, move: { act, step: 'gone' } };
  if (isArchived(chat) === (act === 'archive')) return afterDone(held);
  // What was done has been undone since, in another tab or by a new message.
  return step === 'failed' ? held : undefined;
}

function withMovesSettled(
  list: LoadedChats,
  isChosen: (chatId: string, held: HeldMove) => boolean,
): LoadedChats {
  const heldMoves = new Map(list.heldMoves);
  const goneIds = new Set<string>();
  for (const [chatId, held] of list.heldMoves) {
    if (held.move.step === 'asking' || !isChosen(chatId, held)) continue;
    if (held.move.step === 'gone') goneIds.add(chatId);
    heldMoves.delete(chatId);
  }
  const everyChat = list.everyChat.filter(({ id }) => !goneIds.has(id));
  return { ...list, everyChat, heldMoves };
}
