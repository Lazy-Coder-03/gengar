import type { Pool, QueryResultRow } from 'pg';
import type { Memory } from './memory.ts';
import { type ExportedMemory, exportFiles, leastBytes } from './memory-export-files.ts';
import { inOneRead, strengthAt } from './memory-reads.ts';
import { MEMORY_COLUMNS } from './memory-save.ts';
import { zipOf } from './zip.ts';

const EXPORT_LIMIT_MILLISECONDS = 20_000;
const ROWS_AT_A_TIME = 500;
// The limits of `zip.ts`. It counts file by file, and one file can hold every memory, which would
// keep the server from answering while it is built.
const MOST_TOPICS = 10_000;
const MOST_BYTES = 32 * 1024 * 1024;

export type ExportRefusal = { refused: 'too_much' | 'busy' | 'too_long'; sentence: string };

const TOO_MUCH: ExportRefusal = {
  refused: 'too_much',
  sentence: 'Not exported: the memories do not fit into 10,000 files and 32 MB of text.',
};
const BUSY: ExportRefusal = {
  refused: 'busy',
  sentence: 'Not exported: another export is being made. Try again when it is done.',
};
const TOO_LONG: ExportRefusal = {
  refused: 'too_long',
  sentence: 'Not exported: it took longer than 20 seconds.',
};

export type MemoryExport = {
  /**
   * A zip with a Markdown file for each topic, made in memory. One is made at a time. Rejects with
   * the reason of the signal once that has ended.
   */
  make(
    withReplaced: boolean,
    now: Date,
    signal: AbortSignal,
  ): Promise<{ name: string; zip: Buffer } | ExportRefusal>;
};

/** `origin` is the server's own address, such as `https://gengar.example.com`, for the links to chats. */
export function createMemoryExport({ pool, origin }: { pool: Pool; origin: string }): MemoryExport {
  let isMaking = false;

  async function makeZip(withReplaced: boolean, now: Date, signal: AbortSignal) {
    const memories = await readUntil(pool, signal, (read) =>
      readMemories(read, { origin, withReplaced, now }),
    );
    if (memories === 'too_much') return TOO_MUCH;
    // The day in India, the owner's time, in the form 2026-12-30.
    const day = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const zip = await zipOf(exportFiles(memories, { on: now, withReplaced }), day, signal);
    if ('refused' in zip) return TOO_MUCH;
    return { name: `gengar-memories-${day}.zip`, zip };
  }

  return {
    async make(withReplaced, now, signal) {
      if (isMaking) return BUSY;
      isMaking = true;
      const timeLimit = AbortSignal.timeout(EXPORT_LIMIT_MILLISECONDS);
      try {
        return await makeZip(withReplaced, now, AbortSignal.any([signal, timeLimit]));
      } catch (error) {
        if (timeLimit.aborted && error === timeLimit.reason) return TOO_LONG;
        throw error;
      } finally {
        isMaking = false;
      }
    },
  };
}

type Read = <Row extends QueryResultRow>(statement: string, values: unknown[]) => Promise<Row[]>;

/** Rejects before the next statement once the signal has ended. */
function readUntil<Result>(
  pool: Pool,
  signal: AbortSignal,
  work: (read: Read) => Promise<Result>,
): Promise<Result> {
  return inOneRead(pool, (client) =>
    work(async (statement, values) => {
      signal.throwIfAborted();
      const { rows } = await client.query(statement, values);
      return rows;
    }),
  );
}

type ReadOptions = { origin: string; withReplaced: boolean; now: Date };

/** All current memories, the strongest first, then the newest, as the list of the page has them. */
async function readMemories(
  read: Read,
  options: ReadOptions,
): Promise<ExportedMemory[] | 'too_much'> {
  const memories: ExportedMemory[] = [];
  const topics = new Set<string>();
  let bytes = 0;
  let lastId = '0';
  while (true) {
    const rows = await read<Memory>(
      `select ${MEMORY_COLUMNS} from memories
       where replaced_at is null and id > $1 order by id limit ${ROWS_AT_A_TIME}`,
      [lastId],
    );
    for (const memory of await withWhatStandsBeside(read, rows, options)) {
      memories.push(memory);
      bytes += leastBytes(memory);
      for (const topic of memory.topics) topics.add(topic);
    }
    if (bytes > MOST_BYTES || topics.size > MOST_TOPICS) return 'too_much';
    const last = rows.at(-1);
    if (!last || rows.length < ROWS_AT_A_TIME) break;
    lastId = last.id;
  }
  // Of equally strong ones from the same moment, the highest id comes first.
  memories.reverse();
  return memories.sort(
    (one, other) =>
      other.strength - one.strength || other.createdAt.getTime() - one.createdAt.getTime(),
  );
}

