// Puts a made-up year into the memory tables of an empty schema, to measure how well it is searched.
import type { Pool, PoolClient } from 'pg';
import { inTransaction } from '../database.ts';
import type { Embedder, Memories } from '../memory.ts';
import { errorKind } from '../replies.ts';
import type { AddedFact } from './added-facts.ts';
import { searchWordsFor } from './search-words.ts';
import type { YearSave } from './year.ts';

/** The time of the save that is being played. The loader moves it along the year. */
export type Clock = { now: Date };

const ROWS_AT_A_TIME = 500;

type Dependencies = {
  pool: Pool;
  embedder: Embedder;
  /** Plays the rows marked for the real save. Without it every row goes in by bulk. */
  memories?: Memories;
};

export async function loadYear(
  { pool, embedder, memories }: Dependencies,
  year: YearSave[],
  clock: Clock,
  /** Facts beside the year. Each goes in by bulk, among the saves of its time. */
  addedFacts: AddedFact[] = [],
): Promise<void> {
  const held = await pool.query('select exists (select from memories) as "holdsMemories"');
  if (held.rows[0].holdsMemories) {
    throw new Error('This schema already holds memories: a year goes into an empty one only.');
  }

  const indexes = await dropVectorIndexes(pool);
  let isLoaded = false;
  try {
    await putInYear(pool, memories, year, clock, addedFacts);
    await fillVectors(pool, embedder);
    isLoaded = true;
  } finally {
    await makeIndexesAgain(pool, indexes, isLoaded);
  }
}

/** Filling an index row by row is slow. Returns the statements that make the indexes again. */
async function dropVectorIndexes(pool: Pool): Promise<string[]> {
  // `pg_indexes` with a condition on the definition would write out the indexes of every schema,
  // and fails when another schema is dropped meanwhile.
  const { rows } = await pool.query<{ name: string; definition: string }>(
    `select class.relname as name, pg_get_indexdef(index.indexrelid) as definition
     from pg_index as index
     join pg_class as class on class.oid = index.indexrelid
     join pg_am as method on method.oid = class.relam
     where index.indrelid = 'memories'::regclass and method.amname = 'hnsw'`,
  );
  if (rows.length !== 2) throw new Error(`Expected 2 vector indexes, found ${rows.length}.`);
  // One statement, so that both go or neither does.
  const names = rows.map(({ name }) => `"${name}"`).join(', ');
  await pool.query(`drop index ${names}`);
  return rows.map(({ definition }) => definition);
}

