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

  const change = useCallback((next: Question | undefined) => {
    questionRef.current = next;
    setQuestion(next);
  }, []);

  const ask = useCallback(
    (chatId: string) => {
      if (questionRef.current?.phase === 'deleting') return;
      change({ chatId, phase: 'asking', keepWord: 'Keep', mayBeDeleted: false });
    },
    [change],
  );

  const keep = useCallback(() => {
    const asked = questionRef.current;
    if (!asked || asked.phase === 'deleting') return;
    change(undefined);
    // The chat may be gone although its delete failed here.
    if (asked.phase === 'failed') optionsRef.current.reloadList();
  }, [change]);

  const confirm = useCallback(async () => {
    const asked = questionRef.current;
    if (!asked || asked.phase === 'deleting') return;
    const { chatId, mayBeDeleted } = asked;
    change({ ...asked, phase: 'deleting', failureSentence: undefined });

    const answer = await answerToDelete(api, chatId);
    if (answer.ok || isChatGone(answer.failure)) {
      change(undefined);
      optionsRef.current.onDeleted(chatId);
      return;
    }
    change({
      chatId,
      phase: 'failed',
      failureSentence: sentenceFor(answer.failure, mayBeDeleted),
      keepWord: 'Close',
      mayBeDeleted: mayBeDeleted || isAnswerLost(answer.failure),
    });
    if (answer.failure.kind === 'login-ended') optionsRef.current.onLoginEnded();
  }, [api, change]);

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

async function answerToDelete(api: Api, chatId: string): Promise<Answer<undefined>> {
  try {
    return await api.deleteChat(chatId);
  } catch {
    // It can break off after the server's answer, where the browser refuses storage. The question
    // could then never be closed.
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

/** A gateway's 5xx or 404, or a 2xx that was not read, may hide a delete that was done. */
function isAnswerLost(failure: Failure) {
  if (failure.kind !== 'refused') return failure.kind === 'no-connection';
  return failure.status < 400 || failure.status === 404 || failure.status >= 500;
}
