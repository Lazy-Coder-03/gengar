import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { MemoriesPlace } from './chat-address.ts';
import { LoadFailure, SkeletonRows, shownDate } from './chat-list-rows.tsx';
import { hasCoarsePointer } from './coarse-pointer.ts';
import { useDroppedFiles } from './dropped-files.ts';
import { LoginEndedLine } from './login-ended-line.tsx';
import type {
  AllMemories as MemoriesAnswer,
  MemoriesApi,
  OneMemory as Memory,
} from './memories-types.ts';
import { MemoryList } from './memory-list.tsx';
import { createMemoryPins, isInSight, type MemoryPins, type Pinning } from './memory-pin.tsx';
import {
  ClosestMemories,
  type FoundMemories,
  MemorySearch,
  type SearchProblem,
  searchOutcome,
} from './memory-search.tsx';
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

/** Where one step of the browser's history was left, for the way back to it. */
type Visit = {
  scrollTop: number;
  opened?: { address: string; showedRing: boolean; top?: number }; // the link that led away from it
  rowCount?: number;
  isFromList: boolean; // a memory that was opened from the list, which is then the step before
  chatBehind: string | undefined; // the chat that the memories were opened from, or the new chat
  searchWords?: string; // that were sent last, and stand in the field
  shownSearch?: ShownSearch;
};

/**
 * The search whose results stand in the place of the groups. It is kept without them, so that a
 * return shows each memory as it is by then.
 */
type ShownSearch = {
  words: string;
  groupsScrollTop: number; // where the groups were left
};

/**
 * Kept while the page is loaded. Only the id of a step stands in the browser's history. The memories
 * are kept once for all steps, so that none shows what a later read no longer had.
 */
export type Visits = {
  bySteps: Map<string, Visit>;
  current?: Visit; // while the memories are shown
  all?: MemoriesRead['all'];
  memories: Map<string, Memory>;
  pins: MemoryPins;
  isRowPressed: boolean; // and the step to its memory is still to come
  leftMemoryAt: number;
  readListAgain?(): void; // while the list is shown
};

export function createVisits(): Visits {
  const visits: Visits = {
    bySteps: new Map(),
    memories: new Map(),
    pins: createMemoryPins({
      onRead: (memory) => keepMemory(visits, memory),
      onGone: (memoryId) => dropMemory(visits, memoryId),
    }),
    isRowPressed: false,
    leftMemoryAt: Number.NEGATIVE_INFINITY,
  };
  return visits;
}

/** The chat that a first message has made takes the place of the new one. */
export function noteChatMade({ bySteps }: Visits, chatId: string) {
  for (const visit of bySteps.values()) visit.chatBehind ??= chatId;
}

function keepList(visits: Visits, all: NonNullable<Visits['all']>) {
  visits.all = all;
  const ids = new Set(all.memories.map(({ id }) => id));
  for (const { id, state } of visits.memories.values()) {
    // No list has the older versions.
    if (state === 'current' && !ids.has(id)) visits.memories.delete(id);
  }
}

/** After a deleted chat, which took some with it. An answer from before it then counts for nothing. */
export function forgetMemories(visits: Visits) {
  visits.all = undefined;
  visits.memories.clear();
  visits.pins.forget();
  visits.readListAgain?.();
}

function keepMemory(visits: Visits, memory: Memory) {
  // The list has only current ones.
  if (memory.state === 'older') dropMemory(visits, memory.id);
  visits.memories.set(memory.id, memory);
}

/** After an undo, or once its page finds it gone. */
export function forgetMemory(visits: Visits, memoryId: string) {
  dropMemory(visits, memoryId);
  visits.pins.forget(memoryId);
}

function dropMemory(visits: Visits, memoryId: string) {
  for (const { id, newerId } of visits.memories.values()) {
    if (id === memoryId || newerId === memoryId) visits.memories.delete(id);
  }
  if (!visits.all) return;
  const memories = visits.all.memories.filter(({ id }) => id !== memoryId);
  const count = visits.all.count - (visits.all.memories.length - memories.length);
  visits.all = { ...visits.all, memories, count };
}

