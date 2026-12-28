import type { Pool, PoolClient } from 'pg';
import { inTransaction } from './database.ts';
import { isUsableVector } from './meaning-client.ts';
import type {
  Embedder,
  Memories,
  Memory,
  NewMemory,
  NewMemoryCheck,
  Origin,
  Refusal,
  ReplaceInside,
} from './memory.ts';
import { errorKind } from './replies.ts';

const MOST_SUBJECTS = 5;
// Marks the locks on texts. Any number that no other lock in this database uses.
const TEXT_LOCK = 4312;

const MEMORY_COLUMNS = `
  id, text, kind, subjects, search_words as "searchWords", ends_on::text as "endsOn",
  is_pinned as "isPinned", pin_suggested_at as "pinSuggestedAt", use_count as "useCount",
  last_used_at as "lastUsedAt", created_at as "createdAt", replaced_at as "replacedAt",
  replaced_by as "replacedBy"`;

type Saved = { memory: Memory; isRepeat: boolean; leftOut: string[] };

/** What is stored of the input, once the members that are left out are gone. */
type Stored = {
  text: string;
  kind: Memory['kind'];
  subjects: string[];
  searchWords: string;
  endsOn: string | undefined;
  links: string[];
  replaces: string[];
  suggestPin: boolean;
  sourceMessageId: string;
  leftOut: string[];
};

/** Ends the transaction, so that nothing written before the refusal stays. */
class RefusedError extends Error {
  readonly refusal: Refusal;

  constructor(refusal: Refusal) {
    super('The memory was refused');
    this.refusal = refusal;
  }
}

export function createMemorySaving(dependencies: {
  pool: Pool;
  check: NewMemoryCheck;
  embedder: Embedder;
  replaceInside: ReplaceInside;
}): Pick<Memories, 'save'> {
  const { pool, check, embedder, replaceInside } = dependencies;

  /**
   * Locks rows in the order in which the delete of a chat does, so that the two cannot deadlock: the
   * check locks the messages and the chat, and the memories come after them by ascending id.
   */
  async function saveInside(
    client: PoolClient,
    input: NewMemory,
    origin: Origin,
    now: Date,
  ): Promise<Saved> {
    const checked = await check(client, input, origin);
    if ('refused' in checked) throw new RefusedError(checked);
    const stored = whatIsStored(input, checked);
    refuseUnusable(stored);

    // An equal save at the same moment waits here, and then finds this memory.
    await client.query('select pg_advisory_xact_lock($1, hashtext($2))', [TEXT_LOCK, stored.text]);
    const locked = await lockMemories(client, stored);
    const known = locked.find(({ isEqual, isCurrent }) => isEqual && isCurrent);
    if (known) {
      const memory = await repeat(client, known.id, stored, origin, now);
      return { memory, isRepeat: true, leftOut: leftOutOfRepeat(stored, memory) };
    }

    const currentIds = locked.filter(({ isCurrent }) => isCurrent).map(({ id }) => id);
    if (!stored.links.every((id) => currentIds.includes(id))) throw unknownMemory();
    const id = await insertMemory(client, stored, now);
    await addSource(client, id, stored, origin, now);
    await addEvent(client, id, 'created', now);
    if (stored.links.length > 0) {
      await addLinks(client, id, stored.links);
      await addEvent(client, id, 'linked', now, stored.links);
    }
    if (stored.suggestPin) await addEvent(client, id, 'pin_suggested', now);
    if (stored.replaces.length > 0) {
      const refused = await replaceInside(client, id, stored.replaces, now);
      if (refused) throw new RefusedError(refused);
    }
    // Read last, because the replacing may change the new memory too.
    const memory = await readMemory(client, id);
    return { memory, isRepeat: false, leftOut: stored.leftOut };
  }

  return {
    async save(input, origin, now) {
      let saved: Saved;
      try {
        saved = await inTransaction(pool, (client) => saveInside(client, input, origin, now));
      } catch (error) {
        if (error instanceof RefusedError) return error.refusal;
        throw error;
      }
      if (saved.isRepeat) return saved;
      try {
        await storeVectors(pool, embedder, saved.memory);
      } catch (error) {
        // The memory is stored, and is found by its words until its vectors are filled in.
        console.error(`Could not store the vectors of a memory (${errorKind(error)})`);
      }
      return saved;
    },
  };
}

