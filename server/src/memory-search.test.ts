import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { type Embedder, type Memory, memoryLine } from './memory.ts';
import { MATCH_LIMITS, type MatchLimits } from './memory-match-limits.ts';
import { createMemorySearch } from './memory-search.ts';
import { insertTestMemory } from './memory-test-rows.ts';
import { estimatedTokens } from './memory-tokens.ts';
import { cleanMemoryText } from './memory-words.ts';
import { applyMigrations } from './migrate.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const NOW = new Date('2027-02-01T10:00:00Z');
const SESSION = 'session-1';
const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;
const LIMITS: MatchLimits = {
  // The one in use, since the spellings below are real. The others fit the made-up vectors.
  wordLikeness: MATCH_LIMITS.wordLikeness,
  meaningWithWord: 0.3,
  meaningAlone: 0.5,
  meaningGap: 0.2,
  strengthWeight: 0.1,
};
const TOPICS = [
  ['garden', 'tomatoes'],
  ['cycling', 'mountains'],
  ['piano', 'lessons'],
  ['chess', 'openings'],
  ['pottery', 'clay'],
  ['astronomy', 'telescope'],
  ['baking', 'sourdough'],
  ['swimming', 'lake'],
  ['painting', 'watercolours'],
  ['stamps', 'album'],
] as const;

type TestMemory = NonNullable<Parameters<typeof insertTestMemory>[1]>;

let pool: Pool;
let dropSchema: () => Promise<void>;

// A newer pgvector goes on until enough rows pass the filters, which 0.6.0 on praho cannot. Left on,
// that would hide what is missed there.
async function searchTheIndexOnce(onPool: Pool) {
  onPool.options.options += ' -c hnsw.iterative_scan=off';
  // The connection that made the schema is open already.
  await onPool.query('set hnsw.iterative_scan = off');
}

beforeEach(async () => {
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await searchTheIndexOnce(pool);
  await applyMigrations(pool);
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (url === undefined) return;
  await dropSchema();
});

// What a real model knows without a word in common.
const SAME_MEANING = new Map([
  ['physician', 'doctor'],
  ['appointment', 'visit'],
]);

/** Each word has a place of its own, so texts with the same words are close. */
function wordHashVector(text: string): number[] {
  const vector = new Array<number>(384).fill(0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) {
    const hash = createHash('sha256').update(SAME_MEANING.get(word) ?? word);
    const place = hash.digest().readUInt32BE() % 384;
    vector[place] = (vector[place] ?? 0) + 1;
  }
  return vector;
}

function wordHashEmbedder() {
  const embed = vi.fn<Embedder['embed']>(async (texts) => texts.map(wordHashVector));
  return { embed };
}

const NO_ANSWER: Embedder = { embed: async () => undefined };

/** A vector whose closeness to `TOWARDS` is the given one. Each side gives another such vector. */
function vectorAt(closeness: number, side = 1): number[] {
  const vector = new Array<number>(384).fill(0);
  vector[0] = closeness;
  vector[side] = Math.sqrt(1 - closeness ** 2);
  return vector;
}
const TOWARDS: Embedder = { embed: async () => [vectorAt(1)] };

function searchWith(embedder: Embedder, limits: Partial<MatchLimits> = {}, onPool = pool) {
  return createMemorySearch(onPool, embedder, { ...LIMITS, ...limits });
}

/** With the vectors a save gives it. */
function add(members: TestMemory = {}): Promise<string> {
  const vectors: TestMemory = { textVector: wordHashVector(members.text ?? '') };
  if (members.searchWords) vectors.wordsVector = wordHashVector(members.searchWords);
  return insertTestMemory(pool, { ...vectors, ...members });
}

async function addHeld(memoryId: string, status = 'done', sessionId = SESSION) {
  const chat = await pool.query('insert into chats default values returning id');
  const reply = await pool.query(
    `insert into messages (chat_id, role, status, text)
     values ($1, 'assistant', $2, '') returning id`,
    [chat.rows[0].id, status],
  );
  await pool.query(
    'insert into session_memories (session_id, memory_id, reply_id) values ($1, $2, $3)',
    [sessionId, memoryId, reply.rows[0].id],
  );
}

const idsOf = (memories: Memory[]) => memories.map(({ id }) => id);

// The frame of the notes takes 80 of the 600 tokens.
const linesTokens = (memories: Memory[]) =>
  estimatedTokens(memories.map((memory) => `${memoryLine(memory)}\n`).join(''));

async function idsFor(text: string, embedder: Embedder = NO_ANSWER, limits = {}) {
  const search = searchWith(embedder, limits);
  return idsOf(await search.forMessage({ text, sessionId: SESSION, now: NOW }));
}

const nameOf = (index: number) => createHash('sha256').update(String(index)).digest('hex');

const distinctWords = (letters: number) =>
  Array.from({ length: 14_000 }, (_, index) => nameOf(index).slice(0, letters)).join(' ');

