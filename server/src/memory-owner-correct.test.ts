import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Embedder, NewMemory, Origin, Refusal } from './memory.ts';
import { createMemories } from './memory-changes.ts';
import { ChatMemoriesChangedError, type ConfirmedMemories } from './memory-delete.ts';
import { MATCH_LIMITS } from './memory-match-limits.ts';
import { createMemoryNotes } from './memory-notes.ts';
import { checkNewMemory } from './memory-origin.ts';
import { createOwnerChanges } from './memory-owner.ts';
import { createMemoryReads } from './memory-reads.ts';
import { createMemorySearch } from './memory-search.ts';
import { insertTestMemory } from './memory-test-rows.ts';
import { applyMigrations } from './migrate.ts';
import { createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const NOW = new Date('2027-02-01T09:00:00Z');
const LATER = new Date('2027-02-03T09:00:00Z');
const MANY_ROUNDS = { timeout: 90_000 };
const UNKNOWN = { refused: 'unknown_memory', sentence: 'Not saved: this memory does not exist.' };
const CHANGED = {
  refused: 'changed',
  sentence: 'Not saved: this memory was changed since it was read.',
};
const SAME_TEXT = {
  refused: 'same_text',
  sentence: 'Not saved: another memory already says this.',
};
const NO_MODEL: Embedder = { embed: async () => undefined };

// Each test saves many times, which takes longer beside other work, and so does the wait for a lock.
vi.setConfig({ testTimeout: 20_000, expect: { poll: { timeout: 10_000 } } });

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
  vi.restoreAllMocks();
  if (url === undefined) return;
  await dropSchema();
});

function memories() {
  return createMemories({ pool, check: checkNewMemory, embedder: NO_MODEL });
}

function search() {
  return createMemorySearch(pool, NO_MODEL, MATCH_LIMITS);
}

function correct(id: string, text: string, embedder = NO_MODEL) {
  return createOwnerChanges({ pool, embedder }).correct(id, text, LATER);
}

async function corrected(id: string, text: string, embedder = NO_MODEL): Promise<string> {
  const outcome = await correct(id, text, embedder);
  if ('refused' in outcome) throw new Error(outcome.sentence);
  return outcome.id;
}

type Said = { origin: Origin; messageId: string; text: string };

/** The owner says it, in a chat of its own or in one whose reply has ended, and the reply runs. */
async function say(text: string, inChat?: Said): Promise<Said> {
  const chatId = inChat?.origin.chatId ?? (await store.createChat());
  const { userMessageId, replyId, newSessionId } = await store.startReply({
    chatId,
    text,
    sendId: randomUUID(),
    model: 'sonnet',
    effort: 'medium',
  });
  const sessionId = newSessionId ?? inChat?.origin.sessionId ?? '';
  return { origin: { chatId, replyId, sessionId }, messageId: userMessageId, text };
}

async function endReply({ origin }: Said): Promise<void> {
  await store.finishReply({ replyId: origin.replyId, status: 'done' });
}

/** Saves a memory from what was said. */
function saveFrom(said: Said, text: string, members: Partial<NewMemory> = {}) {
  const input: NewMemory = {
    text,
    kind: 'person',
    subjects: [],
    searchWords: '',
    quote: said.text,
  };
  return memories().save({ ...input, ...members }, said.origin, NOW);
}

async function remember(said: Said, text = said.text, members: Partial<NewMemory> = {}) {
  const saved = await saveFrom(said, text, members);
  if ('refused' in saved) throw new Error(saved.sentence);
  return saved.memory.id;
}

async function undoNewest(memoryId: string): Promise<Refusal | undefined> {
  const { rows } = await pool.query(
    'select id from memory_saves where memory_id = $1 order by id desc limit 1',
    [memoryId],
  );
  return memories().undo(memoryId, rows[0].id, LATER);
}

async function readTables() {
  const tables: Record<string, unknown[]> = {};
  for (const table of [
    'memories',
    'memory_sources',
    'memory_events',
    'memory_links',
    'forgotten_memory_messages',
  ]) {
    tables[table] = (await pool.query(`select * from ${table} order by 1, 2`)).rows;
  }
  return tables;
}

async function readRow(id: string) {
  const { rows } = await pool.query('select * from memories where id = $1', [id]);
  return rows[0];
}

