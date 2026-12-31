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
import type { HistoryEntry, MemoriesApi, NewerMemory, OneMemory } from './memories-types.ts';
import { MemoryText } from './memory-text.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import { useTakesLong } from './remembered-line.tsx';
import { answerOrLost, isAnswerLost } from './use-chat-deletion.ts';
import './memory-correction.css';

// As many as the server takes.
const MOST_CHARACTERS = 300;

const HINT = 'One line. The old text stays in the history.';
const KEPT_HINT = 'Not saved yet. This is what you typed before.';

/** The version that a request names, as the owner saw it, and the text that is to take its place. */
export type Correction = { named: NewerMemory; text: string };

/** What was typed for a memory and is not saved. */
export type KeptText = {
  text: string;
  versionId: string; // the version on show when it was typed
  newerId?: string; // the one that took its place, as far as the page knows
  underWay?: Promise<CorrectionProblem | undefined>; // until the answer to its correction
};

/**
 * By the place of the memory, which all its versions share. The text can be a secret, so it stands
 * here alone, in the memory of the open tab: in no storage, no address and no step of the history.
 */
export type KeptTexts = Map<string, KeptText>;

/** What was typed for any version of this memory, unless the memory says the same by now. */
export function takeKeptText(texts: KeptTexts, shown: OneMemory): KeptText | undefined {
  const { id, placeId } = shown;
  if (!texts.has(placeId)) {
    // A memory that joined another one has the place of that one.
    for (const [place, kept] of texts) {
      if (kept.versionId !== id && kept.newerId !== id) continue;
      texts.delete(place);
      texts.set(placeId, kept);
      break;
    }
  }
  if (texts.get(placeId)?.text.trim() === shown.text) texts.delete(placeId);
  return texts.get(placeId);
}

export function noteNewerVersion(texts: KeptTexts, id: string, newerId: string) {
  for (const kept of texts.values()) {
    if (kept.versionId === id || kept.newerId === id) kept.newerId = newerId;
  }
}

/** Why a correction was not saved, or is not known to be. */
export type CorrectionProblem =
  | { kind: 'failed' | 'unknown' | 'deleted' | 'login-ended' }
  | { kind: 'refused'; sentence: string }
  | { kind: 'changed'; current: NewerMemory };

export type CorrectionOutcome = { kind: 'corrected'; newId: string } | CorrectionProblem;

/**
 * Sends one correction, and after a lost answer one read. `lost` holds the corrections of this tab
 * whose answer was lost, and gets this one when its answer is too.
 */
export async function correctOnce(
  api: MemoriesApi,
  correction: Correction,
  seenHistory: HistoryEntry[],
  lost: Set<Correction>,
): Promise<CorrectionOutcome> {
  const { named, text } = correction;
  const answer = await answerOrLost(api.correctMemory(named.id, text));
  if (answer.ok) return { kind: 'corrected', newId: answer.value };
  const { failure } = answer;
  const current = newerMemoryIn(failure);
  if (isMemoryGone(failure) || current === null) return { kind: 'deleted' };
  if (failure.kind === 'login-ended') return { kind: 'login-ended' };
  const sentence = refusedTextIn(failure);
  if (sentence !== undefined) return { kind: 'refused', sentence };

  const lostOfVersion = [...lost].filter((earlier) => earlier.named.id === named.id);
  if (current && lostOfVersion.length === 0) return { kind: 'changed', current };
  if (!current && !isAnswerLost(failure)) return { kind: 'failed' };
  if (!current) lost.add(correction);
  // An entry in the history does not tell which of two texts was stored.
  const isTheOnlyText = lostOfVersion.every((earlier) => earlier.text === text);
  if (current && !isTheOnlyText) return { kind: 'changed', current };

  const outcome = await readAfterLost(api, named, seenHistory, isTheOnlyText);
  return current && outcome.kind === 'failed' ? { kind: 'changed', current } : outcome;
}

/** What the version that a lost correction named has become. */
async function readAfterLost(
  api: MemoriesApi,
  named: NewerMemory,
  seenHistory: HistoryEntry[],
  isTheOnlyText: boolean,
): Promise<CorrectionOutcome> {
  const read = await answerOrLost(api.readMemory(named.id));
  if (!read.ok) {
    if (isMemoryGone(read.failure)) return { kind: 'deleted' };
    return { kind: read.failure.kind === 'login-ended' ? 'login-ended' : 'unknown' };
  }
  const { state, newerId, history } = read.value;
  if (state === 'current') return { kind: 'failed' };
  if (newerId === null) return { kind: 'deleted' };
  if (!hasNewCorrection(history, seenHistory, named.text)) return { kind: 'failed' };
  return isTheOnlyText ? { kind: 'corrected', newId: newerId } : { kind: 'unknown' };
}

/** The same words can have been corrected before, so only an entry that was not there counts. */
function hasNewCorrection(history: HistoryEntry[], seen: HistoryEntry[], oldText: string) {
  return history
    .filter(({ what, before }) => what === 'corrected' && before.includes(oldText))
    .some(({ at }) => !seen.some((entry) => entry.what === 'corrected' && entry.at === at));
}

const LOGIN_ENDED: CorrectionProblem = { kind: 'login-ended' };

