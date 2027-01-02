import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { AlertMark } from './alert-mark.tsx';
import type { FormStep, LoopsPlace, RemindersPlace } from './chat-address.ts';
import { ignoreHeldEnter } from './chat-list-rows.tsx';
import { hasEnded } from './loop-form-fields.ts';
import type { Loop } from './loops-types.ts';
import type { StatusLineWords } from './one-memory.tsx';
import { useForms } from './reminders-page-forms.ts';
import { withCodes } from './shown-characters.ts';

type LoopEditProps = StatusLineWords & {
  loopId: string;
  place: LoopsPlace | RemindersPlace; // of the app, a new object at each step
  loop: Loop | undefined; // as it was read last
  isGone: boolean;
  regionRef: RefObject<HTMLElement | null>; // what scrolls
  noteForm(isOpen: boolean, loopId: string): void;
  formStep: FormStep;
  /** Shows the loop as the answer has it, and reads it and its runs anew. */
  noteChanged(loop: Loop): void;
  readAgain(): Promise<void>;
};

/** In the place of the loop, for Edit or for Set again. */
type OpenForm = {
  key: 'edit';
  place: LoopsPlace; // where it is in sight
  isTouched?: boolean;
  loop: Loop; // as it was at the press
  scrollTop: number; // of the page of the loop
};

/** A press in a form that Back had closed before the answer came. */
type LateFailure = {
  isSaveUnknown: boolean;
  version: number; // of the loop that the form began with
};

export type LoopEdit = ReturnType<typeof useLoopEdit>;

/** Opens and closes the form of a loop on its page. */
export function useLoopEdit(props: LoopEditProps) {
  const { loopId, place, loop: shownLoop, isGone, regionRef, say, takeBack } = props;
  const { noteForm, formStep, noteChanged, readAgain } = props;
  const { forms, formInSight, ...formActs } = useForms<OpenForm>(place);
  const [form] = forms;
  const isLaidAside = form !== undefined && formInSight === undefined;
  const [lateFailure, setLateFailure] = useState<LateFailure>();
  const isLeftRef = useRef(false);
  const saidRef = useRef('');

  useEffect(() => {
    isLeftRef.current = false;
    return () => {
      isLeftRef.current = true;
      takeBack(saidRef.current);
    };
  }, [takeBack]);

  const isOpen = form !== undefined;
  useEffect(() => {
    if (!isOpen) return;
    noteForm(true, loopId);
    return () => noteForm(false, loopId);
  }, [isOpen, loopId, noteForm]);

  // Nothing can be saved in an edit of a loop that was deleted meanwhile, or in any form of one that
  // is gone. A form in sight stays all the same, and the server answers its press.
  const isDeletedSince =
    form !== undefined && !hasEnded(form.loop) && shownLoop?.state === 'deleted';
  const isOver = isLaidAside && (isGone || isDeletedSince);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the loop is found gone
  useLayoutEffect(() => {
    if (isOver) formActs.drop('edit');
  }, [isOver]);

  function open(loop: Loop) {
    const region = regionRef.current;
    const scrollTop = region?.scrollTop ?? 0;
    // One that was laid aside goes on with the loop that it began with.
    const opened: OpenForm = { key: 'edit', place, loop: form?.loop ?? loop, scrollTop };
    takeBack(saidRef.current);
    setLateFailure(undefined);
    flushSync(() => formActs.open(opened));
    if (region) region.scrollTop = 0;
    // A new form takes the focus itself.
    if (isLaidAside) region?.querySelector<HTMLElement>('.loop-form .reminder-form-field')?.focus();
    // A press that waits, or got no answer, can have been saved.
    formStep.add(() => close(opened, true));
  }

  /** The focus goes back to the button that opened the form. */
  function close(closed: OpenForm, mayBeSaved: boolean) {
    const showsRing = document.activeElement?.matches(':focus-visible') === true;
    flushSync(() => formActs.drop('edit'));
    const region = regionRef.current;
    if (region) region.scrollTop = closed.scrollTop;
    // The loop can be gone meanwhile.
    const opener = region?.querySelector<HTMLElement>('.one-loop-edit');
    (opener ?? region)?.focus({ focusVisible: showsRing });
    formStep.leave();
    if (mayBeSaved) void readAgain();
  }

  function tellSaved(edited: Loop, stored: Loop) {
    saidRef.current = savedWords(edited, stored);
    say(saidRef.current);
  }

  /** The loop shows from its top, where its name and its state are. */
  function showSaved(stored: Loop) {
    if (!form) return;
    const isFormInSight = formActs.placeInSight('edit') !== undefined;
    flushSync(() => {
      formActs.drop('edit');
      // Of an earlier form, whose press was answered while this one was open.
      setLateFailure(undefined);
      noteChanged(stored);
    });
    tellSaved(form.loop, stored);
    // The owner is elsewhere by now, so the focus and the history stay.
    if (!isFormInSight) return;
    if (regionRef.current) regionRef.current.scrollTop = 0;
    regionRef.current?.focus({ focusVisible: false });
    formStep.leave();
  }

  function noteSavedLate(stored: Loop) {
    if (isLeftRef.current || !form) return;
    noteChanged(stored);
    tellSaved(form.loop, stored);
  }

  async function noteFailedLate(isSaveUnknown: boolean) {
    if (isLeftRef.current || !form) return;
    // First, since it can show that the press was saved after all.
    await readAgain();
    if (!isLeftRef.current) setLateFailure({ isSaveUnknown, version: form.loop.version });
  }

  return {
    form,
    isInSight: formInSight !== undefined,
    isLaidAside,
    lateFailure,
    open,
    noteTouched: (isTouched: boolean) => formActs.noteTouched('edit', isTouched),
    cancel: (mayBeSaved: boolean) => formInSight && close(formInSight, mayBeSaved),
    showSaved,
    noteSavedLate,
    noteFailedLate: (isSaveUnknown: boolean) => void noteFailedLate(isSaveUnknown),
  };
}

