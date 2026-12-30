import {
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useState,
} from 'react';
import { AlertMark } from './alert-mark.tsx';
import { ignoreHeldEnter } from './chat-list-rows.tsx';
import { hasCoarsePointer } from './coarse-pointer.ts';
import { LoginEndedLine } from './login-ended-line.tsx';
import type { MemoryRow } from './memories-types.ts';
import { MemoryRows, type MemoryRowsProps } from './memory-list.tsx';
import { MemoryText } from './memory-text.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import { useNewDay } from './use-new-day.ts';
import './memory-search.css';

const LONGEST_SEARCH = 300;
const BUSY_WORD_MILLISECONDS = 200;

export type SearchProblem = 'failed' | 'login-ended';
export type FoundMemories = { words: string; memories: MemoryRow[] };

const PROBLEM_SENTENCES: Record<SearchProblem, string> = {
  failed: 'The search did not work. Press Search to try again.',
  'login-ended': 'Your login has ended.',
};

type MemorySearchProps = {
  fieldRef: RefObject<HTMLInputElement | null>;
  firstWords: string | undefined; // of the last search of this step of the history
  hasResults: boolean; // in the place of the groups
  isUnderWay: boolean;
  problem: SearchProblem | undefined;
  onSearch(words: string): void;
  onClear(): void;
};

/** The field that searches all memories, and under it why the last search did not work. */
export function MemorySearch(props: MemorySearchProps) {
  const { fieldRef, isUnderWay, problem, onSearch, onClear } = props;
  const fieldId = useId();
  const takesLong = useTakesLong(isUnderWay);

  function submit(event: FormEvent) {
    event.preventDefault();
    const field = fieldRef.current;
    if (!field) return;
    const words = field.value.trim();
    if (words === '') {
      onClear();
      return;
    }
    // The keyboard of a phone would cover what the search finds.
    if (hasCoarsePointer()) field.blur();
    onSearch(words);
  }

  function pressKey(event: KeyboardEvent) {
    ignoreHeldEnter(event);
    // Escape of an input method ends a word.
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    if (!props.hasResults && !isUnderWay) return;
    event.preventDefault();
    onClear();
  }

  return (
    <search>
      <form className="memory-search" onSubmit={submit}>
        <label htmlFor={fieldId}>Search all memories</label>
        <input
          ref={fieldRef}
          id={fieldId}
          className="memory-search-field"
          type="search"
          defaultValue={props.firstWords}
          maxLength={LONGEST_SEARCH}
          enterKeyHint="search"
          autoComplete="off"
          autoCapitalize="none"
          onKeyDown={pressKey}
        />
        <button type="submit" className="quiet-button memory-search-button">
          {takesLong ? 'Searching' : 'Search'}
        </button>
      </form>
      {problem && <Problem problem={problem} />}
    </search>
  );
}

/** A quick answer passes without the busy word. */
function useTakesLong(isUnderWay: boolean): boolean {
  const [takesLong, setTakesLong] = useState(false);
  useEffect(() => {
    if (!isUnderWay) return;
    const timer = setTimeout(() => setTakesLong(true), BUSY_WORD_MILLISECONDS);
    return () => {
      clearTimeout(timer);
      setTakesLong(false);
    };
  }, [isUnderWay]);
  return takesLong;
}

/** Not an alert, because the status line of the page says it. */
function Problem({ problem }: { problem: SearchProblem }) {
  return (
    <div className="memory-search-problem">
      {problem === 'login-ended' ? (
        <LoginEndedLine isSaidByStatusLine />
      ) : (
        <p className="chat-list-failure-line">
          <AlertMark />
          <span>{PROBLEM_SENTENCES[problem]}</span>
        </p>
      )}
    </div>
  );
}

/** What the status line says once a search has its answer. */
export function searchOutcome(
  found: FoundMemories | undefined,
  problem: SearchProblem | undefined,
): string | undefined {
  if (problem) return PROBLEM_SENTENCES[problem];
  if (!found) return undefined;
  const { length } = found.memories;
  if (length === 0) return 'Nothing found.';
  return length === 1 ? '1 memory found.' : `${length} memories, the closest first.`;
}

type ClosestMemoriesProps = Pick<MemoryRowsProps, 'onOpenMemory' | 'rowsMovedAtRef'> & {
  found: FoundMemories;
  onClear(): void;
};

/** What a search found, the best first. It stands in the place of the groups. */
export function ClosestMemories({ found, onClear, ...rowProps }: ClosestMemoriesProps) {
  useNewDay();
  const { words, memories } = found;

  function clear() {
    if (!isPressTooSoonAfter(rowProps.rowsMovedAtRef.current)) onClear();
  }

  return (
    <>
      <div className="memory-search-title">
        {memories.length > 0 ? (
          <h2>
            Closest to <MemoryText text={words} isQuoted />: {memories.length}
          </h2>
        ) : (
          <h2>
            Nothing found for <MemoryText text={words} isQuoted />.
          </h2>
        )}
        <button type="button" onClick={clear}>
          Clear
        </button>
      </div>
      {memories.length > 0 ? (
        <MemoryRows memories={memories} today={new Date().toDateString()} {...rowProps} />
      ) : (
        <p className="all-memories-muted">Try another word for it, or a topic.</p>
      )}
    </>
  );
}
