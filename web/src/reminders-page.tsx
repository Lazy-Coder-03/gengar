import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { AlertMark } from './alert-mark.tsx';
import type { FormStep, RemindersPlace } from './chat-address.ts';
import { ignoreHeldEnter, LoadFailure } from './chat-list-rows.tsx';
import { useDroppedFiles } from './dropped-files.ts';
import { LoginEndedLine } from './login-ended-line.tsx';
import type { StatusLineWords } from './one-memory.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import { ReminderForm } from './reminder-form.tsx';
import { ReminderList, rowOf } from './reminder-list.tsx';
import { linesUnderWords } from './reminder-row.tsx';
import {
  keptOf,
  NOT_SAVED_BUT_CHANGED,
  type PressResult,
  type RemindersReads,
  type RowPress,
  useRowPresses,
} from './reminder-row-presses.ts';
import { useArrival } from './reminders-page-arrival.ts';
import { useHoldWhileWaiting } from './reminders-page-hold.ts';
import { RemindersPageStrip } from './reminders-page-strip.tsx';
import type { Reminder, RemindersApi } from './reminders-types.ts';
import { bringIntoView } from './use-counted-press.ts';
import type { RemindersRead } from './use-reminders.ts';
// The page has the build of the memories page.
import './memories-page.css';
import './reminders-page.css';

type RemindersPageProps = RemindersRead &
  RemindersReads &
  StatusLineWords & {
    place: RemindersPlace; // a new object at each step of the browser's history
    api: RemindersApi;
    isReloading: boolean; // for a new login
    onRetry(): void;
    /** While the form is open, a new login would drop what was typed. */
    noteForm(isOpen: boolean): void;
    formStep: FormStep;
  };

/** In the place of the list, until it is left or another address is opened. */
type OpenForm = {
  place: RemindersPlace;
  reminder?: Reminder; // the one to edit
  scrollTop: number; // of the list
  pressNumber: number; // what comes of it after Back is told under this one
};

