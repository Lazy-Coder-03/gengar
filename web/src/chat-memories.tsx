import { memo, useLayoutEffect, useRef } from 'react';
import { withCodes } from './shown-characters.ts';
import { cutAfter } from './step-words.ts';
import type { ChatMemory, ChatMemoryLists } from './types.ts';
import { useSteady } from './use-steady.ts';
import { useWholePress } from './use-whole-press.ts';
import './chat-memories.css';

const NAMED_CHARACTERS = 80;

// The server's reason that already says what the mark Older version would.
const OLDER_VERSION_REASON = 'An older version from another chat. It stays in the history.';

/** How many memories go with the chat and how many of the list are kept. */
export function wordsOfNumber(goingCount: number, keptCount: number): string {
  const keptWords = keptCount > 0 ? `, ${keptCount} kept` : '';
  if (goingCount === 0) return `No memory goes${keptWords}`;
  if (goingCount === 1) return `1 memory goes${keptWords}`;
  return `${goingCount} memories go${keptWords}`;
}

type WordsProps = { memory: ChatMemory; isNew?: boolean; reason?: string };

function Words({ memory, isNew = false, reason }: WordsProps) {
  const marks: string[] = [];
  if (isNew) marks.push('New in this list');
  if (memory.isPinned) marks.push('Pinned');
  if (memory.isReplaced && reason !== OLDER_VERSION_REASON) marks.push('Older version');
  return (
    <div className="chat-memories-words">
      {marks.length > 0 && <p className="chat-memories-marks">{marks.join(', ')}</p>}
      <p className="chat-memories-text">
        <bdi translate="no">{withCodes(memory.text)}</bdi>
      </p>
      {reason !== undefined && <p className="chat-memories-reason">{reason}</p>}
    </div>
  );
}

type GoingRowProps = {
  memory: ChatMemory;
  isKept: boolean;
  isNew: boolean;
  canPress: boolean;
  onToggleKept(id: string): void;
};

// With `memo`, so that a press on Keep draws its own row and not hundreds.
const GoingRow = memo(function GoingRow(props: GoingRowProps) {
  const { memory, isKept, isNew, canPress, onToggleKept } = props;
  const word = isKept ? 'Kept' : 'Keep';
  const { handlers } = useWholePress(canPress, () => onToggleKept(memory.id));

  return (
    <li className="chat-memories-row" data-new={isNew}>
      <Words memory={memory} isNew={isNew} />
      <button
        type="button"
        className="chat-memories-keep"
        aria-pressed={isKept}
        aria-disabled={!canPress}
        aria-label={`${word} ${cutAfter(withCodes(memory.text), NAMED_CHARACTERS)}`}
        {...handlers}
      >
        {word}
      </button>
    </li>
  );
});

type StayingRowProps = { memory: ChatMemoryLists['staying'][number] };

const StayingRow = memo(function StayingRow({ memory }: StayingRowProps) {
  return (
    <li className="chat-memories-row">
      <Words memory={memory} reason={memory.reason} />
    </li>
  );
});

type ChatMemoriesProps = {
  // At least one memory goes or stays.
  lists: ChatMemoryLists;
  // One that is no longer in the list counts for nothing.
  keptIds: ReadonlySet<string>;
  // What the list before did not have.
  newIds: ReadonlySet<string>;
  // False while the chat is deleted, once it may be, and for a moment after the list changed.
  canPress: boolean;
  // The chat turned out to be deleted already, and maybe the kept ones with it.
  isGone?: boolean;
  onToggleKept(id: string): void;
};

/**
 * The memories that go with a chat, each with Keep, and those that stay. Its parts stand directly in
 * the scrolling part of the delete question, so that the number stays in sight from its first line.
 */
export function ChatMemories(props: ChatMemoriesProps) {
  const { lists, keptIds, newIds, canPress } = props;
  const { deleted, staying, olderVersionsNote } = lists;
  const { onToggleKept } = useSteady({ onToggleKept: props.onToggleKept });
  const keptCount = deleted.filter(({ id }) => keptIds.has(id)).length;
  const wantedWords = `${keptCount} ${keptCount === 1 ? 'memory' : 'memories'} you wanted to keep`;
  const numberRef = useRef<HTMLHeadingElement>(null);
  // With new rows it takes the place of the short question, which had no list.
  const listsBefore = useRef(newIds.size > 0 ? undefined : lists);

  // A list that takes the place of another one shows first what is new in it, or else its start. The
  // number is always in sight, so the browser would not scroll to it, but to what follows it.
  useLayoutEffect(() => {
    if (listsBefore.current === lists) return;
    listsBefore.current = lists;
    const number = numberRef.current;
    const firstNewRow = number?.parentElement?.querySelector('[data-new="true"]');
    const start = firstNewRow ?? number?.nextElementSibling;
    start?.scrollIntoView({ block: 'start' });
  }, [lists]);

  return (
    <>
      <h3 ref={numberRef} className="chat-memories-number">
        {props.isGone ? wantedWords : wordsOfNumber(deleted.length - keptCount, keptCount)}
      </h3>
      {deleted.length > 0 && (
        <>
          {!props.isGone && <p className="chat-memories-note">{olderVersionsNote}</p>}
          <ul className="chat-memories-list">
            {deleted.map((memory) => (
              <GoingRow
                key={memory.id}
                memory={memory}
                isKept={keptIds.has(memory.id)}
                isNew={newIds.has(memory.id)}
                canPress={canPress}
                onToggleKept={onToggleKept}
              />
            ))}
          </ul>
        </>
      )}
      {staying.length > 0 && (
        <>
          <h3 className="chat-memories-staying">
            {staying.length === 1 ? '1 memory stays' : `${staying.length} memories stay`}
          </h3>
          <ul className="chat-memories-list">
            {staying.map((memory) => (
              <StayingRow key={memory.id} memory={memory} />
            ))}
          </ul>
        </>
      )}
    </>
  );
}
