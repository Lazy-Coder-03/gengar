import { useEffect, useEffectEvent, useState } from 'react';
import { isChatGone, isListOf, isString } from './api.ts';
import { refusedPointIn } from './meeting-api.ts';
import type {
  ChatMeeting,
  MeetingApi,
  PointList,
  RefusedPoint,
  SavedList,
  SavedPoints,
} from './meeting-types.ts';
import type { Answer, ShownMessage } from './types.ts';
import { isAnswerLost } from './use-chat-deletion.ts';

// The chat's id follows. The ids of the points alone are kept, never what they say.
const LEFT_OUT = 'gengar.leftOutPoints.';

export const NOT_KNOWN =
  'Whether it was saved is not known. Press the button again; nothing is saved twice.';

/** One press on the button under a list, until its answer. */
type SentSave = {
  chatId: string;
  listId: string;
  keptCount: number;
  answer: Promise<Answer<SavedPoints>>;
};
type SentSaves = Map<string, SentSave>; // by the chat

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
  // The last read for the end of a reply. Until it is answered, that reply stands under the list.
  afterReply: number;
  // The key of the message that the list stands under. Missing while none is drawn, and once the list
  // may go to the place where it belongs.
  stoodUnder?: string;
  leftOutIds: ReadonlySet<string>;
  // The storage refused them, so only this tab knows them.
  isRefused: boolean;
  sent?: SentSave;
  refused?: RefusedPoint;
  // Whether a reply was under way at the last look.
  hadReplyUnderWay?: boolean;
  // Why the whole list was not saved, or is not known to be. It is over once a reply has ended since,
  // which can be the one that the server named.
  notSaved?: string;
  // The list that was saved in this stay. Its line stands there until another list comes.
  saved?: SavedList;
};

type MeetingOptions = {
  api: Pick<MeetingApi, 'readChatMeeting' | 'savePoints'>;
  onLoginEnded(): void;
  // A list came after a reply had ended, or after a try. Not told of the one there at the opening.
  onNewList(chatId: string, list: PointList): void;
  // After any answer to a save, a lost one too, and also when the owner has left the chat by then.
  onSaveAnswered(): void;
  onSaved(chatId: string, saved: SavedList): void;
  // Not told of a refused point, whose reason is an alert.
  onNotSaved(chatId: string, sentence: string): void;
  // The server knows more of the open chat than the page, or no longer has it.
  onChatChanged(): void;
};

