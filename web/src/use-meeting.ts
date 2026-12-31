import { useEffect, useEffectEvent, useState } from 'react';
import { isChatGone, isListOf, isString } from './api.ts';
import type { ChatMeeting, MeetingApi, PointList } from './meeting-types.ts';
import type { Answer, ShownMessage } from './types.ts';

// The chat's id follows. The ids of the points alone are kept, never what they say.
const LEFT_OUT = 'gengar.leftOutPoints.';

type MeetingRead = {
  chatId: string | undefined;
  // Of the last read that did not fail. Null in a chat that is no meeting, missing before the first.
  meeting?: ChatMeeting | null;
  problem?: 'failed' | 'trying'; // what stands in the place of the list, or nothing for now
  // The last reply that had ended as the list was asked for. Missing until the chat has loaded.
  endedReplyId?: string;
  // Counts the reads of this stay at the chat, and `answered` is the last one with an answer.
  asked: number;
  answered: number;
  // The last read that belongs to the opening. What it brings was there before and is no news.
  opening: number;
  // The key of the message that the list stands under. Missing while none is drawn, and once the list
  // may go to the place where it belongs.
  stoodUnder?: string;
  leftOutIds: ReadonlySet<string>;
  // The storage refused them, so only this tab knows them.
  isRefused: boolean;
};

type MeetingOptions = {
  api: Pick<MeetingApi, 'readChatMeeting'>;
  onLoginEnded(): void;
  // A list came after a reply had ended, or after a try. Not told of the one there at the opening.
  onNewList(chatId: string, list: PointList): void;
};

