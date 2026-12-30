import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { NewMemory, Origin, Refusal } from './memory.ts';
import { createMemories } from './memory-changes.ts';
import { ChatMemoriesChangedError, type ConfirmedMemories } from './memory-delete.ts';
import { createMemoryNotes } from './memory-notes.ts';
import { checkNewMemory } from './memory-origin.ts';
import { createOwnerChanges } from './memory-owner.ts';
import { applyMigrations } from './migrate.ts';
import { createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const NOW = new Date('2027-02-01T09:00:00Z');
const LATER = new Date('2027-02-03T09:00:00Z');
const MANY_ROUNDS = { timeout: 90_000 };
const UNKNOWN = {
  refused: 'unknown_memory',
  sentence: 'Not deleted: this memory does not exist.',
};
const CHANGED = {
  refused: 'changed',
  sentence: 'Not deleted: this memory was changed since it was read.',
};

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
  if (url === undefined) return;
  await dropSchema();
});

function memories() {
  return createMemories({
    pool,
    check: checkNewMemory,
    embedder: { embed: async () => undefined },
  });
}

function deleteMemory(id: string, olderVersions: number) {
  const embedder = { embed: async () => undefined };
  return createOwnerChanges({ pool, embedder }).delete(id, olderVersions, LATER);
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

async function newestSaveOf(memoryId: string): Promise<string> {
  const { rows } = await pool.query(
    'select id from memory_saves where memory_id = $1 order by id desc limit 1',
    [memoryId],
  );
  return rows[0].id;
}

async function undoNewest(memoryId: string): Promise<Refusal | undefined> {
  return memories().undo(memoryId, await newestSaveOf(memoryId), LATER);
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

/** The type of the lock that each waiting query of this test's schema waits for. */
async function waitingFor(): Promise<string[]> {
  const { rows } = await pool.query(
    `select activity.wait_event as event from pg_stat_activity as activity
     where activity.wait_event_type = 'Lock' and exists (
       select from pg_locks
       where pg_locks.pid = activity.pid and relation = 'memories'::regclass)`,
  );
  return rows.map(({ event }) => event);
}

/** Runs the work in a transaction of the test, which ends when the work has. */
async function holding(work: (client: PoolClient) => Promise<void>): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await work(client);
  } finally {
    // Closing the connection lets go of the locks, also when an expectation failed.
    client.release(true);
  }
}

databaseTest('a delete takes every version with its sources, events and links', async () => {
  const friend = await remember(await say('Has a friend next door'));
  const before = await readTables();
  const delhi = await remember(await say('Lives in Delhi'), undefined, { links: [friend] });
  const goa = await remember(await say('Lives in Goa'));
  // It joins two memories of other chats, and is replaced itself.
  const agra = await remember(await say('Lives in Agra'), undefined, { replaces: [delhi, goa] });
  const pune = await remember(await say('Lives in Pune'), undefined, { replaces: [agra] });

  expect(await deleteMemory(pune, 3)).toBeUndefined();
  const { forgotten_memory_messages: forgotten, ...after } = await readTables();
  expect({ ...after, forgotten_memory_messages: [] }).toEqual(before);
  expect(forgotten).toHaveLength(4);

  const all = await readTables();
  for (const id of [pune, agra, delhi, '999', '0', '9'.repeat(18)]) {
    expect(await deleteMemory(id, 3)).toEqual(UNKNOWN);
  }
  expect(await readTables()).toEqual(all);
});

databaseTest('a pinned memory without a source or a link is deleted too', async () => {
  const { rows } = await pool.query(
    `insert into memories (text, kind, subjects, search_words, is_pinned, created_at)
     values ('Likes tea', 'preference', '{}', '', true, now()) returning id`,
  );
  expect(await deleteMemory(rows[0].id, 0)).toBeUndefined();
  expect(await currentTexts()).toEqual([]);
  expect(await forgottenIds()).toEqual([]);
});