function whatIsStored(
  input: NewMemory,
  checked: Exclude<Awaited<ReturnType<NewMemoryCheck>>, Refusal>,
): Stored {
  const isLeftOut = (member: keyof NewMemory) => checked.leftOut.includes(member);
  const subjects = withoutRepeats(checked.subjects);
  const leftOut = [...checked.leftOut];
  if (subjects.length > MOST_SUBJECTS && !isLeftOut('subjects')) leftOut.push('subjects');
  return {
    text: checked.text,
    kind: input.kind,
    subjects: subjects.slice(0, MOST_SUBJECTS),
    searchWords: checked.searchWords,
    endsOn: isLeftOut('endsOn') ? undefined : input.endsOn,
    links: isLeftOut('links') ? [] : [...new Set(input.links)],
    replaces: [...new Set(input.replaces)],
    suggestPin: input.suggestPin === true && !isLeftOut('suggestPin'),
    sourceMessageId: checked.sourceMessageId,
    leftOut,
  };
}

/** Subjects that differ only in case or width are one, and the first spelling stays. */
function withoutRepeats(subjects: string[]): string[] {
  const spellings = new Map<string, string>();
  for (const subject of subjects) {
    const compared = comparedSubject(subject);
    if (!spellings.has(compared)) spellings.set(compared, subject);
  }
  return [...spellings.values()];
}

function comparedSubject(subject: string): string {
  return subject.normalize('NFKC').toLowerCase();
}

/** Refuses what the database would answer with an error of its own. */
function refuseUnusable({ endsOn, links, replaces }: Stored): void {
  if (endsOn !== undefined && !isRealDay(endsOn)) {
    throw new RefusedError({
      refused: 'text',
      sentence:
        'Not saved: the day it ends on is no real day. Write it like 2027-03-31, or leave it out.',
    });
  }
  if (![...links, ...replaces].every(isMemoryId)) throw unknownMemory();
}

// `Date` rolls 30 February over into March, so a real day is one that comes back unchanged. It knows
// a year 0, which Postgres does not.
function isRealDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith('0000')) return false;
  const start = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(start.getTime()) && start.toISOString().startsWith(day);
}

/** Up to 18 digits always fit the ids of Postgres. */
function isMemoryId(id: string): boolean {
  return /^[1-9]\d{0,17}$/.test(id);
}

function unknownMemory(): RefusedError {
  return new RefusedError({
    refused: 'unknown_memory',
    sentence:
      'Not saved: a memory it names does not exist or was replaced. Search for the current one, or leave it out.',
  });
}

type LockedMemory = { id: string; isEqual: boolean; isCurrent: boolean };

/**
 * Locks the current memory with the same text and those that the save names. One statement, because
 * a row that is replaced while the save waits for it stays locked, and a second statement could then
 * ask for a lower id. Those to replace are judged by `replaceInside`.
 */
async function lockMemories(
  client: PoolClient,
  { text, links, replaces }: Stored,
): Promise<LockedMemory[]> {
  const { rows } = await client.query<LockedMemory>(
    `select id, text = $1 as "isEqual", replaced_at is null as "isCurrent" from memories
     where (text = $1 and replaced_at is null) or id = any($2::bigint[])
     order by id for no key update`,
    [text, [...links, ...replaces]],
  );
  return rows;
}

async function readMemory(client: PoolClient, id: string): Promise<Memory> {
  const { rows } = await client.query(`select ${MEMORY_COLUMNS} from memories where id = $1`, [id]);
  return rows[0];
}

