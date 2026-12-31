import type { Pool, PoolClient } from 'pg';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type {
  Embedder,
  Memory,
  NewMemory,
  NewMemoryCheck,
  Origin,
  Refusal,
  ReplaceInside,
} from './memory.ts';
import { forgetSourcesOf } from './memory-forgetting.ts';
import { checkNewMemory } from './memory-origin.ts';
import { createMemorySaving, lockText } from './memory-save.ts';
import { insertTestMemory } from './memory-test-rows.ts';
import { applyMigrations } from './migrate.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const NOW = new Date('2027-02-01T09:00:00Z');
const LATER = new Date('2027-02-03T09:00:00Z');
const TEXT = 'Grows leeks behind the house';
const NOTHING_STORED = { memories: 0, sources: 0, events: 0, links: 0 };

let pool: Pool;
let dropSchema: () => Promise<void>;

beforeEach(async () => {
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (url === undefined) return;
  await dropSchema();
});

type Said = { origin: Origin; messageId: string };

/** A chat with a message of the owner that says it, and the reply that runs. */
async function say(text = 'I grow leeks behind the house.'): Promise<Said> {
  const chat = await pool.query('insert into chats default values returning id');
  const chatId = chat.rows[0].id;
  const { rows } = await pool.query(
    `insert into messages (chat_id, role, status, text)
     values ($1, 'user', null, $2), ($1, 'assistant', 'running', '') returning id`,
    [chatId, text],
  );
  const [message, reply] = rows;
  return {
    origin: { chatId, replyId: reply.id, sessionId: `session-${chatId}` },
    messageId: message.id,
  };
}

function newMemory(members: Partial<NewMemory> = {}): NewMemory {
  return {
    text: TEXT,
    kind: 'person',
    subjects: [],
    searchWords: '',
    quote: 'I grow leeks behind the house',
    ...members,
  };
}

type Checked = Exclude<Awaited<ReturnType<NewMemoryCheck>>, Refusal>;

/** Takes the input as it is, with the first message of the chat as its source. */
function acceptWith(members: Partial<Checked> = {}): NewMemoryCheck {
  return async (client, { text, subjects, searchWords }, { chatId }) => {
    const { rows } = await client.query(
      'select id from messages where chat_id = $1 order by id limit 1',
      [chatId],
    );
    return { text, subjects, searchWords, sourceMessageId: rows[0].id, leftOut: [], ...members };
  };
}

const noEmbedder: Embedder = { embed: async () => undefined };

function savingWith(
  parts: { check?: NewMemoryCheck; embedder?: Embedder; replaceInside?: ReplaceInside } = {},
) {
  return createMemorySaving({
    pool,
    check: acceptWith(),
    embedder: noEmbedder,
    replaceInside: async () => undefined,
    ...parts,
  });
}

/** Replaces as the real one does, without a pin or links to hand on. */
const markReplaced: ReplaceInside = async (client, replacementId, replaces, now) => {
  await client.query(
    'update memories set replaced_at = $3, replaced_by = $1 where id = any($2::bigint[])',
    [replacementId, replaces, now],
  );
  return undefined;
};

async function currentTexts(): Promise<string[]> {
  const { rows } = await pool.query(
    'select text from memories where replaced_at is null order by id',
  );
  return rows.map(({ text }) => text);
}

type Outcome = Awaited<ReturnType<ReturnType<typeof savingWith>['save']>>;

function savedOf(outcome: Outcome) {
  if ('refused' in outcome) throw new Error(outcome.sentence);
  return outcome;
}

async function counts() {
  const { rows } = await pool.query(
    `select (select count(*)::int from memories) as memories,
       (select count(*)::int from memory_sources) as sources,
       (select count(*)::int from memory_events) as events,
       (select count(*)::int from memory_links) as links`,
  );
  return rows[0];
}

async function eventsOf(memoryId: string) {
  const { rows } = await pool.query(
    `select action, other_memory_ids as others, at from memory_events
     where memory_id = $1 order by id`,
    [memoryId],
  );
  return rows;
}

/** The records of the saves in the order in which they were written. */
async function records() {
  const { rows } = await pool.query('select * from memory_saves order by id');
  return rows;
}

