import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { NewMemory, Origin } from './memory.ts';
import { createMemories } from './memory-changes.ts';
import { MATCH_LIMITS } from './memory-match-limits.ts';
import { checkNewMemory } from './memory-origin.ts';
import { createMemoryReads } from './memory-reads.ts';
import { createMemorySearch } from './memory-search.ts';
import { insertTestMemory } from './memory-test-rows.ts';
import { loadYear } from './memory-year/load.ts';
import { madeUpYear, YEAR_END, YEAR_START } from './memory-year/year.ts';
import { applyMigrations } from './migrate.ts';
import { createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const NOW = new Date('2027-02-01T09:00:00Z');
const MESSAGE = 'I grow beans behind the old mill.';
const YEAR_MILLISECONDS = 1_500;

// Beside other work the inserts of a test can take long.
vi.setConfig({ testTimeout: 60_000 });

let pool: Pool;
let dropSchema: () => Promise<void>;
let store: Store;
let memories: ReturnType<typeof createMemories>;
let search: ReturnType<typeof createMemorySearch>;
let reads: ReturnType<typeof createMemoryReads>;

beforeEach(async () => {
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  store = createStore(pool);
  const embedder = { embed: async () => undefined };
  memories = createMemories({ pool, check: checkNewMemory, embedder });
  search = createMemorySearch(pool, embedder, MATCH_LIMITS);
  reads = createMemoryReads({ pool, search });
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (url === undefined) return;
  await dropSchema();
});

/** A chat of its own with the message of the owner, and the reply that runs. */
async function openChat(): Promise<Origin> {
  const chatId = await store.createChat();
  const { replyId, newSessionId } = await store.startReply({
    chatId,
    text: MESSAGE,
    sendId: randomUUID(),
    model: 'sonnet',
    effort: 'medium',
  });
  return { chatId, replyId, sessionId: newSessionId ?? '' };
}

/** Saves as the agent does. Returns the id of the memory. */
async function remember(origin: Origin, text: string, members: Partial<NewMemory> = {}) {
  const input: NewMemory = {
    text,
    kind: 'person',
    subjects: [],
    searchWords: '',
    quote: MESSAGE,
    ...members,
  };
  const saved = await memories.save(input, origin, NOW);
  if ('refused' in saved) throw new Error(saved.sentence);
  return saved.memory.id;
}

async function listedIds(): Promise<string[]> {
  return (await reads.all(NOW)).memories.map(({ id }) => id);
}

databaseTest('without memories the list is empty', async () => {
  expect(await reads.all(NOW)).toEqual({ memories: [], count: 0 });
});

databaseTest('a memory is listed with its members', async () => {
  const createdAt = new Date('2027-01-31T09:00:00Z');
  const id = await insertTestMemory(pool, {
    text: 'Keeps bees',
    kind: 'person',
    subjects: ['bees', 'garden'],
    searchWords: 'honey',
    isPinned: true,
    createdAt,
  });
  const row = {
    id,
    placeId: id,
    text: 'Keeps bees',
    kind: 'person',
    topics: ['bees', 'garden'],
    strength: 1,
    isPinned: true,
    createdAt,
    linkedIds: [],
  };
  expect(await reads.all(NOW)).toEqual({ memories: [row], count: 1 });
});

databaseTest('the strongest come first, then the newest, then the highest id', async () => {
  const older = new Date('2027-01-01T09:00:00Z');
  const newer = new Date('2027-01-02T09:00:00Z');
  const faded = await insertTestMemory(pool, { kind: 'plan', createdAt: older });
  const pinnedOlder = await insertTestMemory(pool, { isPinned: true, createdAt: older });
  const pinnedNewer = await insertTestMemory(pool, { isPinned: true, createdAt: newer });
  const pinnedNewerToo = await insertTestMemory(pool, { isPinned: true, createdAt: newer });
  const pinnedOlderToo = await insertTestMemory(pool, { isPinned: true, createdAt: older });
  const used = await insertTestMemory(pool, { useCount: 4, createdAt: older });

  const { memories: listed } = await reads.all(NOW);
  expect(listed.map(({ id }) => id)).toEqual([
    pinnedNewerToo,
    pinnedNewer,
    pinnedOlderToo,
    pinnedOlder,
    used,
    faded,
  ]);
  // An unused plan has half, and loses half of that in each 14 days.
  const ageDays = (Date.parse('2027-02-01T00:00:00+05:30') - older.getTime()) / 86_400_000;
  expect(listed.at(-1)?.strength).toBeCloseTo(0.5 * 0.5 ** (ageDays / 14), 10);
});

databaseTest(
  'a strength stays the same for a whole day, and a use changes it at once',
  async () => {
    const createdAt = new Date('2027-01-31T09:00:00Z');
    const plan = await insertTestMemory(pool, { kind: 'plan', createdAt });
    async function strengthsAt(time: string) {
      const now = new Date(time);
      const { memories: listed } = await reads.all(now);
      const one = await reads.one(plan, now);
      return [listed[0]?.strength, one?.strength];
    }

    const [first, ofOne] = await strengthsAt('2027-02-01T00:00:00+05:30');
    expect(first).toBeLessThan(0.5);
    expect(ofOne).toBe(first);
    expect(await strengthsAt('2027-02-01T23:59:59.999+05:30')).toEqual([first, first]);
    const [nextDay] = await strengthsAt('2027-02-02T00:00:00+05:30');
    expect(nextDay).toBeLessThan(first ?? 0);

    const usedAt = '2027-02-01T12:00:00+05:30';
    await pool.query('update memories set use_count = 1, last_used_at = $1', [usedAt]);
    expect(await strengthsAt('2027-02-01T12:00:01+05:30')).toEqual([0.75, 0.75]);
  },
);

databaseTest('a memory whose end day cannot be read has no strength', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const good = await insertTestMemory(pool, { text: 'Rows on Sundays' });
  const bad = await insertTestMemory(pool, {
    text: 'Moves one day',
    kind: 'plan',
    endsOn: 'infinity',
    isPinned: true,
  });
  const { memories: listed } = await reads.all(NOW);
  expect(listed.map(({ id }) => id)).toEqual([good, bad]);
  expect(listed[1]?.strength).toBe(0);
  expect(log.mock.calls).toEqual([[`The strength of memory ${bad} cannot be worked out (Error)`]]);
});

