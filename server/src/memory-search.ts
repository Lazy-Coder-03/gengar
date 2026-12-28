import type { Pool, PoolClient } from 'pg';
import { inTransaction } from './database.ts';
import type { Embedder, Memory, MemoryKind, MemorySearch } from './memory.ts';
import { memoryLine } from './memory.ts';
import type { MatchLimits } from './memory-match-limits.ts';
import { strengthOf } from './memory-strength.ts';
import { withinTokens } from './memory-tokens.ts';
import { cleanMemoryText, contentWords } from './memory-words.ts';
import { errorKind } from './replies.ts';

const FEWEST_WORDS_TO_LOOK_UP = 2;
const FEWEST_SHARED_WORDS_WITHOUT_MEANING = 2;
const CANDIDATES_FROM_EACH = 20;
// The matches must stand out from the crowd, and the tenth closest memory stands for the crowd.
const PLACE_IN_THE_CROWD = 10;

const MOST_FOR_A_MESSAGE = 8;
const MOST_FOR_THE_AGENT = 20;
const MOST_CLOSEST = 3;
const NOTES_TOKENS = 600;
// What the block of notes needs around its lines.
const NOTES_FRAME_TOKENS = 80;

// The meaning model takes 2,000 characters. A long message is mostly something pasted, with the
// words of the owner before or after it.
const CHARACTERS_FROM_EACH_END = 999;
// Every word of the memories is compared with these, which takes time for each word and character.
const MOST_WORDS = 24;
const MOST_WORD_CHARACTERS = 120;
// Longer ones are addresses, ids and the like.
const LONGEST_WORD = 20;
// A stored word over twice as long shares less than half with any of them.
const LONGEST_LIKE_WORD = 2 * LONGEST_WORD;

// The caller waits 5 seconds in all, and the meaning model may take 3 of them.
const QUERY_LIMIT_MILLISECONDS = 1_500;
// How many of the closest rows the index looks at, the most that it can. A row that the session holds,
// and one that was replaced since the last vacuum, is passed over only afterwards.
const INDEX_ROWS = 1_000;
const VECTOR_NUMBERS = 384;

const SUBJECT_CHARACTERS = 60;
// The subjects used most, each of which is compared with the words.
const MOST_SUBJECTS = 5_000;
// Stored words with signs in them, such as addresses and paths, take a comparison with each word.
const MOST_WORDS_WITH_SIGNS = 1_000;
// Stands for a shared subject among the shared words. No word is empty.
const WHOLE_SUBJECT = '';

type Filters = { kind?: MemoryKind; subject?: string; since?: Date; until?: Date };

type Lookup = {
  words: string[];
  /** Undefined when the meaning model gave no answer. */
  vector: number[] | undefined;
  /** The memories that the session holds, which are left out. */
  heldIds: string[];
  filters: Filters;
  /** The least likeness at which two spellings count as one word. */
  wordLikeness: number;
};

type Candidate = {
  memory: Memory;
  /** Closeness in meaning, at most 1. Null when the memory or the text has no vector. */
  meaning: number | null;
  sharedWords: number;
  sharesSubject: boolean;
  /** From 0 to 1, where 1 is every word looked up in the same spelling. */
  wordShare: number;
};