/** Many memories at once, each with words of one topic, a name of its own and long search words. */
async function addMany(count: number, toPool = pool) {
  const rows = Array.from({ length: count }, (_, index) => {
    const [first, second] = TOPICS[index % TOPICS.length] ?? TOPICS[0];
    const name = nameOf(index).slice(0, 10);
    const text = `Notes on ${first} and ${second} by ${name}, kept since the year ${index}`;
    const searchWords = `${second} hobby ${name} ${first}ing leisure weekend${index % 50}`;
    return {
      text,
      subjects: [`${first} ${index % 100}`, `club ${name}`],
      searchWords,
      textVector: JSON.stringify(wordHashVector(text)),
      wordsVector: JSON.stringify(wordHashVector(searchWords)),
    };
  });
  await toPool.query(
    `insert into memories
       (text, kind, subjects, search_words, created_at, text_vector, words_vector)
     select text, 'person', subjects, "searchWords", $2, "textVector"::public.vector,
       "wordsVector"::public.vector
     from jsonb_to_recordset($1::jsonb) as row
       (text text, subjects text[], "searchWords" text, "textVector" text, "wordsVector" text)`,
    [JSON.stringify(rows), NOW],
  );
}

describe('for a message', () => {
  databaseTest('that says nothing, no model is asked and nothing is given', async () => {
    await add({ text: 'ok thanks haan theek hai', subjects: ['ok', 'thanks'] });
    const embedder = wordHashEmbedder();
    const messages = [
      'thanks!',
      'ok',
      'haan theek hai',
      '',
      ' \n',
      'ঠিক আছে',
      'जी हाँ',
      'tomatoes?',
    ];
    for (const text of messages) expect(await idsFor(text, embedder), text).toEqual([]);
    expect(embedder.embed).not.toHaveBeenCalled();
  });

  databaseTest('every member of a memory is given', async () => {
    const members = {
      text: 'Will visit the glass museum in Lisbon',
      kind: 'plan' as const,
      subjects: ['museum', 'travel'],
      searchWords: 'trip portugal',
      endsOn: '2027-03-31',
      isPinned: true,
      pinSuggestedAt: new Date('2027-01-16T09:00:00Z'),
      useCount: 3,
      lastUsedAt: new Date('2027-01-20T09:00:00Z'),
      createdAt: new Date('2027-01-15T09:00:00Z'),
    };
    const id = await add(members);
    const search = searchWith(wordHashEmbedder());
    const message = { text: 'which museum in Lisbon?', sessionId: SESSION, now: NOW };
    expect(await search.forMessage(message)).toEqual([
      { id, ...members, replacedAt: null, replacedBy: null },
    ]);
  });

  databaseTest('a replaced memory is not given, and its replacement is', async () => {
    for (const embedder of [wordHashEmbedder(), NO_ANSWER]) {
      const current = await add({ text: 'Works at the harbour bakery' });
      await add({
        text: 'Works at the harbour library',
        subjects: ['harbour works'],
        searchWords: 'harbour works',
        replacedAt: NOW,
        replacedBy: current,
      });
      expect(await idsFor('who works at the harbour?', embedder)).toEqual([current]);
      await pool.query('delete from memories');
    }
  });

  databaseTest('a memory the session holds is left out', async () => {
    for (const embedder of [wordHashEmbedder(), NO_ANSWER]) {
      const inDone = await add({ text: 'Harbour works start in May' });
      const inRunning = await add({ text: 'Harbour works end in June' });
      const inFailed = await add({ text: 'Harbour works cost much' });
      const inInterrupted = await add({ text: 'Harbour works are loud' });
      const inOther = await add({ text: 'Harbour works need divers' });
      await addHeld(inDone);
      await addHeld(inRunning, 'running');
      await addHeld(inFailed, 'failed');
      await addHeld(inInterrupted, 'interrupted');
      await addHeld(inOther, 'done', 'session-2');
      const given = await idsFor('how are the harbour works?', embedder);
      expect(given.sort()).toEqual([inFailed, inInterrupted, inOther].sort());
      await pool.query('delete from memories');
    }
  });

  databaseTest('held memories take no place from the next ones', async () => {
    await addMany(300);
    const { rows } = await pool.query(
      "select id from memories where text like '%garden%' order by id limit 29",
    );
    for (const { id } of rows) await addHeld(id);
    const left = await pool.query(
      "select id from memories where text like '%garden%' order by id offset 29",
    );
    const expected = left.rows.map(({ id }) => id);
    expect(expected).toHaveLength(1);
    // So high that no memory without either word matches.
    const limits = { meaningAlone: 0.9 };
    expect(await idsFor('garden tomatoes', wordHashEmbedder(), limits)).toEqual(expected);
  });

  databaseTest('a held memory hides none that is less close', async () => {
    for (let side = 1; side <= 150; side += 1) {
      await addHeld(await add({ text: 'Dock repairs', textVector: vectorAt(0.95, side) }));
    }
    const next = await add({ text: 'Quay repairs', textVector: vectorAt(0.9) });
    await pool.query('analyze memories');
    expect(await idsFor('harbour news', TOWARDS)).toEqual([next]);
  });

  databaseTest('replaced memories hide none that is less close', async () => {
    for (let side = 1; side <= 150; side += 1) {
      await add({ text: 'Dock repairs', textVector: vectorAt(0.95, side) });
    }
    const current = await add({ text: 'Quay repairs', textVector: vectorAt(0.9) });
    // No vacuum follows, so the index still holds the replaced ones.
    await pool.query('update memories set replaced_at = $1 where id <> $2', [NOW, current]);
    expect(await idsFor('harbour news', TOWARDS)).toEqual([current]);
  });

  // The words asked about stand in the middle of a message of three sentences.
  databaseTest.each([
    [
      'Allergic to walnuts since school',
      'We are hosting dinner Saturday for six friends and I want to bake something simple. Remember I am allergic to walnuts, so suggest three desserts that keep overnight, use seasonal fruit, need under an hour and look nice on a table',
    ],
    [
      'Mira runs the pottery studio',
      'Tomorrow I have to plan a birthday party for my cousin and find a present that is not boring. Maybe Mira from the pottery studio can help, so write a short friendly message, propose two evening dates, mention the budget and ask about parking',
    ],
  ])('the middle of an everyday message counts: %s', async (wanted, text) => {
    const id = await add({ text: wanted });
    await addMany(30);
    expect(await idsFor(text)).toContain(id);
    expect(await idsFor(text, wordHashEmbedder(), { meaningWithWord: 0.1 })).toContain(id);
  });

  databaseTest('in a long message the words that few memories have count first', async () => {
    const id = await add({ text: 'Mira runs the pottery studio' });
    const names = Array.from({ length: 80 }, (_, index) => nameOf(index).slice(0, 8));
    const known = names.slice(0, 40);
    for (const name of [...known, ...known]) await insertTestMemory(pool, { text: name });
    const unknown = names.slice(40);
    const texts = [
      [...known, 'Mira', 'studio', ...unknown],
      [...unknown, 'Mira', 'studio', ...known],
      [...known.slice(20), ...unknown.slice(20), 'Mira', 'studio', ...unknown, ...known],
    ];
    for (const words of texts) expect(await idsFor(words.join(' '))).toEqual([id]);
  });

  databaseTest('in a long message the last of many equally rare words count', async () => {
    const id = await add({ text: 'Allergic to walnuts since school' });
    const known = Array.from({ length: 30 }, (_, index) => nameOf(index).slice(0, 5));
    for (const name of known) await insertTestMemory(pool, { text: name });
    const unknown = Array.from({ length: 30 }, (_, index) => nameOf(100 + index).slice(0, 5));
    const wanted = ['allergic', 'to', 'walnuts'];
    const texts = [
      [...unknown, ...known, ...wanted],
      // More of the words that a memory has are taken than of the others.
      [...unknown, ...known.slice(5), ...wanted, ...known.slice(0, 5)],
    ];
    for (const words of texts) expect(await idsFor(words.join(' '))).toEqual([id]);
  });

  databaseTest('in a long message a letter with two spellings is one letter', async () => {
    const id = await add({ text: 'ন\u09dfন ম\u09dfনা' });
    const unknown = Array.from({ length: 80 }, (_, index) => nameOf(index).slice(0, 8));
    const text = [...unknown.slice(40), 'ন\u09df\u09a8', 'ম\u09af\u09bcনা', ...unknown].join(' ');
    expect(await idsFor(text)).toEqual([id]);
  });

  databaseTest('in a long message a word in another spelling still counts', async () => {
    const id = await add({ text: 'Grows tomato plants on the balconi' });
    const known = Array.from({ length: 80 }, (_, index) => nameOf(index).slice(0, 8));
    for (const name of known) await insertTestMemory(pool, { text: name });
    expect(await idsFor([...known, 'tomatoes', 'balcony', ...known].join(' '))).toEqual([id]);
  });

  databaseTest('a database that does not answer ends the lookup in time', async () => {
    for (const table of ['memories', 'session_memories']) {
      const other = await pool.connect();
      try {
        await other.query('begin');
        await other.query(`lock table ${table} in access exclusive mode`);
        const startedAt = performance.now();
        await expect(idsFor('harbour news'), table).rejects.toThrow('statement timeout');
        expect(performance.now() - startedAt).toBeLessThan(2000);
      } finally {
        other.release(true);
      }
    }
  });

  databaseTest('an old unused memory is given beside 30 fresh ones on other topics', async () => {
    const id = await add({
      text: 'Allergic to walnuts since school',
      createdAt: new Date(NOW.getTime() - 335 * DAY_MILLISECONDS),
    });
    await addMany(30);
    for (const embedder of [wordHashEmbedder(), NO_ANSWER]) {
      expect(await idsFor('am I allergic to walnuts?', embedder)).toEqual([id]);
    }
  });

  databaseTest('the longest memory in Bengali script is given', async () => {
    let longest = 'মীরার বাগানে টমেটো ';
    while (typeof cleanMemoryText(`${longest}ব`) === 'string') longest += 'ব';
    expect(estimatedTokens(longest)).toBeGreaterThan(477);
    // The kind and an id that make the beginning of its line long.
    await pool.query('alter table memories alter column id restart with 1000000');
    const id = await add({ text: longest, kind: 'preference' });
    await addMany(30);
    for (const embedder of [wordHashEmbedder(), NO_ANSWER]) {
      const limits = { meaningWithWord: 0.2 };
      expect(await idsFor('মীরার বাগানে কি টমেটো আছে?', embedder, limits)).toEqual([id]);
    }
  });

  databaseTest('at most 8 memories and 600 tokens are given', async () => {
    const search = searchWith(wordHashEmbedder());
    const ask = (text: string) => search.forMessage({ text, sessionId: SESSION, now: NOW });
    for (let index = 0; index < 10; index += 1) await add({ text: `Garden tomatoes row ${index}` });
    expect(await ask('garden tomatoes')).toHaveLength(8);

    const long = `walnut cake ${'recipe with butter '.repeat(15)}`.trim();
    for (let index = 0; index < 10; index += 1) await add({ text: long });
    const given = await ask('walnut cake recipe with butter');
    expect(given.length).toBeGreaterThan(1);
    expect(given.length).toBeLessThan(8);
    expect(linesTokens(given)).toBeLessThanOrEqual(520);
  });

  databaseTest('a row that cannot be read is left out and logged without its text', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const good = await add({ text: 'Harbour works end in June', kind: 'plan' });
    const bad = await add({ text: 'Harbour works end some day', kind: 'plan', endsOn: 'infinity' });
    for (const embedder of [wordHashEmbedder(), NO_ANSWER]) {
      logged.mockClear();
      expect(await idsFor('when do the harbour works end?', embedder)).toEqual([good]);
      expect(logged).toHaveBeenCalledExactlyOnceWith(
        `Memory ${bad} was left out, it cannot be ranked (Error)`,
      );
    }
  });

  databaseTest('strength decides between equal matches, and never what matches', async () => {
    const old = new Date('2025-01-01T09:00:00Z');
    const faded = await add({ text: 'Harbour works in June', kind: 'plan', createdAt: old });
    const strong = await add({ text: 'Harbour works in June', isPinned: true });
    const alsoFaded = await add({ text: 'Harbour works in June', kind: 'plan', createdAt: old });
    await add({ text: 'Plays chess on Sunday', isPinned: true });
    for (const embedder of [wordHashEmbedder(), NO_ANSWER]) {
      const given = await idsFor('harbour works', embedder);
      expect(given[0]).toBe(strong);
      expect(given.slice(1).sort()).toEqual([faded, alsoFaded].sort());
    }
  });
});

