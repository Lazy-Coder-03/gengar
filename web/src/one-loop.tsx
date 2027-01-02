import {
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AlertMark } from './alert-mark.tsx';
import type { FormStep, LoopsPlace, RemindersPlace } from './chat-address.ts';
import { LoadFailure, SkeletonRows } from './chat-list-rows.tsx';
import { useDroppedFiles } from './dropped-files.ts';
import { LoginEndedLine } from './login-ended-line.tsx';
import { LoopForm } from './loop-form.tsx';
import { hasEnded } from './loop-form-fields.ts';
import { LoopRunsList } from './loop-runs-list.tsx';
import type { Loop, LoopsApi, RunRow } from './loops-types.ts';
import { MemoryText } from './memory-text.tsx';
import { modelName } from './model-choice.ts';
import {
  ActsUnderTask,
  Failure,
  type LoopActs,
  StopButton,
  useLoopActs,
} from './one-loop-acts.tsx';
import { useLoopEdit } from './one-loop-edit.tsx';
import { useOneLoop } from './one-loop-read.ts';
import {
  type LoopVisit,
  notePress,
  useBringBack,
  useKeepPage,
  useKeptVisit,
} from './one-loop-visit.ts';
import type { StatusLineWords } from './one-memory.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import { useSayInSight } from './reminders-page-say-in-sight.ts';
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
  // A new object at each step of the browser's history. Out of sight that of the page on show.
  place: LoopsPlace | RemindersPlace;
  // Else the page is there alone for its form, which a step to another place has laid aside.
  isInSight: boolean;
  api: LoopsApi;
  // While the page loads anew for a login, no failure is told.
  isReloading: boolean;
  hasLoginEnded: boolean;
  // Outlives this page, for the way back from a run.
  visit: RefObject<LoopVisit | undefined>;
  /** While the form is open, also laid aside, a new login would drop what was typed. */
  noteForm(isOpen: boolean, loopId: string): void;
  formStep: FormStep;
  onLoginEnded(): void;
  onOpenLoops(): void;
  onOpenRun(runId: string): void;
};

