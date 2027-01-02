import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { AlertMark } from './alert-mark.tsx';
import type { FormStep, RemindersPlace } from './chat-address.ts';
import { ignoreHeldEnter, LoadFailure } from './chat-list-rows.tsx';
import { useDroppedFiles } from './dropped-files.ts';
import { LoginEndedLine } from './login-ended-line.tsx';
import type { StatusLineWords } from './one-memory.tsx';
import { type PageView, PageViewsRow } from './page-views-row.tsx';
import type { Push } from './push-device-state.ts';
import { ReminderForm } from './reminder-form.tsx';
import { ReminderList, rowOf } from './reminder-list.tsx';
import { ReminderNotifications } from './reminder-notifications.tsx';
import { linesUnderWords } from './reminder-row.tsx';
import {
  keptOf,
  NOT_SAVED_BUT_CHANGED,
  type PressResult,
  type RemindersReads,
  type RowPress,
  useRowPresses,
} from './reminder-row-presses.ts';
import { useArrival, useTopOfList } from './reminders-page-arrival.ts';
import { type OpenForm, useForms, useUnseenResult } from './reminders-page-forms.ts';
import { useHoldWhileWaiting } from './reminders-page-hold.ts';
import {
  goToNotifications,
  lineOfNotifications,
  RemindersPageLine,
} from './reminders-page-line.tsx';
import { useRestAfterChange } from './reminders-page-rest.ts';
import { useSayInSight } from './reminders-page-say-in-sight.ts';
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
    // A new object at each step of the browser's history. Out of sight that of the page on show.
    place: RemindersPlace;
    // Else the page is there alone for its forms, which a step to another place has laid aside.
    isInSight: boolean;
    isSwitched: boolean; // it came in the place of the other view
    onOpenView(view: PageView): void;
    api: RemindersApi;
    push?: Push; // without it the page has nothing about notifications
    isReloading: boolean; // for a new login
    onRetry(): void;
    /** While a form is open, also unseen, a new login would drop what was typed. */
    noteForm(isOpen: boolean): void;
    /** The same for the setting of the quiet hours. */
    noteSetting(isOpen: boolean): void;
    hasLoginEnded: boolean; // anywhere in the app
    formStep: FormStep;
  };

