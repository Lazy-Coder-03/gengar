import {
  type KeyboardEvent,
  memo,
  type ReactNode,
  type Ref,
  type RefCallback,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AlertMark } from './alert-mark.tsx';
import { WORDS_NOT_STORED } from './memory-saves.ts';
import { isPressTooSoonAfter } from './press-pause.ts';
import type { PinOfLine } from './reply-parts.ts';
import { withCodes } from './shown-characters.ts';
import { cutAfter } from './step-words.ts';
import type { MemorySave } from './types.ts';
import './remembered-line.css';

export const NAMED_CHARACTERS = 80;
const BUSY_WORD_MILLISECONDS = 200;

const DELETED_SINCE = 'a memory that was deleted since';

type ReplacedMemory = MemorySave['replaced'][number];

type RememberedLineProps = {
  // Nothing until the page has read what the step saved.
  save?: MemorySave;
  // Until then: whether it was saved before the chat was opened, and not just now.
  isFromBefore?: boolean;
  // Without it there is no Undo.
  onUndo?(save: MemorySave): void;
  isUndoing?: boolean;
  // Missing at a line that says nothing of the pin.
  pin?: PinOfLine['shows'];
  savingPin?: PinOfLine['saving'];
  onAnswerPin?(save: MemorySave, isPinned: boolean): void;
  // Why the last press did not do what it says. The status line says it, so it is no alert.
  notice?: string;
  // When a line of the chat last came, went or changed its height, or the lines were last moved.
  // All lines share it, since each of these can bring a button of another line under a finger.
  linesChangedAt: RefObject<number>;
  ref?: Ref<HTMLDivElement>;
};

/**
 * Says what one step saved, or found saved already, and what became of it. With `memo`, so that a
 * change to one save does not draw the lines of the others.
 */
export const RememberedLine = memo(function RememberedLine(props: RememberedLineProps) {
  const { save, isFromBefore = false, onUndo, isUndoing = false, notice } = props;
  const { pin, savingPin, onAnswerPin, linesChangedAt, ref } = props;
  const wordsRef = useRef<HTMLDivElement>(null);
  // While one button of the line waits for its answer, no other takes a press.
  const isHeld = isUndoing || savingPin !== undefined;
  const besideWords = `${notice} ${pin} ${pin === 'answer' && save?.isPinned} ${isHeld}`;
  const ownButtonsChangedAt = useChangesNoted(wordsRef, besideWords, linesChangedAt);
  const notePinButton = usePinFocus(wordsRef);
  const shared = { isHeld, linesChangedAt, ownButtonsChangedAt };
  const wordsUntilRead = isFromBefore ? 'Loading a memory' : 'Saving a memory';
  return (
    <div ref={ref} className="remembered-line">
      {/* It takes the focus when Undo goes. */}
      <div ref={wordsRef} className="remembered-line-words" tabIndex={-1}>
        {/* Another state is another element, so that its words fade in. */}
        <div key={save?.state ?? 'saving'} className="remembered-line-said">
          {save ? <Said save={save} pin={pin} /> : <Sentence>{wordsUntilRead}</Sentence>}
        </div>
      </div>
      {save?.canUndo && onUndo && (
        <UndoButton save={save} onUndo={onUndo} isUndoing={isUndoing} shared={shared} />
      )}
      {save && onAnswerPin && (pin === 'offer' || pin === 'answer') && (
        <Pin
          // Another element, so that it fades in.
          key={pin}
          save={save}
          isOffer={pin === 'offer'}
          saving={savingPin}
          onAnswer={onAnswerPin}
          noteButton={notePinButton}
          shared={shared}
        />
      )}
      {notice !== undefined && (
        <p className="remembered-line-notice">
          <AlertMark />
          <span className="remembered-line-notice-sentence">{notice}</span>
        </p>
      )}
    </div>
  );
});

/**
 * Notes in `linesChangedAt` when this line comes, goes or changes its height. What it returns tells
 * when this line's own buttons last came, could be pressed again, or got other words beside them.
 */
