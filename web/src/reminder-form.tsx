import {
  type KeyboardEvent,
  type SubmitEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AlertMark } from './alert-mark.tsx';
import { ignoreHeldEnter } from './chat-list-rows.tsx';
import { showFromStart } from './memory-correction.tsx';
import { MemoryText } from './memory-text.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import { useTakesLong } from './remembered-line.tsx';
import { isEnded } from './reminder-row-acts.ts';
import { isSurelyNotSaved } from './reminder-row-presses.ts';
import type { Reminder, RemindersApi, ReminderWish } from './reminders-types.ts';
import type { Answer } from './types.ts';
// The sentence over the buttons and the buttons have the build of the correction of a memory.
import './memory-correction.css';
import './reminder-form.css';

const REPEATS: { repeat: Reminder['repeat']; words: string }[] = [
  { repeat: 'none', words: 'Does not repeat' },
  { repeat: 'day', words: 'Every day' },
  { repeat: 'week', words: 'Every week' },
  { repeat: 'month', words: 'Every month' },
  { repeat: 'year', words: 'Every year' },
];
// From 1 for Monday.
const WEEK_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const MINUTE_MILLISECONDS = 60_000;
const HOUR_MILLISECONDS = 60 * MINUTE_MILLISECONDS;
// All the year, and the server takes a day and a time for those of Kolkata on any device.
const KOLKATA_AHEAD_MILLISECONDS = 5.5 * HOUR_MILLISECONDS;

/** Why a press was not saved. `lost`: the server can have saved it. */
type Problem = { kind: 'refused'; sentence: string } | { kind: 'failed' } | { kind: 'lost' };

type ReminderFormProps = {
  reminder?: Reminder; // the one to edit, as the list has it now
  api: RemindersApi;
  hasLoginEnded: boolean; // by the last read of the page
  isInSight: boolean; // a step to another place can lay it aside, also while its press waits
  /** Whether something was changed here or sent, so that a step to another place keeps the form. */
  onTouched(isTouched: boolean): void;
  readAgain(): Promise<void>; // finds out whether the login has ended
  /** Once the server has it, also when the form was left meanwhile. */
  onStored(stored: Reminder): Promise<void>;
  onSaved(stored: Reminder, showsRing: boolean): void;
  // In their place once the form was left while the press waited.
  onSavedAfterLeaving(stored: Reminder): void;
  onFailedAfterLeaving(words: string, isSaveUnknown: boolean): void;
  /** The form says it too, but nobody sees it there now. */
  onFailedUnseen(words: string, isSaveUnknown: boolean): void;
  onCancel(mayBeSaved: boolean): void;
};