export function createMemorySearch(
  pool: Pool,
  embedder: Embedder,
  limits: MatchLimits,
): MemorySearch {
  // Postgres computes a likeness with half the digits, so the limit is rounded in the same way.
  const wordLikeness = Math.fround(limits.wordLikeness);

  /** No connection is held while the meaning model works. */
  async function lookUp(
    text: string,
    as: 'query' | 'passage',
    narrowedBy: { sessionId?: string; filters?: Filters } = {},
  ): Promise<Candidate[]> {
    const allWords = wordsOf(text);
    const vectors = text.trim() === '' ? undefined : await embedder.embed([text], as);
    const vector = usableVector(vectors?.[0]);
    if (allWords.length === 0 && vector === undefined) return [];
    return inTransaction(pool, async (client) => {
      await setLimits(client);
      const words = await wordsToCompare(client, allWords);
      const heldIds = await memoriesHeldBy(client, narrowedBy.sessionId);
      return readCandidates(client, {
        words,
        vector,
        heldIds,
        filters: narrowedBy.filters ?? {},
        wordLikeness,
      });
    });
  }

  return {
    async forMessage({ text, sessionId, now }) {
      const ends = bothEnds(text);
      if (contentWords(ends).size < FEWEST_WORDS_TO_LOOK_UP) return [];
      const candidates = await lookUp(ends, 'query', { sessionId });
      const matches = matching(candidates, limits);
      return fittingNotes(strongestFirst(matches, limits.strengthWeight, now));
    },

    async search({ query, limit, ...filters }) {
      const cleanedFilters = withCleanSubject(filters);
      if (cleanedFilters === undefined) return [];
      const candidates = await lookUp(bothEnds(query), 'query', { filters: cleanedFilters });
      // The agent may ask for a name, which says little to the meaning model, so shared words
      // count beside the meaning.
      return bestFirst(candidates, ({ meaning, wordShare }) => (meaning ?? 0) + wordShare)
        .slice(0, Math.max(0, Math.min(limit, MOST_FOR_THE_AGENT)))
        .map(({ memory }) => memory);
    },

    async closestTo(text) {
      const candidates = await lookUp(bothEnds(text), 'passage');
      return bestFirst(candidates, closeness)
        .slice(0, MOST_CLOSEST)
        .map(({ memory }) => memory);
    },
  };
}

/**
 * The subject is cleaned as the stored ones were, and undefined is returned when nothing is left of
 * it. That also bounds the marks in a row, since Postgres takes very long to put many in order and
 * heeds no time limit while it does.
 */
function withCleanSubject(filters: Filters): Filters | undefined {
  if (filters.subject === undefined) return filters;
  const subject = cleanMemoryText(filters.subject, { characters: SUBJECT_CHARACTERS });
  if (typeof subject !== 'string') return undefined;
  return { ...filters, subject };
}

function bothEnds(text: string): string {
  if (text.length <= 2 * CHARACTERS_FROM_EACH_END) return text;
  return `${text.slice(0, CHARACTERS_FROM_EACH_END)}\n${text.slice(-CHARACTERS_FROM_EACH_END)}`;
}

function wordsOf(text: string): string[] {
  return [...contentWords(text)].filter((word) => word.length <= LONGEST_WORD);
}

function areFewEnough(words: string[]): boolean {
  return words.length <= MOST_WORDS && words.join('').length <= MOST_WORD_CHARACTERS;
}

/**
 * The words of a long message that say most: by turns two that fewest memories have and one that no
 * memory has in this spelling. Among equals the ones at the start and the end of the message win.
 */
function wordsThatSayMost(words: string[], memoriesWith: Map<string, number>): string[] {
  const known = fromBothEnds(words.filter((word) => memoriesWith.has(word)));
  known.sort((one, other) => (memoriesWith.get(one) ?? 0) - (memoriesWith.get(other) ?? 0));
  const unknown = fromBothEnds(words.filter((word) => !memoriesWith.has(word)));

  const chosen = new Set<string>();
  let charactersLeft = MOST_WORD_CHARACTERS;
  for (let turn = 0; turn < words.length && chosen.size < MOST_WORDS; turn += 1) {
    for (const word of [known[2 * turn], known[2 * turn + 1], unknown[turn]]) {
      if (word === undefined || chosen.size === MOST_WORDS) continue;
      if (word.length > charactersLeft) continue;
      charactersLeft -= word.length;
      chosen.add(word);
    }
  }
  // In the order of the message, so that a subject of several words is still found in it.
  return words.filter((word) => chosen.has(word));
}

/** The first, the last, the second, the last but one and so on. */
function fromBothEnds(words: string[]): string[] {
  const left = [...words];
  const ordered: string[] = [];
  while (left.length > 0) {
    const next = ordered.length % 2 === 0 ? left.shift() : left.pop();
    if (next !== undefined) ordered.push(next);
  }
  return ordered;
}

