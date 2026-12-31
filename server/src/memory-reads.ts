import type { Pool, PoolClient } from 'pg';
import { inTransaction } from './database.ts';
import type { Memory, MemoryKind, MemorySearch } from './memory.ts';
import { MEMORY_COLUMNS } from './memory-save.ts';
import { startOfDay, strengthOf } from './memory-strength.ts';
import { errorKind } from './replies.ts';

const MOST_LISTED = 2_000;
const MOST_FOUND = 20;
const MOST_LINKED = 20;
const MOST_SOURCES = 50;
const MOST_HISTORY = 200;
// For each statement of a read.
const READ_LIMIT_MILLISECONDS = 1_500;

/** A current memory as the list, the map and a search show it. */
export type MemoryRow = {
  id: string;
  /** The lowest id among all versions of its history, so it stays the same when the text changes. */
  placeId: string;
  text: string;
  kind: MemoryKind;
  topics: string[];
  /** From 0 to 1 at the time of the read. 0 when the end day cannot be read. */
  strength: number;
  isPinned: boolean;
  createdAt: Date;
  /** Current memories only, the lowest ids first. */
  linkedIds: string[];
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
  at: Date;
  /** The texts that this step replaced, without those deleted since. */
  before: string[];
};

/** One version of a memory with the history of all its versions. */
export type OneMemory = MemoryRow & {
  lastUsedAt: Date | null;
  /** A day such as `2027-03-31`. */
  endsOn: string | null;
  state: 'current' | 'older';
  /** Of an older version the current one. Null when that is gone. */
  newerId: string | null;
  /** How many other versions its history has. */
  olderVersions: number;
  /** The chats that this version comes from, the newest first. */
  sources: { chatId: string; addedAt: Date }[];
  /** Why there is no source. Null when there is one. */
  sourcesGone: 'chat_deleted' | 'before_sources' | null;
  /** The newest first. */
  history: HistoryEntry[];
  /** How many entries there are, also when `history` is cut. */
  historyCount: number;
};

export type MemoryReads = {
  /** The strongest current memories, and how many current ones there are. */
  all(now: Date): Promise<{ memories: MemoryRow[]; count: number }>;
  /** Also an older version. Undefined when there is no such memory. */
  one(id: string, now: Date): Promise<OneMemory | undefined>;
  /** The current memories closest to the query, the best first. */
  search(query: string, now: Date): Promise<MemoryRow[]>;
};

/** What the owner's page reads. A read is no use of a memory, so it changes nothing. */
export function createMemoryReads({
  pool,
  search,
}: {
  pool: Pool;
  search: Pick<MemorySearch, 'search'>;
}): MemoryReads {
  return {
    all: (now) => inOneRead(pool, (client) => readAll(client, now)),
    one: (id, now) => inOneRead(pool, (client) => readOne(client, id, now)),
    async search(query, now) {
      const found = await search.search({ query, limit: MOST_FOUND });
      return inOneRead(pool, async (client) => {
        const current = await stillCurrent(client, found);
        return readRows(client, withStrengthAt(current, now));
      });
    },
  };
}

/**
 * All statements see the memories as they are at one moment. Postgres would compile a read of many
 * memories first, which takes longer than the read.
 */
export function inOneRead<Result>(
  pool: Pool,
  read: (client: PoolClient) => Promise<Result>,
): Promise<Result> {
  return inTransaction(pool, async (client) => {
    await client.query(
      `set transaction isolation level repeatable read, read only;
       set local jit = off;
       set local statement_timeout = ${READ_LIMIT_MILLISECONDS}`,
    );
    return read(client);
  });
}

async function readAll(client: PoolClient, now: Date) {
  const { rows } = await client.query<Memory>(
    `select ${MEMORY_COLUMNS} from memories where replaced_at is null
     order by created_at desc, id desc`,
  );
  const withStrength = withStrengthAt(rows, now);
  // Equally strong ones stay in the order of the statement.
  withStrength.sort((one, other) => other.strength - one.strength);
  const memories = await readRows(client, withStrength.slice(0, MOST_LISTED));
  return { memories, count: rows.length };
}