async function sourcesOf(id: string) {
  const { rows } = await pool.query(
    `select chat_id, session_id, message_id, added_at from memory_sources
     where memory_id = $1 order by message_id`,
    [id],
  );
  return rows;
}

async function currentTexts(): Promise<string[]> {
  const { rows } = await pool.query(
    'select text from memories where replaced_at is null order by id',
  );
  return rows.map(({ text }) => text);
}

async function forgottenIds(): Promise<string[]> {
  const { rows } = await pool.query(
    'select message_id as id from forgotten_memory_messages order by message_id',
  );
  return rows.map(({ id }) => id);
}

/** What each waiting query of this test's schema waits for. */
async function waitingFor(): Promise<string[]> {
  const { rows } = await pool.query(
    `select activity.wait_event as event from pg_stat_activity as activity
     where activity.wait_event_type = 'Lock' and exists (
       select from pg_locks join pg_class on pg_class.oid = pg_locks.relation
       where pg_locks.pid = activity.pid and relnamespace = current_schema()::regnamespace)`,
  );
  return rows.map(({ event }) => event);
}

/** The rows of the table that nobody has locked for a write or for keeping them. */
async function freeIds(table: 'memories' | 'messages' | 'chats'): Promise<string[]> {
  const { rows } = await pool.query(`select id from ${table} order by id for update skip locked`);
  return rows.map(({ id }) => id);
}

/** Runs the work in a transaction of the test, which ends when the work has. */
async function holding<Result>(work: (client: PoolClient) => Promise<Result>): Promise<Result> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    return await work(client);
  } finally {
    // Closing the connection lets go of the locks, also when an expectation failed.
    client.release(true);
  }
}

databaseTest('a correction changes the text and nothing else', async () => {
  const friend = await remember(await say('Has a friend next door'));
  const older = await remember(await say('Flies in spring'));
  const said = await say('Flies to Goa in March');
  const id = await remember(said, undefined, {
    kind: 'plan',
    subjects: ['Goa', 'travel'],
    searchWords: 'holiday beach',
    endsOn: '2027-03-31',
    replaces: [older],
    links: [friend],
    suggestPin: true,
  });
  const again = await say('Yes, Goa in March');
  await remember(again, 'Flies to Goa in March');
  const before = await readRow(id);
  expect(before).toMatchObject({ use_count: 1, last_used_at: NOW, pin_suggested_at: NOW });

  const newId = await corrected(id, 'Flies to  Goa\nin May');
  const { searchable_words: _old, ...kept } = before;
  const { searchable_words: _new, ...after } = await readRow(newId);
  expect(after).toEqual({ ...kept, id: newId, text: 'Flies to Goa in May' });
  expect(await readRow(id)).toEqual({ ...before, replaced_at: LATER, replaced_by: newId });
  expect(await sourcesOf(newId)).toEqual(await sourcesOf(id));
  expect(await sourcesOf(newId)).toHaveLength(2);
  const events = await pool.query(
    'select action, other_memory_ids, at from memory_events where memory_id = $1',
    [newId],
  );
  expect(events.rows).toEqual([{ action: 'corrected', other_memory_ids: [id], at: LATER }]);
  const read = await createMemoryReads({ pool, search: search() }).one(newId, LATER);
  expect(read).toMatchObject({ placeId: older, linkedIds: [friend], olderVersions: 2 });
  expect(read?.history[0]).toEqual({
    what: 'corrected',
    at: LATER,
    before: ['Flies to Goa in March'],
  });
});

databaseTest('a pin goes over to the corrected memory', async () => {
  const id = await remember(await say('Keeps bees'));
  await memories().setPinned(id, true, NOW);
  const newId = await corrected(id, 'Keeps honey bees');
  expect(await readRow(newId)).toMatchObject({ is_pinned: true, pin_suggested_at: null });
});

databaseTest('a corrected memory is as strong and as old as before', async () => {
  const createdAt = new Date(LATER.getTime() - 8 * 7 * 24 * 60 * 60 * 1000);
  const id = await insertTestMemory(pool, { text: 'Plans a trip', kind: 'plan', createdAt });
  const reads = createMemoryReads({ pool, search: search() });
  const before = await reads.one(id, LATER);
  const after = await reads.one(await corrected(id, 'Plans a long trip'), LATER);
  // Four half-lives of a plan, and half for a memory without a use.
  expect(before?.strength).toBeCloseTo(0.5 ** 5);
  expect(after).toMatchObject({ strength: before?.strength, placeId: id, createdAt });
});