/** The point list of the open chat, read as the chat opens and after each reply. */
export function useMeeting(
  chatId: string | undefined,
  messages: ShownMessage[],
  { api, onLoginEnded, onNewList }: MeetingOptions,
) {
  const [read, setRead] = useState(() => beginStay(chatId));
  // Changed while rendering, so that no chat is ever drawn with the list of the one before.
  const readNow = withReadsDue(read, chatId, messages);
  if (readNow !== read) setRead(readNow);

  const { asked, answered, opening, meeting, problem, leftOutIds, isRefused } = readNow;

  const take = useEffectEvent((readChatId: string, answer: Answer<ChatMeeting | null>) => {
    if (!answer.ok) {
      const { failure } = answer;
      if (failure.kind === 'login-ended') onLoginEnded();
      // The page says itself that a chat is gone.
      const newProblem = isChatGone(failure) ? undefined : 'failed';
      setRead((before) => ({ ...before, answered: before.asked, problem: newProblem }));
      return;
    }
    const { value } = answer;
    setRead((before) => ({
      ...before,
      answered: before.asked,
      problem: undefined,
      meeting: withPointsOf(before.meeting, value),
    }));
    if (value) {
      const known = knownLeftOut(readChatId);
      const ids = value.list?.points.map(({ id }) => id) ?? [];
      leaveOut(readChatId, new Set(ids.filter((id) => known.has(id))));
    }
    if (asked > opening && value?.list) onNewList(readChatId, value.list);
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: each time that a read is asked for
  useEffect(() => {
    if (chatId === undefined) return;
    let isOver = false;
    void api.readChatMeeting(chatId).then((answer) => {
      // The chat was left, or a later read has started and this answer may be older than its own.
      if (!isOver) take(chatId, answer);
    });
    return () => {
      isOver = true;
    };
  }, [api, chatId, asked]);

  const showStored = useEffectEvent((ofChatId: string) => {
    const ids = knownLeftOut(ofChatId);
    setRead((before) => ({ ...before, leftOutIds: ids }));
  });

  useEffect(() => {
    if (chatId === undefined) return;
    // The browser tells only of what other tabs changed, and with no key that all was cleared.
    const handleStorage = ({ key }: StorageEvent) => {
      if (key === null || key === LEFT_OUT + chatId) showStored(chatId);
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [chatId]);

  /** What is on the device is shared by all tabs, so it counts before what this one shows. */
  function knownLeftOut(ofChatId: string) {
    return isRefused ? leftOutIds : readLeftOut(ofChatId);
  }

  function leaveOut(ofChatId: string, ids: ReadonlySet<string>) {
    const isKept = keepLeftOut(ofChatId, ids);
    setRead((before) => ({ ...before, leftOutIds: ids, isRefused: !isKept }));
  }

  function toggleLeftOut(id: string) {
    if (chatId === undefined) return;
    const ids = new Set(knownLeftOut(chatId));
    if (leftOutIds.has(id)) ids.delete(id);
    else ids.add(id);
    leaveOut(chatId, ids);
  }

  function retry() {
    setRead((before) => ({ ...before, asked: before.asked + 1, problem: 'trying' }));
  }

  // Only a meeting begins with a message of Gengar's.
  const isMeeting = Boolean(meeting) || messages[0]?.role === 'assistant';
  const list = problem === undefined ? (meeting?.list ?? undefined) : undefined;
  const hasFailed = problem === 'failed' && isMeeting;

  // It stays where it stands until the page says that it can move unseen.
  const dueAbove = countMessagesAbove(messages, asked !== answered && asked > opening);
  const isDrawn = list !== undefined || hasFailed;
  const stoodAt = isDrawn ? messages.findIndex(({ key }) => key === readNow.stoodUnder) : -1;
  const messagesAbove = stoodAt < 0 ? dueAbove : stoodAt + 1;
  const standsUnder = isDrawn ? messages[messagesAbove - 1]?.key : undefined;
  if (standsUnder !== readNow.stoodUnder) setRead({ ...readNow, stoodUnder: standsUnder });

  function moveToPlace() {
    setRead((before) => ({ ...before, stoodUnder: undefined }));
  }

  return {
    list,
    hasFailed,
    leftOutIds,
    messagesAbove,
    standsUnder,
    isWaiting: messagesAbove !== dueAbove,
    moveToPlace,
    // Not the one that was there at the opening.
    isNewList: answered > opening,
    toggleLeftOut,
    retry,
  };
}

function beginStay(chatId: string | undefined): MeetingRead {
  return { chatId, asked: 0, answered: -1, opening: 0, leftOutIds: new Set(), isRefused: false };
}

function withReadsDue(
  read: MeetingRead,
  chatId: string | undefined,
  messages: ShownMessage[],
): MeetingRead {
  if (read.chatId !== chatId) return beginStay(chatId);
  if (read.meeting === null) return read;
  const endedReply = messages.findLast(
    ({ role, status }) => role === 'assistant' && status !== 'running',
  );
  if (!endedReply || endedReply.id === read.endedReplyId) return read;
  const readsDue = { ...read, endedReplyId: endedReply.id };
  if (read.endedReplyId !== undefined) return { ...readsDue, asked: read.asked + 1 };
  // The chat has just loaded. The answer to the first read can be older than its last reply.
  if (read.answered < 0) return readsDue;
  return { ...readsDue, asked: read.asked + 1, opening: read.asked + 1 };
}

/** The same points stay the same value, so that nothing counts as changed. */
function withPointsOf(before: ChatMeeting | null | undefined, now: ChatMeeting | null) {
  const points = before?.list?.points;
  if (!points || !now?.list) return now;
  if (JSON.stringify(points) !== JSON.stringify(now.list.points)) return now;
  return { ...now, list: { ...now.list, points } };
}

/**
 * How many messages belong above the list: all of them, but for the last message and its reply while
 * that runs, and then until the list is read again.
 */
function countMessagesAbove(messages: ShownMessage[], isReadDue: boolean): number {
  const last = messages.at(-1);
  if (last?.role !== 'assistant') return messages.length;
  if (last.status !== 'running' && !isReadDue) return messages.length;
  // A compaction is a reply without a message of the owner's.
  const isAnswer = messages.at(-2)?.role === 'user';
  return messages.length - (isAnswer ? 2 : 1);
}

function readLeftOut(chatId: string): ReadonlySet<string> {
  try {
    const stored = JSON.parse(localStorage.getItem(LEFT_OUT + chatId) ?? '[]');
    return new Set(isListOf(stored, isString) ? stored : []);
  } catch {
    // The browser refuses its storage, or what stands there is no JSON. Then every point is kept.
    return new Set();
  }
}

/** Says whether the device has them now. */
function keepLeftOut(chatId: string, ids: ReadonlySet<string>): boolean {
  try {
    if (ids.size === 0) localStorage.removeItem(LEFT_OUT + chatId);
    else localStorage.setItem(LEFT_OUT + chatId, JSON.stringify([...ids]));
    return true;
  } catch {
    // The browser refuses its storage or it is full. The choice then holds while the chat is open.
    return false;
  }
}

/** For a chat that is deleted. */
export function forgetLeftOut(chatId: string) {
  keepLeftOut(chatId, new Set());
}