/** Leaves out those that were replaced or deleted since they were found. */
async function stillCurrent(client: PoolClient, found: Memory[]): Promise<Memory[]> {
  const { rows } = await client.query<{ id: string }>(
    'select id from memories where id = any($1::bigint[]) and replaced_at is null',
    [found.map(({ id }) => id)],
  );
  const currentIds = new Set(rows.map(({ id }) => id));
  return found.filter(({ id }) => currentIds.has(id));
}

type WithStrength = { memory: Memory; strength: number };

function withStrengthAt(memories: Memory[], now: Date): WithStrength[] {
  return memories.map((memory) => ({ memory, strength: strengthAt(memory, now) }));
}

/** Adds to these current memories what stands beside them, and keeps their order. */
async function readRows(client: PoolClient, memories: WithStrength[]): Promise<MemoryRow[]> {
  const ids = memories.map(({ memory }) => memory.id);
  const placeIds = await readPlaceIds(client, ids);
  const linkedIds = await readLinkedIds(client, ids);
  return memories.map(({ memory, strength }) => {
    // One that replaced nothing is the first version itself.
    const placeId = placeIds.get(memory.id) ?? memory.id;
    return memoryRow(memory, { strength, placeId, linkedIds: linkedIds.get(memory.id) ?? [] });
  });
}

/** Of each of these current memories that replaced others, the lowest id of its history. */
async function readPlaceIds(client: PoolClient, ids: string[]): Promise<Map<string, string>> {
  const { rows } = await client.query<{ currentId: string; placeId: string }>(
    `with recursive older as (
       select replaced_by as current_id, id from memories where replaced_by = any($1::bigint[])
       union
       select older.current_id, memories.id
       from memories join older on memories.replaced_by = older.id
     )
     select current_id as "currentId", least(current_id, min(id)) as "placeId"
     from older group by current_id`,
    [ids],
  );
  return new Map(rows.map(({ currentId, placeId }) => [currentId, placeId]));
}

/**
 * Of each of these memories that has any, the current ones linked to it. All links are read in one
 * go: a subquery for each memory takes seconds while Postgres has no statistics of new rows.
 */
async function readLinkedIds(client: PoolClient, ids: string[]): Promise<Map<string, string[]>> {
  const { rows } = await client.query<{ id: string; linkedIds: string[] }>(
    `with links as (
       select memory_id as id, linked_memory_id as linked_id from memory_links
       union all
       select linked_memory_id, memory_id from memory_links
     )
     select links.id, (array_agg(linked_id order by linked_id))[1:${MOST_LINKED}] as "linkedIds"
     from links join memories as linked on linked.id = linked_id
     where links.id = any($1::bigint[]) and linked.replaced_at is null
     group by links.id`,
    [ids],
  );
  return new Map(rows.map(({ id, linkedIds }) => [id, linkedIds]));
}

function memoryRow(
  memory: Memory,
  readBeside: Pick<MemoryRow, 'strength' | 'placeId' | 'linkedIds'>,
): MemoryRow {
  const { id, text, kind, subjects, isPinned, createdAt } = memory;
  return { id, text, kind, topics: subjects, isPinned, createdAt, ...readBeside };
}

/** As the owner is shown it: the same for a whole day, unless the memory itself changes. */
export function strengthAt(memory: Memory, now: Date): number {
  try {
    return strengthOf(memory, startOfDay(now));
  } catch (error) {
    // One bad row must not take the others along.
    console.error(`The strength of memory ${memory.id} cannot be worked out (${errorKind(error)})`);
    return 0;
  }
}

async function readOne(client: PoolClient, id: string, now: Date): Promise<OneMemory | undefined> {
  const { rows } = await client.query<Memory>(
    `select ${MEMORY_COLUMNS} from memories where id = $1`,
    [id],
  );
  const [memory] = rows;
  if (!memory) return undefined;

  const newest = await readNewestVersion(client, id);
  const versionIds = await readVersionIds(client, newest.id);
  const linkedIds = await readLinkedIds(client, [id]);
  const sources = await readSources(client, id);
  const isCurrent = memory.replacedAt === null;
  return {
    ...memoryRow(memory, {
      strength: strengthAt(memory, now),
      placeId: versionIds[0] ?? id,
      linkedIds: linkedIds.get(id) ?? [],
    }),
    lastUsedAt: memory.lastUsedAt,
    endsOn: memory.endsOn,
    state: isCurrent ? 'current' : 'older',
    newerId: !isCurrent && newest.isCurrent ? newest.id : null,
    olderVersions: versionIds.length - 1,
    sources,
    sourcesGone: sources.length > 0 ? null : await readWhySourcesAreGone(client, versionIds),
    ...(await readHistory(client, versionIds)),
  };
}

