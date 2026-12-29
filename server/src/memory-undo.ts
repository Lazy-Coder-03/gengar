import type { Pool, PoolClient } from 'pg';
import { inTransaction } from './database.ts';
import type { Memories, Refusal } from './memory.ts';
import { isMemoryId, lockText } from './memory-save.ts';

const UNKNOWN_MEMORY: Refusal = {
  refused: 'unknown_memory',
  sentence: 'Not undone: this memory or this save of it does not exist.',
};
const ALREADY_UNDONE: Refusal = { refused: 'already_undone', sentence: 'Already undone.' };
const NOT_LATEST: Refusal = {
  refused: 'not_latest',
  sentence: 'Not undone: this memory was saved again or replaced since.',
};
const REPLACED_NOTHING: Refusal = {
  refused: 'not_latest',
  sentence: 'Not undone: this save replaced nothing, so there is nothing to undo.',
};
const REPLACED_ONE_CHANGED: Refusal = {
  refused: 'not_latest',
  sentence: 'Not undone: the memory it replaced was deleted or saved again since.',
};

/** What the record of a save says of it. Apart from the time of the undo it never changes. */
type SaveRecord = {
  id: string;
  /** The last event that the save wrote. */
  eventId: string;
  /** Whether the memory was there before; the save then only replaced others with it. */
  isRepeat: boolean;
  replacedIds: string[];
  /** When the pin of the known memory had been suggested before a repeat. */
  pinSuggestedBefore: Date | null;
};

export function createMemoryUndo({ pool }: { pool: Pool }): Pick<Memories, 'undo'> {
  return {
    async undo(memoryId, saveId, now) {
      // The id of a save is a number of the same size.
      if (!isMemoryId(memoryId) || !isMemoryId(saveId)) return UNKNOWN_MEMORY;
      return inTransaction(pool, (client) => undoInside(client, memoryId, saveId, now));
    },
  };
}

/**
 * Locks in the order of a save, first the texts, then the memories and last the record, so that the
 * two cannot deadlock. A link that came while it waited names a row that is not locked, so the locks
 * are then let go and taken anew.
 */
async function undoInside(
  client: PoolClient,
  memoryId: string,
  saveId: string,
  now: Date,
): Promise<Refusal | undefined> {
  for (;;) {
    await client.query('savepoint before_undo_locks');
    const seenSave = await readUndoableSave(client, memoryId, saveId);
    if ('refused' in seenSave) return seenSave;
    await lockTexts(client, seenSave.replacedIds);
    const areLinksLocked = await lockMemories(client, memoryId);
    if (areLinksLocked) {
      await client.query('select from memory_saves where id = $1 for update', [saveId]);
      // Read again, because another undo, a save or a delete may have come while this one waited.
      const save = await readUndoableSave(client, memoryId, saveId);
      if ('refused' in save) return save;
      return takeBack(client, memoryId, save, now);
    }
    await client.query('rollback to savepoint before_undo_locks');
  }
}

/** The save, or why it is not the latest step of a current memory. */
async function readUndoableSave(
  client: PoolClient,
  memoryId: string,
  saveId: string,
): Promise<SaveRecord | Refusal> {
  const { rows } = await client.query<
    Omit<SaveRecord, 'eventId'> & {
      eventId: string | null;
      isUndone: boolean;
      hasMemory: boolean;
      isReplaced: boolean;
      latestEventId: string | null;
    }
  >(
    // The ids of the events give their order, since two steps can carry the same time.
    `select saves.id, saves.event_id as "eventId", saves.is_repeat as "isRepeat",
       saves.replaced_ids as "replacedIds",
       saves.pin_suggested_before as "pinSuggestedBefore",
       saves.undone_at is not null as "isUndone",
       memories.id is not null as "hasMemory",
       memories.replaced_at is not null as "isReplaced",
       (select max(id) from memory_events
        where memory_id = memories.id and action not in ('pinned', 'unpinned')) as "latestEventId"
     from memory_saves as saves left join memories on memories.id = saves.memory_id
     where saves.id = $1 and saves.memory_id = $2`,
    [saveId, memoryId],
  );
  const [found] = rows;
  if (!found) return UNKNOWN_MEMORY;
  if (found.isUndone) return ALREADY_UNDONE;
  if (!found.hasMemory) return UNKNOWN_MEMORY;
  // Only a repeat that replaced nothing has no event.
  if (found.eventId === null) return REPLACED_NOTHING;
  if (found.isReplaced || found.eventId !== found.latestEventId) return NOT_LATEST;
  return { ...found, eventId: found.eventId };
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
  save: SaveRecord,
  now: Date,
): Promise<Refusal | undefined> {
  const { replacedIds } = save;
  const { rowCount: stillReplaced } = await client.query(
    'select from memories where id = any($1::bigint[]) and replaced_by = $2',
    [replacedIds, memoryId],
  );
  if (stillReplaced !== replacedIds.length) return REPLACED_ONE_CHANGED;
  // The locks on the texts keep the answer true until the end.
  const { rowCount: equalMemories } = await client.query(
    `select from memories
     where replaced_at is null
       and text in (select text from memories where id = any($1::bigint[]))
     limit 1`,
    [replacedIds],
  );
  if (equalMemories === 1) return REPLACED_ONE_CHANGED;

  await client.query('update memory_saves set undone_at = $2 where id = $1', [save.id, now]);
  await client.query(
    'update memories set replaced_at = null, replaced_by = null where id = any($1::bigint[])',
    [replacedIds],
  );
  if (!save.isRepeat) {
    // Its sources, events and links go with it.
    await client.query('delete from memories where id = $1', [memoryId]);
    return undefined;
  }
  await client.query('delete from memory_events where id = $1', [save.eventId]);
  await takeBackSuggestion(client, memoryId, save);
  return undefined;
}

/**
 * A pin that the save suggested stands on the replaced memory again, so what was suggested before the
 * save counts again, unless the owner decided on the pin since. A save that suggested none left that
 * as it was.
 */
async function takeBackSuggestion(
  client: PoolClient,
  memoryId: string,
  { eventId, pinSuggestedBefore }: SaveRecord,
): Promise<void> {
  await client.query(
    `update memories set pin_suggested_at = $3
     where id = $1 and not exists (
       select from memory_events
       where memory_id = $1 and action in ('pinned', 'unpinned') and id > $2
     )`,
    [memoryId, eventId, pinSuggestedBefore],
  );
}