/** One form for a new reminder and for a change, in the place of the list. */
export function ReminderForm(allProps: ReminderFormProps) {
  const { reminder, api, hasLoginEnded, isInSight, ...props } = allProps;
  const [createId] = useState(() => crypto.randomUUID());
  // As it was when the form opened, since a saved one is in the list before the form goes.
  const [isSetAgain] = useState(() => reminder !== undefined && isEnded(reminder));
  const saveWord = reminder && !isSetAgain ? 'Save changes' : 'Set reminder';
  const editName = isSetAgain ? 'Set reminder again' : 'Edit reminder';
  const [first] = useState<ReminderWish>(() => ({ words: '', repeat: 'none', ...soon() }));
  // A field that the owner did not touch goes along with a change from another device.
  const [touched, setTouched] = useState<Partial<ReminderWish>>({});
  const { words, day, time, repeat } = { ...(reminder ?? first), ...touched };
  const storedWeekDays = reminder && weekDaysApartFromDay(reminder);
  const weekDays = touched.weekDays ?? storedWeekDays ?? weekDaysOf(day);
  const [problem, setProblem] = useState<Problem>();
  const [pressNumber, setPressNumber] = useState(0);
  const [isSaving, setIsSaving] = useState(false);
  const takesLong = useTakesLong(isSaving);
  // An earlier press of this form got no answer.
  const [mayBeSaved, setMayBeSaved] = useState(false);
  const id = useId();
  const isLeftRef = useRef(false);
  // A press that waits keeps the props of its time, and the form can have been opened again since.
  const latestRef = useRef({ isInSight, props });
  const wordsRef = useRef<HTMLInputElement>(null);
  const problemRef = useRef<HTMLDivElement>(null);
  const buttonsRef = useRef<HTMLDivElement>(null);
  // When the buttons came, or a sentence moved them.
  const buttonsMovedAtRef = useRef(Number.NEGATIVE_INFINITY);
  const hasProblem = hasLoginEnded || problem !== undefined;
  const stored = { ...(reminder ?? first), weekDays: storedWeekDays ?? weekDaysOf(day) };
  const isSameAsStored = (name: keyof ReminderWish) =>
    JSON.stringify(touched[name]) === JSON.stringify(stored[name]);
  const touchedNames = Object.keys(touched) as (keyof ReminderWish)[];
  const isTouched = pressNumber > 0 || !touchedNames.every(isSameAsStored);
  const { onTouched } = props;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change is told once
  useLayoutEffect(() => onTouched(isTouched), [isTouched]);

  useEffect(() => {
    isLeftRef.current = false;
    return () => {
      isLeftRef.current = true;
    };
  }, []);

  useLayoutEffect(() => {
    latestRef.current = { isInSight, props };
  });

  useLayoutEffect(() => {
    const field = wordsRef.current;
    field?.setSelectionRange(field.value.length, field.value.length);
    field?.focus();
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each press brings its sentence anew
  useLayoutEffect(() => {
    buttonsMovedAtRef.current = performance.now();
    if (!hasProblem || !problemRef.current) return;
    // The buttons under the sentence come into view with it where there is room for both.
    buttonsRef.current?.scrollIntoView({ block: 'nearest' });
    showFromStart(problemRef.current);
  }, [hasProblem, problem]);

  function touch(values: Partial<ReminderWish>) {
    setTouched((before) => ({ ...before, ...values }));
  }

  /** Steady presses at one place are all meant for what stood there before. */
  function isPressTooSoon(): boolean {
    if (!isPressTooSoonAfter(buttonsMovedAtRef.current)) return false;
    buttonsMovedAtRef.current = performance.now();
    return true;
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (isSaving || isPressTooSoon()) return;
    const showsRing = document.activeElement?.matches(':focus-visible') === true;
    setIsSaving(true);
    setPressNumber(pressNumber + 1);
    const wish: ReminderWish = { words, day, time, repeat };
    if (repeat === 'week') wish.weekDays = weekDays;
    const answer = reminder ? await api.changeReminder(reminder.id, wish) : await make(wish);

    if (answer.ok) {
      await props.onStored(answer.value);
      if (isLeftRef.current) latestRef.current.props.onSavedAfterLeaving(answer.value);
      else props.onSaved(answer.value, showsRing);
      return;
    }
    if (answer.failure.kind === 'login-ended') await props.readAgain();
    const newProblem = problemOf(answer);
    // What was refused now can still have been saved by the press before.
    const isSaveUnknown =
      newProblem.kind === 'lost' || (newProblem.kind === 'failed' && mayBeSaved);
    const latest = latestRef.current;
    if (isLeftRef.current) {
      latest.props.onFailedAfterLeaving(words, isSaveUnknown);
      return;
    }
    if (!latest.isInSight) latest.props.onFailedUnseen(words, isSaveUnknown);
    setMayBeSaved(mayBeSaved || isSaveUnknown);
    setProblem(isSaveUnknown ? { kind: 'lost' } : newProblem);
    setIsSaving(false);
  }

  /**
   * With the same `createId` the server gives what an earlier press made, as it was sent then. What
   * the owner has changed since is saved over it.
   */
  async function make(wish: ReminderWish): Promise<Answer<Reminder>> {
    const answer = await api.createReminder({ ...wish, createId });
    if (!answer.ok || !mayBeSaved || isAsWished(answer.value, wish)) return answer;
    return api.changeReminder(answer.value.id, wish);
  }

  function cancel() {
    // What was sent can no longer be taken back.
    if (!isSaving) props.onCancel(mayBeSaved);
  }

  function pressKey(event: KeyboardEvent) {
    // Else the Enter that opened the form would send it.
    ignoreHeldEnter(event);
    // Safari reports the key that ends the word of an input method only by its key code.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') cancel();
  }

  function toggleWeekDay(weekDay: number) {
    if (isSaving) return;
    const isChosen = weekDays.includes(weekDay);
    touch({
      weekDays: isChosen
        ? weekDays.filter((one) => one !== weekDay)
        : [...weekDays, weekDay].sort(),
    });
  }

  return (
    <form
      className="reminder-form"
      aria-label={reminder ? editName : 'New reminder'}
      onSubmit={save}
      onKeyDown={pressKey}
    >
      <div className="reminder-form-part">
        <label className="reminder-form-label" htmlFor={`${id}-words`}>
          What
        </label>
        <input
          id={`${id}-words`}
          ref={wordsRef}
          className="reminder-form-field"
          type="text"
          aria-describedby={reminder?.madeBesideOtherText ? `${id}-beside` : undefined}
          required
          maxLength={200}
          dir="auto"
          translate="no"
          autoComplete="off"
          value={words}
          readOnly={isSaving}
          onChange={(event) => touch({ words: event.target.value })}
        />
        {reminder?.madeBesideOtherText && (
          <div id={`${id}-beside`} className="reminder-form-hint">
            <p>Set beside text that is not yours. Its words are:</p>
            {/* The field shows a part of long words, and no code for a hidden character. */}
            <p className="reminder-form-stored-words">
              <MemoryText text={reminder.words} />
            </p>
            <p>{saveWord} says that the words are right.</p>
          </div>
        )}
      </div>
      <div className="reminder-form-part">
        <div className="reminder-form-when">
          <div>
            <label className="reminder-form-label" htmlFor={`${id}-day`}>
              Day
            </label>
            <input
              id={`${id}-day`}
              className="reminder-form-field"
              type="date"
              required
              value={day}
              readOnly={isSaving}
              onChange={(event) => touch({ day: event.target.value })}
            />
          </div>
          <div>
            <label className="reminder-form-label" htmlFor={`${id}-time`}>
              Time
            </label>
            <input
              id={`${id}-time`}
              className="reminder-form-field"
              type="time"
              required
              value={time}
              readOnly={isSaving}
              onChange={(event) => touch({ time: event.target.value })}
            />
          </div>
        </div>
        <p className="reminder-form-hint">Times are Kolkata time.</p>
      </div>
      <div className="reminder-form-part">
        <label className="reminder-form-label" htmlFor={`${id}-repeat`}>
          Repeat
        </label>
        <div className="reminder-form-select">
          <select
            id={`${id}-repeat`}
            className="reminder-form-field"
            value={repeat}
            onChange={(event) => {
              // A select cannot be read only.
              if (!isSaving) touch({ repeat: event.target.value as Reminder['repeat'] });
            }}
          >
            {REPEATS.map((one) => (
              <option key={one.repeat} value={one.repeat}>
                {one.words}
              </option>
            ))}
          </select>
          <svg
            aria-hidden="true"
            width="20"
            height="20"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M5 8l5 5 5-5" />
          </svg>
        </div>
      </div>
      {repeat === 'week' && (
        <fieldset className="reminder-form-part reminder-form-week">
          <legend className="reminder-form-label">On</legend>
          <div className="reminder-form-week-days">
            {WEEK_DAYS.map((name, index) => (
              <label key={name} className="reminder-form-week-day">
                <input
                  type="checkbox"
                  aria-label={name}
                  checked={weekDays.includes(index + 1)}
                  onChange={() => toggleWeekDay(index + 1)}
                />
                {name.slice(0, 3)}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {hasProblem && (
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
              <span>
                {hasLoginEnded ? LOGIN_ENDED : problem && sentenceOf(problem, saveWord, !reminder)}
              </span>
            </p>
          </div>
        </div>
      )}
      {hasLoginEnded && (
        <button
          type="button"
          className="quiet-button reminder-form-login"
          onClick={() => location.reload()}
        >
          Log in again
        </button>
      )}
      <div ref={buttonsRef} className="memory-correction-buttons">
        <button
          type="button"
          className="memory-correction-button"
          data-act="cancel"
          aria-disabled={takesLong}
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
          data-word={saveWord}
          aria-disabled={takesLong}
        >
          {takesLong ? 'Saving' : saveWord}
        </button>
      </div>
    </form>
  );
}

const LOGIN_ENDED = 'Your login has ended. Logging in again drops what you typed here.';

/** The next full hour that is at least 30 minutes away. */
function soon(): Pick<ReminderWish, 'day' | 'time'> {
  const earliest = Date.now() + 30 * MINUTE_MILLISECONDS + KOLKATA_AHEAD_MILLISECONDS;
  const fullHour = Math.ceil(earliest / HOUR_MILLISECONDS) * HOUR_MILLISECONDS;
  const text = new Date(fullHour).toISOString();
  return { day: text.slice(0, 10), time: text.slice(11, 16) };
}

/** None while the field of the day is empty. */
function weekDaysOf(day: string): number[] {
  if (day === '') return [];
  // A date counts from 0 for Sunday.
  return [new Date(`${day}T00:00:00Z`).getUTCDay() || 7];
}

/** None where the only one goes along with the day. */
function weekDaysApartFromDay({ day, weekDays }: Reminder): number[] | undefined {
  if (weekDays === null || weekDays.join() === weekDaysOf(day).join()) return undefined;
  return weekDays;
}

function isAsWished(stored: Reminder, wish: ReminderWish): boolean {
  return (
    stored.state !== 'deleted' &&
    stored.words === wish.words.trim() &&
    stored.day === wish.day &&
    stored.time === wish.time &&
    stored.repeat === wish.repeat &&
    (stored.weekDays ?? []).join() === (wish.weekDays ?? []).join()
  );
}

function problemOf({ failure }: Extract<Answer<Reminder>, { ok: false }>): Problem {
  if (!isSurelyNotSaved(failure)) return { kind: 'lost' };
  // Something in front of the server gives no sentence of its own.
  if (failure.kind !== 'refused' || failure.body === undefined) return { kind: 'failed' };
  return { kind: 'refused', sentence: failure.sentence };
}

function sentenceOf(problem: Problem, saveWord: string, isNew: boolean): string {
  if (problem.kind === 'refused') return problem.sentence;
  if (problem.kind === 'failed') return `Not saved. Press ${saveWord} to try again.`;
  const again = `Whether it was saved is not known. Press ${saveWord} again`;
  return isNew ? `${again}; it is not set twice.` : `${again}.`;
}
