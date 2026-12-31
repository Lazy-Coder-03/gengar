import {
  ask,
  expectNoBody,
  isBoolean,
  isDate,
  isListOf,
  isString,
  isStringOrNull,
  MEMORY_KINDS,
  type Unchecked,
} from './api.ts';
import type {
  AllMemories,
  CurrentMemory,
  HistoryEntry,
  MemoriesApi,
  MemoryRow,
  NewerMemory,
  OneMemory,
} from './memories-types.ts';
import type { Answer, Failure } from './types.ts';

// The server's own sentences, to a read, a delete and a correction.
const GONE_SENTENCES = [
  'This memory does not exist',
  'Not deleted: this memory does not exist.',
  'Not saved: this memory does not exist.',
];
const REFUSED_TEXTS: unknown[] = ['text', 'secret', 'same_text'];
const WHAT_HAPPENED: unknown[] = [
  'learned',
  'changed_in_chat',
  'corrected',
  'came_up_again',
  'pinned',
  'unpinned',
  'pin_suggested',
  'kept',
  'from_fact',
] satisfies HistoryEntry['what'][];
const STATES: unknown[] = ['current', 'older'] satisfies OneMemory['state'][];
const REASONS_WITHOUT_SOURCE: unknown[] = [
  'chat_deleted',
  'before_sources',
  null,
] satisfies OneMemory['sourcesGone'][];

export function createMemoriesApi(): MemoriesApi {
  return {
    readMemories: () => ask('GET', '/api/memories', allMemories),
    // The words stand in the body, because an address can end up in a log.
    searchMemories: (query) => ask('POST', '/api/memories/search', foundMemories, { query }),
    readMemory: (id) => ask('GET', `/api/memories/${id}`, oneMemory),
    setMemoryPinned: (id, isPinned) =>
      ask('PUT', `/api/memories/${id}/pin`, expectNoBody, { isPinned }),
    deleteMemory: (id, olderVersions) =>
      ask('DELETE', `/api/memories/${id}`, expectNoBody, { olderVersions }),
    correctMemory: (id, text) => ask('PUT', `/api/memories/${id}/text`, idOfNewVersion, { text }),
  };
}

/** The memory, or the one that has taken its place, or nothing when that is gone. */
export async function readNewest(
  api: MemoriesApi,
  id: string,
): Promise<Answer<OneMemory | undefined>> {
  const answer = await api.readMemory(id);
  if (!answer.ok) return isMemoryGone(answer.failure) ? { ok: true, value: undefined } : answer;
  const { state, newerId } = answer.value;
  if (state === 'current') return answer;
  if (newerId === null) return { ok: true, value: undefined };
  const newer = await api.readMemory(newerId);
  if (!newer.ok) return isMemoryGone(newer.failure) ? { ok: true, value: undefined } : newer;
  if (newer.value.state === 'current') return newer;
  // Replaced again between the two reads. The next press reads it anew.
  const sentence = 'The newer version is an older one';
  return { ok: false, failure: { kind: 'refused', status: 200, sentence } };
}

/** A 404 with any other sentence comes from something in front of the server and proves nothing. */
export function isMemoryGone(failure: Failure): boolean {
  if (failure.kind !== 'refused') return false;
  return failure.status === 404 && GONE_SENTENCES.includes(failure.sentence);
}

/**
 * What the memory has become that a delete was refused for, or null when that is gone too. Nothing for
 * any other failure.
 */
export function changedMemoryIn(failure: Failure): CurrentMemory | null | undefined {
  return currentIn(failure, isCurrentMemory);
}

/** The same for a correction, which is not told the number of older versions. */
export function newerMemoryIn(failure: Failure): NewerMemory | null | undefined {
  return currentIn(failure, isNewerMemory);
}

/** The server's sentence on a text that it does not take. Nothing for any other failure. */
export function refusedTextIn(failure: Failure): string | undefined {
  if (failure.kind !== 'refused' || failure.status !== 409) return undefined;
  const body = failure.body as Unchecked<{ refused: string }>;
  return REFUSED_TEXTS.includes(body?.refused) ? failure.sentence : undefined;
}

function currentIn<Current>(
  failure: Failure,
  isCurrent: (value: unknown) => value is Current,
): Current | null | undefined {
  if (failure.kind !== 'refused' || failure.status !== 409) return undefined;
  const body = failure.body as Unchecked<{ refused: string; current: unknown }>;
  if (body?.refused !== 'changed') return undefined;
  if (body.current === null) return null;
  return isCurrent(body.current) ? body.current : undefined;
}

function isNewerMemory(value: unknown): value is NewerMemory {
  const memory = value as Unchecked<NewerMemory>;
  return isString(memory?.id) && isString(memory.text) && isBoolean(memory.isPinned);
}

function isCurrentMemory(value: unknown): value is CurrentMemory {
  return (
    isNewerMemory(value) && Number.isInteger((value as Unchecked<CurrentMemory>).olderVersions)
  );
}

/** One memory that is not as it should be fails the whole answer: a part of a list would mislead. */
function allMemories(text: string): AllMemories {
  const answer = JSON.parse(text);
  if (!isListOf(answer.memories, isMemoryRow) || !Number.isInteger(answer.count)) {
    throw new Error('The answer has no memories');
  }
  return answer;
}

function foundMemories(text: string): MemoryRow[] {
  const { memories } = JSON.parse(text);
  if (!isListOf(memories, isMemoryRow)) throw new Error('The answer has no memories');
  return memories;
}

function oneMemory(text: string): OneMemory {
  const memory = JSON.parse(text);
  if (!isOneMemory(memory)) throw new Error('The answer has no memory');
  return memory;
}

function idOfNewVersion(text: string): string {
  const { id } = JSON.parse(text);
  if (!isString(id)) throw new Error('The answer has no id');
  return id;
}

function isMemoryRow(memory: Unchecked<MemoryRow>): boolean {
  return (
    isString(memory?.id) &&
    isString(memory.placeId) &&
    isString(memory.text) &&
    MEMORY_KINDS.includes(memory.kind) &&
    isListOf(memory.topics, isString) &&
    Number.isFinite(memory.strength) &&
    isBoolean(memory.isPinned) &&
    isDate(memory.createdAt) &&
    isListOf(memory.linkedIds, isString)
  );
}

function isOneMemory(memory: Unchecked<OneMemory>): boolean {
  return (
    isMemoryRow(memory) &&
    (memory.lastUsedAt === null || isDate(memory.lastUsedAt)) &&
    isStringOrNull(memory.endsOn) &&
    STATES.includes(memory.state) &&
    isStringOrNull(memory.newerId) &&
    Number.isInteger(memory.olderVersions) &&
    isListOf(memory.sources, isSource) &&
    REASONS_WITHOUT_SOURCE.includes(memory.sourcesGone) &&
    isListOf(memory.history, isHistoryEntry) &&
    Number.isInteger(memory.historyCount)
  );
}

function isSource(source: Unchecked<OneMemory['sources'][number]>): boolean {
  return isString(source?.chatId) && isDate(source.addedAt);
}

function isHistoryEntry(entry: Unchecked<HistoryEntry>): boolean {
  return (
    WHAT_HAPPENED.includes(entry?.what) && isDate(entry.at) && isListOf(entry.before, isString)
  );
}
