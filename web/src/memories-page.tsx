import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AlertMark } from './alert-mark.tsx';
import type { MemoriesPlace } from './chat-address.ts';
import { LoadFailure, SkeletonRows, shownDate } from './chat-list-rows.tsx';
import { useDroppedFiles } from './dropped-files.ts';
import type { AllMemories as MemoriesAnswer, MemoriesApi } from './memories-types.ts';
import { MemoryList } from './memory-list.tsx';
import { OneMemory, type StatusLineWords } from './one-memory.tsx';
import { strengthWord } from './strength-words.ts';
import type { ChatSummary } from './types.ts';
import { type MemoriesRead, useMemories } from './use-memories.ts';
import { useNewDay } from './use-new-day.ts';
import { useSteady } from './use-steady.ts';
import './memories-page.css';

// As long as the skeletons take to show.
const SLOW_LOAD_MILLISECONDS = 300;
const LOADING = 'Loading the memories';

type MemoriesPageProps = StatusLineWords & {
  place: MemoriesPlace;
  api: MemoriesApi;
  chats: ChatSummary[]; // every one, to name those that a memory came from
  areChatsLoading: boolean;
  isReloading: boolean; // for a new login
  onLoginEnded(): void;
  onOpenAll(): void;
  onOpenMemory(memoryId: string): void;
  onOpenChat(chatId: string): void;
};

/** What stands under the bar at an address of the memories. */
export function MemoriesPage({ place, onOpenMemory, ...props }: MemoriesPageProps) {
  // Nothing here takes a file, and without this the browser would open a dropped one.
  useDroppedFiles(undefined);
  const memoryId = 'memoryId' in place ? place.memoryId : undefined;
  const regionRef = useRef<HTMLDivElement>(null);

  /** What had the focus can be gone, and the focus with it. */
  function takeLostFocus() {
    if (document.activeElement !== document.body) return;
    regionRef.current?.focus({ focusVisible: false });
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: each place takes the focus once
  useEffect(takeLostFocus, [memoryId]);

  return (
    // Each memory gets a page of its own, which starts at its top and fades in.
    // The focus on what scrolls lets the page keys scroll it.
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for the fields of a form
    <div
      key={memoryId}
      ref={regionRef}
      className="memories-page"
      role="group"
      aria-label={memoryId === undefined ? 'Memories' : 'Memory'}
      tabIndex={-1}
    >
      {memoryId === undefined ? (
        <AllMemories onOpenMemory={onOpenMemory} takeLostFocus={takeLostFocus} {...props} />
      ) : (
        <OneMemory memoryId={memoryId} onShowNewer={onOpenMemory} {...props} />
      )}
    </div>
  );
}

type AllMemoriesProps = StatusLineWords &
  Pick<MemoriesPageProps, 'api' | 'isReloading' | 'onLoginEnded' | 'onOpenMemory'> & {
    takeLostFocus(): void;
  };

/** Every current memory, and under which of the states of their read they stand. */
function AllMemories({ api, isReloading, takeLostFocus, ...props }: AllMemoriesProps) {
  const { all, problem, isTrying, retry } = useMemories(api, props.onLoginEnded);
  const { onOpenMemory } = useSteady({ onOpenMemory: props.onOpenMemory });
  const rowsMovedAtRef = useRowsMovedAt(all);
  // While the page loads anew for a login, no failure is told.
  const shownProblem = isReloading ? undefined : problem;

  // A read can take away the row that had the focus, and a try its own button.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change takes the focus once
  useEffect(takeLostFocus, [all, problem]);

  function contents() {
    if (!all) return null;
    if (all.memories.length === 0) return <NoMemories />;
    return (
      <>
        {all.count > all.memories.length && (
          <p className="all-memories-muted">{shownSentence(all.memories.length, all.count)}</p>
        )}
        <MemoryList
          memories={all.memories}
          onOpenMemory={onOpenMemory}
          rowsMovedAtRef={rowsMovedAtRef}
          today={new Date().toDateString()}
        />
      </>
    );
  }

  return (
    <div className="all-memories">
      {!all && !shownProblem && <Loading say={props.say} takeBack={props.takeBack} />}
      {all && isTrying && (
        <LoadingAgain say={props.say} takeBack={props.takeBack} rowsMovedAtRef={rowsMovedAtRef} />
      )}
      {shownProblem && (
        <NoticeOverRows rowsMovedAtRef={rowsMovedAtRef}>
          <ReadProblem problem={shownProblem} readAt={all?.readAt} onRetry={retry} />
        </NoticeOverRows>
      )}
      {contents()}
    </div>
  );
}

export function shownSentence(shown: number, count: number): string {
  const strongest = `The ${shown.toLocaleString('en-US')} strongest`;
  return `${strongest} of ${count.toLocaleString('en-US')} are shown. A search finds the others.`;
}

/** When the rows, or what stands over them, last changed. A read that leaves them alone does not count. */
function useRowsMovedAt(all: MemoriesAnswer | undefined) {
  const rowsMovedAtRef = useRef(Number.NEGATIVE_INFINITY);
  const drawnRef = useRef<string>(undefined);
  useLayoutEffect(() => {
    if (!all) return;
    const drawn = whatPlacesRows(all);
    const isChanged = drawnRef.current !== undefined && drawnRef.current !== drawn;
    if (isChanged) rowsMovedAtRef.current = performance.now();
    drawnRef.current = drawn;
  }, [all]);
  return rowsMovedAtRef;
}

/** The rows in their order, each with its group, and whether the sentence stands over them. */
function whatPlacesRows({ memories, count }: MemoriesAnswer): string {
  const rows = memories.map(
    ({ id, strength, isPinned }) => `${id} ${strengthWord(strength, isPinned)}`,
  );
  return `${count > memories.length} ${rows.join()}`;
}

/** Whether a load is no quick one. The status line then says what loads, until the load ends. */
function useSlowLoad({ say, takeBack }: StatusLineWords): boolean {
  const [isSlow, setIsSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setIsSlow(true);
      say(LOADING);
    }, SLOW_LOAD_MILLISECONDS);
    return () => {
      clearTimeout(timer);
      takeBack(LOADING);
    };
  }, [say, takeBack]);
  return isSlow;
}