type MemoryCorrectionProps = {
  // As its page showed it when the field opened. A read changes nothing here.
  memory: Pick<OneMemory, 'id' | 'text' | 'isPinned'>;
  keptText?: KeptText; // of an earlier look, which the field then opens with
  isGone: boolean; // by a read of the page
  hasLoginEnded: boolean; // by any request of the page
  onLoginEnded(): void; // found by a save
  /** Hears each change, and what the memory says by now. */
  onType(text: string, currentText: string): void;
  /** Sends one correction. Without a problem the page shows the new version, and the field goes. */
  onSave(correction: Correction): Promise<CorrectionProblem | undefined>;
  onCancel(): void;
  onOpenAll(): void;
};

/** The field for the right text, in the place of the old one. */
export function MemoryCorrection({ memory, isGone, onSave, ...props }: MemoryCorrectionProps) {
  const { keptText, hasLoginEnded } = props;
  const fieldId = useId();
  const hintId = useId();
  const countId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const problemRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // When the buttons came, or something moved them.
  const buttonsMovedAtRef = useRef(Number.NEGATIVE_INFINITY);
  const [typed, setTyped] = useState(keptText?.text ?? memory.text);
  const [named, setNamed] = useState<NewerMemory>({
    id: memory.id,
    text: memory.text,
    isPinned: memory.isPinned,
  });
  const [underWay] = useState(keptText?.underWay); // sent at an earlier look
  const [isSaving, setIsSaving] = useState(underWay !== undefined);
  const isOverNewer = keptText !== undefined && keptText.versionId !== memory.id;
  const [problem, setProblem] = useState<CorrectionProblem | undefined>(
    isOverNewer && !underWay ? { kind: 'changed', current: memory } : undefined,
  );
  // The field holds what an earlier look left, and nothing tells yet that it is not saved.
  const [isKeptUntold, setIsKeptUntold] = useState(
    keptText !== undefined && !isOverNewer && !underWay,
  );
  const [wasLoginEnded, setWasLoginEnded] = useState(hasLoginEnded);
  if (wasLoginEnded !== hasLoginEnded) {
    setWasLoginEnded(hasLoginEnded);
    if (!hasLoginEnded && problem?.kind === 'login-ended') setProblem(undefined);
  }
  const takesLong = useTakesLong(isSaving);

  const text = typed.trim();
  const isTooLong = text.length > MOST_CHARACTERS;
  // Over a text that is not the first one, the first one is a correction too.
  const isAnother = text !== memory.text || named.id !== memory.id;
  const isDeleted = !isSaving && (isGone || problem?.kind === 'deleted');
  const isEndedOverText = hasLoginEnded && isAnother && !isSaving;
  const shownProblem = problem ?? (isEndedOverText ? LOGIN_ENDED : undefined);
  const isKeptHintShown = isKeptUntold && !isDeleted;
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

  // biome-ignore lint/correctness/useExhaustiveDependencies: it has one answer
  useEffect(() => {
    void underWay?.then((newProblem) => {
      // Another change took its place, whose text the owner has not read yet.
      const isUnread = newProblem?.kind === 'failed' && isOverNewer;
      showOutcome(isUnread ? { kind: 'changed', current: memory } : newProblem);
    });
  }, [underWay]);

  useLayoutEffect(() => {
    const line = problemRef.current;
    buttonsMovedAtRef.current = performance.now();
    if (!line || (!shownProblem && !isDeleted)) return;
    showFromStart(line);
    const { activeElement } = document;
    // Save goes with a deleted memory, and the focus with it.
    if (activeElement !== document.body && !formRef.current?.contains(activeElement)) return;
    if (isDeleted) cancelRef.current?.focus({ preventScroll: true });
    // The new text would stand behind the keyboard, and Enter in the field would replace it unread.
    else if (shownProblem?.kind === 'changed')
      line.focus({ preventScroll: true, focusVisible: false });
  }, [shownProblem, isDeleted]);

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
    showOutcome(await onSave({ named, text }));
  }

  function showOutcome(newProblem: CorrectionProblem | undefined) {
    if (!newProblem) return;
    if (newProblem.kind === 'changed') setNamed(newProblem.current);
    // The page does not load anew over what was typed, and tells once the login is back.
    if (newProblem.kind === 'login-ended') props.onLoginEnded();
    setProblem(newProblem);
    setIsKeptUntold(false);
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
    setIsKeptUntold(false);
    // For a memory that is gone nothing is kept.
    if (!isDeleted) props.onType(line, named.text);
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
        <p id={hintId} data-other={keptText && (isKeptHintShown ? HINT : KEPT_HINT)}>
          <span>{isKeptHintShown ? KEPT_HINT : HINT}</span>
        </p>
        <p id={countId} className="memory-correction-count">
          <Count characters={text.length} />
        </p>
      </div>
      {/* Also there when it is empty, so that a screen reader hears what comes into it. */}
      <div ref={problemRef} className="memory-correction-problem" role="alert" tabIndex={-1}>
        {isDeleted && <Problem problem={{ kind: 'deleted' }} />}
        {!isDeleted && shownProblem && <Problem problem={shownProblem} />}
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
          {problem.kind === 'unknown' && 'Whether it was saved is not known.'}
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
