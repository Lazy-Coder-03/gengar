import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { chatName } from './chat-name.ts';
import type { Act, Move, useLoadedChats } from './loaded-chats.ts';
import { isPressTooSoonAfter } from './press-pause.ts';
import type { ChatSummary, Failure, Notice } from './types.ts';

export const NOT_DONE = { archive: 'Not archived', 'put-back': 'Not put back' };
export const DONE = { archive: 'Archived', 'put-back': 'Put back' };
export const UNDER_WAY = { archive: 'Archiving', 'put-back': 'Putting back' };
export const DELETED = 'This chat was already deleted.';
export const DELETED_HERE = 'Chat deleted';

const ARCHIVED = 'This chat is archived. A new message puts it back in the list.';
const ARCHIVED_HERE = 'Archived. A new message puts this chat back in the list.';

// Said on the status line, far from where the focus is, so it tells where Undo stands.
const ARCHIVED_SAID = 'Archived. Undo is above the message box.';

const PUT_BACK = 'Put back'; // the button
const UNDO = 'Undo';

type StatusLine = { words: string; say(words: string): void };

type LoadedList = ReturnType<typeof useLoadedChats>;

// What is kept of a press on Archive, Put back, Undo or Try again until its move has ended.
type Press = {
  act: Act;
  pressedLabel?: string; // of the notice's button; a press in the chat's menu has none
  retriedFailure?: Failure; // the one that Try again was pressed under
  showedRing: boolean;
  wasInList?: boolean; // in a drawer that closed before the answer
  saidFailure?: Failure; // the one already told while another chat is open
};

/**
 * The moves a press has asked for, by chat, and who tells how each ends. `underWay` holds the presses
 * the page answers: from the open chat, or taken over from a drawer that closed. `begunInList` holds
 * those a list answers, and each list keeps its own presses in `pressedHereRef`.
 */