function stepId(): string | undefined {
  return history.state?.memoriesStep;
}

function visitOfStep(visits: Visits, chatId: string | undefined): Visit {
  const known = visits.bySteps.get(stepId() ?? '');
  if (known) return known;
  // From one place of the memories to the next, the chat behind them stays.
  const chatBehind = visits.current ? visits.current.chatBehind : chatId;
  return { scrollTop: 0, isFromList: visits.isRowPressed, chatBehind };
}

function restorePlace(region: HTMLElement, { scrollTop, opened }: Visit) {
  region.scrollTop = scrollTop;
  const openedLink = opened && linkTo(opened.address, region);
  // A newer read can have put other rows over it.
  if (openedLink && opened.top !== undefined) {
    region.scrollTop += topIn(region, openedLink) - opened.top;
  }
}

/** Whether the page is back at a search and has not drawn anew what it finds. */
function isSearchAwaited(region: HTMLElement, { shownSearch }: Visit): boolean {
  return shownSearch !== undefined && !region.querySelector('.memory-search-title');
}

function forgetPlace(visit: Visit) {
  visit.scrollTop = 0;
  visit.opened = undefined;
}

function notePlace(region: HTMLElement, visit: Visit) {
  visit.scrollTop = region.scrollTop;
  // Forward and Back leave without a press on the link that has the focus.
  const focused = document.activeElement?.closest('.memories-page a');
  if (!visit.opened && focused && isInSight(focused, region)) {
    const address = focused.getAttribute('href') ?? '';
    visit.opened = { address, showedRing: focused.matches(':focus-visible') };
  }
  const link = visit.opened && linkTo(visit.opened.address, region);
  if (visit.opened && link) visit.opened.top = topIn(region, link);
}

function notePlaceOnLeaving(region: HTMLElement, visit: Visit) {
  // A return searches for these words, so the field holds them then.
  if (visit.shownSearch) visit.searchWords = visit.shownSearch.words;
  // The place to come back to is still the one that was noted before.
  if (isSearchAwaited(region, visit)) return;
  notePlace(region, visit);
  // The rows come back without the notice of a failed read, which stood over them.
  const notice = region.querySelector<HTMLElement>('.all-memories-notice');
  visit.scrollTop -= notice?.offsetHeight ?? 0;
}

/**
 * After Back or Forward, and once a search has its rows again: gives the focus to the link that led
 * away, where nothing else has it.
 */
export function returnToOpened({ current: visit }: Visits) {
  const region = document.querySelector<HTMLElement>('.memories-page');
  if (!visit?.opened || !region || isSearchAwaited(region, visit)) return;
  const { address, showedRing } = visit.opened;
  visit.opened = undefined;
  const { activeElement } = document;
  if (activeElement !== document.body && activeElement !== region) return;
  const link = linkTo(address, region);
  if (!link) return;
  // Another width can have moved it out of sight, and then the browser scrolls to it.
  link.focus({ preventScroll: isInSight(link, region), focusVisible: showedRing });
}

function linkTo(address: string, region: Element) {
  return region.querySelector<HTMLElement>(`a[href="${address}"]`);
}

function topIn(region: Element, link: Element): number {
  return link.getBoundingClientRect().top - region.getBoundingClientRect().top;
}