/** What stands under the bar at the address of one loop. */
export function OneLoop(props: OneLoopProps) {
  const { loopId, isInSight, isReloading, hasLoginEnded, takeBack } = props;
  const say = useSayInSight(isInSight, props);
  const regionRef = useRef<HTMLDivElement>(null);
  const wayBack = { loopId, visit: props.visit, regionRef };
  const leftVisit = useKeptVisit(wayBack, isInSight);
  const read = useOneLoop(
    props.api,
    loopId,
    isInSight,
    hasLoginEnded,
    props.onLoginEnded,
    leftVisit?.runs,
  );
  const { loop, problem, runs, runsProblem } = read;
  const acts = useLoopActs({
    loopId,
    isInSight,
    api: props.api,
    loop,
    say,
    takeBack,
    onLoginEnded: props.onLoginEnded,
    noteChanged: read.noteChanged,
    readAgain: read.readAgain,
    onDeleted: showStateLine,
  });
  const edit = useLoopEdit({
    loopId,
    place: props.place,
    loop,
    isGone: problem === 'gone',
    regionRef,
    say,
    takeBack,
    noteForm: props.noteForm,
    formStep: props.formStep,
    noteChanged: read.noteChanged,
    readAgain: read.readAgain,
  });
  const [isTaskAskedWhole, setIsTaskAskedWhole] = useState(leftVisit?.isTaskWhole === true);
  useKeepPage(wayBack, isInSight ? runs : undefined, isTaskAskedWhole);
  useBringBack(wayBack, leftVisit, loop !== undefined && runs !== undefined);
  const allRef = useRef<HTMLButtonElement>(null);
  const runsHeadingRef = useRef<HTMLHeadingElement>(null);
  // Nothing here takes a file, and without this the browser would open a dropped one.
  useDroppedFiles(undefined);
  useTellWhenWaitingBegins(loop, { say, takeBack });
  const refusePressTooSoon = useRestAfterMove(regionRef);
  const jumpedAt = useRef(Number.NEGATIVE_INFINITY);

  const isLoginEnded = hasLoginEnded || problem === 'login-ended' || runsProblem === 'login-ended';

  // A read can take away the button that had the focus, and a tap on a notification of this loop hides
  // the form with its field, from which a browser takes the focus only a frame later.
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked at as what is shown changes
  useEffect(() => {
    const { activeElement } = document;
    if (activeElement !== document.body && !activeElement?.closest('[hidden]')) return;
    regionRef.current?.focus({ preventScroll: true, focusVisible: false });
  }, [loop?.state, runsProblem, isLoginEnded, props.place]);

  function tryAgain() {
    // Try again leaves while the loop loads, and would take the focus with it. On the way back from a
    // run its row takes it from what scrolls.
    if (leftVisit?.leftRunId === undefined) allRef.current?.focus({ preventScroll: true });
    else regionRef.current?.focus({ preventScroll: true, focusVisible: false });
    read.retry();
  }

  /** After Delete the state line alone tells what became of the loop, and until when. */
  function showStateLine() {
    const region = regionRef.current;
    const line = region?.querySelector('.one-loop-state > p');
    if (!region || !line) return;
    const seen = region.getBoundingClientRect();
    const { top, bottom } = line.getBoundingClientRect();
    if (top >= seen.top && bottom <= seen.bottom) return;
    region.scrollTop = 0;
    jumpedAt.current = performance.now();
  }

  function refusePressAfterMoveOrJump(event: MouseEvent) {
    // The form itself holds its buttons back, and knows what moves them.
    if (edit.isInSight) return;
    // A jump to the top brings other buttons under the finger, though each keeps its place in the
    // contents of the page, which is what the rest after a move counts.
    if (isPressTooSoonAfter(jumpedAt.current)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    refusePressTooSoon(event);
  }

  function tryRunsAgain() {
    runsHeadingRef.current?.focus({ preventScroll: true });
    read.retry();
  }

  function openRun(runId: string) {
    notePress(wayBack, runId);
    props.onOpenRun(runId);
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
        onOpen={openRun}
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
      hidden={!isInSight}
      onClickCapture={refusePressAfterMoveOrJump}
    >
      {edit.form && (
        <div className="all-memories" hidden={!edit.isInSight}>
          <LoopForm
            loop={edit.form.loop}
            loopNow={loop}
            onTouched={edit.noteTouched}
            api={props.api}
            hasLoginEnded={isLoginEnded}
            readAgain={read.readAgain}
            onSaved={edit.showSaved}
            onSavedAfterLeaving={edit.noteSavedLate}
            onFailedAfterLeaving={edit.noteFailedLate}
            onCancel={edit.cancel}
          />
        </div>
      )}
      {isInSight && !edit.isInSight && (
        <div className="one-memory one-loop">
          <button ref={allRef} type="button" className="one-memory-all" onClick={props.onOpenLoops}>
            All loops
          </button>
          {loop ? (
            <>
              {isLoginEnded && !isReloading && <LoginEndedLine />}
              <LoadedLoop
                loop={loop}
                lastRun={runs?.runs.find(({ state }) => state === 'ended')}
                acts={acts}
                onOpenRun={openRun}
                isTaskAskedWhole={isTaskAskedWhole}
                onShowAllOfTask={() => setIsTaskAskedWhole(true)}
              />
              <ActsUnderTask loop={loop} acts={acts} edit={edit} />
              <h2 ref={runsHeadingRef} className="one-memory-heading" tabIndex={-1}>
                Runs
              </h2>
              {runsOf(loop)}
            </>
          ) : (
            whyNotShown()
          )}
        </div>
      )}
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

type StateProps = { loop: Loop; acts: LoopActs; onOpenRun(runId: string): void };

type LoadedLoopProps = StateProps & {
  lastRun: RunRow | undefined; // the newest that has ended, once the runs are read
  isTaskAskedWhole: boolean;
  onShowAllOfTask(): void;
};

/** From the name to the task. */
function LoadedLoop(props: LoadedLoopProps) {
  const { loop, lastRun, acts, onOpenRun } = props;
  const { saidLast } = loop;
  // What a run said stands under the state, and one with nothing to say needs no look.
  const isLastRunNamed = lastRun && lastRun.result !== 'said' && lastRun.result !== 'nothing';
  // Until a save of the form or a chat has confirmed the words.
  // One that has ended has no Resume, though it keeps why it was paused.
  const isWarned = !hasEnded(loop) && loop.pauseReason === 'other_text' && loop.madeBesideOtherText;
  return (
    <>
      <h2 className="one-memory-text">
        <MemoryText text={loop.name} />
      </h2>
      <State loop={loop} acts={acts} onOpenRun={onOpenRun} />
      {isLastRunNamed && (
        <>
          <h2 className="one-memory-heading">Last run</h2>
          <p className="one-memory-muted">{lastRun.timeLine}</p>
          <p>{lastRun.resultLine}</p>
          <button type="button" className="one-memory-all" onClick={() => onOpenRun(lastRun.id)}>
            Read the run
          </button>
        </>
      )}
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
      <Task
        text={loop.task}
        isWarned={isWarned}
        isAskedWhole={props.isTaskAskedWhole}
        onShowAll={props.onShowAllOfTask}
      />
    </>
  );
}

/** The state in words, and under it the way to the run that waits or runs. */
function State({ loop, acts, onOpenRun }: StateProps) {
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
      <div className="one-loop-run-buttons">
        {state === 'running' && <StopButton loop={loop} acts={acts} />}
        {/* One button for both, so that it keeps the focus as a command begins to wait. */}
        {runId !== null && (
          <button type="button" className={runButtonClass} onClick={() => onOpenRun(runId)}>
            {runWords}
          </button>
        )}
      </div>
      <Failure acts={acts} of={['stop']} />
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

type TaskProps = { text: string; isWarned: boolean; isAskedWhole: boolean; onShowAll(): void };

/** Six lines of the task until it is asked for whole. With the warning over it, it is whole. */
function Task({ text, isWarned, isAskedWhole, onShowAll }: TaskProps) {
  const boxRef = useRef<HTMLDivElement>(null);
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
    onShowAll();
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
