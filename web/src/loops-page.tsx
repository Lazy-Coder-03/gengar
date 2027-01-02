import {
  type MouseEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { AlertMark } from './alert-mark.tsx';
import { AllLoopsLimit } from './all-loops-limit.tsx';
import type { FormStep, LoopsPlace, RemindersPlace } from './chat-address.ts';
import { ignoreHeldEnter, LoadFailure } from './chat-list-rows.tsx';
import { useDroppedFiles } from './dropped-files.ts';
import { LoginEndedLine } from './login-ended-line.tsx';
import { LoopForm } from './loop-form.tsx';
import { type HoldRowPress, LoopList } from './loop-list.tsx';
import type { Loop, LoopsApi } from './loops-types.ts';
import type { StatusLineWords } from './one-memory.tsx';
import { type PageView, PageViewsRow } from './page-views-row.tsx';
import type { Push } from './push-device-state.ts';
import { ReminderNotifications } from './reminder-notifications.tsx';
import { useTopOfList } from './reminders-page-arrival.ts';
import { useForms } from './reminders-page-forms.ts';
import {
  goToNotifications,
  lineOfNotifications,
  RemindersPageLine,
} from './reminders-page-line.tsx';
import { useRestAfterChange } from './reminders-page-rest.ts';
import { useSayInSight } from './reminders-page-say-in-sight.ts';
import { withCodes } from './shown-characters.ts';
import type { LoopsRead } from './use-loops.ts';
import { useRestAfterMove } from './use-rest-after-move.ts';
// The page has the build of the memories page.
import './memories-page.css';
// The line about notifications has that of the reminders.
import './reminders-page.css';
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
    // A new object at each step of the browser's history. Out of sight that of the page on show.
    place: LoopsPlace | RemindersPlace;
    // Else the page is there alone for its form, which a step to another place has laid aside.
    isInSight: boolean;
    isSwitched: boolean; // it came in the place of the other view
    onOpenView(view: PageView): void;
    push?: Push; // without it the page has nothing about notifications
    api: LoopsApi;
    creditUsd: number | undefined; // undefined until it is read
    onRetry(): void;
    readAgain(): Promise<void>;
    isReloading: boolean; // for a new login
    hasLoginEnded: boolean; // anywhere in the app
    visit: RefObject<LoopsVisit | undefined>;
    /** While a setting of the list is open, a new login would drop what was typed. */
    noteForm(isOpen: boolean): void;
    /** The same for the form of a new loop, also while it is laid aside. */
    noteNewLoopForm(isOpen: boolean): void;
    formStep: FormStep;
    onLoginEnded(): void;
    onOpenLoop(loopId: string): void;
    /** Also takes the place of the step at which the form was open. */
    onOpenNewLoop(loopId: string): void;
  };

