import { useEffect, useRef, useState } from 'react';
import { AlertMark } from './alert-mark.tsx';
import { ignoreHeldEnter } from './chat-list-rows.tsx';
import type { Loop, LoopsApi } from './loops-types.ts';
import { EditButton, EditFailure, type LoopEdit } from './one-loop-edit.tsx';
import type { StatusLineWords } from './one-memory.tsx';
import { useTakesLong } from './remembered-line.tsx';
import { isSurelyNotSaved } from './reminder-row-presses.ts';
import { withCodes } from './shown-characters.ts';
import type { Answer } from './types.ts';

const NOT_SAVED_BUT_CHANGED = 'Not saved. This loop was changed meanwhile.';
// The server can have saved a press whose answer was lost.
const MILLISECONDS_UNTIL_READ_AFTER_LOST_ANSWER = 3_000;
const DELETE_SENTENCE =
  'Its runs and what they said are deleted with it, for good after 7 days. What it cost stays counted.';

type LoopAct = 'pause' | 'resume' | 'delete' | 'stop';

const WORDS_OF_ACT: Record<LoopAct, string> = {
  pause: 'Pause',
  resume: 'Resume',
  delete: 'Delete',
  stop: 'Stop',
};

type Press = {
  act: LoopAct;
  runId: string | null; // that ran at the press
};

/** A press that was not saved. */
type FailedPress = Press & {
  // `lost`: the server can have saved it. `refused`: it has not. `changed`: it has not, since the loop
  // is another one by now.
  outcome: 'lost' | 'refused' | 'changed';
};

/** What Pause or Resume did, until the loop has another state or was edited. */
type DonePress = { words: string; state: Loop['state']; version: number };

type LoopActsProps = StatusLineWords & {
  loopId: string;
  isInSight: boolean;
  api: LoopsApi;
  loop: Loop | undefined;
  onLoginEnded(): void;
  /** Shows the loop as the answer has it, and reads it and its runs anew. */
  noteChanged(loop: Loop): void;
  readAgain(): Promise<void>;
  onDeleted(): void;
};

export type LoopActs = {
  pending: Press | undefined; // waits for its answer
  isSlow: boolean; // it has waited long enough to be seen
  // Stays while the next press waits, until the answer to that one.
  failure: FailedPress | undefined;
  doneWords: string | undefined; // of Pause or Resume
  isStopping: boolean;
  /** Brings the words of a failed press into view, and only as they come. */
  showFailure(words: HTMLElement | null): void;
  send(act: LoopAct): void;
};

