import { vi } from 'vitest';
import type {
  AllMemories,
  CurrentMemory,
  MemoriesApi,
  MemoryRow,
  NewerMemory,
  OneMemory,
} from './memories-types.ts';
import type { Answer } from './types.ts';

export const loginEnded: Answer<never> = { ok: false, failure: { kind: 'login-ended' } };
export const noConnection: Answer<never> = { ok: false, failure: { kind: 'no-connection' } };
export const done: Answer<undefined> = { ok: true, value: undefined };
/** What a pin gets for a memory that is not current any more. */
export const pinRefused: Answer<never> = {
  ok: false,
  failure: {
    kind: 'refused',
    status: 404,
    sentence: 'Not changed: this memory does not exist or was replaced.',
  },
};
export const memoryMissing: Answer<never> = {
  ok: false,
  failure: { kind: 'refused', status: 404, sentence: 'This memory does not exist' },
};

/** What a delete gets for a memory that is not there. */
export const deletedAlready: Answer<never> = {
  ok: false,
  failure: { kind: 'refused', status: 404, sentence: 'Not deleted: this memory does not exist.' },
};

/** What a delete gets for a memory that is not as the owner saw it. */
export function changedMeanwhile(current: CurrentMemory | null): Answer<never> {
  const sentence = 'Not deleted: this memory was changed since it was read.';
  const body = { error: sentence, refused: 'changed', current };
  return { ok: false, failure: { kind: 'refused', status: 409, sentence, body } };
}

/** What a correction gets for a memory that is not there. */
export const correctedGone: Answer<never> = {
  ok: false,
  failure: { kind: 'refused', status: 404, sentence: 'Not saved: this memory does not exist.' },
};

/** What a correction gets for a version that is no longer the current one. */
export function replacedMeanwhile(current: NewerMemory | null): Answer<never> {
  return correctionRefused('changed', 'Not saved: this memory was changed since it was read.', {
    current,
  });
}

export function correctionRefused(refused: string, sentence: string, rest = {}): Answer<never> {
  const body = { error: sentence, refused, ...rest };
  return { ok: false, failure: { kind: 'refused', status: 409, sentence, body } };
}

export function memoryRow(id: string, changes: Partial<MemoryRow> = {}): MemoryRow {
  return {
    id,
    placeId: id,
    text: `Waters bed ${id} on dry days`,
    kind: 'preference',
    topics: [],
    strength: 0.5,
    isPinned: false,
    createdAt: '2026-01-05T09:30:00.000Z',
    linkedIds: [],
    ...changes,
  };
}

export function allMemories(
  memories: MemoryRow[],
  count = memories.length,
): { ok: true; value: AllMemories } {
  return { ok: true, value: { memories, count } };
}

/** A current memory from chat 1, unless the test says otherwise. */
export function oneMemory(id: string, changes: Partial<OneMemory> = {}): OneMemory {
  return {
    ...memoryRow(id),
    lastUsedAt: null,
    endsOn: null,
    state: 'current',
    newerId: null,
    olderVersions: 0,
    sources: [{ chatId: '1', addedAt: '2026-01-05T09:30:00.000Z' }],
    sourcesGone: null,
    history: [{ what: 'learned', at: '2026-01-05T09:30:00.000Z', before: [] }],
    historyCount: 1,
    ...changes,
  };
}

/** The server without a memory, until the test says what it answers. */
export function createMemoriesApiFake() {
  return {
    readMemories: vi.fn<MemoriesApi['readMemories']>(async () => allMemories([])),
    searchMemories: vi.fn<MemoriesApi['searchMemories']>(async () => ({ ok: true, value: [] })),
    readMemory: vi.fn<MemoriesApi['readMemory']>(async () => memoryMissing),
    setMemoryPinned: vi.fn<MemoriesApi['setMemoryPinned']>(async () => done),
    deleteMemory: vi.fn<MemoriesApi['deleteMemory']>(async () => done),
    correctMemory: vi.fn<MemoriesApi['correctMemory']>(async () => ({ ok: true, value: '12' })),
    exportMemories: vi.fn<MemoriesApi['exportMemories']>(async () => ({ problem: 'failed' })),
  };
}
