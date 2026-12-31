import type { PoolClient } from 'pg';

// Marks the locks on messages. Any number that no other lock in this database uses.
const MESSAGE_LOCK = 4313;

/**
 * From now on no memory is saved from the messages that these memories come from. The caller holds
 * the locks on the memories, so that no source can come or go, and takes no lock on another memory
 * after this.
 */
export async function forgetSourcesOf(
  client: PoolClient,
  memoryIds: string[],
  now: Date,
): Promise<void> {
  // In the order of the keys, so that two that forget the same messages cannot deadlock.
  await client.query(
    `select pg_advisory_xact_lock($1, key) from (
       select distinct hashtext(concat(current_schema(), ' ', message_id)) as key
       from memory_sources where memory_id = any($2::bigint[]) order by key
     ) as keys`,
    [MESSAGE_LOCK, memoryIds],
  );
  await client.query(
    `insert into forgotten_memory_messages (message_id, forgotten_at)
     select distinct message_id, $2::timestamptz from memory_sources
     where memory_id = any($1::bigint[])
     on conflict do nothing`,
    [memoryIds, now],
  );
}

/**
 * Whether no memory may come from this message. The lock keeps the answer true until the caller's
 * transaction ends. It is taken in a statement of its own, since one that waited for it would not
 * see what was stored meanwhile. A save asks after it has locked the memories, as the delete does.
 */
export async function isForgotten(client: PoolClient, messageId: string): Promise<boolean> {
  await client.query(
    "select pg_advisory_xact_lock_shared($1, hashtext(concat(current_schema(), ' ', $2::bigint)))",
    [MESSAGE_LOCK, messageId],
  );
  const { rowCount } = await client.query(
    'select from forgotten_memory_messages where message_id = $1',
    [messageId],
  );
  return rowCount === 1;
}

/**
 * Takes the locks of `isForgotten` for many messages, for a caller that asks about each of them later.
 * In the order of the keys, as `forgetSourcesOf` takes them, so that the two cannot deadlock.
 */
export async function lockAgainstForgetting(
  client: PoolClient,
  messageIds: string[],
): Promise<void> {
  await client.query(
    `select pg_advisory_xact_lock_shared($1, key) from (
       select distinct hashtext(concat(current_schema(), ' ', message_id)) as key
       from unnest($2::bigint[]) as message_id order by key
     ) as keys`,
    [MESSAGE_LOCK, messageIds],
  );
}