/** Sends one press at a time. What came of it is told only while the page is there. */
export function useLoopActs(props: LoopActsProps): LoopActs {
  const { loopId, isInSight, api, loop, say, takeBack, readAgain } = props;
  const [pending, setPending] = useState<Press>();
  const [failure, setFailure] = useState<FailedPress>();
  const [done, setDone] = useState<DonePress>();
  const isSlow = useTakesLong(pending !== undefined);
  // Of the run that a Stop was sent for, until the page shows that it does not run any more.
  const [stoppedRunId, setStoppedRunId] = useState<string>();
  const isLeftRef = useRef(false);
  const saidRef = useRef('');
  const shownFailureRef = useRef<FailedPress>(undefined);

  useEffect(() => {
    isLeftRef.current = false;
    return () => {
      isLeftRef.current = true;
      takeBack(saidRef.current);
    };
  }, [takeBack]);

  // While drawing, so that no frame has the words of an older loop.
  const isStale =
    loop && failure && failure.outcome !== 'changed' && !isStillOffered(failure, loop);
  // Not while the next press waits, which would move what stands under the sentence.
  if (isStale && !pending) setFailure(undefined);
  const isDoneOver =
    !isInSight || (loop && (done?.state !== loop.state || done.version !== loop.version));
  if (done && isDoneOver) setDone(undefined);
  // After a command the same run runs again, and can be stopped anew.
  if (loop && loop.state !== 'running' && stoppedRunId !== undefined) setStoppedRunId(undefined);

  useEffect(() => {
    if (failure?.outcome !== 'lost' || !isInSight) return;
    const timer = setTimeout(() => void readAgain(), MILLISECONDS_UNTIL_READ_AFTER_LOST_ANSWER);
    return () => clearTimeout(timer);
  }, [failure, isInSight, readAgain]);

  function tell(words: string) {
    saidRef.current = words;
    say(words);
  }

  function ask(act: LoopAct, runId: string | null): Promise<Answer<Loop | undefined>> {
    if (act === 'pause') return api.pauseLoop(loopId);
    if (act === 'resume') return api.resumeLoop(loopId);
    if (act === 'delete') return api.deleteLoop(loopId);
    if (runId === null) throw new Error('No run of this loop is under way');
    return api.stopRun(loopId, runId);
  }

  function showFailure(words: HTMLElement | null) {
    if (!words || shownFailureRef.current === failure) return;
    shownFailureRef.current = failure;
    showWhole(words);
  }

  async function send(act: LoopAct) {
    const runId = loop?.runningRunId ?? null;
    takeBack(saidRef.current);
    setDone(undefined);
    setPending({ act, runId });
    const answer = await ask(act, runId);
    if (isLeftRef.current) return;

    setPending(undefined);
    if (answer.ok) {
      setFailure(undefined);
      // Stop alone answers without the loop.
      if (answer.value === undefined) {
        setStoppedRunId(runId ?? undefined);
        tell('Stopped.');
        void readAgain();
        return;
      }
      if (act === 'delete') props.onDeleted();
      props.noteChanged(answer.value);
      const words = doneWords(act, answer.value);
      const { state, version } = answer.value;
      if (act !== 'delete') setDone({ words, state, version });
      tell(words);
      return;
    }

    const { failure: why } = answer;
    if (why.kind === 'login-ended') {
      props.onLoginEnded();
      setFailure({ act, runId, outcome: 'refused' });
      return;
    }
    const isConflict = why.kind === 'refused' && why.status === 409;
    // The run has ended or waits, so there is nothing left to stop.
    if (isConflict && act === 'stop') setFailure(undefined);
    else if (isConflict) setFailure({ act, runId, outcome: 'changed' });
    else setFailure({ act, runId, outcome: isSurelyNotSaved(why) ? 'refused' : 'lost' });
    // Without a connection a read would fail as well.
    if (why.kind !== 'no-connection') void readAgain();
  }

  const isStopSent = pending?.act === 'stop';
  const isStopTaken = stoppedRunId !== undefined && stoppedRunId === loop?.runningRunId;
  const isStopping = isStopSent || isStopTaken;
  return {
    pending,
    isSlow,
    failure,
    doneWords: done?.words,
    isStopping,
    showFailure,
    send: (act) => void send(act),
  };
}

type ActsUnderTaskProps = { loop: Loop; acts: LoopActs; edit: LoopEdit };

/** Under the task: Edit or Set again beside Pause or Resume, and apart from them Delete. */
export function ActsUnderTask({ loop, acts, edit }: ActsUnderTaskProps) {
  const offered = actsOf(loop);
  const pauseOrResume = offered.find((act) => act === 'pause' || act === 'resume');
  return (
    <>
      <div className="one-loop-buttons">
        <EditButton
          loop={loop}
          edit={edit}
          isHeld={acts.pending !== undefined}
          isHeldLong={acts.isSlow}
        />
        {/* Resume takes the place of Pause and keeps its focus. */}
        {pauseOrResume && <ActButton key="pause" act={pauseOrResume} acts={acts} />}
      </div>
      <EditFailure loop={loop} edit={edit} />
      {acts.doneWords !== undefined && (
        // A new one for each press, which then comes into view.
        <p key={acts.doneWords} ref={showWhole} className="one-memory-muted one-loop-done">
          {acts.doneWords}
        </p>
      )}
      <Failure acts={acts} of={['pause', 'resume']} />
      {offered.includes('delete') && (
        <div className="one-memory-delete">
          <ActButton act="delete" acts={acts} />
          <Failure acts={acts} of={['delete']} />
          <p className="one-memory-muted one-loop-delete-sentence">{DELETE_SENTENCE}</p>
        </div>
      )}
    </>
  );
}