/** Undefined for what Postgres would refuse, and for zeros, which are close to nothing. */
function usableVector(vector: number[] | undefined): number[] | undefined {
  if (!Array.isArray(vector) || vector.length !== VECTOR_NUMBERS) return undefined;
  // Postgres keeps half the digits of a number, and one such as 1e300 is too large for that.
  const isUsable = vector.every(
    (number) => typeof number === 'number' && Number.isFinite(Math.fround(number)),
  );
  if (!isUsable || vector.every((number) => Math.fround(number) === 0)) return undefined;
  return vector;
}

/** Closeness in meaning, or by words for a candidate that cannot be compared by meaning. */
function closeness({ meaning, wordShare }: Candidate): number {
  return meaning ?? wordShare;
}

function matching(candidates: Candidate[], limits: MatchLimits): Candidate[] {
  const meanings = candidates
    .map(({ meaning }) => meaning)
    .filter((meaning) => meaning !== null)
    .sort((one, other) => other - one);
  // With fewer memories there is no crowd to stand out from.
  const crowd = meanings[PLACE_IN_THE_CROWD - 1] ?? Number.NEGATIVE_INFINITY;

  return candidates.filter(({ meaning, sharedWords, sharesSubject }) => {
    if (meaning === null) {
      return sharesSubject || sharedWords >= FEWEST_SHARED_WORDS_WITHOUT_MEANING;
    }
    if (sharesSubject || sharedWords > 0) return meaning >= limits.meaningWithWord;
    return meaning >= limits.meaningAlone && meaning - crowd >= limits.meaningGap;
  });
}

function strongestFirst(matches: Candidate[], strengthWeight: number, now: Date): Memory[] {
  const ranked: { memory: Memory; rank: number }[] = [];
  for (const match of matches) {
    try {
      const strength = strengthOf(match.memory, now);
      ranked.push({ memory: match.memory, rank: closeness(match) + strengthWeight * strength });
    } catch (error) {
      // One bad row must not take the others along.
      const { id } = match.memory;
      console.error(`Memory ${id} was left out, it cannot be ranked (${errorKind(error)})`);
    }
  }
  return ranked.sort((one, other) => other.rank - one.rank).map(({ memory }) => memory);
}

function bestFirst(candidates: Candidate[], score: (candidate: Candidate) => number): Candidate[] {
  return candidates.toSorted((one, other) => score(other) - score(one));
}

function fittingNotes(memories: Memory[]): Memory[] {
  const lines = memories.map(memoryLine);
  const fitting = new Set(withinTokens(lines, NOTES_TOKENS - NOTES_FRAME_TOKENS, ''));
  return memories.filter((memory) => fitting.has(memoryLine(memory))).slice(0, MOST_FOR_A_MESSAGE);
}

/** A reply that failed or was interrupted may not have reached the session with its notes. */
async function memoriesHeldBy(client: PoolClient, sessionId?: string): Promise<string[]> {
  if (sessionId === undefined) return [];
  const { rows } = await client.query(
    `select memory_id from session_memories join messages on messages.id = reply_id
     where session_id = $1 and status not in ('failed', 'interrupted')`,
    [sessionId],
  );
  return rows.map((row) => row.memory_id);
}

const LIKENESS = 'public.strict_word_similarity';
const DISTANCE = 'operator(public.<=>)';

// The rows a lookup may give. A filter that is not asked for is null. The numbers here and in the
// parts below are places in the values that `readCandidates` hands over.
const IS_ALLOWED = `memories.replaced_at is null
  and memories.id <> all($1::bigint[])
  and ($2::text is null or memories.kind = $2)
  and ($3::timestamptz is null or memories.created_at >= $3)
  and ($4::timestamptz is null or memories.created_at <= $4)
  and ($5::text is null or exists (
    select from unnest(memories.subjects) as subject
    where lower(${asCompared('subject')}) = lower(${asCompared('$5')})
  ))`;