async function lastEventId(memoryId: string): Promise<string> {
  const { rows } = await pool.query(
    'select id from memory_events where memory_id = $1 order by id desc limit 1',
    [memoryId],
  );
  return rows[0].id;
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

function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

function vectorOf(first: number): number[] {
  return [first, ...new Array<number>(383).fill(0)];
}

async function storedVectors() {
  const { rows } = await pool.query(
    `select text_vector::text as "textVector", words_vector::text as "wordsVector"
     from memories order by id`,
  );
  return rows;
}

databaseTest('a save stores what the check returned', async () => {
  const { origin, messageId } = await say();
  const check = acceptWith({
    text: 'Cleaned text',
    subjects: ['Leeks'],
    searchWords: 'garden',
    leftOut: ['subjects'],
  });
  const input = newMemory({ kind: 'plan', endsOn: '2028-02-29', suggestPin: true });
  const memory: Memory = {
    id: expect.any(String),
    text: 'Cleaned text',
    kind: 'plan',
    subjects: ['Leeks'],
    searchWords: 'garden',
    endsOn: '2028-02-29',
    isPinned: false,
    pinSuggestedAt: NOW,
    useCount: 0,
    lastUsedAt: null,
    createdAt: NOW,
    replacedAt: null,
    replacedBy: null,
  };
  const saved = savedOf(await savingWith({ check }).save(input, origin, NOW));
  expect(saved).toEqual({ memory, isRepeat: false, leftOut: ['subjects'] });
  const sources = await pool.query('select * from memory_sources');
  expect(sources.rows).toEqual([
    {
      memory_id: saved.memory.id,
      chat_id: origin.chatId,
      session_id: origin.sessionId,
      message_id: messageId,
      added_at: NOW,
    },
  ]);
  expect(await eventsOf(saved.memory.id)).toEqual([
    { action: 'created', others: [], at: NOW },
    { action: 'pin_suggested', others: [], at: NOW },
  ]);
});

databaseTest('a save without the optional members', async () => {
  const { origin } = await say();
  const { memory } = savedOf(await savingWith().save(newMemory(), origin, NOW));
  expect(memory).toMatchObject({ endsOn: null, pinSuggestedAt: null });
  expect(await eventsOf(memory.id)).toEqual([{ action: 'created', others: [], at: NOW }]);
});

databaseTest('a refusal of the check stores nothing', async () => {
  const { origin } = await say();
  const refusal: Refusal = { refused: 'secret', sentence: 'Not saved: a secret.' };
  const embed = vi.fn(noEmbedder.embed);
  const check: NewMemoryCheck = async (client) => {
    // Shows that the check runs inside the transaction that is rolled back.
    await client.query("insert into memory_events (memory_id, action, at) values (1, 'kept', $1)", [
      NOW,
    ]);
    return refusal;
  };
  await insertTestMemory(pool);
  const outcome = await savingWith({ check, embedder: { embed } }).save(newMemory(), origin, NOW);
  expect(outcome).toEqual(refusal);
  expect(await counts()).toEqual({ ...NOTHING_STORED, memories: 1 });
  expect(embed).not.toHaveBeenCalled();
});

databaseTest('each member that was left out is not stored', async () => {
  const { origin } = await say();
  const input = newMemory({ endsOn: 'infinity', links: ['999', 'x'], suggestPin: true });
  const leftOut = ['endsOn', 'links', 'suggestPin'];
  const saved = savedOf(
    await savingWith({ check: acceptWith({ leftOut }) }).save(input, origin, NOW),
  );
  expect(saved).toMatchObject({ memory: { endsOn: null, pinSuggestedAt: null }, leftOut });
  expect(await eventsOf(saved.memory.id)).toHaveLength(1);
  expect(await counts()).toEqual({ memories: 1, sources: 1, events: 1, links: 0 });
});

databaseTest('no real day', async () => {
  const { origin } = await say();
  for (const endsOn of [
    'infinity',
    'tomorrow',
    '',
    '10000-01-01',
    '0000-01-01',
    '2027-02-30',
    '2027-02-29',
    '2027-13-01',
    '2027-3-1',
    '2027-03-31 ',
  ]) {
    expect(await savingWith().save(newMemory({ endsOn }), origin, NOW), endsOn).toEqual({
      refused: 'text',
      sentence: expect.stringContaining('no real day'),
    });
  }
  expect(await counts()).toEqual(NOTHING_STORED);
});

databaseTest('six subjects, and repeated ones', async () => {
  const { origin } = await say();
  const repeated = ['Leeks', 'ＬＥＥＫＳ', 'garden', 'leeks', 'Garden', 'house', 'soil', 'rain'];
  const five = savedOf(await savingWith().save(newMemory({ subjects: repeated }), origin, NOW));
  expect(five.memory.subjects).toEqual(['Leeks', 'garden', 'house', 'soil', 'rain']);
  expect(five.leftOut).toEqual([]);

  const subjects = ['one', 'two', 'three', 'four', 'five', 'six'];
  const input = newMemory({ text: 'Counts to six', subjects });
  const six = savedOf(await savingWith().save(input, origin, NOW));
  expect(six.memory.subjects).toEqual(subjects.slice(0, 5));
  expect(six.leftOut).toEqual(['subjects']);

  const check = acceptWith({ leftOut: ['subjects'] });
  const both = await savingWith({ check }).save({ ...input, text: 'Counts again' }, origin, NOW);
  expect(savedOf(both).leftOut).toEqual(['subjects']);
});

databaseTest('links to current memories', async () => {
  const { origin } = await say();
  const first = await insertTestMemory(pool, { text: 'First' });
  const second = await insertTestMemory(pool, { text: 'Second' });
  const input = newMemory({ links: [second, first, second] });
  const { memory } = savedOf(await savingWith().save(input, origin, NOW));
  const { rows } = await pool.query('select * from memory_links order by memory_id');
  expect(rows).toEqual([
    { memory_id: first, linked_memory_id: memory.id },
    { memory_id: second, linked_memory_id: memory.id },
  ]);
  expect(await eventsOf(memory.id)).toEqual([
    { action: 'created', others: [], at: NOW },
    { action: 'linked', others: [second, first], at: NOW },
  ]);
});

databaseTest('an unknown memory', async () => {
  const { origin } = await say();
  const current = await insertTestMemory(pool, { text: 'Current' });
  const replaced = await insertTestMemory(pool, { text: 'Old', replacedAt: NOW });
  const replaceInside = vi.fn<ReplaceInside>(async () => undefined);
  const saving = savingWith({ replaceInside });
  for (const members of [
    { links: [current, '999'] },
    { links: [current, replaced] },
    { links: ['m1'] },
    { links: ['99999999999999999999'] },
    { replaces: ['m1'] },
    { replaces: ['99999999999999999999'] },
    { replaces: [current, '999'] },
  ]) {
    const outcome = await saving.save(newMemory(members), origin, NOW);
    expect(outcome, JSON.stringify(members)).toEqual({
      refused: 'unknown_memory',
      sentence: expect.stringContaining('does not exist or was replaced'),
    });
  }
  expect(replaceInside).not.toHaveBeenCalled();
  expect(await counts()).toEqual({ ...NOTHING_STORED, memories: 2 });
});

databaseTest('a save that replaces', async () => {
  const { origin } = await say();
  const old = await insertTestMemory(pool, { text: 'Grows okra' });
  const calls: unknown[] = [];
  const replaceInside: ReplaceInside = async (client, newMemoryId, replaces, now) => {
    calls.push([newMemoryId, replaces, now]);
    await client.query('update memories set replaced_at = $2, replaced_by = $3 where id = $1', [
      old,
      now,
      newMemoryId,
    ]);
    await client.query('update memories set is_pinned = true where id = $1', [newMemoryId]);
    return undefined;
  };
  const input = newMemory({ replaces: [old, old] });
  const { memory } = savedOf(await savingWith({ replaceInside }).save(input, origin, NOW));
  expect(calls).toEqual([[memory.id, [old], NOW]]);
  // What the replacing changed on the new memory is in the answer.
  expect(memory.isPinned).toBe(true);
  const { rows } = await pool.query('select replaced_by from memories where id = $1', [old]);
  expect(rows).toEqual([{ replaced_by: memory.id }]);
  expect(await eventsOf(memory.id)).toEqual([{ action: 'created', others: [old], at: NOW }]);
});

databaseTest('a refusal of the replacing stores nothing', async () => {
  const { origin } = await say();
  const old = await insertTestMemory(pool, { text: 'Grows okra' });
  const refusal: Refusal = { refused: 'unknown_memory', sentence: 'Not saved: replaced.' };
  const replaceInside: ReplaceInside = async (client, newMemoryId) => {
    // It sees the new memory, so it runs in the same transaction.
    const { rowCount } = await client.query('select from memories where id = $1', [newMemoryId]);
    expect(rowCount).toBe(1);
    return refusal;
  };
  const input = newMemory({ replaces: [old], links: [old] });
  expect(await savingWith({ replaceInside }).save(input, origin, NOW)).toEqual(refusal);
  expect(await counts()).toEqual({ ...NOTHING_STORED, memories: 1 });
});

databaseTest('vectors when the model answers', async () => {
  const { origin } = await say();
  const calls: unknown[] = [];
  const embedder: Embedder = {
    async embed(texts, as) {
      // The memory is stored, and nothing is held while the model works.
      const busyConnections = pool.totalCount - pool.idleCount;
      calls.push({ texts, as, busyConnections, ...(await counts()) });
      return texts.map((_text, index) => vectorOf(index + 1));
    },
  };
  const saving = savingWith({ embedder });
  await saving.save(newMemory({ searchWords: 'garden' }), origin, NOW);
  await saving.save(newMemory({ text: 'Plays chess' }), origin, NOW);
  expect(calls).toEqual([
    {
      texts: [TEXT, 'garden'],
      as: 'passage',
      busyConnections: 0,
      memories: 1,
      sources: 1,
      events: 1,
      links: 0,
    },
    expect.objectContaining({ texts: ['Plays chess'] }),
  ]);
  expect(await storedVectors()).toEqual([
    { textVector: JSON.stringify(vectorOf(1)), wordsVector: JSON.stringify(vectorOf(2)) },
    { textVector: JSON.stringify(vectorOf(1)), wordsVector: null },
  ]);
});

databaseTest('no vectors when the model gives none that is usable', async () => {
  const { origin } = await say();
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const answers: Embedder['embed'][] = [
    async () => undefined,
    async () => [],
    async () => [vectorOf(0), [1, 2, 3]],
    async () => [vectorOf(1e300), vectorOf(Number.NaN)],
    async () => Promise.reject(new Error('Grows leeks')),
  ];
  for (const [index, embed] of answers.entries()) {
    const input = newMemory({ text: `Fact ${index}`, searchWords: 'garden' });
    expect(savedOf(await savingWith({ embedder: { embed } }).save(input, origin, NOW))).toEqual(
      expect.objectContaining({ isRepeat: false }),
    );
  }
  const none = { textVector: null, wordsVector: null };
  expect(await storedVectors()).toEqual(answers.map(() => none));
  expect(logged.mock.calls).toEqual([['Could not store the vectors of a memory (Error)']]);
});

databaseTest('a vector that came meanwhile stays, and a replaced memory gets none', async () => {
  const { origin } = await say();
  const filled: Embedder = {
    async embed() {
      await pool.query('update memories set text_vector = $1', [JSON.stringify(vectorOf(7))]);
      return [vectorOf(1), vectorOf(2)];
    },
  };
  const input = newMemory({ searchWords: 'garden' });
  await savingWith({ embedder: filled }).save(input, origin, NOW);
  expect(await storedVectors()).toEqual([
    { textVector: JSON.stringify(vectorOf(7)), wordsVector: JSON.stringify(vectorOf(2)) },
  ]);
  await pool.query('delete from memories');
  const replaced: Embedder = {
    async embed() {
      await pool.query('update memories set replaced_at = $1', [NOW]);
      return [vectorOf(1), vectorOf(2)];
    },
  };
  await savingWith({ embedder: replaced }).save(input, origin, NOW);
  expect(await storedVectors()).toEqual([{ textVector: null, wordsVector: null }]);
});

databaseTest('the same fact twice', async () => {
  const first = await say();
  const second = await say();
  const embed = vi.fn(noEmbedder.embed);
  const saving = savingWith({ embedder: { embed } });
  const { memory } = savedOf(await saving.save(newMemory(), first.origin, NOW));
  const again = savedOf(await saving.save(newMemory(), second.origin, LATER));
  expect(again).toEqual({
    memory: { ...memory, useCount: 1, lastUsedAt: LATER },
    isRepeat: true,
    leftOut: [],
  });
  const sources = await pool.query(
    'select message_id, session_id, added_at from memory_sources order by message_id',
  );
  expect(sources.rows).toEqual([
    { message_id: first.messageId, session_id: first.origin.sessionId, added_at: NOW },
    { message_id: second.messageId, session_id: second.origin.sessionId, added_at: LATER },
  ]);
  expect(await eventsOf(memory.id)).toEqual([
    { action: 'created', others: [], at: NOW },
    { action: 'repeated', others: [], at: LATER },
  ]);
  expect(embed).toHaveBeenCalledTimes(1);

  // A message that is a source already is no new use. Another one is.
  const muchLater = new Date('2027-02-05T09:00:00Z');
  expect(await saving.save(newMemory(), second.origin, muchLater)).toEqual(again);
  expect(await counts()).toEqual({ memories: 1, sources: 2, events: 2, links: 0 });
  const third = savedOf(await saving.save(newMemory(), (await say()).origin, muchLater));
  expect(third.memory).toMatchObject({ useCount: 2, lastUsedAt: muchLater });
  expect(await counts()).toEqual({ memories: 1, sources: 3, events: 3, links: 0 });
});

databaseTest('the same fact twice, where only a current memory counts', async () => {
  const { origin } = await say();
  const old = await insertTestMemory(pool, { text: TEXT, replacedAt: NOW });
  await insertTestMemory(pool, { text: TEXT.toUpperCase() });
  await insertTestMemory(pool, { text: `${TEXT}.` });
  // Naming the replaced one locks it too, which does not make it the known one.
  const saved = savedOf(await savingWith().save(newMemory({ replaces: [old] }), origin, NOW));
  expect(saved.isRepeat).toBe(false);
});

databaseTest('the same fact twice, with members that the first does not have', async () => {
  const { origin } = await say();
  const later = await say();
  const other = await insertTestMemory(pool, { text: 'Grows okra' });
  const saving = savingWith();
  const input = newMemory({ subjects: ['leeks'], searchWords: 'garden', endsOn: '2027-03-31' });
  const { memory } = savedOf(await saving.save(input, origin, NOW));
  expect(savedOf(await saving.save(input, origin, LATER)).leftOut).toEqual([]);
  for (const subjects of [['Leeks'], ['ｌｅｅｋｓ']]) {
    expect(savedOf(await saving.save({ ...input, subjects }, origin, LATER)).leftOut).toEqual([]);
  }
  // A member that was not given is not left out.
  expect(savedOf(await saving.save(newMemory(), origin, LATER)).leftOut).toEqual([]);

  const changed = savedOf(
    await saving.save(
      {
        ...input,
        kind: 'plan',
        subjects: ['soil'],
        searchWords: 'vegetable',
        endsOn: '2027-04-30',
        replaces: [other],
        links: [other],
        suggestPin: true,
      },
      later.origin,
      LATER,
    ),
  );
  expect(changed).toEqual({
    memory: { ...memory, useCount: 1, lastUsedAt: LATER },
    isRepeat: true,
    leftOut: ['kind', 'subjects', 'searchWords', 'endsOn', 'links', 'suggestPin'],
  });
  expect((await counts()).links).toBe(0);
});

databaseTest('a repeat that replaces', async () => {
  const chats = [await say(), await say(), await say(), await say()] as const;
  const saving = savingWith({ replaceInside: markReplaced });
  const save = async (text: string, { origin }: Said, now: Date, replaces?: string[]) =>
    savedOf(await saving.save(newMemory({ text, replaces }), origin, now));
  const delhi = (await save('Lives in Delhi', chats[0], NOW)).memory;
  const pune = (await save('Lives in Pune', chats[1], NOW)).memory;
  expect(await currentTexts()).toEqual(['Lives in Delhi', 'Lives in Pune']);

  // The known memory is named too, and stays out of what it replaces.
  const replaced = await save('Lives in Pune', chats[2], LATER, [pune.id, delhi.id]);
  expect(replaced).toEqual({
    memory: { ...pune, useCount: 1, lastUsedAt: LATER },
    isRepeat: true,
    leftOut: [],
  });
  expect(await currentTexts()).toEqual(['Lives in Pune']);
  const events = [
    { action: 'created', others: [], at: NOW },
    { action: 'repeated', others: [], at: LATER },
    { action: 'replaced', others: [delhi.id], at: LATER },
  ];
  expect(await eventsOf(pune.id)).toEqual(events);
  expect(await counts()).toEqual({ memories: 2, sources: 3, events: 4, links: 0 });

  const alone = await save('Lives in Pune', chats[3], LATER, [pune.id]);
  expect(alone).toMatchObject({ memory: { useCount: 2 }, isRepeat: true, leftOut: [] });
  expect(await eventsOf(pune.id)).toEqual([
    ...events,
    { action: 'repeated', others: [], at: LATER },
  ]);
});

databaseTest('the same message replaces', async () => {
  const { origin } = await say();
  const saving = savingWith({ replaceInside: markReplaced });
  const save = async (text: string, now: Date, replaces?: string[]) =>
    savedOf(await saving.save(newMemory({ text, replaces }), origin, now));
  const delhi = (await save('Lives in Delhi', NOW)).memory;
  const pune = (await save('Lives in Pune', NOW)).memory;
  const before = await counts();
  const onlyItself = await save('Lives in Pune', LATER, [pune.id]);
  expect(onlyItself).toEqual({ memory: pune, isRepeat: true, leftOut: [] });
  expect(await counts()).toEqual(before);
  expect(await currentTexts()).toEqual(['Lives in Delhi', 'Lives in Pune']);

  const replaced = await save('Lives in Pune', LATER, [delhi.id]);
  expect(replaced).toEqual({ memory: pune, isRepeat: true, leftOut: [] });
  expect(await currentTexts()).toEqual(['Lives in Pune']);
  expect(await counts()).toEqual({ ...before, events: before.events + 1 });
  expect(await eventsOf(pune.id)).toEqual([
    { action: 'created', others: [], at: NOW },
    { action: 'replaced', others: [delhi.id], at: LATER },
  ]);
});

databaseTest('a save leaves one record: a new memory', async () => {
  const { origin } = await say();
  const plain = await insertTestMemory(pool, { text: 'Grows okra' });
  const pinned = await insertTestMemory(pool, { text: 'Grows beans', isPinned: true });
  const linked = await insertTestMemory(pool, { text: 'Has a garden', isPinned: true });
  const saving = savingWith({
    check: acceptWith({ leftOut: ['subjects'] }),
    replaceInside: markReplaced,
  });
  const input = newMemory({ replaces: [pinned, plain], links: [linked], suggestPin: true });
  const { memory } = savedOf(await saving.save(input, origin, NOW, 'call-1'));
  const record = {
    id: expect.any(String),
    chat_id: origin.chatId,
    reply_id: origin.replyId,
    call_id: 'call-1',
    memory_id: memory.id,
    // The suggestion of the pin is the last of the three events of this step.
    event_id: await lastEventId(memory.id),
    is_repeat: false,
    replaced_ids: [plain, pinned],
    pinned_replaced_ids: [pinned],
    pin_suggested_before: null,
    left_out: ['subjects'],
    created_at: NOW,
    undone_at: null,
    point_id: null,
  };
  expect(await records()).toEqual([record]);

  const linking = newMemory({ text: 'Plants in rows', links: [linked] });
  const second = savedOf(await savingWith().save(linking, origin, NOW)).memory;
  const alone = savedOf(await savingWith().save(newMemory({ text: 'Alone' }), origin, NOW)).memory;
  // Without a `callId` the record holds none.
  const others = { ...record, call_id: null, replaced_ids: [], pinned_replaced_ids: [] };
  expect(await records()).toEqual([
    record,
    { ...others, memory_id: second.id, event_id: await lastEventId(second.id), left_out: [] },
    { ...others, memory_id: alone.id, event_id: await lastEventId(alone.id), left_out: [] },
  ]);
});

databaseTest('a save leaves one record: a repeat', async () => {
  const { origin } = await say();
  const suggestedAt = new Date('2027-01-20T09:00:00Z');
  const known = await insertTestMemory(pool, { text: TEXT, pinSuggestedAt: suggestedAt });
  const plain = await insertTestMemory(pool, { text: 'Grows okra' });
  const pinned = await insertTestMemory(pool, { text: 'Grows beans', isPinned: true });
  // As the real one does when a known memory replaces a pinned one.
  const replaceInside: ReplaceInside = async (client, replacementId, replaces, now) => {
    await client.query('update memories set pin_suggested_at = $2 where id = $1', [
      replacementId,
      now,
    ]);
    return markReplaced(client, replacementId, replaces, now);
  };
  const saving = savingWith({ replaceInside });
  const input = newMemory({ kind: 'plan', replaces: [known, pinned, plain] });
  const saved = savedOf(await saving.save(input, origin, NOW, 'call-1'));
  expect(saved).toMatchObject({ isRepeat: true, memory: { id: known, pinSuggestedAt: NOW } });
  const record = {
    id: expect.any(String),
    chat_id: origin.chatId,
    reply_id: origin.replyId,
    call_id: 'call-1',
    memory_id: known,
    event_id: await lastEventId(known),
    is_repeat: true,
    replaced_ids: [plain, pinned],
    pinned_replaced_ids: [pinned],
    pin_suggested_before: suggestedAt,
    left_out: ['kind'],
    created_at: NOW,
    undone_at: null,
    point_id: null,
  };
  expect(await records()).toEqual([record]);
  expect((await eventsOf(known)).at(-1)).toMatchObject({ action: 'replaced' });

  // Another message says it again and replaces nothing, though it writes the event `repeated`.
  const again = await say();
  await saving.save(newMemory({ kind: 'plan', replaces: [known] }), again.origin, LATER, 'call-2');
  expect((await eventsOf(known)).at(-1)).toMatchObject({ action: 'repeated' });
  expect(await records()).toEqual([
    record,
    {
      ...record,
      chat_id: again.origin.chatId,
      reply_id: again.origin.replyId,
      call_id: 'call-2',
      event_id: null,
      replaced_ids: [],
      pinned_replaced_ids: [],
      pin_suggested_before: NOW,
      created_at: LATER,
    },
  ]);
});

databaseTest('a save leaves one record, and a refused one none', async () => {
  const { origin } = await say();
  await insertTestMemory(pool, { text: TEXT });
  const old = await insertTestMemory(pool, { text: 'Grows okra' });
  const refusal: Refusal = { refused: 'unknown_memory', sentence: 'Not saved: replaced.' };
  const refusing = savingWith({ replaceInside: async () => refusal });
  // A repeat and a new memory, each refused by the last thing that can refuse it.
  for (const text of [TEXT, 'Plays chess']) {
    const input = newMemory({ text, replaces: [old] });
    expect(await refusing.save(input, origin, NOW, 'call-1')).toEqual(refusal);
  }
  const byCheck = savingWith({ check: async () => refusal });
  expect(await byCheck.save(newMemory(), origin, NOW, 'call-1')).toEqual(refusal);
  expect(await records()).toEqual([]);
});

databaseTest('a repeat whose replacing is refused changes nothing', async () => {
  const first = await say();
  const second = await say();
  const old = await insertTestMemory(pool, { text: 'Grows okra' });
  const refusal: Refusal = { refused: 'unknown_memory', sentence: 'Not saved: replaced.' };
  const saving = savingWith({ replaceInside: async () => refusal });
  const { memory } = savedOf(await saving.save(newMemory(), first.origin, NOW));
  const before = await counts();
  for (const { origin } of [first, second]) {
    expect(await saving.save(newMemory({ replaces: [old] }), origin, LATER)).toEqual(refusal);
    expect(await saving.save(newMemory({ replaces: ['999'] }), origin, LATER)).toMatchObject({
      refused: 'unknown_memory',
    });
  }
  expect(await counts()).toEqual(before);
  const { rows } = await pool.query('select use_count, last_used_at from memories where id = $1', [
    memory.id,
  ]);
  expect(rows).toEqual([{ use_count: 0, last_used_at: null }]);
});

databaseTest('the text lock is of its schema', async () => {
  if (url === undefined) return;
  const { origin } = await say();
  const other = await createTestSchema(url);
  /** Saves while a transaction of this pool holds the lock of the text. */
  async function saveBesideLock(
    lockingPool: Pool,
    text: string,
    whileHeld: (isSaved: () => boolean) => unknown,
  ) {
    const locking = await lockingPool.connect();
    let isSaved = false;
    let saving: Promise<void> | undefined;
    try {
      await locking.query('begin');
      await lockText(locking, text);
      saving = savingWith()
        .save(newMemory(), origin, NOW)
        .then((outcome) => {
          savedOf(outcome);
          isSaved = true;
        });
      await whileHeld(() => isSaved);
    } finally {
      locking.release(true);
      await saving;
    }
  }
  try {
    await saveBesideLock(other.pool, TEXT, (isSaved) => expect.poll(isSaved).toBe(true));
    await saveBesideLock(pool, `${TEXT}.`, (isSaved) => expect.poll(isSaved).toBe(true));
    await saveBesideLock(pool, TEXT, async (isSaved) => {
      await expect.poll(waitingFor).toEqual(['advisory']);
      expect(isSaved()).toBe(false);
    });
  } finally {
    await other.drop();
  }
});

databaseTest('the same fact twice, at once', async () => {
  const old = await insertTestMemory(pool, { text: 'Grows okra' });
  const first = await say();
  const second = await say();
  const { open, opened } = gate();
  const isInside = gate();
  const replaceInside: ReplaceInside = async () => {
    isInside.open();
    await opened;
    return undefined;
  };
  const saving = savingWith({ replaceInside });
  const firstSave = saving.save(newMemory({ replaces: [old] }), first.origin, NOW);
  await isInside.opened;
  // The first memory is written and not yet seen by others.
  const secondSave = saving.save(newMemory(), second.origin, LATER);
  try {
    await expect.poll(waitingFor).toEqual(['advisory']);
  } finally {
    open();
  }
  const firstSaved = savedOf(await firstSave);
  const secondSaved = savedOf(await secondSave);
  expect(firstSaved.isRepeat).toBe(false);
  expect(secondSaved).toMatchObject({ isRepeat: true, memory: { id: firstSaved.memory.id } });
  const { rows } = await pool.query(
    'select message_id from memory_sources where memory_id = $1 order by message_id',
    [firstSaved.memory.id],
  );
  expect(rows).toEqual([{ message_id: first.messageId }, { message_id: second.messageId }]);
});

databaseTest('the same fact twice, at once and from one message', async () => {
  const { origin, messageId } = await say();
  const saving = savingWith();
  const outcomes = await Promise.all([
    saving.save(newMemory(), origin, NOW),
    saving.save(newMemory(), origin, NOW),
  ]);
  const [first, second] = outcomes.map(savedOf);
  expect([first?.isRepeat, second?.isRepeat].toSorted()).toEqual([false, true]);
  expect(first?.memory).toEqual(second?.memory);
  expect(first?.memory.useCount).toBe(0);
  expect(await counts()).toEqual({ memories: 1, sources: 1, events: 1, links: 0 });
  const { rows } = await pool.query('select message_id from memory_sources');
  expect(rows).toEqual([{ message_id: messageId }]);
});

databaseTest.each([
  ['replaced', "update memories set replaced_at = '2027-02-01' where id = $1"],
  ['deleted', 'delete from memories where id = $1'],
])('a save while a memory it needs is being %s', async (_change, statement) => {
  const { origin } = await say();
  const known = await insertTestMemory(pool, { text: TEXT });
  const linked = await insertTestMemory(pool, { text: 'Grows okra' });
  const changing = await pool.connect();
  async function saveBeside(changedId: string, input: NewMemory) {
    await changing.query('begin');
    await changing.query(statement, [changedId]);
    const saving = savingWith().save(input, origin, LATER);
    await expect.poll(waitingFor).toEqual(['transactionid']);
    await changing.query('commit');
    return saving;
  }
  try {
    const saved = savedOf(await saveBeside(known, newMemory()));
    expect(saved.isRepeat).toBe(false);
    expect(saved.memory.id).not.toBe(known);
    const linking = newMemory({ text: 'Plants in rows', links: [linked] });
    expect(await saveBeside(linked, linking)).toMatchObject({ refused: 'unknown_memory' });
  } finally {
    changing.release(true);
  }
});

databaseTest('a link to a lower id, while the equal memory is being replaced', async () => {
  const { origin } = await say();
  const lower = await insertTestMemory(pool, { text: 'Grows okra' });
  const equal = await insertTestMemory(pool, { text: TEXT });
  const replacing = await pool.connect();
  const deleting = await pool.connect();
  try {
    await replacing.query('begin');
    await replacing.query('update memories set replaced_at = $2 where id = $1', [equal, NOW]);
    const saving = savingWith().save(newMemory({ links: [lower] }), origin, LATER);
    await expect.poll(waitingFor).toHaveLength(1);
    await deleting.query('begin');
    // Holds a lock on the table of messages, by which `waitingFor` finds it.
    await deleting.query('select from messages');
    const locking = deleting.query('select id from memories order by id for update');
    await expect.poll(waitingFor).toHaveLength(2);
    await replacing.query('commit');
    const [saved, locked] = await Promise.all([saving, locking]);
    expect(savedOf(saved).isRepeat).toBe(false);
    expect(locked.rows).toEqual([{ id: lower }, { id: equal }]);
  } finally {
    replacing.release(true);
    deleting.release(true);
  }
});

/** Deletes a chat with its memories, in the lock order that every delete of a chat keeps. */
async function deleteChat(client: PoolClient, chatId: string): Promise<void> {
  await client.query('select id from messages where chat_id = $1 order by id for update', [chatId]);
  await client.query('select id from chats where id = $1 for update', [chatId]);
  const { rows } = await client.query(
    `with going as (select memory_id as id from memory_sources where chat_id = $1)
     select id, id in (select id from going) as "isGoing" from memories
     where id in (select id from going) or replaced_by in (select id from going)
       or id in (select memory_id from memory_links where linked_memory_id in (select id from going))
       or id in (select linked_memory_id from memory_links where memory_id in (select id from going))
     order by id for update`,
    [chatId],
  );
  const goingIds = rows.filter(({ isGoing }) => isGoing).map(({ id }) => id);
  await client.query('delete from memory_sources where chat_id = $1', [chatId]);
  await client.query('delete from memories where id = any($1::bigint[])', [goingIds]);
  await client.query('delete from memory_saves where chat_id = $1', [chatId]);
  await client.query('delete from messages where chat_id = $1', [chatId]);
  await client.query('delete from chats where id = $1', [chatId]);
}

async function deleteInTransaction(chatId: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await deleteChat(client, chatId);
    await client.query('commit');
  } finally {
    client.release(true);
  }
}

