import { useCallback, useEffect, useRef, useState } from 'react';
import type { Api, Failure } from './types.ts';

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
      change({ chatId, phase: 'asking', keepWord: 'Keep' });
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
    const { chatId, keepWord } = asked;
    change({ chatId, phase: 'deleting', keepWord });

    const answer = await api.deleteChat(chatId);
    if (answer.ok || isAlreadyGone(answer.failure)) {
      change(undefined);
      optionsRef.current.onDeleted(chatId);
      return;
    }
    const failureSentence = notDeletedSentence(answer.failure);
    change({ chatId, phase: 'failed', failureSentence, keepWord: 'Close' });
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

/** Another tab deleted it, or an earlier try did whose answer was lost. */
function isAlreadyGone(failure: Failure) {
  return failure.kind === 'refused' && failure.status === 404;
}

function notDeletedSentence(failure: Failure): string {
  if (failure.kind === 'login-ended') return 'Not deleted. Your login has ended.';
  if (failure.kind === 'no-connection' || !isRefusal(failure.status)) {
    return 'The server’s answer did not come. The chat may already be deleted. Press Delete to try again.';
  }
  if (failure.status === 409) {
    // The server's own sentence says that a reply is running, and by then it was stopped.
    return 'Not deleted: the reply that ran in this chat could not be saved. The chat is still here. Press Delete to try again.';
  }
  return `Not deleted. ${failure.sentence}. The chat is still here.`;
}

/** Any other status may hide a delete that was done: a gateway's 5xx, or a 2xx that was not read. */
function isRefusal(status: number) {
  return status >= 400 && status < 500;
}