/** What stands under the bar at an address of the reminders. */
export function RemindersPage(props: RemindersPageProps) {
  const { place, list, listedAt, failedAt, problem, isReloading, onRetry, noteForm } = props;
  const { formStep } = props;
  // Nothing here takes a file, and without this the browser would open a dropped one.
  useDroppedFiles(undefined);
  const regionRef = useRef<HTMLDivElement>(null);
  // While the page loads anew for a login, no failure is told.
  const shownProblem = isReloading ? undefined : problem;

  const { reminderId } = place;
  const isThere = (id: string | undefined) => list?.reminders.some((one) => one.id === id) === true;
  // A list from before this step can lack a reminder that was set since.
  const isListNew = listedAt === place;
  const isGone = reminderId !== undefined && isListNew && !isThere(reminderId);

  const [openedForm, setOpenedForm] = useState<OpenForm>();
  const form = openedForm?.place === place ? openedForm : undefined;
  const isFormOpen = form !== undefined;
  useEffect(() => {
    if (!isFormOpen) return;
    noteForm(true);
    return () => noteForm(false);
  }, [isFormOpen, noteForm]);

  useLayoutEffect(() => {
    if (isFormOpen && regionRef.current) regionRef.current.scrollTop = 0;
  }, [isFormOpen]);

  const rowPresses = useRowPresses(props);
  const { presses: allPresses, press, last } = rowPresses;
  // The way back in stands over the list, and until then no press can be tried again.
  const isLoginAwaited = problem === 'login-ended';
  const presses = isLoginAwaited ? keptOf(allPresses, isSaving) : allPresses;
  // Its row is no longer there to say it.
  const isChangedWithoutRow = Object.entries(presses).some(
    ([id, { state }]) => state === 'changed' && !isThere(id),
  );
  const [open, setOpen] = useState({ place, id: reminderId });
  if (open.place !== place) setOpen({ place, id: reminderId });
  useLayoutEffect(() => {
    if (open.id !== undefined) bringIntoView(rowOf(open.id));
  }, [open]);

  // Until the first press in the list, the row of the address is marked.
  const [pressedAt, setPressedAt] = useState<RemindersPlace>();
  const markedId = pressedAt === place ? undefined : reminderId;
  useArrival({ regionRef, place, markedId, list, isAnswered: isListNew || failedAt === place });
  useHoldWhileWaiting(regionRef, Object.values(presses).filter(isSaving));

  // Kept, since the page is drawn again for every piece of a reply that runs behind it.
  const drawnRows = useMemo(() => JSON.stringify(list?.reminders), [list]);
  const failedPresses = keptOf(presses, (one) => !isSaving(one));
  const refusePressTooSoon = useRestAfterChange(
    JSON.stringify([drawnRows, shownProblem, isGone, open.id, failedPresses, isFormOpen]),
  );

  function toggle(id: string) {
    if (refusePressTooSoon()) return;
    setPressedAt(place);
    setOpen({ place, id: id === open.id ? undefined : id });
  }

  function openForm(reminder?: Reminder) {
    if (refusePressTooSoon()) return;
    setPressedAt(place);
    const scrollTop = regionRef.current?.scrollTop ?? 0;
    const opened = { place, reminder, scrollTop, pressNumber: rowPresses.beginPress() };
    setOpenedForm(opened);
    // A press that waits, or got no answer, can have been saved.
    formStep.add(() => cancelForm(opened, true));
  }

  /** The focus goes back to the button that opened the form. */
  function cancelForm({ reminder, scrollTop }: OpenForm, mayBeSaved: boolean) {
    const showsRing = document.activeElement?.matches(':focus-visible') === true;
    flushSync(() => setOpenedForm(undefined));
    const region = regionRef.current;
    if (region) region.scrollTop = scrollTop;
    // Its row can have gone meanwhile.
    const opener = reminder
      ? rowOf(reminder.id)?.querySelector<HTMLElement>('.reminder-row-edit')
      : region?.querySelector<HTMLElement>('.reminders-page-new');
    (opener ?? region)?.focus({ focusVisible: showsRing });
    formStep.leave();
    if (mayBeSaved) void props.readAgain();
  }

  function keepStored(stored: Reminder): Promise<void> {
    rowPresses.forgetPress(stored.id);
    return props.readAfterChange(stored);
  }

  function showSaved(stored: Reminder, showsRing: boolean) {
    flushSync(() => {
      setOpenedForm(undefined);
      setOpen({ place, id: stored.id });
    });
    formStep.leave();
    // Another device can have taken it out of the list by now.
    const row = rowOf(stored.id)?.querySelector('button');
    (row ?? regionRef.current)?.focus({ focusVisible: showsRing });
    rowPresses.tell(resultOfSaving(stored));
  }

  // A problem that goes takes its button with it, and the focus that this had.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change takes the focus once
  useEffect(() => {
    if (document.activeElement !== document.body) return;
    regionRef.current?.focus({ focusVisible: false });
  }, [shownProblem]);

  // The New reminder of an empty list goes when a reminder comes, and another stands over the list.
  const isListEmpty = list?.reminders.length === 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change takes the focus once
  useEffect(() => {
    const region = regionRef.current;
    if (!region || document.activeElement !== document.body) return;
    (region.querySelector<HTMLElement>('.reminders-page-new') ?? region).focus();
  }, [isListEmpty]);

  return (
    <>
      {/* The focus on what scrolls lets the page keys scroll it. */}
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for the fields of a form */}
      <div
        ref={regionRef}
        className="memories-page reminders-page"
        role="group"
        aria-label="Reminders"
        tabIndex={-1}
      >
        {form ? (
          <div className="all-memories">
            <ReminderForm
              reminder={list?.reminders.find(({ id }) => id === form.reminder?.id) ?? form.reminder}
              api={props.api}
              hasLoginEnded={isLoginAwaited}
              readAgain={props.readAgain}
              onStored={keepStored}
              onSaved={showSaved}
              onSavedAfterLeaving={(stored) =>
                rowPresses.tellLater(form.pressNumber, resultOfSaving(stored))
              }
              onFailedAfterLeaving={(words, isSaveUnknown) => {
                const act = isSaveUnknown
                  ? 'It is not known whether this was saved:'
                  : 'Not saved:';
                rowPresses.tellLater(form.pressNumber, { act, words, isRefused: true });
                if (isSaveUnknown) void props.readAgain();
              }}
              onCancel={(mayBeSaved) => cancelForm(form, mayBeSaved)}
            />
          </div>
        ) : (
          <div className="all-memories">
            {shownProblem && (
              <div className="all-memories-notice">
                {shownProblem === 'login-ended' ? (
                  <LoginEndedLine />
                ) : (
                  <LoadFailure sentence="The reminders did not load." onRetry={onRetry} />
                )}
              </div>
            )}
            {list && list.reminders.length > 0 && (
              <div className="all-memories-row">
                {/* It has the build of the export of the memories. */}
                <button
                  type="button"
                  className="all-memories-export reminders-page-new"
                  onClick={() => openForm()}
                  onKeyDown={ignoreHeldEnter}
                >
                  New reminder
                </button>
              </div>
            )}
            {isChangedWithoutRow ? (
              <p className="chat-list-failure-line reminders-page-gone" role="alert">
                <AlertMark />
                <span>{NOT_SAVED_BUT_CHANGED}</span>
              </p>
            ) : (
              isGone && (
                <p className="reminders-page-gone" role="alert">
                  This reminder is gone.
                </p>
              )
            )}
            {isListEmpty && (
              <>
                <p className="all-memories-lead">No reminders yet.</p>
                <button
                  type="button"
                  className="quiet-button reminders-page-new"
                  onClick={() => openForm()}
                  onKeyDown={ignoreHeldEnter}
                >
                  New reminder
                </button>
              </>
            )}
            {list && list.reminders.length > 0 && (
              <>
                <p className="all-memories-muted">Times are Kolkata time.</p>
                <ReminderList
                  reminders={list.reminders}
                  openId={open.id}
                  markedId={markedId}
                  presses={presses}
                  onToggle={toggle}
                  onPress={(reminder, act) => {
                    if (refusePressTooSoon()) return;
                    setPressedAt(place);
                    void press(reminder, act);
                  }}
                  onEdit={openForm}
                />
              </>
            )}
          </div>
        )}
      </div>
      {last?.hasStrip && !form && <RemindersPageStrip result={last.result} />}
    </>
  );
}

function resultOfSaving(stored: Reminder): PressResult {
  return { act: 'Reminder set:', words: `${stored.words}, ${linesUnderWords(stored)[0]}` };
}

function isSaving({ state }: RowPress): boolean {
  return state === 'saving';
}

/**
 * Whether a press comes too soon after `drawn` last changed, which can bring another button under a
 * finger. Such a press starts the rest anew: steady taps are all meant for what stood there before.
 */
function useRestAfterChange(drawn: string) {
  const changedAtRef = useRef(Number.NEGATIVE_INFINITY);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change is noted once
  useLayoutEffect(() => {
    changedAtRef.current = performance.now();
  }, [drawn]);

  return function refusePressTooSoon(): boolean {
    if (!isPressTooSoonAfter(changedAtRef.current)) return false;
    changedAtRef.current = performance.now();
    return true;
  };
}