/** The point list of the open chat, read as the chat opens and after each reply. */
export function useMeeting(
  chatId: string | undefined,
  messages: ShownMessage[],
  options: MeetingOptions,
) {
  const { api, onLoginEnded, onNewList, onSaved, onNotSaved, onChatChanged } = options;
  const { onSaveAnswered } = options;
  // Kept outside the stays at the chats, so that coming back to a chat finds it.
  const [sentSaves] = useState<SentSaves>(() => new Map());
  const [read, setRead] = useState(() => beginStay(chatId, sentSaves));
  // Changed while rendering, so that no chat is ever drawn with the list of the one before.
  const readNow = withReadsDue(read, chatId, messages, sentSaves);
  if (readNow !== read) setRead(readNow);

  const { asked, answered, opening, meeting, problem, leftOutIds, isRefused } = readNow;
  const { sent, notSaved } = readNow;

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
    setRead((before) => {
      // An answer from before the save can still have the list that was saved.
      const isOfSavedList = before.saved && value?.list?.id === before.saved.listId;
      const newMeeting = value && isOfSavedList ? { ...value, list: null } : value;
      const isSameList = newMeeting?.list?.id === before.meeting?.list?.id;
      return {
        ...before,
        answered: before.asked,
        problem: undefined,
        meeting: withPointsOf(before.meeting, newMeeting),
        refused: isSameList ? before.refused : undefined,
        // Another list takes the place of the line, but not where that stands.
        ...(newMeeting?.list && before.saved && { saved: undefined, stoodUnder: undefined }),
      };
    });
    if (value) {
      const known = knownLeftOut(readChatId);
      const ids = value.list?.points.map(({ id }) => id) ?? [];
      leaveOut(readChatId, new Set(ids.filter((id) => known.has(id))));
    }
    // The words of a list would be said over those that tell why it was read again.
    // A list that was saved, or is being saved, is no news.
    const isNews = value?.list?.id !== (readNow.saved ?? sent)?.listId;
    if (asked > opening && value?.list && isNews && !notSaved) onNewList(readChatId, value.list);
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

  const takeSaved = useEffectEvent((given: SentSave, answer: Answer<SavedPoints>) => {
    if (answer.ok) {
      const saved = { ...answer.value, listId: given.listId, keptCount: given.keptCount };
      // A slow answer can come after a reply that brought another list.
      const isOther = meeting?.list && meeting.list.id !== given.listId;
      setRead((before) => ({
        ...before,
        sent: undefined,
        ...(!isOther && {
          saved,
          meeting: before.meeting && { ...before.meeting, list: null },
          refused: undefined,
          leftOutIds: new Set<string>(),
        }),
      }));
      onSaved(given.chatId, saved);
      return;
    }
    const { failure } = answer;
    const refused = refusedPointIn(failure);
    if (refused || failure.kind === 'login-ended' || isChatGone(failure)) {
      setRead((before) => ({ ...before, sent: undefined, refused }));
      if (failure.kind === 'login-ended') onLoginEnded();
      if (isChatGone(failure)) onChatChanged();
      return;
    }
    if (failure.kind !== 'refused' || isAnswerLost(failure)) {
      setRead((before) => ({
        ...before,
        sent: undefined,
        refused: undefined,
        notSaved: NOT_KNOWN,
      }));
      onNotSaved(given.chatId, NOT_KNOWN);
      return;
    }
    const { sentence } = failure;
    setRead((before) => ({
      ...before,
      sent: undefined,
      refused: undefined,
      notSaved: sentence,
      asked: before.asked + 1,
    }));
    onNotSaved(given.chatId, sentence);
    onChatChanged();
  });

  useEffect(() => {
    if (!sent) return;
    let isOver = false;
    void sent.answer.then((answer) => {
      if (!isOver) takeSaved(sent, answer);
    });
    return () => {
      isOver = true;
    };
  }, [sent]);

  const showStored = useEffectEvent((ofChatId: string) => {
    const ids = knownLeftOut(ofChatId);
    setRead((before) => withLeftOut(before, ids));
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
    setRead((before) => ({ ...withLeftOut(before, ids), isRefused: !isKept }));
  }

  function toggleLeftOut(id: string) {
    if (chatId === undefined || sent) return;
    const ids = new Set(knownLeftOut(chatId));
    if (leftOutIds.has(id)) ids.delete(id);
    else ids.add(id);
    leaveOut(chatId, ids);
  }

  /** Sends one press. Nothing sends it again but another press. */
  function save() {
    if (chatId === undefined || !list || sent || isReplyUnderWay) return;
    const kept = list.points.map(({ id }) => id).filter((id) => !leftOutIds.has(id));
    const answer = api.savePoints(chatId, list.id, kept);
    const newSave = { chatId, listId: list.id, keptCount: kept.length, answer };
    sentSaves.set(chatId, newSave);
    // Also when the owner has left the chat by then.
    void answer.then(({ ok }) => {
      sentSaves.delete(chatId);
      onSaveAnswered();
      if (!ok) return;
      // Another window can have left out points of a newer list.
      const savedIds = new Set(list.points.map(({ id }) => id));
      const others = [...readLeftOut(chatId)].filter((id) => !savedIds.has(id));
      keepLeftOut(chatId, new Set(others));
    });
    // What was refused stays until the answer, so that the button does not move under the finger.
    setRead((before) => ({ ...before, sent: newSave, notSaved: undefined }));
  }

  function retry() {
    setRead((before) => ({ ...before, asked: before.asked + 1, problem: 'trying' }));
  }

  // Only a meeting begins with a message of Gengar's.
  const isMeeting = Boolean(meeting) || messages[0]?.role === 'assistant';
  const list = problem === undefined ? (meeting?.list ?? undefined) : undefined;
  const hasFailed = problem === 'failed' && isMeeting;
  const saved = problem === undefined ? readNow.saved : undefined;
  const isReplyUnderWay = isUnderWay(messages);
  // The last reply can have brought a list.
  const isReadDue = answered < readNow.afterReply;
  const isWithoutList = problem === undefined && !list && !saved;
  const canSkip = meeting?.isFinished === false && isWithoutList;

  // It stays where it stands until the page says that it can move unseen.
  const dueAbove = countMessagesAbove(messages, isReadDue);
  const isDrawn = list !== undefined || hasFailed || saved !== undefined;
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
    // The meeting is not finished and has no list open.
    canSkip,
    isReadDue,
    // The line of a save tells of what was done at its place, and stays there.
    isWaiting: !saved && messagesAbove !== dueAbove,
    moveToPlace,
    // Not the one that was there at the opening.
    isNewList: answered > opening,
    isReplyUnderWay,
    isSaving: sent !== undefined,
    refused: readNow.refused,
    notSaved,
    saved,
    toggleLeftOut,
    save,
    retry,
  };
}

function beginStay(chatId: string | undefined, sentSaves: SentSaves): MeetingRead {
  return {
    chatId,
    asked: 0,
    answered: -1,
    opening: 0,
    afterReply: -1,
    leftOutIds: new Set(),
    isRefused: false,
    sent: chatId === undefined ? undefined : sentSaves.get(chatId),
  };
}

/** The reason of a refused point goes once the point is left out. */
function withLeftOut(read: MeetingRead, leftOutIds: ReadonlySet<string>): MeetingRead {
  const { refused } = read;
  const isOver = refused !== undefined && leftOutIds.has(refused.pointId);
  return { ...read, leftOutIds, refused: isOver ? undefined : refused };
}

/** From the owner's message on its way to the end of the reply. */
function isUnderWay(messages: ShownMessage[]): boolean {
  return messages.at(-1)?.role === 'user' || messages.some(({ status }) => status === 'running');
}

function withReadsDue(
  read: MeetingRead,
  chatId: string | undefined,
  messages: ShownMessage[],
  sentSaves: SentSaves,
): MeetingRead {
  if (read.chatId !== chatId) return beginStay(chatId, sentSaves);
  if (read.meeting === null) return read;
  const hasReplyUnderWay = isUnderWay(messages);
  if (hasReplyUnderWay !== Boolean(read.hadReplyUnderWay)) {
    const notSaved = hasReplyUnderWay ? read.notSaved : undefined;
    return { ...read, hadReplyUnderWay: hasReplyUnderWay, notSaved };
  }
  const endedReply = messages.findLast(
    ({ role, status }) => role === 'assistant' && status !== 'running',
  );
  if (!endedReply || endedReply.id === read.endedReplyId) return read;
  const readsDue = { ...read, endedReplyId: endedReply.id };
  if (read.endedReplyId !== undefined) {
    return { ...readsDue, asked: read.asked + 1, afterReply: read.asked + 1 };
  }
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