databaseTest('beside a delete that came first', async () => {
  const { origin } = await say();
  const deleting = await pool.connect();
  try {
    await deleting.query('begin');
    await deleteChat(deleting, origin.chatId);
    const saving = savingWith({ check: checkNewMemory }).save(newMemory(), origin, NOW);
    await expect.poll(waitingFor).toEqual(['transactionid']);
    await deleting.query('commit');
    expect(await saving).toMatchObject({ refused: 'no_source' });
  } finally {
    deleting.release(true);
  }
  expect(await counts()).toEqual(NOTHING_STORED);
});

databaseTest('beside a delete that came second', async () => {
  const old = await insertTestMemory(pool, { text: 'Grows okra' });
  const { origin } = await say();
  const isInside = gate();
  const { open, opened } = gate();
  const replaceInside: ReplaceInside = async () => {
    isInside.open();
    await opened;
    return undefined;
  };
  const saving = savingWith({ check: checkNewMemory, replaceInside }).save(
    newMemory({ replaces: [old] }),
    origin,
    NOW,
  );
  await isInside.opened;
  const deleting = deleteInTransaction(origin.chatId);
  try {
    await expect.poll(waitingFor).toEqual(['transactionid']);
  } finally {
    open();
  }
  expect(savedOf(await saving).isRepeat).toBe(false);
  await deleting;
  // Only the memory that was there before is left.
  expect(await counts()).toEqual({ ...NOTHING_STORED, memories: 1 });
});

