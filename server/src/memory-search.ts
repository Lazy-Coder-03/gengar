import type { Pool, PoolClient } from 'pg';
import { inTransaction } from './database.ts';
import type { Embedder, Memory, MemoryKind, MemorySearch } from './memory.ts';
import { isUsableVector, memoryLine } from './memory.ts';
import type { MatchLimits } from './memory-match-limits.ts';
import { strengthOf } from './memory-strength.ts';
import { withinTokens } from './memory-tokens.ts';
import { cleanMemoryText, contentWords } from './memory-words.ts';
import { errorKind } from './replies.ts';

const FEWEST_WORDS_TO_LOOK_UP = 2;
// "Where are the scissors?" asks for something with one content word, which "thanks!" does not.
const FEWEST_WORDS_WITH_ONE_THAT_COUNTS = 3;
const FEWEST_WORDS_THAT_MATCH_ALONE = 2;
const CANDIDATES_FROM_EACH = 20;
// The matches must stand out from the crowd, and the tenth closest memory stands for the crowd.
const PLACE_IN_THE_CROWD = 10;

const MOST_FOR_A_MESSAGE = 8;
const MOST_FOR_THE_AGENT = 20;
// Asked for right after a save, when the memory just saved is one of them. So three others remain.
const MOST_CLOSEST = 4;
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

// For each statement of a lookup. The notes wait 5,000 ms for one: the 3,500 that the meaning model may
// take, and these.
export const QUERY_LIMIT_MILLISECONDS = 1_500;
// How many of the closest rows the index looks at, the most that it can. A row that the session holds,
// and one that was replaced since the last vacuum, is passed over only afterwards.
const INDEX_ROWS = 1_000;

const SUBJECT_CHARACTERS = 60;
// The subjects used most, each of which is compared with the words.
const MOST_SUBJECTS = 5_000;
// Stored words with signs in them, such as addresses and paths, take a comparison with each word.
const MOST_WORDS_WITH_SIGNS = 1_000;
// Stands for a shared subject among the shared words. No word is empty.
const WHOLE_SUBJECT = '';

type Filters = { kind?: MemoryKind; subject?: string; since?: Date; until?: Date };

type NarrowedBy = { sessionId?: string; filters?: Filters };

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

export type Candidate = {
  memory: Memory;
  /** Closeness in meaning, at most 1. Null when the memory or the text has no vector. */
  meaning: number | null;
  sharedWords: number;
  /** The rarity of a subject that stands in the text, 0 when none does. */
  subjectRarity: number;
  /** How many words were looked up. As for the shared ones, those that are like each other are one. */
  wordCount: number;
  /** From 0 to 1, where 1 is every word looked up in the same spelling. */
  wordShare: number;
  /** The sum over the shared words, where each counts more the fewer memories hold it. */
  wordWeight: number;
};