function useChangesNoted(
  wordsRef: RefObject<HTMLElement | null>,
  besideWords: string,
  linesChangedAt: RefObject<number>,
) {
  const ownButtonsChangedAt = useRef(Number.NEGATIVE_INFINITY);
  const before = useRef<{ said: string; height?: number }>(undefined);
  useLayoutEffect(() => {
    const said = `${wordsRef.current?.textContent} ${besideWords}`;
    const height = wordsRef.current?.parentElement?.getBoundingClientRect().height;
    if (said !== before.current?.said) ownButtonsChangedAt.current = performance.now();
    if (height !== before.current?.height) linesChangedAt.current = performance.now();
    before.current = { said, height };
  });
  useLayoutEffect(() => {
    return () => {
      linesChangedAt.current = performance.now();
    };
  }, [linesChangedAt]);
  return ownButtonsChangedAt;
}

/**
 * When a focused button of the pin goes, the focus goes to the one for the other answer, or else to
 * the words. What it returns is the ref of these buttons: one that goes notes that it had the
 * focus, since the one that comes is not there yet.
 */
function usePinFocus(wordsRef: RefObject<HTMLElement | null>): RefCallback<HTMLButtonElement> {
  const lostRef = useRef<{ showedRing: boolean }>(undefined);
  useLayoutEffect(() => {
    if (!lostRef.current) return;
    const { showedRing } = lostRef.current;
    lostRef.current = undefined;
    const words = wordsRef.current;
    const answer = words?.parentElement?.querySelector<HTMLElement>(
      '.remembered-line-answer button',
    );
    (answer ?? words)?.focus({ preventScroll: true, focusVisible: showedRing });
  });
  return useCallback((button) => {
    // React runs what this returns while the button that goes is still in the page.
    return () => {
      if (!button || document.activeElement !== button) return;
      lostRef.current = { showedRing: button.matches(':focus-visible') };
    };
  }, []);
}

/** Built from the first state that is true. */
function Said({ save, pin }: { save: MemorySave; pin: PinOfLine['shows'] | undefined }) {
  const { state, isRepeat, replaced } = save;
  if (state === 'undone') return <UndoneWords save={save} />;
  if (state === 'gone') return <SavedMemory label="Deleted since:" text={save.text} />;
  if (state === 'replaced') {
    return (
      <>
        <SavedMemory label="Remembered:" text={save.text} />
        {save.replacedByText === null ? (
          <Sentence>Replaced since.</Sentence>
        ) : (
          <Sentence isInTextColor>
            <Label>Replaced since by:</Label> <Memory text={save.replacedByText} />
          </Sentence>
        )}
      </>
    );
  }
  return (
    <>
      <SavedMemory
        label={isRepeat ? 'Already remembered:' : 'Remembered:'}
        text={save.text}
        isInTextColor={!isRepeat || replaced.length > 0}
      />
      <InPlaceOf memories={replaced} />
      {/* The owner can have removed the pin since. */}
      {save.tookOverPin && save.isPinned && pin !== 'answer' && (
        <Sentence>The new one has the pin now.</Sentence>
      )}
      <NotStored save={save} />
      {pin === 'pinned' && <Sentence>Pinned.</Sentence>}
    </>
  );
}

function UndoneWords({ save }: { save: MemorySave }) {
  const { text, isRepeat } = save;
  // One replaced again or deleted since the undo is not remembered now.
  const current = save.replaced.filter(({ isCurrent }) => isCurrent);
  // Without the words of the memory, the first sentence says that it was undone.
  if (!isRepeat || text === null) {
    return (
      <>
        <SavedMemory label="Undone:" text={text} />
        <RememberedAgain memories={current} />
      </>
    );
  }
  return (
    <>
      <SavedMemory label="Already remembered:" text={text} />
      {current.length > 0 ? (
        <RememberedAgain memories={current} before="Undone. " />
      ) : (
        <Sentence>Undone.</Sentence>
      )}
    </>
  );
}

function InPlaceOf({ memories }: { memories: ReplacedMemory[] }) {
  const [first, second] = memories;
  if (!first) return null;
  if (second) {
    const label = `In place of ${memories.length} memories:`;
    const isInTextColor = memories.some(({ wasPinned }) => wasPinned);
    return <MemoryList label={label} memories={memories} isInTextColor={isInTextColor} />;
  }
  if (first.wasPinned) {
    return (
      <Sentence isInTextColor>
        <Label isBold>In place of a pinned memory:</Label> <Memory text={first.text} />
      </Sentence>
    );
  }
  return (
    <Sentence>
      <Label>In place of:</Label> <Memory text={first.text} />
    </Sentence>
  );
}

