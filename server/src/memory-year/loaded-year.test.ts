import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import type { Embedder } from '../memory.ts';
import { createMemories } from '../memory-changes.ts';
import { MATCH_LIMITS } from '../memory-match-limits.ts';
import { createMemoryNotes } from '../memory-notes.ts';
import { checkNewMemory } from '../memory-origin.ts';
import { createMemorySearch } from '../memory-search.ts';
import { estimatedTokens } from '../memory-tokens.ts';
import { applyMigrations } from '../migrate.ts';
import { createTestSchema, testDatabaseUrlFrom } from '../test-database.ts';
import { ADDED_FACTS, type AddedFact } from './added-facts.ts';
import { loadYear } from './load.ts';
import { TUNING_LONG_MESSAGES, TUNING_LONG_QUESTIONS } from './long-messages.ts';
import { NO_MEMORY_MESSAGES, TUNING_NO_MEMORY_MESSAGES, TUNING_QUESTIONS } from './questions.ts';
import {
  ANSWERS,
  CHANGED_ANSWERS,
  CHANGED_FACTS,
  madeUpYear,
  OLD_ANSWERS,
  YEAR_END,
  YEAR_START,
  type YearSave,
} from './year.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);
// Loading and asking takes under a minute. Slow lookups are to fail their own check and not this limit.
vi.setConfig({ hookTimeout: 600_000 });

const CORE_TOKENS = 1_000;
const MESSAGE_TOKENS = 600;
const MOST_FOR_A_MESSAGE = 8;
// Several times what a message takes, so that only a lookup that grew slow passes it.
const USUAL_MILLISECONDS = 500;

const YEAR = madeUpYear(1);
const QUESTIONS = [...TUNING_QUESTIONS, ...TUNING_LONG_QUESTIONS];
const OTHER_MESSAGES = [...TUNING_NO_MEMORY_MESSAGES, ...TUNING_LONG_MESSAGES];
// The changed facts come first among the answers, then those of eleven months ago.
const CHANGED = savesOf(0, CHANGED_ANSWERS);
const OLD = savesOf(CHANGED_ANSWERS, CHANGED_ANSWERS + OLD_ANSWERS);

function savesOf(from: number, to: number): YearSave[] {
  const keys = ANSWERS.slice(from, to).map(({ key }) => key);
  return YEAR.filter(({ answerKey }) => answerKey !== undefined && keys.includes(answerKey));
}

/** Each word has a place of its own, so texts with the same words are close. */
function wordHashVector(text: string): number[] {
  const vector = new Array<number>(384).fill(0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) {
    const place = createHash('sha256').update(word).digest().readUInt32BE() % 384;
    vector[place] = (vector[place] ?? 0) + 1;
  }
  return vector;
}

const WORD_HASH: Embedder = { embed: async (texts) => texts.map(wordHashVector) };

type Loaded = {
  pool: Pool;
  /** What each question, each other message and each answer in its own words was given, by its text. */
  notes: Map<string, string>;
  core: string;
  /** How long half of the messages waited at most. */
  medianMilliseconds: number;
};

let year: Loaded;
let tenMemories: Loaded;
const drops: (() => Promise<void>)[] = [];
const log = vi.spyOn(console, 'error');

beforeAll(async () => {
  if (url === undefined) return;
  tenMemories = await loadAndAsk(url, YEAR.slice(0, 10), []);
  const startedAt = performance.now();
  year = await loadAndAsk(url, YEAR, ADDED_FACTS);
  const seconds = ((performance.now() - startedAt) / 1000).toFixed(0);
  const megabytes = Math.round(process.resourceUsage().maxRSS / 1024);
  const median = year.medianMilliseconds.toFixed(0);
  console.log(
    `The year was loaded and asked in ${seconds} s, ${median} ms a message, with at most ${megabytes} MB.`,
  );
});

afterAll(async () => {
  for (const drop of drops) await drop();
});

