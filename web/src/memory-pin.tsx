import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { AlertMark } from './alert-mark.tsx';
import { ignoreHeldEnter } from './chat-list-rows.tsx';
import { LoginEndedLine } from './login-ended-line.tsx';
import { isMemoryGone } from './memories-api.ts';
import type { MemoriesApi, OneMemory as Memory, MemoryRow } from './memories-types.ts';
import type { StatusLineWords } from './one-memory.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import { NAMED_CHARACTERS, useTakesLong } from './remembered-line.tsx';
import { withCodes } from './shown-characters.ts';
import { cutAfter } from './step-words.ts';
import { strengthWord } from './strength-words.ts';
import type { Answer, Failure } from './types.ts';
import { bringIntoView } from './use-counted-press.ts';
import './memory-pin.css';

/** What came of a press. A new object each time, so that the same words are told anew. */
type Outcome = {
  kind: 'done' | 'failed' | 'changed' | 'deleted' | 'login-ended';
  sentence: string;
  leftPinned?: boolean; // the state that a failure tells of
};

/** Without a strength from the removal of the pin on, until it is read. */
export type Known = Omit<MemoryRow, 'strength'> & { strength: number | undefined };

/** What goes over what a list or a page has read of a memory. A pin alone brings no more than this. */
type KnownSince = Partial<MemoryRow> & Pick<Known, 'isPinned' | 'strength'>;

/** What the presses on the pin of one memory have brought. */
type PinEntry = {
  order: number; // of the answer or the read that `known` is from
  known?: KnownSince;
  newerId?: string; // of the memory that has taken its place meanwhile
  isSaving?: boolean;
  outcome?: Outcome;
};

type Hearers = {
  onRead(memory: Memory): void; // a current one
  onGone(memoryId: string): void;
};

export type MemoryPins = ReturnType<typeof createMemoryPins>;

/** What a pin needs of the page. The same object at every drawing. */
export type Pinning = StatusLineWords & { pins: MemoryPins; api: MemoriesApi };

/**
 * The pins that were pressed while the page is loaded. Kept in one place for the list, what a search
 * found and the page of a memory, so that all show the same, whichever of them is open at the answer.
 */
