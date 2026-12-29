import type { Pool, PoolClient } from 'pg';
import type { ChatMemory } from './memory.ts';

/** What the delete of a chat means for the memories that have a source in it. */
export type ChatMemories = {
  /**
   * Would be deleted with the chat, since no other chat holds them. One that was replaced is named
   * when it does not come from this chat alone, or when its replacement is not named here. The other
   * older versions share the fate of what replaced them.
   */
  deleted: ChatMemory[];
  /**
   * Stay whatever is confirmed. A replaced one is named only when nothing that replaced it is named
   * here.
   */
  staying: ChatMemory[];
};

/**
 * What the owner decided for each memory in `deleted`. Each of them follows its own decision, also
 * when the one that replaced it is kept or goes. An older version that is not named there follows
 * the memory that replaced it.
 */
export type ConfirmedMemories = {
  deletedMemoryIds: string[];
  keptMemoryIds: string[];
  now: Date;
};

export class ChatMemoriesUnconfirmedError extends Error {
  /** How many memories would be deleted with the chat. */
  readonly count: number;

  constructor(message: string, count: number) {
    super(message);
    this.count = count;
  }
}

/** The memories of the chat are not those that were confirmed. */
export class ChatMemoriesChangedError extends Error {
  /** The memories as they are now. */
  readonly memories: ChatMemories;

  constructor(message: string, memories: ChatMemories) {
    super(message);
    this.memories = memories;
  }
}

type HistoryMemory = ChatMemory & {
  replacedBy: string | null;
  isFromHere: boolean;
  isFromElsewhere: boolean;
  /** It came from a fact, or the owner kept it when another chat was deleted. */
  isFactOrKept: boolean;
};

/** A memory that is not named in its list stands behind the one there that replaced it. */
type Place = { list: 'deleted' | 'staying'; isNamed: boolean };

/** Without a place: a memory with no source in this chat that stays. */
type Places = Map<string, Place | undefined>;

export async function readChatMemories(
  database: Pool | PoolClient,
  chatId: string,
): Promise<ChatMemories> {
  const history = await readHistory(database, chatId);
  return listsOf(history, placesOf(replacementsFirst(history)));
}

/**
 * Deletes the confirmed memories and every source in this chat, inside the transaction that deletes
 * the chat. The messages and the chat are locked before, so no save in this chat can come between.
 */
export async function deleteMemoriesOfChat(
  client: PoolClient,
  chatId: string,
  confirmed: ConfirmedMemories | undefined,
): Promise<void> {
  await lockMemoriesOfChat(client, chatId);
  // Read after the locks, because a save or another delete may have changed them until then.
  const history = await readHistory(client, chatId);
  const memories = replacementsFirst(history);
  const places = placesOf(memories);
  refuseUnconfirmed(chatId, listsOf(history, places), confirmed);

  await client.query('delete from memory_sources where chat_id = $1', [chatId]);
  if (confirmed === undefined) return;
  const confirmedIds = new Set(confirmed.deletedMemoryIds);
  const deletedIds: string[] = [];
  const keptIds = new Set<string>();
  for (const { id, replacedBy } of memories) {
    const place = places.get(id);
    if (place?.list !== 'deleted') continue;
    const isReplacementKept = replacedBy !== null && keptIds.has(replacedBy);
    const isKept = place.isNamed ? !confirmedIds.has(id) : isReplacementKept;
    if (isKept) keptIds.add(id);
    else deletedIds.push(id);
  }
  await client.query('delete from memories where id = any($1::bigint[])', [deletedIds]);
  // Without a source, this entry is what keeps them out of the delete of a chat that repeats them.
  await client.query(
    `insert into memory_events (memory_id, action, at)
     select id, 'kept', $2 from unnest($1::bigint[]) as id`,
    [[...keptIds], confirmed.now],
  );
}

/**
 * The memories with a source in the chat `$1` and all that they replaced, however many steps behind.
 * `union` drops a row that was found before, so the walk ends whatever the rows say.
 */
const HISTORY = `
  with recursive history as (
    select memory_id as id from memory_sources where chat_id = $1
    union
    select memories.id from memories join history on memories.replaced_by = history.id
  )`;

/**
 * Locks also the memories that stay: two chats deleted at once would each leave a memory to the other
 * one. A delete changes the links to other memories, so those are locked too. One statement by
 * ascending id, as a save locks them, so that the two cannot deadlock. Another chat's save can put
 * a row behind a memory of this chat meanwhile, which is then not locked. That save also gives the
 * memory a source in its own chat, so the memory stays, and so does what is behind it.
 */