/** The end of the chain of replacements. It is not current when what replaced it was deleted. */
async function readNewestVersion(
  client: PoolClient,
  id: string,
): Promise<{ id: string; isCurrent: boolean }> {
  const { rows } = await client.query<{ id: string; isCurrent: boolean }>(
    `with recursive newer as (
       select id, replaced_by, replaced_at from memories where id = $1
       union
       select memories.id, memories.replaced_by, memories.replaced_at
       from memories join newer on memories.id = newer.replaced_by
     )
     select id, replaced_at is null as "isCurrent" from newer where replaced_by is null`,
    [id],
  );
  const [newest] = rows;
  if (!newest) throw new Error(`The replacements of memory ${id} have no end`);
  return newest;
}

/** The newest version and all that it replaced, however many steps behind, the lowest id first. */
async function readVersionIds(client: PoolClient, newestId: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `with recursive history as (
       select $1::bigint as id
       union
       select memories.id from memories join history on memories.replaced_by = history.id
     )
     select id from history order by id`,
    [newestId],
  );
  return rows.map(({ id }) => id);
}

async function readSources(client: PoolClient, id: string): Promise<OneMemory['sources']> {
  const { rows } = await client.query<OneMemory['sources'][number]>(
    `select chat_id as "chatId", added_at as "addedAt" from memory_sources
     where memory_id = $1 order by added_at desc, message_id desc limit ${MOST_SOURCES}`,
    [id],
  );
  return rows;
}

async function readWhySourcesAreGone(
  client: PoolClient,
  versionIds: string[],
): Promise<'chat_deleted' | 'before_sources'> {
  const { rows } = await client.query<{ action: string }>(
    `select distinct action from memory_events
     where memory_id = any($1::bigint[]) and action in ('from_fact', 'kept')`,
    [versionIds],
  );
  const actions = rows.map(({ action }) => action);
  // The older facts had no source. One that was kept had a chat after all, which was deleted.
  const neverHadChat = actions.includes('from_fact') && !actions.includes('kept');
  return neverHadChat ? 'before_sources' : 'chat_deleted';
}

const WHAT_HAPPENED = {
  created: 'learned',
  replaced: 'changed_in_chat',
  corrected: 'corrected',
  repeated: 'came_up_again',
  pinned: 'pinned',
  unpinned: 'unpinned',
  pin_suggested: 'pin_suggested',
  kept: 'kept',
  from_fact: 'from_fact',
} as const;

/** The ids of the events give their order, since two steps can carry the same time. */
async function readHistory(
  client: PoolClient,
  versionIds: string[],
): Promise<Pick<OneMemory, 'history' | 'historyCount'>> {
  const { rows } = await client.query<{
    action: keyof typeof WHAT_HAPPENED;
    at: Date;
    replacedOthers: boolean;
    before: string[];
    count: number;
  }>(
    `select action, at, cardinality(other_memory_ids) > 0 as "replacedOthers",
       array(
         select older.text from memories as older
         where older.id = any(other_memory_ids) order by older.id
       ) as before,
       (count(*) over ())::int as count
     from memory_events
     where memory_id = any($1::bigint[]) and action <> 'linked'
     order by id desc limit ${MOST_HISTORY}`,
    [versionIds],
  );
  const history = rows.map(({ action, at, replacedOthers, before }) => {
    const isChange = action === 'created' && replacedOthers;
    return { what: isChange ? 'changed_in_chat' : WHAT_HAPPENED[action], at, before };
  });
  return { history, historyCount: rows[0]?.count ?? 0 };
}
