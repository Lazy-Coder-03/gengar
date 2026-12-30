import type { Pool, PoolClient } from 'pg';
import { inTransaction } from './database.ts';
import type { Embedder } from './memory.ts';
import { replaceInside } from './memory-changes.ts';
import { forgetSourcesOf } from './memory-forgetting.ts';
import { cleanWholeText, secretRefusal } from './memory-origin.ts';
import { lockText, storeVectors } from './memory-save.ts';
import { errorKind } from './replies.ts';

/** A current memory as it is now. */
type CurrentMemory = {
  id: string;
  text: string;
  /** How many other versions its history has. */
  olderVersions: number;
  isPinned: boolean;
};

export type DeleteRefusal =
  | { refused: 'unknown_memory'; sentence: string }
  | {
      refused: 'changed';
      sentence: string;
      /** What the memory became. Null when that is gone. */
      current: CurrentMemory | null;
    };

export type CorrectionRefusal =
  | {
      refused:
        | 'unknown_memory'
        /** It is no text for a memory, or the one that the memory has already. */
        | 'text'
        | 'secret'
        /** Another current memory has this text. */
        | 'same_text';
      sentence: string;
    }
  | {
      refused: 'changed';
      sentence: string;
      /** What the memory became. Null when that is gone. */
      current: Pick<CurrentMemory, 'id' | 'text' | 'isPinned'> | null;
    };

/** What the owner does to a memory without a chat. */
export type OwnerChanges = {
  /**
   * Deletes a current memory with all its older versions, and no memory is saved again from the
   * messages they came from. Refused unless the history has as many older versions as the owner saw.
   */
  delete(memoryId: string, olderVersions: number, now: Date): Promise<DeleteRefusal | undefined>;
  /**
   * Puts a new version with this text in the place of a current memory, and returns its id. All else
   * goes over to it. No memory is saved again from the messages that the corrected version came from.
   */
  correct(memoryId: string, text: string, now: Date): Promise<{ id: string } | CorrectionRefusal>;
};

const UNKNOWN_MEMORY: DeleteRefusal = {
  refused: 'unknown_memory',
  sentence: 'Not deleted: this memory does not exist.',
};

const UNKNOWN_TO_CORRECT: CorrectionRefusal = {
  refused: 'unknown_memory',
  sentence: 'Not saved: this memory does not exist.',
};

