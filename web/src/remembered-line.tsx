import { type KeyboardEvent, memo, type ReactNode, type Ref, useCallback, useRef } from 'react';
import { isPressTooSoonAfter } from './press-pause.ts';
import { withCodes } from './shown-characters.ts';
import { cutAfter } from './step-words.ts';
import type { MemorySave } from './types.ts';
import './remembered-line.css';

const NAMED_CHARACTERS = 80;

const WORDS_NOT_STORED = 'a memory whose words are no longer stored';
const DELETED_SINCE = 'a memory that was deleted since';

type ReplacedMemory = MemorySave['replaced'][number];

type RememberedLineProps = {
  // Nothing until the page has read what the step saved.
  save?: MemorySave;
  // Until then: whether it was saved before the chat was opened, and not just now.
  isFromBefore?: boolean;
  // Without it there is no Undo.
  onUndo?(save: MemorySave): void;
  ref?: Ref<HTMLDivElement>;
};

/**
 * Says what one step saved, or found saved already, and what became of it. With `memo`, so that a
 * change to one save does not draw the lines of the others.
 */
export const RememberedLine = memo(function RememberedLine(props: RememberedLineProps) {
  const { save, isFromBefore = false, onUndo, ref } = props;
  const wordsUntilRead = isFromBefore ? 'Loading a memory' : 'Saving a memory';
  return (
    <div ref={ref} className="remembered-line">
      {/* It takes the focus when Undo goes. */}
      <div className="remembered-line-words" tabIndex={-1}>
        {/* Another state is another element, so that its words fade in. */}
        <div key={save?.state ?? 'saving'} className="remembered-line-said">
          {save ? <Said save={save} /> : <Sentence>{wordsUntilRead}</Sentence>}
        </div>
      </div>
      {save?.canUndo && onUndo && <UndoButton save={save} onUndo={onUndo} />}
    </div>
  );
});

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

function UndoButton({ save, onUndo }: { save: MemorySave; onUndo(save: MemorySave): void }) {
  const cameAt = useRef(Number.NEGATIVE_INFINITY);

  // The same function at every drawing, or React would run it, and what it returns, at each.
  const noteComing = useCallback((button: HTMLButtonElement) => {
    cameAt.current = performance.now();
    // React runs what this returns while the button that goes is still in the page.
    return () => {
      if (document.activeElement !== button) return;
      const words = button.previousElementSibling as HTMLElement | null;
      words?.focus({ preventScroll: true });
    };
  }, []);

  function ignoreHeldEnter(event: KeyboardEvent) {
    if (event.key === 'Enter' && event.repeat) event.preventDefault();
  }

  function press() {
    if (!isPressTooSoonAfter(cameAt.current)) onUndo(save);
  }

  return (
    <button
      ref={noteComing}
      type="button"
      className="remembered-line-undo"
      aria-label={`Undo ${cutAfter(withCodes(save.text ?? WORDS_NOT_STORED), NAMED_CHARACTERS)}`}
      onKeyDown={ignoreHeldEnter}
      onClick={press}
    >
      Undo
    </button>
  );
}