databaseTest('a delete names its version', async () => {
  const delhi = await remember(await say('Lives in Delhi'));
  const goa = await remember(await say('Lives in Goa'));
  const pune = await say('Lives in Pune');
  const puneId = await remember(pune, undefined, { replaces: [delhi] });

  async function expectRefused(id: string, olderVersions: number, current: unknown) {
    const before = await readTables();
    expect(await deleteMemory(id, olderVersions)).toEqual({ ...CHANGED, current });
    expect(await readTables()).toEqual(before);
  }
  await expectRefused(delhi, 0, {
    id: puneId,
    text: 'Lives in Pune',
    olderVersions: 1,
    isPinned: false,
  });

  // A known memory replaces another, and the undo makes that one current again.
  await remember(pune, undefined, { replaces: [goa] });
  await expectRefused(delhi, 0, {
    id: puneId,
    text: 'Lives in Pune',
    olderVersions: 2,
    isPinned: false,
  });
  expect(await undoNewest(puneId)).toBeUndefined();
  await expectRefused(puneId, 2, {
    id: puneId,
    text: 'Lives in Pune',
    olderVersions: 1,
    isPinned: false,
  });
  // The current one tells of its own pin, whatever the one that was named had.
  await pool.query('update memories set is_pinned = true where id = $1', [puneId]);
  await expectRefused(delhi, 0, {
    id: puneId,
    text: 'Lives in Pune',
    olderVersions: 1,
    isPinned: true,
  });

  // As the delete of a chat leaves an older version from another one.
  await pool.query('delete from memories where id = $1', [puneId]);
  await expectRefused(delhi, 0, null);
});

databaseTest('a delete names the history it saw', async () => {
  const bees = await say('Keeps bees');
  const id = await remember(bees);
  const hens = await remember(await say('Keeps hens'));
  await remember(bees, undefined, { replaces: [hens] });
  const before = await readTables();
  const current = { id, text: 'Keeps bees', olderVersions: 1, isPinned: false };
  expect(await deleteMemory(id, 0)).toEqual({ ...CHANGED, current });
  expect(await readTables()).toEqual(before);

  expect(await undoNewest(id)).toBeUndefined();
  expect(await currentTexts()).toEqual(['Keeps bees', 'Keeps hens']);
  expect(await deleteMemory(id, 0)).toBeUndefined();
  expect(await currentTexts()).toEqual(['Keeps hens']);
});

databaseTest('a deleted memory does not come back from the same message', async () => {
  const delhi = await say('Lives in Delhi');
  const pune = await say('Lives in Pune');
  const other = await say('Keeps bees');
  await remember(other);
  const delhiId = await remember(delhi);
  const id = await remember(pune, undefined, { replaces: [delhiId] });
  expect(await deleteMemory(id, 1)).toBeUndefined();
  expect(await forgottenIds()).toEqual([delhi.messageId, pune.messageId]);

  for (const said of [delhi, pune]) {
    for (const text of [said.text, 'Has moved']) {
      expect(await saveFrom(said, text)).toMatchObject({ refused: 'forgotten_message' });
    }
  }
  expect(await currentTexts()).toEqual(['Keeps bees']);
  await endReply(pune);
  await remember(await say('Lives in Pune', pune));
  await remember(await say('Lives in Delhi'));
  expect(await currentTexts()).toEqual(['Keeps bees', 'Lives in Pune', 'Lives in Delhi']);
});

databaseTest('a session is told of a deleted memory', async () => {
  const notes = createMemoryNotes({ pool, search: { forMessage: async () => [] } });
  const delhi = await remember(await say('Lives in Delhi'));
  const id = await remember(await say('Lives in Pune'), undefined, { replaces: [delhi] });
  const listening = await say('Good morning');
  const { sessionId, replyId } = listening.origin;
  const first = { sessionId, replyId, isNewSession: true, text: listening.text, now: NOW };
  expect(await notes.forReply(first)).toContain('Lives in Pune');
  await endReply(listening);
  await notes.replyEnded(listening.origin, NOW);

  expect(await deleteMemory(id, 1)).toBeUndefined();
  const next = await say('Thank you', listening);
  const told = await notes.forReply({
    ...first,
    replyId: next.origin.replyId,
    isNewSession: false,
    text: next.text,
  });
  expect(told).toContain(`\nNo longer valid, do not use: m${id}\n`);
  expect(told).not.toContain('Lives in');
});