export function useMovesUnderWay(
  chatId: string | undefined,
  { chats, archivedChats, moves, archive, putBack, settleMove }: LoadedList,
  { words, say }: StatusLine,
  isOtherNoticeShown: boolean, // one that stands where the archived notice would
) {
  // By chat id. The owner can go on to another chat, and move that too, before the answer.
  const [underWay, setUnderWay] = useState(() => new Map<string, Press>());
  // The chats whose latest press was in the chat list, which says itself how that one ends.
  const [begunInList, setBegunInList] = useState<ReadonlySet<string>>(() => new Set());
  const archiveEndedAt = useRef(Number.NEGATIVE_INFINITY);
  // The presses whose move has failed, also while another chat was open.
  const failedPresses = useRef(new WeakSet<Press>());

  useEffect(() => {
    const everyChat = [...chats, ...archivedChats];
    const goingOn = new Map(underWay);
    const outcomes: string[] = [];
    let wordsOfOpenChat = '';
    for (const [id, pressed] of underWay) {
      const listed = everyChat.find((one) => one.id === id);
      if (moves[id]?.step === 'failed') failedPresses.current.add(pressed);
      const hasFailed = failedPresses.current.has(pressed);
      const end = endOfMove(pressed.act, listed, moves[id], hasFailed);
      // The open chat has its notice. Another one has only this line, which says its name.
      if (id !== chatId && pressed.wasInList && listed) {
        const outcome = outcomeInWords(pressed, end, moves[id]);
        if (outcome) outcomes.push(`${chatName(listed)}: ${outcome}`);
      }
      // A chat that was put back goes to the main list. An archived one keeps its place for now.
      const settles = end === 'done' && pressed.act === 'put-back' && moves[id] !== undefined;
      if (!end) continue;
      goingOn.delete(id);
      if (settles) settleMove(id);
      if (id !== chatId || end === 'given-up') continue;
      const statusLine = {
        words,
        say(said: string) {
          wordsOfOpenChat = said;
        },
      };
      const archivedWords = isOtherNoticeShown ? DONE.archive : ARCHIVED_SAID;
      answerOwner(pressed, end, hasFailed, statusLine, archivedWords, archiveEndedAt);
    }
    // In one go, because a second word would replace the first before it is heard.
    const said = wordsOfAllEnds(wordsOfOpenChat, outcomes);
    if (said) say(said);
    if (goingOn.size === underWay.size) return;
    // One that was pressed since this drawing stays.
    setUnderWay((now) => {
      const isOver = (id: string) => underWay.get(id) === now.get(id) && !goingOn.has(id);
      return new Map([...now].filter(([id]) => !isOver(id)));
    });
  }, [underWay, chats, archivedChats, moves, chatId, words, isOtherNoticeShown, settleMove, say]);

  const press = useCallback(
    (chatId: string, pressed: Omit<Press, 'showedRing'>) => {
      // The server would not hear the opposite act, and the page would say it was done.
      if (moves[chatId]?.step === 'asking') return;
      // Undo can take the place of Try again.
      if (pressed.pressedLabel === UNDO && isPressTooSoonAfter(archiveEndedAt.current)) return;
      const kept = { ...pressed, showedRing: noticeButtonShowsRing() };
      say('');
      setBegunInList((before) => new Set([...before].filter((id) => id !== chatId)));
      setUnderWay((before) => new Map(before).set(chatId, kept));
      if (pressed.act === 'archive') archive(chatId);
      else putBack(chatId);
    },
    [moves, say, archive, putBack],
  );

  const pressInList = useCallback(
    (chatId: string, act: Act) => {
      // What an earlier press in the chat would still say or focus belongs to the list now.
      setUnderWay((before) => new Map([...before].filter(([id]) => id !== chatId)));
      setBegunInList((before) => new Set(before).add(chatId));
      // The line may still point to an Undo that this press takes away.
      say('');
      if (act === 'archive') archive(chatId);
      else putBack(chatId);
    },
    [say, archive, putBack],
  );

  /** For a drawer that closes: its list is heard no more, so the page tells how each move ends. */
  const takeOverFromList = useCallback(() => {
    const takenOver = new Map<string, Press>();
    for (const chatId of begunInList) {
      const move = moves[chatId];
      if (move?.step === 'asking') {
        takenOver.set(chatId, { act: move.act, showedRing: false, wasInList: true });
      }
    }
    setUnderWay((before) => new Map([...before, ...takenOver]));
    setBegunInList(new Set());
  }, [begunInList, moves]);

  /** For a chat that was deleted: how a move of it ended is no news any more. */
  const forget = useCallback((chatId: string) => {
    setUnderWay((before) => new Map([...before].filter(([id]) => id !== chatId)));
    setBegunInList((before) => new Set([...before].filter((id) => id !== chatId)));
  }, []);

  return { underWay, begunInList, press, pressInList, takeOverFromList, forget };
}

/** The open chat comes first and has no name, so it cannot sound like one of the others. */
function wordsOfAllEnds(ofOpenChat: string, ofOthers: string[]) {
  if (ofOthers.length === 0 || ofOpenChat === '') return ofOpenChat || ofOthers.join(' ');
  const sentence = ofOpenChat.endsWith('.') ? ofOpenChat : `${ofOpenChat}.`;
  return [sentence, ...ofOthers].join(' ');
}

/** What the page says of a press that was made in the list. It says each failure once. */
function outcomeInWords(pressed: Press, end: ReturnType<typeof endOfMove>, move?: Move) {
  if (end === 'done') return `${DONE[pressed.act]}.`;
  if (end === 'gone') return DELETED;
  if (move?.step !== 'failed' || !move.failure || move.failure === pressed.saidFailure) return;
  pressed.saidFailure = move.failure;
  return failureSentence(NOT_DONE[pressed.act], move.failure);
}

/** Says and does what the end of a press in the open chat asks for. */
function answerOwner(
  pressed: Press,
  end: 'done' | 'gone',
  hasFailed: boolean,
  { words, say }: StatusLine,
  archivedWords: string,
  archiveEndedAt: RefObject<number>,
) {
  // Words that came since the press, such as Replying, are newer than the press.
  if (end === 'done' && words === '')
    say(pressed.act === 'archive' ? archivedWords : DONE['put-back']);
  if (pressed.act === 'put-back' || end === 'gone') {
    // The button had the focus and is gone. Whoever writes meanwhile keeps the focus.
    if (document.activeElement === document.body) focusMessageList(pressed.showedRing);
  } else if (pressed.retriedFailure || hasFailed) {
    // Undo stands where Try again was, where a second Enter would take the archive back.
    archiveEndedAt.current = performance.now();
    if (isOnNoticeOrNowhere()) focusMessageList(noticeButtonShowsRing());
  }
}