databaseTest('memories are locked by ascending id', async () => {
  const { origin } = await say();
  const ids: string[] = [];
  for (const text of ['First', 'Second', 'Third']) ids.push(await insertTestMemory(pool, { text }));
  const [first, second, third] = ids as [string, string, string];
  const holding = await pool.connect();
  try {
    await holding.query('begin');
    await holding.query('select from memories where id = $1 for update', [first]);
    const input = newMemory({ links: [third, second], replaces: [first] });
    const saving = savingWith().save(input, origin, NOW);
    await expect.poll(waitingFor).toEqual(['transactionid']);
    const free = await pool.query('select id from memories order by id for update skip locked');
    expect(free.rows).toEqual([{ id: second }, { id: third }]);
    await holding.query('commit');
    savedOf(await saving);
  } finally {
    holding.release(true);
  }
});

databaseTest('memories linked to a replaced one are locked by ascending id too', async () => {
  const { origin } = await say();
  const ids: string[] = [];
  for (const text of ['First', 'Second', 'Third', 'Fourth']) {
    ids.push(await insertTestMemory(pool, { text }));
  }
  const [first, second, third, fourth] = ids as [string, string, string, string];
  await pool.query('insert into memory_links values ($1, $2), ($2, $3)', [first, second, third]);
  const freeIds = async () => {
    const { rows } = await pool.query('select id from memories order by id for update skip locked');
    return rows.map(({ id }) => id);
  };
  const holding = await pool.connect();
  const isInside = gate();
  const { open, opened } = gate();
  const replaceInside: ReplaceInside = async () => {
    isInside.open();
    await opened;
    return undefined;
  };
  try {
    await holding.query('begin');
    await holding.query('select from memories where id = $1 for update', [first]);
    const saving = savingWith({ replaceInside }).save(
      newMemory({ replaces: [second] }),
      origin,
      NOW,
    );
    await expect.poll(waitingFor).toEqual(['transactionid']);
    expect(await freeIds()).toEqual([second, third, fourth]);
    await holding.query('commit');
    await isInside.opened;
    const freeWhileReplacing = await freeIds();
    open();
    savedOf(await saving);
    expect(freeWhileReplacing).toEqual([fourth]);
  } finally {
    holding.release(true);
  }
});