describe('the five numbers', () => {
  databaseTest('a shared word needs less meaning than none', async () => {
    const withWord = await add({ text: 'Harbour works', textVector: vectorAt(0.35) });
    await add({ text: 'Harbour library', textVector: vectorAt(0.25) });
    const alone = await add({ text: 'Quay repairs', textVector: vectorAt(0.55) });
    await add({ text: 'Dock repairs', textVector: vectorAt(0.45) });
    expect(await idsFor('harbour news', TOWARDS)).toEqual([alone, withWord]);
    expect(await idsFor('harbour news', TOWARDS, { meaningWithWord: 0.4 })).toEqual([alone]);
    expect(await idsFor('harbour news', TOWARDS, { meaningAlone: 0.6 })).toEqual([withWord]);
  });

  databaseTest('meaning alone must stand out from the tenth closest', async () => {
    const best = await add({ text: 'Quay repairs', textVector: vectorAt(0.9) });
    for (let index = 0; index < 8; index += 1) {
      await add({ text: 'Dock repairs', textVector: vectorAt(0.75) });
    }
    await add({ text: 'Dock repairs', textVector: vectorAt(0.65) });
    await add({ text: 'Dock repairs', textVector: vectorAt(0.1) });
    expect(await idsFor('harbour news', TOWARDS)).toEqual([best]);
    expect(await idsFor('harbour news', TOWARDS, { meaningGap: 0.3 })).toEqual([]);
    expect(await idsFor('harbour news', TOWARDS, { meaningGap: 0.05 })).toHaveLength(8);
  });

  databaseTest('the vector of the search words counts as much as the one of the text', async () => {
    const id = await add({
      text: 'Quay repairs',
      textVector: vectorAt(0.1),
      wordsVector: vectorAt(0.9),
    });
    expect(await idsFor('harbour news', TOWARDS)).toEqual([id]);
  });

  databaseTest('the weight of the strength turns the order', async () => {
    const closer = await add({ text: 'Quay', textVector: vectorAt(0.9), useCount: 0 });
    const pinned = await add({ text: 'Dock', textVector: vectorAt(0.8), isPinned: true });
    expect(await idsFor('harbour news', TOWARDS, { strengthWeight: 0 })).toEqual([closer, pinned]);
    expect(await idsFor('harbour news', TOWARDS, { strengthWeight: 1 })).toEqual([pinned, closer]);
  });

  databaseTest('a likeness that is just reached counts', async () => {
    // Each word has 7 of 10 pieces in common with its plural.
    const id = await add({ text: 'Repairs tractors and lanterns' });
    const text = 'tractor lantern';
    expect(await idsFor(text, NO_ANSWER, { wordLikeness: 0.7 })).toEqual([id]);
    expect(await idsFor(text, NO_ANSWER, { wordLikeness: 0.71 })).toEqual([]);
  });

  databaseTest('a match by meaning needs no word', async () => {
    const id = await add({ text: 'Doctor visit' });
    await addMany(30);
    expect(await idsFor('physician appointment', wordHashEmbedder())).toEqual([id]);
    expect(await idsFor('physician appointment')).toEqual([]);
  });
});

