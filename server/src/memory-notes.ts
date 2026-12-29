import type { Pool } from 'pg';
import { inTransaction } from './database.ts';
import type { Memory, MemoryKind, MemoryNotes, MemorySearch } from './memory.ts';
import { memoryLine, notesBlock } from './memory.ts';
import { type StrengthInput, strengthOf } from './memory-strength.ts';
import { estimatedTokens } from './memory-tokens.ts';
import { cleanMemoryText, contentWords } from './memory-words.ts';
import { errorKind } from './replies.ts';

// The wait for the meaning model and the time limit of the lookup's query together.
export const LOOKUP_WAIT_MILLISECONDS = 5_000;
/** For a whole transaction of the notes, from the wait for a connection on. */
export const NOTES_DATABASE_MILLISECONDS = 1_200;

const CORE_TOKENS = 1_000;
const MESSAGE_TOKENS = 600;
const MOST_FOR_A_MESSAGE = 8;

const GONE = 'No longer valid, do not use: ';
const CORE_HEADINGS: { heading: string; kinds: MemoryKind[] }[] = [
  { heading: 'Who', kinds: ['person'] },
  { heading: 'How to talk', kinds: ['preference'] },
  { heading: 'Now', kinds: ['project', 'plan', 'decision'] },
];
// Cleaning and estimating thousands of memories for a nearly full block would hold up the server.
const MOST_THAT_DO_NOT_FIT = 200;
// No line of a memory estimates lower, so nothing more is tried once less is left.
const SHORTEST_LINE_TOKENS = 20;
// The block is full or given up before it needs another one.
const MOST_FOR_THE_CORE = MOST_THAT_DO_NOT_FIT + CORE_TOKENS / SHORTEST_LINE_TOKENS;

const WORDS_THAT_SHOW_USE = 2;
const WORDS_THAT_RAISE = 3;

const MEMORY_COLUMNS = `
  id, text, kind, subjects, search_words as "searchWords", ends_on::text as "endsOn",
  is_pinned as "isPinned", pin_suggested_at as "pinSuggestedAt", use_count as "useCount",
  last_used_at as "lastUsedAt", created_at as "createdAt", replaced_at as "replacedAt",
  replaced_by as "replacedBy"`;

// The session may never have got what came with a reply that ended in one of these ways.
const DID_NOT_REACH = "('failed', 'interrupted', 'stopped')";

type Query = <Row>(sql: string, values: unknown[]) => Promise<Row[]>;

/** A line as it is given to the agent, with the memory it is for. */
type Note = { id: string; kind: MemoryKind; line: string };

type GoneMemory = {
  id: string;
  /** What took its place, which may be replaced itself. Null when nothing did. */
  replacementId: string | null;
};

/** Ends a transaction, which is then rolled back. */
class NotesTimeoutError extends Error {
  override name = 'NotesTimeoutError';
}