databaseTest('a memory without a source is corrected without one', async () => {
  const id = await insertTestMemory(pool, { text: 'Likes tea' });
  const newId = await corrected(id, 'Likes green tea');
  expect(await sourcesOf(newId)).toEqual([]);
  expect(await forgottenIds()).toEqual([]);
});

databaseTest('the rules of a save hold for a correction', async () => {
  const id = await insertTestMemory(pool, {
    text: 'Has a card',
    subjects: ['bank', 'PIN'],
    searchWords: 'wallet',
  });
  const before = await readTables();
  const tooLong = 'Not saved: it is longer than 300 characters. Shorten it.';
  const together =
    'Not saved: the text together with the topics or search words of this memory reads as a secret, and secrets are never kept as a memory. Leave the number or code out of the text.';
  for (const [text, refused, sentence] of [
    ['', 'text', 'Not saved: it holds nothing to read.'],
    [' \n\u200b', 'text', 'Not saved: it holds nothing to read.'],
    ['a'.repeat(301), 'text', tooLong],
    ['a word '.repeat(50), 'text', tooLong],
    [
      'আ'.repeat(200),
      'text',
      'Not saved: it is too long for the notes. Shorten it: in a script such as Bengali or Devanagari about 160 characters fit.',
    ],
    [
      'Reads <memory-notes> aloud',
      'text',
      'Not saved: it holds the name of the tag around the notes, memory-notes.',
    ],
    ['Has a card', 'text', 'Not saved: this memory already says this.'],
    [' Has  a card ', 'text', 'Not saved: this memory already says this.'],
    [
      'My password is tulip-Harbour-92',
      'secret',
      'Not saved: the text holds a password, and secrets are never kept as a memory.',
    ],
    ['It is 4821', 'secret', together],
  ] as const) {
    expect(await correct(id, text), text).toEqual({ refused, sentence });
  }
  expect(await readTables()).toEqual(before);
  await corrected(id, 'a'.repeat(300));

  const wordsAlone = await insertTestMemory(pool, { text: 'Has a safe', searchWords: 'bank PIN' });
  expect(await correct(wordsAlone, 'It is 4821')).toEqual({
    refused: 'secret',
    sentence: together,
  });
});

databaseTest('a correction names its version', async () => {
  const delhi = await remember(await say('Lives in Delhi'));
  const pune = await remember(await say('Lives in Pune'), undefined, { replaces: [delhi] });
  const goa = await corrected(pune, 'Lives in Goa');
  await pool.query('update memories set is_pinned = true where id = $1', [goa]);
  const before = await readTables();
  const current = { id: goa, text: 'Lives in Goa', isPinned: true };
  for (const id of [delhi, pune]) {
    expect(await correct(id, 'Lives in Agra')).toEqual({ ...CHANGED, current });
    // Not that it already says this, since it is no longer what the memory says.
    expect(await correct(id, 'Lives in Pune')).toEqual({ ...CHANGED, current });
  }
  for (const id of ['999', '0', '9'.repeat(18)]) {
    expect(await correct(id, 'Lives in Agra')).toEqual(UNKNOWN);
  }
  expect(await readTables()).toEqual(before);

  // As the delete of a chat leaves an older version from another one.
  await pool.query('delete from memories where id = $1', [goa]);
  expect(await correct(pune, 'Lives in Agra')).toEqual({ ...CHANGED, current: null });
});

databaseTest('another memory already says this', async () => {
  const bees = await remember(await say('Keeps bees'));
  const wasps = await remember(await say('Keeps wasps'));
  const before = await readTables();
  expect(await correct(wasps, 'Keeps bees')).toEqual(SAME_TEXT);
  expect(await readTables()).toEqual(before);

  // Once nobody says it any more, it is free.
  const hens = await corrected(bees, 'Keeps hens');
  await corrected(wasps, 'Keeps bees');
  // So is what the memory itself said before.
  await corrected(hens, 'Keeps ducks');
  expect(await currentTexts()).toEqual(['Keeps bees', 'Keeps ducks']);
});

