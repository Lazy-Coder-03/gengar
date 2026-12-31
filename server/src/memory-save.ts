import type { Pool, PoolClient } from 'pg';
import { inTransaction } from './database.ts';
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
import { isUsableVector } from './memory.ts';
import { isForgotten } from './memory-forgetting.ts';
import { errorKind } from './replies.ts';

export const MOST_SUBJECTS = 5;
// Marks the locks on texts. Any number that no other lock in this database uses.
const TEXT_LOCK = 4312;

export const MEMORY_COLUMNS = `
  id, text, kind, subjects, search_words as "searchWords", ends_on::text as "endsOn",
  is_pinned as "isPinned", pin_suggested_at as "pinSuggestedAt", use_count as "useCount",
  last_used_at as "lastUsedAt", created_at as "createdAt", replaced_at as "replacedAt",
  replaced_by as "replacedBy"`;

export const UNKNOWN_MEMORY: Refusal = {
  refused: 'unknown_memory',
  sentence:
    'Not saved: a memory it names does not exist or was replaced. Search for the current one, or leave it out.',
};

const FORGOTTEN_MESSAGE: Refusal = {
  refused: 'forgotten_message',
  sentence:
    'Not saved: the owner deleted or corrected a memory that came from this message, so nothing more is saved from it. Do not try again in other words or with another quote from it. When the owner says it again in a new message, quote that message.',
};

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
export class RefusedError extends Error {
  readonly refusal: Refusal;

  constructor(refusal: Refusal) {
    super('The memory was refused');
    this.refusal = refusal;
  }
}

type CheckedMemory = Exclude<Awaited<ReturnType<NewMemoryCheck>>, Refusal>;

/** What the record of a save names besides its reply. */
type AskedBy = {
  callId: string | undefined;
  /** The point of a meeting's list that becomes the memory. */
  pointId?: string;
};

/** Saves a memory that was checked, in the transaction of the caller. Throws `RefusedError`. */
export type SaveInside = (
  client: PoolClient,
  input: Omit<NewMemory, 'quote'>,
  checked: CheckedMemory,
  origin: Origin,
  now: Date,
  askedBy: AskedBy,
) => Promise<Saved>;

export function createSaveInside(replaceInside: ReplaceInside): SaveInside {
  /**
   * Locks rows in the order in which the delete of a chat does, so that the two cannot deadlock: the
   * check has locked the messages and the chat, the memories come after them by ascending id, then
   * the lock on forgetting the source, and the record of the save is written last.
   */
  const saveInside: SaveInside = async (client, input, checked, origin, now, askedBy) => {
    const stored = whatIsStored(input, checked);
    refuseUnusable(stored);

    // An equal save at the same moment waits here, and then finds this memory.
    await lockText(client, stored.text);
    const { text, links, replaces } = stored;
    const locked = await lockMemories(client, { texts: [text], links, replaces });
    if (await isForgotten(client, stored.sourceMessageId)) {
      throw new RefusedError(FORGOTTEN_MESSAGE);
    }
    // One that came after the locks was never seen by the agent, and is not locked.
    if (!stored.replaces.every((id) => locked.some((memory) => memory.id === id))) {
      throw unknownMemory();
    }
    const known = locked.find(({ isEqual, isCurrent }) => isEqual && isCurrent);
    // The agent may name every memory that says something on the topic, also the known one.
    const replaced = locked.filter(({ id }) => stored.replaces.includes(id) && id !== known?.id);
    if (known) {
      const eventId = await repeat(client, known.id, stored, origin, now);
      const memory = await readMemory(client, known.id);
      const saved = { memory, isRepeat: true, leftOut: leftOutOfRepeat(stored, memory) };
      const step = { eventId, replaced, pinSuggestedBefore: known.pinSuggestedAt };
      await addRecord(client, saved, step, origin, now, askedBy);
      return saved;
    }

    const currentIds = locked.filter(({ isCurrent }) => isCurrent).map(({ id }) => id);
    if (!stored.links.every((id) => currentIds.includes(id))) throw unknownMemory();
    const id = await insertMemory(client, stored, now);
    await addSource(client, id, stored, origin, now);
    let eventId = await addEvent(client, id, 'created', now, stored.replaces);
    if (stored.links.length > 0) {
      await addLinks(client, id, stored.links);
      eventId = await addEvent(client, id, 'linked', now, stored.links);
    }
    if (stored.suggestPin) eventId = await addEvent(client, id, 'pin_suggested', now);
    await replace(client, id, stored.replaces, now);
    // Read last, because the replacing may change the new memory too.
    const memory = await readMemory(client, id);
    const saved = { memory, isRepeat: false, leftOut: stored.leftOut };
    const step = { eventId, replaced, pinSuggestedBefore: null };
    await addRecord(client, saved, step, origin, now, askedBy);
    return saved;
  };

  /** What was written before a refusal goes with the transaction. */
  async function replace(client: PoolClient, id: string, replaces: string[], now: Date) {
    if (replaces.length === 0) return;
    const refused = await replaceInside(client, id, replaces, now);
    if (refused) throw new RefusedError(refused);
  }

  /**
   * A message that is a source already was counted when it was added, so it is no new use. Returns
   * the id of the event `replaced`, or null when nothing was replaced.
   */
  async function repeat(
    client: PoolClient,
    id: string,
    stored: Stored,
    origin: Origin,
    now: Date,
  ): Promise<string | null> {
    const isNewSource = await addSource(client, id, stored, origin, now);
    if (isNewSource) {
      await addEvent(client, id, 'repeated', now);
      await client.query(
        'update memories set use_count = use_count + 1, last_used_at = $2 where id = $1',
        [id, now],
      );
    }
    const others = stored.replaces.filter((replacedId) => replacedId !== id);
    if (others.length === 0) return null;
    const eventId = await addEvent(client, id, 'replaced', now, others);
    await replace(client, id, others, now);
    return eventId;
  }

  return saveInside;
}

