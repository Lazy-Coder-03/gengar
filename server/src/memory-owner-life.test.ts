import { randomInt, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Origin } from './memory.ts';
import { ChatMemoriesChangedError, type ConfirmedMemories } from './memory-delete.ts';
import { createMemoryParts } from './memory-parts.ts';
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

async function deleteChat({ chatId, replyId }: Origin, now: Date): Promise<void> {
  await store.finishReply({ replyId, status: 'done' });
  let confirmed: ConfirmedMemories = { deletedMemoryIds: [], keptMemoryIds: [], now };
  for (;;) {
    try {
      return await store.deleteChat(chatId, confirmed);
    } catch (error) {
      if (!(error instanceof ChatMemoriesChangedError)) throw error;
      const { deleted } = error.memories;
      confirmed = {
        ...confirmed,
        deletedMemoryIds: deleted.map(({ id }) => id),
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

  async function deleteOneChat() {
    const origin = oneOf(chats);
    if (!origin) return;
    chats.splice(chats.indexOf(origin), 1);
    await deleteChat(origin, now);
    count('chat delete');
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
  }

  const steps = [say, save, save, save, save, pin, undo, deleteMemory, deleteMemory, deleteOneChat];
  await say();
  for (let number = 0; number < STEPS; number += 1) {
    now = new Date(now.getTime() + 60 * 60 * 1000);
    await oneOf(steps)?.();
    await expectRules();
  }
}

databaseTest(
  '200 lives of save, undo and delete in a drawn order',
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
      'save, repeat, save forgotten_message, undo, delete, delete refused, chat delete';
    for (const what of wanted.split(', ')) expect(counts.get(what), what).toBeGreaterThan(10);
  },
);

databaseTest('a delete that fails after its first write changes nothing', async () => {
  const { memories, ownerChanges } = createMemoryParts(pool);
  const chatId = await store.createChat();
  const { replyId, newSessionId } = await store.startReply({
    chatId,
    text: 'I keep bees behind the shed',
    sendId: randomUUID(),
    model: 'sonnet',
    effort: 'medium',
  });
  const origin = { chatId, replyId, sessionId: newSessionId ?? '' };
  const quote = 'I keep bees behind the shed';
  const input = {
    text: 'Keeps bees',
    kind: 'person' as const,
    subjects: [],
    searchWords: '',
    quote,
  };
  const saved = await memories.save(input, origin, START);
  if ('refused' in saved) throw new Error(saved.sentence);
  const read = async () => ({
    memories: await readMemories(),
    sources: (await pool.query('select * from memory_sources')).rows,
    events: (await pool.query('select * from memory_events')).rows,
    forgotten: (await pool.query('select * from forgotten_memory_messages')).rows,
  });
  const before = await read();
  // By then the messages are forgotten.
  await pool.query(`
    create function refuse() returns trigger language plpgsql as $$
    begin
      if not exists (select from forgotten_memory_messages) then
        raise exception 'Nothing is written yet';
      end if;
      raise exception 'Invented failure';
    end $$;
    create trigger refuse before delete on memories for each row execute function refuse()`);
  await expect(ownerChanges.delete(saved.memory.id, 0, START)).rejects.toThrow('Invented failure');
  expect(await read()).toEqual(before);
});
