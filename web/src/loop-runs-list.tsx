import { type MouseEvent, useLayoutEffect, useRef } from 'react';
import { AlertMark } from './alert-mark.tsx';
import type { RunRow, RunsList } from './loops-types.ts';
import { MemoryText } from './memory-text.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import './loop-runs-list.css';

type LoopRunsListProps = {
  loopId: string;
  runs: RunsList;
  isReadingMore: boolean;
  hasFailedToReadMore: boolean;
  onReadMore(): void;
  onOpen(runId: string): void;
};

/** The runs of a loop, newest first, each a link with a row of its own. */
export function LoopRunsList(props: LoopRunsListProps) {
  const { loopId, runs, isReadingMore, hasFailedToReadMore, onReadMore, onOpen } = props;
  const refusePressTooSoon = useRestAfterRowsChange(runs.runs.length);
  const { listRef, noteMorePressed } = useFocusAfterOlderRuns(runs);

  function open(event: MouseEvent, runId: string) {
    // These ask the browser itself for a new tab or window.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (!refusePressTooSoon()) onOpen(runId);
  }

  function readMore() {
    noteMorePressed();
    onReadMore();
  }

  return (
    <>
      <ul ref={listRef} className="loop-runs-list">
        {runs.runs.map((run) => (
          <li key={run.id}>
            <Row loopId={loopId} run={run} onOpen={(event) => open(event, run.id)} />
          </li>
        ))}
      </ul>
      {hasFailedToReadMore && (
        <p className="loop-runs-list-failure" role="alert">
          <AlertMark />
          <span>The older runs did not load.</span>
        </p>
      )}
      {runs.hasMore && (
        // Not `disabled` while it reads, which would take the focus from it.
        <button
          type="button"
          className="quiet-button loop-runs-list-more"
          aria-disabled={isReadingMore || undefined}
          onClick={readMore}
        >
          {isReadingMore ? 'Loading' : 'Show 100 more'}
        </button>
      )}
    </>
  );
}

type RowProps = { loopId: string; run: RunRow; onOpen(event: MouseEvent): void };

function Row({ loopId, run, onOpen }: RowProps) {
  const { id, timeLine, costLine, resultLine } = run;
  const timeId = `loop-run-${id}-time`;
  const costId = `loop-run-${id}-cost`;
  const resultId = `loop-run-${id}-result`;
  const isWaiting = run.state === 'waiting';
  return (
    <a
      className="loop-runs-list-link"
      href={`/loops/${loopId}/${id}`}
      aria-labelledby={timeId}
      aria-describedby={costLine === null ? resultId : `${costId} ${resultId}`}
      onClick={onOpen}
    >
      <span className="loop-runs-list-first">
        <span id={timeId}>{timeLine}</span>
        {costLine !== null && <span id={costId}>{costLine}</span>}
      </span>
      <span
        id={resultId}
        className="loop-runs-list-result"
        data-is-waiting={isWaiting || undefined}
      >
        {isWaiting && <AlertMark />}
        {/* Of a run that said something, these are the agent's words. */}
        <MemoryText text={resultLine} />
      </span>
    </a>
  );
}

/** Rows that come or go move what a finger was about to press, so for a moment no row answers. */
function useRestAfterRowsChange(count: number) {
  const drawnCount = useRef(count);
  const changedAt = useRef(Number.NEGATIVE_INFINITY);

  useLayoutEffect(() => {
    if (drawnCount.current === count) return;
    drawnCount.current = count;
    changedAt.current = performance.now();
  }, [count]);

  return () => isPressTooSoonAfter(changedAt.current);
}

/** After the last older runs came, Show 100 more is gone, and the first of them gets its focus. */
function useFocusAfterOlderRuns({ runs, hasMore }: RunsList) {
  const listRef = useRef<HTMLUListElement>(null);
  // Of the run that was the last one at the press. A run can be new at the top before the answer.
  const lastIdAtPress = useRef<string>(undefined);

  useLayoutEffect(() => {
    const place = runs.findIndex(({ id }) => id === lastIdAtPress.current);
    // While it is the last one, the older runs are not there yet.
    if (place === -1 || place === runs.length - 1) return;
    lastIdAtPress.current = undefined;
    if (hasMore || document.activeElement !== document.body) return;
    listRef.current?.querySelectorAll('a')[place + 1]?.focus();
  }, [runs, hasMore]);

  function noteMorePressed() {
    lastIdAtPress.current = runs.at(-1)?.id;
  }

  return { listRef, noteMorePressed };
}