async function withWhatStandsBeside(
  read: Read,
  memories: Memory[],
  { origin, withReplaced, now }: ReadOptions,
): Promise<ExportedMemory[]> {
  const ids = memories.map(({ id }) => id);
  const sources = await readSources(read, ids, origin);
  const replaced = await readReplaced(read, withReplaced ? ids : []);
  const histories = await readHistories(read, ids);

  return memories.map((memory) => {
    const { id, text, kind, subjects, isPinned, createdAt, lastUsedAt, endsOn } = memory;
    const whyWithoutSource = histories.get(id)?.isOlderFact ? 'before_sources' : 'chat_deleted';
    return {
      text,
      kind,
      topics: subjects,
      strength: strengthAt(memory, now),
      isPinned,
      createdAt,
      isChanged: histories.get(id)?.isChanged ?? false,
      lastUsedAt,
      // It counts for these two alone, so the page shows it for no other either.
      endsOn: kind === 'plan' || kind === 'project' ? endsOn : null,
      sources: sources.get(id) ?? [],
      sourcesGone: sources.has(id) ? null : whyWithoutSource,
      replaced: replaced.get(id) ?? [],
    };
  });
}

/** Of each of these memories that has any, its chats but the runs of loops, each once, newest first. */
async function readSources(
  read: Read,
  ids: string[],
  origin: string,
): Promise<Map<string, ExportedMemory['sources']>> {
  const rows = await read<{ memoryId: string; chatId: string; title: string | null }>(
    `select memory_id as "memoryId", chat_id as "chatId", title
     from memory_sources join chats on chats.id = chat_id
     where memory_id = any($1::bigint[]) and loop_id is null
     group by memory_id, chat_id, title
     order by max(added_at) desc, chat_id desc`,
    [ids],
  );
  const sources = new Map<string, ExportedMemory['sources']>();
  for (const { memoryId, chatId, title } of rows) {
    const source = { name: title ?? `Chat ${chatId}`, address: `${origin}/chats/${chatId}` };
    const known = sources.get(memoryId);
    if (known) known.push(source);
    else sources.set(memoryId, [source]);
  }
  return sources;
}

/** Of each of these memories that replaced others, all of them, however many steps behind. */
async function readReplaced(
  read: Read,
  ids: string[],
): Promise<Map<string, ExportedMemory['replaced']>> {
  const rows = await read<ExportedMemory['replaced'][number] & { currentId: string }>(
    `with recursive older as (
       select replaced_by as current_id, id from memories where replaced_by = any($1::bigint[])
       union
       select older.current_id, memories.id
       from memories join older on memories.replaced_by = older.id
     )
     select current_id as "currentId", text, created_at as "createdAt",
       replaced_at as "replacedAt"
     from older join memories on memories.id = older.id
     order by replaced_at desc, memories.id desc`,
    [ids],
  );
  const replaced = new Map<string, ExportedMemory['replaced']>();
  for (const { currentId, ...older } of rows) {
    const known = replaced.get(currentId);
    if (known) known.push(older);
    else replaced.set(currentId, [older]);
  }
  return replaced;
}

type ToldByHistory = {
  /** Whether it was one of the older facts, by the rule of `readWhySourcesAreGone` in the reads. */
  isOlderFact: boolean;
  /** By the rule of `nameOfDay` of the page, `web/src/one-memory.tsx`. */
  isChanged: boolean;
};

/** What the events of all versions tell of each of these memories that has any. */
async function readHistories(read: Read, ids: string[]): Promise<Map<string, ToldByHistory>> {
  const rows = await read<ToldByHistory & { id: string }>(
    `with recursive history as (
       select id as current_id, id from unnest($1::bigint[]) as id
       union
       select history.current_id, memories.id
       from memories join history on memories.replaced_by = history.id
     )
     select current_id as id,
       bool_or(action = 'from_fact') and not bool_or(action = 'kept') as "isOlderFact",
       bool_or(
         at = created_at
         and (action = 'replaced' or action = 'created' and cardinality(other_memory_ids) > 0)
       ) as "isChanged"
     from history
     join memory_events on memory_id = history.id
     join memories as current on current.id = current_id
     group by current_id`,
    [ids],
  );
  return new Map(rows.map(({ id, ...told }) => [id, told]));
}