type EditButtonProps = {
  loop: Loop;
  edit: LoopEdit;
  isHeld: boolean; // another press waits for its answer
  isHeldLong: boolean; // long enough to be seen
};

/** One button for both words, so that it keeps the focus as the loop ends. */
export function EditButton({ loop, edit, isHeld, isHeldLong }: EditButtonProps) {
  const { form, isLaidAside } = edit;
  const word = form && isLaidAside ? `Go on with ${wordOfEdit(form.loop)}` : wordOfEdit(loop);
  return (
    <button
      type="button"
      className="quiet-button one-loop-act one-loop-edit"
      aria-disabled={isHeld}
      data-held={isHeldLong || undefined}
      data-word={word}
      onClick={() => {
        if (!isHeld) edit.open(loop);
      }}
      onKeyDown={ignoreHeldEnter}
    >
      {word}
    </button>
  );
}

/** What became of a press after Back had closed its form, where nobody saw the answer. */
export function EditFailure({ loop, edit }: { loop: Loop; edit: LoopEdit }) {
  const { lateFailure } = edit;
  if (!lateFailure) return null;
  const { isSaveUnknown, version } = lateFailure;
  // The page shows what was saved.
  if (isSaveUnknown && loop.version !== version) return null;
  return (
    <p className="chat-list-failure-line one-loop-failure" role="alert">
      <AlertMark />
      <span>
        {isSaveUnknown
          ? 'Whether it was saved is not known. Check the loop.'
          : `Not saved. Press ${wordOfEdit(loop)} to try again.`}
      </span>
    </p>
  );
}

function wordOfEdit(loop: Loop): string {
  return hasEnded(loop) ? 'Set again' : 'Edit';
}

/** Of a loop that stays paused no run is promised. */
function savedWords(edited: Loop, stored: Loop): string {
  const name = withCodes(stored.name);
  if (!hasEnded(edited)) return `Saved: ${name}`;
  if (stored.pauseReason === null) return `Loop started: ${name}`;
  return `Set again: ${name}. It stays paused until you press Resume.`;
}