type MemoriesPageProps = StatusLineWords & {
  place: MemoriesPlace; // a new object at each step of the browser's history
  visits: Visits;
  chatId?: string; // of the chat behind the memories as they open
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
export function MemoriesPage({ place, ...props }: MemoriesPageProps) {
  // Nothing here takes a file, and without this the browser would open a dropped one.
  useDroppedFiles(undefined);
  const { visits, api, say, takeBack } = props;
  const pinning = useMemo(
    () => ({ pins: visits.pins, api: visits.pins.watch(api), say, takeBack }),
    [visits, api, say, takeBack],
  );
  const memoryId = 'memoryId' in place ? place.memoryId : undefined;
  const [step, setStep] = useState({ place, count: 0 });
  if (step.place !== place) setStep({ place, count: step.count + 1 });
  // Each step gets a page of its own, which fades in, also one to another list or the same memory.
  // Else it would go on with what the step before showed.
  return (
    <Region key={step.count} memoryId={memoryId} {...props} api={pinning.api} pinning={pinning} />
  );
}

type RegionProps = Omit<MemoriesPageProps, 'place'> & {
  memoryId: string | undefined;
  pinning: Pinning;
};

/** What scrolls under the bar, at the place where this step of the history was left. */
function Region({ memoryId, visits, chatId, onOpenAll, onOpenMemory, ...props }: RegionProps) {
  const regionRef = useRef<HTMLDivElement>(null);
  const isGoingBackRef = useRef(false);
  const [visit] = useState(() => visitOfStep(visits, chatId));

  useLayoutEffect(() => {
    const region = regionRef.current;
    if (!region) return;
    const step = stepId() ?? crypto.randomUUID();
    history.replaceState({ ...history.state, memoriesStep: step }, '');
    visits.bySteps.set(step, visit);
    visits.current = visit;
    visits.isRowPressed = false;
    restorePlace(region, visit);
    return () => {
      visits.current = undefined;
      notePlaceOnLeaving(region, visit);
      if (memoryId !== undefined) visits.leftMemoryAt = performance.now();
    };
  }, [memoryId, visit, visits]);

  function noteOpened(address: string) {
    const showedRing = document.activeElement?.matches(':focus-visible') === true;
    visit.opened = { address, showedRing };
  }

  function openRow(id: string) {
    noteOpened(`/memories/${id}`);
    visits.isRowPressed = true;
    onOpenMemory(id);
  }

  function openChat(id: string) {
    noteOpened(`/chats/${id}`);
    props.onOpenChat(id);
  }

  function openAll() {
    if (!visit.isFromList) {
      onOpenAll();
      return;
    }
    // The browser goes back a moment later, and a second press would go back twice.
    if (isGoingBackRef.current) return;
    isGoingBackRef.current = true;
    history.back();
  }

  /** What had the focus can be gone, and the focus with it. */
  function takeLostFocus() {
    if (document.activeElement !== document.body) return;
    regionRef.current?.focus({ focusVisible: false });
  }

  useEffect(takeLostFocus, []);

  const knownMemory = visits.memories.get(memoryId ?? '');
  const row = visits.all?.memories.find(({ id }) => id === memoryId);

  return (
    // The focus on what scrolls lets the page keys scroll it.
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for the fields of a form
    <div
      ref={regionRef}
      className="memories-page"
      role="group"
      aria-label={memoryId === undefined ? 'Memories' : 'Memory'}
      tabIndex={-1}
      onKeyDown={memoryId === undefined ? pressKeyInList : undefined}
    >
      {memoryId === undefined ? (
        <AllMemories
          {...props}
          visit={visit}
          visits={visits}
          regionRef={regionRef}
          onOpenMemory={openRow}
          takeLostFocus={takeLostFocus}
        />
      ) : (
        <OneMemory
          {...props}
          memoryId={memoryId}
          knownText={(knownMemory ?? row)?.text}
          knownMemory={knownMemory}
          onRead={(memory) => keepMemory(visits, memory)}
          onGone={() => forgetMemory(visits, memoryId)}
          takeLostFocus={takeLostFocus}
          onOpenAll={openAll}
          onOpenChat={openChat}
          onShowNewer={onOpenMemory}
        />
      )}
    </div>
  );
}

function pressKeyInList(event: KeyboardEvent<HTMLElement>) {
  leaveRoomForNotice(event);
  if (event.key === 'Tab' && !event.shiftKey) goOnFromWhatIsInSight(event);
}

/** Where the part of the list that nothing covers starts and ends in the window. */
function openPartOf(region: HTMLElement) {
  const { top, bottom } = region.getBoundingClientRect();
  const notice = region.querySelector('.all-memories-notice');
  return { top: Math.max(top, notice?.getBoundingClientRect().bottom ?? 0), bottom };
}

/** A page key counts only the room below a notice that stays in sight, so that it skips no line. */
function leaveRoomForNotice({ key, currentTarget: region }: KeyboardEvent<HTMLElement>) {
  const isPageKey = key === 'PageDown' || key === 'PageUp' || key === ' ';
  const covered = isPageKey ? openPartOf(region).top - region.getBoundingClientRect().top : 0;
  region.style.scrollPaddingTop = covered > 0 ? `${covered}px` : '';
}

/**
 * Tab goes to the first row in sight, where the browser would scroll away: to the first of all rows,
 * or back to the row or button that had the focus before the list was scrolled.
 */
function goOnFromWhatIsInSight(event: KeyboardEvent<HTMLElement>) {
  const region = event.currentTarget;
  const pressedOn = event.target as Element;
  const { top, bottom } = openPartOf(region);
  const isInPart = (place: DOMRect) => place.bottom > top && place.top < bottom;

  const button = region.querySelector('.all-memories-notice button');
  // The button of the notice is the first stop.
  const isBeforeRows = pressedOn === (button ?? region);
  if (isBeforeRows && region.scrollTop <= 0) return;
  if (!isBeforeRows && isInPart(pressedOn.getBoundingClientRect())) return;

  const links = Array.from(region.querySelectorAll<HTMLElement>('.memory-list-link'));
  const placed = links.map((link) => ({ link, place: link.getBoundingClientRect() }));
  const inPart = placed.filter(({ place }) => isInPart(place));
  const whole = inPart.find(({ place }) => place.top >= top && place.bottom <= bottom);
  // At large text no row can be whole in view.
  const next = whole ?? inPart[0];
  if (!next) return;
  event.preventDefault();
  next.link.focus({ preventScroll: true });
}

type AllMemoriesProps = StatusLineWords &
  Pick<MemoriesPageProps, 'api' | 'visits' | 'isReloading' | 'onLoginEnded' | 'onOpenMemory'> & {
    pinning: Pinning;
    visit: Visit;
    regionRef: RefObject<HTMLElement | null>;
    takeLostFocus(): void;
  };

type SearchState = {
  isUnderWay: boolean;
  isAwaited: boolean; // on return, while nothing stands in the place of what it finds
  found?: FoundMemories; // stays when a later search fails
  problem?: SearchProblem; // of the last answer
};

/** The search over the list. What a step had found is searched for anew on return to it. */
function useSearch(api: MemoriesApi, visit: Visit, regionRef: RefObject<HTMLElement | null>) {
  const isReturn = visit.shownSearch !== undefined;
  const [state, setState] = useState<SearchState>({ isUnderWay: isReturn, isAwaited: isReturn });
  const underWayRef = useRef<{ words: string; isPressed: boolean }>(undefined);
  // What was found may have changed since, and stands only until an answer.
  const isOutdatedRef = useRef(false);

  const send = useCallback(
    async (words: string, isPressed: boolean) => {
      const thisSearch = { words, isPressed };
      underWayRef.current = thisSearch;
      setState((before) => ({ ...before, isUnderWay: true }));
      const answer = await api.searchMemories(words);
      const region = regionRef.current;
      // The page was left, or the search was cleared, or a later one has started.
      if (thisSearch !== underWayRef.current || !region) return;
      underWayRef.current = undefined;
      const wasOutdated = isOutdatedRef.current;
      isOutdatedRef.current = false;

      if (!answer.ok) {
        // An ended login is told in place. The page would load anew for it, and lose the words.
        const problem = answer.failure.kind === 'login-ended' ? 'login-ended' : 'failed';
        const failed = { problem, isUnderWay: false, isAwaited: false } as const;
        if (wasOutdated) {
          // The groups come instead, from their top, where the failure stands.
          forgetPlace(visit);
          visit.shownSearch = undefined;
          setState(failed);
          return;
        }
        setState(({ found }) => ({ ...failed, found }));
        return;
      }
      if (isPressed) forgetPlace(visit);
      else if (!isSearchAwaited(region, visit)) notePlace(region, visit);
      const groupsScrollTop = visit.shownSearch?.groupsScrollTop ?? region.scrollTop;
      visit.shownSearch = { words, groupsScrollTop };
      setState({ found: { words, memories: answer.value }, isUnderWay: false, isAwaited: false });
    },
    [api, visit, regionRef],
  );

  /** Searches anew for what stands on the screen, unless the owner waits for another answer. */
  const repeat = useCallback(() => {
    isOutdatedRef.current = true;
    const underWay = underWayRef.current;
    // Its answer can be from before the change too.
    if (underWay?.isPressed) void send(underWay.words, true);
    else if (visit.shownSearch) void send(visit.shownSearch.words, false);
  }, [send, visit]);

  useEffect(repeat, [repeat]);

  function start(words: string) {
    // Each search can cost a run of the model.
    if (underWayRef.current?.words === words) return;
    visit.searchWords = words;
    void send(words, true);
  }

  function clear() {
    underWayRef.current = undefined;
    if (visit.shownSearch) {
      forgetPlace(visit);
      visit.scrollTop = visit.shownSearch.groupsScrollTop;
    }
    visit.searchWords = undefined;
    visit.shownSearch = undefined;
    setState({ isUnderWay: false, isAwaited: false });
  }

  return { ...state, start, clear, repeat };
}

function contentsUnderField({ isAwaited, found }: Pick<SearchState, 'isAwaited' | 'found'>) {
  if (isAwaited) return 'nothing yet';
  if (found) return found;
  return 'groups';
}

/** Goes to the place of this step each time that other contents come under the field. */
function usePlaceOfContents(
  contents: unknown,
  { visit, visits, regionRef }: Pick<AllMemoriesProps, 'visit' | 'visits' | 'regionRef'>,
) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: other contents have another place
  useLayoutEffect(() => {
    // On arrival the region does it, which is not there yet.
    if (!regionRef.current) return;
    restorePlace(regionRef.current, visit);
    returnToOpened(visits);
  }, [contents, visit, visits, regionRef]);
}