databaseTest('a history keeps the place of its first version', async () => {
  const chat = await openChat();
  const first = await remember(chat, 'Grows beans');
  const second = await remember(chat, 'Grows runner beans', { replaces: [first] });
  const other = await remember(chat, 'Has a plot behind the mill');
  const third = await remember(chat, 'Grows runner beans and peas', { replaces: [second] });
  const joined = await remember(chat, 'Grows beans and peas behind the mill', {
    replaces: [other, third],
  });
  const alone = await remember(chat, 'Owns a red wheelbarrow');

  const { memories: listed, count } = await reads.all(NOW);
  expect(count).toBe(2);
  expect(listed.map(({ id, placeId }) => ({ id, placeId }))).toEqual([
    { id: alone, placeId: alone },
    { id: joined, placeId: first },
  ]);
});

databaseTest('a known memory keeps its place when it replaces a newer one', async () => {
  const chat = await openChat();
  const known = await remember(chat, 'Grows beans');
  const newer = await remember(chat, 'Grows peas');
  expect(await remember(chat, 'Grows beans', { replaces: [newer] })).toBe(known);
  const { memories: listed } = await reads.all(NOW);
  expect(listed.map(({ id, placeId }) => ({ id, placeId }))).toEqual([
    { id: known, placeId: known },
  ]);
});

databaseTest('linked memories are named without replaced ones, at most 20', async () => {
  const chat = await openChat();
  const wheelbarrow = await remember(chat, 'Owns a red wheelbarrow');
  const ladder = await remember(chat, 'Owns a ladder');
  const beans = await remember(chat, 'Grows beans', { links: [ladder, wheelbarrow] });
  const linked = await reads.all(NOW);
  const linksOf = (id: string) => linked.memories.find((memory) => memory.id === id)?.linkedIds;
  expect(linksOf(beans)).toEqual([wheelbarrow, ladder]);
  expect(linksOf(ladder)).toEqual([beans]);

  const newLadder = await remember(chat, 'Owns a long ladder', { replaces: [ladder] });
  const { memories: listed } = await reads.all(NOW);
  const linkedToBeans = listed.find(({ id }) => id === beans)?.linkedIds;
  expect(linkedToBeans).toEqual([wheelbarrow, newLadder]);

  await pool.query(
    `with made as (
       insert into memories (text, kind, subjects, search_words, created_at)
       select 'Tool ' || number, 'person', '{}', '', $2 from generate_series(1, 25) as number
       returning id
     )
     insert into memory_links select $1::bigint, id from made`,
    [beans, NOW],
  );
  const { rows: tools } = await pool.query(
    "select id from memories where text like 'Tool %' order by id limit 18",
  );
  const many = (await reads.all(NOW)).memories.find(({ id }) => id === beans)?.linkedIds;
  expect(many).toEqual([wheelbarrow, newLadder, ...tools.map(({ id }) => id)]);
});