databaseTest(
  'beside a delete, 50 times',
  async () => {
    const saving = savingWith({ check: checkNewMemory });
    for (let round = 0; round < 50; round += 1) {
      const going = await say();
      const staying = await say();
      const texts = [`Grows leeks ${round}`, `Grows okra ${round}`];
      const ids: string[] = [];
      for (const text of texts) {
        const { memory } = savedOf(await saving.save(newMemory({ text }), going.origin, NOW));
        ids.push(memory.id);
      }
      // One save in the chat that goes, and two elsewhere that name or repeat its memories.
      const [inside, linking, repeating] = await Promise.all([
        saving.save(newMemory({ text: `Inside ${round}` }), going.origin, NOW),
        saving.save(
          newMemory({ text: `Linking ${round}`, links: ids.toReversed() }),
          staying.origin,
          NOW,
        ),
        saving.save(newMemory({ text: texts[1] }), (await say()).origin, NOW),
        deleteInTransaction(going.origin.chatId),
      ]);
      if ('refused' in inside) expect(inside.refused).toBe('no_source');
      if ('refused' in linking) expect(linking.refused).toBe('unknown_memory');
      savedOf(repeating);
      const left = await pool.query('select from memory_sources where chat_id = $1', [
        going.origin.chatId,
      ]);
      expect(left.rowCount).toBe(0);
      const inGoneChat = await pool.query('select from memories where text = $1', [
        `Inside ${round}`,
      ]);
      expect(inGoneChat.rowCount).toBe(0);
    }
  },
  60_000,
);