/** How a move ended, and nothing while it is asked or its failure is shown. */
export function endOfMove(
  act: Act,
  chat: ChatSummary | undefined,
  move: Move | undefined,
  hasFailed: boolean,
) {
  if (move?.step === 'gone') return 'gone';
  if (move?.step === 'asking') return undefined;
  // The list can show it before an answer does, when the answer was lost.
  const isListedSo = act === 'archive' ? Boolean(chat?.archivedAt) : chat?.archivedAt === null;
  if (move?.step === 'done' || isListedSo) return 'done';
  // A put back that worked leaves no move for a chat that the list, not loaded, never had.
  if (act === 'put-back' && !chat && !move && !hasFailed) return 'done';
  // The owner went on after a failure.
  return move ? undefined : 'given-up';
}

/** What the message box says of an archived chat or of archiving it, and what its button does. */
export function useArchivedNotice(
  chatId: string | undefined,
  { chats, archivedChats, moves }: LoadedList,
  { underWay, begunInList, press }: ReturnType<typeof useMovesUnderWay>,
  statusWords: string,
  isReloading: boolean,
): Notice | undefined {
  const chat = [...chats, ...archivedChats].find(({ id }) => id === chatId);
  // The list may not have loaded, and a move's failure is shown all the same.
  const move = chatId ? moves[chatId] : undefined;
  const wasArchivedHere = useWasArchivedHere(chat, chatId, move);
  // The list may not have loaded, and then the move tells whether the chat is in the archive.
  const isArchiveDone = move?.act === 'archive' && move.step === 'done';
  const hasPutBackFailed = move?.act === 'put-back' && move.step === 'failed';
  const isArchivedByMove = isArchiveDone || hasPutBackFailed;
  const isArchived = chat ? chat.archivedAt !== null : isArchivedByMove;
  // Other words came since the press, and then nothing on the line tells of the archive.
  const isStatusLineFree = statusWords === '' || statusWords.startsWith(ARCHIVED_SAID);
  const pressed = chatId ? underWay.get(chatId) : undefined;
  const pressedLabel = pressed?.pressedLabel;
  const retriedFailure = pressed?.retriedFailure;
  // With no move left, the list has nothing to say of the chat.
  const isSaidByList = chatId !== undefined && begunInList.has(chatId) && move !== undefined;

  // One object until its words change, because the message box tells notices apart by identity.
  return useMemo(() => {
    if (chatId === undefined) return undefined;
    const id = chatId;
    function onArchive(label: string, failure: Failure) {
      press(id, { act: 'archive', pressedLabel: label, retriedFailure: failure });
    }
    function onPutBack(label: string) {
      press(id, { act: 'put-back', pressedLabel: label });
    }
    const notice = noticeOfArchivedChat({
      isArchived,
      wasArchivedHere,
      isStatusLineFree,
      move,
      isReloading,
      pressedLabel,
      retriedFailure,
      onArchive,
      onPutBack,
    });
    // One voice for one press: the line of the list speaks of it.
    return notice && isSaidByList ? { ...notice, isSaidByStatusLine: true } : notice;
  }, [
    chatId,
    isArchived,
    wasArchivedHere,
    isStatusLineFree,
    move,
    isReloading,
    pressedLabel,
    retriedFailure,
    press,
    isSaidByList,
  ]);
}

/** Whether this page has archived the chat since it was opened, and it has not come back since. */
function useWasArchivedHere(
  chat: ChatSummary | undefined,
  chatId: string | undefined,
  move: Move | undefined,
) {
  const [archivedId, setArchivedId] = useState<string>();
  const isArchiveMove = move?.act === 'archive';
  if (isArchiveMove && archivedId !== chatId) setArchivedId(chatId);
  const isBack = chat?.archivedAt === null && !isArchiveMove;
  // Another chat was opened, or this one is out of the archive again.
  if (archivedId !== undefined && (archivedId !== chatId || isBack)) setArchivedId(undefined);
  return chatId !== undefined && archivedId === chatId;
}

