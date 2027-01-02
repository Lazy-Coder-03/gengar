import {
  type KeyboardEvent,
  type ReactNode,
  type SubmitEvent,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AlertMark } from './alert-mark.tsx';
import { ignoreHeldEnter } from './chat-list-rows.tsx';
import {
  firstFields,
  hasEnded,
  isStoredAs,
  type LoopFields,
  lastDayLimits,
  startsRunAtOnce,
  wishOf,
  withinLimit,
} from './loop-form-fields.ts';
import type { Loop, LoopsApi, LoopWish } from './loops-types.ts';
import { showFromStart } from './memory-correction.tsx';
import { MemoryText } from './memory-text.tsx';
import { modelName } from './model-choice.ts';
import { isPressTooSoonAfter } from './press-pause.ts';
import { useTakesLong } from './remembered-line.tsx';
import { isSurelyNotSaved } from './reminder-row-presses.ts';
import type { Answer, Model } from './types.ts';
// The sentence over the buttons and the buttons have the build of the correction of a memory, and the
// fields that of the reminder form.
import './memory-correction.css';
import './reminder-form.css';
import './loop-form.css';

type Choice<Value> = { value: Value; words: string };

const WHENS: Choice<LoopFields['whenKind']>[] = [
  { value: 'interval', words: 'At an interval' },
  { value: 'times', words: 'At a set time' },
  { value: 'self', words: 'Gengar decides' },
];
const INTERVALS: Choice<number>[] = [
  { value: 15, words: '15 minutes' },
  { value: 30, words: '30 minutes' },
  { value: 60, words: '1 hour' },
  { value: 120, words: '2 hours' },
  { value: 180, words: '3 hours' },
  { value: 360, words: '6 hours' },
  { value: 720, words: '12 hours' },
];
const REPEATS: Choice<LoopFields['repeat']>[] = [
  { value: 'day', words: 'Every day' },
  { value: 'week', words: 'Every week' },
  { value: 'month', words: 'Every month' },
];
// From 1 for Monday.
const WEEK_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTH_DAYS = Array.from({ length: 31 }, (_, index) => ({
  value: index + 1,
  words: String(index + 1),
}));
// The cheapest first.
const MODELS_BY_COST: Model[] = ['haiku', 'sonnet', 'opus', 'fable'];
const MODELS = MODELS_BY_COST.map((model) => ({ value: model, words: modelName(model) }));

// The server's own sentence.
const CHANGED_MEANWHILE = 'Not saved. This loop was changed meanwhile.';
const AT_THE_LIMIT = 'At the limit it stops until the next month.';
const VERSION_OF_NEW_LOOP = 1;
const LOGIN_ENDED = 'Your login has ended. Logging in again drops what you typed here.';

/** Why a press was not saved. `lost`: the server can have saved it. */
type Problem = { kind: 'refused'; sentence: string } | { kind: 'failed' } | { kind: 'lost' };

type SaveWord = 'Start loop' | 'Save changes' | 'Set again';

type LoopFormProps = {
  loop?: Loop; // the one to edit, or to set again where it has ended or was deleted
  loopNow?: Loop; // the same as the page has read it last, since the form can have waited for long
  api: LoopsApi;
  hasLoginEnded: boolean; // by the last read of the page
  /** Whether something was changed here or sent, so that a step to another place keeps the form. */
  onTouched(isTouched: boolean): void;
  readAgain(): Promise<void>; // the page, which also finds out whether the login has ended
  onSaved(stored: Loop): void;
  // In their place once the form was left while the press waited.
  onSavedAfterLeaving(stored: Loop): void;
  onFailedAfterLeaving(isSaveUnknown: boolean): void;
  onCancel(mayBeSaved: boolean): void;
};