/** Puts the saves into a schema of their own, and gives each message its notes in a new session. */
async function loadAndAsk(
  databaseUrl: string,
  saves: YearSave[],
  facts: AddedFact[],
): Promise<Loaded> {
  const { pool, drop } = await createTestSchema(databaseUrl);
  drops.push(drop);
  // A newer pgvector could go on past what an index gives at first, which 0.6.0 on praho cannot.
  pool.options.options += ' -c hnsw.iterative_scan=off';
  await pool.query('set hnsw.iterative_scan = off');
  await applyMigrations(pool);
  const memories = createMemories({ pool, check: checkNewMemory, embedder: WORD_HASH });
  await loadYear({ pool, embedder: WORD_HASH, memories }, saves, { now: YEAR_START }, facts);

  const { rows } = await pool.query(
    `with chat as (insert into chats default values returning id)
     insert into messages (chat_id, role, status) select id, 'assistant', 'running' from chat
     returning id`,
  );
  const replyId = rows[0].id;
  const search = createMemorySearch(pool, WORD_HASH, MATCH_LIMITS);
  const { forReply } = createMemoryNotes({ pool, search });
  const core = await forReply({ sessionId: 'core', replyId, isNewSession: true, now: YEAR_END });
  const waits: number[] = [];
  const notes = new Map<string, string>();
  for (const { text } of [...QUESTIONS, ...OTHER_MESSAGES, ...CHANGED, ...OLD]) {
    const reply = { sessionId: text, replyId, isNewSession: false, text, now: YEAR_END };
    const askedAt = performance.now();
    notes.set(text, await forReply(reply));
    waits.push(performance.now() - askedAt);
    // A lookup that fails or is late gives no notes, and those would be within any limit.
    const [logged] = log.mock.calls;
    if (logged) throw new Error(`The notes for "${text}" are not whole: ${logged.join(' ')}`);
  }
  waits.sort((one, other) => one - other);
  const medianMilliseconds = waits[Math.floor(waits.length / 2)] as number;
  return { pool, notes, core, medianMilliseconds };
}

const idsIn = (block: string) => [...block.matchAll(/^\[m(\d+)\]/gm)].map(([, id]) => id);

/** The keys of the saves whose memory a question about them was given. */
async function answered(saves: YearSave[]): Promise<string[]> {
  const ids = await currentIds();
  const found = saves.filter(({ answerKey, text }) =>
    QUESTIONS.some(
      (question) =>
        question.key === answerKey &&
        idsIn(year.notes.get(question.text) ?? '').includes(ids.get(text)),
    ),
  );
  return found.map(({ answerKey }) => answerKey as string);
}

/** Of each current memory, by its text. */
async function currentIds(): Promise<Map<string, string>> {
  const { rows } = await year.pool.query('select id, text from memories where replaced_at is null');
  return new Map(rows.map(({ id, text }) => [text, id]));
}

databaseTest('every current memory of the year has its vectors', async () => {
  const { rows } = await year.pool.query(
    `select id from memories where replaced_at is null
       and (text_vector is null or (words_vector is null and search_words <> ''))`,
  );
  expect(rows).toEqual([]);
});

databaseTest('the notes and the core keep to the same limits with 10 memories and the year', () => {
  for (const { notes, core } of [tenMemories, year]) {
    for (const [text, block] of notes) {
      expect(idsIn(block).length, text).toBeLessThanOrEqual(MOST_FOR_A_MESSAGE);
      expect(estimatedTokens(block), text).toBeLessThanOrEqual(MESSAGE_TOKENS);
    }
    expect(estimatedTokens(core)).toBeLessThanOrEqual(CORE_TOKENS);
  }
  // Ten fit whole, while the year has far more than fits.
  expect(idsIn(tenMemories.core)).toHaveLength(10);
  expect(estimatedTokens(year.core)).toBeGreaterThan(0.9 * CORE_TOKENS);
  const counts = [...year.notes.values()].map((block) => idsIn(block).length);
  expect(Math.max(...counts)).toBe(MOST_FOR_A_MESSAGE);
});

databaseTest('a message does not wait long for its notes among all memories', () => {
  expect(year.medianMilliseconds).toBeLessThan(USUAL_MILLISECONDS);
});

databaseTest('no replaced memory is given, neither with a message nor in the core', async () => {
  const { rows } = await year.pool.query('select id from memories where replaced_at is not null');
  expect(rows).toHaveLength(CHANGED_FACTS);
  const given = [year.core, ...year.notes.values()].flatMap(idsIn);
  expect(rows.filter(({ id }) => given.includes(id))).toEqual([]);
});

databaseTest(
  'a changed fact and one of eleven months ago are given for their own words',
  async () => {
    const ids = await currentIds();
    for (const { text } of [...CHANGED, ...OLD]) {
      expect(idsIn(year.notes.get(text) ?? ''), text).toContain(ids.get(text));
    }
  },
);

databaseTest('a question gets its answer when enough of its words stand in it', async () => {
  // The year holds dozens of memories on each name. A question that shares little more than the name
  // needs the closeness in meaning, of which a hash of words knows nothing.
  expect(await answered(CHANGED)).toEqual(expect.arrayContaining(['product-buy/Brivzu headset']));
  expect(await answered(OLD)).toEqual(
    expect.arrayContaining([
      'lent/Zubin',
      'product-like/Omzivi power bank',
      'drink/Delmira',
      'product-fault/Zumvik watch',
    ]),
  );
});

databaseTest('the messages that need no memory are given none', () => {
  const given = NO_MEMORY_MESSAGES.filter(({ text }) => year.notes.get(text) !== '');
  expect(given).toEqual([]);
});