type NoticeInput = {
  isArchived: boolean;
  wasArchivedHere: boolean;
  isStatusLineFree: boolean;
  move: Move | undefined;
  isReloading: boolean;
  pressedLabel: string | undefined;
  retriedFailure: Failure | undefined;
  onArchive(label: string, failure: Failure): void;
  onPutBack(label: string): void;
};

export function noticeOfArchivedChat(input: NoticeInput): Notice | undefined {
  const { isArchived, move } = input;
  if (move?.step === 'gone') return { text: DELETED, tone: 'plain' };
  // The page is about to load anew, so it does not say that the move failed.
  const isAsked = move?.step === 'asking' || (move?.step === 'failed' && input.isReloading);
  // Also for a chat that a list shows archived already: no Undo before the answer.
  if (move?.act === 'archive' && isAsked) return archivingNotice(input);
  if (move?.act === 'archive' && !isArchived) {
    return move.failure && notArchivedNotice(move.failure, input.onArchive);
  }

  const text = input.wasArchivedHere ? ARCHIVED_HERE : ARCHIVED;
  const label = input.wasArchivedHere ? UNDO : PUT_BACK;
  if (move?.act === 'put-back' && isAsked) {
    const pressedLabel = input.pressedLabel ?? label;
    const action = { ...actionOf(pressedLabel, input.onPutBack), busyWord: UNDER_WAY['put-back'] };
    return { text, tone: 'plain', action };
  }
  if (!isArchived) return undefined;
  if (move?.act === 'put-back' && move.failure) {
    return notPutBackNotice(move.failure, input.onPutBack);
  }
  const action = actionOf(label, input.onPutBack);
  return {
    text,
    tone: 'plain',
    action,
    isSaidByStatusLine: input.wasArchivedHere && input.isStatusLineFree,
  };
}

/** A first try takes the room of its result. One after a failure keeps the failure's sentence. */
function archivingNotice({ retriedFailure, onArchive, onPutBack }: NoticeInput): Notice {
  if (!retriedFailure) {
    const action = actionOf(UNDO, onPutBack);
    return { text: ARCHIVED_HERE, textWhileAsked: UNDER_WAY.archive, tone: 'plain', action };
  }
  const notice = notArchivedNotice(retriedFailure, onArchive);
  const action = notice.action && { ...notice.action, busyWord: UNDER_WAY.archive };
  return { ...notice, action };
}

function actionOf(label: string, onPress: (label: string) => void) {
  return { label, onPress: () => onPress(label) };
}

function notArchivedNotice(failure: Failure, onArchive: NoticeInput['onArchive']): Notice {
  const tryAgain = actionOf('Try again', (label) => onArchive(label, failure));
  return failureNotice(NOT_DONE.archive, failure, tryAgain);
}

function notPutBackNotice(failure: Failure, onPutBack: NoticeInput['onPutBack']): Notice {
  return failureNotice(NOT_DONE['put-back'], failure, actionOf('Try again', onPutBack));
}

function failureNotice(notDone: string, failure: Failure, tryAgain: Notice['action']): Notice {
  const text = failureSentence(notDone, failure);
  // Trying again without a login would only be refused.
  if (failure.kind === 'login-ended') return { text };
  return { text, action: tryAgain };
}

export function failureSentence(notDone: string, failure: Failure): string {
  if (failure.kind === 'login-ended') return `${notDone}. Your login has ended.`;
  if (failure.kind === 'no-connection') return `${notDone}: no connection to the server.`;
  return `${notDone}. ${failure.sentence}.`;
}

function noticeButtonShowsRing() {
  return document.querySelector('.ledge-notice button:focus-visible') !== null;
}

function isOnNoticeOrNowhere() {
  const focused = document.activeElement;
  return focused === document.body || Boolean(focused?.closest('.ledge-notice'));
}

/** After a tap nothing had the focus, and the browser would draw a ring around the whole list. */
export function focusMessageList(focusVisible: boolean) {
  document.querySelector<HTMLElement>('.message-list')?.focus({ focusVisible });
}
