import type { Pool, PoolClient } from 'pg';
import { inTransaction } from './database.ts';
import { forgetSourcesOf } from './memory-forgetting.ts';

/** A current memory as it is now. */
type CurrentMemory = {
  id: string;
  text: string;
  /** How many other versions its history has. */
  olderVersions: number;
};

export type DeleteRefusal =
  | { refused: 'unknown_memory'; sentence: string }
  | {
      refused: 'changed';
      sentence: string;
      /** What the memory became. Null when that is gone. */
      current: CurrentMemory | null;
    };

/** What the owner does to a memory without a chat. */
export type OwnerChanges = {
  /**
   * Deletes a current memory with all its older versions, and no memory is saved again from the
   * messages they came from. Refused unless the history has as many older versions as the owner saw.
   */
  delete(memoryId: string, olderVersions: number, now: Date): Promise<DeleteRefusal | undefined>;
};

const UNKNOWN_MEMORY: DeleteRefusal = {
  refused: 'unknown_memory',
  sentence: 'Not deleted: this memory does not exist.',
};

export function createOwnerChanges({ pool }: { pool: Pool }): OwnerChanges {
  return {
    delete: (memoryId, olderVersions, now) =>
      inTransaction(pool, (client) => deleteInside(client, memoryId, olderVersions, now)),
  };
}

/**
 * Takes no lock on a text, since no text becomes current here. A link that came while it waited names
 * a row that is not locked, so the locks are then let go and taken anew. A version that came is no
 * reason to try again: the owner has not seen it.
 */
async function deleteInside(
  client: PoolClient,
  memoryId: string,
  olderVersions: number,
  now: Date,
): Promise<DeleteRefusal | undefined> {
  for (;;) {
    await client.query('savepoint before_delete_locks');
    const lockedIds = await lockHistory(client, memoryId);
    // Walked again, because a save or an undo may have changed the history while the locks waited.
    const versions = await readVersions(client, memoryId);
    const memory = versions.find(({ id }) => id === memoryId);
    if (!memory) return UNKNOWN_MEMORY;
    const versionIds = versions.map(({ id }) => id);
    const isAsSeen =
      memory.isCurrent &&
      versionIds.length - 1 === olderVersions &&
      versionIds.every((id) => lockedIds.includes(id));
    if (!isAsSeen) return changedSince(await readCurrent(client, memoryId));

    if (await areLinksLocked(client, versionIds, lockedIds)) {
      await forgetSourcesOf(client, versionIds, now);
      // Their sources, events and links go with them.
      await client.query('delete from memories where id = any($1::bigint[])', [versionIds]);
      return undefined;
    }
    await client.query('rollback to savepoint before_delete_locks');
  }
}

function changedSince(current: CurrentMemory | null): DeleteRefusal {
  return {
    refused: 'changed',
    sentence: 'Not deleted: this memory was changed since it was read.',
    current,
  };
}

/**
 * The memory `$1` and all that it replaced, however many steps behind. `union` drops a row that was
 * found before, so the walk ends whatever the rows say.
 */
const HISTORY = `
  with recursive history as (
    select $1::bigint as id
    union
    select memories.id from memories join history on memories.replaced_by = history.id
  )`;

/**
 * Locks the history and every memory linked to it, in one statement by ascending id, as a save, an
 * undo and the delete of a chat lock them. Once a version is locked, nothing can link to it.
 */
async function lockHistory(client: PoolClient, memoryId: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `${HISTORY}
     select id from memories
     where id in (select id from history)
       or id in (
         select memory_id from memory_links where linked_memory_id in (select id from history)
       )
       or id in (
         select linked_memory_id from memory_links where memory_id in (select id from history)
       )
     order by id for update`,
    [memoryId],
  );
  return rows.map(({ id }) => id);
}

async function readVersions(
  client: PoolClient,
  memoryId: string,
): Promise<{ id: string; isCurrent: boolean }[]> {
  const { rows } = await client.query<{ id: string; isCurrent: boolean }>(
    `${HISTORY}
     select id, replaced_at is null as "isCurrent" from memories
     where id in (select id from history)`,
    [memoryId],
  );
  return rows;
}

async function areLinksLocked(
  client: PoolClient,
  versionIds: string[],
  lockedIds: string[],
): Promise<boolean> {
  const { rowCount: unlockedLinks } = await client.query(
    `select from memory_links
     where (memory_id = any($1::bigint[]) or linked_memory_id = any($1::bigint[]))
       and not (memory_id = any($2::bigint[]) and linked_memory_id = any($2::bigint[]))
     limit 1`,
    [versionIds, lockedIds],
  );
  return unlockedLinks === 0;
}

/** The end of the chain of replacements with the size of its history, in one statement. */
async function readCurrent(client: PoolClient, memoryId: string): Promise<CurrentMemory | null> {
  const { rows } = await client.query<CurrentMemory>(
    `with recursive newer as (
       select id, text, replaced_by, replaced_at from memories where id = $1
       union
       select memories.id, memories.text, memories.replaced_by, memories.replaced_at
       from memories join newer on memories.id = newer.replaced_by
     ), current as (
       select id, text from newer where replaced_at is null
     ), history as (
       select id from current
       union
       select memories.id from memories join history on memories.replaced_by = history.id
     )
     select id, text, (select count(*)::int - 1 from history) as "olderVersions" from current`,
    [memoryId],
  );
  return rows[0] ?? null;
}