databaseTest.each([true, false])(
  'another memory already says this after an undo at the same moment, undo first: %s',
  async (isUndoFirst) => {
    const bees = await remember(await say('Keeps bees'));
    const hives = await remember(await say('Has hives'), undefined, { replaces: [bees] });
    const wasps = await remember(await say('Keeps wasps'));
    const [undone, outcome] = await holding(async (client) => {
      const held = isUndoFirst ? hives : wasps;
      await client.query('select from memories where id = $1 for update', [held]);
      const startUndo = () => undoNewest(hives);
      const startCorrection = () => correct(wasps, 'Keeps bees');
      let undoing: ReturnType<typeof startUndo>;
      let correcting: ReturnType<typeof startCorrection>;
      if (isUndoFirst) {
        undoing = startUndo();
        await expect.poll(waitingFor).toHaveLength(1);
        correcting = startCorrection();
      } else {
        correcting = startCorrection();
        await expect.poll(waitingFor).toHaveLength(1);
        undoing = startUndo();
      }
      // The second one waits for the text that the first holds.
      await expect
        .poll(async () => (await waitingFor()).toSorted())
        .toEqual(['advisory', 'transactionid']);
      await client.query('commit');
      return Promise.all([undoing, correcting]);
    });
    if (isUndoFirst) {
      expect(undone).toBeUndefined();
      expect(outcome).toEqual(SAME_TEXT);
      expect(await currentTexts()).toEqual(['Keeps bees', 'Keeps wasps']);
    } else {
      expect(undone).toMatchObject({ refused: 'not_latest' });
      expect(outcome).toEqual({ id: expect.any(String) });
      expect(await currentTexts()).toEqual(['Has hives', 'Keeps bees']);
    }
  },
);

databaseTest('the old text does not come back from its old message', async () => {
  const older = await say('Lives in Delhi');
  const olderId = await remember(older);
  const said = await say('Lives in Pune');
  const id = await remember(said, undefined, { replaces: [olderId] });
  const newId = await corrected(id, 'Lives in Goa');
  // Only those of the version that was corrected.
  expect(await forgottenIds()).toEqual([said.messageId]);
  for (const text of ['Lives in Pune', 'Has moved']) {
    for (const replaces of [[], [newId]]) {
      expect(await saveFrom(said, text, { replaces })).toMatchObject({
        refused: 'forgotten_message',
      });
    }
  }
  expect(await currentTexts()).toEqual(['Lives in Goa']);

  await endReply(said);
  await remember(await say('Lives in Pune', said), undefined, { replaces: [newId] });
  expect(await currentTexts()).toEqual(['Lives in Pune']);
});

databaseTest('a session gets the corrected memory', async () => {
  const notes = createMemoryNotes({ pool, search: { forMessage: async () => [] } });
  const id = await remember(await say('Lives in Delhi'));
  const listening = await say('Good morning');
  const { sessionId, replyId } = listening.origin;
  const first = { sessionId, replyId, isNewSession: true, text: listening.text, now: NOW };
  expect(await notes.forReply(first)).toContain('Lives in Delhi');
  await endReply(listening);
  await notes.replyEnded(listening.origin, NOW);

  const newId = await corrected(id, 'Lives in Pune');
  const next = await say('Thank you', listening);
  const told = await notes.forReply({
    ...first,
    replyId: next.origin.replyId,
    isNewSession: false,
    text: next.text,
  });
  expect(told).toContain(`\nNo longer valid, do not use: m${id}\n`);
  expect(told).toContain(`[m${newId}] person, 2027-02-01: Lives in Pune`);
  expect(told).not.toContain('Delhi');
});

databaseTest('a chat delete after a correction', async () => {
  const said = await say('Lives in Delhi');
  const id = await remember(said);
  const newId = await corrected(id, 'Lives in Pune');
  await endReply(said);
  const { chatId } = said.origin;
  const lists = await store.readChatMemories(chatId);
  expect(lists).toMatchObject({ deleted: [{ id: newId, text: 'Lives in Pune' }], staying: [] });
  expect(lists?.deleted).toHaveLength(1);
  await store.deleteChat(chatId, { deletedMemoryIds: [newId], keptMemoryIds: [], now: LATER });
  const tables = await readTables();
  expect(Object.values(tables).flat()).toEqual([]);
});