describe('words alone', () => {
  databaseTest('match on two shared words or on a subject', async () => {
    const twoWords = await add({ text: 'Planted tomatoes on the balcony' });
    const inSearchWords = await add({ text: 'Grows food', searchWords: 'tomatoes balcony' });
    const bySubject = await add({ text: 'Likes to sit outside', subjects: ['balcony'] });
    await add({ text: 'Painted the balcony green' });
    await add({ text: 'Rents a flat', subjects: ['balcony of the neighbours'] });
    const given = await idsFor('tomatoes for my balcony');
    expect(given.sort()).toEqual([twoWords, inSearchWords, bySubject].sort());
  });

  databaseTest('are used for a memory that has no vector yet', async () => {
    const id = await insertTestMemory(pool, { text: 'Planted tomatoes on the balcony' });
    await insertTestMemory(pool, { text: 'Painted the balcony green' });
    expect(await idsFor('tomatoes for my balcony', wordHashEmbedder())).toEqual([id]);
  });

  databaseTest('are used when the vectors are of zeros', async () => {
    const id = await add({
      text: 'Planted tomatoes on the balcony',
      textVector: wordHashVector(''),
    });
    await add({ text: 'Plays chess', textVector: wordHashVector('') });
    expect(await idsFor('tomatoes for my balcony', wordHashEmbedder())).toEqual([id]);
    const zeros: Embedder = { embed: async () => [wordHashVector('')] };
    expect(await idsFor('tomatoes for my balcony', zeros)).toEqual([id]);
  });

  databaseTest('give the memory with the same spelling first', async () => {
    const like = await add({ text: 'Orders khaana on Sunday', isPinned: true });
    const same = await add({ text: 'Orders khana on Sunday' });
    expect(await idsFor('khana for Sunday')).toEqual([same, like]);
  });

  databaseTest('find what shares two words, however many share one', async () => {
    const addWithoutVector = async (count: number, text: string) => {
      for (let index = 0; index < count; index += 1) await insertTestMemory(pool, { text });
    };
    // Rows are read in the order they came, so neither the first nor the last can be the lucky one.
    await addWithoutVector(60, 'Bought a tomato');
    await addWithoutVector(60, 'Sits on the balconi');
    const both = await insertTestMemory(pool, { text: 'Grows tomato plants on the balconi' });
    await addWithoutVector(60, 'Bought a tomato');
    await addWithoutVector(60, 'Sits on the balconi');
    await addWithoutVector(20, 'Owns a lantern');
    for (const embedder of [wordHashEmbedder(), NO_ANSWER]) {
      expect(await idsFor('tomatoes balcony', embedder)).toEqual([both]);
      expect(await idsFor('tomatoes balcony lantern', embedder)).toEqual([both]);
    }

    const zeros: Embedder = { embed: async () => [wordHashVector('')] };
    await pool.query('update memories set text_vector = $1', [JSON.stringify(vectorAt(1))]);
    expect(await idsFor('tomatoes balcony lantern', zeros)).toEqual([both]);
  });

  databaseTest('find a shared subject among 5,000', async () => {
    const wanted = await insertTestMemory(pool, { subjects: ['harbour'] });
    await pool.query(
      `insert into memories (text, kind, subjects, search_words, created_at)
       select 'Has a hobby', 'person', array(
         select substr(md5((number * 5 + place)::text), 1, 12) from generate_series(1, 5) as place
       ), '', $1 from generate_series(1, 999) as number`,
      [NOW],
    );
    const beyond = await insertTestMemory(pool, { subjects: ['harbour side'] });
    for (let index = 0; index < 20; index += 1) {
      await insertTestMemory(pool, { text: 'Owns a lantern' });
    }
    const rows = [wanted, beyond];
    // Each word stands in at least as many memories as the lantern, so only the subject lifts them.
    for (let index = 0; index < 30; index += 1) {
      await insertTestMemory(pool, { text: 'Lives at the harbour' });
      await insertTestMemory(pool, { text: 'Sits by the side' });
    }
    expect((await idsFor('lantern at the harbour side')).sort()).toEqual(rows.sort());
  });

  databaseTest('find a word that Postgres reads together with its signs', async () => {
    const texts = [
      'Tea/milk coffee/cake',
      "www.example.com/coffee's/cake-and-tea's",
      'tea@coffee.example',
    ];
    for (const text of texts) {
      const id = await add({ text });
      expect(await idsFor('tea coffee'), text).toEqual([id]);
      await pool.query('delete from memories');
    }
  });

  databaseTest.each([
    ['of 383 numbers', vectorAt(1).slice(1)],
    ['of 385 numbers', [...vectorAt(1), 0]],
    ['of nothing', []],
    ['with NaN', vectorAt(1).with(5, Number.NaN)],
    ['with Infinity', vectorAt(1).with(5, Number.POSITIVE_INFINITY)],
    ['with a number too large', vectorAt(1).with(5, 1e300)],
    ['with null', vectorAt(1).with(5, null as unknown as number)],
    ['that is no list', 'x'.repeat(384) as unknown as number[]],
  ])('are used for a vector %s', async (_, vector) => {
    const id = await add({ text: 'Planted tomatoes on the balcony' });
    await add({ text: 'Plays chess', textVector: vectorAt(1) });
    const embedder: Embedder = { embed: async () => [vector] };
    expect(await idsFor('tomatoes for my balcony', embedder)).toEqual([id]);
  });

  databaseTest('match in each spelling of a letter and with joiners', async () => {
    for (const [stored, asked] of [
      ['\u09df', '\u09af\u09bc'],
      ['\u09af\u09bc', '\u09df'],
    ] as const) {
      const id = await add({ text: `ন${stored}ন ম${stored}না` });
      expect(await idsFor(`ন${asked}ন ম${asked}না`)).toEqual([id]);
      await pool.query('delete from memories');
    }
    const joined = await add({ text: 'র\u200d্যাম কিনেছি বাজারে' });
    expect(await idsFor('র্যাম বাজারে')).toEqual([joined]);
  });

  // Postgres takes a virama and a nukta for no letters, so such a word is several to it.
  databaseTest.each([
    ['বাড়ি গাড়ি', 'বাড়িতে দুটো গাড়িতে জল দেয়'],
    ['গল্প বসন্ত', 'বসন্তের গল্পের আসর বসে'],
    ['गाड़ी सड़क', 'सड़कें और गाड़ियाँ पसंद'],
    ['दोस्त विद्यार्थी', 'विद्यार्थियों के दोस्तों से मिलना'],
  ])('match in another form of a word with a virama or a nukta: %s', async (asked, stored) => {
    const id = await add({ text: stored, textVector: vectorAt(0.35) });
    for (let side = 1; side <= 60; side += 1) {
      await add({ text: 'Dock repairs', textVector: vectorAt(0.9, side) });
    }
    expect(await idsFor(asked, TOWARDS)).toEqual([id]);
    expect(await idsFor(asked)).toEqual([id]);
  });

  databaseTest('hold no operator', async () => {
    const id = await add({ text: 'Likes 100% rye_bread & "dark" beer' });
    await add({ text: 'Plays chess on Sunday' });
    const messages = [
      "rye:* | beer & !dark ' <-> (",
      'rye%bread_beer%% \\ dark',
      "'); drop table memories; -- rye beer",
      '$1 {rye,beer} "dark" :*',
    ];
    for (const text of messages) expect(await idsFor(text), text).toEqual([id]);
    for (const text of ['%%% ___ *** (((', "! & | :* '' a:* b:*", '% _ %a% _b_']) {
      expect(await idsFor(text), text).toEqual([]);
    }
  });
});

