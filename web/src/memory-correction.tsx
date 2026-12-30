import {
  type ChangeEvent,
  type KeyboardEvent,
  type SubmitEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AlertMark } from './alert-mark.tsx';
import { isMemoryGone, newerMemoryIn, refusedTextIn } from './memories-api.ts';
import type { MemoriesApi, NewerMemory, OneMemory } from './memories-types.ts';
import { MemoryText } from './memory-text.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import { useTakesLong } from './remembered-line.tsx';
import { answerOrLost } from './use-chat-deletion.ts';
import './memory-correction.css';

// As many as the server takes.
const MOST_CHARACTERS = 300;

/** The version that a request names, as the owner saw it, and the text that is to take its place. */
export type Correction = { named: NewerMemory; text: string };

/** Why a correction was not saved. A lost answer counts as failed. */
export type CorrectionProblem =
  | { kind: 'failed' | 'deleted' | 'login-ended' }
  | { kind: 'refused'; sentence: string }
  | { kind: 'changed'; current: NewerMemory };

export type CorrectionOutcome = { kind: 'corrected'; newId: string } | CorrectionProblem;

/** Sends one correction. Nothing sends it again but another press. */
export async function correctOnce(
  api: MemoriesApi,
  { named, text }: Correction,
): Promise<CorrectionOutcome> {
  const answer = await answerOrLost(api.correctMemory(named.id, text));
  if (answer.ok) return { kind: 'corrected', newId: answer.value };
  const { failure } = answer;
  const current = newerMemoryIn(failure);
  if (isMemoryGone(failure) || current === null) return { kind: 'deleted' };
  if (failure.kind === 'login-ended') return { kind: 'login-ended' };
  const sentence = refusedTextIn(failure);
  if (sentence !== undefined) return { kind: 'refused', sentence };

  return current ? { kind: 'changed', current } : { kind: 'failed' };
}

type MemoryCorrectionProps = {
  // As its page showed it when the field opened. A read changes nothing here.
  memory: Pick<OneMemory, 'id' | 'text' | 'isPinned'>;
  isGone: boolean; // by a read of the page
  /** Sends one correction. Without a problem the page shows the new version, and the field goes. */
  onSave(correction: Correction): Promise<CorrectionProblem | undefined>;
  onCancel(): void;
  onOpenAll(): void;
};