/** The text as `contentWords` has it: one form for each character, and no joiners. */
function asCompared(text: string): string {
  return `translate(normalize(${text}, nfkc), U&'\\200C\\200D', '')`;
}

// Each word of the current memories with the number of them that have it.
const STORED_WORDS = "ts_stat('select searchable_words from memories where replaced_at is null')";
// The signs of ASCII, as in a path or an address.
const HOLDS_A_SIGN = "~ '[!-/:-@[-`{-~]'";

// The virama and the nukta of Devanagari and Bengali script. Postgres takes them for no letters, so to
// the likeness a word with one is several words. It takes every vowel sign for a letter.
const HOLDS_A_PARTING_MARK = "~ '[\u094d\u093c\u09cd\u09bc]'";

async function countMemoriesWith(
  client: PoolClient,
  words: string[],
): Promise<Map<string, number>> {
  const { rows } = await client.query<{ word: string; memories: number }>(
    `select ${asCompared('word')} as word, sum(ndoc)::int as memories from ${STORED_WORDS}
     where ${asCompared('word')} = any($1::text[]) group by 1`,
    [words],
  );
  return new Map(rows.map(({ word, memories }) => [word, memories]));
}

async function wordsToCompare(client: PoolClient, words: string[]): Promise<string[]> {
  if (areFewEnough(words)) return words;
  const memoriesWith = await countMemoriesWith(client, words);
  return wordsThatSayMost(words, memoriesWith);
}

/** A search for one word of the index, whatever signs it holds. */
function asQuery(storedWord: string): string {
  return `('''' || replace(replace(${storedWord}, '\\', '\\\\'), '''', '''''') || '''')::tsquery`;
}

/** The index gives the nearest rows before any filter, so behind a filter it could miss some. */
function nearest(vectorColumn: string, isFiltered: boolean): string {
  const distance = `${vectorColumn} ${DISTANCE} $6::public.vector`;
  if (isFiltered) {
    // With `offset 0` every allowed row is compared, whatever the index would give.
    return `select id from (
      select id, ${distance} as distance from allowed join memories using (id)
      where $6::public.vector is not null and ${vectorColumn} is not null offset 0
    ) as compared order by distance limit ${CANDIDATES_FROM_EACH}`;
  }
  return `select id from memories
    where $6::public.vector is not null and ${vectorColumn} is not null and ${IS_ALLOWED}
    order by ${distance} limit ${CANDIDATES_FROM_EACH}`;
}

async function setLimits(client: PoolClient): Promise<void> {
  // Postgres cannot tell how many memories have a word like another. Left to itself it reads all of
  // them once for each word or match, and it compiles the query for a second first.
  await client.query(
    `select set_config('statement_timeout', $1, true),
       set_config('enable_seqscan', 'off', true),
       set_config('enable_nestloop', 'off', true),
       set_config('jit', 'off', true),
       set_config('hnsw.ef_search', $2, true)`,
    [String(QUERY_LIMIT_MILLISECONDS), String(INDEX_ROWS)],
  );
}

