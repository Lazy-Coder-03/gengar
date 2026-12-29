import type { Pool, PoolClient } from 'pg';
import { inTransaction } from './database.ts';
import type { Memories, Refusal } from './memory.ts';
import { isMemoryId, lockText } from './memory-save.ts';

const UNKNOWN_MEMORY: Refusal = {
  refused: 'unknown_memory',
  sentence: 'Not undone: this memory does not exist.',
};
const NOT_LATEST: Refusal = {
  refused: 'not_latest',
  sentence:
    'Not undone: the last step of this memory cannot be taken back, or something changed since.',
};

/** What the latest event of a memory, apart from the owner's pins, says can be taken back. */
type Step = {
  eventId: string;
  /** Whether the step created the memory; if not, it only replaced others with a known one. */
  hasMadeMemory: boolean;
  replacedIds: string[];
};

export function createMemoryUndo({ pool }: { pool: Pool }): Pick<Memories, 'undo'> {
  return {
    async undo(memoryId) {
      if (!isMemoryId(memoryId)) return UNKNOWN_MEMORY;
      return inTransaction(pool, (client) => undoInside(client, memoryId));
    },
  };
}

/**
 * Locks in the order of a save, first the texts and then the memories, so that the two cannot
 * deadlock. A step or a link that came while it waited names rows that are not locked, so the locks
 * are then let go and taken anew.
 */
async function undoInside(client: PoolClient, memoryId: string): Promise<Refusal | undefined> {
  for (;;) {
    await client.query('savepoint before_undo_locks');
    const seenStep = await readLatestStep(client, memoryId);
    if ('refused' in seenStep) return seenStep;
    await lockTexts(client, seenStep.replacedIds);
    const areLinksLocked = await lockMemories(client, memoryId);
    const step = await readLatestStep(client, memoryId);
    if ('refused' in step) return step;
    if (areLinksLocked && step.eventId === seenStep.eventId) {
      return takeBack(client, memoryId, step);
    }
    await client.query('rollback to savepoint before_undo_locks');
  }
}

/** The ids of the events give their order, since two steps can carry the same time. */
async function readLatestStep(client: PoolClient, memoryId: string): Promise<Step | Refusal> {
  const { rows } = await client.query<{
    isReplaced: boolean;
    eventId: string | null;
    action: string | null;
    otherMemoryIds: string[] | null;
  }>(
    `select memories.replaced_at is not null as "isReplaced", events.id as "eventId",
       events.action, events.other_memory_ids as "otherMemoryIds"
     from memories left join memory_events as events
       on events.memory_id = memories.id and events.action not in ('pinned', 'unpinned')
     where memories.id = $1 order by events.id desc`,
    [memoryId],
  );
  const [latest] = rows;
  if (!latest) return UNKNOWN_MEMORY;
  if (latest.isReplaced || latest.eventId === null) return NOT_LATEST;

  if (latest.action === 'replaced') {
    const replacedIds = latest.otherMemoryIds ?? [];
    return { eventId: latest.eventId, hasMadeMemory: false, replacedIds };
  }
  if (!['created', 'linked', 'pin_suggested'].includes(latest.action ?? '')) return NOT_LATEST;
  // The step that made the memory wrote up to three events, and the first names what it replaced.
  const created = rows.find(({ action }) => action === 'created');
  if (!created) return NOT_LATEST;
  return {
    eventId: latest.eventId,
    hasMadeMemory: true,
    replacedIds: created.otherMemoryIds ?? [],
  };
}

/** In the order of the texts, so that two undos cannot wait for each other. */
async function lockTexts(client: PoolClient, memoryIds: string[]): Promise<void> {
  const { rows } = await client.query<{ text: string }>(
    'select text from memories where id = any($1::bigint[]) order by text',
    [memoryIds],
  );
  for (const { text } of rows) await lockText(client, text);
}

/**
 * Locks the memory, those it replaced and those linked to it, since its delete writes to all of them.
 * One statement by ascending id, as a save and the delete of a chat lock them. Returns whether each
 * link of the memory is locked at both ends: once the memory is locked, no further one can come.
 */
async function lockMemories(client: PoolClient, memoryId: string): Promise<boolean> {
  const { rows } = await client.query<{ id: string }>(
    `select id from memories
     where id = $1 or replaced_by = $1
       or id in (select memory_id from memory_links where linked_memory_id = $1)
       or id in (select linked_memory_id from memory_links where memory_id = $1)
     order by id for update`,
    [memoryId],
  );
  const { rowCount: unlockedLinks } = await client.query(
    `select from memory_links
     where $1 in (memory_id, linked_memory_id)
       and not (memory_id = any($2::bigint[]) and linked_memory_id = any($2::bigint[]))
     limit 1`,
    [memoryId, rows.map(({ id }) => id)],
  );
  return unlockedLinks === 0;
}

/** Everything that can refuse comes before the first write. */
async function takeBack(
  client: PoolClient,
  memoryId: string,
  { eventId, hasMadeMemory, replacedIds }: Step,
): Promise<Refusal | undefined> {
  const { rows: replaced } = await client.query<{ isPinned: boolean }>(
    `select is_pinned as "isPinned" from memories
     where id = any($1::bigint[]) and replaced_by = $2`,
    [replacedIds, memoryId],
  );
  if (replaced.length < replacedIds.length) return NOT_LATEST;
  // The locks on the texts keep the answer true until the end.
  const { rowCount: equalMemories } = await client.query(
    `select from memories
     where replaced_at is null
       and text in (select text from memories where id = any($1::bigint[]))
     limit 1`,
    [replacedIds],
  );
  if (equalMemories === 1) return NOT_LATEST;

  await client.query(
    'update memories set replaced_at = null, replaced_by = null where id = any($1::bigint[])',
    [replacedIds],
  );
  if (hasMadeMemory) {
    // Its sources, events and links go with it.
    await client.query('delete from memories where id = $1', [memoryId]);
    return undefined;
  }
  await client.query('delete from memory_events where id = $1', [eventId]);
  if (replaced.some(({ isPinned }) => isPinned)) await takeBackSuggestion(client, memoryId);
  return undefined;
}

/**
 * The pin that the step suggested stands on the replaced memory again. While another one is still
 * replaced by this memory, the suggestion may be for the pin of that one, so it stays. One that the
 * memory was saved with comes back with its own time, unless the owner decided on it.
 */
async function takeBackSuggestion(client: PoolClient, memoryId: string): Promise<void> {
  await client.query(
    `update memories set pin_suggested_at = (
       select at from memory_events as suggested
       where memory_id = $1 and action = 'pin_suggested' and not exists (
         select from memory_events
         where memory_id = $1 and action in ('pinned', 'unpinned') and id > suggested.id
       )
     )
     where id = $1 and pin_suggested_at is not null
       and not exists (select from memories as behind where behind.replaced_by = $1)`,
    [memoryId],
  );
}