export function createMemoryPins({ onRead, onGone }: Hearers) {
  const entries = new Map<string, PinEntry>();
  const listeners = new Set<() => void>();
  // Goes up with each read that is sent and each pin that is stored, and so tells which is later.
  let newestOrder = 0;
  let forgottenAt = 0; // in that order
  let changedAt = Number.NEGATIVE_INFINITY;

  function nextOrder(): number {
    newestOrder += 1;
    return newestOrder;
  }

  function change(id: string, changes: Partial<PinEntry>) {
    entries.set(id, { order: nextOrder(), ...entries.get(id), ...changes });
    for (const tell of listeners) tell();
  }

  /** The entry of the memory, or of the one that has taken its place. */
  function entryOf(id: string): PinEntry | undefined {
    const entry = entries.get(id);
    return entry?.newerId === undefined ? entry : entryOf(entry.newerId);
  }

  /** A read that was sent before a pin was stored may not know of it, and changes nothing here. */
  function learn(memory: MemoryRow | Memory, order: number) {
    const entry = entries.get(memory.id);
    if (!entry || entry.order > order) return;
    const isOlder = 'state' in memory && memory.state === 'older';
    if (isOlder) {
      // Its own page shows it as the older version that it is.
      if (!entry.isSaving) entries.delete(memory.id);
      return;
    }
    const { leftPinned } = entry.outcome ?? {};
    const isFailureOver = leftPinned !== undefined && leftPinned !== memory.isPinned;
    // An undo elsewhere can have brought back one that was found deleted.
    const isOver = isFailureOver || entry.outcome?.kind === 'deleted';
    const outcome = isOver ? undefined : entry.outcome;
    change(memory.id, { order, known: memory, newerId: undefined, outcome });
  }

  /**
   * For a memory that may be gone, or for all. Nothing of its text stays here, and a read that was
   * sent before counts for nothing. A pin that was stored still shows on a memory that stays, and one
   * that was found deleted stays so until a read has it again.
   */
  function forget(memoryId?: string) {
    forgottenAt = nextOrder();
    for (const [id, { newerId, known, isSaving, outcome }] of entries) {
      if (memoryId !== undefined && id !== memoryId && newerId !== memoryId) continue;
      const pinAlone = known && { isPinned: known.isPinned, strength: known.strength };
      const kept = outcome?.kind === 'deleted' ? outcome : undefined;
      entries.set(id, { order: forgottenAt, known: pinAlone, isSaving, outcome: kept });
    }
    for (const tell of listeners) tell();
  }

  async function learnFrom<Value>(
    sent: Promise<Answer<Value>>,
    memoriesOf: (value: Value) => MemoryRow[],
  ): Promise<Answer<Value>> {
    const order = nextOrder();
    const answer = await sent;
    if (answer.ok) for (const memory of memoriesOf(answer.value)) learn(memory, order);
    return answer;
  }

  /** The same requests. What they read of a pinned memory is noted here. */
  function watch(api: MemoriesApi): MemoriesApi {
    return {
      ...api,
      readMemories: () => learnFrom(api.readMemories(), ({ memories }) => memories),
      searchMemories: (query) => learnFrom(api.searchMemories(query), (memories) => memories),
      readMemory: (id) => learnFrom(api.readMemory(id), (memory) => [memory]),
    };
  }

  /** Sends one press. Nothing sends it again but another press. */
  async function press(api: MemoriesApi, memory: Known, isPinned: boolean) {
    const { id } = memory;
    // The same memory can have its button in another place by now.
    if (entries.get(id)?.isSaving) return;
    change(id, { isSaving: true });
    const answer = await api.setMemoryPinned(id, isPinned);

    if (answer.ok) {
      const strength = isPinned ? memory.strength : undefined;
      const known = { ...entries.get(id)?.known, isPinned, strength };
      change(id, { order: nextOrder(), known, isSaving: false, outcome: doneOutcome(isPinned) });
      const readOrder = nextOrder();
      const read = await api.readMemory(id);
      if (readOrder < forgottenAt) return;
      if (read.ok && read.value.state === 'current') onRead(read.value);
      return;
    }
    if (answer.failure.kind === 'login-ended') {
      change(id, { isSaving: false, outcome: loginEndedOutcome() });
      return;
    }

    let readOrder: number;
    let read: Answer<Memory | undefined>;
    // Read anew when memories were forgotten meanwhile, since this one may be among them.
    do {
      readOrder = nextOrder();
      read = await readNewest(api, id);
    } while (readOrder < forgottenAt);
    if (!read.ok) {
      const isLoginEnded = read.failure.kind === 'login-ended';
      const isUnknown = !isRefusedByServer(answer.failure);
      const outcome = isLoginEnded ? loginEndedOutcome() : failedOutcome(isPinned, isUnknown);
      change(id, { isSaving: false, outcome });
      return;
    }
    const newest = read.value;
    if (!newest) {
      change(id, { order: nextOrder(), isSaving: false, outcome: deletedOutcome() });
      onGone(id);
      return;
    }
    onRead(newest);
    if (newest.id !== id) {
      change(newest.id, { known: newest, outcome: changedOutcome() });
      // A list that was asked for before now may still have the old text.
      change(id, { order: nextOrder(), isSaving: false, newerId: newest.id });
      return;
    }
    // The answer alone can have been lost.
    const isDone = newest.isPinned === isPinned;
    const outcome = isDone ? doneOutcome(isPinned) : failedOutcome(isPinned, false);
    change(id, { isSaving: false, outcome });
  }

  return {
    entryOf,
    watch,
    press,
    forget,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Once rows have moved, which can bring another control under a finger. */
    noteChange() {
      changedAt = performance.now();
    },
    /** Whether a press comes too soon. Such a one starts the pause anew, since steady taps at one
     * place are all meant for what stood there before. */
    refusePressTooSoon(): boolean {
      if (!isPressTooSoonAfter(changedAt)) return false;
      changedAt = performance.now();
      return true;
    },
  };
}