/** The reads on a connection on which the change is made right after the first select. */
function readsWithChange(change: () => Promise<unknown>) {
  let hasChanged = false;
  const connect = async () => {
    const client = await pool.connect();
    const query = client.query.bind(client) as (...values: unknown[]) => Promise<unknown>;
    const queryAndChange = async (...values: unknown[]) => {
      const result = await query(...values);
      if (!hasChanged && String(values[0]).startsWith('select')) {
        hasChanged = true;
        await change();
      }
      return result;
    };
    return Object.assign(client, { query: queryAndChange });
  };
  return createMemoryReads({ pool: { connect } as unknown as Pool, search });
}

databaseTest('a list holds the memories of one moment', async () => {
  const chat = await openChat();
  const first = await remember(chat, 'Grows beans');
  const ladder = await remember(chat, 'Owns a ladder');
  await remember(chat, 'Grows runner beans', { replaces: [first], links: [ladder] });
  const before = await reads.all(NOW);
  const changing = readsWithChange(async () => {
    await pool.query('delete from memories where id = $1', [first]);
    await remember(chat, 'Owns a long ladder', { replaces: [ladder] });
  });
  expect(await changing.all(NOW)).toEqual(before);
  expect(await reads.all(NOW)).not.toEqual(before);
});

databaseTest('the 2,000 strongest of more', async () => {
  // Each is a minute older than the one before it, so the last one is the weakest.
  await pool.query(
    `insert into memories (text, kind, subjects, search_words, created_at)
     select 'Plan ' || number, 'plan', '{}', '', $1::timestamptz - number * interval '1 minute'
     from generate_series(1, 2001) as number order by number desc`,
    [NOW],
  );
  const { memories: listed, count } = await reads.all(NOW);
  expect(count).toBe(2_001);
  expect(listed).toHaveLength(2_000);
  expect(listed[0]?.text).toBe('Plan 1');
  expect(listed.at(-1)?.text).toBe('Plan 2000');
});

databaseTest('a read that takes too long', async () => {
  const id = await insertTestMemory(pool);
  // A read waits for the lock on a table, so each statement that needs the table runs into its limit.
  for (const table of ['memories', 'memory_links']) {
    const blocker = await pool.connect();
    await blocker.query(`begin; lock table ${table} in access exclusive mode`);
    const startedAt = performance.now();
    await expect(reads.all(NOW)).rejects.toMatchObject({ code: '57014' });
    const milliseconds = performance.now() - startedAt;
    expect(milliseconds).toBeGreaterThan(1_400);
    expect(milliseconds).toBeLessThan(5_000);
    await blocker.query('rollback');
    blocker.release();
  }
  expect(await listedIds()).toEqual([id]);
});

databaseTest('a year is read in time', async () => {
  // New rows have no statistics yet, and Postgres then plans a read at its worst.
  await pool.query('alter table memories set (autovacuum_enabled = false)');
  await pool.query('alter table memory_links set (autovacuum_enabled = false)');
  const embedder = { embed: async (texts: string[]) => texts.map(vectorOf) };
  await loadYear({ pool, embedder }, madeUpYear(1).slice(0, 2_000), { now: YEAR_START });
  // Few facts of the made-up year change, so each memory gets an older version and two links.
  await pool.query(
    `insert into memories
       (text, kind, subjects, search_words, created_at, replaced_at, replaced_by)
     select 'Before: ' || left(text, 200), kind, subjects, '', created_at, created_at, id
     from memories where replaced_at is null`,
  );
  await pool.query(
    `insert into memory_links
     select one.id, other.id from memories as one join memories as other
       on other.id in (one.id + 1, one.id + 7)
     where one.replaced_at is null and other.replaced_at is null`,
  );

  const startedAt = performance.now();
  const { memories: listed, count } = await reads.all(YEAR_END);
  const milliseconds = performance.now() - startedAt;
  console.log(`${count} memories with their history were read in ${milliseconds.toFixed(0)} ms.`);
  expect(count).toBeGreaterThan(1_900);
  expect(listed).toHaveLength(count);
  expect(milliseconds).toBeLessThan(YEAR_MILLISECONDS);
});

/** Any vectors do, as long as they differ. */
function vectorOf(text: string): number[] {
  return Array.from({ length: 384 }, (_, place) => 1 + (text.charCodeAt(place % text.length) % 31));
}