function RememberedAgain(props: { memories: ReplacedMemory[]; before?: string }) {
  const { memories, before = '' } = props;
  const [first, second] = memories;
  if (!first) return null;
  if (second) {
    return <MemoryList label={`${before}Remembered again:`} memories={memories} isInTextColor />;
  }
  const words = first.wasPinned ? 'Remembered again, with its pin:' : 'Remembered again:';
  return (
    <Sentence isInTextColor>
      <Label>{`${before}${words}`}</Label> <Memory text={first.text} />
    </Sentence>
  );
}

function NotStored({ save }: { save: MemorySave }) {
  if (save.leftOut.includes('text')) {
    return (
      <Sentence>
        Your whole message was kept, because this chat also holds text that is not yours.
      </Sentence>
    );
  }
  if (save.isRepeat && save.leftOut.includes('endsOn')) {
    return <Sentence>The memory stays as it was: the new end date was not saved.</Sentence>;
  }
  return null;
}

type MemoryListProps = { label: string; memories: ReplacedMemory[]; isInTextColor: boolean };

function MemoryList({ label, memories, isInTextColor }: MemoryListProps) {
  return (
    <>
      <Sentence isInTextColor={isInTextColor}>{label}</Sentence>
      <ul className="remembered-line-list">
        {memories.map((memory) => (
          <li key={memory.id}>
            <Sentence isInTextColor={isInTextColor}>
              {memory.wasPinned && (
                <>
                  <Label isBold>Pinned:</Label>{' '}
                </>
              )}
              <Memory text={memory.text} />
            </Sentence>
          </li>
        ))}
      </ul>
    </>
  );
}

type SavedMemoryProps = { label: string; text: string | null; isInTextColor?: boolean };

/** The first sentence. Its label is quiet also where the memory is not. */
function SavedMemory({ label, text, isInTextColor = false }: SavedMemoryProps) {
  return (
    <Sentence>
      <Label>{label}</Label>{' '}
      <span className={isInTextColor ? 'remembered-line-in-text-color' : undefined}>
        <Memory text={text} missingWords={WORDS_NOT_STORED} />
      </span>
    </Sentence>
  );
}

/** One sentence in a clip of its own, which nothing in a memory leaves. */
export function Sentence({
  isInTextColor = false,
  children,
}: {
  isInTextColor?: boolean;
  children: ReactNode;
}) {
  const className = 'remembered-line-sentence';
  return (
    <p className={isInTextColor ? `${className} remembered-line-in-text-color` : className}>
      {children}
    </p>
  );
}

/** The words of the page before a memory. */
export function Label({ isBold = false, children }: { isBold?: boolean; children: string }) {
  const className = 'remembered-line-label';
  return (
    <span className={isBold ? `${className} remembered-line-bold` : className}>{children}</span>
  );
}

function Memory(props: { text: string | null; missingWords?: string }) {
  const { text, missingWords = DELETED_SINCE } = props;
  if (text === null) return missingWords;
  return <bdi translate="no">{withCodes(text)}</bdi>;
}

type SharedByButtons = {
  isHeld: boolean;
  linesChangedAt: RefObject<number>;
  ownButtonsChangedAt: RefObject<number>;
};

type UndoButtonProps = Required<Pick<RememberedLineProps, 'save' | 'onUndo' | 'isUndoing'>> & {
  shared: SharedByButtons;
};

function UndoButton({ save, onUndo, isUndoing, shared }: UndoButtonProps) {
  const { ownButtonsChangedAt } = shared;
  // The same function at every drawing, or React would run it, and what it returns, at each.
  const noteComing = useCallback(
    (button: HTMLButtonElement) => {
      ownButtonsChangedAt.current = performance.now();
      // React runs what this returns while the button that goes is still in the page.
      return () => {
        if (document.activeElement !== button) return;
        const words = button.previousElementSibling as HTMLElement | null;
        words?.focus({ preventScroll: true });
      };
    },
    [ownButtonsChangedAt],
  );
  return (
    <LineButton
      ref={noteComing}
      className="remembered-line-text-button"
      word="Undo"
      busyWord="Undoing"
      isBusy={isUndoing}
      save={save}
      onPress={() => onUndo(save)}
      shared={shared}
    />
  );
}

