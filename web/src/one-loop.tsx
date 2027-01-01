import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertMark } from './alert-mark.tsx';
import { LoadFailure, SkeletonRows } from './chat-list-rows.tsx';
import { useDroppedFiles } from './dropped-files.ts';
import { LoginEndedLine } from './login-ended-line.tsx';
import { LoopRunsList } from './loop-runs-list.tsx';
import type { Loop, LoopsApi } from './loops-types.ts';
import { MemoryText } from './memory-text.tsx';
import { modelName } from './model-choice.ts';
import { useOneLoop } from './one-loop-read.ts';
import type { StatusLineWords } from './one-memory.tsx';
import { useRestAfterMove } from './use-rest-after-move.ts';
// The page has the build of one memory, in what scrolls on the memories page.
import './memories-page.css';
import './one-memory.css';
import './one-loop.css';

// As long as the skeletons take to show.
const SLOW_LOAD_MILLISECONDS = 300;
const LOADING_WORDS = 'Loading the loop';

type OneLoopProps = StatusLineWords & {
  // Another loop gets a key of its own, so that nothing of this one is left.
  loopId: string;
  api: LoopsApi;
  // While the page loads anew for a login, no failure is told.
  isReloading: boolean;
  hasLoginEnded: boolean;
  onLoginEnded(): void;
  onOpenLoops(): void;
  onOpenRun(runId: string): void;
};

/** What stands under the bar at the address of one loop. */
export function OneLoop(props: OneLoopProps) {
  const { loopId, isReloading, hasLoginEnded, say, takeBack } = props;
  const read = useOneLoop(props.api, loopId, hasLoginEnded, props.onLoginEnded);
  const { loop, problem, runs, runsProblem } = read;
  const allRef = useRef<HTMLButtonElement>(null);
  const runsHeadingRef = useRef<HTMLHeadingElement>(null);
  const regionRef = useRef<HTMLDivElement>(null);
  // Nothing here takes a file, and without this the browser would open a dropped one.
  useDroppedFiles(undefined);
  useTellWhenWaitingBegins(loop, { say, takeBack });
  const refusePressTooSoon = useRestAfterMove(regionRef);

  const isLoginEnded = hasLoginEnded || problem === 'login-ended' || runsProblem === 'login-ended';

  // A read can take away the button that had the focus.
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked at as what is shown changes
  useEffect(() => {
    if (document.activeElement !== document.body) return;
    regionRef.current?.focus({ preventScroll: true, focusVisible: false });
  }, [loop?.state, runsProblem, isLoginEnded]);

  function tryAgain() {
    // Try again leaves while the loop loads, and would take the focus with it.
    allRef.current?.focus({ preventScroll: true });
    read.retry();
  }

  function tryRunsAgain() {
    runsHeadingRef.current?.focus({ preventScroll: true });
    read.retry();
  }

  function whyNotShown() {
    const isLoginEnded = hasLoginEnded || problem === 'login-ended';
    if (problem === 'gone') return <p role="alert">This loop is gone.</p>;
    if (isReloading || (problem === undefined && !isLoginEnded)) {
      return <Loading say={say} takeBack={takeBack} />;
    }
    if (isLoginEnded) return <LoginEndedLine />;
    return <LoadFailure sentence="This loop did not load." onRetry={tryAgain} />;
  }

  function runsOf(loop: Loop) {
    if (!runs) {
      if (isReloading || runsProblem === undefined) return <SkeletonRows />;
      // The line over the loop says that the login has ended.
      if (runsProblem === 'login-ended') return null;
      return <LoadFailure sentence="The runs did not load." onRetry={tryRunsAgain} />;
    }
    if (runs.runs.length === 0) return <p className="one-memory-muted">No run yet.</p>;
    return (
      <LoopRunsList
        loopId={loop.id}
        runs={runs}
        isReadingMore={read.isReadingMore}
        hasFailedToReadMore={read.hasFailedToReadMore}
        onReadMore={read.readMore}
        onOpen={props.onOpenRun}
      />
    );
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for the fields of a form
    <div
      ref={regionRef}
      className="memories-page"
      role="group"
      aria-label="Loop"
      tabIndex={-1}
      onClickCapture={refusePressTooSoon}
    >
      <div className="one-memory one-loop">
        <button ref={allRef} type="button" className="one-memory-all" onClick={props.onOpenLoops}>
          All loops
        </button>
        {loop ? (
          <>
            {isLoginEnded && !isReloading && <LoginEndedLine />}
            <LoadedLoop loop={loop} onOpenRun={props.onOpenRun} />
            <h2 ref={runsHeadingRef} className="one-memory-heading" tabIndex={-1}>
              Runs
            </h2>
            {runsOf(loop)}
          </>
        ) : (
          whyNotShown()
        )}
      </div>
    </div>
  );
}

/** Grey blocks, and words for the status line once a load is no quick one. */
function Loading({ say, takeBack }: StatusLineWords) {
  useEffect(() => {
    const timer = setTimeout(() => say(LOADING_WORDS), SLOW_LOAD_MILLISECONDS);
    return () => {
      clearTimeout(timer);
      takeBack(LOADING_WORDS);
    };
  }, [say, takeBack]);
  return <SkeletonRows />;
}