/** The field for the right text, in the place of the old one. */
export function MemoryCorrection({ memory, isGone, onSave, ...props }: MemoryCorrectionProps) {
  const fieldId = useId();
  const hintId = useId();
  const countId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const problemRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // When the buttons came, or something moved them.
  const buttonsMovedAtRef = useRef(Number.NEGATIVE_INFINITY);
  const [typed, setTyped] = useState(memory.text);
  const [named, setNamed] = useState<NewerMemory>({
    id: memory.id,
    text: memory.text,
    isPinned: memory.isPinned,
  });
  const [isSaving, setIsSaving] = useState(false);
  const [problem, setProblem] = useState<CorrectionProblem>();
  const takesLong = useTakesLong(isSaving);

  const text = typed.trim();
  const isTooLong = text.length > MOST_CHARACTERS;
  // Over a text that is not the first one, the first one is a correction too.
  const isAnother = text !== memory.text || named.id !== memory.id;
  const isDeleted = !isSaving && (isGone || problem?.kind === 'deleted');
  const canSave = !isSaving && !isDeleted && text !== '' && isAnother && !isTooLong;

  useLayoutEffect(() => {
    buttonsMovedAtRef.current = performance.now();
    const field = fieldRef.current;
    field?.setSelectionRange(field.value.length, field.value.length);
    field?.focus();
  }, []);

  // A keyboard that comes takes from the height of the page, and can leave the field out of sight.
  useEffect(() => {
    const field = fieldRef.current;
    const region = field?.closest('.memories-page');
    if (!field || !region) return;
    const height = new ResizeObserver(() => {
      if (document.activeElement !== field) return;
      if (field.selectionEnd === field.value.length) field.scrollTop = field.scrollHeight;
      field.scrollIntoView({ block: 'nearest' });
    });
    height.observe(region);
    return () => height.disconnect();
  }, []);

  useLayoutEffect(() => {
    const line = problemRef.current;
    if (!line || (!problem && !isDeleted)) return;
    buttonsMovedAtRef.current = performance.now();
    showFromStart(line);
    const { activeElement } = document;
    // Save goes with a deleted memory, and the focus with it.
    if (activeElement !== document.body && !formRef.current?.contains(activeElement)) return;
    if (isDeleted) cancelRef.current?.focus({ preventScroll: true });
    // The new text would stand behind the keyboard, and Enter in the field would replace it unread.
    else if (problem?.kind === 'changed') line.focus({ preventScroll: true, focusVisible: false });
  }, [problem, isDeleted]);

  /** Steady presses at one place are all meant for what stood there before. */
  function isPressTooSoon(): boolean {
    if (!isPressTooSoonAfter(buttonsMovedAtRef.current)) return false;
    buttonsMovedAtRef.current = performance.now();
    return true;
  }

  async function save() {
    if (!canSave || isPressTooSoon()) return;
    setProblem(undefined);
    setIsSaving(true);
    const newProblem = await onSave({ named, text });
    if (!newProblem) return;
    if (newProblem.kind === 'changed') setNamed(newProblem.current);
    setProblem(newProblem);
    setIsSaving(false);
  }

  function submit(event: SubmitEvent) {
    event.preventDefault();
    void save();
  }

  function cancel() {
    if (isSaving) return;
    if (isDeleted) props.onOpenAll();
    else props.onCancel();
  }

  function pressKey(event: KeyboardEvent) {
    // Safari reports the key that ends the word of an input method only by its key code.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') cancel();
    if (event.key !== 'Enter' || event.target !== fieldRef.current) return;
    event.preventDefault();
    // The Enter that opened the field can still be held.
    if (!event.repeat) void save();
  }

  function change({ currentTarget: field }: ChangeEvent<HTMLTextAreaElement>) {
    const line = field.value.replaceAll('\n', ' ');
    if (line !== field.value) {
      const caret = field.selectionEnd;
      field.value = line;
      field.setSelectionRange(caret, caret);
    }
    setTyped(line);
    if (problem?.kind !== 'refused') return;
    // It was about the text before, and the buttons move up as it goes.
    setProblem(undefined);
    buttonsMovedAtRef.current = performance.now();
  }

  return (
    <form
      ref={formRef}
      className="memory-correction"
      noValidate
      onSubmit={submit}
      onKeyDown={pressKey}
    >
      <label htmlFor={fieldId}>What Gengar should remember</label>
      <div className="memory-correction-grow" data-text={typed}>
        <textarea
          ref={fieldRef}
          id={fieldId}
          className="memory-correction-field"
          rows={1}
          dir="auto"
          translate="no"
          autoComplete="off"
          enterKeyHint="done"
          value={typed}
          readOnly={isSaving}
          aria-invalid={isTooLong}
          aria-describedby={`${hintId} ${countId}`}
          onChange={change}
        />
      </div>
      <div className="memory-correction-hint">
        <p id={hintId}>One line. The old text stays in the history.</p>
        <p id={countId} className="memory-correction-count">
          <Count characters={text.length} />
        </p>
      </div>
      {/* Also there when it is empty, so that a screen reader hears what comes into it. */}
      <div ref={problemRef} className="memory-correction-problem" role="alert" tabIndex={-1}>
        {isDeleted && <Problem problem={{ kind: 'deleted' }} />}
        {!isDeleted && problem && <Problem problem={problem} />}
      </div>
      <div className="memory-correction-buttons">
        <button
          ref={cancelRef}
          type="button"
          className="memory-correction-button"
          data-act="cancel"
          aria-disabled={isSaving}
          onClick={() => {
            if (!isSaving && !isPressTooSoon()) cancel();
          }}
        >
          Cancel
        </button>
        {!isDeleted && (
          <button
            type="submit"
            className="memory-correction-button"
            data-act="save"
            aria-disabled={!canSave}
          >
            {takesLong ? 'Saving' : 'Save correction'}
          </button>
        )}
      </div>
    </form>
  );
}

/** Of an element that is higher than the page shows, its start. */
export function showFromStart(element: HTMLElement) {
  const room = element.closest('.memories-page')?.clientHeight ?? 0;
  element.scrollIntoView({ block: element.offsetHeight > room ? 'start' : 'nearest' });
}

function Count({ characters }: { characters: number }) {
  const tooMany = characters - MOST_CHARACTERS;
  if (tooMany <= 0) return `${characters} of ${MOST_CHARACTERS}`;
  return (
    <span className="chat-list-failure-line">
      <AlertMark />
      <span>
        {tooMany.toLocaleString('en-US')} {tooMany === 1 ? 'character' : 'characters'} too many.
      </span>
    </span>
  );
}

function Problem({ problem }: { problem: CorrectionProblem }) {
  return (
    <div className="chat-list-failure">
      <p className="chat-list-failure-line">
        <AlertMark />
        <span>
          {problem.kind === 'refused' && problem.sentence}
          {problem.kind === 'deleted' && 'Not saved: this memory was deleted meanwhile.'}
          {problem.kind === 'failed' && 'Not saved. Press Save correction to try again.'}
          {problem.kind === 'login-ended' &&
            'Not saved: your login has ended. Copy your text first, since logging in again drops it.'}
          {problem.kind === 'changed' && (
            <>
              Not saved: this memory was changed since you opened it. It now says{' '}
              <MemoryText text={problem.current.text} isQuoted />. Save correction puts your text in
              its place.
            </>
          )}
        </span>
      </p>
      {problem.kind === 'login-ended' && (
        <button type="button" className="quiet-button" onClick={() => location.reload()}>
          Log in again
        </button>
      )}
    </div>
  );
}