type PinProps = {
  save: MemorySave;
  isOffer: boolean;
  saving: PinOfLine['saving'];
  onAnswer(save: MemorySave, isPinned: boolean): void;
  noteButton: RefCallback<HTMLButtonElement>;
  shared: SharedByButtons;
};

/** The pin that the agent suggests, or what the owner has answered, which can still be changed. */
function Pin({ save, isOffer, saving, onAnswer, noteButton, shared }: PinProps) {
  const sharedByBoth = {
    ref: noteButton,
    className: isOffer ? 'quiet-button' : 'remembered-line-text-button',
    busyWord: 'Saving',
    save,
    shared,
  };
  const pin = {
    ...sharedByBoth,
    isBusy: saving === 'pinned',
    onPress: () => onAnswer(save, true),
  };
  const doNotPin = {
    ...sharedByBoth,
    isBusy: saving === 'not pinned',
    onPress: () => onAnswer(save, false),
  };
  if (isOffer) {
    return (
      <div className="remembered-line-offer">
        <Sentence isInTextColor>Gengar suggests a pin, so that this never fades.</Sentence>
        <div className="remembered-line-offer-buttons">
          <LineButton {...doNotPin} word="Do not pin" />
          <LineButton {...pin} word="Pin" />
        </div>
      </div>
    );
  }
  const { isPinned } = save;
  const otherAnswer = isPinned
    ? { ...doNotPin, word: 'Remove pin', wordInName: 'Remove pin from' }
    : { ...pin, word: 'Pin' };
  return (
    <div className="remembered-line-answer">
      {/* Another element, so that it fades in. The button stays the same and keeps its focus. */}
      <div key={String(isPinned)} className="remembered-line-answer-words">
        <Sentence>{isPinned ? 'Pinned.' : 'Not pinned.'}</Sentence>
      </div>
      <LineButton {...otherAnswer} />
    </div>
  );
}

/** A quick answer passes without the busy word. */
export function useTakesLong(isBusy: boolean): boolean {
  const [takesLong, setTakesLong] = useState(false);
  useEffect(() => {
    if (!isBusy) return;
    const timer = setTimeout(() => setTakesLong(true), BUSY_WORD_MILLISECONDS);
    return () => {
      clearTimeout(timer);
      setTakesLong(false);
    };
  }, [isBusy]);
  return takesLong;
}

type LineButtonProps = {
  ref: Ref<HTMLButtonElement>;
  className: string;
  word: string;
  // Where the memory cannot stand right after the word.
  wordInName?: string;
  busyWord: string;
  isBusy: boolean;
  save: MemorySave;
  onPress(): void;
  shared: SharedByButtons;
};

/** Is named with its memory, and takes no press that was meant for what stood there before. */
function LineButton(props: LineButtonProps) {
  const { ref, className, word, wordInName = word, busyWord, isBusy, save, onPress } = props;
  const { isHeld, linesChangedAt, ownButtonsChangedAt } = props.shared;
  const takesLong = useTakesLong(isBusy);

  function ignoreHeldEnter(event: KeyboardEvent) {
    if (event.key === 'Enter' && event.repeat) event.preventDefault();
  }

  function press() {
    if (isHeld) return;
    if (isPressTooSoonAfter(Math.max(linesChangedAt.current, ownButtonsChangedAt.current))) {
      // Steady taps at one place are all meant for what stood there before.
      linesChangedAt.current = performance.now();
      return;
    }
    onPress();
  }

  const showsBusyWord = isBusy && takesLong;
  const text = cutAfter(withCodes(save.text ?? WORDS_NOT_STORED), NAMED_CHARACTERS);
  return (
    <button
      ref={ref}
      type="button"
      className={className}
      aria-disabled={isHeld}
      aria-label={`${showsBusyWord ? busyWord : wordInName} ${text}`}
      data-busy={showsBusyWord || undefined}
      // The stylesheet makes it as wide as the longer one.
      data-words={`${word}\n${busyWord}`}
      onKeyDown={ignoreHeldEnter}
      onClick={press}
    >
      {showsBusyWord ? busyWord : word}
    </button>
  );
}