/** A message that is a source already was counted when it was added, so nothing changes. */
async function repeat(
  client: PoolClient,
  id: string,
  stored: Stored,
  origin: Origin,
  now: Date,
): Promise<Memory> {
  const isNewSource = await addSource(client, id, stored, origin, now);
  if (!isNewSource) return readMemory(client, id);
  await addEvent(client, id, 'repeated', now);
  const { rows } = await client.query(
    `update memories set use_count = use_count + 1, last_used_at = $2
     where id = $1 returning ${MEMORY_COLUMNS}`,
    [id, now],
  );
  return rows[0];
}

/** A repeat changes nothing that the memory says, so the agent learns what of its input is not there. */
function leftOutOfRepeat(stored: Stored, memory: Memory): string[] {
  const leftOut = new Set(stored.leftOut);
  if (stored.kind !== memory.kind) leftOut.add('kind');
  const heldSubjects = memory.subjects.map(comparedSubject);
  if (stored.subjects.some((subject) => !heldSubjects.includes(comparedSubject(subject)))) {
    leftOut.add('subjects');
  }
  if (stored.searchWords !== '' && stored.searchWords !== memory.searchWords) {
    leftOut.add('searchWords');
  }
  if (stored.endsOn !== undefined && stored.endsOn !== memory.endsOn) leftOut.add('endsOn');
  if (stored.replaces.length > 0) leftOut.add('replaces');
  if (stored.links.length > 0) leftOut.add('links');
  if (stored.suggestPin) leftOut.add('suggestPin');
  return [...leftOut];
}

async function insertMemory(client: PoolClient, stored: Stored, now: Date): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `insert into memories
       (text, kind, subjects, search_words, ends_on, pin_suggested_at, created_at)
     values ($1, $2, $3, $4, $5, $6, $7)
     returning id`,
    [
      stored.text,
      stored.kind,
      stored.subjects,
      stored.searchWords,
      stored.endsOn,
      stored.suggestPin ? now : null,
      now,
    ],
  );
  const [inserted] = rows;
  if (!inserted) throw new Error('The insert of a memory returned no id');
  return inserted.id;
}

/** Whether the message was not a source of the memory yet. */
async function addSource(
  client: PoolClient,
  memoryId: string,
  { sourceMessageId }: Stored,
  { chatId, sessionId }: Origin,
  now: Date,
): Promise<boolean> {
  const { rowCount } = await client.query(
    `insert into memory_sources (memory_id, chat_id, session_id, message_id, added_at)
     values ($1, $2, $3, $4, $5) on conflict (memory_id, message_id) do nothing`,
    [memoryId, chatId, sessionId, sourceMessageId, now],
  );
  return rowCount === 1;
}

async function addEvent(
  client: PoolClient,
  memoryId: string,
  action: 'created' | 'repeated' | 'linked' | 'pin_suggested',
  now: Date,
  otherMemoryIds: string[] = [],
): Promise<void> {
  await client.query(
    'insert into memory_events (memory_id, action, other_memory_ids, at) values ($1, $2, $3, $4)',
    [memoryId, action, otherMemoryIds, now],
  );
}

/** The new memory has the highest id of all, so it is the second of each pair. */
async function addLinks(client: PoolClient, newMemoryId: string, links: string[]): Promise<void> {
  await client.query(
    `insert into memory_links (memory_id, linked_memory_id)
     select linked, $1::bigint from unnest($2::bigint[]) as linked`,
    [newMemoryId, links],
  );
}

/** Runs after the transaction, so that a slow model holds no lock and no connection. */
async function storeVectors(pool: Pool, embedder: Embedder, memory: Memory): Promise<void> {
  const texts = [memory.text];
  if (memory.searchWords !== '') texts.push(memory.searchWords);
  const vectors = await embedder.embed(texts, 'passage');
  if (vectors === undefined) return;
  const [textVector, wordsVector] = vectors.map((vector) =>
    isUsableVector(vector) ? JSON.stringify(vector) : null,
  );
  // One that was filled in meanwhile stays.
  await pool.query(
    `update memories set text_vector = coalesce(text_vector, $2::public.vector),
       words_vector = coalesce(words_vector, $3::public.vector)
     where id = $1 and replaced_at is null`,
    [memory.id, textVector, wordsVector],
  );
}