/** The memory, or the one that has taken its place, or nothing when that is gone. */
async function readNewest(api: MemoriesApi, id: string): Promise<Answer<Memory | undefined>> {
  const answer = await api.readMemory(id);
  if (!answer.ok) return isMemoryGone(answer.failure) ? { ok: true, value: undefined } : answer;
  const { state, newerId } = answer.value;
  if (state === 'current') return answer;
  if (newerId === null) return { ok: true, value: undefined };
  const newer = await api.readMemory(newerId);
  if (!newer.ok) return isMemoryGone(newer.failure) ? { ok: true, value: undefined } : newer;
  if (newer.value.state === 'current') return newer;
  // Replaced again between the two reads. The next press reads it anew.
  const sentence = 'The newer version is an older one';
  return { ok: false, failure: { kind: 'refused', status: 200, sentence } };
}

/** An error of something in front of the server does not tell whether the pin was stored. */
function isRefusedByServer(failure: Failure): boolean {
  return failure.kind === 'refused' && failure.status >= 400 && failure.status < 500;
}

function doneOutcome(isPinned: boolean): Outcome {
  return { kind: 'done', sentence: isPinned ? 'Pinned.' : 'Pin removed.' };
}

function failedOutcome(isPinned: boolean, isUnknown: boolean): Outcome {
  const known = isPinned ? 'Not pinned.' : 'The pin is still there.';
  const what = isUnknown ? 'The server’s answer did not come.' : known;
  const act = isPinned ? 'Pin' : 'Remove pin';
  const sentence = `${what} Press ${act} to try again.`;
  return { kind: 'failed', sentence, leftPinned: !isPinned };
}

function changedOutcome(): Outcome {
  return { kind: 'changed', sentence: 'This memory was changed meanwhile.' };
}

function deletedOutcome(): Outcome {
  return { kind: 'deleted', sentence: 'This memory was deleted meanwhile.' };
}

function loginEndedOutcome(): Outcome {
  return { kind: 'login-ended', sentence: 'Your login has ended.' };
}

/** The word for its strength, or that its pin was removed, until its strength is read. */
export function strengthOrPinRemoved({ strength, isPinned }: Pick<Known, 'strength' | 'isPinned'>) {
  return strength === undefined ? 'Pin removed' : strengthWord(strength, isPinned);
}

/**
 * How the last press on the pin of a memory stands, and what is known of the memory since: this goes
 * over what the place that shows it has read.
 */
export function useMemoryPin(pins: MemoryPins, memoryId: string) {
  const entry = useSyncExternalStore(pins.subscribe, () => pins.entryOf(memoryId));
  const [first] = useState(entry);
  // One from before this place was opened belongs to a press elsewhere.
  const outcome = entry?.outcome === first?.outcome ? undefined : entry?.outcome;
  const outcomeAtRef = useRef(Number.NEGATIVE_INFINITY);
  useLayoutEffect(() => {
    if (outcome) outcomeAtRef.current = performance.now();
  }, [outcome]);

  /** The same for this memory's own controls, which also pause after what came of a press. */
  function refusePressTooSoon(): boolean {
    if (pins.refusePressTooSoon()) return true;
    if (!isPressTooSoonAfter(outcomeAtRef.current)) return false;
    outcomeAtRef.current = performance.now();
    return true;
  }

  const isSaving = entry?.isSaving === true;
  return { known: entry?.known, isSaving, outcome, refusePressTooSoon };
}

export function isInSight(control: Element, region: Element): boolean {
  const { top, bottom } = region.getBoundingClientRect();
  const place = control.getBoundingClientRect();
  return place.bottom >= top && place.top <= bottom;
}