export function createMemoryNotes({
  pool,
  search,
}: {
  pool: Pool;
  search: Pick<MemorySearch, 'forMessage'>;
}): MemoryNotes {
  /**
   * By session, the gone memories its newest reply was told of. They are forgotten once that reply
   * is done. One that goes while the reply runs is not among them, so the next reply tells of it.
   */
  const toldGone = new Map<string, { replyId: string; ids: string[] }>();
  /**
   * By session, the replacements of gone memories that it may not hold yet. Beside the line of the
   * gone ones there may be no room for them, and they come first in the next message.
   */
  const owedReplacements = new Map<string, string[]>();
  /** The sessions without a core block, until a reply that was given one is done. */
  const owedCores = new Map<string, { givenWith?: string }>();
  /**
   * By session, the gone memories whose rows a compaction kept, until the session is told of them.
   * It lost their text, so one that is current again before that does not count as held.
   */
  const keptGone = new Map<string, string[]>();

  async function forgetRestored(sessionId: string): Promise<void> {
    const kept = keptGone.get(sessionId);
    if (kept === undefined) return;
    const restored = await inLimitedTransaction(pool, (query) =>
      query<{ id: string }>(
        `delete from session_memories where session_id = $1 and memory_id = any($2::bigint[])
           and exists (select from memories where id = memory_id and replaced_at is null)
         returning memory_id as id`,
        [sessionId, kept],
      ),
    );
    leaveKept(
      sessionId,
      restored.map(({ id }) => id),
    );
  }

  /** A row that is written for one of them later is a new one, and must not be taken for it. */
  function leaveKept(sessionId: string, ids: string[]): void {
    const left = keptGone.get(sessionId)?.filter((id) => !ids.includes(id)) ?? [];
    if (left.length > 0) keptGone.set(sessionId, left);
    else keptGone.delete(sessionId);
  }

  /** Empty when the lookup fails or is late. A late answer is dropped, and the log says so. */
  async function lookUp(message: Parameters<MemorySearch['forMessage']>[0]): Promise<Memory[]> {
    const waitEnded = Promise.withResolvers<Memory[]>();
    let isLate = false;
    const timer = setTimeout(() => {
      isLate = true;
      console.error('A reply goes on without matched memories (Timeout)');
      waitEnded.resolve([]);
    }, LOOKUP_WAIT_MILLISECONDS);

    async function readAnswer(): Promise<Memory[]> {
      try {
        // The lookup leaves out what the session holds, so this comes first.
        await forgetRestored(message.sessionId);
        const memories = await search.forMessage(message);
        if (isLate) console.error('A late lookup of memories was dropped (answer)');
        return memories;
      } catch (error) {
        const failure = isLate
          ? 'A late lookup of memories was dropped'
          : 'A reply goes on without matched memories';
        console.error(`${failure} (${errorKind(error)})`);
        return [];
      }
    }

    try {
      return await Promise.race([readAnswer(), waitEnded.promise]);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async forReply({ sessionId, replyId, isNewSession, text, now }) {
      if (isNewSession) owedCores.set(sessionId, {});
      if (text === undefined && !isNewSession) return '';
      const owedCore = owedCores.get(sessionId);
      // Outside the transaction, so that no connection is held while the meaning model works.
      const matched = text === undefined ? [] : await lookUp({ text, sessionId, now });

      const given = await inLimitedTransaction(pool, async (query) => {
        // A reply that was stopped during its lookup must take nothing from the one after it.
        if (!(await lockRunningReply(query, replyId))) return undefined;
        const heldIds = await readHeldIds(query, sessionId);
        const wholeCore = owedCore ? coreNotes(await readBestForCore(query, now)) : [];
        const core = wholeCore.filter(({ id }) => !heldIds.has(id));
        for (const { id } of core) heldIds.add(id);

        const gone = text === undefined ? [] : fittingGone(await readGone(query, sessionId));
        const goneIds = gone.map(({ id }) => id);
        const replacementIds = await readNewest(query, [
          ...(owedReplacements.get(sessionId) ?? []),
          ...gone.flatMap(({ replacementId }) => replacementId ?? []),
        ]);
        const wantedIds = [...replacementIds, ...matched.map(({ id }) => id)];
        const memories = withStrength(
          await readCurrentInOrder(
            query,
            wantedIds.filter((id) => !heldIds.has(id)),
          ),
          now,
        );
        const notes = fittingNotes(memories, tokensBeside(goneIds), MOST_FOR_A_MESSAGE);
        // Also those given now, since this reply may fail. One that the session holds is not owed.
        const owedIds = memories
          .filter(({ memory }) => replacementIds.includes(memory.id))
          .filter((ranked) => fittingNotes([ranked], tokensBeside([])).length === 1)
          .map(({ memory }) => memory.id);

        const givenIds = [...core, ...notes].map(({ id }) => id);
        await storeGiven(query, { sessionId, replyId }, givenIds);
        await storeToldGone(query, { sessionId, replyId }, goneIds);
        return { core, goneIds, notes, owedIds };
      });
      if (given === undefined) return '';

      const { core, goneIds, notes, owedIds } = given;
      if (owedCore) owedCore.givenWith = replyId;
      leaveKept(sessionId, [...goneIds, ...[...core, ...notes].map(({ id }) => id)]);
      if (owedIds.length > 0) owedReplacements.set(sessionId, owedIds);
      else owedReplacements.delete(sessionId);
      if (goneIds.length > 0) toldGone.set(sessionId, { replyId, ids: goneIds });
      else toldGone.delete(sessionId);
      const blocks: string[] = [];
      if (core.length > 0) blocks.push(coreBlock(core));
      if (goneIds.length + notes.length > 0) blocks.push(messageBlock(goneIds, notes));
      return blocks.join('\n\n');
    },

    async replyEnded({ chatId, replyId, sessionId }, now) {
      const told = toldGone.get(sessionId);
      const isDone = await inLimitedTransaction(pool, async (query) => {
        const reply = await readDoneReply(query, chatId, replyId);
        if (reply === undefined) return false;
        await countUses(query, sessionId, reply, now);
        if (told?.replyId !== replyId) return true;
        await query(
          `delete from session_memories
           where session_id = $1 and reply_id = $2 and memory_id = any($3::bigint[])`,
          [sessionId, replyId, told.ids],
        );
        return true;
      });
      // A compaction during the reply owes a new one.
      if (isDone && owedCores.get(sessionId)?.givenWith === replyId) owedCores.delete(sessionId);
      // The next reply may have been told meanwhile.
      if (told?.replyId === replyId && toldGone.get(sessionId) === told) {
        toldGone.delete(sessionId);
      }
    },

    async sessionCompacted(sessionId) {
      owedCores.set(sessionId, {});
      // The summary may repeat a gone memory, so its row stays until the session is told.
      const kept = await inLimitedTransaction(pool, (query) =>
        query<{ id: string }>(
          `with current as (select id from memories where replaced_at is null),
           emptied as (
             delete from session_memories
             where session_id = $1 and memory_id in (select id from current)
           )
           select memory_id as id from session_memories
           where session_id = $1 and memory_id not in (select id from current)`,
          [sessionId],
        ),
      );
      if (kept.length > 0) {
        keptGone.set(
          sessionId,
          kept.map(({ id }) => id),
        );
      } else keptGone.delete(sessionId);
    },

    async given({ sessionId, replyId }, memoryIds) {
      await inLimitedTransaction(pool, (query) =>
        storeGiven(query, { sessionId, replyId }, memoryIds),
      );
      leaveKept(sessionId, memoryIds);
    },
  };
}

/**
 * Every statement may take what is left of the limit. Postgres 16 has no time limit for a whole
 * transaction. What passes the limit is rolled back, so nothing is stored after the caller went on.
 */
async function inLimitedTransaction<Result>(
  pool: Pool,
  work: (query: Query) => Promise<Result>,
): Promise<Result> {
  const endsAt = performance.now() + NOTES_DATABASE_MILLISECONDS;
  function millisecondsLeft(): number {
    const left = Math.floor(endsAt - performance.now());
    // To Postgres 0 is no limit.
    if (left < 1) throw new NotesTimeoutError('The notes took too long');
    return left;
  }

  return inTransaction(pool, async (client) => {
    const result = await work(async (sql, values) => {
      const limit = String(millisecondsLeft());
      await client.query("select set_config('statement_timeout', $1, true)", [limit]);
      const { rows } = await client.query(sql, values);
      return rows;
    });
    // The work between the statements counts too.
    millisecondsLeft();
    return result;
  });
}

/** The lock keeps the reply from ending before what it is given is stored. */
async function lockRunningReply(query: Query, replyId: string): Promise<boolean> {
  const rows = await query(
    "select id from messages where id = $1 and status = 'running' for share",
    [replyId],
  );
  return rows.length === 1;
}

async function readHeldIds(query: Query, sessionId: string): Promise<Set<string>> {
  const rows = await query<{ id: string }>(
    `select memory_id as id from session_memories join messages on messages.id = reply_id
     where session_id = $1 and status not in ${DID_NOT_REACH}`,
    [sessionId],
  );
  return new Set(rows.map(({ id }) => id));
}

/** Pinned first, then by strength, and the newest first among equals. */
async function readBestForCore(query: Query, now: Date): Promise<Memory[]> {
  // Without their texts, since every current memory has a strength to compare.
  const newestFirst = await query<StrengthInput & { id: string }>(
    `select id, kind, ends_on::text as "endsOn", is_pinned as "isPinned", use_count as "useCount",
       last_used_at as "lastUsedAt", created_at as "createdAt"
     from memories where replaced_at is null order by id desc`,
    [],
  );
  const ranked = withStrength(newestFirst, now).sort(
    (one, other) =>
      Number(other.memory.isPinned) - Number(one.memory.isPinned) || other.strength - one.strength,
  );
  const best = ranked.slice(0, MOST_FOR_THE_CORE).map(({ memory }) => memory.id);
  return readCurrentInOrder(query, best);
}

/** Read again after the lookup, because a memory may have been deleted or replaced since. */
async function readCurrentInOrder(query: Query, ids: string[]): Promise<Memory[]> {
  if (ids.length === 0) return [];
  return query(
    `select ${MEMORY_COLUMNS} from memories
     where id = any($1::bigint[]) and replaced_at is null
     order by array_position($1::bigint[], id)`,
    [ids],
  );
}

/**
 * The memories the session was given that are deleted or replaced. Also those of a reply that
 * failed, since the session may hold that text all the same.
 */
async function readGone(query: Query, sessionId: string): Promise<GoneMemory[]> {
  return query(
    `select memory_id as id, replaced_by as "replacementId"
     from session_memories left join memories on id = memory_id
     where session_id = $1 and (id is null or replaced_at is not null)
     order by memory_id`,
    [sessionId],
  );
}

/** For each memory the current one at the end of its replacements, in the order of the ids. */
async function readNewest(query: Query, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await query<{ id: string }>(
    `with recursive steps as (
       select id as first_id, id, replaced_by, replaced_at
       from memories where id = any($1::bigint[])
       union
       select first_id, memories.id, memories.replaced_by, memories.replaced_at
       from steps join memories on memories.id = steps.replaced_by
     )
     select id from steps where replaced_at is null
     order by array_position($1::bigint[], first_id)`,
    [ids],
  );
  return rows.map(({ id }) => id);
}

/**
 * A memory whose earlier reply did not reach the session is stored for this one. By ascending id,
 * so that two tools that store the same ones at once cannot deadlock.
 */
async function storeGiven(
  query: Query,
  { sessionId, replyId }: { sessionId: string; replyId: string },
  memoryIds: string[],
): Promise<void> {
  if (memoryIds.length === 0) return;
  await query(
    `insert into session_memories (session_id, memory_id, reply_id)
     select $1, id, $2 from (select distinct unnest($3::bigint[]) as id order by id) as given
     on conflict (session_id, memory_id) do update set reply_id = excluded.reply_id
     where exists (
       select from messages
       where id = session_memories.reply_id and status in ${DID_NOT_REACH}
     )`,
    [sessionId, replyId, memoryIds],
  );
}

/** The rows now belong to the reply that tells of them, and only its end may remove them. */
async function storeToldGone(
  query: Query,
  { sessionId, replyId }: { sessionId: string; replyId: string },
  goneIds: string[],
): Promise<void> {
  if (goneIds.length === 0) return;
  await query(
    `update session_memories set reply_id = $2
     where session_id = $1 and memory_id = any($3::bigint[])`,
    [sessionId, replyId, goneIds],
  );
}

type DoneReply = {
  text: string;
  /** The owner's newest message before the reply. */
  ownerText: string;
  ownerMessageId: string;
  /** False when an earlier reply answered that message, as before an approved command. */
  isFirstAnswer: boolean;
};

async function readDoneReply(
  query: Query,
  chatId: string,
  replyId: string,
): Promise<DoneReply | undefined> {
  const [reply] = await query<DoneReply>(
    `select reply.text, owner.text as "ownerText", owner.id as "ownerMessageId",
       not exists (
         select from messages as earlier
         where earlier.chat_id = $1 and earlier.role = 'assistant'
           and earlier.id > owner.id and earlier.id < reply.id
       ) as "isFirstAnswer"
     from messages as reply
     cross join lateral (
       select id, text from messages
       where chat_id = $1 and role = 'user' and id < reply.id order by id desc limit 1
     ) as owner
     where reply.id = $2 and reply.chat_id = $1 and reply.status = 'done'`,
    [chatId, replyId],
  );
  return reply;
}

/**
 * Being given is no use. A memory counts when the reply says words of it that the owner did not
 * just say, and when the owner brings it up again.
 */
async function countUses(
  query: Query,
  sessionId: string,
  { text, ownerText, ownerMessageId, isFirstAnswer }: DoneReply,
  now: Date,
): Promise<void> {
  const replyWords = contentWords(text);
  const ownerWords = contentWords(ownerText);
  // A memory that comes from this message is left out: its save counted that, and a reply that
  // confirms the save is no use yet.
  const held = await query<{ id: string; text: string }>(
    `select memories.id, memories.text from session_memories
       join messages on messages.id = reply_id
       join memories on memories.id = memory_id
     where session_id = $1 and status not in ${DID_NOT_REACH} and replaced_at is null
       and not exists (
         select from memory_sources where memory_id = memories.id and message_id = $2
       )`,
    [sessionId, ownerMessageId],
  );

  const usedIds: string[] = [];
  const counts: number[] = [];
  for (const memory of held) {
    const words = contentWords(memory.text);
    const ownWords = [...words].filter((word) => replyWords.has(word) && !ownerWords.has(word));
    const raisedWords = [...words].filter((word) => ownerWords.has(word));
    const isUsed = holdsEnough(ownWords.length, WORDS_THAT_SHOW_USE, words.size);
    const isRaised = isFirstAnswer && holdsEnough(raisedWords.length, WORDS_THAT_RAISE, words.size);
    if (!isUsed && !isRaised) continue;
    usedIds.push(memory.id);
    counts.push(Number(isUsed) + Number(isRaised));
  }
  if (usedIds.length === 0) return;
  // Locked by ascending id, as a save and the delete of a chat lock them.
  await query(
    `with locked as materialized (
       select id from memories where id = any($1::bigint[]) order by id for no key update
     )
     update memories set use_count = use_count + used.count, last_used_at = $3
     from locked join unnest($1::bigint[], $2::int[]) as used (id, count) using (id)
     where memories.id = locked.id`,
    [usedIds, counts, now],
  );
}

/** A text with fewer words than asked for needs all of them, and one without any never counts. */
function holdsEnough(sharedWords: number, askedFor: number, wordsOfText: number): boolean {
  return sharedWords > 0 && sharedWords >= Math.min(askedFor, wordsOfText);
}

type Ranked<Row> = { memory: Row; strength: number };

/** A row that cannot be read is left out, so that it does not take the others along. */
function withStrength<Row extends StrengthInput & { id: string }>(
  memories: Row[],
  now: Date,
): Ranked<Row>[] {
  const ranked: Ranked<Row>[] = [];
  for (const memory of memories) {
    try {
      ranked.push({ memory, strength: strengthOf(memory, now) });
    } catch (error) {
      console.error(`Memory ${memory.id} was left out, it cannot be read (${errorKind(error)})`);
    }
  }
  return ranked;
}

function coreNotes(bestFirst: Memory[]): Note[] {
  const headings = CORE_HEADINGS.map(({ heading }) => heading);
  const frame = `${notesBlock(headings, { isCore: true })}\n`;
  const memories = bestFirst.map((memory) => ({ memory }));
  return fittingNotes(memories, CORE_TOKENS - estimatedTokens(frame));
}

/** Only as many are made into lines as it takes to fill the block. */
function fittingNotes(
  memories: { memory: Memory }[],
  tokens: number,
  most = Number.POSITIVE_INFINITY,
): Note[] {
  const notes: Note[] = [];
  let tokensLeft = tokens;
  let passedOver = 0;
  for (const { memory } of memories) {
    if (tokensLeft < SHORTEST_LINE_TOKENS || notes.length === most) break;
    if (passedOver === MOST_THAT_DO_NOT_FIT) break;
    // A row that was once a fact was not cleaned when it was stored, and can be too long for a note.
    const text = cleanMemoryText(memory.text);
    if (typeof text !== 'string') {
      passedOver += 1;
      continue;
    }
    const line = memoryLine({ ...memory, text });
    const lineTokens = estimatedTokens(`${line}\n`);
    if (lineTokens > tokensLeft) {
      passedOver += 1;
      continue;
    }
    tokensLeft -= lineTokens;
    notes.push({ id: memory.id, kind: memory.kind, line });
  }
  return notes;
}

function tokensBeside(goneIds: string[]): number {
  return MESSAGE_TOKENS - estimatedTokens(`${messageBlock(goneIds, [])}\n`);
}

/** The first ones that fit. The others wait for the next message. */
function fittingGone(gone: GoneMemory[]): GoneMemory[] {
  const fitting: GoneMemory[] = [];
  for (const memory of gone) {
    const ids = [...fitting, memory].map(({ id }) => id);
    if (tokensBeside(ids) < 0) break;
    fitting.push(memory);
  }
  return fitting;
}

function coreBlock(notes: Note[]): string {
  const lines: string[] = [];
  for (const { heading, kinds } of CORE_HEADINGS) {
    const ofHeading = notes.filter(({ kind }) => kinds.includes(kind));
    if (ofHeading.length > 0) lines.push(heading, ...ofHeading.map(({ line }) => line));
  }
  return notesBlock(lines, { isCore: true });
}

function messageBlock(goneIds: string[], notes: Note[]): string {
  const lines = notes.map(({ line }) => line);
  if (goneIds.length > 0) lines.unshift(GONE + goneIds.map((id) => `m${id}`).join(', '));
  return notesBlock(lines);
}