async function readCandidates(
  client: PoolClient,
  { words, vector, heldIds, filters, wordLikeness }: Lookup,
): Promise<Candidate[]> {
  const isFiltered = Object.values(filters).some((filter) => filter !== undefined);
  const { rows } = await client.query(
    `with allowed as materialized (
       select id, text_vector is null and words_vector is null as has_no_vector
       from memories where ${IS_ALLOWED}
     ),
     stored as materialized (
       select word, ${asCompared('word')} as compared, ndoc from ${STORED_WORDS}
     ),
     -- Each word of the memories is compared once, however many of them have it. One look at all the
     -- words of the message together leaves few to compare with each. It would miss a stored word
     -- that holds several, such as a path, or that Postgres takes for several.
     alike as materialized (
       select words.word, near.word as stored_word
       from (
         select word, compared from stored
         where length(compared) <= ${LONGEST_LIKE_WORD} and compared ~ $10
           and (${LIKENESS}(compared, $8) >= $9::real or compared ${HOLDS_A_PARTING_MARK})
         union
         (select word, compared from stored where word ${HOLDS_A_SIGN}
          order by ndoc desc limit ${MOST_WORDS_WITH_SIGNS})
       ) as near
         join unnest($7::text[]) as words (word)
           on ${LIKENESS}(words.word, near.compared) >= $9::real
     ),
     like_subjects as (
       select subject from (
         select unnest(subjects) as subject from memories where replaced_at is null
         group by subject order by count(*) desc limit ${MOST_SUBJECTS}
       ) as subjects
       where ${LIKENESS}(${asCompared('subject')}, $8) >= $9::real
     ),
     shared as (
       select word, id from alike join memories on searchable_words @@ ${asQuery('stored_word')}
       union
       select '${WHOLE_SUBJECT}', id from like_subjects
         join memories on subjects @> array[subject]
     ),
     weighed as (
       select word, id, has_no_vector, 1.0 / count(*) over (partition by word) as rarity
       from shared join allowed using (id)
     ),
     candidates as (
       (${nearest('text_vector', isFiltered)})
       union
       (${nearest('words_vector', isFiltered)})
       union
       -- Without a vector only these can match, so they come first. A word that stands in few
       -- memories, such as a name, says more than one that stands in many.
       (select id from weighed group by id, has_no_vector
        order by
          ((has_no_vector or $6::public.vector is null)
            and (count(*) >= ${FEWEST_SHARED_WORDS_WITHOUT_MEANING}
              or bool_or(word = '${WHOLE_SUBJECT}'))) desc,
          sum(rarity) desc, id desc
        limit ${CANDIDATES_FROM_EACH})
     )
     select id, text, kind, subjects, search_words as "searchWords", ends_on::text as "endsOn",
       is_pinned as "isPinned", pin_suggested_at as "pinSuggestedAt", use_count as "useCount",
       last_used_at as "lastUsedAt", created_at as "createdAt", replaced_at as "replacedAt",
       replaced_by as "replacedBy",
       -- A vector of zeros is at no distance from anything, which is the same as no vector.
       greatest(
         nullif(1 - (text_vector ${DISTANCE} $6::public.vector), 'NaN'),
         nullif(1 - (words_vector ${DISTANCE} $6::public.vector), 'NaN')
       ) as meaning,
       "sharedWords", "sharedLikeness",
       exists (
         select from unnest(subjects) as subject
         where ${LIKENESS}(${asCompared('subject')}, $8) >= $9::real
       ) as "sharesSubject"
     from candidates join memories using (id)
     cross join lateral (
       -- With "offset 0" the text is brought into one form once, and not again for each word.
       select ${asCompared("text || ' ' || array_to_string(subjects, ' ') || ' ' || search_words")}
         as all_words offset 0
     ) as compared
     cross join lateral (
       select count(*)::int as "sharedWords", coalesce(sum(likeness), 0) as "sharedLikeness"
       from unnest($7::text[]) as word
         cross join lateral (select ${LIKENESS}(word, all_words) as likeness offset 0) as measured
       where likeness >= $9::real
     ) as shared_words
     order by id`,
    [
      heldIds,
      filters.kind,
      filters.since,
      filters.until,
      filters.subject,
      vector && JSON.stringify(vector),
      words,
      words.join(' '),
      wordLikeness,
      // A word with none of these letters, such as one of another script, is like no word here.
      `[ ${words.join('')}]`,
    ],
  );
  return rows
    .map(({ meaning, sharedWords, sharedLikeness, sharesSubject, ...memory }) => ({
      memory,
      meaning,
      sharedWords,
      sharesSubject,
      wordShare: words.length === 0 ? 0 : sharedLikeness / words.length,
    }))
    .filter(({ meaning, sharedWords, sharesSubject }) => {
      return meaning !== null || sharedWords > 0 || sharesSubject;
    });
}
