import {
  Fragment,
  type MouseEvent,
  memo,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { ignoreHeldEnter } from './chat-list-rows.tsx';
import { shortDay } from './formatted-date.ts';
import type { MemoryRow } from './memories-types.ts';
import {
  type Known,
  MemoryPin,
  type Pinning,
  strengthOrPinRemoved,
  useMemoryPin,
} from './memory-pin.tsx';
import { MemoryText } from './memory-text.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import { type StrengthWord, strengthWord } from './strength-words.ts';
import { useNewDay } from './use-new-day.ts';
import './memory-list.css';

const ROWS_AT_A_TIME = 100;
const GROUPS: StrengthWord[] = ['Pinned', 'Strong', 'Clear', 'Fading', 'Faint'];

export type MemoryRowsProps = {
  memories: MemoryRow[];
  onOpenMemory(memoryId: string): void;
  rowsMovedAtRef: RefObject<number>; // when rows, or something over them, last changed
  pinning: Pinning;
  // Draws the days anew on another day where a sleep of the device holds back the timer of midnight.
  today: string;
};

type MemoryListProps = MemoryRowsProps & {
  firstRowCount?: number; // how many rows stood there when the list was left
  onRowCount(rowCount: number): void;
};

/**
 * The memories in groups by their strength in words. Held by `memo`, because the page is drawn again
 * for every piece of a reply that runs behind it.
 */
export const MemoryList = memo(function MemoryList(props: MemoryListProps) {
  const { memories, onOpenMemory, rowsMovedAtRef, pinning, onRowCount } = props;
  const [rowCount, setRowCount] = useState(props.firstRowCount ?? ROWS_AT_A_TIME);
  useNewDay();
  const strongestFirst = memories.toSorted(byStrengthThenNewest);
  const groups = GROUPS.map((word) => ({
    word,
    rows: strongestFirst.filter((memory) => wordOf(memory) === word),
  }));
  const inOrder = groups.flatMap(({ rows }) => rows);
  const shown = new Set(inOrder.slice(0, rowCount));

  function showMore(event: MouseEvent) {
    const showedRing = event.currentTarget.matches(':focus-visible');
    const firstNew = inOrder[rowCount];
    // The button stands there only while a row is left.
    if (!firstNew) return;
    const nextCount = rowCount + ROWS_AT_A_TIME;
    // The new rows are drawn first, so that one can take the focus.
    flushSync(() => setRowCount(nextCount));
    onRowCount(nextCount);
    rowsMovedAtRef.current = performance.now();
    const link = document.querySelector<HTMLElement>(
      `.memory-list-link[href="${memoryAddress(firstNew.id)}"]`,
    );
    link?.focus({ focusVisible: showedRing });
  }

  return (
    <>
      {groups.map(({ word, rows }) => {
        const shownRows = rows.filter((memory) => shown.has(memory));
        if (shownRows.length === 0) return null;
        return (
          <Fragment key={word}>
            <h2 className="memory-list-heading">
              {word}, {rows.length.toLocaleString('en-US')}
            </h2>
            <MemoryRows
              memories={shownRows}
              onOpenMemory={onOpenMemory}
              rowsMovedAtRef={rowsMovedAtRef}
              pinning={pinning}
              today={new Date().toDateString()}
            />
          </Fragment>
        );
      })}
      {rowCount < inOrder.length && (
        <div className="memory-list-more">
          <button type="button" className="quiet-button" onClick={showMore}>
            Show {Math.min(ROWS_AT_A_TIME, inOrder.length - rowCount)} more
          </button>
          <p>
            {rowCount.toLocaleString('en-US')} of {inOrder.length.toLocaleString('en-US')} are shown
          </p>
        </div>
      )}
    </>
  );
});

/** Rows in the order that they are given in. */
export function MemoryRows({ memories, ...rowProps }: MemoryRowsProps) {
  return (
    <ul className="memory-list-rows">
      {memories.map((memory) => (
        <Row key={memory.id} memory={memory} {...rowProps} />
      ))}
    </ul>
  );
}

type RowProps = Omit<MemoryRowsProps, 'memories'> & {
  memory: MemoryRow;
};

/** Held by `memo`, so that more rows, or the pin of one, draw none of those that stand there. */
const Row = memo(function Row({ memory: read, onOpenMemory, rowsMovedAtRef, pinning }: RowProps) {
  const pin = useMemoryPin(pinning.pins, read.id);
  const memory = { ...read, ...pin.known };
  const rowRef = useRef<HTMLLIElement>(null);
  const heightRef = useRef<number>(undefined);

  // The rows below move only with another height. No press on them is lost otherwise.
  useLayoutEffect(() => {
    const height = rowRef.current?.getBoundingClientRect().height;
    if (heightRef.current !== undefined && height !== heightRef.current) pinning.pins.noteChange();
    heightRef.current = height;
  });

  function open(event: MouseEvent) {
    if (pin.refusePressTooSoon() || isPressTooSoonAfter(rowsMovedAtRef.current)) {
      event.preventDefault();
      return;
    }
    // A press with a modifier key asks the browser for a new tab or window.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpenMemory(memory.id);
  }

  return (
    <li ref={rowRef}>
      {/* The focus can come here while the Enter that brought it is still held. */}
      <a
        className="memory-list-link"
        href={memoryAddress(memory.id)}
        onClick={open}
        onKeyDown={ignoreHeldEnter}
      >
        <MemoryText text={memory.text} />
      </a>
      <Facts memory={memory} />
      <MemoryPin
        memory={memory}
        pin={pin}
        pinning={pinning}
        className="memory-list-pin"
        rowsMovedAtRef={rowsMovedAtRef}
      />
    </li>
  );
});

function memoryAddress(memoryId: string): string {
  return `/memories/${memoryId}`;
}

function byStrengthThenNewest(one: MemoryRow, other: MemoryRow): number {
  if (one.strength !== other.strength) return other.strength - one.strength;
  return Date.parse(other.createdAt) - Date.parse(one.createdAt);
}

function wordOf({ strength, isPinned }: MemoryRow): StrengthWord {
  return strengthWord(strength, isPinned);
}

function Facts({ memory }: { memory: Known }) {
  const { kind, createdAt, topics } = memory;
  const word = strengthOrPinRemoved(memory);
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