/** Every current memory, and under which of the states of their read they stand. */
function AllMemories({ api, visit, visits, isReloading, ...props }: AllMemoriesProps) {
  const { say, takeBack, pinning, regionRef, takeLostFocus } = props;
  const { problem, isTrying, retry, ...read } = useMemories(api, props.onLoginEnded);
  // On return the rows stand there at once, as they were read before.
  const all = read.all ?? visits.all;
  const { onOpenMemory, onRowCount } = useSteady({
    onOpenMemory: props.onOpenMemory,
    onRowCount: (rowCount: number) => {
      visit.rowCount = rowCount;
    },
  });
  const rowsMovedAtRef = useRowsMovedAt(all);

  const { found, isAwaited, ...search } = useSearch(api, visit, regionRef);
  const fieldRef = useRef<HTMLInputElement>(null);
  const searchProblem = isReloading ? undefined : search.problem;
  const underField = contentsUnderField({ isAwaited, found });
  usePlaceOfContents(all && underField, { visit, visits, regionRef });

  useEffect(() => {
    if (read.all) keepList(visits, read.all);
  }, [read.all, visits]);

  useEffect(() => {
    visits.readListAgain = () => {
      retry();
      search.repeat();
    };
    return () => {
      visits.readListAgain = undefined;
    };
  });

  // The rows can have come in the place of a memory, where a second tap is still to come.
  useLayoutEffect(() => {
    rowsMovedAtRef.current = Math.max(rowsMovedAtRef.current, visits.leftMemoryAt);
  }, [rowsMovedAtRef, visits]);

  // What a search found, and a failure of one, move the rows as they come and as they go.
  useLayoutEffect(() => {
    if (!found && !searchProblem) return;
    rowsMovedAtRef.current = performance.now();
    return () => {
      rowsMovedAtRef.current = performance.now();
    };
  }, [found, searchProblem, rowsMovedAtRef]);

  // While a search runs, the line is empty, so that the same words are said anew.
  const outcome = search.isUnderWay ? undefined : searchOutcome(found, searchProblem);
  useEffect(() => {
    if (!outcome) return;
    say(outcome);
    return () => takeBack(outcome);
  }, [outcome, say, takeBack]);

  // While the page loads anew for a login, no failure is told.
  const shownProblem = isReloading ? undefined : problem;

  // A read can take away the row that had the focus, and a try its own button.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change takes the focus once
  useEffect(takeLostFocus, [all, problem, underField]);

  function startSearch(words: string) {
    search.start(words);
    takeLostFocus();
  }

  function clearSearch() {
    search.clear();
    if (!fieldRef.current) return;
    fieldRef.current.value = '';
    if (hasCoarsePointer()) {
      // The keyboard would come with the focus in the field, and cover the groups.
      regionRef.current?.focus({ preventScroll: true, focusVisible: false });
      return;
    }
    // The groups come back at their old scroll, where the field can be out of sight.
    fieldRef.current.focus({ preventScroll: true });
  }

  function groups(all: MemoriesAnswer) {
    return (
      <>
        {all.count > all.memories.length && (
          <p className="all-memories-muted">{shownSentence(all.memories.length, all.count)}</p>
        )}
        <MemoryList
          memories={all.memories}
          onOpenMemory={onOpenMemory}
          rowsMovedAtRef={rowsMovedAtRef}
          pinning={pinning}
          today={new Date().toDateString()}
          firstRowCount={visit.rowCount}
          onRowCount={onRowCount}
        />
      </>
    );
  }

  function contents() {
    if (!all) return null;
    if (all.memories.length === 0) return <NoMemories />;
    return (
      <>
        <MemorySearch
          fieldRef={fieldRef}
          firstWords={visit.searchWords}
          hasResults={underField !== 'groups'}
          isUnderWay={search.isUnderWay}
          problem={searchProblem}
          onSearch={startSearch}
          onClear={clearSearch}
        />
        {isAwaited && <Loading say={say} takeBack={takeBack} />}
        {found && (
          <ClosestMemories
            found={found}
            onClear={clearSearch}
            onOpenMemory={onOpenMemory}
            rowsMovedAtRef={rowsMovedAtRef}
            pinning={pinning}
          />
        )}
        {underField === 'groups' && groups(all)}
      </>
    );
  }

  return (
    <div className="all-memories">
      {!all && !shownProblem && <Loading say={say} takeBack={takeBack} />}
      {all && isTrying && (
        <LoadingAgain say={say} takeBack={takeBack} rowsMovedAtRef={rowsMovedAtRef} />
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
  const noticeRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    rowsMovedAtRef.current = performance.now();
    return () => {
      rowsMovedAtRef.current = performance.now();
    };
  }, [rowsMovedAtRef]);

  useEffect(() => {
    const notice = noticeRef.current;
    if (!notice) return;
    // It is first called once the notice is laid out and the browser has held the rows in place.
    const placed = new ResizeObserver(() => {
      placed.disconnect();
      showFocusedRowBelow(notice);
    });
    placed.observe(notice);
    return () => placed.disconnect();
  }, []);

  return (
    <div ref={noticeRef} className="all-memories-notice">
      {children}
    </div>
  );
}

/** The browser holds the rows in place as a notice comes, and so can leave one under it. */
function showFocusedRowBelow(notice: HTMLElement) {
  const region = notice.closest('.memories-page');
  const control = document.activeElement?.closest('.memory-list-rows :is(a, button)');
  if (!region || !control || !isInSight(control, region)) return;
  const covered = notice.getBoundingClientRect().bottom - control.getBoundingClientRect().top;
  if (covered > 0) region.scrollTop -= covered;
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
  if (problem === 'login-ended') return <LoginEndedLine />;
  const sentence =
    readAt === undefined
      ? 'The memories did not load.'
      : `The memories were not read again. What you see is from ${shownDate(readAt)}.`;
  return <LoadFailure sentence={sentence} onRetry={onRetry} />;
}