function Loading({ say, takeBack }: StatusLineWords) {
  useSlowLoad({ say, takeBack });
  return <SkeletonRows />;
}

type RowsMovedAtRef = { rowsMovedAtRef: RefObject<number> };

/** Stands in the notice's place while a try runs, so that the old rows do not pass for new ones. */
function LoadingAgain({ say, takeBack, rowsMovedAtRef }: StatusLineWords & RowsMovedAtRef) {
  const isSlow = useSlowLoad({ say, takeBack });
  if (!isSlow) return null;
  return (
    <NoticeOverRows rowsMovedAtRef={rowsMovedAtRef}>
      <p className="all-memories-muted">{LOADING}</p>
    </NoticeOverRows>
  );
}

/** Stays in sight while the rows scroll. It moves them as it comes and as it goes. */
function NoticeOverRows({ rowsMovedAtRef, children }: RowsMovedAtRef & { children: ReactNode }) {
  useLayoutEffect(() => {
    rowsMovedAtRef.current = performance.now();
    return () => {
      rowsMovedAtRef.current = performance.now();
    };
  }, [rowsMovedAtRef]);
  return <div className="all-memories-notice">{children}</div>;
}

function NoMemories() {
  return (
    <>
      <p className="all-memories-lead">Nothing is remembered yet.</p>
      <p className="all-memories-muted">
        Gengar saves what is worth keeping as you talk. Each save shows in the chat, with Undo.
      </p>
    </>
  );
}

type ReadProblemProps = {
  problem: NonNullable<MemoriesRead['problem']>;
  readAt: string | undefined; // of the memories that stand under it
  onRetry(): void;
};

function ReadProblem({ problem, readAt, onRetry }: ReadProblemProps) {
  useNewDay();
  if (problem === 'login-ended') return <LoginEnded />;
  const sentence =
    readAt === undefined
      ? 'The memories did not load.'
      : `The memories were not read again. What you see is from ${shownDate(readAt)}.`;
  return <LoadFailure sentence={sentence} onRetry={onRetry} />;
}

function LoginEnded() {
  return (
    <div className="chat-list-failure">
      <p className="chat-list-failure-line" role="alert">
        <AlertMark />
        <span>Your login has ended.</span>
      </p>
      <button type="button" className="quiet-button" onClick={() => location.reload()}>
        Log in again
      </button>
    </div>
  );
}
