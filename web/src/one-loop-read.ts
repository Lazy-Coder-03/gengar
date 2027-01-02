import { useCallback, useEffect, useRef, useState } from 'react';
import { useReadAtEachLook } from './loaded-chats.ts';
import type { Loop, LoopsApi, RunsList } from './loops-types.ts';
import type { Answer, Failure } from './types.ts';

// The server's own sentence.
const GONE_SENTENCE = 'This loop does not exist.';
const MILLISECONDS_BETWEEN_READS = 60_000;
const MILLISECONDS_BETWEEN_READS_WHILE_IT_CHANGES = 5_000;
// The server looks for loops that are due every 15 seconds. One that has not started after four such
// looks waits for something longer, such as the run of another loop.
const MILLISECONDS_UNTIL_IT_IS_DUE_FOR_LONG = 60_000;

type LoopRead = {
  loop?: Loop; // stays when a later read fails
  problem?: 'failed' | 'gone' | 'login-ended'; // of the last read of the loop
  runs?: RunsList; // stays when a later read fails
  runsProblem?: 'failed' | 'login-ended';
};

/**
 * One loop and its runs: read on arrival, at each look, and once a minute while the page is in front,
 * or every 5 seconds while it runs and in the first minute that it is due. After the page was left an answer changes nothing.
 */
export function useOneLoop(
  api: LoopsApi,
  loopId: string,
  hasLoginEnded: boolean,
  onLoginEnded: () => void,
  keptRuns?: RunsList, // from before a run of this loop was opened
) {
  const [read, setRead] = useState<LoopRead>({ runs: keptRuns });
  const newestRead = useRef(0);
  const readsUnderWay = useRef(0);
  // Kept apart from the reads, so that a new callback does not start a new one.
  const loginEndedRef = useRef(onLoginEnded);
  useEffect(() => {
    loginEndedRef.current = onLoginEnded;
  });

  const readBoth = useCallback(async () => {
    newestRead.current += 1;
    const thisRead = newestRead.current;
    readsUnderWay.current += 1;
    const [loop, runs] = await Promise.all([api.readLoop(loopId), api.readRuns(loopId)]);
    readsUnderWay.current -= 1;
    // The page was left, or a later read has started and this answer may be older than its own.
    if (thisRead !== newestRead.current) return;
    if (isLoginEnded(loop) || isLoginEnded(runs)) loginEndedRef.current();
    setRead((before) => readAfter(before, loop, runs));
  }, [api, loopId]);

  useEffect(() => {
    void readBoth();
    return () => {
      newestRead.current += 1;
    };
  }, [readBoth]);

  useReadAtEachLook(readBoth);

  const { loop, problem, runsProblem } = read;
  // Until the login is back every read is refused, and the next look at the page finds that out.
  const isOver =
    hasLoginEnded ||
    problem === 'gone' ||
    problem === 'login-ended' ||
    runsProblem === 'login-ended';
  const startsSoon = useStartsSoon(loop?.state === 'due');
  const wait =
    loop?.state === 'running' || startsSoon
      ? MILLISECONDS_BETWEEN_READS_WHILE_IT_CHANGES
      : MILLISECONDS_BETWEEN_READS;
  useEffect(() => {
    if (isOver) return;
    const timer = setInterval(() => {
      // A read that is slower than the wait is not thrown away for a new one.
      if (document.visibilityState !== 'visible' || readsUnderWay.current > 0) return;
      void readBoth();
    }, wait);
    return () => clearInterval(timer);
  }, [isOver, wait, readBoth]);

  /** The failures go while a try is under way. */
  function retry() {
    setRead((before) => ({ ...before, problem: undefined, runsProblem: undefined }));
    void readBoth();
  }

  /** As the answer to a press has it. The new read drops an older one that is still under way. */
  function noteChanged(changed: Loop) {
    setRead((before) => ({ ...before, loop: changed, problem: undefined }));
    void readBoth();
  }

  const older = useOlderRuns(api, loopId, read.runs, setRead, loginEndedRef);
  return { ...read, retry, noteChanged, readAgain: readBoth, ...older };
}

/** Whether the run of a loop that is due can be expected to start from one moment to the next. */
function useStartsSoon(isDue: boolean): boolean {
  const [isDueForLong, setIsDueForLong] = useState(false);
  useEffect(() => {
    if (!isDue) return;
    const timer = setTimeout(() => setIsDueForLong(true), MILLISECONDS_UNTIL_IT_IS_DUE_FOR_LONG);
    return () => {
      clearTimeout(timer);
      setIsDueForLong(false);
    };
  }, [isDue]);
  return isDue && !isDueForLong;
}

/** The runs before the last one that is shown, asked for by a press. */
function useOlderRuns(
  api: LoopsApi,
  loopId: string,
  runs: RunsList | undefined,
  setRead: (change: (before: LoopRead) => LoopRead) => void,
  loginEndedRef: { current: () => void },
) {
  const [isReadingMore, setIsReadingMore] = useState(false);
  const [hasFailedToReadMore, setHasFailedToReadMore] = useState(false);
  const isUnderWay = useRef(false);

  async function readMore() {
    const last = runs?.runs.at(-1);
    if (!last || isUnderWay.current) return;
    isUnderWay.current = true;
    setIsReadingMore(true);
    setHasFailedToReadMore(false);
    const answer = await api.readRuns(loopId, last.id);
    isUnderWay.current = false;
    setIsReadingMore(false);
    if (!answer.ok) {
      if (isLoginEnded(answer)) loginEndedRef.current();
      setHasFailedToReadMore(true);
      return;
    }
    const { runs: older, hasMore } = answer.value;
    setRead((before) => {
      if (!before.runs) return before;
      return { ...before, runs: { runs: [...before.runs.runs, ...older], hasMore } };
    });
  }

  return { isReadingMore, hasFailedToReadMore, readMore };
}

function readAfter(before: LoopRead, loop: Answer<Loop>, runs: Answer<RunsList>): LoopRead {
  if (!loop.ok && isLoopGone(loop.failure)) return { problem: 'gone' };
  return {
    loop: loop.ok ? loop.value : before.loop,
    problem: loop.ok ? undefined : problemOf(loop.failure),
    runs: runs.ok ? withOlder(runs.value, before.runs) : before.runs,
    runsProblem: runs.ok ? undefined : problemOf(runs.failure),
  };
}

/** The newest runs, and behind them the older ones that were asked for before. */
function withOlder(newest: RunsList, before: RunsList | undefined): RunsList {
  const lastId = newest.runs.at(-1)?.id;
  const place = before?.runs.findIndex(({ id }) => id === lastId) ?? -1;
  if (!before || place === -1 || place === before.runs.length - 1) return newest;
  return { runs: [...newest.runs, ...before.runs.slice(place + 1)], hasMore: before.hasMore };
}

function problemOf(failure: Failure): 'failed' | 'login-ended' {
  return failure.kind === 'login-ended' ? 'login-ended' : 'failed';
}

function isLoginEnded(answer: Answer<unknown>): boolean {
  return !answer.ok && answer.failure.kind === 'login-ended';
}

/** A 404 with any other sentence comes from something in front of the server and proves nothing. */
function isLoopGone(failure: Failure): boolean {
  if (failure.kind !== 'refused') return false;
  return failure.status === 404 && failure.sentence === GONE_SENTENCE;
}
