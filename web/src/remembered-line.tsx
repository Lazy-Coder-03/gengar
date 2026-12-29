import {
  type KeyboardEvent,
  memo,
  type ReactNode,
  type Ref,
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
import { withCodes } from './shown-characters.ts';
import { cutAfter } from './step-words.ts';
import type { MemorySave } from './types.ts';
import './remembered-line.css';

const NAMED_CHARACTERS = 80;
const UNDOING_WORD_MILLISECONDS = 200;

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
  // Why the last press on Undo did not undo it. The status line says it, so it is no alert.
  notice?: string;
  // When a line of the chat last came, went or changed its height, or the lines were last moved.
  // All lines share it, since each of these can bring the Undo of another line under a finger.
  linesChangedAt: RefObject<number>;
  ref?: Ref<HTMLDivElement>;
};

/**
 * Says what one step saved, or found saved already, and what became of it. With `memo`, so that a
 * change to one save does not draw the lines of the others.
 */
export const RememberedLine = memo(function RememberedLine(props: RememberedLineProps) {
  const { save, isFromBefore = false, onUndo, isUndoing = false, notice } = props;
  const { linesChangedAt, ref } = props;
  const wordsRef = useRef<HTMLDivElement>(null);
  const ownUndoChangedAt = useChangesNoted(wordsRef, notice, linesChangedAt);
  const wordsUntilRead = isFromBefore ? 'Loading a memory' : 'Saving a memory';
  return (
    <div ref={ref} className="remembered-line">
      {/* It takes the focus when Undo goes. */}
      <div ref={wordsRef} className="remembered-line-words" tabIndex={-1}>
        {/* Another state is another element, so that its words fade in. */}
        <div key={save?.state ?? 'saving'} className="remembered-line-said">
          {save ? <Said save={save} /> : <Sentence>{wordsUntilRead}</Sentence>}
        </div>
      </div>
      {save?.canUndo && onUndo && (
        <UndoButton
          save={save}
          onUndo={onUndo}
          isUndoing={isUndoing}
          linesChangedAt={linesChangedAt}
          ownUndoChangedAt={ownUndoChangedAt}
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
 * when this line's own Undo last came, could be pressed again, or got other words above it.
 */
function useChangesNoted(
  wordsRef: RefObject<HTMLElement | null>,
  notice: string | undefined,
  linesChangedAt: RefObject<number>,
) {
  const ownUndoChangedAt = useRef(Number.NEGATIVE_INFINITY);
  const before = useRef<{ said: string; height?: number }>(undefined);
  useLayoutEffect(() => {
    const said = `${wordsRef.current?.textContent} ${notice}`;
    const height = wordsRef.current?.parentElement?.getBoundingClientRect().height;
    if (said !== before.current?.said) ownUndoChangedAt.current = performance.now();
    if (height !== before.current?.height) linesChangedAt.current = performance.now();
    before.current = { said, height };
  });
  useLayoutEffect(() => {
    return () => {
      linesChangedAt.current = performance.now();
    };
  }, [linesChangedAt]);
  return ownUndoChangedAt;
}

/** Built from the first state that is true. */
function Said({ save }: { save: MemorySave }) {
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
      {save.tookOverPin && save.isPinned && <Sentence>The new one has the pin now.</Sentence>}
      <NotStored save={save} />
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
function Sentence({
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
function Label({ isBold = false, children }: { isBold?: boolean; children: string }) {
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

type UndoButtonProps = Required<
  Pick<RememberedLineProps, 'save' | 'onUndo' | 'isUndoing' | 'linesChangedAt'>
> & { ownUndoChangedAt: RefObject<number> };

function UndoButton(props: UndoButtonProps) {
  const { save, onUndo, isUndoing, linesChangedAt, ownUndoChangedAt } = props;
  // The same function at every drawing, or React would run it, and what it returns, at each.
  const noteComing = useCallback(
    (button: HTMLButtonElement) => {
      ownUndoChangedAt.current = performance.now();
      // React runs what this returns while the button that goes is still in the page.
      return () => {
        if (document.activeElement !== button) return;
        const words = button.previousElementSibling as HTMLElement | null;
        words?.focus({ preventScroll: true });
      };
    },
    [ownUndoChangedAt],
  );

  const [undoingTakesLong, setUndoingTakesLong] = useState(false);
  useEffect(() => {
    if (!isUndoing) return;
    const timer = setTimeout(() => setUndoingTakesLong(true), UNDOING_WORD_MILLISECONDS);
    return () => {
      clearTimeout(timer);
      setUndoingTakesLong(false);
    };
  }, [isUndoing]);

  // Undo that can be pressed again has taken the place of the one that could not.
  useLayoutEffect(() => {
    if (!isUndoing) return;
    return () => {
      ownUndoChangedAt.current = performance.now();
    };
  }, [isUndoing, ownUndoChangedAt]);

  function ignoreHeldEnter(event: KeyboardEvent) {
    if (event.key === 'Enter' && event.repeat) event.preventDefault();
  }

  function press() {
    if (isUndoing) return;
    if (isPressTooSoonAfter(Math.max(linesChangedAt.current, ownUndoChangedAt.current))) {
      // Steady taps at one place are all meant for what stood there before.
      linesChangedAt.current = performance.now();
      return;
    }
    onUndo(save);
  }

  const word = isUndoing && undoingTakesLong ? 'Undoing' : 'Undo';
  return (
    <button
      ref={noteComing}
      type="button"
      className="remembered-line-undo"
      aria-disabled={isUndoing}
      aria-label={`${word} ${cutAfter(withCodes(save.text ?? WORDS_NOT_STORED), NAMED_CHARACTERS)}`}
      data-undoing={word === 'Undoing' || undefined}
      onKeyDown={ignoreHeldEnter}
      onClick={press}
    >
      {word}
    </button>
  );
}