describe('a forgotten message', () => {
  const FORGOTTEN: Refusal = {
    refused: 'forgotten_message',
    sentence:
      'Not saved: the owner deleted or corrected a memory that came from this message, so nothing more is saved from it. Do not try again in other words or with another quote from it. When the owner says it again in a new message, quote that message.',
  };

  function realSaving() {
    return savingWith({ check: checkNewMemory, replaceInside: markReplaced });
  }

  async function forget(messageId: string): Promise<void> {
    await pool.query('insert into forgotten_memory_messages values ($1, $2)', [messageId, NOW]);
  }

  /** Another message of the owner in this chat, with the reply that runs after it. */
  async function sayMore({ origin }: Said, text: string): Promise<Said> {
    await pool.query("update messages set status = 'done' where id = $1", [origin.replyId]);
    const { rows } = await pool.query(
      `insert into messages (chat_id, role, status, text)
       values ($1, 'user', null, $2), ($1, 'assistant', 'running', '') returning id`,
      [origin.chatId, text],
    );
    const [message, reply] = rows;
    return { origin: { ...origin, replyId: reply.id }, messageId: message.id };
  }

  databaseTest('gives no memory, whatever the save says', async () => {
    const said = await say();
    const saving = realSaving();
    const known = savedOf(await saving.save(newMemory(), said.origin, NOW, 'call-1')).memory;
    const other = await insertTestMemory(pool, { text: 'Grows okra' });
    await forget(said.messageId);
    const before = { ...(await counts()), records: await records() };

    const attempts: Partial<NewMemory>[] = [
      { text: 'Has a vegetable bed' },
      {},
      { replaces: [other] },
      { text: 'Has a vegetable bed', replaces: [known.id] },
      { text: 'Has a vegetable bed', replaces: ['999'] },
      { text: 'Has a vegetable bed', links: [other] },
      { text: 'Has a vegetable bed', quote: 'leeks behind' },
    ];
    for (const [index, attempt] of attempts.entries()) {
      const outcome = await saving.save(newMemory(attempt), said.origin, LATER, `call-${index}`);
      expect(outcome).toEqual(FORGOTTEN);
    }
    expect({ ...(await counts()), records: await records() }).toEqual(before);
    expect(await currentTexts()).toEqual([TEXT, 'Grows okra']);
  });

  databaseTest('gives no memory for the whole of a short message', async () => {
    const said = await say('I am vegan');
    await forget(said.messageId);
    const input = newMemory({ text: 'Is vegan', quote: 'I am vegan' });
    expect(await realSaving().save(input, said.origin, NOW)).toEqual(FORGOTTEN);
    expect(await counts()).toEqual(NOTHING_STORED);
  });

  databaseTest('gives no memory beside text of others either', async () => {
    const said = await say();
    await pool.query('update chats set has_other_text = true');
    await forget(said.messageId);
    expect(await realSaving().save(newMemory(), said.origin, NOW)).toEqual(FORGOTTEN);
    expect(await counts()).toEqual(NOTHING_STORED);
  });

  databaseTest('a new message that says it again is learned', async () => {
    const said = await say();
    const saving = realSaving();
    await forget(said.messageId);
    const again = await sayMore(said, 'I grow leeks behind the house.');
    const saved = savedOf(await saving.save(newMemory(), again.origin, LATER));
    expect(saved).toMatchObject({ isRepeat: false, memory: { text: TEXT } });

    const elsewhere = await say();
    const repeated = savedOf(await saving.save(newMemory(), elsewhere.origin, LATER));
    expect(repeated).toMatchObject({ isRepeat: true, memory: { id: saved.memory.id } });
    const { rows } = await pool.query('select message_id from memory_sources order by message_id');
    expect(rows).toEqual([again, elsewhere].map(({ messageId }) => ({ message_id: messageId })));
  });

  databaseTest('other memories of the message stay', async () => {
    const said = await say();
    const saving = realSaving();
    const first = savedOf(await saving.save(newMemory(), said.origin, NOW)).memory;
    const input = newMemory({ text: 'Has a vegetable bed' });
    const second = savedOf(await saving.save(input, said.origin, NOW)).memory;
    const read = async () => {
      const { rows } = await pool.query('select * from memories where id = $1', [second.id]);
      return { rows, events: await eventsOf(second.id) };
    };
    const before = await read();
    const client = await pool.connect();
    await client.query('begin');
    await forgetSourcesOf(client, [first.id], LATER);
    await client.query('delete from memories where id = $1', [first.id]);
    await client.query('commit');
    client.release();
    expect(await read()).toEqual(before);
    expect(await currentTexts()).toEqual(['Has a vegetable bed']);
  });

  databaseTest('is looked for once the memories are locked', async () => {
    const said = await say();
    const saving = realSaving();
    const { memory } = savedOf(await saving.save(newMemory(), said.origin, NOW));
    const forgetting = await pool.connect();
    try {
      await forgetting.query('begin');
      await forgetting.query('select from memories where id = $1 for update', [memory.id]);
      const again = saving.save(newMemory(), said.origin, LATER);
      again.catch(() => {});
      await expect.poll(waitingFor).toEqual(['transactionid']);
      await forgetSourcesOf(forgetting, [memory.id], LATER);
      await forgetting.query('delete from memories where id = $1', [memory.id]);
      await forgetting.query('commit');
      expect(await again).toEqual(FORGOTTEN);
    } finally {
      forgetting.release(true);
    }
    expect(await counts()).toEqual(NOTHING_STORED);
  });

  databaseTest('is waited for while it is being forgotten', async () => {
    const said = await say();
    const saving = realSaving();
    const { memory } = savedOf(await saving.save(newMemory(), said.origin, NOW));
    const forgetting = await pool.connect();
    try {
      await forgetting.query('begin');
      await forgetSourcesOf(forgetting, [memory.id], LATER);
      const other = saving.save(newMemory({ text: 'Has a vegetable bed' }), said.origin, LATER);
      other.catch(() => {});
      await expect.poll(waitingFor).toEqual(['advisory']);
      await forgetting.query('commit');
      expect(await other).toEqual(FORGOTTEN);
    } finally {
      forgetting.release(true);
    }
    expect(await currentTexts()).toEqual([TEXT]);
  });
});
