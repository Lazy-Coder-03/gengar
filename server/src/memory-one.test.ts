import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { NewMemory, Origin } from './memory.ts';
import { createMemories } from './memory-changes.ts';
import { MATCH_LIMITS } from './memory-match-limits.ts';
import { checkNewMemory } from './memory-origin.ts';
import { createMemoryReads, type OneMemory } from './memory-reads.ts';
import { createMemorySearch } from './memory-search.ts';
import { insertTestMemory } from './memory-test-rows.ts';
import { applyMigrations } from './migrate.ts';
import { createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const NOW = new Date('2027-02-01T09:00:00Z');
const LATER = new Date('2027-02-03T09:00:00Z');
const MESSAGE = 'I grow beans behind the old mill.';

// Each test saves several times, which takes longer beside other work.
vi.setConfig({ testTimeout: 30_000 });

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
async function remember(
  origin: Origin,
  text: string,
  members: Partial<NewMemory> = {},
  now = NOW,
): Promise<string> {
  const input: NewMemory = {
    text,
    kind: 'person',
    subjects: [],
    searchWords: '',
    quote: MESSAGE,
    ...members,
  };
  const saved = await memories.save(input, origin, now);
  if ('refused' in saved) throw new Error(saved.sentence);
  return saved.memory.id;
}

async function readOne(id: string): Promise<OneMemory> {
  const memory = await reads.one(id, LATER);
  if (!memory) throw new Error(`There is no memory ${id}`);
  return memory;
}

async function addEvent(memoryId: string, action: string, otherIds: string[] = []) {
  await pool.query(
    'insert into memory_events (memory_id, action, other_memory_ids, at) values ($1, $2, $3, $4)',
    [memoryId, action, otherIds, NOW],
  );
}

databaseTest('a current memory is read whole', async () => {
  const chat = await openChat();
  const laterChat = await openChat();
  const ladder = await remember(chat, 'Owns a ladder');
  const id = await remember(chat, 'Plans to paint the shed', {
    kind: 'plan',
    subjects: ['shed'],
    endsOn: '2027-03-31',
    links: [ladder],
  });
  // The same text said again in another chat is one more source.
  expect(await remember(laterChat, 'Plans to paint the shed', {}, LATER)).toBe(id);

  expect(await reads.one(id, LATER)).toEqual({
    id,
    placeId: id,
    text: 'Plans to paint the shed',
    kind: 'plan',
    topics: ['shed'],
    // Used once, and it does not fade before its day.
    strength: 0.75,
    isPinned: false,
    createdAt: NOW,
    linkedIds: [ladder],
    lastUsedAt: LATER,
    endsOn: '2027-03-31',
    state: 'current',
    newerId: null,
    olderVersions: 0,
    sources: [
      { chatId: laterChat.chatId, addedAt: LATER },
      { chatId: chat.chatId, addedAt: NOW },
    ],
    sourcesGone: null,
    history: [
      { what: 'came_up_again', at: LATER, before: [] },
      { what: 'learned', at: NOW, before: [] },
    ],
    historyCount: 2,
  });
});

databaseTest('only the 50 newest sources of this version are named', async () => {
  const chat = await openChat();
  const older = await remember(chat, 'Grows beans');
  const id = await remember(chat, 'Grows runner beans', { replaces: [older] });
  await pool.query(
    `with made as (
       insert into messages (chat_id, role, text)
       select $1::bigint, 'user', 'Beans' from generate_series(1, 55) returning id
     )
     insert into memory_sources (memory_id, chat_id, session_id, message_id, added_at)
     select $2::bigint, $1::bigint, '', id, $3::timestamptz + id * interval '1 second' from made`,
    [chat.chatId, id, LATER],
  );
  const { sources } = await readOne(id);
  expect(sources).toHaveLength(50);
  const times = sources.map(({ addedAt }) => addedAt.getTime());
  expect(times).toEqual(times.toSorted((one, other) => other - one));
  // The six oldest, the message of the save among them, are left out.
  const { rows } = await pool.query(
    'select added_at from memory_sources where memory_id = $1 order by added_at desc limit 1 offset 49',
    [id],
  );
  expect(sources.at(-1)?.addedAt).toEqual(rows[0].added_at);
  expect((await readOne(older)).sources).toEqual([{ chatId: chat.chatId, addedAt: NOW }]);
});

databaseTest('of sources with the same time the newer message comes first', async () => {
  const chat = await openChat();
  const secondChat = await openChat();
  const id = await remember(chat, 'Grows beans');
  await remember(secondChat, 'Grows beans');
  const { sources } = await readOne(id);
  expect(sources.map(({ chatId }) => chatId)).toEqual([secondChat.chatId, chat.chatId]);
});

databaseTest('the history of a replaced memory', async () => {
  const chat = await openChat();
  const ladder = await remember(chat, 'Owns a ladder');
  const first = await remember(chat, 'Grows beans', { links: [ladder] });
  await memories.setPinned(first, true, NOW);
  await memories.setPinned(first, false, NOW);
  const second = await remember(
    chat,
    'Grows runner beans',
    { replaces: [first], suggestPin: true },
    LATER,
  );
  await addEvent(second, 'kept');

  const { history, historyCount, olderVersions, placeId } = await readOne(second);
  expect(history).toEqual([
    { what: 'kept', at: NOW, before: [] },
    { what: 'pin_suggested', at: LATER, before: [] },
    { what: 'changed_in_chat', at: LATER, before: ['Grows beans'] },
    { what: 'unpinned', at: NOW, before: [] },
    { what: 'pinned', at: NOW, before: [] },
    { what: 'learned', at: NOW, before: [] },
  ]);
  expect({ historyCount, olderVersions, placeId }).toEqual({
    historyCount: 6,
    olderVersions: 1,
    placeId: first,
  });
});

databaseTest('two that became one', async () => {
  const chat = await openChat();
  const beans = await remember(chat, 'Grows beans');
  const plot = await remember(chat, 'Has a plot behind the mill');
  const joined = await remember(
    chat,
    'Grows beans behind the mill',
    { replaces: [beans, plot] },
    LATER,
  );
  const memory = await readOne(joined);
  expect(memory).toMatchObject({ olderVersions: 2, placeId: beans, historyCount: 3 });
  expect(memory.history[0]).toEqual({
    what: 'changed_in_chat',
    at: LATER,
    before: ['Grows beans', 'Has a plot behind the mill'],
  });
  expect(memory.history.slice(1).map(({ what }) => what)).toEqual(['learned', 'learned']);
});

databaseTest('a known memory that replaced another was changed in a chat', async () => {
  const chat = await openChat();
  const known = await remember(chat, 'Grows beans');
  const other = await remember(chat, 'Grows peas');
  expect(await remember(chat, 'Grows beans', { replaces: [other] }, LATER)).toBe(known);
  const { history } = await readOne(known);
  expect(history[0]).toEqual({ what: 'changed_in_chat', at: LATER, before: ['Grows peas'] });
});

databaseTest('a corrected memory names the text before', async () => {
  const id = await insertTestMemory(pool, { text: 'Grows beans' });
  const older = await insertTestMemory(pool, {
    text: 'Grows beams',
    replacedAt: NOW,
    replacedBy: id,
  });
  await addEvent(id, 'corrected', [older]);
  const { history } = await readOne(id);
  expect(history).toEqual([{ what: 'corrected', at: NOW, before: ['Grows beams'] }]);
});

databaseTest('a change whose older text was deleted is still a change', async () => {
  const chat = await openChat();
  const first = await remember(chat, 'Grows beans');
  const second = await remember(chat, 'Grows runner beans', { replaces: [first] });
  await pool.query('delete from memories where id = $1', [first]);
  const { history, olderVersions } = await readOne(second);
  expect(history).toEqual([{ what: 'changed_in_chat', at: NOW, before: [] }]);
  expect(olderVersions).toBe(0);
});

databaseTest('a long history is cut', async () => {
  const id = await insertTestMemory(pool);
  await addEvent(id, 'created');
  await pool.query(
    `insert into memory_events (memory_id, action, at)
     select $1, case when number % 2 = 1 then 'pinned' else 'unpinned' end, $2
     from generate_series(1, 204) as number order by number`,
    [id, NOW],
  );
  await addEvent(id, 'linked');
  await addEvent(id, 'repeated');
  const { history, historyCount } = await readOne(id);
  expect(historyCount).toBe(206);
  expect(history).toHaveLength(200);
  expect(history.slice(0, 3).map(({ what }) => what)).toEqual([
    'came_up_again',
    'unpinned',
    'pinned',
  ]);
});

databaseTest('an older version names the newer one', async () => {
  const chat = await openChat();
  const first = await remember(chat, 'Grows beans');
  const second = await remember(chat, 'Grows runner beans', { replaces: [first] });
  const third = await remember(chat, 'Grows runner beans and peas', { replaces: [second] });
  for (const id of [first, second]) {
    expect(await readOne(id)).toMatchObject({
      id,
      placeId: first,
      state: 'older',
      newerId: third,
      olderVersions: 2,
      historyCount: 3,
    });
  }
  expect(await readOne(third)).toMatchObject({ state: 'current', newerId: null });

  await pool.query('delete from memories where id = $1', [third]);
  for (const id of [first, second]) {
    expect(await readOne(id)).toMatchObject({ state: 'older', newerId: null, olderVersions: 1 });
  }
  expect(await reads.one(third, LATER)).toBeUndefined();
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

databaseTest('one memory is read as it is at one moment', async () => {
  const chat = await openChat();
  const first = await remember(chat, 'Grows beans');
  const second = await remember(chat, 'Grows runner beans', { replaces: [first] });
  const before = await readOne(second);
  const changing = readsWithChange(async () => {
    await remember(chat, 'Grows runner beans and peas', { replaces: [second] });
    await pool.query('delete from memories where id = $1', [first]);
  });
  expect(await changing.one(second, LATER)).toEqual(before);
  expect(await readOne(second)).not.toEqual(before);
});

databaseTest('a memory without a chat says why', async () => {
  const chat = await openChat();
  const kept = await remember(chat, 'Grows beans');
  expect((await readOne(kept)).sourcesGone).toBeNull();
  await store.finishReply({ replyId: chat.replyId, status: 'done' });
  await store.deleteChat(chat.chatId, { deletedMemoryIds: [], keptMemoryIds: [kept], now: LATER });
  expect(await readOne(kept)).toMatchObject({ sources: [], sourcesGone: 'chat_deleted' });

  const fact = await insertTestMemory(pool, { text: 'Speaks Bengali' });
  await addEvent(fact, 'from_fact');
  expect(await readOne(fact)).toMatchObject({ sources: [], sourcesGone: 'before_sources' });
  // The fact said again in a chat had a source, until the owner kept it at the delete of that chat.
  await addEvent(fact, 'kept');
  expect((await readOne(fact)).sourcesGone).toBe('chat_deleted');
});

databaseTest(
  'an older fact whose later chat was deleted is still from before the sources',
  async () => {
    const fact = await insertTestMemory(pool, { text: 'Grows beans' });
    await addEvent(fact, 'from_fact');
    const chat = await openChat();
    expect(await remember(chat, 'Grows beans')).toBe(fact);
    expect((await readOne(fact)).sourcesGone).toBeNull();
    await store.finishReply({ replyId: chat.replyId, status: 'done' });
    await store.deleteChat(chat.chatId, { deletedMemoryIds: [], keptMemoryIds: [], now: LATER });

    const { sources, sourcesGone, history } = await readOne(fact);
    expect({ sources, sourcesGone }).toEqual({ sources: [], sourcesGone: 'before_sources' });
    expect(history.map(({ what }) => what)).toEqual(['came_up_again', 'from_fact']);
  },
);

databaseTest('reading one memory has the same time limit', async () => {
  const id = await insertTestMemory(pool);
  for (const table of ['memories', 'memory_links', 'memory_sources', 'memory_events']) {
    const blocker = await pool.connect();
    await blocker.query(`begin; lock table ${table} in access exclusive mode`);
    await expect(reads.one(id, NOW), table).rejects.toMatchObject({ code: '57014' });
    await blocker.query('rollback');
    blocker.release();
  }
});

databaseTest('reading one counts as no use', async () => {
  const chat = await openChat();
  const id = await remember(chat, 'Grows beans');
  await pool.query('insert into session_memories values ($1, $2, $3)', [
    chat.sessionId,
    id,
    chat.replyId,
  ]);
  const before = await readUses();
  await readOne(id);
  expect(await readUses()).toEqual(before);
});

async function readUses() {
  const uses = await pool.query('select id, use_count, last_used_at from memories order by id');
  const given = await pool.query('select * from session_memories');
  return { uses: uses.rows, given: given.rows };
}