databaseTest('the save of a deleted memory', async () => {
  const pune = await say('Lives in Pune');
  const id = await remember(pune);
  const saveId = await newestSaveOf(id);
  expect(await deleteMemory(id, 0)).toBeUndefined();
  expect(await memories().undo(id, saveId, LATER)).toMatchObject({ refused: 'unknown_memory' });
  const saves = await store.readMemorySaves(pune.origin.chatId);
  expect(saves).toMatchObject([{ id: saveId, memoryId: id, state: 'gone', canUndo: false }]);
  expect(await currentTexts()).toEqual([]);
});

databaseTest('every memory is locked by ascending id, also the linked ones', async () => {
  const friend = await remember(await say('Has a friend next door'));
  const delhi = await remember(await say('Lives in Delhi'), undefined, { links: [friend] });
  const other = await remember(await say('Keeps bees'));
  const pune = await remember(await say('Lives in Pune'), undefined, { replaces: [delhi] });
  let deleting: ReturnType<typeof deleteMemory> | undefined;
  const freeIds = async () => {
    const { rows } = await pool.query('select id from memories order by id for update skip locked');
    return rows.map(({ id }) => id);
  };
  await holding(async (client) => {
    await client.query('select from memories where id = $1 for update', [friend]);
    deleting = deleteMemory(pune, 1);
    await expect.poll(waitingFor).toEqual(['transactionid']);
    expect(await freeIds()).toEqual([delhi, other, pune]);
  });
  expect(await deleting).toBeUndefined();

  const hens = await remember(await say('Keeps hens'), undefined, { links: [other] });
  await holding(async (client) => {
    await client.query('select from memories where id = $1 for update', [hens]);
    deleting = deleteMemory(other, 0);
    await expect.poll(waitingFor).toEqual(['transactionid']);
    expect(await freeIds()).toEqual([friend]);
  });
  expect(await deleting).toBeUndefined();
});

databaseTest(
  'a link that comes while the delete waits is locked before the memory goes',
  async () => {
    const friend = await remember(await say('Has a friend next door'));
    const pune = await remember(await say('Lives in Pune'));
    let deleting: ReturnType<typeof deleteMemory> | undefined;
    await holding(async (linking) => {
      await linking.query('select from memories where id = $1 for no key update', [pune]);
      deleting = deleteMemory(pune, 0);
      await expect.poll(waitingFor).toEqual(['transactionid']);
      await linking.query('insert into memory_links values ($1, $2)', [friend, pune]);
      await holding(async (client) => {
        // Shares the lock that the new link holds on the friend.
        await client.query('select from memories where id = $1 for key share', [friend]);
        await linking.query('commit');
        // It has let go of the memory and waits for the friend, whose id is lower.
        await expect
          .poll(async () => {
            const { rows } = await pool.query(
              'select id from memories order by id for update skip locked',
            );
            return rows.map(({ id }) => id);
          })
          .toEqual([pune]);
        await expect.poll(waitingFor).toEqual(['transactionid']);
      });
    });
    expect(await deleting).toBeUndefined();
    expect(await currentTexts()).toEqual(['Has a friend next door']);
  },
);

databaseTest('a memory that joins the history while the delete waits refuses it', async () => {
  const id = await remember(await say('Keeps bees'));
  const hens = await remember(await say('Keeps hens'));
  let deleting: ReturnType<typeof deleteMemory> | undefined;
  await holding(async (client) => {
    await client.query('select from memories where id = any($1::bigint[]) for no key update', [
      [id, hens],
    ]);
    deleting = deleteMemory(id, 0);
    await expect.poll(waitingFor).toEqual(['transactionid']);
    await client.query('update memories set replaced_at = $3, replaced_by = $1 where id = $2', [
      id,
      hens,
      NOW,
    ]);
    await client.query('commit');
  });
  const current = { id, text: 'Keeps bees', olderVersions: 1, isPinned: false };
  expect(await deleting).toEqual({ ...CHANGED, current });
  expect(await forgottenIds()).toEqual([]);
  expect((await readTables()).memories).toHaveLength(2);
});

