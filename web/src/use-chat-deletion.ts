import { useCallback, useEffect, useRef, useState } from 'react';
import { isChatGone, isChatMemoryLists } from './api.ts';
import { wordsOfNumber } from './chat-memories.tsx';
import { PAUSE_MILLISECONDS } from './press-pause.ts';
import type { Answer, Api, ChatMemoryLists, Failure, MemoryDecision } from './types.ts';

const LIST_CHANGED = 'Not deleted: the memories of this chat have changed.';
const ALREADY_DELETED = 'This chat was already deleted. A memory you kept may be gone with it.';

type ChatDeletionOptions = {
  api: Api;
  reloadList(): void;
  onDeleted(chatId: string, keptCount: number): void;
  onLoginEnded(): void;
};

type ReadMemories = {
  state: 'read';
  lists: ChatMemoryLists;
  keptIds: ReadonlySet<string>;
  newIds: ReadonlySet<string>; // not in the list that stood here before
};

type Memories = { state: 'reading' } | { state: 'not-loaded' } | ReadMemories;

const NO_IDS: ReadonlySet<string> = new Set();

type Question = {
  chatId: string;
  phase: 'asking' | 'deleting' | 'failed';
  failureSentence?: string; // with failed only
  failureNumber?: string; // of a changed list
  keepWord: 'Keep' | 'Close';
  memories: Memories;
  listWords?: string; // told once when the first list stands
  isPaused: boolean; // the list has just changed
  mayBeDeleted: boolean; // the answer to an earlier try was lost
  isGone?: boolean; // Delete found the chat deleted already
};