/** Tries each index, also after one has failed. */
async function makeIndexesAgain(
  pool: Pool,
  definitions: string[],
  isLoaded: boolean,
): Promise<void> {
  const failures: unknown[] = [];
  for (const definition of definitions) {
    try {
      // Workers would share more memory than the development container has.
      await pool.query(`set local max_parallel_maintenance_workers = 0; ${definition}`);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 0) return;
  // The error that ended the load says more than one that came after it.
  if (isLoaded) throw failures[0];
  console.error(`Could not make a vector index again (${errorKind(failures[0])})`);
}

async function putInYear(
  pool: Pool,
  memories: Memories | undefined,
  year: YearSave[],
  clock: Clock,
  addedFacts: AddedFact[],
): Promise<void> {
  const chats = new Map<string, string>();
  // The id of the memory of each row, by the place of the row in the year.
  const ids = new Map<number, string>();
  // The times a fact was said again. The real save joins a repeat by itself.
  const repeatedAt = memories ? new Map<number, Date[]>() : timesRepeated(year);
  const factsLeft = addedFacts.toSorted(
    (one, other) => Number(one.savedAt) - Number(other.savedAt),
  );
  // An added fact has no place in the year.
  let pending: { save: BulkSave; place?: number }[] = [];

  async function putInPending(): Promise<void> {
    if (pending.length === 0) return;
    const rows: BulkRow[] = [];
    for (const { save, place } of pending) {
      const repeats = place === undefined ? undefined : repeatedAt.get(place);
      const saidAt = [save.savedAt, ...(repeats ?? [])];
      const messages: BulkRow['messages'] = [];
      for (const at of saidAt) messages.push({ chatId: await chatOf(pool, chats, at), at });
      rows.push({ save, messages });
    }
    const newIds = await inTransaction(pool, (client) => insertRows(client, rows));
    for (const [index, { place }] of pending.entries()) {
      if (place !== undefined) ids.set(place, newIds[index] as string);
    }
    pending = [];
  }

  function addFactsUntil(time: Date): void {
    while (factsLeft[0] && factsLeft[0].savedAt <= time) {
      pending.push({ save: factsLeft.shift() as AddedFact });
    }
  }

  for (const [place, save] of year.entries()) {
    addFactsUntil(save.savedAt);
    if (memories && save.needsRealSave) {
      // The save may replace or repeat any row before it.
      await putInPending();
      clock.now = save.savedAt;
      const chatId = await chatOf(pool, chats, save.savedAt);
      const replaces = save.replaces === undefined ? undefined : idAt(ids, save.replaces);
      ids.set(place, await playSave(pool, memories, save, chatId, replaces, clock.now));
      continue;
    }
    if (save.repeats !== undefined) continue;
    pending.push({ save: { ...save, searchWords: searchWordsFor(save) }, place });
    if (pending.length >= ROWS_AT_A_TIME) await putInPending();
  }
  for (const fact of factsLeft) pending.push({ save: fact });
  await putInPending();

  if (!memories) await markReplaced(pool, year, ids);
}

function timesRepeated(year: YearSave[]): Map<number, Date[]> {
  const times = new Map<number, Date[]>();
  for (const save of year) {
    if (save.repeats === undefined) continue;
    const earlier = times.get(save.repeats) ?? [];
    times.set(save.repeats, [...earlier, save.savedAt]);
  }
  return times;
}

function idAt(ids: Map<number, string>, place: number): string {
  const id = ids.get(place);
  if (id === undefined) throw new Error(`Row ${place} of the year is not stored yet.`);
  return id;
}

/** One chat for each day, so that a save looks through few messages for its quote. */
async function chatOf(pool: Pool, chats: Map<string, string>, at: Date): Promise<string> {
  const day = at.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const known = chats.get(day);
  if (known !== undefined) return known;
  const { rows } = await pool.query('insert into chats (created_at) values ($1) returning id', [
    at,
  ]);
  chats.set(day, rows[0].id);
  return rows[0].id;
}

/** Saves a row as a reply of the agent would, to a message of the owner that says it. */
async function playSave(
  pool: Pool,
  memories: Memories,
  save: YearSave,
  chatId: string,
  replaces: string | undefined,
  now: Date,
): Promise<string> {
  await pool.query(
    "insert into messages (chat_id, role, text, created_at) values ($1, 'user', $2, $3)",
    [chatId, save.text, now],
  );
  const reply = await pool.query(
    `insert into messages (chat_id, role, status, created_at)
     values ($1, 'assistant', 'running', $2) returning id`,
    [chatId, now],
  );
  const replyId = reply.rows[0].id;
  const result = await memories.save(
    {
      text: save.text,
      kind: save.kind,
      subjects: save.subjects,
      searchWords: searchWordsFor(save),
      endsOn: save.endsOn,
      quote: save.text,
      replaces: replaces === undefined ? undefined : [replaces],
    },
    { chatId, replyId, sessionId: sessionOf(chatId) },
    now,
  );
  if ('refused' in result) throw new Error(`"${save.text}" was refused. ${result.sentence}`);
  await pool.query("update messages set status = 'done', finished_at = $2 where id = $1", [
    replyId,
    now,
  ]);
  return result.memory.id;
}

function sessionOf(chatId: string): string {
  return `made-up-year-${chatId}`;
}

type BulkSave = Pick<YearSave, 'text' | 'kind' | 'subjects' | 'endsOn' | 'savedAt'> & {
  searchWords: string;
};

type BulkRow = {
  save: BulkSave;
  /** The owner's messages that say it: the first one, then one for each repeat. */
  messages: { chatId: string; at: Date }[];
};

/**
 * The rows as their saves would have left them, without replacements. Returns their ids in the order
 * of the rows. Postgres returns the ids of one insert in the order of its `select`.
 */
async function insertRows(client: PoolClient, rows: BulkRow[]): Promise<string[]> {
  const memoryRows = [];
  for (const [place, { save, messages }] of rows.entries()) {
    const isRepeated = messages.length > 1;
    memoryRows.push({
      place,
      text: save.text,
      kind: save.kind,
      subjects: save.subjects,
      search_words: save.searchWords,
      ends_on: save.endsOn,
      use_count: messages.length - 1,
      last_used_at: isRepeated ? messages.at(-1)?.at : undefined,
      created_at: save.savedAt,
    });
  }
  const inserted = await client.query<{ id: string }>(
    `insert into memories
       (text, kind, subjects, search_words, ends_on, use_count, last_used_at, created_at)
     select text, kind, subjects, search_words, ends_on, use_count, last_used_at, created_at
     from json_to_recordset($1) as row(
       place int, text text, kind text, subjects text[], search_words text, ends_on date,
       use_count int, last_used_at timestamptz, created_at timestamptz)
     order by place
     returning id`,
    [JSON.stringify(memoryRows)],
  );
  const ids = inserted.rows.map(({ id }) => id);

  const said = [];
  for (const [index, { save, messages }] of rows.entries()) {
    for (const [number, { chatId, at }] of messages.entries()) {
      said.push({
        memory_id: ids[index],
        chat_id: chatId,
        session_id: sessionOf(chatId),
        text: save.text,
        action: number === 0 ? 'created' : 'repeated',
        at,
      });
    }
  }
  const messages = await client.query<{ id: string }>(
    `insert into messages (chat_id, role, text, created_at)
     select chat_id, 'user', text, at
     from json_to_recordset($1) as row(place int, chat_id bigint, text text, at timestamptz)
     order by place
     returning id`,
    [JSON.stringify(said.map((one, place) => ({ ...one, place })))],
  );
  const withMessages = JSON.stringify(
    said.map((one, index) => ({ ...one, message_id: messages.rows[index]?.id })),
  );
  await client.query(
    `insert into memory_sources (memory_id, chat_id, session_id, message_id, added_at)
     select memory_id, chat_id, session_id, message_id, at
     from json_to_recordset($1) as row(
       memory_id bigint, chat_id bigint, session_id text, message_id bigint, at timestamptz)`,
    [withMessages],
  );
  await client.query(
    `insert into memory_events (memory_id, action, at)
     select memory_id, action, at
     from json_to_recordset($1) as row(memory_id bigint, action text, at timestamptz)`,
    [withMessages],
  );
  return ids;
}

/**
 * Each replaced row gets the time and the id of the row that changed its fact. As after a save, the
 * event that says how the new row was created names the replaced one.
 */
async function markReplaced(pool: Pool, year: YearSave[], ids: Map<number, string>): Promise<void> {
  const changes: { old_id: string; new_id: string; at: Date }[] = [];
  for (const [place, save] of year.entries()) {
    if (save.replaces === undefined) continue;
    changes.push({ old_id: idAt(ids, save.replaces), new_id: idAt(ids, place), at: save.savedAt });
  }
  const asRows = 'json_to_recordset($1) as change(old_id bigint, new_id bigint, at timestamptz)';
  await inTransaction(pool, async (client) => {
    await client.query(
      `update memories set replaced_at = change.at, replaced_by = change.new_id
       from ${asRows}
       where memories.id = change.old_id`,
      [JSON.stringify(changes)],
    );
    await client.query(
      `update memory_events set other_memory_ids = array[change.old_id]
       from ${asRows}
       where memory_id = change.new_id and action = 'created'`,
      [JSON.stringify(changes)],
    );
  });
}

/** `embedMissing` looks for the next few rows anew each time, which would take most of the load. */
async function fillVectors(pool: Pool, embedder: Embedder): Promise<void> {
  const { rows: missing } = await pool.query<{ id: string; texts: string[] }>(
    `select id, array_remove(array[text, search_words], '') as texts from memories
     where replaced_at is null
       and (text_vector is null or (words_vector is null and search_words <> ''))
     order by id`,
  );
  for (let start = 0; start < missing.length; start += ROWS_AT_A_TIME) {
    const filled = [];
    for (const { id, texts } of missing.slice(start, start + ROWS_AT_A_TIME)) {
      const vectors = await embedder.embed(texts, 'passage');
      if (vectors?.length !== texts.length) {
        throw new Error('The meaning model gave no answer, so the year is not loaded.');
      }
      const [textVector, wordsVector] = vectors.map((vector) => JSON.stringify(vector));
      filled.push({ id, text_vector: textVector, words_vector: wordsVector });
    }
    await pool.query(
      `update memories set text_vector = filled.text_vector::public.vector,
         words_vector = filled.words_vector::public.vector
       from json_to_recordset($1) as filled(id bigint, text_vector text, words_vector text)
       where memories.id = filled.id`,
      [JSON.stringify(filled)],
    );
  }
}