databaseTest('a corrected memory is found', async () => {
  const id = await remember(await say('Keeps bees'), undefined, { searchWords: 'honey' });
  const newId = await corrected(id, 'Keeps wasps');
  const found = async (query: string) =>
    (await search().search({ query, limit: 5 })).map((memory) => memory.id);
  expect(await found('wasps')).toEqual([newId]);
  expect(await found('honey')).toEqual([newId]);
  expect(await found('bees')).toEqual([]);

  const vector = Array(384).fill(0.05);
  const asked: unknown[] = [];
  const embedder: Embedder = {
    async embed(texts, as) {
      // Another connection sees the new text, so nothing is locked while the model works.
      asked.push({ texts, as, current: await currentTexts() });
      return texts.map(() => vector);
    },
  };
  const newest = await corrected(newId, 'Keeps hornets', embedder);
  expect(asked).toEqual([
    { texts: ['Keeps hornets', 'honey'], as: 'passage', current: ['Keeps hornets'] },
  ]);
  const row = await readRow(newest);
  expect(row.text_vector).not.toBeNull();
  expect(row.words_vector).not.toBeNull();
  expect((await readRow(newId)).text_vector).toBeNull();
});

databaseTest('a correction is stored when the meaning model fails', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const id = await remember(await say('Keeps bees'));
  const embedder = { embed: () => Promise.reject(new Error('Keeps wasps')) };
  await corrected(id, 'Keeps wasps', embedder);
  expect(await currentTexts()).toEqual(['Keeps wasps']);
  expect(log.mock.calls).toEqual([['Could not store the vectors of a memory (Error)']]);
});

databaseTest('a correction locks in the order of a save', async () => {
  const friend = await remember(await say('Has a friend next door'));
  const said = await say('Lives in Delhi');
  const id = await remember(said, undefined, { links: [friend] });
  const other = await remember(await say('Keeps bees'));
  const correcting = await holding(async (client) => {
    await client.query('select from memories where id = $1 for update', [friend]);
    const started = correct(id, 'Lives in Pune');
    await expect.poll(waitingFor).toEqual(['transactionid']);
    // The linked one has the lower id, so the memory itself is not locked yet.
    expect(await freeIds('memories')).toEqual([id, other]);
    expect(await freeIds('messages')).not.toContain(said.messageId);
    expect(await freeIds('chats')).not.toContain(said.origin.chatId);
    return { started };
  });
  expect(await correcting.started).toEqual({ id: expect.any(String) });
});

databaseTest(
  'a link that comes while the correction waits is locked before it goes on',
  async () => {
    const friend = await remember(await say('Has a friend next door'));
    const id = await remember(await say('Lives in Delhi'));
    let correcting: ReturnType<typeof correct> | undefined;
    await holding(async (linking) => {
      await linking.query('select from memories where id = $1 for no key update', [id]);
      correcting = correct(id, 'Lives in Pune');
      await expect.poll(waitingFor).toEqual(['transactionid']);
      await linking.query('insert into memory_links values ($1, $2)', [friend, id]);
      await holding(async (client) => {
        await client.query('select from memories where id = $1 for no key update', [friend]);
        await linking.query('commit');
        // It has let go of the memory and waits for the friend, whose id is lower.
        await expect.poll(() => freeIds('memories')).toEqual([id]);
        await expect.poll(waitingFor).toEqual(['transactionid']);
      });
    });
    const outcome = await correcting;
    if (!outcome || 'refused' in outcome) throw new Error('The correction was refused');
    const { rows } = await pool.query('select * from memory_links order by linked_memory_id');
    expect(rows).toEqual([
      { memory_id: friend, linked_memory_id: id },
      { memory_id: friend, linked_memory_id: outcome.id },
    ]);
  },
);