databaseTest('short words', async () => {
  const pairs = [
    ['khana', 'khaana', true],
    ['khaana', 'khana', true],
    ['kal', 'kalkata', false],
    ['ma', 'manager', false],
    ['baba', 'babar', false],
    ['ma', 'ma', true],
    ['kal', 'kal', true],
  ] as const;
  for (const [asked, stored, isAlike] of pairs) {
    const forms: TestMemory[] = [
      { text: `Violet ${stored}` },
      { text: 'Violet', searchWords: stored },
      { text: 'Something', subjects: [stored] },
    ];
    for (const form of forms) {
      const id = await add(form);
      expect(await idsFor(`violet ${asked}`), `${asked} ${stored}`).toEqual(isAlike ? [id] : []);
      await pool.query('delete from memories');
    }
  }
});

describe("the agent's search", () => {
  databaseTest('ignores strength and what a session holds', async () => {
    const closest = await add({
      text: 'Harbour works',
      kind: 'plan',
      createdAt: new Date('2020-01-01T09:00:00Z'),
    });
    const next = await add({ text: 'Harbour works in June with divers', isPinned: true });
    await addHeld(closest);
    for (const embedder of [wordHashEmbedder(), NO_ANSWER]) {
      const found = await searchWith(embedder).search({ query: 'harbour works', limit: 5 });
      expect(idsOf(found).sort()).toEqual([closest, next].sort());
    }
    const byMeaning = await searchWith(wordHashEmbedder()).search({
      query: 'harbour works',
      limit: 1,
    });
    expect(idsOf(byMeaning)).toEqual([closest]);
  });

  databaseTest('finds one word, and nothing for an empty query', async () => {
    const id = await add({ text: 'Mira is a cousin' });
    await add({ text: 'Plays chess on Sunday' });
    const search = searchWith(NO_ANSWER);
    expect(idsOf(await search.search({ query: 'Mira', limit: 5 }))).toEqual([id]);
    const embedder = wordHashEmbedder();
    expect(await searchWith(embedder).search({ query: ' ', limit: 5 })).toEqual([]);
    expect(embedder.embed).not.toHaveBeenCalled();
  });

  databaseTest('puts a shared name before a closer meaning', async () => {
    const named = await add({ text: 'Mira is a cousin', textVector: vectorAt(0.6) });
    const closer = await add({ text: 'Has a large family', textVector: vectorAt(0.7) });
    const found = await searchWith(TOWARDS).search({ query: 'Mira', limit: 5 });
    expect(idsOf(found)).toEqual([named, closer]);
  });

  databaseTest('takes each filter', async () => {
    const day = (date: number) => new Date(Date.UTC(2027, 0, date));
    const first = await add({ text: 'Harbour one', kind: 'plan', createdAt: day(1) });
    const second = await add({ text: 'Harbour two', subjects: ['Boats'], createdAt: day(2) });
    const third = await add({ text: 'Harbour three', createdAt: day(3) });
    await add({ text: 'Harbour four', kind: 'plan', createdAt: day(1), replacedAt: NOW });
    for (const embedder of [wordHashEmbedder(), NO_ANSWER]) {
      const find = async (filters: object) => {
        const found = await searchWith(embedder).search({ query: 'harbour', limit: 9, ...filters });
        return idsOf(found).sort();
      };
      expect(await find({})).toEqual([first, second, third]);
      expect(await find({ kind: 'plan' })).toEqual([first]);
      expect(await find({ subject: ' boats ' })).toEqual([second]);
      expect(await find({ subject: 'boat%' })).toEqual([]);
      expect(await find({ since: day(2) })).toEqual([second, third]);
      expect(await find({ until: day(2) })).toEqual([first, second]);
      expect(await find({ since: day(2), until: day(2), kind: 'plan' })).toEqual([]);
    }
  });

  databaseTest('cleans the subject asked for as the stored ones were', async () => {
    const id = await add({ text: 'Harbour works', subjects: ['x'.repeat(60)] });
    await add({ text: 'Harbour works' });
    const find = async (subject: string) =>
      idsOf(await searchWith(NO_ANSWER).search({ query: 'harbour works', limit: 5, subject }));
    expect(await find('x'.repeat(61))).toEqual([id]);
    expect(await find(`\0${'x'.repeat(60)}\u200b`)).toEqual([id]);
    for (const nothing of ['', '\0', '\u200b', '\u0301'.repeat(5)]) {
      expect(await find(nothing)).toEqual([]);
    }
  });

  // Postgres heeds no time limit while it puts marks in order, so this would keep it busy for long.
  databaseTest('takes no time for a subject of many marks', async () => {
    await add({ text: 'Harbour works', subjects: ['harbour'] });
    const search = searchWith(NO_ANSWER);
    const subject = `harbour${'\u0301\u0316'.repeat(5_000)}`;
    const startedAt = performance.now();
    expect(await search.search({ query: 'harbour works', subject, limit: 5 })).toEqual([]);
    expect(performance.now() - startedAt).toBeLessThan(500);
  });

  databaseTest('gives as many as asked for, at most 20', async () => {
    for (let index = 0; index < 25; index += 1) await add({ text: `Harbour note ${index}` });
    for (const embedder of [wordHashEmbedder(), NO_ANSWER]) {
      const search = searchWith(embedder);
      expect(await search.search({ query: 'harbour note', limit: 4 })).toHaveLength(4);
      expect(await search.search({ query: 'harbour note', limit: 50 })).toHaveLength(20);
      expect(await search.search({ query: 'harbour note', limit: -1 })).toEqual([]);
    }
  });
});