/** What stands under the bar at `/loops`. */
export function LoopsPage(props: LoopsPageProps) {
  const { list, problem, isReloading, onRetry, visit, isInSight, push } = props;
  const regionRef = useRef<HTMLDivElement>(null);
  const newLoop = useNewLoop(regionRef, props);
  // Over the form of a new loop, a bare Saved. of a setting would sound like that loop.
  const sayOfSetting = useSayInSight(isInSight && !newLoop.isInSight, props);
  const refusePressTooSoon = useRestAfterMove(regionRef);
  const holdRowPressRef = useRef<HoldRowPress>(null);
  // Nothing here takes a file, and without this the browser would open a dropped one.
  useDroppedFiles(undefined);
  // While the page loads anew for a login, no failure is told.
  const shownProblem = isReloading ? undefined : problem;
  const isLoginEnded = !isReloading && (props.hasLoginEnded || problem === 'login-ended');
  const isEmpty = list?.loops.length === 0;
  const hasRows = list !== undefined && list.loops.length > 0;
  const isAnswered = list !== undefined || shownProblem !== undefined;
  const line = lineOfNotifications(push, { hasRows, isAnswered });
  // Kept, since the page is drawn again for every piece of a reply that runs behind it.
  const drawnRows = useMemo(() => JSON.stringify(list?.loops), [list]);
  // For the part Notifications, whose checkbox the rest after a move does not know.
  const refusePressAfterChange = useRestAfterChange(
    JSON.stringify([
      [drawnRows, shownProblem, line],
      [push?.device, push?.settings?.devicesOn, push?.settings?.quietHours],
    ]),
  );

  useTopOfList(regionRef, props.place, isInSight && !newLoop.isInSight);

  // Back from a loop. Before the frame, which gives the focus to what scrolls.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the page comes into sight
  useEffect(() => {
    const left = visit.current;
    const region = regionRef.current;
    if (!isInSight || !left || !region || !list) return;
    region.scrollTop = left.scrollTop;
    const row = region.querySelector<HTMLElement>(`a[href="/loops/${left.loopId}"]`);
    row?.focus({ preventScroll: true, focusVisible: left.showsRing });
    row?.scrollIntoView({ block: 'nearest' });
  }, [isInSight]);

  // A problem or a line that goes takes its button with it, and the focus that this had. The New loop
  // of an empty list and that over the list take each other's place.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change takes the focus once
  useEffect(() => {
    const region = regionRef.current;
    if (!region || document.activeElement !== document.body) return;
    const newButton = region.querySelector<HTMLElement>('.loops-page-new');
    (isEmpty && newButton ? newButton : region).focus({ focusVisible: false });
  }, [shownProblem, isEmpty, line]);

  function openLoop(loopId: string) {
    const scrollTop = regionRef.current?.scrollTop ?? 0;
    const showsRing = document.activeElement?.matches(':focus-visible') === true;
    visit.current = { loopId, scrollTop, showsRing };
    props.onOpenLoop(loopId);
  }

  function refusePressAfterMove(event: MouseEvent) {
    // The form itself holds its buttons back, and knows what moves them.
    if (newLoop.isInSight) return;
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
        {newLoop.isLaidAside ? 'Go on with the new loop' : 'New loop'}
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
      hidden={!isInSight}
      data-is-switched={props.isSwitched || undefined}
      onClickCapture={refusePressAfterMove}
    >
      {(newLoop.isInSight || newLoop.isLaidAside) && (
        <div className="all-memories" hidden={!newLoop.isInSight}>
          <LoopForm
            api={props.api}
            onTouched={newLoop.noteTouched}
            hasLoginEnded={isLoginEnded}
            readAgain={props.readAgain}
            onSaved={newLoop.showSaved}
            onSavedAfterLeaving={newLoop.noteSavedLate}
            onFailedAfterLeaving={newLoop.noteFailedLate}
            onCancel={newLoop.cancel}
          />
        </div>
      )}
      {/* Kept while the form is open over it, so that what stands in an open setting stays. */}
      {isInSight && (
        <div className="all-memories" hidden={newLoop.isInSight}>
          <PageViewsRow
            view="loops"
            onOpenView={props.onOpenView}
            isStaying={newLoop.isLaidAside && !isEmpty}
          >
            {!isEmpty && newButton('all-memories-export')}
          </PageViewsRow>
          {/* The form says itself that the login has ended. */}
          {!newLoop.isInSight && isLoginEnded && (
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
          {line && (
            <RemindersPageLine
              line={line}
              onlyHere="What loops say shows only here."
              onTurnOn={() => goToNotifications(regionRef.current)}
              onLeaveOff={() => push?.leaveOff()}
            />
          )}
          {isEmpty && (
            <>
              <p className="all-memories-lead">No loops yet.</p>
              <p className="loops-page-explanation">{EXPLANATION}</p>
              {newButton('quiet-button')}
            </>
          )}
          {hasRows && (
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
              say={sayOfSetting}
              takeBack={props.takeBack}
            />
          )}
          {push && isAnswered && (
            <ReminderNotifications
              push={push}
              refusePressTooSoon={refusePressAfterChange}
              isLoginEnded={isLoginEnded}
              noteForm={props.noteForm}
              say={sayOfSetting}
              takeBack={props.takeBack}
            />
          )}
        </div>
      )}
    </div>
  );
}

/** The only form of the page. */
type OpenForm = { key: 'new'; place: LoopsPlace; isTouched?: boolean; scrollTop: number };

/** Opens and closes the form of a new loop, which stands in the place of the list. */
function useNewLoop(regionRef: RefObject<HTMLElement | null>, props: LoopsPageProps) {
  const { place, isInSight, noteNewLoopForm, formStep, say, readAgain } = props;
  const { forms, formInSight, ...formActs } = useForms<OpenForm>(place);
  const isOpen = forms.length > 0;
  const isLaidAside = isOpen && formInSight === undefined;
  // What came of a press after Back had closed its form.
  const [lateFailure, setLateFailure] = useState<string>();
  const isLeftRef = useRef(false);
  // For an answer that comes after later steps.
  const isInSightRef = useRef(isInSight);
  useLayoutEffect(() => {
    isInSightRef.current = isInSight;
  }, [isInSight]);

  useEffect(() => {
    isLeftRef.current = false;
    return () => {
      isLeftRef.current = true;
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    noteNewLoopForm(true);
    return () => noteNewLoopForm(false);
  }, [isOpen, noteNewLoopForm]);

  function open() {
    const region = regionRef.current;
    const opened: OpenForm = { key: 'new', place, scrollTop: region?.scrollTop ?? 0 };
    setLateFailure(undefined);
    flushSync(() => formActs.open(opened));
    if (region) region.scrollTop = 0;
    // A new form takes the focus itself.
    if (isLaidAside) region?.querySelector<HTMLElement>('.loop-form .reminder-form-field')?.focus();
    // A press that waits, or got no answer, can have been saved.
    formStep.add(() => close(opened, true));
  }

  /** The focus goes back to the button that opened the form. */
  function close({ key, scrollTop }: OpenForm, mayBeSaved: boolean) {
    const showsRing = document.activeElement?.matches(':focus-visible') === true;
    flushSync(() => formActs.drop(key));
    const region = regionRef.current;
    if (region) region.scrollTop = scrollTop;
    const opener = region?.querySelector<HTMLElement>('.loops-page-new');
    (opener ?? region)?.focus({ focusVisible: showsRing });
    formStep.leave();
    if (mayBeSaved) void readAgain();
  }

  function tellStarted(stored: Loop) {
    say(`Loop started: ${withCodes(stored.name)}`);
  }

  return {
    isInSight: formInSight !== undefined,
    isLaidAside,
    lateFailure,
    open,
    noteTouched: (isTouched: boolean) => formActs.noteTouched('new', isTouched),
    cancel: (mayBeSaved: boolean) => formInSight && close(formInSight, mayBeSaved),
    showSaved(stored: Loop) {
      const isFormInSight = formActs.placeInSight('new') !== undefined;
      formActs.drop('new');
      if (isFormInSight) {
        tellStarted(stored);
        props.onOpenNewLoop(stored.id);
        return;
      }
      // The owner is elsewhere by now. Another page tells nothing of this one.
      void readAgain();
      if (isInSightRef.current) tellStarted(stored);
    },
    noteSavedLate(stored: Loop) {
      // Also for a page that was left, since a return shows what was read last.
      void readAgain();
      if (!isLeftRef.current && isInSightRef.current) tellStarted(stored);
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
