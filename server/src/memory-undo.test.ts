import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { NewMemory, Origin, Refusal } from './memory.ts';
import { createMemories } from './memory-changes.ts';
import { ChatMemoriesChangedError } from './memory-delete.ts';
import { checkNewMemory } from './memory-origin.ts';
import { lockText } from './memory-save.ts';
import { createMemoryUndo } from './memory-undo.ts';
import { applyMigrations } from './migrate.ts';
import { createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const NOW = new Date('2027-02-01T09:00:00Z');
const LATER = new Date('2027-02-03T09:00:00Z');
const MUCH_LATER = new Date('2027-02-05T09:00:00Z');
const MANY_ROUNDS = { timeout: 60_000 };
const UNKNOWN = {
  refused: 'unknown_memory',
  sentence: 'Not undone: this memory or this save of it does not exist.',
};
const ALREADY_UNDONE = { refused: 'already_undone', sentence: 'Already undone.' };
const NOT_LATEST = {
  refused: 'not_latest',
  sentence: 'Not undone: this memory was saved again or replaced since.',
};
const REPLACED_NOTHING = {
  refused: 'not_latest',
  sentence: 'Not undone: this save replaced nothing, so there is nothing to undo.',
};
const REPLACED_ONE_CHANGED = {
  refused: 'not_latest',
  sentence: 'Not undone: the memory it replaced was deleted or saved again since.',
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
  vi.restoreAllMocks();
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

/** The records of the saves of a memory, the oldest first. */
async function saveIdsOf(memoryId: string): Promise<string[]> {
  const { rows } = await pool.query(
    'select id from memory_saves where memory_id = $1 order by id',
    [memoryId],
  );
  return rows.map(({ id }) => id);
}

/** Undoes the newest save of the memory that is not undone yet. */
async function undo(memoryId: string, now = LATER): Promise<Refusal | undefined> {
  const { rows } = await pool.query(
    `select id from memory_saves where memory_id = $1 and undone_at is null
     order by id desc limit 1`,
    [memoryId],
  );
  if (rows.length === 0) throw new Error('Every save of this memory is undone');
  return memoriesOn().undo(memoryId, rows[0].id, now);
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

/** A memory that the owner has pinned. */
async function rememberPinned(text: string): Promise<string> {
  const { id } = await remember(text);
  await memoriesOn().setPinned(id, true, NOW);
  return id;
}

async function rowOf(id: string) {
  const { rows } = await pool.query(
    `select is_pinned as "isPinned", pin_suggested_at as "pinSuggestedAt",
       use_count as "useCount", replaced_at as "replacedAt", replaced_by as "replacedBy"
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

async function readSaves() {
  const { rows } = await pool.query('select * from memory_saves order by id');
  return rows;
}

async function currentTexts(): Promise<string[]> {
  const { rows } = await pool.query(
    'select text from memories where replaced_at is null order by id',
  );
  return rows.map(({ text }) => text);
}

/** The events of all memories, oldest first, with the texts in place of the ids. */
async function history(): Promise<string[]> {
  const { memories, events } = await readMemoryTables();
  const textOf = (id: string) => memories.find((memory) => memory.id === id)?.text;
  return events.map(({ memory_id, action, other_memory_ids }) =>
    [textOf(memory_id), action, ...other_memory_ids.map(textOf)].join(' | '),
  );
}

/** Without a `saveId` it is the newest save of the memory that is asked for. */
async function expectUnchangedBy(id: string, refusal: unknown, saveId?: string): Promise<void> {
  const before = await readMemoryTables();
  const savesBefore = await readSaves();
  const answer = saveId === undefined ? undo(id) : memoriesOn().undo(id, saveId, LATER);
  expect(await answer).toEqual(refusal);
  expect(await readMemoryTables()).toEqual(before);
  expect(await readSaves()).toEqual(savesBefore);
}

/** The type of the lock that each waiting query of this test's schema waits for. */
async function waitingFor(): Promise<string[]> {
  const { rows } = await pool.query(
    `select activity.wait_event as event from pg_stat_activity as activity
     where activity.wait_event_type = 'Lock' and exists (
       select from pg_locks
       where pg_locks.pid = activity.pid
         and relation in ('messages'::regclass, 'memories'::regclass))`,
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

databaseTest.each<[string, Partial<NewMemory>, string[]]>([
  ['created', {}, ['created']],
  ['created and linked', { links: ['friend'] }, ['created', 'linked']],
  ['created and pin_suggested', { suggestPin: true }, ['created', 'pin_suggested']],
])('after %s the row goes, and those it replaced are current', async (_name, members, actions) => {
  const friend = await remember('Has a friend next door');
  const delhi = await remember('Lives in Delhi', { links: [friend.id] });
  await memoriesOn().setPinned(delhi.id, true, NOW);
  const agra = await remember('Works in Agra', { suggestPin: true });
  const before = await readMemoryTables();

  const saved = await remember(
    'Lives and works in Pune',
    { ...members, replaces: [delhi.id, agra.id], ...(members.links && { links: [friend.id] }) },
    LATER,
  );
  const { events } = await readMemoryTables();
  expect(events.slice(before.events.length).map(({ action }) => action)).toEqual(actions);
  expect(await currentTexts()).toEqual(['Has a friend next door', 'Lives and works in Pune']);

  const [saveId = ''] = await saveIdsOf(saved.id);
  expect(await memoriesOn().undo(saved.id, saveId, MUCH_LATER)).toBeUndefined();
  // With the pins, the links and the suggestion that the replaced rows had.
  expect(await readMemoryTables()).toEqual(before);
  expect((await readSaves()).at(-1)).toMatchObject({ id: saveId, undone_at: MUCH_LATER });
  await expectUnchangedBy(saved.id, ALREADY_UNDONE, saveId);
});

databaseTest('after replaced those rows are current, and the memory stays', async () => {
  const friend = await remember('Has a friend next door');
  const chat = await say('Lives in Pune');
  const pune = await remember('Lives in Pune', { links: [friend.id] }, NOW, chat);
  await memoriesOn().setPinned(pune.id, true, NOW);
  const delhi = await remember('Lives in Delhi');
  const agra = await remember('Lives in Agra');
  // The same step without the replacing gives the state that the undo has to come back to.
  await remember('Lives in Pune', {}, LATER);
  const before = await readMemoryTables();
  await remember('Lives in Pune', { replaces: [delhi.id, agra.id] }, LATER, chat);
  expect((await history()).at(-1)).toBe(
    'Lives in Pune | replaced | Lives in Delhi | Lives in Agra',
  );

  expect(await undo(pune.id)).toBeUndefined();
  expect(await readMemoryTables()).toEqual(before);
  expect(await rowOf(pune.id)).toMatchObject({ isPinned: true, useCount: 1 });
  await expectUnchangedBy(pune.id, REPLACED_NOTHING);
});

databaseTest('a repeat that replaces loses only the replacing', async () => {
  const pune = await remember('Lives in Pune');
  const friend = await remember('Has a friend next door');
  const delhi = await remember('Lives in Delhi', { links: [friend.id] });
  await remember('Lives in Pune', { replaces: [delhi.id] }, LATER);
  const { links } = await readMemoryTables();
  expect(links).toHaveLength(2);
  expect(await undo(pune.id)).toBeUndefined();
  expect((await history()).slice(-1)).toEqual(['Lives in Pune | repeated']);
  expect(await currentTexts()).toEqual([
    'Lives in Pune',
    'Has a friend next door',
    'Lives in Delhi',
  ]);
  const after = await readMemoryTables();
  expect(after.sources.filter(({ memory_id }) => memory_id === pune.id)).toHaveLength(2);
  expect(after.links).toEqual(links);
  expect(await rowOf(pune.id)).toMatchObject({ useCount: 1 });
  await expectUnchangedBy(pune.id, NOT_LATEST);
});

databaseTest('a second undo takes back the step before, down to created', async () => {
  const chat = await say('Lives in Pune');
  const delhi = await remember('Lives in Delhi');
  const pune = await remember('Lives in Pune', { replaces: [delhi.id] }, NOW, chat);
  const agra = await remember('Lives in Agra');
  const nashik = await remember('Lives in Nashik');
  // All with one time, so only the ids of the events tell the steps apart.
  await remember('Lives in Pune', { replaces: [agra.id] }, NOW, chat);
  await remember('Lives in Pune', { replaces: [nashik.id] }, NOW, chat);
  expect(await undo(pune.id)).toBeUndefined();
  expect(await currentTexts()).toEqual(['Lives in Pune', 'Lives in Nashik']);
  expect(await undo(pune.id)).toBeUndefined();
  expect(await currentTexts()).toEqual(['Lives in Pune', 'Lives in Agra', 'Lives in Nashik']);
  expect(await undo(pune.id)).toBeUndefined();
  expect(await currentTexts()).toEqual(['Lives in Delhi', 'Lives in Agra', 'Lives in Nashik']);
});

databaseTest('not_latest changes nothing', async () => {
  const repeated = await remember('Rides a green bicycle');
  await remember('Rides a green bicycle', {}, LATER);
  // The first was repeated from another message, and the second replaced nothing.
  const [first, second] = await saveIdsOf(repeated.id);
  await expectUnchangedBy(repeated.id, NOT_LATEST, first);
  await expectUnchangedBy(repeated.id, REPLACED_NOTHING, second);

  for (const action of ['kept', 'from_fact']) {
    const { id } = await remember(`Walks by the river, ${action}`);
    const insert = 'insert into memory_events (memory_id, action, at) values ($1, $2, $3)';
    await pool.query(insert, [id, action, LATER]);
    await expectUnchangedBy(id, NOT_LATEST);
  }

  const delhi = await remember('Lives in Delhi');
  const pune = await remember('Lives in Pune', { replaces: [delhi.id] });
  await expectUnchangedBy(delhi.id, NOT_LATEST);
  // Its replacement is gone, and it is still no current memory.
  await pool.query('update memories set replaced_by = null where id = $1', [delhi.id]);
  await expectUnchangedBy(delhi.id, NOT_LATEST);
  await expectUnchangedBy(pune.id, REPLACED_ONE_CHANGED);
});

/** A step of each kind that replaced the same two rows. */
async function replaceTwo(isRepeat: boolean) {
  const chat = await say('Lives in Pune');
  if (isRepeat) await remember('Lives in Pune', {}, NOW, chat);
  const delhi = await remember('Lives in Delhi');
  const agra = await remember('Lives in Agra');
  const replaces = [delhi.id, agra.id];
  const pune = await remember('Lives in Pune', { replaces }, LATER, chat);
  return { delhi, agra, pune };
}

const STEPS: [string, boolean][] = [
  ['created', false],
  ['replaced', true],
];

databaseTest.each(STEPS)('not_latest after %s when a row is gone', async (_name, isRepeat) => {
  const { agra, pune } = await replaceTwo(isRepeat);
  await pool.query('delete from memories where id = $1', [agra.id]);
  await expectUnchangedBy(pune.id, REPLACED_ONE_CHANGED);
});

databaseTest.each(STEPS)(
  'not_latest after %s when a row has another replacement',
  async (_name, isRepeat) => {
    const { agra, pune } = await replaceTwo(isRepeat);
    const other = await remember('Lives in Nashik');
    await pool.query('update memories set replaced_by = $2 where id = $1', [agra.id, other.id]);
    await expectUnchangedBy(pune.id, REPLACED_ONE_CHANGED);
  },
);

databaseTest.each(STEPS)(
  'not_latest after %s when a current memory has the text of a row',
  async (_name, isRepeat) => {
    const { pune } = await replaceTwo(isRepeat);
    const again = await remember('Lives in Agra', {}, LATER);
    await expectUnchangedBy(pune.id, REPLACED_ONE_CHANGED);
    // Once that one is gone, nothing stands in the way.
    expect(await undo(again.id)).toBeUndefined();
    expect(await undo(pune.id)).toBeUndefined();
    expect(await currentTexts()).toContain('Lives in Agra');
  },
);

databaseTest('pinned and unpinned are no step', async () => {
  const memories = memoriesOn();
  const delhi = await remember('Lives in Delhi');
  const pune = await remember('Lives in Pune', { replaces: [delhi.id] });
  await memories.setPinned(pune.id, true, LATER);
  await memories.setPinned(pune.id, false, LATER);
  await memories.setPinned(pune.id, true, LATER);
  expect(await undo(pune.id)).toBeUndefined();
  expect(await currentTexts()).toEqual(['Lives in Delhi']);

  await remember('Lives in Delhi', {}, LATER);
  await memories.setPinned(delhi.id, true, LATER);
  const [first] = await saveIdsOf(delhi.id);
  await expectUnchangedBy(delhi.id, NOT_LATEST, first);
});

databaseTest('a save of the same message again is no step', async () => {
  const chat = await say('Lives in Pune');
  const delhi = await remember('Lives in Delhi');
  const pune = await remember('Lives in Pune', { replaces: [delhi.id] }, NOW, chat);
  await remember('Lives in Pune', {}, LATER, chat);
  const [first = '', second] = await saveIdsOf(pune.id);
  await expectUnchangedBy(pune.id, REPLACED_NOTHING, second);
  expect(await memoriesOn().undo(pune.id, first, LATER)).toBeUndefined();
  expect(await currentTexts()).toEqual(['Lives in Delhi']);
  await expectUnchangedBy(pune.id, UNKNOWN, second);
});

databaseTest('an unknown id', async () => {
  const pune = await remember('Lives in Pune');
  const delhi = await remember('Lives in Delhi');
  const [saveId = ''] = await saveIdsOf(pune.id);
  for (const id of ['999', 'm1', '', '99999999999999999999']) {
    await expectUnchangedBy(id, UNKNOWN, saveId);
    await expectUnchangedBy(pune.id, UNKNOWN, id);
  }
  // A save of another memory is none of this one.
  await expectUnchangedBy(delhi.id, UNKNOWN, saveId);
  await pool.query('delete from memories where id = $1', [pune.id]);
  await expectUnchangedBy(pune.id, UNKNOWN, saveId);
});

databaseTest('an undone save takes nothing back from an equal one that came later', async () => {
  const chat = await say('Lives in Pune');
  const pune = await remember('Lives in Pune', {}, NOW, chat);
  const delhi = await remember('Lives in Delhi');
  const agra = await remember('Lives in Agra');
  await remember('Lives in Pune', { replaces: [delhi.id] }, NOW, chat);
  const [, undoneSave = ''] = await saveIdsOf(pune.id);
  expect(await undo(pune.id)).toBeUndefined();
  await remember('Lives in Pune', { replaces: [delhi.id, agra.id] }, LATER, chat);
  await expectUnchangedBy(pune.id, ALREADY_UNDONE, undoneSave);
});

databaseTest.each(STEPS)('two undos of one save at once, after %s', async (_name, isRepeat) => {
  const { pune } = await replaceTwo(isRepeat);
  const saveId = (await saveIdsOf(pune.id)).at(-1) ?? '';
  const twice = [1, 2].map(() => memoriesOn().undo(pune.id, saveId, LATER));
  const answers = await Promise.all(twice);
  expect(answers).toHaveLength(2);
  expect(answers).toEqual(expect.arrayContaining([undefined, ALREADY_UNDONE]));
  const left = isRepeat ? ['Lives in Pune'] : [];
  expect(await currentTexts()).toEqual([...left, 'Lives in Delhi', 'Lives in Agra']);
});

databaseTest('a refused undo logs no text', async () => {
  const methods = ['debug', 'info', 'log', 'warn', 'error'] as const;
  const logs = methods.map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
  const { agra, delhi, pune } = await replaceTwo(false);
  const [puneSave = ''] = await saveIdsOf(pune.id);
  const [delhiSave = ''] = await saveIdsOf(delhi.id);
  const answers = [
    await memoriesOn().undo(pune.id, '999', LATER),
    await memoriesOn().undo(delhi.id, delhiSave, LATER),
  ];
  const again = await remember('Lives in Agra', {}, LATER);
  answers.push(await memoriesOn().undo(pune.id, puneSave, LATER));
  await pool.query('delete from memories where id = $1', [again.id]);
  await memoriesOn().undo(pune.id, puneSave, LATER);
  answers.push(await memoriesOn().undo(pune.id, puneSave, LATER));
  expect(await currentTexts()).toEqual([delhi.text, agra.text]);
  expect(answers).toEqual([UNKNOWN, NOT_LATEST, REPLACED_ONE_CHANGED, ALREADY_UNDONE]);
  for (const log of logs) expect(log).not.toHaveBeenCalled();
});

databaseTest('the suggestion for the pin of a replaced memory goes with the step', async () => {
  const pune = await remember('Lives in Pune');
  const delhi = await rememberPinned('Lives in Delhi');
  await remember('Lives in Pune', { replaces: [delhi] }, LATER);
  expect(await rowOf(pune.id)).toMatchObject({ pinSuggestedAt: LATER });
  expect(await undo(pune.id)).toBeUndefined();
  expect(await rowOf(pune.id)).toMatchObject({ isPinned: false, pinSuggestedAt: null });
  expect(await rowOf(delhi)).toMatchObject({ isPinned: true, replacedAt: null });
});

databaseTest('the suggestion stays while another replaced memory is behind', async () => {
  const chat = await say('Lives in Pune');
  const pune = await remember('Lives in Pune', {}, NOW, chat);
  for (const text of ['Lives in Delhi', 'Lives in Agra']) {
    await remember('Lives in Pune', { replaces: [await rememberPinned(text)] }, LATER, chat);
  }
  expect(await undo(pune.id)).toBeUndefined();
  expect(await rowOf(pune.id)).toMatchObject({ pinSuggestedAt: LATER });
  expect(await undo(pune.id)).toBeUndefined();
  expect(await rowOf(pune.id)).toMatchObject({ pinSuggestedAt: null });
});

databaseTest('a suggestion that the memory was saved with comes back', async () => {
  const pune = await remember('Lives in Pune', { suggestPin: true });
  const agra = await remember('Lives in Agra');
  await remember('Lives in Pune', { replaces: [agra.id] }, LATER);
  expect(await undo(pune.id)).toBeUndefined();
  expect(await rowOf(pune.id)).toMatchObject({ pinSuggestedAt: NOW });

  const delhi = await rememberPinned('Lives in Delhi');
  await remember('Lives in Pune', { replaces: [delhi] }, LATER);
  expect(await rowOf(pune.id)).toMatchObject({ pinSuggestedAt: LATER });
  expect(await undo(pune.id)).toBeUndefined();
  expect(await rowOf(pune.id)).toMatchObject({ pinSuggestedAt: NOW });
});

databaseTest('a suggestion for the pin of a memory that is gone stays', async () => {
  const chat = await say('Lives in Pune');
  const pune = await remember('Lives in Pune', {}, NOW, chat);
  const delhi = await rememberPinned('Lives in Delhi');
  await remember('Lives in Pune', { replaces: [delhi] }, LATER, chat);
  await pool.query('delete from memories where id = $1', [delhi]);
  const agra = await remember('Lives in Agra');
  await remember('Lives in Pune', { replaces: [agra.id] }, LATER, chat);
  // The step that is taken back replaced no pinned memory, so it suggested nothing.
  expect(await undo(pune.id)).toBeUndefined();
  expect(await rowOf(pune.id)).toMatchObject({ pinSuggestedAt: LATER });
});

databaseTest('an undone repeat leaves no suggested pin without a reason', async () => {
  const chat = await say('Lives in Pune');
  const pune = await remember('Lives in Pune', {}, NOW, chat);
  const agra = await remember('Lives in Agra');
  // This one was not pinned, and stays replaced.
  await remember('Lives in Pune', { replaces: [agra.id] }, NOW, chat);
  const delhi = await rememberPinned('Lives in Delhi');
  await remember('Lives in Pune', { replaces: [delhi] }, LATER, chat);
  expect(await rowOf(pune.id)).toMatchObject({ pinSuggestedAt: LATER });
  expect(await undo(pune.id)).toBeUndefined();
  expect(await rowOf(pune.id)).toMatchObject({ isPinned: false, pinSuggestedAt: null });
  expect(await rowOf(agra.id)).toMatchObject({ replacedBy: pune.id });
  expect(await memoriesOn().pinSuggestions()).toEqual([]);
});

databaseTest.each([true, false])(
  'a decision of the owner after the repeat stays, on %s',
  async (isPinned) => {
    const pune = await remember('Lives in Pune', { suggestPin: true });
    const delhi = await rememberPinned('Lives in Delhi');
    await remember('Lives in Pune', { replaces: [delhi] }, LATER);
    await memoriesOn().setPinned(pune.id, isPinned, MUCH_LATER);
    expect(await undo(pune.id)).toBeUndefined();
    expect(await rowOf(pune.id)).toMatchObject({ isPinned, pinSuggestedAt: null });
  },
);

databaseTest.each([true, false])(
  'no suggestion comes back once the owner decided, first on %s',
  async (isPinned) => {
    const memories = memoriesOn();
    const pune = await remember('Lives in Pune', { suggestPin: true });
    await memories.setPinned(pune.id, isPinned, NOW);
    const delhi = await rememberPinned('Lives in Delhi');
    await remember('Lives in Pune', { replaces: [delhi] }, LATER);
    // One that is pinned got no suggestion, and the other one turned it down before.
    expect(await rowOf(pune.id)).toMatchObject({ pinSuggestedAt: isPinned ? null : LATER });
    expect(await undo(pune.id)).toBeUndefined();
    expect(await rowOf(pune.id)).toMatchObject({ isPinned, pinSuggestedAt: null });
  },
);

databaseTest('an inherited pin brings back no suggestion', async () => {
  const agra = await rememberPinned('Lives in Agra');
  const chat = await say('Lives in Pune');
  const pune = await remember('Lives in Pune', { replaces: [agra], suggestPin: true }, NOW, chat);
  await pool.query('delete from memories where id = $1', [agra]);
  const delhi = await rememberPinned('Lives in Delhi');
  await remember('Lives in Pune', { replaces: [delhi] }, LATER, chat);
  expect(await undo(pune.id)).toBeUndefined();
  expect(await rowOf(pune.id)).toMatchObject({ isPinned: true, pinSuggestedAt: null });
});

const TRAIN = 'Takes the early train to work';

databaseTest.each(STEPS)(
  'beside other text an undo after %s gives the message its one replacement back',
  async (_name, isRepeat) => {
    const { save } = memoriesOn();
    const delhi = await remember('Lives in Delhi');
    const agra = await remember('Lives in Agra');
    const origin = await say(TRAIN);
    await pool.query('update chats set has_other_text = true where id = $1', [origin.chatId]);
    if (isRepeat) await save(newMemory(TRAIN), origin, NOW);
    const first = await save(newMemory(TRAIN, { replaces: [delhi.id] }), origin, NOW);
    if ('refused' in first) throw new Error(first.sentence);
    const another = newMemory(TRAIN, { replaces: [agra.id] });
    expect(await save(another, origin, LATER)).toMatchObject({ refused: 'not_owner_words' });

    expect(await undo(first.memory.id)).toBeUndefined();
    expect(await rowOf(delhi.id)).toMatchObject({ replacedAt: null, replacedBy: null });
    expect(await save(another, origin, LATER)).toMatchObject({ isRepeat });
    expect(await rowOf(agra.id)).toMatchObject({ replacedAt: LATER });
    // One replacement, not one more with each undo.
    const third = newMemory(TRAIN, { replaces: [delhi.id] });
    expect(await save(third, origin, LATER)).toMatchObject({ refused: 'not_owner_words' });
  },
);

databaseTest('the life of a memory', async () => {
  const clock = { now: new Date('2027-03-01T09:00:00Z') };

  /** Does the step a day after the one before it, and checks the whole state. */
  async function step<Result>(
    work: (now: Date) => Promise<Result>,
    expected: {
      current: string[];
      replaced?: string[];
      pinned?: string[];
      suggested?: string[];
      history: string[];
    },
  ): Promise<Result> {
    clock.now = new Date(clock.now.getTime() + 24 * 60 * 60 * 1000);
    const result = await work(clock.now);
    const { memories } = await readMemoryTables();
    const textsOf = (rows: typeof memories) => rows.map(({ text }) => text);
    const current = memories.filter(({ replaced_at }) => replaced_at === null);
    expect(textsOf(current)).toEqual(expected.current);
    // Every row that is not current is named too, so none is lost.
    const replaced = memories.filter(({ replaced_at }) => replaced_at !== null);
    expect(textsOf(replaced)).toEqual(expected.replaced ?? []);
    expect(textsOf(current.filter(({ is_pinned }) => is_pinned))).toEqual(expected.pinned ?? []);
    const suggested = current.filter(({ pin_suggested_at }) => pin_suggested_at !== null);
    expect(textsOf(suggested)).toEqual(expected.suggested ?? []);
    expect(await history()).toEqual(expected.history);
    return result;
  }

  const saved = ['Lives in Delhi | created'];
  const delhi = await step((now) => remember('Lives in Delhi', {}, now), {
    current: ['Lives in Delhi'],
    history: saved,
  });
  const repeated = [...saved, 'Lives in Delhi | repeated'];
  await step((now) => remember('Lives in Delhi', {}, now), {
    current: ['Lives in Delhi'],
    history: repeated,
  });
  const afterRepeat = await readMemoryTables();
  const refused = await step((now) => undo(delhi.id, now), {
    current: ['Lives in Delhi'],
    history: repeated,
  });
  expect(refused).toEqual(REPLACED_NOTHING);
  expect(await readMemoryTables()).toEqual(afterRepeat);
  expect(afterRepeat.sources).toHaveLength(2);

  const replacedOnce = [...repeated, 'Lives in Pune | created | Lives in Delhi'];
  const pune = await step((now) => remember('Lives in Pune', { replaces: [delhi.id] }, now), {
    current: ['Lives in Pune'],
    replaced: ['Lives in Delhi'],
    history: replacedOnce,
  });
  const garden = await remember('Has a small garden');
  const leeks = await remember('Grows leeks there');
  const beforeJoin = [
    ...replacedOnce,
    'Has a small garden | created',
    'Grows leeks there | created',
  ];
  const joinedText = 'Grows leeks in a small garden in Pune';
  const replaces = [pune.id, garden.id, leeks.id];
  const joinEvent = `${joinedText} | created | Lives in Pune | Has a small garden | Grows leeks there`;
  const older = ['Lives in Delhi', 'Lives in Pune', 'Has a small garden', 'Grows leeks there'];
  const joined = await step((now) => remember(joinedText, { replaces }, now), {
    current: [joinedText],
    replaced: older,
    history: [...beforeJoin, joinEvent],
  });
  await step((now) => memoriesOn().setPinned(joined.id, true, now), {
    current: [joinedText],
    replaced: older,
    pinned: [joinedText],
    history: [...beforeJoin, joinEvent, `${joinedText} | pinned`],
  });
  await step((now) => undo(joined.id, now), {
    current: ['Lives in Pune', 'Has a small garden', 'Grows leeks there'],
    replaced: ['Lives in Delhi'],
    history: beforeJoin,
  });
  const afterUndos = [...repeated, 'Has a small garden | created', 'Grows leeks there | created'];
  const three = ['Lives in Delhi', 'Has a small garden', 'Grows leeks there'];
  await step((now) => undo(pune.id, now), { current: three, history: afterUndos });

  const pinned = [...afterUndos, 'Has a small garden | pinned'];
  await step((now) => memoriesOn().setPinned(garden.id, true, now), {
    current: three,
    pinned: ['Has a small garden'],
    history: pinned,
  });
  await step((now) => remember('Lives in Delhi', { replaces: [garden.id] }, now), {
    current: ['Lives in Delhi', 'Grows leeks there'],
    replaced: ['Has a small garden'],
    suggested: ['Lives in Delhi'],
    history: [
      ...pinned,
      'Lives in Delhi | repeated',
      'Lives in Delhi | replaced | Has a small garden',
    ],
  });
  const undone = [...pinned, 'Lives in Delhi | repeated'];
  await step((now) => undo(delhi.id, now), {
    current: three,
    pinned: ['Has a small garden'],
    history: undone,
  });
  await step((now) => memoriesOn().setPinned(garden.id, false, now), {
    current: three,
    history: [...undone, 'Has a small garden | unpinned'],
  });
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

/** Stops the undo at each of its queries in turn, which must leave nothing written, then lets it end. */
async function undoStoppedAtEachQuery(memoryId: string, saveId: string, now: Date): Promise<void> {
  const before = await readMemoryTables();
  const savesBefore = await readSaves();
  let failingQuery = 0;
  let failure: Error | undefined;
  do {
    failingQuery += 1;
    failure = await createMemoryUndo({ pool: poolFailingAtQuery(failingQuery) })
      .undo(memoryId, saveId, now)
      .then(
        () => undefined,
        (error) => error,
      );
    if (failure !== undefined) {
      expect(failure.message).toBe('Planned');
      expect(await readMemoryTables(), `query ${failingQuery}`).toEqual(before);
      expect(await readSaves(), `query ${failingQuery}`).toEqual(savesBefore);
    }
  } while (failure !== undefined);
  // `begin`, `commit` and the statements in between, each of which failed once.
  expect(failingQuery).toBeGreaterThan(10);
}

databaseTest.each(STEPS)('an undo after %s stopped partway', async (_name, isRepeat) => {
  const chat = await say('Lives in Pune');
  if (isRepeat) await remember('Lives in Pune', {}, NOW, chat);
  const delhi = await rememberPinned('Lives in Delhi');
  const pune = await remember('Lives in Pune', { replaces: [delhi] }, LATER, chat);
  const saveId = (await saveIdsOf(pune.id)).at(-1) ?? '';
  await undoStoppedAtEachQuery(pune.id, saveId, LATER);
  expect(await currentTexts()).toContain('Lives in Delhi');
});

/** What must hold after every step, whatever came before it. */
async function expectRulesHold(): Promise<void> {
  const current = await currentTexts();
  expect(new Set(current).size).toBe(current.length);
  const { memories } = await readMemoryTables();
  const ids = memories.map(({ id }) => id);
  for (const { replaced_at, replaced_by } of memories) {
    if (replaced_by === null) continue;
    expect(replaced_at).not.toBeNull();
    expect(ids).toContain(replaced_by);
  }
  for (const { id, memory_id, undone_at } of await readSaves()) {
    if (undone_at !== null) await expectUnchangedBy(memory_id, ALREADY_UNDONE, id);
  }
}

databaseTest('the steps of a save, played out', async () => {
  let now = NOW;
  /** Does the step a day after the one before it. */
  async function step<Result>(work: () => Promise<Result>): Promise<Result> {
    now = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const result = await work();
    await expectRulesHold();
    return result;
  }
  const { setPinned, undo: undoSave } = memoriesOn();
  const lastSaveOf = async (id: string) => (await saveIdsOf(id)).at(-1) ?? '';
  const chat = await say('Lives in Pune');
  const inChat = (members: Partial<NewMemory> = {}) =>
    remember('Lives in Pune', members, now, chat);

  const delhi = await step(() => remember(DELHI, {}, now));
  await step(() => setPinned(delhi.id, true, now));
  const pune = await step(() => inChat({ replaces: [delhi.id] }));
  const created = await lastSaveOf(pune.id);
  expect(await rowOf(pune.id)).toMatchObject({ isPinned: true });
  await step(() => setPinned(pune.id, false, now));

  const agra = await step(() => remember('Lives in Agra', {}, now));
  await step(() => setPinned(agra.id, true, now));
  await step(() => inChat({ replaces: [agra.id] }));
  const replacing = await lastSaveOf(pune.id);
  expect(await rowOf(pune.id)).toMatchObject({ pinSuggestedAt: now });
  expect(await step(() => undoSave(pune.id, created, now))).toEqual(NOT_LATEST);

  const goa = await step(() => remember('Lives in Goa', { replaces: [pune.id] }, now));
  const later = await lastSaveOf(goa.id);
  expect(await step(() => undoSave(pune.id, replacing, now))).toEqual(NOT_LATEST);
  expect(await step(() => undoSave(goa.id, later, now))).toBeUndefined();
  expect(await currentTexts()).toEqual(['Lives in Pune']);

  await step(() => undoStoppedAtEachQuery(pune.id, replacing, now));
  expect(await rowOf(pune.id)).toMatchObject({ isPinned: false, pinSuggestedAt: null });
  expect(await rowOf(agra.id)).toMatchObject({ isPinned: true, replacedAt: null });
  await step(() => setPinned(pune.id, true, now));

  // The text it would bring back is saved anew, so the undo has to wait for the undo of that save.
  const again = await step(() => remember(DELHI, {}, now));
  expect(await step(() => undoSave(pune.id, created, now))).toEqual(REPLACED_ONE_CHANGED);
  expect(await step(() => undo(again.id, now))).toBeUndefined();
  await step(() => undoStoppedAtEachQuery(pune.id, created, now));
  expect(await rowOf(delhi.id)).toMatchObject({ isPinned: true, replacedAt: null });

  const anew = await step(() => inChat({ replaces: [delhi.id, agra.id] }));
  const last = await lastSaveOf(anew.id);
  await store.finishReply({ replyId: chat.replyId, status: 'done' });
  await step(() => deleteUntilGone(chat.chatId, [anew.id]));
  expect(await step(() => undoSave(anew.id, last, now))).toEqual(UNKNOWN);
  expect(await currentTexts()).toEqual([]);
  // The rows from elsewhere stay, without a replacement.
  expect(await rowOf(delhi.id)).toMatchObject({ replacedAt: expect.any(Date), replacedBy: null });
});

const DELHI = 'Lives in Delhi';

/** What is current when a save of the text of the replaced row and the undo have both ended. */
async function expectOneOf(text: string): Promise<void> {
  expect((await currentTexts()).filter((current) => current === text)).toEqual([text]);
}

databaseTest('beside a save of the same text that came first', async () => {
  const delhi = await remember(DELHI);
  const pune = await remember('Lives in Pune', { replaces: [delhi.id] });
  const origin = await say(DELHI);
  let saving: ReturnType<ReturnType<typeof memoriesOn>['save']> | undefined;
  let undoing: ReturnType<typeof undo> | undefined;
  await holding(async (client) => {
    // The save has its locks and its row when it comes to its event.
    await client.query('lock table memory_events in share mode');
    saving = memoriesOn().save(newMemory(DELHI), origin, LATER);
    saving.catch(() => {});
    await expect.poll(waitingFor).toEqual(['relation']);
    undoing = undo(pune.id);
    undoing.catch(() => {});
    await expect.poll(async () => (await waitingFor()).sort()).toEqual(['advisory', 'relation']);
  });
  expect(await saving).toMatchObject({ isRepeat: false });
  expect(await undoing).toEqual(REPLACED_ONE_CHANGED);
  await expectOneOf(DELHI);
});

databaseTest('beside a save of the same text that came second', async () => {
  const delhi = await remember(DELHI);
  const pune = await remember('Lives in Pune', { replaces: [delhi.id] });
  const origin = await say(DELHI);
  let saving: ReturnType<ReturnType<typeof memoriesOn>['save']> | undefined;
  let undoing: ReturnType<typeof undo> | undefined;
  await holding(async (client) => {
    await client.query('select from memories where id = $1 for update', [delhi.id]);
    undoing = undo(pune.id);
    undoing.catch(() => {});
    // It waits for the row and holds the lock on its text already.
    await expect.poll(waitingFor).toEqual(['transactionid']);
    saving = memoriesOn().save(newMemory(DELHI), origin, LATER);
    saving.catch(() => {});
    await expect
      .poll(async () => (await waitingFor()).sort())
      .toEqual(['advisory', 'transactionid']);
  });
  expect(await undoing).toBeUndefined();
  expect(await saving).toMatchObject({ isRepeat: true, memory: { id: delhi.id } });
  await expectOneOf(DELHI);
});

databaseTest('beside a save of the same text, 50 times', MANY_ROUNDS, async () => {
  for (let round = 0; round < 50; round += 1) {
    const delhi = await remember(DELHI);
    const agra = await remember('Lives in Agra');
    const pune = await remember('Lives in Pune', { replaces: [delhi.id, agra.id] });
    const origins = [await say(DELHI), await say('Lives in Agra')] as const;
    const [undone, ...saves] = await Promise.all([
      undo(pune.id),
      memoriesOn().save(newMemory(DELHI), origins[0], LATER),
      memoriesOn().save(newMemory('Lives in Agra'), origins[1], LATER),
    ]);
    for (const saved of saves) expect(saved).toHaveProperty('memory');
    if (undone) expect(undone).toEqual(REPLACED_ONE_CHANGED);
    const expected = undone ? ['Lives in Pune', DELHI, 'Lives in Agra'] : [DELHI, 'Lives in Agra'];
    expect((await currentTexts()).sort()).toEqual(expected.sort());
    await pool.query('truncate memories cascade');
  }
});

/** The ids of the memories that nobody has locked against this lock. */
async function freeIds(lock: 'update' | 'key share' = 'update'): Promise<string[]> {
  const { rows } = await pool.query(`select id from memories order by id for ${lock} skip locked`);
  return rows.map(({ id }) => id);
}

databaseTest('crossing locks: the texts in their order, before any memory', async () => {
  // The ids are in the other order than the texts.
  const second = await remember('Lives in Nashik');
  const first = await remember('Lives in Agra');
  const pune = await remember('Lives in Pune', { replaces: [second.id, first.id] });
  const tryLock = `select pg_try_advisory_xact_lock(
    4312, hashtext(concat(current_schema(), ' ', $1::text))) as "isFree"`;
  let undoing: ReturnType<typeof undo> | undefined;
  await holding(async (client) => {
    await lockText(client, 'Lives in Agra');
    undoing = undo(pune.id);
    undoing.catch(() => {});
    await expect.poll(waitingFor).toEqual(['advisory']);
    expect((await pool.query(tryLock, ['Lives in Nashik'])).rows).toEqual([{ isFree: true }]);
    expect(await freeIds()).toEqual([second.id, first.id, pune.id]);
  });
  expect(await undoing).toBeUndefined();
});

databaseTest('crossing locks: every memory is locked by ascending id', async () => {
  const lowest = await remember('Has a friend next door');
  const chat = await say('Lives in Pune');
  const pune = await remember('Lives in Pune', { links: [lowest.id] }, NOW, chat);
  const delhi = await remember(DELHI);
  await remember('Lives in Pune', { replaces: [delhi.id] }, LATER, chat);
  const higher = await remember('Walks by the river', { links: [pune.id] });
  const unrelated = await remember('Rides a green bicycle');
  let undoing: ReturnType<typeof undo> | undefined;
  await holding(async (client) => {
    await client.query('lock table memory_events in share mode');
    await holding(async (lower) => {
      await lower.query('select from memories where id = $1 for update', [lowest.id]);
      undoing = undo(pune.id);
      undoing.catch(() => {});
      await expect.poll(waitingFor).toEqual(['transactionid']);
      expect(await freeIds()).toEqual([pune.id, delhi.id, higher.id, unrelated.id]);
    });
    await expect.poll(waitingFor).toEqual(['relation']);
    expect(await freeIds()).toEqual([unrelated.id]);
    // Nobody can link to them either, which takes the weakest lock of all.
    expect(await freeIds('key share')).toEqual([unrelated.id]);
  });
  expect(await undoing).toBeUndefined();
});

databaseTest('crossing locks: a link that comes while the undo waits', async () => {
  const friend = await remember('Has a friend next door');
  const pune = await remember('Lives in Pune');
  let undoing: ReturnType<typeof undo> | undefined;
  await holding(async (deleting) => {
    // Holds a lock on the table of messages, by which `waitingFor` finds it.
    await deleting.query('select from messages');
    const lock = 'select from memories where id = $1 for update';
    let lockingFriend: Promise<unknown> | undefined;
    await holding(async (client) => {
      await client.query('select from memories where id = $1 for no key update', [pune.id]);
      await client.query('insert into memory_links values ($1, $2)', [friend.id, pune.id]);
      undoing = undo(pune.id);
      undoing.catch(() => {});
      await expect.poll(waitingFor).toHaveLength(1);
      lockingFriend = deleting.query(lock, [friend.id]);
      await expect.poll(waitingFor).toHaveLength(2);
      await client.query('commit');
      await lockingFriend;
      // Free, since the undo lets go of it before it waits for the lower id.
      const { rowCount } = await deleting.query(lock, [pune.id]);
      // Still there: the undo deletes nothing before the other end of the new link is locked.
      expect(rowCount).toBe(1);
    });
    await deleting.query('commit');
  });
  expect(await undoing).toBeUndefined();
  expect(await currentTexts()).toEqual(['Has a friend next door']);
  expect((await readMemoryTables()).links).toEqual([]);
});

databaseTest('crossing locks: a step that comes while the undo waits', async () => {
  const chat = await say('Lives in Pune');
  const pune = await remember('Lives in Pune', {}, NOW, chat);
  const delhi = await remember(DELHI);
  let saving: ReturnType<typeof remember> | undefined;
  let undoing: ReturnType<typeof undo> | undefined;
  await holding(async (client) => {
    await client.query('lock table memory_events in share mode');
    saving = remember('Lives in Pune', { replaces: [delhi.id] }, LATER, chat);
    saving.catch(() => {});
    await expect.poll(waitingFor).toEqual(['relation']);
    undoing = undo(pune.id);
    undoing.catch(() => {});
    await expect.poll(waitingFor).toHaveLength(2);
  });
  expect(await saving).toMatchObject({ id: pune.id });
  // It names the save that made the memory, which was the latest only until it waited.
  expect(await undoing).toEqual(NOT_LATEST);
  expect(await currentTexts()).toEqual(['Lives in Pune']);
});

databaseTest('crossing locks: the record of the save comes last', async () => {
  const { pune } = await replaceTwo(false);
  const before = await readMemoryTables();
  let undoing: ReturnType<typeof undo> | undefined;
  await holding(async (client) => {
    // As the delete of a chat does it.
    await client.query('delete from memory_saves');
    undoing = undo(pune.id);
    undoing.catch(() => {});
    await expect.poll(waitingFor).toEqual(['transactionid']);
    expect(await freeIds()).toEqual([]);
    await client.query('commit');
  });
  expect(await undoing).toEqual(UNKNOWN);
  expect(await readMemoryTables()).toEqual(before);
});

databaseTest('crossing locks: a repeat that comes while the undo waits', async () => {
  const pune = await remember('Lives in Pune');
  const elsewhere = await say('Lives in Pune');
  let saving: ReturnType<typeof remember> | undefined;
  let undoing: ReturnType<typeof undo> | undefined;
  await holding(async (client) => {
    await client.query('lock table memory_events in share mode');
    saving = remember('Lives in Pune', {}, LATER, elsewhere);
    saving.catch(() => {});
    await expect.poll(waitingFor).toEqual(['relation']);
    undoing = undo(pune.id);
    undoing.catch(() => {});
    await expect.poll(waitingFor).toHaveLength(2);
  });
  expect(await saving).toMatchObject({ id: pune.id, useCount: 1 });
  expect(await undoing).toEqual(NOT_LATEST);
  expect(await currentTexts()).toEqual(['Lives in Pune']);
});

databaseTest(
  'crossing locks: beside a save that names the replaced row, 50 times',
  MANY_ROUNDS,
  async () => {
    for (let round = 0; round < 50; round += 1) {
      const friend = await remember('Has a friend next door');
      const delhi = await remember(DELHI, { links: [friend.id] });
      const pune = await remember('Lives in Pune', { replaces: [delhi.id], links: [friend.id] });
      const origins = [await say('Lives in Nashik'), await say('Lives in Agra')] as const;
      const [undone, namingOld, namingNew] = await Promise.all([
        undo(pune.id),
        memoriesOn().save(newMemory('Lives in Nashik', { replaces: [delhi.id] }), origins[0], NOW),
        memoriesOn().save(newMemory('Lives in Agra', { replaces: [pune.id] }), origins[1], NOW),
      ]);
      const expected = ['Has a friend next door'];
      if ('refused' in namingNew) {
        expect(namingNew.refused).toBe('unknown_memory');
        expect(undone).toBeUndefined();
        expected.push('refused' in namingOld ? DELHI : 'Lives in Nashik');
      } else {
        expect(undone).toEqual(NOT_LATEST);
        expected.push('Lives in Agra');
      }
      if ('refused' in namingOld) expect(namingOld.refused).toBe('unknown_memory');
      expect(await currentTexts()).toEqual(expected);
      await pool.query('truncate memories cascade');
    }
  },
);

databaseTest('crossing locks: two undos over crossing links, 50 times', MANY_ROUNDS, async () => {
  for (let round = 0; round < 50; round += 1) {
    const chat = await say('Lives in Pune');
    const pune = await remember('Lives in Pune', {}, NOW, chat);
    const friend = await remember('Has a friend next door', { links: [pune.id] });
    const delhi = await remember(DELHI, { links: [pune.id, friend.id] });
    const agra = await remember('Has a friend in Agra', { links: [pune.id] });
    // The two are linked to each other and to the same friend, and each has a row behind it.
    await remember('Lives in Pune', { replaces: [agra.id] }, NOW, chat);
    const goa = await remember('Lives in Goa', { replaces: [delhi.id], links: [pune.id] });
    const [one, other] = await Promise.all([undo(pune.id), undo(goa.id)]);
    expect([one, other]).toEqual([undefined, undefined]);
    // The step before the replacing made the first of them.
    const [again, last] = await Promise.all([undo(pune.id), undo(delhi.id)]);
    expect([again, last]).toEqual([undefined, undefined]);
    expect(await currentTexts()).toEqual(['Has a friend next door', 'Has a friend in Agra']);
    expect((await readMemoryTables()).links).toEqual([]);
    await pool.query('truncate memories cascade');
  }
});

/** Deletes the chat as a page does that shows the new list each time it changed. */
async function deleteUntilGone(chatId: string, shown: string[]): Promise<void> {
  let deletedMemoryIds = shown;
  let pinnedMemoryIds: string[] = [];
  for (;;) {
    try {
      const decided = { deletedMemoryIds, keptMemoryIds: [], pinnedMemoryIds };
      return await store.deleteChat(chatId, { ...decided, now: LATER });
    } catch (error) {
      if (!(error instanceof ChatMemoriesChangedError)) throw error;
      const { deleted } = error.memories;
      deletedMemoryIds = deleted.map(({ id }) => id);
      pinnedMemoryIds = deleted.filter(({ isPinned }) => isPinned).map(({ id }) => id);
    }
  }
}

databaseTest('crossing locks: beside the delete of a chat, 50 times', MANY_ROUNDS, async () => {
  for (let round = 0; round < 50; round += 1) {
    const chat = await say('My friend next door');
    // Goes with the chat too, and has a lower id than the memory it is linked to.
    const friend = await remember('My friend next door', {}, NOW, chat);
    const inChat = { quote: 'My friend next door' };
    const known = { ...inChat, links: [friend.id] };
    const pune = await remember('Lives in Pune', known, NOW, chat);
    const delhi = await remember(DELHI);
    await remember('Lives in Pune', { ...inChat, replaces: [delhi.id] }, NOW, chat);
    const agra = await remember('Lives in Agra');
    const goa = await remember(
      'Lives in Goa',
      { ...inChat, replaces: [agra.id], links: [pune.id] },
      NOW,
      chat,
    );
    await store.finishReply({ replyId: chat.replyId, status: 'done' });
    const puneSave = (await saveIdsOf(pune.id)).at(-1) ?? '';
    const [goaSave = ''] = await saveIdsOf(goa.id);

    const [puneUndo, goaUndo] = await Promise.all([
      memoriesOn().undo(pune.id, puneSave, LATER),
      memoriesOn().undo(goa.id, goaSave, LATER),
      deleteUntilGone(chat.chatId, [friend.id, pune.id, goa.id]),
    ]);
    for (const outcome of [puneUndo, goaUndo]) {
      if (outcome) expect(outcome).toEqual(UNKNOWN);
    }
    // The rows from elsewhere stay, and are current only when the undo came first.
    const expected = [...(puneUndo ? [] : [DELHI]), ...(goaUndo ? [] : ['Lives in Agra'])];
    expect(await currentTexts()).toEqual(expected);
    const { memories, links } = await readMemoryTables();
    expect(memories.map(({ id }) => id)).toEqual([delhi.id, agra.id]);
    expect(links).toEqual([]);
    await pool.query('truncate memories cascade');
  }
});
