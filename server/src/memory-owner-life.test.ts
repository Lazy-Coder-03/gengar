import { randomInt, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Origin } from './memory.ts';
import { ChatMemoriesChangedError, type ConfirmedMemories } from './memory-delete.ts';
import { createMemoryParts } from './memory-parts.ts';
import { insertTestMemory } from './memory-test-rows.ts';
import { applyMigrations } from './migrate.ts';
import { createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const START = new Date('2027-02-01T09:00:00Z');
const LIVES = 200;
const STEPS = 14;
// Few of each, so that texts, quotes and messages meet again.
const MESSAGES = ['I keep bees behind the shed', 'I sold my hens last week'];
const TEXTS = ['Keeps bees', 'Has hives', 'Has no hens'];

let pool: Pool;
let dropSchema: () => Promise<void>;
let store: Store;

beforeEach(async () => {
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  store = createStore(pool);
});

afterEach(async () => {
  if (url === undefined) return;
  await dropSchema();
});

/** Numbers from 0 to below 1, the same ones for the same seed (mulberry32). */
function drawsFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

type Row = { id: string; text: string; replaced_by: string | null; isCurrent: boolean };

async function readMemories(): Promise<Row[]> {
  const { rows } = await pool.query<Row>(
    `select id, text, replaced_by, replaced_at is null as "isCurrent" from memories order by id`,
  );
  return rows;
}

/** The memory and all that it replaced, walked here and not by the code under test. */
function historyOf(id: string, memories: Row[]): string[] {
  const older = memories.filter((memory) => memory.replaced_by === id);
  return [id, ...older.flatMap((memory) => historyOf(memory.id, memories))];
}

async function messagesBehind(memoryIds: string[]): Promise<string[]> {
  const { rows } = await pool.query(
    'select distinct message_id as id from memory_sources where memory_id = any($1::bigint[])',
    [memoryIds],
  );
  return rows.map(({ id }) => id);
}

/** Returns the ids of the memories that were asked about and kept. */
async function deleteChat(
  { chatId, replyId }: Origin,
  now: Date,
  isKept: () => boolean,
): Promise<string[]> {
  await store.finishReply({ replyId, status: 'done' });
  let confirmed: ConfirmedMemories = { deletedMemoryIds: [], keptMemoryIds: [], now };
  for (;;) {
    try {
      await store.deleteChat(chatId, confirmed);
      return confirmed.keptMemoryIds;
    } catch (error) {
      if (!(error instanceof ChatMemoriesChangedError)) throw error;
      const kept = error.memories.deleted.filter(isKept);
      const deleted = error.memories.deleted.filter((memory) => !kept.includes(memory));
      confirmed = {
        ...confirmed,
        deletedMemoryIds: deleted.map(({ id }) => id),
        keptMemoryIds: kept.map(({ id }) => id),
        pinnedMemoryIds: deleted.filter(({ isPinned }) => isPinned).map(({ id }) => id),
      };
    }
  }
}

async function playLife(draw: () => number, counts: Map<string, number>): Promise<void> {
  const { memories, ownerChanges } = createMemoryParts(pool);
  const chats: Origin[] = [];
  const goneIds: string[] = [];
  const forgottenIds = new Set<string>();
  // Kept once, or from the older facts, or a correction of such a one.
  const protectedIds = new Set<string>();
  let now = START;
  const oneOf = <Item>(items: Item[]): Item | undefined => items[Math.floor(draw() * items.length)];
  const count = (what: string) => counts.set(what, (counts.get(what) ?? 0) + 1);

  async function say() {
    const known = draw() < 0.5 ? oneOf(chats) : undefined;
    if (known) await store.finishReply({ replyId: known.replyId, status: 'done' });
    const chatId = known?.chatId ?? (await store.createChat());
    const { replyId, newSessionId } = await store.startReply({
      chatId,
      text: oneOf(MESSAGES) ?? '',
      sendId: randomUUID(),
      model: 'sonnet',
      effort: 'medium',
    });
    if (known) known.replyId = replyId;
    else chats.push({ chatId, replyId, sessionId: newSessionId ?? '' });
  }

  async function save() {
    const origin = oneOf(chats);
    if (!origin) return;
    const currentIds = (await readMemories()).filter((row) => row.isCurrent).map(({ id }) => id);
    const saved = await memories.save(
      {
        text: oneOf(TEXTS) ?? '',
        kind: 'person',
        subjects: [],
        searchWords: '',
        quote: oneOf(MESSAGES) ?? '',
        replaces: currentIds.filter(() => draw() < 0.3),
        links: currentIds.filter(() => draw() < 0.2),
      },
      origin,
      now,
    );
    if ('refused' in saved) count(`save ${saved.refused}`);
    else count(saved.isRepeat ? 'repeat' : 'save');
  }

  async function pin() {
    const row = oneOf(await readMemories());
    if (row) await memories.setPinned(row.id, draw() < 0.7, now);
  }

  async function undo() {
    const { rows } = await pool.query('select id, memory_id from memory_saves order by id desc');
    const record = draw() < 0.6 ? rows[0] : oneOf(rows);
    if (!record) return;
    const refusal = await memories.undo(record.memory_id, record.id, now);
    count(refusal ? 'undo refused' : 'undo');
  }

  async function deleteMemory() {
    const rows = await readMemories();
    const row = oneOf(rows);
    if (!row) return;
    const history = historyOf(row.id, rows);
    const messages = await messagesBehind(history);
    const isStale = draw() < 0.2;
    const olderVersions = history.length - (isStale ? 0 : 1);
    const refusal = await ownerChanges.delete(row.id, olderVersions, now);
    expect(refusal?.refused).toBe(row.isCurrent && !isStale ? undefined : 'changed');
    count(refusal ? 'delete refused' : 'delete');
    if (refusal) {
      expect(await readMemories()).toEqual(rows);
      return;
    }
    goneIds.push(...history);
    for (const id of messages) forgottenIds.add(id);
  }

  async function correctMemory() {
    const rows = await readMemories();
    const row = oneOf(rows);
    if (!row) return;
    const text = oneOf(TEXTS) ?? '';
    const messages = await messagesBehind([row.id]);
    const outcome = await ownerChanges.correct(row.id, text, now);
    let expected: string | undefined;
    if (rows.some((other) => other.isCurrent && other.text === text)) expected = 'same_text';
    if (row.text === text) expected = 'text';
    if (!row.isCurrent) expected = 'changed';
    expect('refused' in outcome ? outcome.refused : undefined).toBe(expected);
    count('refused' in outcome ? 'correction refused' : 'correction');
    if ('refused' in outcome) {
      expect(await readMemories()).toEqual(rows);
      return;
    }
    for (const id of messages) forgottenIds.add(id);
    if (protectedIds.has(row.id)) protectedIds.add(outcome.id);
  }

  async function deleteOneChat() {
    const origin = oneOf(chats);
    if (!origin) return;
    chats.splice(chats.indexOf(origin), 1);
    const current = (await readMemories()).filter((row) => row.isCurrent);
    const mustStay = current.filter(({ id }) => protectedIds.has(id));
    const keptIds = await deleteChat(origin, now, () => draw() < 0.4);
    count('chat delete');
    if (mustStay.length > 0) count('chat delete beside a protected memory');
    // Not asked about again, and still there.
    for (const { id } of mustStay) expect(keptIds).not.toContain(id);
    expect(await readMemories()).toEqual(
      expect.arrayContaining(mustStay.map((row) => expect.objectContaining(row))),
    );
    for (const id of keptIds) protectedIds.add(id);
  }

  async function expectRules() {
    const texts = (await readMemories()).filter((row) => row.isCurrent).map(({ text }) => text);
    expect(texts.toSorted()).toEqual([...new Set(texts)].toSorted());
    const gone = await pool.query('select id from memories where id = any($1::bigint[])', [
      goneIds,
    ]);
    expect(gone.rows).toEqual([]);
    const forgotten = await pool.query(
      'select message_id as id from forgotten_memory_messages order by message_id',
    );
    const left = await pool.query(
      'select id from messages where id = any($1::bigint[]) order by id',
      [[...forgottenIds]],
    );
    expect(forgotten.rows).toEqual(left.rows);
    // A repeat adds a source too, so the time of the source counts and not that of the memory.
    const learnedAgain = await pool.query(
      `select from memory_sources join forgotten_memory_messages using (message_id)
       where added_at > forgotten_at`,
    );
    expect(learnedAgain.rows).toEqual([]);
    const lostSources = await pool.query(
      `select from memory_events as events
         join memory_sources as older on older.memory_id = any(events.other_memory_ids)
       where events.action = 'corrected' and not exists (
         select from memory_sources as newer
         where newer.memory_id = events.memory_id and newer.message_id = older.message_id
       )`,
    );
    expect(lostSources.rows).toEqual([]);
  }

  const steps = [
    ...[say, save, save, save, save, pin, undo, correctMemory, correctMemory],
    ...[deleteMemory, deleteMemory, deleteOneChat],
  ];
  if (draw() < 0.5) {
    const factId = await insertTestMemory(pool, { text: TEXTS[1] });
    await pool.query(
      "insert into memory_events (memory_id, action, at) values ($1, 'from_fact', $2)",
      [factId, START],
    );
    protectedIds.add(factId);
  }
  await say();
  for (let number = 0; number < STEPS; number += 1) {
    now = new Date(now.getTime() + 60 * 60 * 1000);
    await oneOf(steps)?.();
    await expectRules();
  }
}

databaseTest(
  '200 lives of save, undo, correction and delete in a drawn order',
  { timeout: 240_000 },
  async () => {
    const seed = Number(process.env.MEMORY_LIFE_SEED ?? randomInt(2 ** 31));
    console.info(`The lives are drawn from MEMORY_LIFE_SEED=${seed}`);
    const draw = drawsFrom(seed);
    const counts = new Map<string, number>();
    for (let life = 0; life < LIVES; life += 1) {
      await playLife(draw, counts);
      await pool.query('truncate chats, memories, forgotten_memory_messages cascade');
    }
    // The rules mean little for a step that never came to pass.
    const wanted =
      'save, repeat, save forgotten_message, undo, correction, correction refused, delete, delete refused, chat delete, chat delete beside a protected memory';
    for (const what of wanted.split(', ')) expect(counts.get(what), what).toBeGreaterThan(10);
  },
);

async function saveOne() {
  const chatId = await store.createChat();
  const quote = 'I keep bees behind the shed';
  const { replyId, newSessionId } = await store.startReply({
    chatId,
    text: quote,
    sendId: randomUUID(),
    model: 'sonnet',
    effort: 'medium',
  });
  const origin = { chatId, replyId, sessionId: newSessionId ?? '' };
  const input = { text: 'Keeps bees', subjects: [], searchWords: '', quote };
  const { memories } = createMemoryParts(pool);
  const saved = await memories.save({ ...input, kind: 'person' }, origin, START);
  if ('refused' in saved) throw new Error(saved.sentence);
  return saved.memory.id;
}

async function readTables() {
  return {
    memories: (await pool.query('select * from memories')).rows,
    sources: (await pool.query('select * from memory_sources')).rows,
    events: (await pool.query('select * from memory_events')).rows,
    forgotten: (await pool.query('select * from forgotten_memory_messages')).rows,
  };
}

databaseTest.each([
  ['delete', 'delete on memories'],
  ['correction', 'insert on memory_events'],
  ['correction', 'update on memories'],
])('a %s that fails before its %s changes nothing', async (change, write) => {
  const id = await saveOne();
  const { ownerChanges } = createMemoryParts(pool);
  const before = await readTables();
  // By then the messages are forgotten.
  await pool.query(`
    create function refuse() returns trigger language plpgsql as $$
    begin
      if not exists (select from forgotten_memory_messages) then
        raise exception 'Nothing is written yet';
      end if;
      raise exception 'Invented failure';
    end $$;
    create trigger refuse before ${write} for each row execute function refuse()`);
  const changing =
    change === 'delete'
      ? ownerChanges.delete(id, 0, START)
      : ownerChanges.correct(id, 'Has hives', START);
  await expect(changing).rejects.toThrow('Invented failure');
  expect(await readTables()).toEqual(before);
});
