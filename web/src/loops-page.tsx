import { type MouseEvent, type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { AlertMark } from './alert-mark.tsx';
import { AllLoopsLimit } from './all-loops-limit.tsx';
import type { FormStep } from './chat-address.ts';
import { ignoreHeldEnter, LoadFailure } from './chat-list-rows.tsx';
import { useDroppedFiles } from './dropped-files.ts';
import { LoginEndedLine } from './login-ended-line.tsx';
import { LoopForm } from './loop-form.tsx';
import { type HoldRowPress, LoopList } from './loop-list.tsx';
import type { Loop, LoopsApi } from './loops-types.ts';
import type { StatusLineWords } from './one-memory.tsx';
import { withCodes } from './shown-characters.ts';
import type { LoopsRead } from './use-loops.ts';
import { useRestAfterMove } from './use-rest-after-move.ts';
// The page has the build of the memories page.
import './memories-page.css';
import './loops-page.css';

const EXPLANATION =
  'A loop repeats a task by itself and tells you only when there is something to say.';

/** What is kept of the list while a loop or a run of it is open, for the way back. */
export type LoopsVisit = { loopId: string; scrollTop: number; showsRing: boolean };

/** For the app: forgets the visit at any other place than the loops. */
export function useLoopsVisit(isAtAnyLoopPlace: boolean) {
  const visit = useRef<LoopsVisit>(undefined);
  useEffect(() => {
    if (!isAtAnyLoopPlace) visit.current = undefined;
  }, [isAtAnyLoopPlace]);
  return visit;
}

type LoopsPageProps = LoopsRead &
  StatusLineWords & {
    api: LoopsApi;
    creditUsd: number | undefined; // undefined until it is read
    onRetry(): void;
    readAgain(): Promise<void>;
    isReloading: boolean; // for a new login
    hasLoginEnded: boolean; // anywhere in the app
    visit: RefObject<LoopsVisit | undefined>;
    /** While a form is open, a new login would drop what was typed. */
    noteForm(isOpen: boolean): void;
    formStep: FormStep;
    onLoginEnded(): void;
    onOpenLoop(loopId: string): void;
    /** Also takes the place of the step at which the form was open. */
    onOpenNewLoop(loopId: string): void;
  };

/** What stands under the bar at `/loops`. */
export function LoopsPage(props: LoopsPageProps) {
  const { list, problem, isReloading, onRetry, visit } = props;
  const regionRef = useRef<HTMLDivElement>(null);
  const newLoop = useNewLoop(regionRef, props);
  const refusePressTooSoon = useRestAfterMove(regionRef);
  const holdRowPressRef = useRef<HoldRowPress>(null);
  // Nothing here takes a file, and without this the browser would open a dropped one.
  useDroppedFiles(undefined);
  // While the page loads anew for a login, no failure is told.
  const shownProblem = isReloading ? undefined : problem;
  const isLoginEnded = !isReloading && (props.hasLoginEnded || problem === 'login-ended');
  const isEmpty = list?.loops.length === 0;

  // Back from a loop. Before the frame, which gives the focus to what scrolls.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the page arrives
  useEffect(() => {
    const left = visit.current;
    const region = regionRef.current;
    if (!left || !region || !list) return;
    region.scrollTop = left.scrollTop;
    const row = region.querySelector<HTMLElement>(`a[href="/loops/${left.loopId}"]`);
    row?.focus({ preventScroll: true, focusVisible: left.showsRing });
    row?.scrollIntoView({ block: 'nearest' });
  }, []);

  // A problem that goes takes its button with it, and the focus that this had. The New loop of an
  // empty list and that over the list take each other's place.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change takes the focus once
  useEffect(() => {
    const region = regionRef.current;
    if (!region || document.activeElement !== document.body) return;
    const newButton = region.querySelector<HTMLElement>('.loops-page-new');
    (isEmpty && newButton ? newButton : region).focus({ focusVisible: false });
  }, [shownProblem, isEmpty]);

  function openLoop(loopId: string) {
    const scrollTop = regionRef.current?.scrollTop ?? 0;
    const showsRing = document.activeElement?.matches(':focus-visible') === true;
    visit.current = { loopId, scrollTop, showsRing };
    props.onOpenLoop(loopId);
  }

  function refusePressAfterMove(event: MouseEvent) {
    // The form itself holds its buttons back, and knows what moves them.
    if (newLoop.isOpen) return;
    // The list first, so that a row that moved starts its time anew at a press.
    if ((event.target as Element).closest('.loop-list')) holdRowPressRef.current?.(event);
    if (!event.isPropagationStopped()) refusePressTooSoon(event);
  }

  function newButton(className: string) {
    return (
      <button
        type="button"
        className={`${className} loops-page-new`}
        onClick={newLoop.open}
        onKeyDown={ignoreHeldEnter}
      >
        New loop
      </button>
    );
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for the fields of a form
    <div
      ref={regionRef}
      className="memories-page"
      role="group"
      aria-label="Loops"
      tabIndex={-1}
      onClickCapture={refusePressAfterMove}
    >
      {newLoop.isOpen && (
        <div className="all-memories">
          <LoopForm
            api={props.api}
            hasLoginEnded={isLoginEnded}
            readAgain={props.readAgain}
            onSaved={newLoop.showSaved}
            onSavedAfterLeaving={newLoop.noteSavedLate}
            onFailedAfterLeaving={newLoop.noteFailedLate}
            onCancel={newLoop.cancel}
          />
        </div>
      )}
      {/* Kept while the form is open, so that what stands in an open setting stays. */}
      <div className="all-memories" hidden={newLoop.isOpen}>
        {!isEmpty && (
          <div className="all-memories-row loops-page-row">{newButton('all-memories-export')}</div>
        )}
        {/* Drawn once the form is closed, so that its words know that nothing typed is left. */}
        {!newLoop.isOpen && isLoginEnded && (
          <div className="all-memories-notice">
            <LoginEndedLine />
          </div>
        )}
        {!isLoginEnded && shownProblem === 'failed' && (
          <div className="all-memories-notice">
            <LoadFailure sentence="The loops did not load." onRetry={onRetry} />
          </div>
        )}
        {newLoop.lateFailure && (
          <p className="chat-list-failure-line loops-page-failure" role="alert">
            <AlertMark />
            <span>{newLoop.lateFailure}</span>
          </p>
        )}
        {isEmpty && (
          <>
            <p className="all-memories-lead">No loops yet.</p>
            <p className="loops-page-explanation">{EXPLANATION}</p>
            {newButton('quiet-button')}
          </>
        )}
        {list && list.loops.length > 0 && (
          <>
            <p className="all-memories-muted">{list.zoneLine}</p>
            <LoopList loops={list.loops} onOpen={openLoop} holdRef={holdRowPressRef} />
          </>
        )}
        {list && (
          <AllLoopsLimit
            all={list.all}
            creditUsd={props.creditUsd}
            api={props.api}
            readAgain={props.readAgain}
            onLoginEnded={props.onLoginEnded}
            noteForm={props.noteForm}
            say={props.say}
            takeBack={props.takeBack}
          />
        )}
      </div>
    </div>
  );
}

/** Opens and closes the form of a new loop, which stands in the place of the list. */
function useNewLoop(regionRef: RefObject<HTMLElement | null>, props: LoopsPageProps) {
  const { noteForm, formStep, say, readAgain } = props;
  const [isOpen, setIsOpen] = useState(false);
  // What came of a press after Back had closed its form.
  const [lateFailure, setLateFailure] = useState<string>();
  const scrollTopRef = useRef(0);
  const isLeftRef = useRef(false);

  useEffect(() => {
    isLeftRef.current = false;
    return () => {
      isLeftRef.current = true;
    };
  }, []);

  // Each form counts once as open and once as closed, whichever way it goes.
  const isNotedRef = useRef(false);
  const noteOpen = useCallback(
    (isNowOpen: boolean) => {
      if (isNotedRef.current === isNowOpen) return;
      isNotedRef.current = isNowOpen;
      noteForm(isNowOpen);
    },
    [noteForm],
  );
  useEffect(() => {
    if (!isOpen) return;
    noteOpen(true);
    return () => noteOpen(false);
  }, [isOpen, noteOpen]);

  function open() {
    const region = regionRef.current;
    scrollTopRef.current = region?.scrollTop ?? 0;
    setLateFailure(undefined);
    flushSync(() => setIsOpen(true));
    if (region) region.scrollTop = 0;
    // A press that waits, or got no answer, can have been saved.
    formStep.add(() => cancel(true));
  }

  /** The focus goes back to the button that opened the form. */
  function cancel(mayBeSaved: boolean) {
    const showsRing = document.activeElement?.matches(':focus-visible') === true;
    // Before the list is drawn, whose words about an ended login ask for what was typed.
    noteOpen(false);
    flushSync(() => setIsOpen(false));
    const region = regionRef.current;
    if (region) region.scrollTop = scrollTopRef.current;
    const opener = region?.querySelector<HTMLElement>('.loops-page-new');
    (opener ?? region)?.focus({ focusVisible: showsRing });
    formStep.leave();
    if (mayBeSaved) void readAgain();
  }

  function tellStarted(stored: Loop) {
    say(`Loop started: ${withCodes(stored.name)}`);
  }

  return {
    isOpen,
    lateFailure,
    open,
    cancel,
    showSaved(stored: Loop) {
      tellStarted(stored);
      props.onOpenNewLoop(stored.id);
    },
    noteSavedLate(stored: Loop) {
      // Also for a page that was left, since a return shows what was read last.
      void readAgain();
      if (isLeftRef.current) return;
      tellStarted(stored);
    },
    async noteFailedLate(isSaveUnknown: boolean) {
      // First, since it can show that the press was saved after all.
      if (isSaveUnknown) await readAgain();
      if (isLeftRef.current) return;
      setLateFailure(
        isSaveUnknown
          ? 'Whether it was saved is not known. Check the list.'
          : 'Not saved. Press New loop to try again.',
      );
    },
  };
}
