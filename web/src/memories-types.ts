import type { Answer, MemoryKind } from './types.ts';

/** A current memory of the list and the map. */
export type MemoryRow = {
  id: string;
  placeId: string; // the oldest version's id, so it stays when the text changes
  text: string;
  kind: MemoryKind;
  topics: string[];
  strength: number; // from 0 to 1, at the time of the read
  isPinned: boolean;
  createdAt: string;
  linkedIds: string[]; // current memories only
};

export type HistoryEntry = {
  what:
    | 'learned'
    | 'changed_in_chat'
    | 'corrected'
    | 'came_up_again'
    | 'pinned'
    | 'unpinned'
    | 'pin_suggested'
    | 'kept'
    | 'from_fact';
  at: string;
  before: string[]; // the texts that this step replaced
};

/** One version of a memory, with the history of all its versions. */
export type OneMemory = MemoryRow & {
  lastUsedAt: string | null;
  endsOn: string | null; // a day such as `2027-03-31`
  state: 'current' | 'older';
  newerId: string | null; // of an older one the current version, unless that is gone
  olderVersions: number;
  sources: { chatId: string; addedAt: string }[]; // newest first, one for each message
  sourcesGone: 'chat_deleted' | 'before_sources' | null; // set when there is no source
  history: HistoryEntry[]; // newest first
  historyCount: number; // also those that `history` leaves out
};

/** What a memory has become, as the refusal of a delete tells it. */
export type CurrentMemory = Pick<OneMemory, 'id' | 'text' | 'olderVersions' | 'isPinned'>;

/** The same as the refusal of a correction tells it. */
export type NewerMemory = Pick<CurrentMemory, 'id' | 'text' | 'isPinned'>;

/** The strongest first, equal ones newest first. `count` is the number of all, listed or not. */
export type AllMemories = { memories: MemoryRow[]; count: number };

/** Holds every memory as plain text, so it is kept no longer than the sheet that asked for it. */
export type MemoriesZip = { name: string; bytes: Blob };

export type ExportProblem = 'failed' | 'too-much' | 'login-ended';

export type MemoriesApi = {
  readMemories(): Promise<Answer<AllMemories>>;
  searchMemories(query: string): Promise<Answer<MemoryRow[]>>; // the closest, best first
  readMemory(id: string): Promise<Answer<OneMemory>>;
  setMemoryPinned(id: string, isPinned: boolean): Promise<Answer<undefined>>;
  /**
   * With its history, whose number of older versions the owner was shown. `changedMemoryIn` tells what
   * a refused one has become.
   */
  deleteMemory(id: string, olderVersions: number): Promise<Answer<undefined>>;
  /**
   * Gives the id of the version that has the new text. `newerMemoryIn` tells what a memory has become
   * whose correction was refused, and `refusedTextIn` why its text was.
   */
  correctMemory(id: string, text: string): Promise<Answer<string>>;
  /** One request, which the signal ends. */
  exportMemories(
    withReplaced: boolean,
    signal: AbortSignal,
  ): Promise<{ zip: MemoriesZip } | { problem: ExportProblem }>;
};