databaseTest('another history of the same size refuses the delete too', async () => {
  const hens = await remember(await say('Keeps hens'));
  const wasps = await remember(await say('Keeps wasps'));
  const id = await remember(await say('Keeps bees'), undefined, { replaces: [wasps] });
  let deleting: ReturnType<typeof deleteMemory> | undefined;
  await holding(async (client) => {
    // As an undo and then a save that replaces: the one takes the place of the other.
    await client.query(
      `update memories set replaced_by = case when id = $2 then $1::bigint end,
         replaced_at = case when id = $2 then now() end
       where id in ($2, $3)`,
      [id, hens, wasps],
    );
    deleting = deleteMemory(id, 1);
    await expect.poll(waitingFor).toEqual(['transactionid']);
    await client.query('commit');
  });
  const current = { id, text: 'Keeps bees', olderVersions: 1, isPinned: false };
  expect(await deleting).toEqual({ ...CHANGED, current });
  expect(await currentTexts()).toEqual(['Keeps wasps', 'Keeps bees']);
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

async function expectNoTextTwice(): Promise<void> {
  const texts = await currentTexts();
  expect(texts).toEqual([...new Set(texts)]);
}

/** After an accepted delete nothing of the history is left, and its messages give nothing more. */
async function expectGone(historyIds: string[], sources: Said[]): Promise<void> {
  const { rows } = await pool.query('select from memories where id = any($1::bigint[])', [
    historyIds,
  ]);
  expect(rows).toEqual([]);
  const forgotten = await forgottenIds();
  for (const said of sources) {
    const { rowCount } = await pool.query('select from messages where id = $1', [said.messageId]);
    // The delete of a chat takes the row of a message with it.
    expect(forgotten.includes(said.messageId)).toBe(rowCount === 1);
  }
  const learnedAgain = await pool.query(
    'select from memory_sources join forgotten_memory_messages using (message_id)',
  );
  expect(learnedAgain.rows).toEqual([]);
}

// A fast machine could else let the same one win every round.
const ROUNDS_IN_CERTAIN_ORDER = 8;

/** Starts both at once. In the first rounds they queue for the memory, in the order of the two. */
async function race<First, Second>(
  round: number,
  memoryId: string,
  startFirst: () => Promise<First>,
  startSecond: () => Promise<Second>,
): Promise<[First, Second]> {
  if (round >= ROUNDS_IN_CERTAIN_ORDER) return Promise.all([startFirst(), startSecond()]);
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('select from memories where id = $1 for update', [memoryId]);
    const first = startFirst();
    await expect.poll(waitingFor).toHaveLength(1);
    const second = startSecond();
    await expect.poll(waitingFor).toHaveLength(2);
    await client.query('commit');
    return await Promise.all([first, second]);
  } finally {
    client.release(true);
  }
}

type Round = { id: string; saveId: string; first: Said; elsewhere: Said };

databaseTest.each<[string, (round: Round) => Promise<unknown>, string[]]>([
  [
    'a save of the same text from the same message',
    ({ first }) => saveFrom(first, 'Keeps bees'),
    ['forgotten_message'],
  ],
  [
    'a save that names it in replaces',
    ({ id, elsewhere }) => saveFrom(elsewhere, 'Has hives', { replaces: [id] }),
    ['unknown_memory'],
  ],
  [
    'a save that links it',
    ({ id, elsewhere }) => saveFrom(elsewhere, 'Has hives', { links: [id] }),
    ['unknown_memory'],
  ],
  [
    'the undo of its save',
    ({ id, saveId }) => memories().undo(id, saveId, LATER),
    ['unknown_memory'],
  ],
  ['a pin', ({ id }) => memories().setPinned(id, true, LATER), ['unknown_memory']],
  ['the delete of its chat', ({ id, first }) => deleteChatUntilGone(first, [id]), []],
  ['a second delete', ({ id }) => deleteMemory(id, 1), ['unknown_memory']],
])('a delete and %s at once, 100 rounds', MANY_ROUNDS, async (name, other, refusals) => {
  const isChatDelete = name === 'the delete of its chat';
  const firstCounts = { delete: 0, other: 0 };
  for (let round = 0; round < 100; round += 1) {
    const friend = await remember(await say('Has a friend next door'));
    const older = await say('Keeps wasps');
    const first = await say('Keeps bees');
    const elsewhere = await say('Has hives');
    const olderId = await remember(older);
    const id = await remember(first, undefined, { replaces: [olderId], links: [friend] });
    const parts = { id, saveId: await newestSaveOf(id), first, elsewhere };
    if (isChatDelete) await endReply(first);
    // A deadlock (40P01) rejects one of these, and so ends the test. Each of the two starts first in
    // every other round.
    const startDelete = () => deleteMemory(id, 1);
    const startOther = () => other(parts);
    let deleted: Awaited<ReturnType<typeof deleteMemory>>;
    let otherOutcome: unknown;
    if (round % 2 === 0) {
      [deleted, otherOutcome] = await race(round, id, startDelete, startOther);
    } else {
      [otherOutcome, deleted] = await race(round, id, startOther, startDelete);
    }

    await expectNoTextTwice();
    const refused = (otherOutcome as Refusal | undefined)?.refused;
    if (refused !== undefined) expect(refusals).toContain(refused);
    const isOtherDelete = name === 'a second delete';
    if (isOtherDelete) expect(deleted === undefined).toBe(refused !== undefined);
    if (deleted === undefined || isOtherDelete) await expectGone([id, olderId], [first, older]);
    else expect(await forgottenIds()).toEqual([]);
    // The delete of a chat is never refused here, so the answer to the other one shows the order.
    const wasDeleteFirst = isChatDelete ? deleted === undefined : refused !== undefined;
    firstCounts[wasDeleteFirst ? 'delete' : 'other'] += 1;
    await pool.query('truncate memories, forgotten_memory_messages cascade');
  }
  expect(firstCounts.delete).toBeGreaterThan(0);
  expect(firstCounts.other).toBeGreaterThan(0);
});

databaseTest(
  'a delete and a repeat of its text that replaces another at once, 100 rounds',
  MANY_ROUNDS,
  async () => {
    const firstCounts = { delete: 0, save: 0 };
    for (let round = 0; round < 100; round += 1) {
      const first = await say('Keeps bees');
      const id = await remember(first);
      const hens = await remember(await say('Keeps hens'));
      const isSource = round % 4 < 2;
      const said = isSource ? first : await say('Keeps bees');
      const startDelete = () => deleteMemory(id, 0);
      const startSave = () => saveFrom(said, 'Keeps bees', { replaces: [hens] });
      let deleted: Awaited<ReturnType<typeof deleteMemory>>;
      let saved: Awaited<ReturnType<typeof saveFrom>>;
      if (round % 2 === 0) {
        [deleted, saved] = await race(round, id, startDelete, startSave);
      } else {
        [saved, deleted] = await race(round, id, startSave, startDelete);
      }
      firstCounts[deleted === undefined ? 'delete' : 'save'] += 1;

      await expectNoTextTwice();
      if (deleted !== undefined) {
        const current = { id, text: 'Keeps bees', olderVersions: 1, isPinned: false };
        expect(deleted).toEqual({ ...CHANGED, current });
        expect(saved).toMatchObject({ isRepeat: true, memory: { id } });
        expect((await readTables()).memories).toHaveLength(2);
        expect(await forgottenIds()).toEqual([]);
      } else {
        await expectGone([id], [first]);
        const { rows } = await pool.query('select replaced_by from memories where id = $1', [hens]);
        if (isSource) {
          expect(saved).toMatchObject({ refused: 'forgotten_message' });
          expect(rows).toEqual([{ replaced_by: null }]);
          expect(await currentTexts()).toEqual(['Keeps hens']);
        } else {
          if ('refused' in saved) throw new Error(saved.sentence);
          expect(saved.isRepeat).toBe(false);
          expect(rows).toEqual([{ replaced_by: saved.memory.id }]);
        }
      }
      await pool.query('truncate memories, forgotten_memory_messages cascade');
    }
    expect(firstCounts.delete).toBeGreaterThan(0);
    expect(firstCounts.save).toBeGreaterThan(0);
  },
);