/** What stands under the bar at an address of the reminders. */
export function RemindersPage(props: RemindersPageProps) {
  const { place, list, listedAt, failedAt, problem, isReloading, onRetry, noteForm } = props;
  const { formStep, push, isInSight } = props;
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

  const { forms, formInSight, ...formActs } = useForms<OpenForm>(place);
  const isAnyForm = forms.length > 0;
  useEffect(() => {
    if (!isAnyForm) return;
    noteForm(true);
    return () => noteForm(false);
  }, [isAnyForm, noteForm]);

  const [isQuietOpen, setIsQuietOpen] = useState(false);
  const { noteSetting } = props;
  const noteQuietForm = useCallback(
    (isOpen: boolean) => {
      setIsQuietOpen(isOpen);
      noteSetting(isOpen);
    },
    [noteSetting],
  );

  const isFormOpen = formInSight !== undefined;
  // While the list shows, each of them is one that was laid aside.
  const formKeys = forms.map(({ key }) => key);
  const isNewLaidAside = formKeys.includes('new');
  const wordOfNew = isNewLaidAside ? 'Go on with the new reminder' : 'New reminder';

  useLayoutEffect(() => {
    if (isFormOpen && regionRef.current) regionRef.current.scrollTop = 0;
  }, [isFormOpen]);

  const sayInSight = useSayInSight(isInSight, props);
  // Over a form, a bare Saved. of a setting would sound like the reminder that is being written.
  const sayOfSetting = useSayInSight(isInSight && !isFormOpen, props);
  const rowPresses = useRowPresses({ ...props, say: sayInSight });
  const { presses: allPresses, press, last } = rowPresses;
  const unseen = useUnseenResult(place, isInSight, last?.number);
  // The way back in stands over the list, and until then no press can be tried again.
  const isLoginAwaited = problem === 'login-ended';
  // Also where another request than the read of this list was refused.
  const isLoginEnded = !isReloading && (props.hasLoginEnded || isLoginAwaited);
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
  // First, since an address with a reminder leads to its row.
  useTopOfList(regionRef, place, isInSight && !isFormOpen);
  useArrival({ regionRef, place, markedId, list, isAnswered: isListNew || failedAt === place });
  useHoldWhileWaiting(regionRef, Object.values(presses).filter(isSaving));

  // Kept, since the page is drawn again for every piece of a reply that runs behind it.
  const drawnRows = useMemo(() => JSON.stringify(list?.reminders), [list]);
  const hasRows = list !== undefined && list.reminders.length > 0;
  const isAnswered = list !== undefined || shownProblem !== undefined;
  const line = lineOfNotifications(push, { hasRows, isAnswered });
  const failedPresses = keptOf(presses, (one) => !isSaving(one));
  const refusePressTooSoon = useRestAfterChange(
    JSON.stringify([
      [drawnRows, shownProblem, isLoginEnded, isGone, open.id, failedPresses, isFormOpen],
      [line, push?.device, push?.settings?.devicesOn, push?.settings?.quietHours],
    ]),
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
    const key = reminder?.id ?? 'new';
    const opened = { key, place, reminder, scrollTop, pressNumber: rowPresses.beginPress() };
    const wasLaidAside = forms.some((one) => one.key === key);
    flushSync(() => formActs.open(opened));
    // A new one takes the focus itself.
    if (wasLaidAside) fieldInSight(regionRef.current)?.focus();
    // A press that waits, or got no answer, can have been saved.
    formStep.add(() => cancelForm(opened, true));
  }

  /** The focus goes back to the button that opened the form. */
  function cancelForm({ key, reminder, scrollTop }: OpenForm, mayBeSaved: boolean) {
    const showsRing = document.activeElement?.matches(':focus-visible') === true;
    flushSync(() => formActs.drop(key));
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

  function showSaved(key: string, stored: Reminder, showsRing: boolean) {
    const placeNow = formActs.placeInSight(key);
    flushSync(() => {
      formActs.drop(key);
      if (placeNow) setOpen({ place: placeNow, id: stored.id });
    });
    if (!placeNow) {
      // The owner is elsewhere by now, so the focus stays.
      unseen.tell(resultOfSaving(stored));
      rowPresses.tell(resultOfSaving(stored));
      return;
    }
    formStep.leave();
    // Another device can have taken it out of the list by now.
    const row = rowOf(stored.id)?.querySelector('button');
    (row ?? regionRef.current)?.focus({ focusVisible: showsRing });
    rowPresses.tell(resultOfSaving(stored));
  }

  // A problem or a line that goes takes its button with it, and the focus that this had. A form that is
  // laid aside does too, but the browser takes the focus from an unseen field only a frame later.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change takes the focus once
  useEffect(() => {
    const { activeElement } = document;
    if (activeElement !== document.body && !activeElement?.closest('[hidden]')) return;
    regionRef.current?.focus({ focusVisible: false });
  }, [shownProblem, isLoginEnded, place, line]);

  // The New reminder of an empty list goes when a reminder comes, and another stands over the list.
  const isListEmpty = list?.reminders.length === 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change takes the focus once
  useEffect(() => {
    const region = regionRef.current;
    if (!region || document.activeElement !== document.body) return;
    (region.querySelector<HTMLElement>('.reminders-page-new') ?? region).focus();
  }, [isListEmpty]);

  function newButton(className: string) {
    return (
      <button
        type="button"
        className={`${className} reminders-page-new`}
        onClick={() => openForm()}
        onKeyDown={ignoreHeldEnter}
      >
        {wordOfNew}
      </button>
    );
  }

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
        hidden={!isInSight}
        data-is-switched={props.isSwitched || undefined}
      >
        {forms.map((form) => (
          <div key={form.key} className="all-memories" hidden={form !== formInSight}>
            <ReminderForm
              isInSight={form === formInSight}
              reminder={list?.reminders.find(({ id }) => id === form.reminder?.id) ?? form.reminder}
              api={props.api}
              onTouched={(isTouched) => formActs.noteTouched(form.key, isTouched)}
              hasLoginEnded={isLoginAwaited}
              readAgain={props.readAgain}
              onStored={keepStored}
              onSaved={(stored, showsRing) => showSaved(form.key, stored, showsRing)}
              onSavedAfterLeaving={(stored) =>
                rowPresses.tellLater(form.pressNumber, resultOfSaving(stored))
              }
              onFailedAfterLeaving={(words, isSaveUnknown) => {
                rowPresses.tellLater(form.pressNumber, resultOfFailure(words, isSaveUnknown));
                if (isSaveUnknown) void props.readAgain();
              }}
              onFailedUnseen={(words, isSaveUnknown) => {
                unseen.tell(resultOfFailure(words, isSaveUnknown));
                if (isSaveUnknown) void props.readAgain();
              }}
              onCancel={(mayBeSaved) => cancelForm(form, mayBeSaved)}
            />
          </div>
        ))}
        {/* Kept under a form only for an open setting, so that what stands in it stays. */}
        {isInSight && (!isFormOpen || isQuietOpen) && (
          <div className="all-memories" hidden={isFormOpen}>
            <PageViewsRow
              view="reminders"
              onOpenView={props.onOpenView}
              isStaying={isNewLaidAside && !isListEmpty}
            >
              {!isListEmpty && newButton('all-memories-export')}
            </PageViewsRow>
            {(isLoginEnded || shownProblem) && (
              <div className="all-memories-notice">
                {isLoginEnded ? (
                  <LoginEndedLine />
                ) : (
                  <LoadFailure sentence="The reminders did not load." onRetry={onRetry} />
                )}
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
            {line && (
              <RemindersPageLine
                line={line}
                onlyHere="Reminders show only here."
                onTurnOn={() => {
                  if (!refusePressTooSoon()) goToNotifications(regionRef.current);
                }}
                onLeaveOff={() => {
                  if (!refusePressTooSoon()) push?.leaveOff();
                }}
              />
            )}
            {isListEmpty && (
              <>
                <p className="all-memories-lead">No reminders yet.</p>
                {newButton('quiet-button')}
              </>
            )}
            {hasRows && (
              <>
                <p className="all-memories-muted">Times are Kolkata time.</p>
                <ReminderList
                  reminders={list.reminders}
                  openId={open.id}
                  markedId={markedId}
                  laidAsideIds={formKeys}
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
            {push && isAnswered && (
              <ReminderNotifications
                push={push}
                refusePressTooSoon={refusePressTooSoon}
                isLoginEnded={isLoginEnded}
                noteForm={noteQuietForm}
                say={sayOfSetting}
                takeBack={props.takeBack}
              />
            )}
          </div>
        )}
      </div>
      {isInSight && !formInSight && (last?.hasStrip || unseen.hasStrip) && (
        <RemindersPageStrip result={unseen.result ?? last?.result} />
      )}
    </>
  );
}

function resultOfSaving(stored: Reminder): PressResult {
  return { act: 'Reminder set:', words: `${stored.words}, ${linesUnderWords(stored)[0]}` };
}

function resultOfFailure(words: string, isSaveUnknown: boolean): PressResult {
  const act = isSaveUnknown ? 'It is not known whether this was saved:' : 'Not saved:';
  return { act, words, isRefused: true };
}

function fieldInSight(region: HTMLElement | null) {
  return region?.querySelector<HTMLElement>('.all-memories:not([hidden]) .reminder-form-field');
}

function isSaving({ state }: RowPress): boolean {
  return state === 'saving';
}