/** The question whether to delete a chat, from the ask to the answer of the server. */
export function useChatDeletion(options: ChatDeletionOptions) {
  const { api } = options;
  const [question, setQuestion] = useState<Question>();
  // The question as the presses see it: a second press can come before the first one has rendered.
  const questionRef = useRef<Question>(undefined);
  // The page may have moved on while a delete was out, so its answer goes to the newest functions.
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  const setQuestionNow = useCallback((next: Question | undefined) => {
    questionRef.current = next;
    setQuestion(next);
  }, []);

  const isPaused = question?.isPaused === true;
  useEffect(() => {
    if (!isPaused) return;
    const timer = setTimeout(() => {
      const paused = questionRef.current;
      if (paused) setQuestionNow({ ...paused, isPaused: false });
    }, PAUSE_MILLISECONDS);
    return () => clearTimeout(timer);
  }, [isPaused, setQuestionNow]);

  const readMemories = useCallback(
    async (asked: Omit<Question, 'memories'>) => {
      const reading: Memories = { state: 'reading' };
      setQuestionNow({ ...asked, memories: reading });

      const answer = await answerOrLost(api.readChatMemories(asked.chatId));
      const current = questionRef.current;
      // The question was closed, and maybe asked again with a read of its own.
      if (current?.memories !== reading) return;
      if (answer.ok) {
        const lists = answer.value;
        const memories: Memories = { state: 'read', lists, keptIds: NO_IDS, newIds: NO_IDS };
        setQuestionNow({ ...current, memories, listWords: wordsOfList(lists) });
        return;
      }
      if (isChatGone(answer.failure)) {
        setQuestionNow(undefined);
        optionsRef.current.onDeleted(current.chatId, 0);
        return;
      }
      setQuestionNow({ ...current, memories: { state: 'not-loaded' } });
      if (answer.failure.kind === 'login-ended') optionsRef.current.onLoginEnded();
    },
    [api, setQuestionNow],
  );

  const ask = useCallback(
    (chatId: string) => {
      if (questionRef.current?.phase === 'deleting') return;
      void readMemories({
        chatId,
        phase: 'asking',
        keepWord: 'Keep',
        isPaused: false,
        mayBeDeleted: false,
      });
    },
    [readMemories],
  );

  const readAgain = useCallback(() => {
    const asked = questionRef.current;
    if (asked?.memories.state === 'not-loaded') void readMemories(asked);
  }, [readMemories]);

  const toggleKept = useCallback(
    (memoryId: string) => {
      const asked = questionRef.current;
      if (!asked || !canChoose(asked) || asked.memories.state !== 'read') return;
      const keptIds = new Set(asked.memories.keptIds);
      if (!keptIds.delete(memoryId)) keptIds.add(memoryId);
      setQuestionNow({ ...asked, memories: { ...asked.memories, keptIds } });
    },
    [setQuestionNow],
  );

  const keep = useCallback(() => {
    const asked = questionRef.current;
    if (!asked || !takesPresses(asked)) return;
    setQuestionNow(undefined);
    // The chat may be gone although its delete failed here.
    if (asked.isGone) optionsRef.current.onDeleted(asked.chatId, 0);
    else if (asked.phase === 'failed') optionsRef.current.reloadList();
  }, [setQuestionNow]);

  const confirm = useCallback(async () => {
    const asked = questionRef.current;
    if (!asked || !takesPresses(asked) || asked.isGone) return;
    const { chatId, mayBeDeleted, memories } = asked;
    // Without a list nobody has seen what goes with the chat.
    if (memories.state !== 'read') return;
    const deleting: Question = {
      ...asked,
      phase: 'deleting',
      failureSentence: undefined,
      failureNumber: undefined,
    };
    setQuestionNow(deleting);

    const answer = await answerOrLost(api.deleteChat(chatId, decisionOf(memories)));
    const isGone = !answer.ok && isChatGone(answer.failure);
    // After a lost answer it was most likely the first try that deleted the chat, with these choices.
    if (answer.ok || (isGone && (mayBeDeleted || memories.keptIds.size === 0))) {
      setQuestionNow(undefined);
      optionsRef.current.onDeleted(chatId, answer.ok ? memories.keptIds.size : 0);
      return;
    }
    if (isGone) {
      const failed = { ...deleting, phase: 'failed', keepWord: 'Close' } as const;
      setQuestionNow({ ...failed, failureSentence: ALREADY_DELETED, isGone });
      return;
    }
    if (hasLists(answer.failure)) {
      setQuestionNow(withChangedList(deleting, memories, answer.failure.body));
      return;
    }
    setQuestionNow({
      ...deleting,
      phase: 'failed',
      failureSentence: sentenceFor(answer.failure, mayBeDeleted, memories.lists.deleted.length > 0),
      keepWord: 'Close',
      mayBeDeleted:
        isAnswerLost(answer.failure) || (mayBeDeleted && !isReplyNotSaved(answer.failure)),
    });
    if (answer.failure.kind === 'login-ended') optionsRef.current.onLoginEnded();
  }, [api, setQuestionNow]);

  const memories: Memories = question?.memories ?? { state: 'reading' };
  // The short question shows none.
  const askedMemories =
    memories.state === 'read' && !isEmpty(memories.lists) ? memories : undefined;
  const keepWord = question?.keepWord ?? 'Keep';
  return {
    askedChatId: question?.chatId,
    phase: question?.phase ?? 'asking',
    failureSentence: question?.failureSentence,
    failureNumber: question?.failureNumber,
    // In a list each row has a Keep of its own.
    keepWord: askedMemories && keepWord === 'Keep' ? ('Keep chat' as const) : keepWord,
    memoriesState: memories.state,
    askedMemories,
    listWords: question?.listWords,
    isPaused,
    canChoose: question !== undefined && canChoose(question),
    isGone: question?.isGone === true,
    ask,
    readAgain,
    toggleKept,
    keep,
    confirm,
  };
}

function takesPresses({ phase, isPaused }: Question): boolean {
  return phase !== 'deleting' && !isPaused;
}

/** After a lost answer the choices may have been carried out, so another try sends the same. */
function canChoose(asked: Question): boolean {
  return takesPresses(asked) && !asked.mayBeDeleted && !asked.isGone;
}

function isEmpty({ deleted, staying }: ChatMemoryLists): boolean {
  return deleted.length === 0 && staying.length === 0;
}

/** What a screen reader hears when the list stands. */
function wordsOfList(lists: ChatMemoryLists): string | undefined {
  if (isEmpty(lists)) return undefined;
  const count = lists.deleted.length;
  const number = wordsOfNumber(count, 0);
  if (count === 0) return number;
  return count === 1 ? `${number}. You can keep it` : `${number}. You can keep each of them`;
}

/** Each memory of the list on show, once: kept, or deleted with the chat. */
function decisionOf({ lists, keptIds }: ReadMemories): MemoryDecision {
  const listedIds = lists.deleted.map(({ id }) => id);
  return {
    deletedMemoryIds: listedIds.filter((id) => !keptIds.has(id)),
    keptMemoryIds: listedIds.filter((id) => keptIds.has(id)),
    pinnedMemoryIds: lists.deleted.filter(({ isPinned }) => isPinned).map(({ id }) => id),
  };
}