databaseTest('a source that comes while the correction waits is locked and copied', async () => {
  const said = await say('Lives in Delhi');
  const id = await remember(said);
  const again = await say('Still in Delhi');
  let correcting: ReturnType<typeof correct> | undefined;
  await holding(async (keeping) => {
    await keeping.query('select from memories where id = $1 for no key update', [id]);
    correcting = correct(id, 'Lives in Pune');
    await expect.poll(waitingFor).toEqual(['transactionid']);
    const { chatId, sessionId } = again.origin;
    await pool.query('insert into memory_sources values ($1, $2, $3, $4, $5)', [
      id,
      chatId,
      sessionId,
      again.messageId,
      NOW,
    ]);
    await holding(async (client) => {
      await client.query('select from messages where id = $1 for no key update', [again.messageId]);
      // As the start of a reply holds it.
      await client.query('select from chats where id = $1 for update', [chatId]);
      // Only now, so that the correction cannot be past the chat before it is locked.
      await keeping.query('commit');
      // It has let go of the memory and waits for the chat, which is locked before the memories.
      await expect.poll(() => freeIds('memories')).toEqual([id]);
      await expect.poll(waitingFor).toEqual(['transactionid']);
    });
  });
  const outcome = await correcting;
  if (!outcome || 'refused' in outcome) throw new Error('The correction was refused');
  expect(await sourcesOf(outcome.id)).toEqual(await sourcesOf(id));
  expect(await forgottenIds()).toEqual([said.messageId, again.messageId]);
});

/** Deletes the chat as a page does that shows the new list each time it changed. */
async function deleteChatUntilGone(said: Said, shown: string[]): Promise<void> {
  let confirmed: ConfirmedMemories = { deletedMemoryIds: shown, keptMemoryIds: [], now: LATER };
  for (;;) {
    try {
      return await store.deleteChat(said.origin.chatId, confirmed);
    } catch (error) {
      if (!(error instanceof ChatMemoriesChangedError)) throw error;
      const deletedMemoryIds = error.memories.deleted.map(({ id }) => id);
      confirmed = { ...confirmed, deletedMemoryIds };
    }
  }
}

// A fast machine could else let the same one win every round.
const ROUNDS_IN_CERTAIN_ORDER = 8;

/** Starts both at once. In the first rounds they queue for what is held, in the order of the two. */
async function race<First, Second>(
  round: number,
  hold: (client: PoolClient) => Promise<unknown>,
  startFirst: () => Promise<First>,
  startSecond: () => Promise<Second>,
): Promise<[First, Second]> {
  if (round >= ROUNDS_IN_CERTAIN_ORDER) return Promise.all([startFirst(), startSecond()]);
  return holding(async (client) => {
    await hold(client);
    const first = startFirst();
    await expect.poll(waitingFor).toHaveLength(1);
    const second = startSecond();
    await expect.poll(waitingFor).toHaveLength(2);
    await client.query('commit');
    return Promise.all([first, second]);
  });
}

type Round = { id: string; first: Said; elsewhere: Said };

type Other = {
  name: string;
  start: (round: Round) => Promise<unknown>;
  /** What the other one is refused with after the correction. Left out when it goes through. */
  refusedAfter?: string;
  /** What the correction is refused with after the other one. Left out when it goes through. */
  refusesCorrection?: string;
  /** It meets the correction only at the lock on the new text, and not at the memory. */
  meetsAtText?: true;
  /** It deletes the chat of the memory, so the reply there ends first, and nothing is left after it. */
  deletesChat?: true;
  /** It forgets the source message itself when it comes first. */
  forgetsMessage?: true;
  /** What the new version has more than the old one had at the start. */
  addsSource?: true;
  addsPin?: true;
  addsLink?: true;
};

const NEW_TEXT = 'Keeps honey bees';

const others: Other[] = [
  {
    name: 'a save of the new text',
    start: ({ elsewhere }) => saveFrom(elsewhere, NEW_TEXT),
    refusesCorrection: 'same_text',
    meetsAtText: true,
    addsSource: true,
  },
  {
    name: 'a save that replaces it',
    start: ({ id, elsewhere }) => saveFrom(elsewhere, 'Has hives', { replaces: [id] }),
    refusedAfter: 'unknown_memory',
    refusesCorrection: 'changed',
  },
  {
    name: 'a save that links it',
    start: ({ id, elsewhere }) => saveFrom(elsewhere, 'Has hives', { links: [id] }),
    refusedAfter: 'unknown_memory',
    addsLink: true,
  },
  {
    name: 'the undo of its save',
    start: ({ id }) => undoNewest(id),
    refusedAfter: 'not_latest',
    refusesCorrection: 'unknown_memory',
  },
  {
    name: 'a pin',
    start: ({ id }) => memories().setPinned(id, true, LATER),
    refusedAfter: 'unknown_memory',
    addsPin: true,
  },
  {
    name: "an owner's delete",
    start: ({ id }) => createOwnerChanges({ pool, embedder: NO_MODEL }).delete(id, 1, LATER),
    refusedAfter: 'changed',
    refusesCorrection: 'unknown_memory',
    forgetsMessage: true,
  },
  {
    name: 'the delete of its chat',
    start: ({ id, first }) => deleteChatUntilGone(first, [id]),
    refusesCorrection: 'unknown_memory',
    deletesChat: true,
  },
  {
    name: 'a second correction',
    start: ({ id }) => correct(id, 'Keeps wild bees'),
    refusedAfter: 'changed',
    refusesCorrection: 'changed',
    forgetsMessage: true,
  },
];

