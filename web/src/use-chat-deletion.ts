import { useCallback, useEffect, useRef, useState } from 'react';
import { isChatGone } from './api.ts';
import type { Answer, Api, Failure } from './types.ts';

type ChatDeletionOptions = {
  api: Api;
  reloadList(): void;
  onDeleted(chatId: string): void;
  onLoginEnded(): void;
};

type Question = {
  chatId: string;
  phase: 'asking' | 'deleting' | 'failed';
  failureSentence?: string; // with failed only
  keepWord: 'Keep' | 'Close';
  mayBeDeleted: boolean; // the answer to an earlier try was lost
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

  const ask = useCallback(
    (chatId: string) => {
      if (questionRef.current?.phase === 'deleting') return;
      setQuestionNow({ chatId, phase: 'asking', keepWord: 'Keep', mayBeDeleted: false });
    },
    [setQuestionNow],
  );

  const keep = useCallback(() => {
    const asked = questionRef.current;
    if (!asked || asked.phase === 'deleting') return;
    setQuestionNow(undefined);
    // The chat may be gone although its delete failed here.
    if (asked.phase === 'failed') optionsRef.current.reloadList();
  }, [setQuestionNow]);

  const confirm = useCallback(async () => {
    const asked = questionRef.current;
    if (!asked || asked.phase === 'deleting') return;
    const { chatId, mayBeDeleted } = asked;
    setQuestionNow({ ...asked, phase: 'deleting', failureSentence: undefined });

    const answer = await answerOrLost(api.deleteChat(chatId));
    if (answer.ok || isChatGone(answer.failure)) {
      setQuestionNow(undefined);
      optionsRef.current.onDeleted(chatId);
      return;
    }
    setQuestionNow({
      chatId,
      phase: 'failed',
      failureSentence: sentenceFor(answer.failure, mayBeDeleted),
      keepWord: 'Close',
      mayBeDeleted: mayBeDeleted || isAnswerLost(answer.failure),
    });
    if (answer.failure.kind === 'login-ended') optionsRef.current.onLoginEnded();
  }, [api, setQuestionNow]);

  return {
    askedChatId: question?.chatId,
    phase: question?.phase ?? 'asking',
    failureSentence: question?.failureSentence,
    keepWord: question?.keepWord ?? 'Keep',
    ask,
    keep,
    confirm,
  };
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

function sentenceFor(failure: Failure, mayBeDeleted: boolean): string {
  if (isAnswerLost(failure)) {
    return 'The server’s answer did not come. The chat may already be deleted. Press Delete to try again.';
  }
  if (failure.kind === 'refused' && failure.status === 409) {
    // The server's own sentence says that a reply is running, and by then it was stopped. It
    // refuses so only while the chat exists, whatever came of an earlier try.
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
