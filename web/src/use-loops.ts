import { useCallback, useEffect, useRef, useState } from 'react';
import type { LoopsPlace } from './chat-address.ts';
import { useReadAtEachLook } from './loaded-chats.ts';
import type { LoopRow, LoopsApi, LoopsList } from './loops-types.ts';
import { useWaitBetweenReads } from './use-loops-wait.ts';

export type LoopsRead = {
  list?: LoopsList; // stays when a later read fails
  problem?: 'failed' | 'login-ended'; // of the last read
};

/**
 * All loops, read as the app starts, at each look at it, at each step to an address of theirs, and
 * once a minute while it is in front, or more often while a loop in sight runs or is about to. `place`
 * is a new object at each such step.
 */
export function useLoops(api: LoopsApi, place: LoopsPlace | undefined, onLoginEnded: () => void) {
  const [loops, setLoops] = useState<LoopsRead>({});
  const newestRead = useRef(0);
  const readsUnderWay = useRef(0);
  const placeRef = useRef(place);
  // Kept apart from read, so that a new callback does not start a new read.
  const loginEndedRef = useRef(onLoginEnded);
  useEffect(() => {
    loginEndedRef.current = onLoginEnded;
  });

  const readAndTell = useCallback(
    async (tellLoginEnded?: () => void) => {
      newestRead.current += 1;
      const thisRead = newestRead.current;
      readsUnderWay.current += 1;
      const answer = await api.readLoops();
      readsUnderWay.current -= 1;
      // The app is gone, or a later read has started and this answer may be older than its own.
      if (thisRead !== newestRead.current) return;

      if (answer.ok) {
        setLoops({ list: answer.value });
        return;
      }
      const isLoginEnded = answer.failure.kind === 'login-ended';
      if (isLoginEnded) tellLoginEnded?.();
      setLoops((before) => ({ ...before, problem: isLoginEnded ? 'login-ended' : 'failed' }));
    },
    [api],
  );
  const read = useCallback(() => readAndTell(() => loginEndedRef.current()), [readAndTell]);

  useEffect(() => {
    void read();
    return () => {
      newestRead.current += 1;
    };
  }, [read]);

  useReadAtEachLook(read);

  // One can have been made in a chat since the last look. A start at their page has its own read.
  useEffect(() => {
    const hasArrived = place !== undefined && place !== placeRef.current;
    placeRef.current = place;
    if (hasArrived) void read();
  }, [place, read]);

  const wait = useWaitBetweenReads(loopsInSight(loops.list, place));
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible' || readsUnderWay.current > 0) return;
      // The owner has asked for nothing, so an ended login waits for the next look.
      void readAndTell();
    }, wait);
    return () => clearInterval(timer);
  }, [wait, readAndTell]);

  /** The notice goes while a try is under way, so that a second failure is told anew. */
  function retry() {
    setLoops((before) => ({ ...before, problem: undefined }));
    void read();
  }

  return { ...loops, retry, readAgain: read };
}

/** The list shows every loop. The page of one loop and of its run show that one alone. */
function loopsInSight(list: LoopsList | undefined, place: LoopsPlace | undefined): LoopRow[] {
  if (list === undefined || place === undefined) return [];
  return list.loops.filter(({ id }) => (place.loopId ?? id) === id);
}