export function createMemorySearch(
  pool: Pool,
  embedder: Embedder,
  limits: MatchLimits,
): MemorySearch {
  const lookUp = (text: string, as: 'query' | 'passage', narrowedBy?: NarrowedBy) =>
    candidatesFor(pool, embedder, limits, text, as, narrowedBy);

  return {
    async forMessage({ text, sessionId, now }) {
      const candidates = await candidatesForMessage(pool, embedder, limits, { text, sessionId });
      return notesFrom(candidates, limits, now);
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

/** The memories that a message is compared with, whether they match or not. */
export async function candidatesForMessage(
  pool: Pool,
  embedder: Embedder,
  limits: MatchLimits,
  { text, sessionId }: { text: string; sessionId: string },
): Promise<Candidate[]> {
  const ends = bothEnds(text);
  if (!saysEnough(ends)) return [];
  return candidatesFor(pool, embedder, limits, ends, 'query', { sessionId });
}

function saysEnough(text: string): boolean {
  const { size } = contentWords(text);
  if (size !== 1) return size >= FEWEST_WORDS_TO_LOOK_UP;
  const words = text.match(/[\p{L}\p{M}\p{N}'’]+/gu) ?? [];
  return words.length >= FEWEST_WORDS_WITH_ONE_THAT_COUNTS;
}

async function candidatesFor(
  pool: Pool,
  embedder: Embedder,
  limits: MatchLimits,
  text: string,
  as: 'query' | 'passage',
  narrowedBy: NarrowedBy = {},
): Promise<Candidate[]> {
  // Postgres computes a likeness with half the digits, so the limit is rounded in the same way.
  const wordLikeness = Math.fround(limits.wordLikeness);
  const allWords = wordsOf(text);
  const vectors = text.trim() === '' ? undefined : await embedder.embed([text], as);
  const answered = vectors?.[0];
  const vector = isUsableVector(answered) ? answered : undefined;
  if (allWords.length === 0 && vector === undefined) return [];
  return inTransaction(pool, async (client) => {
    await setLimits(client);
    const words = await wordsToCompare(client, allWords);
    const heldIds = await memoriesHeldBy(client, narrowedBy.sessionId);
    const filters = narrowedBy.filters ?? {};
    return readCandidates(client, { words, vector, heldIds, filters, wordLikeness });
  });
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

/** Closeness in meaning, or by words for a candidate that cannot be compared by meaning. */
function closeness({ meaning, wordShare }: Candidate): number {
  return meaning ?? wordShare;
}

/** From the closest on, of the candidates that can be compared by meaning. */
function meaningsOf(candidates: Candidate[]): number[] {
  const meanings = candidates.map(({ meaning }) => meaning).filter((meaning) => meaning !== null);
  return meanings.sort((one, other) => other - one);
}

/** The memories to give with a message, the strongest match first. */
export function notesFrom(candidates: Candidate[], limits: MatchLimits, now: Date): Memory[] {
  const matches = matching(candidates, limits);
  return fittingNotes(strongestFirst(candidates, matches, limits, now));
}

export function matching(candidates: Candidate[], limits: MatchLimits): Candidate[] {
  const meanings = meaningsOf(candidates);
  // With fewer memories there is no crowd to stand out from.
  const crowd = meanings[PLACE_IN_THE_CROWD - 1] ?? Number.NEGATIVE_INFINITY;

  return candidates.filter((candidate) => {
    const { meaning, sharedWords, subjectRarity, wordWeight } = candidate;
    // Enough without the meaning model, so its answer must not turn such a memory away.
    if (matchesByWords(candidate, limits)) return true;
    // Without a closeness nothing tells whether the subject or an ordinary word like it is meant.
    if (meaning === null) return subjectRarity >= limits.subjectRarity;
    // The closest of all is meant, whether it shares a word or not.
    if (meaning >= limits.meaningAlone && meaning - crowd >= limits.meaningGap) return true;
    const score = meaning + limits.rareWordWeight * wordWeight;
    if (subjectRarity > 0) return score >= limits.subjectMatchScore;
    return sharedWords > 0 && score >= limits.matchScore;
  });
}

function matchesByWords(candidate: Candidate, limits: MatchLimits): boolean {
  const { sharedWords, wordWeight, wordCount } = candidate;
  // Of the many words of a long message two common ones meet in some memory by chance.
  if (sharedWords < FEWEST_WORDS_THAT_MATCH_ALONE) return false;
  return wordWeight >= Math.min(limits.enoughWordWeight, limits.weightForEachWord * wordCount);
}

function strongestFirst(
  candidates: Candidate[],
  matches: Candidate[],
  limits: MatchLimits,
  now: Date,
): Memory[] {
  const meanings = meaningsOf(candidates);
  // Stands for the closeness of a memory without a vector, so that all are put in order on one scale.
  const usualMeaning = meanings[PLACE_IN_THE_CROWD - 1] ?? meanings.at(-1);
  // By words alone their weight is the scale, so that the strength only decides between equals.
  const factor = usualMeaning === undefined ? 1 : limits.rareWordWeight;
  const ranked: { memory: Memory; rank: number }[] = [];
  for (const match of matches) {
    try {
      const strength = strengthOf(match.memory, now);
      const score = (match.meaning ?? usualMeaning ?? 0) + factor * match.wordWeight;
      const rank = score + limits.strengthWeight * strength;
      ranked.push({ memory: match.memory, rank });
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

/** A reply that failed, was stopped or interrupted may not have reached the session with its notes. */
async function memoriesHeldBy(client: PoolClient, sessionId?: string): Promise<string[]> {
  if (sessionId === undefined) return [];
  const { rows } = await client.query(
    `select memory_id from session_memories join messages on messages.id = reply_id
     where session_id = $1 and status not in ('failed', 'stopped', 'interrupted')`,
    [sessionId],
  );
  return rows.map((row) => row.memory_id);
}

const LIKENESS = 'public.strict_word_similarity';
const DISTANCE = 'operator(public.<=>)';

// The current memories that a lookup may give. A filter that is not asked for is null. The numbers
// here and in the parts below are places in the values that `readCandidates` hands over.
const IS_ALLOWED = `memories.id <> all($1::bigint[])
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
      select id, ${distance} as distance from current_ones join memories using (id)
      where is_allowed and $6::public.vector is not null and ${vectorColumn} is not null offset 0
    ) as compared order by distance limit ${CANDIDATES_FROM_EACH}`;
  }
  return `select id from memories
    where $6::public.vector is not null and ${vectorColumn} is not null
      and replaced_at is null and ${IS_ALLOWED}
    order by ${distance} limit ${CANDIDATES_FROM_EACH}`;
}

/** 1 for a word that one of the current memories holds, and almost 0 for one that all of many do. */
function rarityOf(holders: string): string {
  const memories = '(select count(*) from current_ones)';
  return `ln(1 + ${memories}::float / ${holders}) / ln(1 + ${memories})`;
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
    `with recursive current_ones as materialized (
       select id, ${IS_ALLOWED} as is_allowed from memories where replaced_at is null
     ),
     stored as materialized (
       select word, ${asCompared('word')} as compared, ndoc from ${STORED_WORDS}
     ),
     -- Each word of the memories is compared once, however many of them have it. One look at all the
     -- words of the message together leaves few to compare with each. It would miss a stored word
     -- that holds several, such as a path, or that Postgres takes for several.
     alike as materialized (
       select words.word, near.word as stored_word,
         ${LIKENESS}(words.word, near.compared) as likeness,
         -- Not so for a stored word that holds several, such as an address.
         ${LIKENESS}(near.compared, words.word) >= $9::real as is_like_all_of_it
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
     -- Two forms of one word, such as a plural, say no more than one of them. All words of the message
     -- that are like each other, or like one stored word, get the same name here.
     looked_up as (select word from unnest($7::text[]) as words (word)),
     links as (
       select one.word, other.word as same from alike as one join alike as other using (stored_word)
         where one.is_like_all_of_it and other.is_like_all_of_it
       union
       select one.word, other.word from looked_up as one join looked_up as other
         on greatest(${LIKENESS}(one.word, other.word), ${LIKENESS}(other.word, one.word)) >= $9::real
     ),
     linked as (
       select word, word as same from looked_up
       union
       select linked.word, links.same from linked join links on links.word = linked.same
     ),
     names as materialized (select word, min(same) as name from linked group by word),
     like_subjects as (
       select subject, ${rarityOf('holders')} as rarity from (
         select unnest(subjects) as subject, count(*) as holders from memories
         where replaced_at is null group by subject order by holders desc limit ${MOST_SUBJECTS}
       ) as subjects
       where ${LIKENESS}(${asCompared('subject')}, $8) >= $9::real
     ),
     shared as (
       select name as word, id, max(likeness) as likeness, null::float as subject_rarity
       from alike join names using (word)
         join memories on searchable_words @@ ${asQuery('stored_word')}
       group by name, id
       union
       select '${WHOLE_SUBJECT}', id, null, rarity from like_subjects
         join memories on subjects @> array[subject]
     ),
     weighed as (
       select word, id, likeness, subject_rarity, is_allowed,
         ${rarityOf('count(*) over (partition by word)')} as rarity
       from shared join current_ones using (id)
     ),
     rarities as materialized (select word, min(rarity) as rarity from weighed group by word),
     candidates as (
       (${nearest('text_vector', isFiltered)})
       union
       (${nearest('words_vector', isFiltered)})
       union
       -- A word that stands in few memories, such as a name, says more than one that stands in many.
       (select id from weighed where is_allowed and word <> '${WHOLE_SUBJECT}' group by id
        order by sum(rarity * likeness) desc, id desc limit ${CANDIDATES_FROM_EACH})
       union
       (select id from weighed where is_allowed group by id
        having bool_or(word = '${WHOLE_SUBJECT}')
        order by max(subject_rarity) desc,
          sum(rarity * likeness) filter (where word <> '${WHOLE_SUBJECT}') desc nulls last, id desc
        limit ${CANDIDATES_FROM_EACH})
     ),
     measured as (
       select id, name as word, max(likeness) as likeness
       from candidates join memories using (id)
         cross join lateral (
           -- With "offset 0" the text is brought into one form once, and not again for each word.
           select ${asCompared("text || ' ' || array_to_string(subjects, ' ') || ' ' || search_words")}
             as all_words offset 0
         ) as compared
         cross join names
         cross join lateral (select ${LIKENESS}(names.word, all_words) as likeness offset 0) as one
       where likeness >= $9::real
       group by id, name
     ),
     shared_words as (
       select id, count(*)::int as "sharedWords", sum(likeness) as "sharedLikeness",
         sum(likeness * rarity) as "wordWeight"
       from (
         -- No index entry is like a word that memories write as two. Its holders among the candidates
         -- stand for all of them.
         select id, likeness,
           coalesce(rarity, ${rarityOf('count(*) over (partition by word)')}) as rarity
         from measured left join rarities using (word)
       ) as with_rarity group by id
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
       coalesce("sharedWords", 0) as "sharedWords", coalesce("wordWeight", 0) as "wordWeight",
       "wordCount", coalesce("sharedLikeness" / "wordCount", 0) as "wordShare",
       -- One that is not among the subjects used most is as rare as can be.
       coalesce((
         select max(coalesce(like_subjects.rarity, 1))
         from unnest(subjects) as subject left join like_subjects using (subject)
         where ${LIKENESS}(${asCompared('subject')}, $8) >= $9::real
       ), 0) as "subjectRarity"
     from candidates join memories using (id) left join shared_words using (id)
       cross join (select count(distinct name)::int as "wordCount" from names) as counted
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
    .map(
      ({ meaning, sharedWords, subjectRarity, wordWeight, wordCount, wordShare, ...memory }) => ({
        memory,
        meaning,
        sharedWords,
        subjectRarity,
        wordWeight,
        wordCount,
        wordShare,
      }),
    )
    .filter(({ meaning, sharedWords, subjectRarity }) => {
      return meaning !== null || sharedWords > 0 || subjectRarity > 0;
    });
}
