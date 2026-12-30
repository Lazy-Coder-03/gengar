import { useCallback, useEffect, useRef, useState } from 'react';
import { useReadAtEachLook } from './loaded-chats.ts';
import type { AllMemories, MemoriesApi } from './memories-types.ts';

export type MemoriesRead = {
  all?: AllMemories & { readAt: string }; // stays when a later read fails
  problem?: 'failed' | 'login-ended'; // of the last read
  isTrying?: boolean; // a read that the owner asked for has no answer yet
};

/** All current memories, read on arrival and at each look at the page. */
export function useMemories(api: MemoriesApi, onLoginEnded: () => void) {
  const [memories, setMemories] = useState<MemoriesRead>({});
  const newestRead = useRef(0);
  // Kept apart from read, so that a new callback does not start a new read.
  const loginEndedRef = useRef(onLoginEnded);
  useEffect(() => {
    loginEndedRef.current = onLoginEnded;
  });

  const read = useCallback(async () => {
    newestRead.current += 1;
    const thisRead = newestRead.current;
    const answer = await api.readMemories();
    // The page was left, or a later read has started and this answer may be older than its own.
    if (thisRead !== newestRead.current) return;

    if (answer.ok) {
      setMemories({ all: { ...answer.value, readAt: new Date().toISOString() } });
      return;
    }
    const isLoginEnded = answer.failure.kind === 'login-ended';
    if (isLoginEnded) loginEndedRef.current();
    setMemories(({ all }) => ({ all, problem: isLoginEnded ? 'login-ended' : 'failed' }));
  }, [api]);

  useEffect(() => {
    void read();
    return () => {
      newestRead.current += 1;
    };
  }, [read]);

  useReadAtEachLook(read);

  /** The notice goes while a try is under way, so that a second failure is told anew. */
  function retry() {
    setMemories(({ all }) => ({ all, isTrying: true }));
    void read();
  }

  return { ...memories, retry };
}