/** The buttons can stand at the lower edge of the screen, and what a press did stands under them. */
function showWhole(words: HTMLElement | null) {
  words?.scrollIntoView({ block: 'nearest' });
}

/** Stop of the run under way, with its loop in its name. */
export function StopButton({ loop, acts }: { loop: Loop; acts: LoopActs }) {
  const takesLong = useTakesLong(acts.isStopping);
  const isHeld = acts.isStopping || acts.pending !== undefined;
  const word = takesLong ? 'Stopping' : WORDS_OF_ACT.stop;
  return (
    <button
      type="button"
      className="one-loop-stop"
      aria-disabled={isHeld}
      data-busy={takesLong || undefined}
      data-held={acts.isSlow || undefined}
      onClick={() => {
        if (!isHeld) acts.send('stop');
      }}
      onKeyDown={ignoreHeldEnter}
    >
      <span aria-hidden="true">{word}</span>
      <span className="visually-hidden">
        {word}, <bdi translate="no">{withCodes(loop.name)}</bdi>
      </span>
    </button>
  );
}

function ActButton({ act, acts }: { act: LoopAct; acts: LoopActs }) {
  const isHeld = acts.pending !== undefined;
  const isBusy = useTakesLong(acts.pending?.act === act);
  return (
    <button
      type="button"
      className="quiet-button one-loop-act"
      aria-disabled={isHeld}
      data-held={acts.isSlow || undefined}
      data-word={WORDS_OF_ACT[act]}
      onClick={() => {
        if (!isHeld) acts.send(act);
      }}
      onKeyDown={ignoreHeldEnter}
    >
      {isBusy ? 'Saving' : WORDS_OF_ACT[act]}
    </button>
  );
}

/** What was not saved, under the button that was pressed or where it stood. */
export function Failure({ acts, of }: { acts: LoopActs; of: LoopAct[] }) {
  const { failure } = acts;
  if (!failure || !of.includes(failure.act)) return null;
  const word = WORDS_OF_ACT[failure.act];
  const wished = failure.act === 'stop' ? 'stopped' : 'saved';
  let sentence = `Not ${wished}. Press ${word} to try again.`;
  // In the words of the forms.
  if (failure.outcome === 'lost') {
    sentence = `Whether it was ${wished} is not known. Press ${word} again.`;
  }
  if (failure.outcome === 'changed') sentence = NOT_SAVED_BUT_CHANGED;
  const isWaiting = acts.pending !== undefined;
  return (
    // While the next press waits it keeps its room unseen, so that no button moves. The key makes a
    // new one for each answer, since a screen reader reads out an alert when it comes.
    <p
      key={isWaiting ? 'waiting' : 'told'}
      ref={acts.showFailure}
      className="chat-list-failure-line one-loop-failure"
      role={isWaiting ? undefined : 'alert'}
      data-waiting={isWaiting || undefined}
    >
      <AlertMark />
      <span>{sentence}</span>
    </p>
  );
}

/** What a loop offers in its state, but for Edit and Set again. */
function actsOf({ state, pauseReason }: Loop): LoopAct[] {
  if (state === 'deleted') return [];
  if (state === 'ended') return ['delete'];
  // A paused loop whose run goes on or waits has its reason, and another state.
  const pauseOrResume = pauseReason === null ? 'pause' : 'resume';
  if (state === 'running') return ['stop', pauseOrResume, 'delete'];
  return [pauseOrResume, 'delete'];
}

function isStillOffered({ act, runId }: Press, loop: Loop): boolean {
  return actsOf(loop).includes(act) && (act !== 'stop' || runId === loop.runningRunId);
}

function doneWords(act: LoopAct, loop: Loop): string {
  if (act === 'resume') return 'Resumed.';
  if (act === 'delete') return 'Deleted.';
  return loop.state === 'running' ? 'Paused. The run under way goes on.' : 'Paused.';
}
