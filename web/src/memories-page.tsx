import {
  Component,
  type KeyboardEvent,
  type MouseEvent,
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
import { ExportSheet } from './export-sheet.tsx';
import { LoginEndedLine } from './login-ended-line.tsx';
import type { Choice } from './map-choice.ts';
import type { ViewPlace } from './map-view.ts';
import { changedMemoryIn, isMemoryGone } from './memories-api.ts';
import type {
  AllMemories as MemoriesAnswer,
  MemoriesApi,
  OneMemory as Memory,
  MemoryRow,
  NewerMemory,
} from './memories-types.ts';
import {
  type Correction,
  type CorrectionOutcome,
  type CorrectionProblem,
  correctOnce,
  type KeptTexts,
  noteNewerVersion,
} from './memory-correction.tsx';
import { type DeleteProblem, PROBLEM_WORDS } from './memory-delete-question.tsx';
import { MemoryList } from './memory-list.tsx';
import { isFoundDeleted, MemoryMap } from './memory-map.tsx';
import { createMemoryPins, isInSight, type MemoryPins, type Pinning } from './memory-pin.tsx';
import {
  ClosestMemories,
  type FoundMemories,
  MemorySearch,
  type SearchProblem,
  searchOutcome,
} from './memory-search.tsx';
import { MemoryText } from './memory-text.tsx';
import { OneMemory, type OpenMemory, type StatusLineWords } from './one-memory.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import { withCodes } from './shown-characters.ts';
import { strengthWord } from './strength-words.ts';
import type { Answer, ChatSummary } from './types.ts';
import { answerOrLost, isAnswerLost } from './use-chat-deletion.ts';
import { type MemoriesRead, useMemories } from './use-memories.ts';
import { useNewDay } from './use-new-day.ts';
import { useSteady } from './use-steady.ts';
import './memories-page.css';

// As long as the skeletons take to show.
const SLOW_LOAD_MILLISECONDS = 300;
const LOADING = 'Loading the memories';
const NO_ROWS: MemoryRow[] = [];

// From here on the chat list has a column of its own.
const WIDE = '(min-width: 56.25em)';
// The map of a phone has room for about as many targets of 44 px.
const MOST_ON_MAP_OF_PHONE = 50;

/** The two ways in which all memories stand on the page. */
type MemoriesView = 'map' | 'list';

/** Where one step of the browser's history was left, for the way back to it. */
type Visit = {
  view?: MemoriesView; // on show, once it is known which of the two
  mapScrollTop?: number;
  scrollTop: number; // of the list, or of one memory
  opened?: OpenedLink; // that led away from it
  rowCount?: number;
  choice?: Choice; // on the map
  mapPlace?: ViewPlace;
  isFromList: boolean; // a memory that was opened from the list, which is then the step before
  chatBehind: string | undefined; // the chat that the memories were opened from, or the new chat
  searchWords?: string; // that were sent last, and stand in the field
  shownSearch?: ShownSearch;
};

type OpenedLink = {
  address: string;
  showedRing: boolean;
  top?: number;
  index?: number; // of a row, among all of them
  isDeleted?: boolean; // and the row that then stands at its index takes its place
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
  forgottenCount: number; // how many times something was forgotten
  wordsOnArrival?: string; // for the status line, once the page that a delete leads to is there
  openList?: OpenList;
  openMemory?: OpenMemory;
  deletedIds: Set<string>; // no step leads to them again
  keptTexts: KeptTexts;
  isKeptTextInDoubt: boolean; // since a memory may have gone with a chat, an undo or a version found gone
  lostCorrectionsOn: Set<string>; // the versions that they named, without what was typed
  wordsForList?: WordsInSight; // of a correction that was not saved, until the list is opened
  wordsInSight?: WordsInSight; // over the list, or waiting for it behind a memory
  showWords?(words: WordsInSight | undefined): void; // in their place, while the memories are shown
};

/** The list, while it is shown. */
type OpenList = {
  readAgain(): void;
  takeOut(memoryId: string): void;
  putNewer(ids: string[], newer: NewerMemory): void; // in the place of these versions
  // What came of a delete or a correction whose page was left.
  tell(words: string, memoryIds?: string[]): void;
  dropTold(isGone: (memoryIds: string[]) => boolean): void;
};

export function createVisits(): Visits {
  const visits: Visits = {
    bySteps: new Map(),
    memories: new Map(),
    pins: createMemoryPins({
      onRead: (memory) => keepMemory(visits, memory),
      onGone(memoryId) {
        dropWordsAbout(visits, memoryId);
        dropMemory(visits, memoryId);
        dropTextTypedOn(visits, memoryId);
      },
    }),
    isRowPressed: false,
    leftMemoryAt: Number.NEGATIVE_INFINITY,
    forgottenCount: 0,
    deletedIds: new Set(),
    keptTexts: new Map(),
    isKeptTextInDoubt: false,
    lostCorrectionsOn: new Set(),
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
  dropTextsWithoutMemory(visits, all);
  if (all.count > all.memories.length) return;
  const known = new Set(all.memories.flatMap(({ id, placeId }) => [id, placeId]));
  dropWords(visits, (named) => !named.some((id) => known.has(id)));
}

/** Only a list of all memories tells that one is gone, and a newer version has its place. */
function dropTextsWithoutMemory(visits: Visits, { memories, count }: MemoriesAnswer) {
  if (!visits.isKeptTextInDoubt || count > memories.length) return;
  visits.isKeptTextInDoubt = false;
  for (const [place, { newerId }] of visits.keptTexts) {
    const isThere = memories.some(({ id, placeId }) => id === newerId || placeId === place);
    if (!isThere) visits.keptTexts.delete(place);
  }
}

/** After a deleted chat, which took some with it. An answer from before it then counts for nothing. */
export function forgetMemories(visits: Visits) {
  visits.forgottenCount += 1;
  visits.isKeptTextInDoubt = true;
  visits.all = undefined;
  visits.memories.clear();
  visits.pins.forget();
  // Any memory can have gone.
  dropWords(visits, () => true);
  visits.openList?.readAgain();
}

function keepMemory(visits: Visits, memory: Memory) {
  // The list has only current ones.
  if (memory.state === 'older') dropMemory(visits, memory.id);
  visits.memories.set(memory.id, memory);
  if (memory.state === 'older' && memory.newerId === null) {
    dropTextsOf(visits, [memory.id], [memory.placeId]);
    dropWords(visits, (named) => named.includes(memory.placeId));
  }
}

/** Drops the words over the list and those of the status line when they name a memory that is gone. */
function dropWords(visits: Visits, isGone: (memoryIds: string[]) => boolean) {
  const isToGo = (words?: WordsInSight) => words?.memoryIds && isGone(words.memoryIds);
  if (isToGo(visits.wordsForList)) visits.wordsForList = undefined;
  // A change to the same words could bring them back after they went at a step.
  if (isToGo(visits.wordsInSight)) visits.showWords?.(undefined);
  visits.openList?.dropTold(isGone);
}

/** Before this version is forgotten, since what is known of it tells the place of its memory. */
function dropWordsAbout(visits: Visits, memoryId: string) {
  const row = visits.all?.memories.find(({ id }) => id === memoryId);
  const placeId = (visits.memories.get(memoryId) ?? row)?.placeId;
  dropWords(visits, (named) => named.some((id) => id === memoryId || id === placeId));
}

/** Drops what was typed for these versions, or for any other of these histories. */
function dropTextsOf({ keptTexts }: Visits, ids: string[], placeIds: string[]) {
  for (const [place, { versionId, newerId = '' }] of keptTexts) {
    const isOfThem = placeIds.includes(place) || ids.includes(versionId) || ids.includes(newerId);
    if (isOfThem) keptTexts.delete(place);
  }
}

/**
 * For a version that is gone. An undo elsewhere can have made an older one current again, so the next
 * list tells whether a text typed for that one goes.
 */
function dropTextTypedOn(visits: Visits, memoryId: string) {
  visits.isKeptTextInDoubt = true;
  for (const [place, { versionId }] of visits.keptTexts) {
    if (versionId === memoryId) visits.keptTexts.delete(place);
  }
  visits.lostCorrectionsOn.delete(memoryId);
}

/** After a delete, or once a read finds it gone. */
function forgetGone(visits: Visits, memoryId: string) {
  forgetMemory(visits, memoryId);
  dropTextTypedOn(visits, memoryId);
}

/** Also around an undo, after which the memory can still be there. */
export function forgetMemory(visits: Visits, memoryId: string) {
  visits.forgottenCount += 1;
  visits.isKeptTextInDoubt = true;
  dropWordsAbout(visits, memoryId);
  dropMemory(visits, memoryId);
  // One can be of its history and name a newer version that was itself replaced since that read.
  for (const { id, state } of visits.memories.values()) {
    if (state === 'older') visits.memories.delete(id);
  }
  visits.pins.forget(memoryId);
  visits.openList?.takeOut(memoryId);
  visits.openMemory?.forget(memoryId);
}

/**
 * A newer version has taken the place of these. A read that was sent before counts for nothing, since
 * it can still have their text.
 */
function noteReplaced(visits: Visits, ids: string[], newer: NewerMemory) {
  visits.forgottenCount += 1;
  for (const { id, newerId } of visits.memories.values()) {
    if (ids.includes(id) || ids.includes(newerId ?? '')) visits.memories.delete(id);
  }
  for (const id of ids) {
    visits.pins.forget(id);
    noteNewerVersion(visits.keptTexts, id, newer.id);
  }
  const addresses = ids.map((id) => `/memories/${id}`);
  for (const visit of visits.bySteps.values()) {
    if (!visit.opened || !addresses.includes(visit.opened.address)) continue;
    visit.opened = { ...visit.opened, address: `/memories/${newer.id}` };
  }
  if (visits.all) {
    const memories = withNewer(visits.all.memories, ids, newer);
    const count = visits.all.count - (visits.all.memories.length - memories.length);
    visits.all = { ...visits.all, memories, count };
  }
  visits.openList?.putNewer(ids, newer);
}

/** These versions may have been replaced. A read that was sent before counts for nothing. */
function forgetRead(visits: Visits, ids: string[]) {
  visits.forgottenCount += 1;
  for (const id of ids) visits.memories.delete(id);
}

/** The newer version can have a row of its own already, when the memory joined another one. */
function withNewer(memories: MemoryRow[], ids: string[], newer: NewerMemory): MemoryRow[] {
  const isOld = ({ id }: MemoryRow) => ids.includes(id) && id !== newer.id;
  const firstOld = memories.find(isOld);
  if (!firstOld) return memories; // Read since, a row says more than what was typed.
  const kept = memories.find(({ id }) => id === newer.id) ?? firstOld;
  return memories
    .filter((memory) => memory === kept || !isOld(memory))
    .map((memory) => (memory === kept ? { ...memory, ...newer } : memory));
}

/** Every version that the page knows went with it. The oldest one's id tells them. */
function noteHistoryDeleted(visits: Visits, ids: string[]) {
  const known = ids.flatMap((id) => visits.memories.get(id) ?? []);
  const placeIds = known.map(({ placeId }) => placeId);
  dropTextsOf(visits, ids, placeIds);
  for (const { id, placeId } of visits.memories.values()) {
    if (placeIds.includes(placeId)) visits.deletedIds.add(id);
  }
  for (const id of ids) visits.deletedIds.add(id);
}

/** A memory that is gone. Its older versions are known to be gone only where this delete took them. */
type Gone = { kind: 'gone'; words: string; isHistoryDeleted: boolean };

/** What the status line says in a chat or while another memory is open. */
const WORDS_ELSEWHERE: Record<(Gone | DeleteProblem)['kind'], string> = {
  gone: 'The memory you left was deleted.',
  failed: 'The memory you left was not deleted.',
  changed: 'The memory you left was not deleted.',
  unknown: 'Whether the memory you left was deleted is not known.',
  // It can have ended before the delete or after it.
  'login-ended': PROBLEM_WORDS['login-ended'],
};

// Without its text, since that went with it.
const NOT_CORRECTED_BUT_DELETED = 'Not corrected: this memory was deleted meanwhile.';

/** Sends one delete, and after a lost answer one read. */
async function deleteOnce(
  api: MemoriesApi,
  { id, olderVersions }: Pick<Memory, 'id' | 'olderVersions'>,
): Promise<Gone | DeleteProblem> {
  const answer = await answerOrLost(api.deleteMemory(id, olderVersions));
  if (answer.ok) return { kind: 'gone', words: 'Deleted.', isHistoryDeleted: true };
  const { failure } = answer;
  const current = changedMemoryIn(failure);
  // An undo elsewhere can have taken this version alone, and an older one is current again.
  if (isMemoryGone(failure) || current === null) {
    return { kind: 'gone', words: 'This memory was already deleted.', isHistoryDeleted: false };
  }
  if (current) return { kind: 'changed', current };
  if (failure.kind === 'login-ended') return { kind: 'login-ended' };
  if (!isAnswerLost(failure)) return { kind: 'failed' };

  const read = await answerOrLost(api.readMemory(id));
  if (read.ok) return { kind: 'failed' };
  if (isMemoryGone(read.failure)) {
    return { kind: 'gone', words: 'Deleted.', isHistoryDeleted: false };
  }
  return { kind: read.failure.kind === 'login-ended' ? 'login-ended' : 'unknown' };
}

/** The same requests. A memory that was read while one was forgotten may be that one: it is read anew. */
function readPastForgetting(visits: Visits, api: MemoriesApi): MemoriesApi {
  async function readMemory(id: string): Promise<Answer<Memory>> {
    const { forgottenCount } = visits;
    const answer = await api.readMemory(id);
    return forgottenCount === visits.forgottenCount ? answer : readMemory(id);
  }
  return { ...api, readMemory };
}

/** The same requests. Whoever reads an older version, a text typed for it is then found at the newer. */
function noteNewerInReads({ keptTexts }: Visits, api: MemoriesApi): MemoriesApi {
  async function readMemory(id: string) {
    const answer = await api.readMemory(id);
    if (answer.ok && answer.value.newerId) noteNewerVersion(keptTexts, id, answer.value.newerId);
    return answer;
  }
  return { ...api, readMemory };
}

/** On the way back to its list, the focus then goes to the row that has taken its place. */
function noteRowDeleted({ bySteps }: Visits, memoryId: string, showedRing: boolean) {
  for (const visit of bySteps.values()) {
    if (visit.opened?.address !== `/memories/${memoryId}`) continue;
    visit.opened = { ...visit.opened, isDeleted: true, showedRing };
  }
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

function visitOfStep(
  visits: Visits,
  chatId: string | undefined,
  view: MemoriesView | undefined,
): Visit {
  const known = visits.bySteps.get(stepId() ?? '');
  if (known) return known;
  // From one place of the memories to the next, the chat behind them stays.
  const chatBehind = visits.current ? visits.current.chatBehind : chatId;
  return { view, scrollTop: 0, isFromList: visits.isRowPressed, chatBehind };
}

function restorePlace(region: HTMLElement, visit: Visit) {
  if (visit.view === 'map') {
    region.scrollTop = visit.mapScrollTop ?? 0;
    return;
  }
  const { scrollTop, opened } = visit;
  region.scrollTop = scrollTop;
  const openedLink = opened && linkTo(opened.address, region);
  // A newer read can have put other rows over it.
  if (openedLink && opened.top !== undefined) {
    region.scrollTop += topIn(region, openedLink) - opened.top;
  }
}

/** The place is noted as it is without a notice, and one can stand there on arrival. */
function placeUnderNotice(region: HTMLElement, visit: Visit): Visit {
  const notice = region.querySelector<HTMLElement>('.all-memories-notice');
  if (!notice || visit.scrollTop === 0) return visit;
  return { ...visit, scrollTop: visit.scrollTop + notice.offsetHeight };
}

/** Whether the page is back at a search and has not drawn anew what it finds. */
function isSearchAwaited(region: HTMLElement, { view, shownSearch }: Visit): boolean {
  if (view === 'map' || shownSearch === undefined) return false;
  return !region.querySelector('.memory-search-title');
}

function forgetPlace(visit: Visit) {
  visit.scrollTop = 0;
  visit.opened = undefined;
}

/** The place in the list stays as it was noted while the map stands there. */
function notePlace(region: HTMLElement, visit: Visit) {
  if (visit.view === 'map') return;
  visit.scrollTop = region.scrollTop;
  // Forward and Back leave without a press on the link that has the focus.
  const focused = document.activeElement?.closest('.memories-page a');
  if (!visit.opened && focused && isInSight(focused, region)) {
    const address = focused.getAttribute('href') ?? '';
    visit.opened = { address, showedRing: focused.matches(':focus-visible') };
  }
  const link = visit.opened && linkTo(visit.opened.address, region);
  if (!visit.opened || !link) return;
  visit.opened.top = topIn(region, link);
  visit.opened.index = rowsIn(region).indexOf(link);
}

/** The place, and the words that the field of the search holds on return. */
function noteForReturn(region: HTMLElement, visit: Visit) {
  // A return searches for these words.
  if (visit.shownSearch) visit.searchWords = visit.shownSearch.words;
  if (visit.view === 'map') {
    visit.mapScrollTop = region.scrollTop;
    return;
  }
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
  const { opened } = visit;
  visit.opened = undefined;
  const { activeElement } = document;
  if (activeElement !== document.body && activeElement !== region) return;
  const link = openedLinkIn(region, opened);
  if (!link) return;
  // Another width can have moved it out of sight, and then the browser scrolls to it.
  link.focus({ preventScroll: isInSight(link, region), focusVisible: opened.showedRing });
}

/** In the place of a deleted memory the next row, or else the one before. On the map Next. */
function openedLinkIn(region: Element, { address, index = -1, isDeleted }: OpenedLink) {
  const link = linkTo(address, region);
  if (link || !isDeleted) return link;
  const rows = rowsIn(region);
  const nextOnMap = region.querySelector<HTMLElement>('.map-strip-steps > :last-child');
  return nextOnMap ?? rows[index] ?? rows[index - 1];
}

function rowsIn(region: Element): HTMLElement[] {
  return Array.from(region.querySelectorAll<HTMLElement>('.memory-list-link'));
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
  hasLoginEnded: boolean; // and the page has not loaded anew for it
  onLoginEnded(): void;
  /** Replaces the step, by the view that the owner chose or else the one that the page takes. */
  onOpenAll(view?: MemoriesView): void;
  /** Adds a step to the browser's history, or replaces the one of the open memory. */
  onOpenMemory(memoryId: string, options?: { replacesStep: boolean }): void;
  onOpenChat(chatId: string): void;
};

/** What stands under the bar at an address of the memories. */
export function MemoriesPage({ place, ...props }: MemoriesPageProps) {
  // Nothing here takes a file, and without this the browser would open a dropped one.
  useDroppedFiles(undefined);
  const { visits, api, say, takeBack } = props;
  const pinning = useMemo(
    () => ({
      pins: visits.pins,
      api: visits.pins.watch(noteNewerInReads(visits, api)),
      say,
      takeBack,
    }),
    [visits, api, say, takeBack],
  );
  const latestApi = useMemo(() => readPastForgetting(visits, pinning.api), [visits, pinning.api]);
  const memoryId = 'memoryId' in place ? place.memoryId : undefined;
  const viewOfPlace = 'view' in place && place.view !== 'auto' ? place.view : undefined;
  // They stay while the list is open, since a line that goes would move the rows. In a chat they wait
  // for the list, but for no list after a memory.
  const [wordsInSight, setWordsInSight] = useState<WordsInSight | undefined>(() => {
    return memoryId === undefined ? visits.wordsForList : undefined;
  });
  useLayoutEffect(() => {
    visits.wordsForList = undefined;
    visits.showWords = (words) => {
      // Their memory can be found gone before they are drawn.
      visits.wordsInSight = words;
      setWordsInSight(words);
    };
    return () => {
      visits.showWords = undefined;
      visits.wordsInSight = undefined;
    };
  }, [visits]);
  useLayoutEffect(() => {
    visits.wordsInSight = wordsInSight;
  }, [visits, wordsInSight]);
  const [correctedId, setCorrectedId] = useState<string>();
  const [chosenView, setChosenView] = useState<MemoriesView>();
  const [step, setStep] = useState({ place, count: 0, isCorrected: false });
  if (step.place !== place) {
    // A corrected memory goes on at the same step, on the same page.
    const isCorrected = memoryId !== undefined && memoryId === correctedId;
    // So do all memories in the other view, with what they hold.
    const isSamePage = isCorrected || (chosenView !== undefined && viewOfPlace === chosenView);
    setStep({ place, count: isSamePage ? step.count : step.count + 1, isCorrected });
    setCorrectedId(undefined);
    setChosenView(undefined);
    // They stay until a memory is opened, which one that was just corrected is not.
    if (memoryId !== undefined && !isCorrected) setWordsInSight(undefined);
  }
  function showCorrected(newId: string) {
    setCorrectedId(newId);
    props.onOpenMemory(newId, { replacesStep: true });
  }
  function chooseView(view: MemoriesView) {
    // The new address starts with nothing kept, but the step stays the same.
    const { state } = history;
    setChosenView(view);
    props.onOpenAll(view);
    history.replaceState(state, '');
  }

  // Each step gets a page of its own, which fades in, also one to another list or the same memory.
  // Else it would go on with what the step before showed.
  return (
    <Region
      key={step.count}
      memoryId={memoryId}
      {...props}
      api={latestApi}
      pinning={pinning}
      wordsInSight={wordsInSight}
      onDeletedFromAddress={(words) => setWordsInSight({ words })}
      viewOfPlace={viewOfPlace}
      onChooseView={chooseView}
      isCorrected={step.isCorrected}
      onCorrected={showCorrected}
    />
  );
}

/**
 * What stands over the list of an act that no row shows. A correction can fail while the owner is far
 * down the list, so its words stay at the top of what scrolls.
 */
type WordsInSight = {
  words: string;
  ofText?: string; // of the memory that a correction was meant for
  memoryIds?: string[]; // its versions, and its place, so that they go once it is gone
};

type RegionProps = Omit<MemoriesPageProps, 'place'> & {
  memoryId: string | undefined;
  pinning: Pinning;
  wordsInSight: WordsInSight | undefined;
  onDeletedFromAddress(words: string): void;
  viewOfPlace: MemoriesView | undefined; // that the address names
  onChooseView(view: MemoriesView): void;
  isCorrected: boolean; // the memory, just now and on this page
  onCorrected(newId: string): void;
};

/** What scrolls under the bar, at the place where this step of the history was left. */
function Region({ memoryId, visits, chatId, onOpenAll, onOpenMemory, ...props }: RegionProps) {
  const regionRef = useRef<HTMLDivElement>(null);
  const isGoingBackRef = useRef(false);
  const [visit] = useState(() => visitOfStep(visits, chatId, props.viewOfPlace));
  const [wordsOnArrival] = useState(visits.wordsOnArrival);

  useLayoutEffect(() => {
    const region = regionRef.current;
    if (!region) return;
    const step = stepId() ?? crypto.randomUUID();
    history.replaceState({ ...history.state, memoriesStep: step }, '');
    visits.bySteps.set(step, visit);
    visits.current = visit;
    visits.isRowPressed = false;
    restorePlace(region, placeUnderNotice(region, visit));
    return () => {
      visits.current = undefined;
      noteForReturn(region, visit);
      if (memoryId !== undefined) visits.leftMemoryAt = performance.now();
    };
  }, [memoryId, visit, visits]);

  // Before the browser paints, and once this step is noted, so that the list has the chat behind it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a step is looked at once, as it opens
  useLayoutEffect(() => {
    if (memoryId !== undefined && visits.deletedIds.has(memoryId)) onOpenAll();
  }, []);

  function noteOpened(address: string) {
    const showedRing = document.activeElement?.matches(':focus-visible') === true;
    visit.opened = { address, showedRing };
  }

  function openRow(id: string) {
    noteOpened(`/memories/${id}`);
    visits.isRowPressed = true;
    // An undo elsewhere can have left it as a memory of its own before the newer one was deleted.
    visits.deletedIds.delete(id);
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

  /** The owner has left this page before the answer, and stays there. */
  function tellAfterLeaving(outcome: Gone | DeleteProblem, ids: string[]) {
    const { openList, openMemory } = visits;
    const words = outcome.kind === 'gone' ? outcome.words : PROBLEM_WORDS[outcome.kind];
    const isAtSameMemory = openMemory !== undefined && ids.some(openMemory.isAt);
    if (openList) openList.tell(words);
    else say(isAtSameMemory ? words : WORDS_ELSEWHERE[outcome.kind]);
  }

  /** Once the memory is gone, leads to where it was opened from. Nothing sends a delete again. */
  async function deleteShown(shown: Pick<Memory, 'id' | 'olderVersions'>) {
    const showedRing = document.activeElement?.matches(':focus-visible') === true;
    const outcome = await deleteOnce(props.api, shown);
    const isLeft = !regionRef.current;
    // The page can show the version that has taken the place of the one at its address.
    const ids = memoryId === undefined ? [shown.id] : [shown.id, memoryId];
    if (isLeft) tellAfterLeaving(outcome, ids);
    if (outcome.kind !== 'gone') return outcome;

    // This page goes now, and is not read anew before it does.
    if (!isLeft) visits.openMemory = undefined;
    if (outcome.isHistoryDeleted) noteHistoryDeleted(visits, ids);
    else visits.deletedIds.add(shown.id);
    for (const id of ids) forgetGone(visits, id);
    if (isLeft) return undefined;
    if (memoryId !== undefined) noteRowDeleted(visits, memoryId, showedRing);
    visits.wordsOnArrival = outcome.words;
    if (!visit.isFromList) props.onDeletedFromAddress(outcome.words);
    openAll();
    return undefined;
  }

  /** What was typed is not saved, so these words also stand where the owner sees them. */
  function tellOfCorrection(kind: CorrectionOutcome['kind'], ofText: string, memoryIds: string[]) {
    const tell = visits.openList?.tell ?? say;
    if (kind === 'corrected') return tell('The memory you left was corrected.');
    if (kind === 'login-ended') return tell(PROBLEM_WORDS[kind]);
    if (kind === 'deleted') {
      tell(NOT_CORRECTED_BUT_DELETED);
      showOverList({ words: NOT_CORRECTED_BUT_DELETED });
      return;
    }
    const words = kind === 'unknown' ? 'Not known whether this was corrected:' : 'Not corrected:';
    const sentence = `${words} “${withCodes(ofText)}”.`;
    if (visits.openList) visits.openList.tell(sentence, memoryIds);
    else say(sentence);
    showOverList({ words, ofText, memoryIds });
  }

  function showOverList(words: WordsInSight) {
    if (visits.showWords) visits.showWords(words);
    else visits.wordsForList = words;
  }

  /** Once it is saved, the new version takes the place of this one. Nothing sends it again. */
  async function correctShown(
    shown: Memory,
    correction: Correction,
  ): Promise<CorrectionProblem | undefined> {
    const { named, text } = correction;
    const showedRing = document.activeElement?.matches(':focus-visible') === true;
    const { keptTexts } = visits;
    const outcome = await correctOnce(props.api, correction, visits.lostCorrectionsOn);
    const isLeft = !regionRef.current;
    // The page can have named a version that has taken the place of the one at its address.
    const ids = memoryId === undefined ? [named.id] : [named.id, memoryId];
    let newer: NewerMemory | undefined;
    if (outcome.kind === 'corrected') newer = { ...named, id: outcome.newId, text };
    if (outcome.kind === 'changed') newer = outcome.current;
    // A field that was opened anew waits for this answer, and tells of a failure itself. It can be
    // the one of a memory that this one has joined, where the new version is not the one to show.
    const waitingPlace = visits.openMemory?.placeWaitingFor(correction);
    const isAtItsPlace = waitingPlace === shown.placeId;
    const isInField = isAtItsPlace || (waitingPlace !== undefined && outcome.kind !== 'corrected');
    const isElsewhere = isLeft && !isInField;
    if (isElsewhere) {
      const memoryIds = [...ids, shown.placeId, ...(newer ? [newer.id] : [])];
      tellOfCorrection(outcome.kind, newer?.text ?? named.text, memoryIds);
    }
    // Its place can be another one by now, and another text can have been typed at the old one.
    if (outcome.kind === 'corrected') {
      for (const [place, { underWay }] of keptTexts) {
        if (underWay?.correction === correction) keptTexts.delete(place);
      }
    }
    if (newer) noteReplaced(visits, ids, newer);
    if (outcome.kind === 'deleted') {
      noteRowDeleted(visits, named.id, showedRing);
      forgetGone(visits, named.id);
    }
    // A look at it later reads it before it can be corrected.
    if (outcome.kind === 'unknown') forgetRead(visits, ids);
    // Its page can have been opened anew, and shows it as it was.
    const mayBeReplaced = newer !== undefined || outcome.kind === 'unknown';
    if (isElsewhere && mayBeReplaced) {
      for (const id of ids) visits.openMemory?.forget(id);
    }
    if (outcome.kind !== 'corrected') return outcome;
    if (isElsewhere) return undefined;

    // Its facts stand there as they were until it is read.
    const corrected = { ...shown, ...newer, olderVersions: shown.olderVersions + 1 };
    visits.memories.set(outcome.newId, corrected);
    props.onCorrected(outcome.newId);
    say('Corrected.');
    return undefined;
  }

  /** What had the focus can be gone, and the focus with it. */
  function takeLostFocus() {
    if (document.activeElement !== document.body) return;
    regionRef.current?.focus({ focusVisible: false });
  }

  useEffect(takeLostFocus, []);

  const { say } = props;
  useEffect(() => {
    if (wordsOnArrival === undefined) return;
    say(wordsOnArrival);
    visits.wordsOnArrival = undefined;
  }, [say, visits, wordsOnArrival]);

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
          wordsOnArrival={wordsOnArrival}
          onOpenMemory={openRow}
          takeLostFocus={takeLostFocus}
        />
      ) : (
        <OneMemory
          key={memoryId}
          {...props}
          visits={visits}
          memoryId={memoryId}
          knownText={(knownMemory ?? row)?.text}
          knownMemory={knownMemory}
          onRead={(memory) => keepMemory(visits, memory)}
          onGone={() => forgetGone(visits, memoryId)}
          onDelete={deleteShown}
          onCorrect={correctShown}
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
  // React also gives it the keys of the export sheet, which stands over the list.
  if ((event.target as Element).closest('dialog')) return;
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

  const button = region.querySelector<HTMLElement>('.all-memories-notice button');
  if (pressedOn === region && region.scrollTop > 0 && button && isInSight(button, region)) {
    // The browser would go to Map, over the notice.
    event.preventDefault();
    button.focus({ preventScroll: true });
    return;
  }
  // The button of the notice is the first stop.
  const isBeforeRows = pressedOn === (button ?? region);
  if (isBeforeRows && region.scrollTop <= 0) return;
  if (!isBeforeRows && isInPart(pressedOn.getBoundingClientRect())) return;

  const placed = rowsIn(region).map((link) => ({ link, place: link.getBoundingClientRect() }));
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
    wordsInSight: WordsInSight | undefined;
    wordsOnArrival: string | undefined;
    onChooseView(view: MemoriesView): void;
    takeLostFocus(): void;
  };

/** What the status line was given last, with the versions and the place of the memory it names. */
type HeldWords = { words: string; memoryIds?: string[] };

type SearchState = {
  isUnderWay: boolean;
  isAwaited: boolean; // on return, while nothing stands in the place of what it finds
  found?: FoundMemories; // stays when a later search fails
  problem?: SearchProblem; // of the last answer
};

/** The search over the list. What a step had found is searched for anew on return to it. */
function useSearch(
  api: MemoriesApi,
  visit: Visit,
  view: MemoriesView | undefined,
  regionRef: RefObject<HTMLElement | null>,
) {
  const isReturn = visit.shownSearch !== undefined;
  const [state, setState] = useState<SearchState>({ isUnderWay: isReturn, isAwaited: isReturn });
  const underWayRef = useRef<{ words: string; isPressed: boolean }>(undefined);
  // What was found may have changed since, and stands only until an answer.
  const isOutdatedRef = useRef(isReturn);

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
      const listScrollTop = visit.view === 'map' ? visit.scrollTop : region.scrollTop;
      if (isPressed) forgetPlace(visit);
      else if (!isSearchAwaited(region, visit)) notePlace(region, visit);
      const groupsScrollTop = visit.shownSearch?.groupsScrollTop ?? listScrollTop;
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
    if (underWay?.isPressed) {
      void send(underWay.words, true);
      return;
    }
    if (!visit.shownSearch) return;
    if (visit.view !== 'map') {
      void send(visit.shownSearch.words, false);
      return;
    }
    // Out of sight it is searched for only once the list is shown.
    underWayRef.current = undefined;
    setState({ isUnderWay: true, isAwaited: true });
  }, [send, visit]);

  useEffect(() => {
    if (view !== 'map' && isOutdatedRef.current && !underWayRef.current) repeat();
  }, [view, repeat]);

  /** What was found before stays but for these memories, and is not searched for anew. */
  function changeRows(ids: string[], change: (memories: MemoryRow[]) => MemoryRow[]) {
    const region = regionRef.current;
    if (region && visit.shownSearch && !isSearchAwaited(region, visit)) notePlace(region, visit);
    setState((before) => {
      if (!before.found?.memories.some(({ id }) => ids.includes(id))) return before;
      return { ...before, found: { ...before.found, memories: change(before.found.memories) } };
    });
    // Its answer can still have them as they were.
    const underWay = underWayRef.current;
    if (underWay) void send(underWay.words, underWay.isPressed);
  }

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

  return { ...state, start, clear, repeat, changeRows };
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
  const shownViewRef = useRef(visit.view);
  // biome-ignore lint/correctness/useExhaustiveDependencies: other contents have another place
  useLayoutEffect(() => {
    // On arrival the region does it, which is not there yet.
    const region = regionRef.current;
    const isOtherView = shownViewRef.current !== visit.view;
    shownViewRef.current = visit.view;
    if (!region) return;
    // It is noted without a notice only as the list is left.
    restorePlace(region, isOtherView ? placeUnderNotice(region, visit) : visit);
    returnToOpened(visits);
  }, [contents, visit, visits, regionRef]);
}

/** Every current memory, and under which of the states of their read they stand. */
function AllMemories({ api, visit, visits, isReloading, ...props }: AllMemoriesProps) {
  const { say, takeBack, pinning, regionRef, takeLostFocus } = props;
  const { problem, isTrying, retry, ...read } = useMemories(api, props.onLoginEnded);
  // The list without what was forgotten since this read.
  const [shortened, setShortened] = useState<{ read: MemoriesRead['all']; all: Visits['all'] }>();
  const isShortened = shortened !== undefined && shortened.read === read.all;
  // On return the rows stand there at once, as they were read before.
  const all = isShortened ? shortened.all : (read.all ?? visits.all);
  const { onOpenMemory, onRowCount, onChoose, onPlace } = useSteady({
    onOpenMemory: props.onOpenMemory,
    onChoose: (choice: Choice | undefined) => {
      visit.choice = choice;
    },
    onPlace: (place: ViewPlace) => {
      visit.mapPlace = place;
    },
    onRowCount: (rowCount: number) => {
      visit.rowCount = rowCount;
    },
  });
  const rowsMovedAtRef = useRowsMovedAt(all);

  const [view, setView] = useState(visit.view);
  // Once: neither a later read nor another width switches it.
  if (view === undefined && all) setView(viewOnArrival(all.count));
  useLayoutEffect(() => {
    visit.view = view;
  }, [visit, view]);
  const [isSwitched, setIsSwitched] = useState(false);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const isMap = (view ?? viewOnArrival(undefined)) === 'map';

  const { found, isAwaited, ...search } = useSearch(api, visit, view, regionRef);
  const fieldRef = useRef<HTMLInputElement>(null);
  const searchProblem = isReloading ? undefined : search.problem;
  const underField = contentsUnderField({ isAwaited, found });
  usePlaceOfContents(all && (isMap ? 'map' : underField), { visit, visits, regionRef });

  /** Shows the list as it is kept by now. */
  function redraw() {
    setShortened({ read: read.all, all: visits.all });
    // A read that is still out can have what is gone.
    retry();
  }

  useEffect(() => {
    visits.openList = {
      readAgain() {
        // Another act of the owner brought it, so an earlier delete is not told of again.
        setHeldWords(undefined);
        retry();
        search.repeat();
      },
      takeOut(memoryId) {
        redraw();
        search.changeRows([memoryId], (rows) => rows.filter(({ id }) => id !== memoryId));
      },
      putNewer(ids, newer) {
        redraw();
        search.changeRows(ids, (rows) => withNewer(rows, ids, newer));
      },
      tell(words, memoryIds) {
        setHeldWords({ words, memoryIds });
        // On the list the failure of a search is then said anew, behind these words.
        if (isMap || !searchProblem || search.isUnderWay) say(words);
      },
      dropTold(isGone) {
        if (!heldWords?.memoryIds || !isGone(heldWords.memoryIds)) return;
        setHeldWords(undefined);
        takeBack(heldWords.words);
      },
    };
    return () => {
      visits.openList = undefined;
    };
  });

  // After the effect above, since a list without a memory also takes back what was told of it.
  useEffect(() => {
    if (read.all) keepList(visits, read.all);
  }, [read.all, visits]);

  // The rows can have come in the place of a memory, where a second tap is still to come.
  useLayoutEffect(() => {
    rowsMovedAtRef.current = Math.max(rowsMovedAtRef.current, visits.leftMemoryAt);
  }, [rowsMovedAtRef, visits]);

  // The rows come in the place of the map.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change of the view is noted once
  useLayoutEffect(() => {
    if (isSwitched) rowsMovedAtRef.current = performance.now();
  }, [isMap, isSwitched, rowsMovedAtRef]);

  // What a search found, and a failure of one, move the rows as they come and as they go.
  useLayoutEffect(() => {
    if (!found && !searchProblem) return;
    rowsMovedAtRef.current = performance.now();
    return () => {
      rowsMovedAtRef.current = performance.now();
    };
  }, [found, searchProblem, rowsMovedAtRef]);

  // What the page loads and searches by itself does not take their place in the status line.
  const [heldWords, setHeldWords] = useState<HeldWords | undefined>(() => {
    return props.wordsOnArrival === undefined ? undefined : { words: props.wordsOnArrival };
  });
  const sayLoading = heldWords === undefined ? say : sayNothing;

  // While a search runs, the line is empty, so that the same words are said anew. What it found
  // does not stand on the map.
  const isOutcomeShown = !isMap && !search.isUnderWay;
  const outcome = isOutcomeShown ? outcomeAfter(heldWords?.words, found, searchProblem) : undefined;
  useEffect(() => {
    if (!outcome) return;
    say(outcome);
    return () => takeBack(outcome);
  }, [outcome, say, takeBack]);

  // While the page loads anew for a login, no failure is told.
  const shownProblem = isReloading ? undefined : problem;

  // A read can take away the row that had the focus, and a try or a line over it its own button.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change takes the focus once
  useEffect(takeLostFocus, [all, problem, underField, props.wordsInSight]);

  function readAgain() {
    if (heldWords) takeBack(heldWords.words);
    setHeldWords(undefined);
    retry();
  }

  function startSearch(words: string) {
    setHeldWords(undefined);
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

  /** Each view is found again as it was left, until the page is left. */
  function chooseView(chosen: MemoriesView) {
    const region = regionRef.current;
    if (region && chosen !== view) {
      const deletedIds = (found?.memories ?? [])
        .map(({ id }) => id)
        .filter((id) => isFoundDeleted(visits.pins, id));
      if (deletedIds.length > 0) {
        search.changeRows(deletedIds, (rows) => rows.filter(({ id }) => !deletedIds.includes(id)));
      }
      const typedWords = fieldRef.current?.value ?? visit.searchWords;
      noteForReturn(region, visit);
      // Also words that were typed and not sent, over those of the shown search.
      visit.searchWords = typedWords;
      setIsSwitched(true);
      setView(chosen);
      // Without what a pin found deleted. Its row stays only until its view is left.
      if (visits.all) setShortened({ read: read.all, all: visits.all });
    }
    props.onChooseView(chosen);
  }

  function map(memories: MemoryRow[], cutSentence?: string) {
    return (
      <MemoryMap
        memories={memories}
        pinning={pinning}
        cutSentence={cutSentence}
        firstChoice={visit.choice}
        firstPlace={visit.mapPlace}
        onChoose={onChoose}
        onPlace={onPlace}
        onOpenMemory={onOpenMemory}
      />
    );
  }

  function groups(all: MemoriesAnswer) {
    return (
      <>
        {cutSentence && <p className="all-memories-muted">{cutSentence}</p>}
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

  const isCut = all !== undefined && all.count > all.memories.length;
  const cutSentence = isCut ? shownSentence(all.memories.length, all.count) : undefined;
  const isLoading = !all && !shownProblem;
  const hasMemories = all !== undefined && all.memories.length > 0;

  function contents() {
    if (!all) return null;
    if (!hasMemories) return <NoMemories />;
    if (isMap) return map(all.memories, cutSentence);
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
        {isAwaited && <Loading say={sayLoading} takeBack={takeBack} />}
        {found && (
          <ClosestMemories
            found={found}
            onClear={clearSearch}
            onOpenMemory={onOpenMemory}
            rowsMovedAtRef={rowsMovedAtRef}
            pinning={pinning}
          />
        )}
        {underField === 'groups' && (
          <PlaceInGroups all={all} regionRef={regionRef}>
            {groups(all)}
          </PlaceInGroups>
        )}
      </>
    );
  }

  const { wordsInSight } = props;
  const words = wordsInSight && (
    <p className="all-memories-muted memory-deleted-words">
      {wordsInSight.words}
      {wordsInSight.ofText !== undefined && (
        <>
          {' '}
          <span className="all-memories-named">
            <MemoryText text={wordsInSight.ofText} isQuoted />
          </span>
        </>
      )}
    </p>
  );
  // Inside the notice of the words it is a part of that one, so that neither covers the other.
  const noticeOfRead = (
    <>
      {all && isTrying && (
        <LoadingAgain say={sayLoading} takeBack={takeBack} rowsMovedAtRef={rowsMovedAtRef} />
      )}
      {shownProblem && (
        <NoticeOverRows rowsMovedAtRef={rowsMovedAtRef}>
          <ReadProblem problem={shownProblem} readAt={all?.readAt} onRetry={readAgain} />
        </NoticeOverRows>
      )}
    </>
  );

  function row({ isUnseen }: { isUnseen: boolean }) {
    return (
      <RowOverMemories
        view={isMap ? 'map' : 'list'}
        onChooseView={chooseView}
        isExportOpen={isExportOpen}
        onOpenExport={() => setIsExportOpen(true)}
        isUnseen={isUnseen}
      />
    );
  }

  const allMemories = (
    <div
      className="all-memories"
      data-shows={isMap && (hasMemories || isLoading) ? 'map' : undefined}
      data-is-switched={isSwitched}
      // Only what comes with the switch fades in, and nothing that comes later.
      onAnimationEnd={() => setIsSwitched(false)}
    >
      {/* A later read can have none, and the open sheet stands under its button. */}
      {(hasMemories || isExportOpen) && row({ isUnseen: false })}
      {wordsInSight?.ofText !== undefined ? (
        <NoticeOverRows
          key={wordsInSight.words + wordsInSight.ofText}
          className="all-memories-words"
          rowsMovedAtRef={rowsMovedAtRef}
        >
          {words}
          {noticeOfRead}
        </NoticeOverRows>
      ) : (
        <>
          {words}
          {noticeOfRead}
        </>
      )}
      {isLoading && isMap && (
        <LoadingMap say={sayLoading} takeBack={takeBack}>
          {row({ isUnseen: true })}
          {map(NO_ROWS)}
        </LoadingMap>
      )}
      {isLoading && !isMap && <Loading say={sayLoading} takeBack={takeBack} />}
      {contents()}
    </div>
  );

  return (
    <>
      {allMemories}
      <ExportSheet
        open={isExportOpen}
        api={api}
        onClose={() => setIsExportOpen(false)}
        focusAfterClose={() => {
          // Its button went with the last memory. A ring would stand around the whole page.
          regionRef.current?.focus({ focusVisible: false });
          return null;
        }}
      />
    </>
  );
}

function sayNothing() {}

/** On a phone a map of more memories is too crowded to tap one. */
function viewOnArrival(count: number | undefined): MemoriesView {
  if (window.matchMedia(WIDE).matches) return 'map';
  return count !== undefined && count <= MOST_ON_MAP_OF_PHONE ? 'map' : 'list';
}

const VIEWS: { view: MemoriesView; word: string }[] = [
  { view: 'map', word: 'Map' },
  { view: 'list', word: 'List' },
];

type RowOverMemoriesProps = {
  view: MemoriesView;
  onChooseView(view: MemoriesView): void;
  isExportOpen: boolean;
  onOpenExport(): void;
  isUnseen: boolean; // and only keeps its room
};

/** The choice between the two, and the export. It stands over both at the same place. */
function RowOverMemories(props: RowOverMemoriesProps) {
  const { view, onChooseView, isExportOpen, onOpenExport, isUnseen } = props;
  const shownAtRef = useRef(Number.NEGATIVE_INFINITY);
  // It can come in the place of All memories or Try again, where a second tap is still to come.
  useLayoutEffect(() => {
    shownAtRef.current = performance.now();
  }, []);

  function press({ currentTarget: button }: MouseEvent<HTMLElement>, act: () => void) {
    if (isPressTooSoonAfter(shownAtRef.current)) return;
    // Safari gives a pressed button no focus, and the sheet gives it back to what had it.
    if (document.activeElement !== button)
      button.focus({ focusVisible: false, preventScroll: true });
    act();
  }

  return (
    <div className="all-memories-row" aria-hidden={isUnseen}>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for the fields of a form */}
      <div className="all-memories-switch" role="group" aria-label="Show as">
        {VIEWS.map(({ view: one, word }) => (
          <button
            key={one}
            type="button"
            aria-pressed={one === view}
            data-word={word}
            onClick={(event) => press(event, () => onChooseView(one))}
          >
            {word}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="all-memories-export"
        aria-haspopup="dialog"
        aria-expanded={isExportOpen}
        onClick={(event) => press(event, onOpenExport)}
      >
        Export as md
      </button>
    </div>
  );
}

/** What a search says. After a delete only a failure is news, and it is said behind its words. */
function outcomeAfter(
  heldWords: string | undefined,
  found: FoundMemories | undefined,
  problem: SearchProblem | undefined,
): string | undefined {
  if (heldWords === undefined) return searchOutcome(found, problem);
  return problem && `${heldWords} ${searchOutcome(found, problem)}`;
}

type PlaceInGroupsProps = {
  all: MemoriesAnswer;
  regionRef: RefObject<HTMLElement | null>;
  children: ReactNode;
};

type PlacedRow = { address: string | null; top: number };

/**
 * Goes on at the next row that remains when none of those in view does. As long as one does, the
 * browser holds it in place. A class, because no hook sees the page before it changes.
 */
class PlaceInGroups extends Component<PlaceInGroupsProps> {
  /** The rows from the first one in view on. */
  override getSnapshotBeforeUpdate(before: PlaceInGroupsProps): PlacedRow[] {
    const region = this.props.regionRef.current;
    if (!region || before.all === this.props.all) return [];
    const { top } = openPartOf(region);
    return rowsIn(region)
      .filter((row) => row.getBoundingClientRect().bottom > top)
      .map((row) => ({ address: row.getAttribute('href'), top: topIn(region, row) }));
  }

  override componentDidUpdate(_props: PlaceInGroupsProps, _state: unknown, before: PlacedRow[]) {
    const region = this.props.regionRef.current;
    const [first] = before;
    if (!region || !first) return;
    const rows = new Map(rowsIn(region).map((row) => [row.getAttribute('href'), row]));
    const remaining = before.find(({ address }) => rows.has(address));
    const row = remaining && rows.get(remaining.address);
    if (!row || remaining.top < region.clientHeight) return;
    region.scrollTop += topIn(region, row) - first.top;
  }

  override render() {
    return this.props.children;
  }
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

/** The rings and You, without a memory, at the place where they stay. */
function LoadingMap({ children, ...words }: StatusLineWords & { children: ReactNode }) {
  return useSlowLoad(words) ? children : null;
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

type NoticeOverRowsProps = RowsMovedAtRef & { className?: string; children: ReactNode };

/** Stays in sight while the rows scroll. It moves them as it comes and as it goes. */
function NoticeOverRows({ rowsMovedAtRef, className = '', children }: NoticeOverRowsProps) {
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
      const region = notice.closest<HTMLElement>('.memories-page');
      if (region) showFocusBelowNotice(region);
    });
    placed.observe(notice);
    return () => placed.disconnect();
  }, []);

  return (
    <div ref={noticeRef} className={`all-memories-notice ${className}`.trim()}>
      {children}
    </div>
  );
}

/** The browser holds the rows in place as a notice comes, and so can leave one under it. */
function showFocusBelowNotice(region: HTMLElement) {
  const notice = region.querySelector('.all-memories-notice');
  const control = document.activeElement?.closest(
    '.all-memories > :not(.all-memories-notice) :is(a, button, input)',
  );
  if (!notice || !control || !isInSight(control, region)) return;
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
