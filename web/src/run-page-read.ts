import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LoopsPlace } from './chat-address.ts';
import { useReadAtEachLook } from './loaded-chats.ts';
import type { LoopsApi, Run } from './loops-types.ts';
import type { Failure } from './types.ts';

// The server's own sentences.
const GONE_SENTENCES = ['This run does not exist.', 'This loop does not exist.'];

type RunRead = {
  loopName?: string;
  run?: Run; // stays when a later read fails
  problem?: 'failed' | 'gone' | 'login-ended'; // of the last read
};

/**
 * The run that the address names, read on arrival and at each look, and the name of its loop. An
 * answer for a run that was left changes nothing and tells nobody.
 */
export function useRun(api: LoopsApi, place: LoopsPlace | undefined, onLoginEnded: () => void) {
  const { loopId, runId } = place ?? {};
  const key = runId === undefined ? undefined : `${loopId}/${runId}`;
  const [kept, setKept] = useState<{ key: string | undefined; read: RunRead }>({ key, read: {} });
  // Changed while rendering, so that no run is ever drawn under the address of another.
  if (kept.key !== key) setKept({ key, read: {} });
  const { loopName, run, problem } = kept.key === key ? kept.read : {};
  const hasName = loopName !== undefined;
  const newestRead = useRef(0);
  const shownKey = useRef(key);
  // Before any part of the page can read for the run it shows.
  useLayoutEffect(() => {
    shownKey.current = key;
  }, [key]);
  // Kept apart from the reads, so that a new callback does not start a new one.
  const loginEndedRef = useRef(onLoginEnded);
  useEffect(() => {
    loginEndedRef.current = onLoginEnded;
  });

  const change = useCallback(
    (changes: RunRead) => {
      setKept((before) =>
        before.key === key ? { key, read: { ...before.read, ...changes } } : before,
      );
    },
    [key],
  );

  const readRun = useCallback(async () => {
    if (loopId === undefined || runId === undefined) return;
    // A late read for a run that was left would make that of the shown one count for nothing.
    if (shownKey.current !== key) return;
    newestRead.current += 1;
    const thisRead = newestRead.current;
    const answer = await api.readRun(loopId, runId);
    // The run was left, or a later read has started and this answer may be older than its own.
    if (thisRead !== newestRead.current) return;
    if (answer.ok) {
      change({ run: answer.value, problem: undefined });
      return;
    }
    if (isRunGone(answer.failure)) {
      change({ run: undefined, problem: 'gone' });
      return;
    }
    const isLoginEnded = answer.failure.kind === 'login-ended';
    if (isLoginEnded) loginEndedRef.current();
    change({ problem: isLoginEnded ? 'login-ended' : 'failed' });
  }, [api, loopId, runId, key, change]);

  // The run can be read without the name, so a failure here is no failure of the page.
  const readName = useCallback(async () => {
    if (loopId === undefined || runId === undefined) return;
    const answer = await api.readLoop(loopId);
    if (answer.ok) change({ loopName: answer.value.name });
  }, [api, loopId, runId, change]);

  useEffect(() => {
    void readRun();
    void readName();
    return () => {
      newestRead.current += 1;
    };
  }, [readRun, readName]);

  const readAnew = useCallback(() => {
    void readRun();
    if (!hasName) void readName();
  }, [readRun, readName, hasName]);
  useReadAtEachLook(readAnew);

  /** The failure goes while a try is under way. */
  function retry() {
    change({ problem: undefined });
    readAnew();
  }

  return { loopName, run, problem, retry, readAgain: readRun };
}

/** A 404 with any other sentence comes from something in front of the server and proves nothing. */
function isRunGone(failure: Failure): boolean {
  if (failure.kind !== 'refused') return false;
  return failure.status === 404 && GONE_SENTENCES.includes(failure.sentence);
}