/** A state that changes by itself is not told, but for a command that begins to wait. */
function useTellWhenWaitingBegins(loop: Loop | undefined, { say, takeBack }: StatusLineWords) {
  const seenState = useRef(loop?.state);
  const said = useRef('');
  useEffect(() => {
    const before = seenState.current;
    seenState.current = loop?.state;
    if (!loop || before === undefined) return;
    if (loop.state !== 'waiting') {
      // Else the words stay, and the same ones for the next command would not be heard.
      if (before === 'waiting') takeBack(said.current);
      return;
    }
    if (before === 'waiting') return;
    said.current = loop.stateLine;
    say(loop.stateLine);
  }, [loop, say, takeBack]);
  useEffect(() => () => takeBack(said.current), [takeBack]);
}

type LoadedLoopProps = { loop: Loop; onOpenRun(runId: string): void };

/** From the name to the task. */
function LoadedLoop({ loop, onOpenRun }: LoadedLoopProps) {
  const { saidLast } = loop;
  // A deleted or ended loop has no Resume, though it keeps why it was paused.
  const isOver = loop.state === 'deleted' || loop.state === 'ended';
  // Until a save of the form or a chat has confirmed the words.
  const isWarned = !isOver && loop.pauseReason === 'other_text' && loop.madeBesideOtherText;
  return (
    <>
      <h2 className="one-memory-text">
        <MemoryText text={loop.name} />
      </h2>
      <State loop={loop} onOpenRun={onOpenRun} />
      {saidLast && (
        <>
          <h2 className="one-memory-heading">What it said last</h2>
          <p className="one-memory-muted">{saidLast.timeLine}</p>
          <p>
            <MemoryText text={saidLast.words} />
          </p>
          <button
            type="button"
            className="one-memory-all"
            onClick={() => onOpenRun(saidLast.runId)}
          >
            Read it
          </button>
        </>
      )}
      <dl className="one-memory-facts one-loop-facts">
        <Fact name="When">{loop.whenLine}</Fact>
        <Fact name="Model">{modelName(loop.model)}</Fact>
        <Fact name="This month">{loop.monthLine}</Fact>
        <Fact name="In all">{loop.totalLine}</Fact>
        <Fact name="Last day">{loop.lastDayLine}</Fact>
      </dl>
      <h2 className="one-memory-heading">Task</h2>
      {isWarned && (
        <p className="one-loop-warning">
          This task was set beside text that is not yours. Read it before you press Resume.
        </p>
      )}
      <Task text={loop.task} isWarned={isWarned} />
    </>
  );
}

/** The state in words, and under it the way to the run that waits or runs. */
function State({ loop, onOpenRun }: LoadedLoopProps) {
  const { state, stateLine, pausedLine, waitingRunId, runningRunId } = loop;
  const hasFailed = state === 'paused' && loop.pauseReason === 'failures';
  let runId: string | null = null;
  let runWords = '';
  let runButtonClass = '';
  if (state === 'waiting') {
    runId = waitingRunId;
    runWords = 'Show command';
    runButtonClass = 'one-loop-show-command';
  }
  if (state === 'running') {
    runId = runningRunId;
    runWords = 'Show run';
    runButtonClass = 'one-memory-all';
  }
  return (
    <div className="one-loop-state">
      {state === 'waiting' || hasFailed ? (
        <p className="one-loop-danger">
          <AlertMark />
          <span>{stateLine}</span>
        </p>
      ) : (
        <p>{stateLine}</p>
      )}
      {pausedLine !== null && <p>{pausedLine}</p>}
      {/* One button for both, so that it keeps the focus as a command begins to wait. */}
      {runId !== null && (
        <button type="button" className={runButtonClass} onClick={() => onOpenRun(runId)}>
          {runWords}
        </button>
      )}
    </div>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="one-memory-fact">
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** Six lines of the task until it is asked for whole. With the warning over it, it is whole. */
function Task({ text, isWarned }: { text: string; isWarned: boolean }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [isAskedWhole, setIsAskedWhole] = useState(false);
  const [isCut, setIsCut] = useState(false);
  const isWhole = isWarned || isAskedWhole;

  // How many lines the text takes depends on the width and on the size of the letters.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another text is measured anew
  useLayoutEffect(() => {
    const words = boxRef.current?.querySelector('.memory-text');
    if (!words || isWhole) return;
    const measure = () => setIsCut(words.scrollHeight > words.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(words);
    return () => observer.disconnect();
  }, [text, isWhole]);

  function showAll() {
    // The button goes, and would take the focus with it.
    boxRef.current?.focus({ preventScroll: true });
    setIsAskedWhole(true);
  }

  return (
    <>
      <div ref={boxRef} className="one-loop-task" data-whole={isWhole} tabIndex={-1}>
        <MemoryText text={text} />
      </div>
      {!isWhole && isCut && (
        <button type="button" className="one-memory-all" onClick={showAll}>
          Show all of it
        </button>
      )}
    </>
  );
}