function refusalOf(outcome: unknown): string | undefined {
  return (outcome as { refused?: string } | undefined)?.refused;
}

databaseTest.each(others)(
  'a correction and $name at once, 100 rounds',
  MANY_ROUNDS,
  async (other) => {
    const { start, refusedAfter, refusesCorrection } = other;
    const firstCounts = { correction: 0, other: 0 };
    for (let round = 0; round < 100; round += 1) {
      const friend = await remember(await say('Has a friend next door'));
      const olderId = await remember(await say('Keeps wasps'));
      const first = await say('Keeps bees');
      const elsewhere = await say('Has hives');
      const id = await remember(first, undefined, { replaces: [olderId], links: [friend] });
      if (other.deletesChat) await endReply(first);
      const hold = (client: PoolClient) =>
        other.meetsAtText
          ? client.query(
              "select pg_advisory_xact_lock(4312, hashtext(concat(current_schema(), ' ', $1::text)))",
              [NEW_TEXT],
            )
          : client.query('select from memories where id = $1 for update', [id]);
      // A deadlock (40P01) rejects one of these, and so ends the test. Each of the two starts first in
      // every other round.
      const startCorrection = () => correct(id, NEW_TEXT);
      const startOther = () => start({ id, first, elsewhere });
      let correction: Awaited<ReturnType<typeof correct>>;
      let otherOutcome: unknown;
      if (round % 2 === 0) {
        [correction, otherOutcome] = await race(round, hold, startCorrection, startOther);
      } else {
        [otherOutcome, correction] = await race(round, hold, startOther, startCorrection);
      }

      const otherRefusal = refusalOf(otherOutcome);
      const wasCorrectionFirst = refusesCorrection
        ? !('refused' in correction)
        : otherRefusal !== undefined;
      firstCounts[wasCorrectionFirst ? 'correction' : 'other'] += 1;
      expect(otherRefusal).toBe(wasCorrectionFirst ? refusedAfter : undefined);
      expect(refusalOf(correction)).toBe(wasCorrectionFirst ? undefined : refusesCorrection);

      const texts = await currentTexts();
      expect(texts).toEqual([...new Set(texts)]);
      if ('refused' in correction) {
        const isForgotten = (await forgottenIds()).includes(first.messageId);
        expect(isForgotten).toBe(other.forgetsMessage === true);
      } else if (!other.deletesChat) {
        expect(await forgottenIds()).toEqual([first.messageId]);
        const copied = await sourcesOf(correction.id);
        expect(copied).toEqual(expect.arrayContaining(await sourcesOf(id)));
        expect(copied).toHaveLength(other.addsSource ? 2 : 1);
        expect((await readRow(correction.id)).is_pinned).toBe(
          other.addsPin === true && !wasCorrectionFirst,
        );
        const linked = await pool.query(
          'select from memory_links where $1 in (memory_id, linked_memory_id)',
          [correction.id],
        );
        const isLinkedTwice = other.addsLink && !wasCorrectionFirst;
        expect(linked.rowCount).toBe(isLinkedTwice ? 2 : 1);
      } else {
        expect(await readRow(correction.id)).toBeUndefined();
        expect(await forgottenIds()).toEqual([]);
      }
      await pool.query('truncate memories, forgotten_memory_messages cascade');
    }
    expect(firstCounts.correction).toBeGreaterThan(0);
    expect(firstCounts.other).toBeGreaterThan(0);
  },
);
