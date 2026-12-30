import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { NewMemory, Origin } from './memory.ts';
import { createMemories } from './memory-changes.ts';
import { ChatMemoriesChangedError, type ConfirmedMemories } from './memory-delete.ts';
import { checkNewMemory } from './memory-origin.ts';
import { insertTestMemory } from './memory-test-rows.ts';
import { applyMigrations } from './migrate.ts';
import { createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const NOW = new Date('2027-02-01T09:00:00Z');
const LATER = new Date('2027-02-03T09:00:00Z');
const MUCH_LATER = new Date('2027-02-05T09:00:00Z');
const UNKNOWN = { refused: 'unknown_memory', sentence: expect.stringContaining('does not exist') };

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

function memoriesOn(usedPool: Pool = pool) {
  return createMemories({
    pool: usedPool,
    check: checkNewMemory,
    embedder: { embed: async () => undefined },
  });
}

/** The owner says it, in a chat of its own unless one is given, and the reply runs. */
async function say(text: string, inChat?: string): Promise<Origin> {
  const chatId = inChat ?? (await store.createChat());
  const { replyId, newSessionId } = await store.startReply({
    chatId,
    text,
    sendId: randomUUID(),
    model: 'sonnet',
    effort: 'medium',
  });
  return { chatId, replyId, sessionId: newSessionId ?? '' };
}

/** A chat whose reply has ended, so that it can be deleted, with a memory of what was said there. */
async function sayAndRemember(text: string): Promise<{ chatId: string; id: string }> {
  const origin = await say(text);
  const { id } = await remember(text, {}, NOW, origin);
  await store.finishReply({ replyId: origin.replyId, status: 'done' });
  return { chatId: origin.chatId, id };
}

function newMemory(text: string, members: Partial<NewMemory> = {}): NewMemory {
  return { text, kind: 'person', subjects: [], searchWords: '', quote: text, ...members };
}

/** Saves what the owner says, in a chat of its own unless one is given. */
async function remember(
  text: string,
  members: Partial<NewMemory> = {},
  now = NOW,
  origin?: Origin,
) {
  const saved = await memoriesOn().save(newMemory(text, members), origin ?? (await say(text)), now);
  if ('refused' in saved) throw new Error(saved.sentence);
  return saved.memory;
}

async function addLink(lowerId: string, higherId: string): Promise<void> {
  await pool.query('insert into memory_links values ($1, $2)', [lowerId, higherId]);
}

/** The ids at the other ends of the links of a memory. */
async function linkedTo(id: string): Promise<string[]> {
  const { rows } = await pool.query(
    `select case memory_id when $1 then linked_memory_id else memory_id end as id
     from memory_links where $1 in (memory_id, linked_memory_id) order by 1`,
    [id],
  );
  return rows.map((row) => row.id);
}

async function rowOf(id: string) {
  const { rows } = await pool.query(
    `select text, is_pinned as "isPinned", pin_suggested_at as "pinSuggestedAt",
       replaced_at as "replacedAt", replaced_by as "replacedBy"
     from memories where id = $1`,
    [id],
  );
  return rows[0];
}

async function readMemoryTables() {
  const memories = await pool.query('select * from memories order by id');
  const sources = await pool.query('select * from memory_sources order by memory_id, message_id');
  const events = await pool.query('select * from memory_events order by id');
  const links = await pool.query('select * from memory_links order by memory_id, linked_memory_id');
  return {
    memories: memories.rows,
    sources: sources.rows,
    events: events.rows,
    links: links.rows,
  };
}

/** The events of all memories, oldest first, with the texts in place of the ids. */
async function history(): Promise<string[]> {
  const { memories, events } = await readMemoryTables();
  const textOf = (id: string) => memories.find((memory) => memory.id === id)?.text;
  return events.map(({ memory_id, action, other_memory_ids }) =>
    [textOf(memory_id), action, ...other_memory_ids.map(textOf)].join(' | '),
  );
}

/** The type of the lock that each waiting query of this test's schema waits for. */
async function waitingFor(): Promise<string[]> {
  const { rows } = await pool.query(
    `select activity.wait_event as event from pg_stat_activity as activity
     where activity.wait_event_type = 'Lock' and exists (
       select from pg_locks
       where pg_locks.pid = activity.pid and relation = 'messages'::regclass)`,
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

databaseTest('replace', async () => {
  const lower = await remember('Rides a green bicycle');
  const delhi = await remember('Lives in Delhi', { links: [lower.id] });
  const higher = await remember('Walks by the river', { links: [delhi.id] });
  await memoriesOn().setPinned(delhi.id, true, NOW);

  const pune = await remember(
    'Lives in Pune',
    { replaces: [delhi.id], links: [higher.id], suggestPin: true },
    LATER,
  );
  // The pin was decided on, so the suggestion of the same save does not wait.
  expect(pune).toMatchObject({ isPinned: true, pinSuggestedAt: null, replacedAt: null });
  expect(await linkedTo(pune.id)).toEqual([lower.id, higher.id]);
  // The replaced row is readable as it was.
  expect(await rowOf(delhi.id)).toEqual({
    text: 'Lives in Delhi',
    isPinned: true,
    pinSuggestedAt: null,
    replacedAt: LATER,
    replacedBy: pune.id,
  });
  expect(await linkedTo(delhi.id)).toEqual([lower.id, higher.id]);
  expect(await rowOf(lower.id)).toMatchObject({ isPinned: false, replacedAt: null });

  const before = await readMemoryTables();
  for (const id of [delhi.id, '999']) {
    const origin = await say('Lives in Nashik');
    const input = newMemory('Lives in Nashik', { replaces: [pune.id, id] });
    expect(await memoriesOn().save(input, origin, LATER)).toEqual(UNKNOWN);
  }
  expect(await readMemoryTables()).toEqual(before);
});

databaseTest('a replacement without a pin keeps its own suggestion', async () => {
  const delhi = await remember('Lives in Delhi', { suggestPin: true });
  const pune = await remember('Lives in Pune', { replaces: [delhi.id], suggestPin: true }, LATER);
  expect(pune).toMatchObject({ isPinned: false, pinSuggestedAt: LATER });
});

databaseTest('join', async () => {
  const outside = await remember('Reads in the evening');
  const leeks = await remember('Grows leeks at home', { links: [outside.id] });
  const okra = await remember('Grows okra at home', { links: [leeks.id, outside.id] });
  const beans = await remember('Grows beans at home', { links: [okra.id] });
  await memoriesOn().setPinned(okra.id, true, NOW);
  const joinedIds = [leeks.id, okra.id, beans.id];
  const garden = await remember('Grows leeks, okra and beans', { replaces: joinedIds }, LATER);
  for (const id of joinedIds) {
    expect(await rowOf(id)).toMatchObject({ replacedAt: LATER, replacedBy: garden.id });
  }
  expect(garden.isPinned).toBe(true);
  // Links among the joined ones would be links of the memory to itself.
  expect(await linkedTo(garden.id)).toEqual([outside.id]);
});

databaseTest('a known memory takes over links, and none to itself', async () => {
  const pune = await remember('Lives in Pune');
  const friend = await remember('Has a friend next door');
  const delhi = await remember('Lives in Delhi', { links: [pune.id, friend.id] });
  await remember('Lives in Pune', { replaces: [delhi.id] }, LATER);
  expect(await linkedTo(pune.id)).toEqual([friend.id, delhi.id]);
});

databaseTest('a known memory gets a suggestion for the pin of what it replaces', async () => {
  const memories = memoriesOn();
  const pune = await remember('Lives in Pune');
  // The unpin is the last word of the owner, which a repeat must not overrule.
  await memories.setPinned(pune.id, true, NOW);
  await memories.setPinned(pune.id, false, NOW);
  const delhi = await remember('Lives in Delhi');
  await memories.setPinned(delhi.id, true, NOW);
  const replacing = await remember('Lives in Pune', { replaces: [delhi.id] }, LATER);
  expect(replacing).toMatchObject({ id: pune.id, isPinned: false, pinSuggestedAt: LATER });
  expect(await memories.pinSuggestions()).toEqual([replacing]);
  expect(await rowOf(delhi.id)).toMatchObject({ isPinned: true });
  expect((await history()).slice(-2)).toEqual([
    'Lives in Pune | repeated',
    'Lives in Pune | replaced | Lives in Delhi',
  ]);

  await memories.setPinned(pune.id, true, LATER);
  const agra = await remember('Lives in Agra');
  await memories.setPinned(agra.id, true, LATER);
  expect(await remember('Lives in Pune', { replaces: [agra.id] }, MUCH_LATER)).toMatchObject({
    isPinned: true,
    pinSuggestedAt: null,
  });
  // One without a pin suggests none.
  const nashik = await remember('Lives in Nashik');
  await remember('Lives in Goa');
  const goa = await remember('Lives in Goa', { replaces: [nashik.id] });
  expect(goa).toMatchObject({ isPinned: false, pinSuggestedAt: null });
});

databaseTest('a link that comes while the save waits', async () => {
  const friend = await remember('Has a friend next door');
  const delhi = await remember('Lives in Delhi');
  const origin = await say('Lives in Pune');
  const deleting = await pool.connect();
  let saving: ReturnType<ReturnType<typeof memoriesOn>['save']> | undefined;
  let lockingFriend: Promise<unknown> | undefined;
  try {
    await deleting.query('begin');
    // Holds a lock on the table of messages, by which `waitingFor` finds it.
    await deleting.query('select from messages');
    await holding(async (client) => {
      await client.query('select from memories where id = $1 for no key update', [delhi.id]);
      await client.query('insert into memory_links values ($1, $2)', [friend.id, delhi.id]);
      const input = newMemory('Lives in Pune', { replaces: [delhi.id] });
      saving = memoriesOn().save(input, origin, LATER);
      saving.catch(() => {});
      await expect.poll(waitingFor).toHaveLength(1);
      const lock = 'select from memories where id = $1 for update';
      lockingFriend = deleting.query(lock, [friend.id]);
      await expect.poll(waitingFor).toHaveLength(2);
      await client.query('commit');
      await lockingFriend;
      // Free, since the save lets go of it before it waits for the lower id.
      await deleting.query(lock, [delhi.id]);
    });
    await deleting.query('commit');
  } finally {
    deleting.release(true);
  }
  const saved = await saving;
  if (!saved || 'refused' in saved) throw new Error('The save was refused');
  expect(await linkedTo(saved.memory.id)).toEqual([friend.id]);
});

databaseTest('two at once', async () => {
  const delhi = await remember('Lives in Delhi');
  const nashik = await remember('Lives in Nashik');
  const origins = [await say('Lives in Pune'), await say('Lives in Nashik')] as const;
  const before = await readMemoryTables();
  let saves: ReturnType<ReturnType<typeof memoriesOn>['save']>[] = [];
  await holding(async (client) => {
    await client.query('select from memories where id = $1 for update', [delhi.id]);
    const replaces = [delhi.id];
    saves = [
      memoriesOn().save(newMemory('Lives in Pune', { replaces }), origins[0], LATER),
      memoriesOn().save(newMemory('Lives in Nashik', { replaces }), origins[1], LATER),
    ];
    await expect.poll(waitingFor).toHaveLength(2);
  });
  const outcomes = await Promise.all(saves);
  const winners = outcomes.filter((outcome) => !('refused' in outcome));
  const losers = outcomes.filter((outcome) => 'refused' in outcome);
  expect(losers).toEqual([UNKNOWN]);
  expect(winners).toHaveLength(1);
  const [winner] = winners;
  if (!winner || 'refused' in winner) throw new Error('No save won');
  expect(await rowOf(delhi.id)).toMatchObject({ replacedBy: winner.memory.id });
  // The other one left nothing: one source is new, whichever of the two won.
  const after = await readMemoryTables();
  expect(after.sources).toHaveLength(before.sources.length + 1);
  const newRows = winner.memory.id === nashik.id ? 0 : 1;
  expect(after.memories).toHaveLength(before.memories.length + newRows);
});

databaseTest('pins', async () => {
  const memories = memoriesOn();
  const later = await remember('Lives in Pune', { suggestPin: true }, LATER);
  const earlier = await remember('Walks by the river', { suggestPin: true }, NOW);
  const plain = await remember('Rides a green bicycle');
  const replaced = await remember('Lives in Delhi', { suggestPin: true });
  await remember('Left Delhi in spring', { replaces: [replaced.id] });
  expect(await memories.pinSuggestions()).toEqual([earlier, later]);
  const eventsBefore = await history();

  expect(await memories.setPinned(earlier.id, true, LATER)).toBeUndefined();
  expect(await rowOf(earlier.id)).toMatchObject({ isPinned: true, pinSuggestedAt: null });
  // Turned down, so it is not suggested again.
  expect(await memories.setPinned(later.id, false, LATER)).toBeUndefined();
  expect(await rowOf(later.id)).toMatchObject({ isPinned: false, pinSuggestedAt: null });
  expect(await memories.pinSuggestions()).toEqual([]);
  await memories.setPinned(plain.id, true, LATER);
  await memories.setPinned(plain.id, false, MUCH_LATER);
  expect(await rowOf(plain.id)).toMatchObject({ isPinned: false });
  // A second tap changes nothing.
  await memories.setPinned(plain.id, false, MUCH_LATER);
  await memories.setPinned(earlier.id, true, MUCH_LATER);
  expect((await history()).slice(eventsBefore.length)).toEqual([
    'Walks by the river | pinned',
    'Lives in Pune | unpinned',
    'Rides a green bicycle | pinned',
    'Rides a green bicycle | unpinned',
  ]);
  const { events } = await readMemoryTables();
  expect(events.slice(-2).map(({ at }) => at)).toEqual([LATER, MUCH_LATER]);

  const before = await readMemoryTables();
  for (const id of [replaced.id, '999', 'm1', '99999999999999999999']) {
    expect(await memories.setPinned(id, true, LATER), id).toEqual(UNKNOWN);
  }
  expect(await readMemoryTables()).toEqual(before);
});

databaseTest('the life of a replacement', async () => {
  const clock = { now: new Date('2027-03-01T09:00:00Z') };
  const expectedHistory: string[] = [];
  let memoryCount = 0;

  /** Does the step a day after the one before it, and checks the whole state. */
  async function step<Result>(
    work: (now: Date) => Promise<Result>,
    expected: { current: string[]; pinned?: string[]; events: string[] },
  ): Promise<Result> {
    clock.now = new Date(clock.now.getTime() + 24 * 60 * 60 * 1000);
    const result = await work(clock.now);
    const { memories, events } = await readMemoryTables();
    const current = memories.filter(({ replaced_at }) => replaced_at === null);
    expect(current.map(({ text }) => text)).toEqual(expected.current);
    const pinned = current.filter(({ is_pinned }) => is_pinned);
    expect(pinned.map(({ text }) => text)).toEqual(expected.pinned ?? []);
    expectedHistory.push(...expected.events);
    expect(await history()).toEqual(expectedHistory);
    for (const { at } of events.slice(-expected.events.length)) expect(at).toEqual(clock.now);
    expect(memories.length).toBeGreaterThanOrEqual(memoryCount);
    memoryCount = memories.length;
    return result;
  }

  const delhi = await step((now) => remember('Lives in Delhi', {}, now), {
    current: ['Lives in Delhi'],
    events: ['Lives in Delhi | created'],
  });
  await step((now) => remember('Lives in Delhi', {}, now), {
    current: ['Lives in Delhi'],
    events: ['Lives in Delhi | repeated'],
  });
  const pune = await step((now) => remember('Lives in Pune', { replaces: [delhi.id] }, now), {
    current: ['Lives in Pune'],
    events: ['Lives in Pune | created | Lives in Delhi'],
  });
  const garden = await step((now) => remember('Has a small garden', {}, now), {
    current: ['Lives in Pune', 'Has a small garden'],
    events: ['Has a small garden | created'],
  });
  const leeks = await step((now) => remember('Grows leeks there', {}, now), {
    current: ['Lives in Pune', 'Has a small garden', 'Grows leeks there'],
    events: ['Grows leeks there | created'],
  });
  const replaces = [pune.id, garden.id, leeks.id];
  const joined = await step((now) => remember('Grows leeks in Pune', { replaces }, now), {
    current: ['Grows leeks in Pune'],
    events: [
      'Grows leeks in Pune | created | Lives in Pune | Has a small garden | Grows leeks there',
    ],
  });
  await step((now) => remember('Moved to Nashik', {}, now), {
    current: ['Grows leeks in Pune', 'Moved to Nashik'],
    events: ['Moved to Nashik | created'],
  });
  const nashik = await step((now) => remember('Moved to Nashik', { replaces: [joined.id] }, now), {
    current: ['Moved to Nashik'],
    events: ['Moved to Nashik | repeated', 'Moved to Nashik | replaced | Grows leeks in Pune'],
  });
  await step((now) => memoriesOn().setPinned(nashik.id, true, now), {
    current: ['Moved to Nashik'],
    pinned: ['Moved to Nashik'],
    events: ['Moved to Nashik | pinned'],
  });
  const settled = await step((now) => remember('Lives in Nashik', { replaces: [nashik.id] }, now), {
    current: ['Lives in Nashik'],
    pinned: ['Lives in Nashik'],
    events: ['Lives in Nashik | created | Moved to Nashik'],
  });
  await step((now) => memoriesOn().setPinned(settled.id, false, now), {
    current: ['Lives in Nashik'],
    events: ['Lives in Nashik | unpinned'],
  });
  expect(memoryCount).toBe(7);
});

/** Fails the given query of its transaction, counted from 1. */
function poolFailingAtQuery(failingQuery: number): Pool {
  async function connect() {
    const client = await pool.connect();
    let queryCount = 0;
    return new Proxy(client, {
      get(original, name) {
        if (name === 'query') {
          return (...parameters: unknown[]) => {
            queryCount += 1;
            if (queryCount === failingQuery) return Promise.reject(new Error('Planned'));
            return Reflect.apply(original.query, original, parameters);
          };
        }
        const value = Reflect.get(original, name);
        return typeof value === 'function' ? value.bind(original) : value;
      },
    });
  }
  return { connect } as unknown as Pool;
}

databaseTest('stopped partway', async () => {
  const friend = await remember('Has a friend next door');
  const delhi = await remember('Lives in Delhi', { links: [friend.id] });
  await memoriesOn().setPinned(delhi.id, true, NOW);
  const agra = await remember('Lives in Agra', { links: [friend.id] });
  const punesChat = await say('Lives in Pune');
  const pune = await remember('Lives in Pune', {}, NOW, punesChat);
  const elsewhere = await say('Lives in Pune');
  const joinedChat = await say('Lives in Pune with a friend');

  type Change = (memories: ReturnType<typeof memoriesOn>) => Promise<unknown>;
  const changes: [string, Change][] = [
    [
      'a repeat that replaces',
      ({ save }) => save(newMemory('Lives in Pune', { replaces: [delhi.id] }), elsewhere, LATER),
    ],
    [
      'the same message replaces',
      ({ save }) => save(newMemory('Lives in Pune', { replaces: [agra.id] }), punesChat, LATER),
    ],
    [
      'a join',
      ({ save }) => {
        const members = { replaces: [pune.id, friend.id], links: [friend.id], suggestPin: true };
        return save(newMemory('Lives in Pune with a friend', members), joinedChat, LATER);
      },
    ],
  ];
  async function stopAtEachQuery(name: string, change: Change): Promise<unknown> {
    const before = await readMemoryTables();
    for (let failingQuery = 1; ; failingQuery += 1) {
      try {
        const outcome = await change(memoriesOn(poolFailingAtQuery(failingQuery)));
        // `begin`, `commit` and the statements in between, each of which failed once.
        expect(failingQuery, name).toBeGreaterThan(5);
        expect(await readMemoryTables(), name).not.toEqual(before);
        return outcome;
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'Planned') throw error;
        expect(await readMemoryTables(), `${name}, query ${failingQuery}`).toEqual(before);
      }
    }
  }
  for (const [name, change] of changes) {
    expect(await stopAtEachQuery(name, change), name).toHaveProperty('memory');
  }
  const { memories } = await readMemoryTables();
  const [current, ...others] = memories.filter(({ replaced_at }) => replaced_at === null);
  expect(others).toEqual([]);
  const unpin: Change = ({ setPinned }) => setPinned(current.id, false, LATER);
  expect(await stopAtEachQuery('a pin', unpin)).toBeUndefined();
});

const TRAIN = 'Takes the early train to work';

async function markOtherText({ chatId }: Origin): Promise<void> {
  await pool.query('update chats set has_other_text = true where id = $1', [chatId]);
}

const NOT_OWNER_WORDS = {
  refused: 'not_owner_words',
  sentence: expect.stringMatching(/already did|message you are answering/),
};

databaseTest.each([
  ['new memory', false],
  ['repeat', true],
])('one message replaces one memory beside other text, first as a %s', async (_name, isRepeat) => {
  const memories = memoriesOn();
  const delhi = await remember('Lives in Delhi');
  const agra = await remember('Lives in Agra');
  const origin = await say(TRAIN);
  await markOtherText(origin);
  if (isRepeat) await memories.save(newMemory(TRAIN), origin, NOW);
  const first = await memories.save(newMemory(TRAIN, { replaces: [delhi.id] }), origin, NOW);
  if ('refused' in first) throw new Error(first.sentence);
  expect(first).toMatchObject({ isRepeat, memory: { text: `Owner: "${TRAIN}"` } });
  expect(await rowOf(delhi.id)).toMatchObject({ replacedBy: first.memory.id });

  const before = await readMemoryTables();
  const second = await memories.save(newMemory(TRAIN, { replaces: [agra.id] }), origin, LATER);
  expect(second).toEqual(NOT_OWNER_WORDS);
  // It replaces nothing when it names none, or only the memory of the message itself.
  for (const replaces of [[], [first.memory.id]]) {
    expect(await memories.save(newMemory(TRAIN, { replaces }), origin, LATER)).toMatchObject({
      isRepeat: true,
      memory: { id: first.memory.id },
    });
  }
  expect(await readMemoryTables()).toEqual(before);

  // The same words in a new message are a new decision of the owner.
  const again = await say(TRAIN);
  await markOtherText(again);
  const replaces = [agra.id];
  expect(await memories.save(newMemory(TRAIN, { replaces }), again, LATER)).toMatchObject({
    isRepeat: true,
  });
  // Once its replacements are taken back, the first message has its turn again.
  await pool.query('update memories set replaced_at = null, replaced_by = null');
  expect(await memories.save(newMemory(TRAIN, { replaces }), origin, LATER)).toMatchObject({
    isRepeat: true,
  });
});

databaseTest('one message replaces several memories where no other text is', async () => {
  const origin = await say(TRAIN);
  for (const text of ['Lives in Delhi', 'Lives in Agra']) {
    const { id } = await remember(text);
    const saved = await memoriesOn().save(newMemory(TRAIN, { replaces: [id] }), origin, NOW);
    expect(saved).toHaveProperty('memory');
    expect(await rowOf(id)).toMatchObject({ replacedAt: NOW });
  }
});

databaseTest('beside other text only the message that is answered replaces', async () => {
  const memories = memoriesOn();
  const chatId = await store.createChat();
  const olderMessages = Array.from(
    { length: 20 },
    (_, index) => `Renames the button number ${index}`,
  );
  for (const text of olderMessages) {
    await pool.query("insert into messages (chat_id, role, text) values ($1, 'user', $2)", [
      chatId,
      text,
    ]);
  }
  const ids: string[] = [];
  for (const text of [...olderMessages, 'one more']) {
    ids.push(await insertTestMemory(pool, { text: `Rule: ${text}`, isPinned: true }));
  }
  const [lastId] = ids.slice(-1) as [string];
  const origin = await say(TRAIN, chatId);
  await markOtherText(origin);
  const before = await readMemoryTables();
  const replaceEach = async () => {
    const outcomes: unknown[] = [];
    for (const [index, text] of olderMessages.entries()) {
      const input = newMemory(text, { replaces: [ids[index] as string] });
      outcomes.push(await memories.save(input, origin, LATER));
    }
    return outcomes;
  };
  expect(await replaceEach()).toEqual(olderMessages.map(() => NOT_OWNER_WORDS));
  expect(await readMemoryTables()).toEqual(before);

  const older = newMemory(olderMessages[0] as string);
  expect(await memories.save(older, origin, LATER)).toMatchObject({ isRepeat: false });
  const answered = newMemory(TRAIN, { replaces: [lastId] });
  expect(await memories.save(answered, origin, LATER)).toMatchObject({ isRepeat: false });
  expect(await rowOf(lastId)).toMatchObject({ replacedAt: LATER });

  await pool.query('update chats set has_other_text = false');
  for (const outcome of await replaceEach()) expect(outcome).toHaveProperty('memory');
});

databaseTest('two messages beside other text cannot replace each other in turn', async () => {
  const bus = 'Takes the late bus to work';
  const first = await say(TRAIN);
  await markOtherText(first);
  const replace = async (text: string, id: string, origin: Origin) => {
    const input = newMemory(text, { replaces: [id] });
    const saved = await memoriesOn().save(input, origin, LATER);
    return 'refused' in saved ? saved.refused : saved.memory.id;
  };
  const old = await remember('Lives in Agra');
  const trainId = await replace(TRAIN, old.id, first);
  await store.finishReply({ replyId: first.replyId, status: 'done' });
  const second = await say(bus, first.chatId);
  const busId = await replace(bus, trainId, second);
  expect(await rowOf(trainId)).toMatchObject({ replacedBy: busId });

  const before = await readMemoryTables();
  expect(await replace(TRAIN, busId, second)).toBe('not_owner_words');
  await store.finishReply({ replyId: second.replyId, status: 'done' });
  const third = await say('Please go on with it', first.chatId);
  expect(await replace(TRAIN, busId, third)).toBe('not_owner_words');
  expect(await replace(bus, trainId, third)).toBe('not_owner_words');
  expect(await readMemoryTables()).toEqual(before);
});

databaseTest(
  'a message beside other text may name its own memory and no older version',
  async () => {
    const origin = await say(TRAIN);
    await markOtherText(origin);
    const replace = async (replaces: string[]) => {
      const saved = await memoriesOn().save(newMemory(TRAIN, { replaces }), origin, NOW);
      return 'refused' in saved ? saved.refused : saved.memory.id;
    };
    const olderVersion = await replace([]);
    const bus = await remember('Takes the late bus to work', { replaces: [olderVersion] });
    const id = await replace([bus.id]);
    expect(id).not.toBe(olderVersion);
    expect(await replace([id])).toBe(id);
    expect(await replace([olderVersion])).toBe('not_owner_words');
  },
);

databaseTest('two saves of one message at once beside other text replace one memory', async () => {
  const delhi = await remember('Lives in Delhi');
  const agra = await remember('Lives in Agra');
  const origin = await say(TRAIN);
  await markOtherText(origin);
  let saves: ReturnType<ReturnType<typeof memoriesOn>['save']>[] = [];
  await holding(async (client) => {
    // The first save has all its locks when it comes to its event.
    await client.query('lock table memory_events in share mode');
    saves = [delhi.id, agra.id].map((id) =>
      memoriesOn().save(newMemory(TRAIN, { replaces: [id] }), origin, LATER),
    );
    await expect.poll(waitingFor).toHaveLength(2);
  });
  const outcomes = await Promise.all(saves);
  expect(outcomes.filter((outcome) => 'refused' in outcome)).toEqual([NOT_OWNER_WORDS]);
  const replaced = [await rowOf(delhi.id), await rowOf(agra.id)].filter(
    ({ replacedAt }) => replacedAt !== null,
  );
  expect(replaced).toHaveLength(1);
});

function confirm(deletedMemoryIds: string[], keptMemoryIds: string[] = []): ConfirmedMemories {
  return { deletedMemoryIds, keptMemoryIds, now: LATER };
}

/** The memory that is current with this text, the chats of its sources and the rows behind it. */
async function currentWith(text: string) {
  const { rows } = await pool.query(
    `select id,
       array(select chat_id::text from memory_sources where memory_id = memories.id) as chats,
       array(
         select id::text from memories as older where older.replaced_by = memories.id
         order by older.id
       ) as behind
     from memories where text = $1 and replaced_at is null`,
    [text],
  );
  return rows;
}

const PUNE = 'Lives in Pune';

/** The known memory was said in the chat that goes, and the two it replaces come from elsewhere. */
async function prepareDelete() {
  const delhi = await sayAndRemember('Lives in Delhi');
  const here = await sayAndRemember(PUNE);
  const agra = await sayAndRemember('Lives in Agra');
  const elsewhere = await say(PUNE);
  const replaces = [agra.id, delhi.id];
  const save = () => memoriesOn().save(newMemory(PUNE, { replaces }), elsewhere, LATER);
  return { here, elsewhere, behind: [delhi.id, agra.id], save };
}

databaseTest('beside the delete of a chat, where the repeat came first', async () => {
  const { here, elsewhere, behind, save } = await prepareDelete();
  let saving: ReturnType<typeof save> | undefined;
  let deleting: Promise<unknown> | undefined;
  await holding(async (client) => {
    // The repeat has its locks and its source when it comes to its events.
    await client.query('lock table memory_events in share mode');
    saving = save();
    saving.catch(() => {});
    await expect.poll(waitingFor).toEqual(['relation']);
    deleting = store.deleteChat(here.chatId, confirm([here.id])).catch((error) => error);
    await expect.poll(waitingFor).toHaveLength(2);
  });
  expect(await saving).toMatchObject({ isRepeat: true, memory: { id: here.id } });
  // The list that was shown is no longer true, so the owner is asked again.
  expect(await deleting).toBeInstanceOf(ChatMemoriesChangedError);
  await store.deleteChat(here.chatId, confirm([]));
  expect(await currentWith(PUNE)).toEqual([{ id: here.id, chats: [elsewhere.chatId], behind }]);
});

databaseTest.each(['deleted', 'kept'])(
  'beside the delete of a chat, which came first with the known memory %s',
  async (decision) => {
    const { here, elsewhere, behind, save } = await prepareDelete();
    const isKept = decision === 'kept';
    let saving: ReturnType<typeof save> | undefined;
    let deleting: Promise<void> | undefined;
    await holding(async (client) => {
      // The delete has its locks and its writes when it comes to its last statement.
      await client.query('lock table explanations in share mode');
      deleting = store.deleteChat(
        here.chatId,
        isKept ? confirm([], [here.id]) : confirm([here.id]),
      );
      deleting.catch(() => {});
      await expect.poll(waitingFor).toEqual(['relation']);
      saving = save();
      saving.catch(() => {});
      await expect.poll(waitingFor).toHaveLength(2);
    });
    await deleting;
    const saved = await saving;
    if (!saved || 'refused' in saved) throw new Error('The save was refused');
    expect(saved.isRepeat).toBe(isKept);
    expect(saved.memory.id === here.id).toBe(isKept);
    expect(await currentWith(PUNE)).toEqual([
      { id: saved.memory.id, chats: [elsewhere.chatId], behind },
    ]);
  },
);

/** Deletes the chat as a page does that shows the new list each time it changed. */
async function deleteUntilGone(chatId: string, shown: string[]): Promise<void> {
  let deletedIds = shown;
  let pinnedMemoryIds: string[] = [];
  for (;;) {
    try {
      return await store.deleteChat(chatId, { ...confirm(deletedIds), pinnedMemoryIds });
    } catch (error) {
      if (!(error instanceof ChatMemoriesChangedError)) throw error;
      const { deleted } = error.memories;
      deletedIds = deleted.map(({ id }) => id);
      pinnedMemoryIds = deleted.filter(({ isPinned }) => isPinned).map(({ id }) => id);
    }
  }
}

databaseTest('beside the delete of a chat, 50 times', { timeout: 60_000 }, async () => {
  for (let round = 0; round < 50; round += 1) {
    // Goes with the chat, has the lowest id, and its links are taken over by the known memory.
    const going = await insertTestMemory(pool, { text: 'Has a friend next door' });
    const { here, elsewhere, behind, save } = await prepareDelete();
    await pool.query(
      `insert into memory_sources
       select $1, chat_id, session_id, message_id, added_at from memory_sources
       where memory_id = $2`,
      [going, here.id],
    );
    for (const id of behind) await addLink(going, id);

    const [saved] = await Promise.all([save(), deleteUntilGone(here.chatId, [here.id, going])]);
    if ('refused' in saved) throw new Error(saved.sentence);
    expect(await currentWith(PUNE)).toEqual([
      { id: saved.memory.id, chats: [elsewhere.chatId], behind },
    ]);
    expect(await rowOf(going)).toBeUndefined();
    expect((await readMemoryTables()).links).toEqual([]);
    await pool.query('truncate memories cascade');
  }
});