export function createOwnerChanges({
  pool,
  embedder,
}: {
  pool: Pool;
  embedder: Embedder;
}): OwnerChanges {
  return {
    delete: (memoryId, olderVersions, now) =>
      inTransaction(pool, (client) => deleteInside(client, memoryId, olderVersions, now)),

    async correct(memoryId, text, now) {
      const corrected = await inTransaction(pool, (client) =>
        correctInside(client, memoryId, text, now),
      );
      if ('refused' in corrected) return corrected;
      try {
        await storeVectors(pool, embedder, corrected);
      } catch (error) {
        // The memory is stored, and is found by its words until its vectors are filled in.
        console.error(`Could not store the vectors of a memory (${errorKind(error)})`);
      }
      return { id: corrected.id };
    },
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
       select id, text, is_pinned, replaced_by, replaced_at from memories where id = $1
       union
       select memories.id, memories.text, memories.is_pinned, memories.replaced_by,
         memories.replaced_at
       from memories join newer on memories.id = newer.replaced_by
     ), current as (
       select id, text, is_pinned from newer where replaced_at is null
     ), history as (
       select id from current
       union
       select memories.id from memories join history on memories.replaced_by = history.id
     )
     select id, text, is_pinned as "isPinned",
       (select count(*)::int - 1 from history) as "olderVersions"
     from current`,
    [memoryId],
  );
  return rows[0] ?? null;
}

type NewVersion = { id: string; text: string; searchWords: string };

/** Everything that can refuse comes before the first write. */
async function correctInside(
  client: PoolClient,
  memoryId: string,
  typedText: string,
  now: Date,
): Promise<NewVersion | CorrectionRefusal> {
  // Only its pin, its uses and what replaced it can change after this read.
  const { rows } = await client.query<{ text: string; subjects: string[]; searchWords: string }>(
    'select text, subjects, search_words as "searchWords" from memories where id = $1',
    [memoryId],
  );
  const [memory] = rows;
  if (!memory) return UNKNOWN_TO_CORRECT;
  const text = cleanWholeText(typedText);
  if (typeof text !== 'string') return { refused: 'text', sentence: text.sentence };
  const secret = secretInCorrection(text, [...memory.subjects, memory.searchWords]);
  if (secret) return secret;

  await lockForCorrection(client, memoryId, text);
  const current = await readCurrent(client, memoryId);
  if (current?.id !== memoryId) return changedOrGone(client, memoryId, current);
  if (memory.text === text) {
    return { refused: 'text', sentence: 'Not saved: this memory already says this.' };
  }
  // The lock on the text keeps the answer true until the end.
  const { rowCount: equalMemories } = await client.query(
    'select from memories where text = $1 and replaced_at is null limit 1',
    [text],
  );
  if (equalMemories === 1) {
    return { refused: 'same_text', sentence: 'Not saved: another memory already says this.' };
  }

  await forgetSourcesOf(client, [memoryId], now);
  const newId = await insertCorrected(client, memoryId, text, now);
  const refused = await replaceInside(client, newId, [memoryId], now);
  if (refused) throw new Error('A locked memory could not be replaced');
  return { id: newId, text, searchWords: memory.searchWords };
}

function secretInCorrection(text: string, others: string[]): CorrectionRefusal | undefined {
  const inText = secretRefusal(text, []);
  if (inText) return { refused: 'secret', sentence: inText.sentence };
  if (!secretRefusal(text, others)) return undefined;
  // The sentence of a save advises to leave those out, which the owner cannot.
  return {
    refused: 'secret',
    sentence:
      'Not saved: the text together with the topics or search words of this memory reads as a secret, and secrets are never kept as a memory. Leave the number or code out of the text.',
  };
}

async function changedOrGone(
  client: PoolClient,
  memoryId: string,
  current: CurrentMemory | null,
): Promise<CorrectionRefusal> {
  const { rowCount } = await client.query('select from memories where id = $1', [memoryId]);
  if (rowCount === 0) return UNKNOWN_TO_CORRECT;
  return {
    refused: 'changed',
    sentence: 'Not saved: this memory was changed since it was read.',
    current: current && { id: current.id, text: current.text, isPinned: current.isPinned },
  };
}

/**
 * Locks in the order of a save: the source messages and their chats, then the text, then the memory
 * and those linked to it. The new version refers to all of them, and the delete of a chat holds its
 * messages before the memories. A source or a link that came while it waited names a row that is not
 * locked, so the locks are then let go and taken anew. None can come once the memory is locked.
 */
async function lockForCorrection(client: PoolClient, memoryId: string, text: string) {
  for (;;) {
    await client.query('savepoint before_correction_locks');
    const messageIds = await lockSources(client, memoryId);
    await lockText(client, text);
    const memoryIds = await lockWithLinked(client, memoryId);
    const { rowCount: unlockedSources } = await client.query(
      `select from memory_sources
       where memory_id = $1 and message_id <> all($2::bigint[]) limit 1`,
      [memoryId, messageIds],
    );
    if (unlockedSources === 0 && (await areLinksLocked(client, [memoryId], memoryIds))) return;
    await client.query('rollback to savepoint before_correction_locks');
  }
}

/** Keeps the messages that the memory comes from, and then their chats. Returns the messages. */
async function lockSources(client: PoolClient, memoryId: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `select id from messages
     where id in (select message_id from memory_sources where memory_id = $1)
     order by id for key share`,
    [memoryId],
  );
  const messageIds = rows.map(({ id }) => id);
  await client.query(
    `select id from chats
     where id in (select chat_id from messages where id = any($1::bigint[]))
     order by id for key share`,
    [messageIds],
  );
  return messageIds;
}

/** In one statement by ascending id, as every other change locks them. */
async function lockWithLinked(client: PoolClient, memoryId: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `select id from memories
     where id = $1
       or id in (select memory_id from memory_links where linked_memory_id = $1)
       or id in (select linked_memory_id from memory_links where memory_id = $1)
     order by id for no key update`,
    [memoryId],
  );
  return rows.map(({ id }) => id);
}

/**
 * The new version keeps when the memory was learned and how it was used, so it is as strong as
 * before. Its pin and its links come with the replacing.
 */
async function insertCorrected(
  client: PoolClient,
  memoryId: string,
  text: string,
  now: Date,
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `insert into memories
       (text, kind, subjects, search_words, ends_on, pin_suggested_at, use_count, last_used_at,
        created_at)
     select $2, kind, subjects, search_words, ends_on, pin_suggested_at, use_count, last_used_at,
       created_at
     from memories where id = $1
     returning id`,
    [memoryId, text],
  );
  const [inserted] = rows;
  if (!inserted) throw new Error('The insert of a corrected memory returned no id');
  await client.query(
    `insert into memory_sources (memory_id, chat_id, session_id, message_id, added_at)
     select $2, chat_id, session_id, message_id, added_at from memory_sources
     where memory_id = $1`,
    [memoryId, inserted.id],
  );
  await client.query(
    `insert into memory_events (memory_id, action, other_memory_ids, at)
     values ($1, 'corrected', $2, $3)`,
    [inserted.id, [memoryId], now],
  );
  return inserted.id;
}