async function lockMemoriesOfChat(client: PoolClient, chatId: string): Promise<void> {
  await client.query(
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
    [chatId],
  );
}

/** Pinned first, then newest. */
async function readHistory(database: Pool | PoolClient, chatId: string): Promise<HistoryMemory[]> {
  const { rows } = await database.query<HistoryMemory>(
    `${HISTORY}
     select id, text, kind, is_pinned as "isPinned", replaced_at is not null as "isReplaced",
       created_at as "createdAt", replaced_by as "replacedBy",
       exists (
         select from memory_sources where memory_id = memories.id and chat_id = $1
       ) as "isFromHere",
       exists (
         select from memory_sources where memory_id = memories.id and chat_id <> $1
       ) as "isFromElsewhere",
       exists (
         select from memory_events
         where memory_id = memories.id and action in ('from_fact', 'kept')
       ) as "isFactOrKept"
     from memories
     where id in (select id from history)
     order by is_pinned desc, created_at desc, id desc`,
    [chatId],
  );
  return rows;
}

function isOnlyFromHere(memory: HistoryMemory): boolean {
  return memory.isFromHere && !memory.isFromElsewhere && !memory.isFactOrKept;
}

/** Each memory comes after the one that replaced it, and is visited once however long the chain. */
function replacementsFirst(history: HistoryMemory[]): HistoryMemory[] {
  const byId = new Map(history.map((memory) => [memory.id, memory]));
  const visitedIds = new Set<string>();
  const ordered: HistoryMemory[] = [];
  for (const memory of history) {
    const chain: HistoryMemory[] = [];
    let next: HistoryMemory | undefined = memory;
    while (next !== undefined && !visitedIds.has(next.id)) {
      visitedIds.add(next.id);
      chain.push(next);
      next = next.replacedBy === null ? undefined : byId.get(next.replacedBy);
    }
    for (const step of chain.reverse()) ordered.push(step);
  }
  return ordered;
}

function placesOf(memories: HistoryMemory[]): Places {
  const places: Places = new Map();
  for (const memory of memories) {
    const { id, replacedBy } = memory;
    places.set(id, placeOf(memory, replacedBy === null ? undefined : places.get(replacedBy)));
  }
  return places;
}

function placeOf(memory: HistoryMemory, placeOfReplacement: Place | undefined): Place | undefined {
  const isReplacementListed = placeOfReplacement?.list === 'deleted';
  if (isOnlyFromHere(memory)) return { list: 'deleted', isNamed: !isReplacementListed };
  if (placeOfReplacement?.list === 'staying') return { list: 'staying', isNamed: false };
  // Without a replacement nobody could see or delete it once its last source is gone.
  const hasNoReplacement = memory.isReplaced && memory.replacedBy === null;
  if (!memory.isFromElsewhere && (isReplacementListed || hasNoReplacement)) {
    // The agent chooses what a memory replaces, so the owner reads what came from outside this chat.
    return { list: 'deleted', isNamed: true };
  }
  return memory.isFromHere ? { list: 'staying', isNamed: true } : undefined;
}

/** In the order of the history. */
function listsOf(history: HistoryMemory[], places: Places): ChatMemories {
  const lists: ChatMemories = { deleted: [], staying: [] };
  for (const memory of history) {
    const place = places.get(memory.id);
    if (place?.isNamed) lists[place.list].push(asChatMemory(memory));
  }
  return lists;
}

function asChatMemory(memory: HistoryMemory): ChatMemory {
  const { id, text, kind, isPinned, isReplaced, createdAt } = memory;
  return { id, text, kind, isPinned, isReplaced, createdAt };
}

/** Throws unless `confirmed` decides exactly once on each memory in `deleted`. */
export function refuseUnconfirmed(
  chatId: string,
  lists: ChatMemories,
  confirmed: ConfirmedMemories | undefined,
): void {
  const count = lists.deleted.length;
  if (confirmed === undefined) {
    if (count === 0) return;
    throw new ChatMemoriesUnconfirmedError(
      `Chat ${chatId} has ${count} memories that nobody confirmed`,
      count,
    );
  }
  // An id given twice is no clear decision, so it is refused like a missing or an unknown one.
  const decidedIds = [...confirmed.deletedMemoryIds, ...confirmed.keptMemoryIds];
  const uniqueIds = new Set(decidedIds);
  const isSameSet =
    decidedIds.length === count && lists.deleted.every(({ id }) => uniqueIds.has(id));
  if (!isSameSet) {
    throw new ChatMemoriesChangedError(`Chat ${chatId} has other memories now`, lists);
  }
}