/** One form for a new loop, for a change and for Set again, in the place of the list or the loop. */
export function LoopForm(props: LoopFormProps) {
  const { api, hasLoginEnded, onTouched } = props;
  const [createId] = useState(() => crypto.randomUUID());
  // As it was when the form opened. A later one has another version and can have other words, and a
  // press must not be saved over a change that the form does not show.
  const [loop] = useState(props.loop);
  const isSetAgain = loop !== undefined && hasEnded(loop);
  const isEdit = loop !== undefined && !isSetAgain;
  const loopNow = props.loopNow ?? loop;
  // It stays paused until Resume, so nothing here may promise a run.
  const isPaused = loop !== undefined && loop.pauseReason !== null;
  let saveWord: SaveWord = 'Start loop';
  if (isPaused) saveWord = 'Set again';
  if (isEdit) saveWord = 'Save changes';
  // What the fields began with.
  const [first, setFirst] = useState(() => firstFields(loop, isSetAgain));
  const [fields, setFields] = useState(first);
  const limitForAll = useLimitForAll(api, (limit) => {
    setFirst(withinLimit(first, limit));
    // What was typed meanwhile stays.
    setFields((now) => (now.monthLimit === first.monthLimit ? withinLimit(now, limit) : now));
  });
  const [problem, setProblem] = useState<Problem>();
  const [pressNumber, setPressNumber] = useState(0);
  const [isSaving, setIsSaving] = useState(false);
  const takesLong = useTakesLong(isSaving);
  // What was sent without an answer. The server can have any of them.
  const [lostWishes, setLostWishes] = useState<LoopWish[]>([]);
  const id = useId();
  const isLeftRef = useRef(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const problemRef = useRef<HTMLDivElement>(null);
  const buttonsRef = useRef<HTMLDivElement>(null);
  // When the buttons came, or a field or a sentence moved them.
  const buttonsMovedAtRef = useRef(Number.NEGATIVE_INFINITY);
  const hasProblem = hasLoginEnded || problem !== undefined;
  const { whenKind, repeat } = fields;
  let runWords: string | undefined;
  if (!isEdit && !isPaused) runWords = 'The first run starts when you save.';
  if (isEdit && loopNow && startsRunAtOnce(loop, loopNow, wishOf(fields))) {
    runWords = 'A run starts when you save.';
  }

  useEffect(() => {
    isLeftRef.current = false;
    return () => {
      isLeftRef.current = true;
    };
  }, []);

  const isTouched = pressNumber > 0 || JSON.stringify(fields) !== JSON.stringify(first);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change is told once
  useLayoutEffect(() => onTouched(isTouched), [isTouched]);

  useLayoutEffect(() => {
    const field = nameRef.current;
    field?.setSelectionRange(field.value.length, field.value.length);
    field?.focus();
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each of these brings or takes fields
  useLayoutEffect(() => {
    buttonsMovedAtRef.current = performance.now();
  }, [whenKind, repeat, runWords]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each press brings its sentence anew
  useLayoutEffect(() => {
    buttonsMovedAtRef.current = performance.now();
    if (!hasProblem || !problemRef.current) return;
    // The buttons under the sentence come into view with it where there is room for both.
    buttonsRef.current?.scrollIntoView({ block: 'nearest' });
    showFromStart(problemRef.current);
  }, [hasProblem, hasLoginEnded, problem]);

  function change(values: Partial<LoopFields>) {
    // A select and a checkbox cannot be read only.
    if (!isSaving) setFields((before) => ({ ...before, ...values }));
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
    setIsSaving(true);
    setPressNumber(pressNumber + 1);
    const wish = wishOf(fields);
    const answer = await send(wish);

    if (answer.ok) {
      if (isLeftRef.current) props.onSavedAfterLeaving(answer.value);
      else props.onSaved(answer.value);
      return;
    }
    const newProblem = problemOf(answer);
    // What was refused now can still have been saved by the press before.
    const isSaveUnknown =
      newProblem.kind === 'lost' || (newProblem.kind === 'failed' && lostWishes.length > 0);
    if (isLeftRef.current) {
      props.onFailedAfterLeaving(isSaveUnknown);
      return;
    }
    const { failure } = answer;
    if (failure.kind === 'login-ended') await props.readAgain();
    // The server can have another loop than the page. Without a connection a read would fail as well.
    else if (failure.kind !== 'no-connection') void props.readAgain();
    if (newProblem.kind === 'lost') setLostWishes([...lostWishes, wish]);
    setProblem(isSaveUnknown ? { kind: 'lost' } : newProblem);
    setIsSaving(false);
  }

  /**
   * The same press once more is answered as saved. Where the fields were changed after a press without
   * an answer, what that press stored is no change of another device, and this one is saved over it.
   */
  async function send(wish: LoopWish): Promise<Answer<Loop>> {
    if (!loop) {
      const made = await api.createLoop({ ...wish, createId });
      // With the same `createId` the server gives what an earlier press made, as it stands now.
      if (!made.ok || lostWishes.length === 0 || isStoredAs(made.value, wish)) return made;
      // Where another device has changed it since, the server refuses the version of a new loop.
      const version = hasStoredLostWish(made.value) ? made.value.version : VERSION_OF_NEW_LOOP;
      return api.changeLoop(made.value.id, { ...wish, version });
    }
    const answer = isSetAgain
      ? await api.setLoopAgain(loop.id, wish)
      : await api.changeLoop(loop.id, { ...wish, version: loop.version });
    if (answer.ok || !isConflict(answer) || lostWishes.length === 0) return answer;
    const stored = await api.readLoop(loop.id);
    if (!stored.ok || !hasStoredLostWish(stored.value)) return answer;
    return api.changeLoop(loop.id, { ...wish, version: stored.value.version });
  }

  function hasStoredLostWish(stored: Loop): boolean {
    return lostWishes.some((lost) => isStoredAs(stored, lost));
  }

  function cancel() {
    // What was sent can no longer be taken back.
    if (!isSaving) props.onCancel(lostWishes.length > 0);
  }

  function pressKey(event: KeyboardEvent) {
    // Else the Enter that opened the form would send it. In the task a held one makes lines.
    if (!(event.target instanceof HTMLTextAreaElement)) ignoreHeldEnter(event);
    // Safari reports the key that ends the word of an input method only by its key code.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') cancel();
  }

  let formName = 'New loop';
  if (isEdit) formName = 'Edit loop';
  if (isSetAgain) formName = 'Set loop again';
  return (
    <form
      className="reminder-form loop-form"
      aria-label={formName}
      tabIndex={-1}
      onSubmit={save}
      onKeyDown={pressKey}
    >
      <div className="reminder-form-part">
        <label className="reminder-form-label" htmlFor={`${id}-name`}>
          Name
        </label>
        <input
          id={`${id}-name`}
          ref={nameRef}
          className="reminder-form-field"
          type="text"
          required
          dir="auto"
          translate="no"
          autoComplete="off"
          value={fields.name}
          readOnly={isSaving}
          onChange={(event) => change({ name: event.target.value })}
        />
      </div>
      <div className="reminder-form-part">
        <label className="reminder-form-label" htmlFor={`${id}-task`}>
          Task
        </label>
        <div className="loop-form-grow" data-text={fields.task}>
          <textarea
            id={`${id}-task`}
            className="loop-form-task"
            aria-describedby={
              loop?.madeBesideOtherText ? `${id}-task-hint ${id}-beside` : `${id}-task-hint`
            }
            required
            dir="auto"
            translate="no"
            autoComplete="off"
            value={fields.task}
            readOnly={isSaving}
            onChange={(event) => change({ task: event.target.value })}
          />
        </div>
        <p id={`${id}-task-hint`} className="reminder-form-hint">
          It can read your code and run commands, as a chat can. It cannot look at web pages, mail
          or a calendar.
        </p>
        {loop?.madeBesideOtherText && (
          <StoredWords id={`${id}-beside`} loop={loop} saveWord={saveWord} />
        )}
      </div>
      <SelectField
        label="When"
        choices={WHENS}
        value={whenKind}
        onChoose={(value) => change({ whenKind: value })}
      />
      {/* A new one for each kind, so that it fades in. */}
      <div key={whenKind} className="loop-form-when loop-form-fade">
        {whenKind === 'interval' && (
          <SelectField
            label="Every"
            choices={INTERVALS}
            value={fields.minutes}
            hint={runWords}
            onChoose={(minutes) => change({ minutes })}
          />
        )}
        {whenKind === 'times' && (
          <SetTimesFields fields={fields} isReadOnly={isSaving} onChange={change} />
        )}
        {whenKind === 'self' && (
          <>
            <p className="reminder-form-hint">
              After each run it sets the next one, from 15 minutes to 7 days ahead.
            </p>
            {isEdit && runWords && <p className="reminder-form-hint">{runWords}</p>}
          </>
        )}
      </div>
      <h2 className="loop-form-heading">Limits</h2>
      <SelectField
        label="Model"
        choices={MODELS}
        value={fields.model}
        hint="Haiku costs least. With the others a few runs can reach the limit."
        onChoose={(model) => change({ model })}
      />
      <InputField
        label="Dollars a month"
        hint={
          limitForAll === undefined
            ? AT_THE_LIMIT
            : `${AT_THE_LIMIT} At most $${limitForAll}, the limit for all loops.`
        }
      >
        {(attributes) => (
          <input
            {...attributes}
            type="number"
            inputMode="numeric"
            required
            min={1}
            max={limitForAll}
            step={1}
            // The wheel would change the amount in a field that has the focus. The form takes it, so
            // that Escape still closes the form.
            onWheel={({ currentTarget }) => {
              if (currentTarget !== document.activeElement) return;
              currentTarget.form?.focus({ preventScroll: true, focusVisible: false });
            }}
            value={fields.monthLimit}
            readOnly={isSaving}
            onChange={(event) => change({ monthLimit: event.target.value })}
          />
        )}
      </InputField>
      <InputField label="Last day" hint="It ends after this day.">
        {(attributes) => (
          <input
            {...attributes}
            type="date"
            required
            {...lastDayLimits()}
            value={fields.lastDay}
            readOnly={isSaving}
            onChange={(event) => change({ lastDay: event.target.value })}
          />
        )}
      </InputField>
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
                {hasLoginEnded ? LOGIN_ENDED : problem && sentenceOf(problem, saveWord, loopNow)}
              </span>
            </p>
          </div>
        </div>
      )}
      {hasLoginEnded && (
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
          aria-disabled={takesLong}
          onClick={() => {
            if (!isPressTooSoon()) cancel();
          }}
        >
          Cancel
        </button>
        <button
          // Without a submit button no Enter in a field sends the form. It would confirm the words of a
          // marked loop, which stand further down, over this button.
          type={loop?.madeBesideOtherText ? 'button' : 'submit'}
          className="memory-correction-button"
          data-act="save"
          data-word={saveWord}
          aria-disabled={takesLong}
          onClick={(event) => {
            if (event.currentTarget.type === 'button') event.currentTarget.form?.requestSubmit();
          }}
        >
          {takesLong ? 'Saving' : saveWord}
        </button>
      </div>
    </form>
  );
}

/** Undefined until it is read, and where it cannot be. Then the server alone refuses what is over it. */
function useLimitForAll(api: LoopsApi, onRead: (limitUsd: number) => void): number | undefined {
  const [limitUsd, setLimitUsd] = useState<number>();
  const tell = useEffectEvent(onRead);
  useEffect(() => {
    let isLeft = false;
    void api.readLoops().then((answer) => {
      if (!answer.ok || isLeft) return;
      // A limit is in whole dollars, and the credit need not be.
      const limit = Math.floor(answer.value.all.limitUsd);
      setLimitUsd(limit);
      tell(limit);
    });
    return () => {
      isLeft = true;
    };
  }, [api]);
  return limitUsd;
}

type StoredWordsProps = { id: string; loop: Loop; saveWord: SaveWord };

/** The fields show a part of long words, and no code for a hidden character. */
function StoredWords({ id, loop, saveWord }: StoredWordsProps) {
  return (
    <div id={id} className="reminder-form-hint">
      <p>Set beside text that is not yours. Its words are:</p>
      <p className="reminder-form-stored-words">
        <MemoryText text={loop.name} />
      </p>
      <p className="reminder-form-stored-words loop-form-stored-task">
        <MemoryText text={loop.task} />
      </p>
      <p>{saveWord} says that the words are right.</p>
    </div>
  );
}

type SetTimesFieldsProps = {
  fields: LoopFields;
  isReadOnly: boolean;
  onChange(values: Partial<LoopFields>): void;
};

/** Time and Repeat, and with a week its days or with a month its day. */
function SetTimesFields({ fields, isReadOnly, onChange }: SetTimesFieldsProps) {
  const { timeOfDay, repeat, weekDays, monthDay } = fields;

  function toggleWeekDay(weekDay: number) {
    const others = weekDays.filter((one) => one !== weekDay);
    onChange({ weekDays: weekDays.includes(weekDay) ? others : [...weekDays, weekDay].sort() });
  }

  return (
    <>
      <InputField label="Time" hint="Times are Kolkata time.">
        {(attributes) => (
          <input
            {...attributes}
            type="time"
            required
            value={timeOfDay}
            readOnly={isReadOnly}
            onChange={(event) => onChange({ timeOfDay: event.target.value })}
          />
        )}
      </InputField>
      <SelectField
        label="Repeat"
        choices={REPEATS}
        value={repeat}
        onChoose={(value) => onChange({ repeat: value })}
      />
      {repeat === 'week' && (
        <fieldset className="reminder-form-part reminder-form-week loop-form-fade">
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
      {repeat === 'month' && (
        <div className="loop-form-fade">
          <SelectField
            label="Day of the month"
            choices={MONTH_DAYS}
            value={monthDay}
            onChoose={(value) => onChange({ monthDay: value })}
          />
        </div>
      )}
    </>
  );
}

type InputAttributes = { id: string; className: string; 'aria-describedby': string };

type InputFieldProps = {
  label: string;
  hint: string;
  children(attributes: InputAttributes): ReactNode;
};

/** An input with its label over it and its help text under it. */
function InputField({ label, hint, children }: InputFieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className="reminder-form-part">
      <label className="reminder-form-label" htmlFor={id}>
        {label}
      </label>
      {children({ id, className: 'reminder-form-field', 'aria-describedby': hintId })}
      <p id={hintId} className="reminder-form-hint">
        {hint}
      </p>
    </div>
  );
}

type SelectFieldProps<Value> = {
  label: string;
  choices: Choice<Value>[];
  value: Value;
  hint?: string;
  onChoose(value: Value): void;
};

function SelectField<Value extends string | number>(props: SelectFieldProps<Value>) {
  const { label, choices, value, hint, onChoose } = props;
  const id = useId();
  const hintId = `${id}-hint`;

  function choose(chosenIndex: number) {
    const choice = choices[chosenIndex];
    if (choice) onChoose(choice.value);
  }

  return (
    <div className="reminder-form-part">
      <label className="reminder-form-label" htmlFor={id}>
        {label}
      </label>
      <div className="reminder-form-select">
        <select
          id={id}
          className="reminder-form-field"
          aria-describedby={hint && hintId}
          value={value}
          onChange={(event) => choose(event.target.selectedIndex)}
        >
          {choices.map((one) => (
            <option key={one.value} value={one.value}>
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
      {hint && (
        <p id={hintId} className="reminder-form-hint">
          {hint}
        </p>
      )}
    </div>
  );
}

type FailedAnswer = Extract<Answer<Loop>, { ok: false }>;

function isConflict({ failure }: FailedAnswer): boolean {
  return failure.kind === 'refused' && failure.status === 409;
}

function problemOf({ failure }: FailedAnswer): Problem {
  if (!isSurelyNotSaved(failure)) return { kind: 'lost' };
  // Something in front of the server gives no sentence of its own.
  if (failure.kind !== 'refused' || failure.body === undefined) return { kind: 'failed' };
  return { kind: 'refused', sentence: failure.sentence };
}

/** The server's own sentence stands as it is, and only one of them needs the way out after it. */
function sentenceOf(problem: Problem, saveWord: SaveWord, loopNow: Loop | undefined): string {
  if (problem.kind === 'refused' && problem.sentence === CHANGED_MEANWHILE && loopNow) {
    // Every further press would be refused as well, and Cancel drops what was typed.
    const opener = hasEnded(loopNow) ? 'Set again' : 'Edit';
    return `${problem.sentence} Copy what you typed, then press Cancel and ${opener}.`;
  }
  if (problem.kind === 'refused') return problem.sentence;
  if (problem.kind === 'failed') return `Not saved. Press ${saveWord} to try again.`;
  const unknown = `Whether it was saved is not known. Press ${saveWord}`;
  if (saveWord === 'Set again') return `${unknown} once more.`;
  return saveWord === 'Start loop'
    ? `${unknown} again; it is not started twice.`
    : `${unknown} again.`;
}