/** The question after the server refused a decision about a list that is no longer so. */
function withChangedList(asked: Question, before: ReadMemories, lists: object): Question {
  // The server refuses so only while the chat exists, whatever came of an earlier try.
  const unanswered: Question = {
    ...asked,
    keepWord: 'Keep',
    listWords: undefined,
    mayBeDeleted: false,
  };
  if (!isChatMemoryLists(lists))
    return { ...unanswered, phase: 'asking', memories: { state: 'not-loaded' } };

  const listedIds = lists.deleted.map(({ id }) => id);
  const idsBefore = new Set(before.lists.deleted.map(({ id }) => id));
  // One that is gone from the list is forgotten, so that it is not kept unseen if it comes back.
  const keptIds = new Set(listedIds.filter((id) => before.keptIds.has(id)));
  const newIds = new Set(listedIds.filter((id) => !idsBefore.has(id)));
  const stayingIds = new Set(lists.staying.map(({ id }) => id));
  const pinnedBefore = new Set(
    before.lists.deleted.filter((one) => one.isPinned).map(({ id }) => id),
  );
  const isPinNew = lists.deleted.some(
    ({ id, isPinned }) =>
      isPinned && idsBefore.has(id) && !pinnedBefore.has(id) && !keptIds.has(id),
  );
  const isKeptOneGone = [...before.keptIds].some((id) => !keptIds.has(id) && !stayingIds.has(id));
  return {
    ...unanswered,
    phase: 'failed',
    failureSentence: sentenceForChangedList(lists, isPinNew, isKeptOneGone),
    failureNumber: isEmpty(lists)
      ? undefined
      : `${wordsOfNumber(listedIds.length - keptIds.size, keptIds.size)}.`,
    memories: { state: 'read', lists, keptIds, newIds },
    isPaused: true,
  };
}

function sentenceForChangedList(
  lists: ChatMemoryLists,
  isPinNew: boolean,
  isKeptOneGone: boolean,
): string {
  if (isEmpty(lists)) return `${LIST_CHANGED} None is left to delete. Press Delete again.`;
  const pin = isPinNew ? ' A memory that would go is pinned now.' : '';
  const sentence = `${LIST_CHANGED}${pin} Look at the list, then press Delete again.`;
  if (!isKeptOneGone) return sentence;
  return `${sentence} A memory you kept is no longer listed. It may go with the one that replaced it.`;
}

type RefusalWithLists = Failure & { body: object };

/** Only the refusal of a decision about another list than the server's brings the lists. */
function hasLists(failure: Failure): failure is RefusalWithLists {
  if (failure.kind !== 'refused' || failure.status !== 409) return false;
  const { body } = failure;
  return typeof body === 'object' && body !== null && 'deleted' in body;
}

/** The answer to a request of `Api`, also when the request rejects. */
export async function answerOrLost<Value>(request: Promise<Answer<Value>>): Promise<Answer<Value>> {
  try {
    return await request;
  } catch {
    // `Api` gives a failure for whatever happens to a request. It rejects only when the server has
    // answered and the browser refuses its storage, where `allowReloadForLogin` writes. Without an
    // answer here what waits for it, such as a question at Deleting, would wait for good.
    return { ok: false, failure: { kind: 'no-connection' } };
  }
}

/** The server refuses so only while the chat exists, whatever came of an earlier try. */
function isReplyNotSaved(failure: Failure): boolean {
  return failure.kind === 'refused' && failure.status === 409;
}

function sentenceFor(failure: Failure, mayBeDeleted: boolean, hadChoices: boolean): string {
  if (isAnswerLost(failure)) {
    const again = hadChoices
      ? 'Press Delete to try again with the same choices, or close and ask again to change them.'
      : 'Press Delete to try again.';
    return `The server’s answer did not come. The chat may already be deleted. ${again}`;
  }
  if (isReplyNotSaved(failure)) {
    // The server's own sentence says that a reply is running, and by then it was stopped.
    return 'Not deleted: the reply that ran in this chat could not be saved. The chat is still here. Press Delete to try again.';
  }
  const reason = failure.kind === 'refused' ? failure.sentence : 'Your login has ended';
  if (mayBeDeleted) return `${reason}. The chat may already be deleted.`;
  if (failure.kind === 'login-ended') return `Not deleted. ${reason}.`;
  return `Not deleted. ${reason}. The chat is still here.`;
}

/**
 * A gateway's 5xx or 404, or a 2xx that was not read, may hide a delete that was done. The server's
 * own 404 is told apart before this is asked.
 */
export function isAnswerLost(failure: Failure) {
  if (failure.kind !== 'refused') return failure.kind === 'no-connection';
  return failure.status < 400 || failure.status === 404 || failure.status >= 500;
}