databaseTest('a search gives current memories as rows, the best first', async () => {
  const chat = await openChat();
  const first = await remember(chat, 'Grows beans');
  const ladder = await remember(chat, 'Owns a ladder');
  const beans = await remember(chat, 'Grows runner beans', {
    replaces: [first],
    links: [ladder],
    subjects: ['garden'],
  });
  const best = await remember(chat, 'Runner beans need a pole');
  await pool.query('update memories set is_pinned = true where id = $1', [beans]);

  // One that is not pinned fades, so its strength tells at what time it was worked out.
  const monthLater = new Date('2027-03-01T09:00:00Z');
  const found = await reads.search('runner beans pole', monthLater);
  expect(found.map(({ id }) => id)).toEqual([best, beans]);
  const { memories: listed } = await reads.all(monthLater);
  expect(found[0]).toEqual(listed.find(({ id }) => id === best));
  expect(found[1]).toEqual(listed.find(({ id }) => id === beans));
  expect(found[1]).toMatchObject({ placeId: first, strength: 1, linkedIds: [ladder] });
  expect(await reads.search('zeppelin', NOW)).toEqual([]);
});

databaseTest('a memory that is replaced or deleted during a search is left out', async () => {
  const chat = await openChat();
  const replaced = await remember(chat, 'Grows beans');
  const deleted = await remember(chat, 'Grows peas');
  const staying = await remember(chat, 'Grows leeks');
  const changing = createMemoryReads({
    pool,
    search: {
      async search(request) {
        const found = await search.search(request);
        expect(found).toHaveLength(3);
        await remember(chat, 'Grows runner beans', { replaces: [replaced] });
        await pool.query('delete from memories where id = $1', [deleted]);
        return found;
      },
    },
  });
  expect((await changing.search('grows', NOW)).map(({ id }) => id)).toEqual([staying]);
});

databaseTest('with the meaning model only a query of blanks finds nothing', async () => {
  const textVector = Array(384).fill(0.05);
  const id = await insertTestMemory(pool, { text: 'Keeps bees', textVector });
  // As far from the memory as can be.
  const embedder = { embed: async () => [Array(384).fill(-0.05)] };
  const withModel = createMemoryReads({
    pool,
    search: createMemorySearch(pool, embedder, MATCH_LIMITS),
  });
  expect(await withModel.search('zeppelin', NOW)).toMatchObject([{ id }]);
  expect(await withModel.search('   ', NOW)).toEqual([]);
});

databaseTest('a search gives at most 20', async () => {
  await pool.query(
    `insert into memories (text, kind, subjects, search_words, created_at)
     select 'Bean bed ' || number, 'project', '{}', '', $1 from generate_series(1, 25) as number`,
    [NOW],
  );
  expect(await reads.search('bean', NOW)).toHaveLength(20);
});

databaseTest('the search works before the meaning model is set up', async () => {
  const byText = await insertTestMemory(pool, { text: 'Keeps a tandem in the shed' });
  const byTopic = await insertTestMemory(pool, { text: 'Rows on Sundays', subjects: ['sport'] });
  const idsFor = async (query: string) => (await reads.search(query, NOW)).map(({ id }) => id);
  expect(await idsFor('tandem')).toEqual([byText]);
  expect(await idsFor('sport')).toEqual([byTopic]);
});

databaseTest('a hostile query is answered in time', async () => {
  await insertTestMemory(pool, { text: 'Keeps bees' });
  const queries = {
    marks: 'a\u0301\u0316\u0327'.padEnd(300, '\u0301\u0316\u0327'),
    'one letter': 'a'.repeat(300),
    blanks: ' '.repeat(300),
    'a NUL and half a character': '\u0000\ud800'.repeat(150),
  };
  for (const [name, query] of Object.entries(queries)) {
    const startedAt = performance.now();
    expect(await reads.search(query, NOW), name).toEqual([]);
    expect(performance.now() - startedAt, name).toBeLessThan(2_000);
  }
});

databaseTest('a search of the page counts as no use', async () => {
  const chat = await openChat();
  const id = await remember(chat, 'Grows beans');
  await remember(chat, 'Grows peas');
  await pool.query('insert into session_memories values ($1, $2, $3)', [
    chat.sessionId,
    id,
    chat.replyId,
  ]);
  const before = await readUses();
  for (let count = 0; count < 50; count += 1) {
    expect(await reads.search('grows', NOW)).toHaveLength(2);
  }
  expect(await readUses()).toEqual(before);
});

databaseTest('reading counts as no use', async () => {
  const chat = await openChat();
  const id = await remember(chat, 'Grows beans');
  await pool.query('insert into session_memories values ($1, $2, $3)', [
    chat.sessionId,
    id,
    chat.replyId,
  ]);
  const before = await readUses();
  await reads.all(NOW);
  expect(await readUses()).toEqual(before);
});

async function readUses() {
  const uses = await pool.query('select id, use_count, last_used_at from memories order by id');
  const given = await pool.query('select * from session_memories');
  return { uses: uses.rows, given: given.rows };
}