databaseTest('closest', async () => {
  const same = await add({ text: 'Drinks green tea' });
  const near = await add({ text: 'Drinks green tea with milk' });
  const further = await add({ text: 'Drinks green lemonade with much ice' });
  await add({ text: 'Drinks water before every single run outside' });
  await add({ text: 'Drinks green tea', replacedAt: NOW });
  const embedder = wordHashEmbedder();
  const closest = await searchWith(embedder).closestTo('Drinks green tea');
  expect(idsOf(closest)).toEqual([same, near, further]);
  expect(embedder.embed).toHaveBeenCalledExactlyOnceWith(['Drinks green tea'], 'passage');

  const byWords = idsOf(await searchWith(NO_ANSWER).closestTo('Drinks green tea'));
  expect(byWords.slice(0, 2).sort()).toEqual([same, near]);
  expect(byWords[2]).toBe(further);
  expect(await searchWith(NO_ANSWER).closestTo('Plays chess')).toEqual([]);
});

databaseTest('the meaning model gets both ends of a long message, as a question', async () => {
  const id = await add({ text: 'Allergic to walnuts' });
  const embedder = wordHashEmbedder();
  const pasted = distinctWords(6);
  for (const text of [
    `am I allergic to walnuts? ${pasted}`,
    `${pasted} am I allergic to walnuts?`,
  ]) {
    expect(await idsFor(text, embedder, { meaningWithWord: 0 })).toEqual([id]);
    expect(await idsFor(text)).toEqual([id]);
  }
  for (const [texts, as] of embedder.embed.mock.calls) {
    expect(as).toBe('query');
    expect(texts).toHaveLength(1);
    expect(texts[0]?.length).toBeLessThanOrEqual(2000);
  }
});

