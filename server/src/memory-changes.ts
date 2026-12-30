import type { Pool, PoolClient } from 'pg';
import { inTransaction } from './database.ts';
import type { Embedder, Memories, Memory, NewMemoryCheck, ReplaceInside } from './memory.ts';
import { createMemorySaving, isMemoryId, MEMORY_COLUMNS, UNKNOWN_MEMORY } from './memory-save.ts';
import { createMemoryUndo } from './memory-undo.ts';

export function createMemories(dependencies: {
  pool: Pool;
  check: NewMemoryCheck;
  embedder: Embedder;
}): Memories {
  const { pool } = dependencies;
  return {
    ...createMemorySaving({ ...dependencies, replaceInside }),
    ...createMemoryUndo({ pool }),

    async setPinned(memoryId, isPinned, now) {
      const isFound =
        isMemoryId(memoryId) &&
        (await inTransaction(pool, (client) => pinInside(client, memoryId, isPinned, now)));
      if (isFound) return undefined;
      return {
        refused: 'unknown_memory',
        sentence: 'Not changed: this memory does not exist or was replaced.',
      };
    },

    async pinSuggestions() {
      const { rows } = await pool.query<Memory>(
        `select ${MEMORY_COLUMNS} from memories
         where pin_suggested_at is not null and replaced_at is null
         order by pin_suggested_at, id`,
      );
      return rows;
    },
  };
}

/** The caller holds the locks on all these memories, and takes back what is written here if refused. */
export const replaceInside: ReplaceInside = async (client, replacementId, replaces, now) => {
  // The replaced rows keep their own pin and links, for the day they are current again.
  const { rows: replaced } = await client.query<{ isPinned: boolean }>(
    `update memories set replaced_at = $3, replaced_by = $1
     where id = any($2::bigint[]) and replaced_at is null
     returning is_pinned as "isPinned"`,
    [replacementId, replaces, now],
  );
  if (replaced.length < replaces.length) return UNKNOWN_MEMORY;

  if (replaced.some(({ isPinned }) => isPinned)) await inheritPin(client, replacementId, now);
  await inheritLinks(client, replacementId, replaces);
  return undefined;
};

/**
 * A new memory goes with its pin when its step is undone. A known one would stay pinned then, and the
 * owner may have unpinned it, so it gets a suggestion. That writes no event, since `pin_suggested`
 * stands for a step that made the memory. The read of the saves works out `tookOverPin` from this
 * rule, and the undo what becomes of the suggestion, so a change here changes both.
 */
async function inheritPin(client: PoolClient, replacementId: string, now: Date): Promise<void> {
  // The save writes `replaced` before it replaces, and only for a known memory.
  const { rowCount } = await client.query(
    "select from memory_events where memory_id = $1 and action = 'replaced' limit 1",
    [replacementId],
  );
  if (rowCount === 1) {
    await client.query(
      'update memories set pin_suggested_at = $2 where id = $1 and not is_pinned',
      [replacementId, now],
    );
    return;
  }
  // The owner has decided on the pin of this fact, so no suggestion of one waits any more.
  await client.query(
    'update memories set is_pinned = true, pin_suggested_at = null where id = $1',
    [replacementId],
  );
}

/** Without those to what the replacement stands for itself: joined memories may be linked. */
async function inheritLinks(
  client: PoolClient,
  replacementId: string,
  replaces: string[],
): Promise<void> {
  await client.query(
    `insert into memory_links (memory_id, linked_memory_id)
     select least(other.id, $1::bigint), greatest(other.id, $1::bigint)
     from memories as other
     where other.id <> $1 and other.replaced_by is distinct from $1 and (
       other.id in (select memory_id from memory_links where linked_memory_id = any($2::bigint[]))
       or other.id in (select linked_memory_id from memory_links where memory_id = any($2::bigint[]))
     )
     on conflict do nothing`,
    [replacementId, replaces],
  );
}

/** Whether the memory exists and is current. What changes nothing is no event. */
async function pinInside(
  client: PoolClient,
  memoryId: string,
  isPinned: boolean,
  now: Date,
): Promise<boolean> {
  const { rows } = await client.query<{ isSettled: boolean }>(
    `select is_pinned = $2 and pin_suggested_at is null as "isSettled" from memories
     where id = $1 and replaced_at is null for no key update`,
    [memoryId, isPinned],
  );
  const [memory] = rows;
  if (!memory) return false;
  if (memory.isSettled) return true;
  await client.query('update memories set is_pinned = $2, pin_suggested_at = null where id = $1', [
    memoryId,
    isPinned,
  ]);
  await client.query('insert into memory_events (memory_id, action, at) values ($1, $2, $3)', [
    memoryId,
    isPinned ? 'pinned' : 'unpinned',
    now,
  ]);
  return true;
}
