import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Api, Credit, Failure } from './types.ts';
import { answerOrLost } from './use-chat-deletion.ts';

type LoadedCredit = {
  state: 'unread' | 'loading' | 'known' | 'failed';
  credit: Credit | undefined; // the last one read
  failure: Failure | undefined; // of the last read that ended
};

const UNREAD: LoadedCredit = { state: 'unread', credit: undefined, failure: undefined };

type CreditOptions = {
  api: Api;
  onLoginEnded(): void;
};

/** What is used of this cycle's credit, read when asked for. */
export function useCredit(options: CreditOptions) {
  const { api } = options;
  const [loaded, setLoaded] = useState(UNREAD);
  const newestRead = useRef(0);

  // So that `read` stays the same function while the callback changes.
  const latestOptions = useRef(options);
  useEffect(() => {
    latestOptions.current = options;
  });

  const read = useCallback(async () => {
    newestRead.current += 1;
    const thisRead = newestRead.current;
    setLoaded((before) => ({ ...before, state: 'loading' }));
    const answer = await answerOrLost(api.readCredit());
    // A later read has started, so this answer may be older than what is shown.
    if (thisRead !== newestRead.current) return;

    if (answer.ok) {
      setLoaded({ state: 'known', credit: answer.value, failure: undefined });
      return;
    }
    const { failure } = answer;
    if (failure.kind === 'login-ended') {
      // The login's own notice speaks of this, so the credit says nothing.
      setLoaded(({ credit }) => ({
        state: credit ? 'known' : 'unread',
        credit,
        failure: undefined,
      }));
      latestOptions.current.onLoginEnded();
      return;
    }
    setLoaded(({ credit }) => ({ state: 'failed', credit, failure }));
  }, [api]);

  return useMemo(() => ({ ...loaded, read }), [loaded, read]);
}
