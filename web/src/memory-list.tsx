import { Fragment, type MouseEvent, memo, type RefObject } from 'react';
import { shortDay } from './formatted-date.ts';
import type { MemoryRow } from './memories-types.ts';
import { MemoryText } from './memory-text.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import { type StrengthWord, strengthWord } from './strength-words.ts';
import { useNewDay } from './use-new-day.ts';
import './memory-list.css';

const GROUPS: StrengthWord[] = ['Pinned', 'Strong', 'Clear', 'Fading', 'Faint'];

type MemoryListProps = {
  memories: MemoryRow[];
  onOpenMemory(memoryId: string): void;
  rowsMovedAtRef: RefObject<number>; // when rows, or something over them, last changed
  // Draws the days anew on another day where a sleep of the device holds back the timer of midnight.
  today: string;
};

/**
 * The memories in groups by their strength in words. Held by `memo`, because the page is drawn again
 * for every piece of a reply that runs behind it.
 */
export const MemoryList = memo(function MemoryList(props: MemoryListProps) {
  const { memories, onOpenMemory, rowsMovedAtRef } = props;
  useNewDay();
  const strongestFirst = memories.toSorted(byStrengthThenNewest);

  function open(event: MouseEvent, memoryId: string) {
    if (isPressTooSoonAfter(rowsMovedAtRef.current)) {
      event.preventDefault();
      return;
    }
    // A press with a modifier key asks the browser for a new tab or window.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpenMemory(memoryId);
  }

  return GROUPS.map((word) => {
    const group = strongestFirst.filter((memory) => wordOf(memory) === word);
    if (group.length === 0) return null;
    return (
      <Fragment key={word}>
        <h2 className="memory-list-heading">
          {word}, {group.length.toLocaleString('en-US')}
        </h2>
        <ul className="memory-list-rows">
          {group.map((memory) => (
            <li key={memory.id}>
              <a
                className="memory-list-link"
                href={`/memories/${memory.id}`}
                onClick={(event) => open(event, memory.id)}
              >
                <MemoryText text={memory.text} />
              </a>
              <Facts memory={memory} />
            </li>
          ))}
        </ul>
      </Fragment>
    );
  });
});

function byStrengthThenNewest(one: MemoryRow, other: MemoryRow): number {
  if (one.strength !== other.strength) return other.strength - one.strength;
  return Date.parse(other.createdAt) - Date.parse(one.createdAt);
}

function wordOf({ strength, isPinned }: MemoryRow): StrengthWord {
  return strengthWord(strength, isPinned);
}

function Facts({ memory }: { memory: MemoryRow }) {
  const { kind, createdAt, topics } = memory;
  const word = wordOf(memory);
  return (
    <p className="memory-list-facts">
      {word === 'Pinned' ? <strong>Pinned</strong> : word}, {kind},{' '}
      <span className="memory-list-day">{shortDay(createdAt)}</span>
      {topics.length > 0 && '. Topics:'}
      {topics.map((topic, index) => (
        <Fragment key={topic}>
          {' '}
          <span className="memory-list-topic">
            <MemoryText text={topic} />
            {index < topics.length - 1 && ','}
          </span>
        </Fragment>
      ))}
    </p>
  );
}