export function createMemorySaving(dependencies: {
  pool: Pool;
  check: NewMemoryCheck;
  embedder: Embedder;
  replaceInside: ReplaceInside;
}): Pick<Memories, 'save'> {
  const { pool, check, embedder, replaceInside } = dependencies;
  const saveInside = createSaveInside(replaceInside);

  return {
    async save(input, origin, now, callId) {
      let saved: Saved;
      try {
        saved = await inTransaction(pool, async (client) => {
          const checked = await check(client, input, origin);
          if ('refused' in checked) throw new RefusedError(checked);
          return saveInside(client, input, checked, origin, now, { callId });
        });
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

/**
 * Whoever makes a memory current holds this lock on its text, taken before any lock on a memory, so
 * that two equal ones are never current. The schema is in the key, since the tests save the same
 * texts in many of them side by side.
 */
export async function lockText(client: PoolClient, text: string): Promise<void> {
  await client.query(
    "select pg_advisory_xact_lock($1, hashtext(concat(current_schema(), ' ', $2::text)))",
    [TEXT_LOCK, text],
  );
}

function whatIsStored(input: Omit<NewMemory, 'quote'>, checked: CheckedMemory): Stored {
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
export function isRealDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith('0000')) return false;
  const start = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(start.getTime()) && start.toISOString().startsWith(day);
}

/** Up to 18 digits always fit the ids of Postgres. */
export function isMemoryId(id: string): boolean {
  return /^[1-9]\d{0,17}$/.test(id);
}

function unknownMemory(): RefusedError {
  return new RefusedError(UNKNOWN_MEMORY);
}

type LockedMemory = {
  id: string;
  isEqual: boolean;
  isCurrent: boolean;
  isPinned: boolean;
  pinSuggestedAt: Date | null;
};

/**
 * Locks the current memories with these texts, those that the save names and those linked to one it
 * replaces: a link that the replacement takes over also locks the memory at its other end. One
 * statement, because a row that is replaced while the save waits for it stays locked, and a second
 * statement could then ask for a lower id. Another save can link a further memory to one of those to
 * replace meanwhile, so the locks are then let go and taken anew. Once the row to replace is locked,
 * nobody can link to it. Whether those to replace are current is judged by `replaceInside`.
 */
export async function lockMemories(
  client: PoolClient,
  { texts, links, replaces }: { texts: string[]; links: string[]; replaces: string[] },
): Promise<LockedMemory[]> {
  for (;;) {
    await client.query('savepoint before_memory_locks');
    const { rows: locked } = await client.query<LockedMemory>(
      `select id, text = any($1::text[]) as "isEqual", replaced_at is null as "isCurrent",
         is_pinned as "isPinned", pin_suggested_at as "pinSuggestedAt" from memories
       where (text = any($1::text[]) and replaced_at is null) or id = any($2::bigint[])
         or id in (select memory_id from memory_links where linked_memory_id = any($3::bigint[]))
         or id in (select linked_memory_id from memory_links where memory_id = any($3::bigint[]))
       order by id for no key update`,
      [texts, [...links, ...replaces], replaces],
    );
    const { rowCount: unlockedLinks } = await client.query(
      `select from memory_links
       where (memory_id = any($1::bigint[]) or linked_memory_id = any($1::bigint[]))
         and not (memory_id = any($2::bigint[]) and linked_memory_id = any($2::bigint[]))
       limit 1`,
      [replaces, locked.map(({ id }) => id)],
    );
    if (unlockedLinks === 0) return locked;
    await client.query('rollback to savepoint before_memory_locks');
  }
}

async function readMemory(client: PoolClient, id: string): Promise<Memory> {
  const { rows } = await client.query(`select ${MEMORY_COLUMNS} from memories where id = $1`, [id]);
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
  action: 'created' | 'repeated' | 'replaced' | 'linked' | 'pin_suggested',
  now: Date,
  otherMemoryIds: string[] = [],
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `insert into memory_events (memory_id, action, other_memory_ids, at)
     values ($1, $2, $3, $4) returning id`,
    [memoryId, action, otherMemoryIds, now],
  );
  const [inserted] = rows;
  if (!inserted) throw new Error('The insert of an event returned no id');
  return inserted.id;
}

/** What a later undo and the page need to know of the save, which the memory itself does not say. */
async function addRecord(
  client: PoolClient,
  { memory, isRepeat, leftOut }: Saved,
  step: { eventId: string | null; replaced: LockedMemory[]; pinSuggestedBefore: Date | null },
  { chatId, replyId }: Origin,
  now: Date,
  { callId, pointId }: AskedBy,
): Promise<void> {
  const pinnedReplaced = step.replaced.filter(({ isPinned }) => isPinned);
  await client.query(
    `insert into memory_saves
       (chat_id, reply_id, call_id, memory_id, event_id, is_repeat, replaced_ids,
        pinned_replaced_ids, pin_suggested_before, left_out, created_at, point_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      chatId,
      replyId,
      callId,
      memory.id,
      step.eventId,
      isRepeat,
      step.replaced.map(({ id }) => id),
      pinnedReplaced.map(({ id }) => id),
      step.pinSuggestedBefore,
      leftOut,
      now,
      pointId,
    ],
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
export async function storeVectors(
  pool: Pool,
  embedder: Embedder,
  memory: Pick<Memory, 'id' | 'text' | 'searchWords'>,
): Promise<void> {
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
