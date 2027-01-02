import {
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type SubmitEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { AlertMark } from './alert-mark.tsx';
import { ignoreHeldEnter } from './chat-list-rows.tsx';
import { showFromStart } from './memory-correction.tsx';
import { isInSight } from './memory-pin.tsx';
import type { StatusLineWords } from './one-memory.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import { useTakesLong } from './remembered-line.tsx';
import { isSurelyNotSaved } from './reminder-row-presses.ts';
import type { Answer, Failure } from './types.ts';
// The fields have the build of those of the reminder form, and the buttons and the sentence over
// them that of the correction of a memory.
import './memory-correction.css';
import './reminder-form.css';
import './setting-in-place.css';

const SAVED = 'Saved.';
const NOT_KNOWN = 'Whether it was saved is not known. Press Save again.';
const NOT_SAVED = 'Not saved. Press Save to try again.';
const LOGIN_ENDED = 'Your login has ended. Logging in again drops what you typed here.';

/** Why a press was not saved. */
type Problem = { sentence: string; isLoginEnded: boolean };

type SettingInPlaceProps = StatusLineWords & {
  name: string; // of the form
  sentence: string; // how it stands now
  openWord: string;
  beside?: ReactNode; // a button that stands beside the one that opens
  // Drawn while the setting is open. What they hold is taken as they come, and read by their names.
  fields(isSaving: boolean): ReactNode;
  save(values: FormData): Promise<Answer<undefined>>;
  /** What the page read last, which the sentence is made from. Each read that worked gives another. */
  lastRead: unknown;
  /** The page reads what is saved, and gives the new sentence. */
  readAgain(): Promise<void>;
  /** Whether what these fields held is what the page now shows as saved. */
  showsSaved(values: FormData): boolean;
  onLoginEnded(): void;
  noteForm(isOpen: boolean): void;
};

/** A sentence with a quiet button, which opens its fields where the button was. */
export function SettingInPlace(props: SettingInPlaceProps) {
  const { name, sentence, openWord, beside, noteForm, say, takeBack } = props;
  const sentenceId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const [pressNumber, setPressNumber] = useState(0);
  const [isSaving, setIsSaving] = useState(false);
  const takesLong = useTakesLong(isSaving);
  // The server has answered that it is saved, and the page is being read.
  const [isStored, setIsStored] = useState(false);
  // An answer of this opening was lost, so the server can have more than the page shows.
  const isAnswerLostRef = useRef(false);
  // What was sent and got no answer, while the fields still hold it, and what was read by then.
  const lostRef = useRef<{ values: FormData; readBefore: unknown }>(undefined);
  const lastReadRef = useRef(props.lastRead);
  // Goes up when the fields go, so that a late end of a read leaves a later opening alone.
  const openingRef = useRef(0);
  // Goes up when the fields are to take what was read anew.
  const [drawNumber, setDrawNumber] = useState(0);
  // A field was changed by hand, or the fields were sent.
  const isTouchedRef = useRef(false);
  const sentenceRef = useRef<HTMLParagraphElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const problemRef = useRef<HTMLDivElement>(null);
  const buttonsRef = useRef<HTMLDivElement>(null);
  // When a button took the place of another, or a sentence moved the buttons.
  const buttonsMovedAtRef = useRef(Number.NEGATIVE_INFINITY);
  const isLeftRef = useRef(false);
  const saidRef = useRef('');

  useEffect(() => {
    isLeftRef.current = false;
    return () => {
      isLeftRef.current = true;
      takeBack(saidRef.current);
    };
  }, [takeBack]);

  useEffect(() => {
    if (!isOpen) return;
    noteForm(true);
    return () => noteForm(false);
  }, [isOpen, noteForm]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each of these puts a button elsewhere
  useLayoutEffect(() => {
    buttonsMovedAtRef.current = performance.now();
  }, [isOpen, openWord]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    // The buttons first, so that the field wins where there is no room for both.
    buttonsRef.current?.scrollIntoView({ block: 'nearest' });
    formRef.current?.querySelector<HTMLElement>('input, select, textarea')?.focus();
  }, [isOpen]);

  useLayoutEffect(() => {
    lastReadRef.current = props.lastRead;
  });

  // A read after a lost answer, or a later one, can show that it was saved after all. What was read
  // before can hold the same values while the server has others.
  useEffect(() => {
    const lost = lostRef.current;
    if (!lost || !isOpen || isSaving) return;
    if (props.lastRead === lost.readBefore || !props.showsSaved(lost.values)) return;
    lostRef.current = undefined;
    // Outside the effect, since the fields are taken away at once.
    queueMicrotask(closeAsSaved);
  });

  // Each answer brings its sentence anew.
  useLayoutEffect(() => {
    if (!problem || !problemRef.current) return;
    buttonsMovedAtRef.current = performance.now();
    // The buttons under the sentence come into view with it where there is room for both.
    buttonsRef.current?.scrollIntoView({ block: 'nearest' });
    showFromStart(problemRef.current);
  }, [problem]);

  /** Steady presses at one place are all meant for what stood there before. */
  function isPressTooSoon(): boolean {
    if (!isPressTooSoonAfter(buttonsMovedAtRef.current)) return false;
    buttonsMovedAtRef.current = performance.now();
    return true;
  }

  /** A button here can have come under the finger that pressed in the fields. */
  function holdPressTooSoon(event: MouseEvent) {
    if (!isPressTooSoon()) return;
    event.preventDefault();
    event.stopPropagation();
  }

  function open() {
    // Of any setting, since the status line does not tell the same words twice.
    takeBack(SAVED);
    isAnswerLostRef.current = false;
    lostRef.current = undefined;
    isTouchedRef.current = false;
    setProblem(undefined);
    setIsOpen(true);
  }

  /** Takes the fields away. With `takesFocus` the focus goes back to the button that opened them. */
  function close(takesFocus: boolean, preventScroll = false) {
    const showsRing = document.activeElement?.matches(':focus-visible') === true;
    openingRef.current += 1;
    lostRef.current = undefined;
    flushSync(() => {
      setIsOpen(false);
      setIsSaving(false);
      setIsStored(false);
    });
    if (takesFocus) openRef.current?.focus({ focusVisible: showsRing, preventScroll });
  }

  /** A setting opened again during the read of its last save began with the values from before. */
  function drawFieldsAnew() {
    const form = formRef.current;
    if (!form || isTouchedRef.current) return;
    const focused = document.activeElement;
    flushSync(() => setDrawNumber((number) => number + 1));
    // The redraw takes the focus only from a field. The one of the same name gets it back.
    if (!focused || focused.isConnected) return;
    const field = form.elements.namedItem(focused.getAttribute('name') ?? '');
    (field as HTMLElement | null)?.focus();
  }

  function tellSaved() {
    saidRef.current = SAVED;
    say(SAVED);
  }

  function closeAsSaved() {
    // The owner can have gone elsewhere meanwhile.
    const { activeElement } = document;
    const takesFocus =
      activeElement === document.body || !!formRef.current?.contains(activeElement);
    // A later read can close the setting long after the owner has scrolled away from it.
    const region = formRef.current?.closest('.memories-page');
    const isSeen = !formRef.current || !region || isInSight(formRef.current, region);
    close(takesFocus, !isSeen);
    // Where the fields stood, the new sentence can be above the view.
    if (takesFocus && isSeen && sentenceRef.current) showFromStart(sentenceRef.current);
    tellSaved();
  }

  function cancel() {
    // What was sent can no longer be taken back, until the server has answered that it is saved.
    if (isSaving && !isStored) return;
    close(true);
    if (isStored && sentenceRef.current) showFromStart(sentenceRef.current);
    if (isStored) tellSaved();
    else if (isAnswerLostRef.current) void props.readAgain();
  }

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSaving || isPressTooSoon()) return;
    const values = new FormData(event.currentTarget);
    isTouchedRef.current = true;
    lostRef.current = undefined;
    setIsSaving(true);
    setPressNumber(pressNumber + 1);
    const opening = openingRef.current;
    const answer = await props.save(values);

    if (answer.ok) {
      setIsStored(true);
      // Also for a page that was left, since a return shows what was read last.
      await props.readAgain();
      if (isLeftRef.current) return;
      // Cancel or Escape has closed the setting, and it can be open again.
      if (openingRef.current !== opening) return drawFieldsAnew();
      closeAsSaved();
      return;
    }
    if (isLeftRef.current) return;
    const { failure } = answer;
    if (!isSurelyNotSaved(failure)) {
      isAnswerLostRef.current = true;
      lostRef.current = { values, readBefore: lastReadRef.current };
    }
    const isLoginEnded = failure.kind === 'login-ended';
    if (isLoginEnded) props.onLoginEnded();
    // It can be saved, or be another one by now. Also without a connection: a read that starts now
    // makes one that is still under way count for nothing, whose answer can be older than the press.
    else void props.readAgain();
    setProblem({ sentence: sentenceOf(failure), isLoginEnded });
    setIsSaving(false);
  }

  function pressKey(event: KeyboardEvent) {
    // Else the Enter that opened the setting would send it.
    ignoreHeldEnter(event);
    // Safari reports the key that ends the word of an input method only by its key code.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') cancel();
  }

  return (
    <div className="setting-in-place">
      <p ref={sentenceRef} id={sentenceId} className="setting-in-place-sentence">
        {sentence}
      </p>
      {isOpen ? (
        <form
          ref={formRef}
          className="reminder-form setting-in-place-form"
          aria-label={name}
          tabIndex={-1}
          onSubmit={save}
          onChange={() => {
            isTouchedRef.current = true;
            lostRef.current = undefined;
          }}
          onKeyDown={pressKey}
        >
          <Fragment key={drawNumber}>{props.fields(isSaving)}</Fragment>
          {problem && (
            // A new one for each answer, since a screen reader reads out an alert when it comes.
            // While the next press waits it keeps its room unseen, so that no button moves.
            <div
              key={isSaving ? 'waiting' : pressNumber}
              ref={problemRef}
              className="memory-correction-problem"
              role={isSaving ? undefined : 'alert'}
              data-waiting={isSaving || undefined}
            >
              <div className="chat-list-failure">
                <p className="chat-list-failure-line">
                  <AlertMark />
                  <span>{problem.sentence}</span>
                </p>
              </div>
            </div>
          )}
          {problem?.isLoginEnded && (
            <button
              type="button"
              className="quiet-button reminder-form-login"
              onClick={() => {
                if (!isPressTooSoon()) location.reload();
              }}
            >
              Log in again
            </button>
          )}
          <div ref={buttonsRef} className="memory-correction-buttons">
            <button
              type="button"
              className="memory-correction-button"
              data-act="cancel"
              aria-disabled={takesLong && !isStored}
              onClick={() => {
                if (!isPressTooSoon()) cancel();
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="memory-correction-button"
              data-act="save"
              data-word="Save"
              aria-disabled={takesLong}
            >
              {takesLong ? 'Saving' : 'Save'}
            </button>
          </div>
        </form>
      ) : (
        <div className="setting-in-place-buttons" onClickCapture={holdPressTooSoon}>
          <button
            ref={openRef}
            type="button"
            className="quiet-button"
            aria-describedby={sentenceId}
            onClick={open}
            onKeyDown={ignoreHeldEnter}
          >
            {openWord}
          </button>
          {beside}
        </div>
      )}
    </div>
  );
}

/** The server's own sentence stands as it is, with nothing around it. */
function sentenceOf(failure: Failure): string {
  if (failure.kind === 'login-ended') return LOGIN_ENDED;
  if (!isSurelyNotSaved(failure)) return NOT_KNOWN;
  // Something in front of the server gives no sentence of its own.
  if (failure.kind !== 'refused' || failure.body === undefined) return NOT_SAVED;
  return failure.sentence;
}