databaseTest('no connection is held while the meaning model works', async () => {
  const embedder: Embedder = {
    embed: async () => {
      expect(pool.totalCount - pool.idleCount).toBe(0);
      return undefined;
    },
  };
  const id = await add({ text: 'Planted tomatoes on the balcony' });
  expect(await idsFor('tomatoes balcony', embedder)).toEqual([id]);
});

describe('with 2,000 memories', () => {
  /** The pool, which also keeps the plan of each lookup. */
  function explainingPool(plans: string[]): Pool {
    const connect = async () => {
      const client = await manyPool.connect();
      const query = async (text: string, values?: unknown[]) => {
        if (text.startsWith('with')) {
          const plan = await client.query(`explain ${text}`, values);
          plans.push(plan.rows.map((row) => row['QUERY PLAN']).join('\n'));
        }
        return client.query(text, values);
      };
      return new Proxy(client, {
        get(target, name) {
          if (name === 'query') return query;
          const member = Reflect.get(target, name);
          return typeof member === 'function' ? member.bind(target) : member;
        },
      }) as PoolClient;
    };
    return { connect } as unknown as Pool;
  }

  let manyPool: Pool;
  let dropMany: () => Promise<void>;

  // Adding the vectors of so many to their indexes takes seconds, so these tests share them.
  beforeAll(async () => {
    if (url === undefined) return;
    ({ pool: manyPool, drop: dropMany } = await createTestSchema(url));
    await searchTheIndexOnce(manyPool);
    await applyMigrations(manyPool);
    await addMany(2000, manyPool);
  }, 60_000);

  afterAll(async () => {
    if (url === undefined) return;
    await dropMany();
  });

  databaseTest('each lookup uses the indexes', async () => {
    const plans: string[] = [];
    const search = searchWith(wordHashEmbedder(), {}, explainingPool(plans));
    const message = { text: 'garden tomatoes balcony', sessionId: SESSION, now: NOW };
    const given = await search.forMessage(message);
    expect(given.length).toBeGreaterThan(1);
    expect(given.length).toBeLessThanOrEqual(8);
    expect(linesTokens(given)).toBeLessThanOrEqual(520);
    expect(await search.search({ query: 'garden tomatoes', limit: 5 })).toHaveLength(5);
    expect(await search.closestTo('Notes on garden and tomatoes')).toHaveLength(3);
    expect(plans).toHaveLength(3);
    for (const plan of plans) {
      for (const index of ['text_vector', 'words_vector', 'searchable_words', 'subjects']) {
        expect(plan).toContain(`memories_${index}_idx`);
      }
      expect(plan).not.toContain('JIT');
    }
  });

  databaseTest('one of them is found by what it alone says', async () => {
    const wanted = await manyPool.query('select id from memories where text like $1', [
      `% ${nameOf(777).slice(0, 10)},%`,
    ]);
    const text = `notes on swimming and lake by ${nameOf(777).slice(0, 10)}`;
    const message = { text, sessionId: SESSION, now: NOW };
    const [first] = await searchWith(NO_ANSWER, {}, manyPool).forMessage(message);
    expect(first?.id).toBe(wanted.rows[0].id);
    // Two of so many words can have one place in the vector, so another can come before it.
    const byMeaning = await searchWith(wordHashEmbedder(), {}, manyPool).forMessage(message);
    expect(idsOf(byMeaning)).toContain(wanted.rows[0].id);
  });

  databaseTest('a filter finds the only one it fits though all others are closer', async () => {
    const id = await insertTestMemory(manyPool, {
      text: 'Sells the lake house',
      kind: 'decision',
      subjects: ['house sale'],
      textVector: wordHashVector('Sells the lake house'),
    });
    const search = searchWith(wordHashEmbedder(), {}, manyPool);
    const query = 'notes and number since the year';
    for (const filter of [{ kind: 'decision' as const }, { subject: 'house sale' }]) {
      expect(idsOf(await search.search({ query, limit: 5, ...filter }))).toEqual([id]);
    }
  });

  const HOSTILE = [
    ['many short words', distinctWords(3)],
    ['many long words', distinctWords(20)],
    ['words that stand in every memory', TOPICS.flat().join(' ').repeat(700)],
    [
      'words like those',
      TOPICS.flat()
        .map((word) => `${word}s ${word}es`)
        .join(' ')
        .repeat(300),
    ],
    ['one word', 'a'.repeat(100_000)],
    ['two words that repeat', 'garden tomatoes '.repeat(6000)],
    ['words of one letter', [...'abcdefghijklmnopqrstuvwxyz0123456789'].join(' ').repeat(1400)],
    ['marks', `garden a${'\u0301\u0316'.repeat(50_000)}`],
    ['signs', `garden tomatoes ${"&|!:*()%_'\\".repeat(9000)}`],
    ['Bengali script', 'মীরার বাগানে টমেটো '.repeat(5000)],
  ] as const;

  const lookupsFor = (text: string, embedder: Embedder, onPool: Pool) => {
    const search = searchWith(embedder, {}, onPool);
    return [
      () => search.forMessage({ text, sessionId: SESSION, now: NOW }),
      () => search.search({ query: text, limit: 20 }),
      () => search.search({ query: text, kind: 'person', subject: 'garden 10', limit: 20 }),
      () => search.closestTo(text),
    ];
  };

  async function expectQuick(text: string, onPool: Pool) {
    for (const embedder of [wordHashEmbedder(), NO_ANSWER]) {
      for (const lookup of lookupsFor(text, embedder, onPool)) {
        const startedAt = performance.now();
        await lookup();
        expect(performance.now() - startedAt).toBeLessThan(1000);
      }
    }
  }

  databaseTest.each(HOSTILE)('no lookup takes long for %s', { timeout: 20_000 }, (_, text) =>
    expectQuick(text, manyPool),
  );

  databaseTest('nor with memories of full length', { timeout: 60_000 }, async () => {
    const words = TOPICS.flat().join(' ');
    await pool.query(
      `insert into memories (text, kind, subjects, search_words, created_at)
       select left(name || ' ' || $1, 300), 'person',
         array(select word || ' ' || substr(name, place::int * 4, 8) || ' matters'
           from unnest($2::text[]) with ordinality as topic (word, place)),
         left($1 || ' ' || name || ' ' || $1, 300), $3
       from (select md5(number::text) as name from generate_series(1, 2000) as number) as names`,
      [words, TOPICS.flat().slice(0, 5), NOW],
    );
    for (const [, text] of HOSTILE) await expectQuick(text, pool);
  });
});