type MemoryPinProps = {
  memory: Known;
  pin: ReturnType<typeof useMemoryPin>;
  pinning: Pinning;
  className: string;
  rowsMovedAtRef?: RefObject<number>; // of the list that it stands in
};

/** Pin or Remove pin, and after it why the last press did not do what it says. */
export function MemoryPin(props: MemoryPinProps) {
  const { memory, pinning, className, rowsMovedAtRef } = props;
  const { isSaving, outcome } = props.pin;
  const { pins, api, say, takeBack } = pinning;
  const { isPinned } = memory;
  const takesLong = useTakesLong(isSaving);
  // When the button came, or got the word of the other act.
  const shownAtRef = useRef(Number.NEGATIVE_INFINITY);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change is noted once
  useLayoutEffect(() => {
    shownAtRef.current = performance.now();
  }, [memory.id, isPinned]);

  const noticeRef = useRef<HTMLDivElement>(null);
  const isPressedHereRef = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each outcome is brought into view once
  useLayoutEffect(() => {
    const notice = noticeRef.current;
    const region = notice?.closest('.memories-page');
    if (!isPressedHereRef.current || !notice || !region) return;
    // Where the button of a deleted memory leaves no room, the notice stands in its place.
    const button = notice.previousElementSibling;
    const pressed = button?.getClientRects().length ? button : notice;
    // The owner has scrolled on, and the status line says it.
    if (!isInSight(pressed, region)) return;
    const { top } = notice.getBoundingClientRect();
    bringIntoView(notice);
    if (notice.getBoundingClientRect().top !== top) pins.noteChange();
  }, [outcome]);

  // While a pin is under way, the line is empty, so that the same words are said anew.
  const said = isSaving ? undefined : outcome;
  useEffect(() => {
    if (!said) return;
    say(said.sentence);
    return () => takeBack(said.sentence);
  }, [said, say, takeBack]);

  function press() {
    const movedAt = Math.max(shownAtRef.current, rowsMovedAtRef?.current ?? 0);
    if (isPressTooSoonAfter(movedAt)) {
      shownAtRef.current = performance.now();
      return;
    }
    if (props.pin.refusePressTooSoon()) return;
    isPressedHereRef.current = true;
    void pins.press(api, memory, !isPinned);
  }

  const act = isPinned ? 'Remove pin' : 'Pin';
  const name = isPinned ? 'Remove pin from' : 'Pin';
  const text = cutAfter(withCodes(memory.text), NAMED_CHARACTERS);
  return (
    <>
      {outcome?.kind === 'deleted' ? (
        // Keeps the room of the button in a row, so that the words beside it do not wrap anew.
        <span aria-hidden="true" className={`memory-pin memory-pin-gone ${className}`} />
      ) : (
        <button
          type="button"
          className={`memory-pin ${className}`}
          aria-disabled={isSaving}
          aria-label={`${takesLong ? 'Saving' : name} ${text}`}
          data-busy={takesLong || undefined}
          onKeyDown={ignoreHeldEnter}
          onClick={press}
        >
          {takesLong ? 'Saving' : act}
        </button>
      )}
      {outcome && outcome.kind !== 'done' && <Notice ref={noticeRef} outcome={outcome} />}
    </>
  );
}

/** Not an alert, because the status line of the page says it. */
function Notice({ ref, outcome }: { ref: RefObject<HTMLDivElement | null>; outcome: Outcome }) {
  const { kind, sentence } = outcome;

  // The button goes with a deleted memory, and can take the focus with it.
  useEffect(() => {
    if (kind !== 'deleted' || document.activeElement !== document.body) return;
    const region = ref.current?.closest<HTMLElement>('.memories-page');
    region?.focus({ preventScroll: true, focusVisible: false });
  }, [kind, ref]);

  return (
    <div ref={ref} className="memory-pin-notice">
      {kind === 'login-ended' ? (
        <LoginEndedLine isSaidByStatusLine />
      ) : (
        <p className="chat-list-failure-line">
          <AlertMark />
          <span>{sentence}</span>
        </p>
      )}
    </div>
  );
}
