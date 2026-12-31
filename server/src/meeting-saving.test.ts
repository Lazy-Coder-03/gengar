import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMeetingLists, type MeetingPoint, type NewPoint } from './meeting-lists.ts';
import { createMeetingSaving } from './meeting-saving.ts';
import { createMeetings } from './meetings.ts';
import { ChatMemoriesChangedError } from './memory-delete.ts';
import { createMemoryParts } from './memory-parts.ts';
import { insertTestMemory } from './memory-test-rows.ts';
import { applyMigrations } from './migrate.ts';
import { ChatNotFoundError, createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const NOW = new Date('2027-02-01T10:00:00Z');
const LATER = new Date('2027-02-01T11:00:00Z');
const NAME = 'Call me Robin, not Robert';
const GARDEN = 'I grow leeks behind the house';
const FORGOTTEN =
  'Not saved: you deleted or corrected a memory from the message behind this point. Leave it out, or say it again below.';

let pool: Pool;
let dropSchema: () => Promise<void>;
let store: Store;
let fillMissingVectors: ReturnType<typeof vi.fn<() => Promise<void>>>;
let saving: ReturnType<typeof createMeetingSaving>;
let chatId: string;
let nameId: string;
let gardenId: string;
let replyId: string;

beforeEach(async () => {
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  store = createStore(pool);
  fillMissingVectors = vi.fn(async () => {});
  saving = createMeetingSaving({ pool, fillMissingVectors });
  await startMeeting();
});

afterEach(async () => {
  if (url === undefined) return;
  await dropSchema();
});

async function startMeeting() {
  chatId = await createMeetings({ pool }).start(NOW);
  nameId = await send(NAME);
  gardenId = await send(GARDEN);
}

const endReplies = () => pool.query("update messages set status = 'done' where status = 'running'");

/** Adds the owner's message with the reply that runs. Returns the id of the message. */
async function send(text: string, inChat = chatId): Promise<string> {
  await endReplies();
  const { rows } = await pool.query(
    `insert into messages (chat_id, role, text, status)
     values ($1, 'user', $2, null), ($1, 'assistant', '', 'running') returning id`,
    [inChat, text],
  );
  replyId = rows[1].id;
  return rows[0].id;
}

const namePoint = (members: Partial<NewPoint> = {}): NewPoint => ({
  text: 'Is called Robin',
  kind: 'person',
  subjects: [],
  searchWords: '',
  quote: NAME,
  ...members,
});
const gardenPoint = (members: Partial<NewPoint> = {}): NewPoint =>
  namePoint({ text: 'Grows leeks', kind: 'project', quote: GARDEN, ...members });

type StoredList = { id: string; points: MeetingPoint[]; pointIds: string[] };

/** Lets the agent propose the points, and ends its reply. */
async function propose(points: NewPoint[], callId?: string): Promise<StoredList> {
  await pool.query("update messages set status = 'running' where id = $1", [replyId]);
  const origin = { chatId, replyId, sessionId: 'session-1' };
  const answer = await createMeetingLists({ pool }).propose(origin, callId, points, NOW);
  if ('refused' in answer) throw new Error(answer.sentence);
  await endReplies();
  const { rows } = await pool.query(
    'select id, points from meeting_lists order by id desc limit 1',
  );
  const list = rows[0];
  return { ...list, pointIds: list.points.map(({ id }: MeetingPoint) => id) };
}

const save = (list: StoredList, kept = list.pointIds, now = LATER) =>
  saving.save(chatId, list.id, kept, now);

const readRows = async (table: string) =>
  (await pool.query(`select * from ${table} order by 1, 2`)).rows;

async function currentTexts(): Promise<string[]> {
  const { rows } = await pool.query(
    'select text from memories where replaced_at is null order by id',
  );
  return rows.map(({ text }) => text);
}

async function marks(list: StoredList) {
  const { rows } = await pool.query(
    `select saved_at as "savedAt", saved_count as "savedCount",
       meeting_finished_at as "finishedAt"
     from meeting_lists join chats on chats.id = chat_id where meeting_lists.id = $1`,
    [list.id],
  );
  return rows[0];
}

const UNMARKED = { savedAt: null, savedCount: null, finishedAt: null };

databaseTest('each kept point becomes a memory, and no other one', async () => {
  const oldId = await insertTestMemory(pool, { text: 'Is called Robert', isPinned: true });
  const list = await propose(
    [
      namePoint({ subjects: ['Robin'], searchWords: 'name', replaces: [oldId] }),
      gardenPoint({ text: 'Likes gardens' }),
      gardenPoint({ suggestPin: true }),
    ],
    'call-1',
  );
  const [first = '', , third = ''] = list.pointIds;
  expect(await save(list, [third, first])).toEqual({ savedCount: 2, isRepeat: false });

  const memories = (await readRows('memories')).filter(({ id }) => id !== oldId);
  expect(memories).toMatchObject([
    {
      text: 'Is called Robin',
      kind: 'person',
      subjects: ['Robin'],
      search_words: 'name',
      is_pinned: true,
      pin_suggested_at: null,
      created_at: LATER,
    },
    {
      text: 'Grows leeks',
      kind: 'project',
      subjects: [],
      search_words: '',
      is_pinned: false,
      pin_suggested_at: LATER,
    },
  ]);
  const [robin, leeks] = memories.map(({ id }) => id);
  const old = (await readRows('memories')).find(({ id }) => id === oldId);
  expect(old).toMatchObject({ replaced_by: robin, replaced_at: LATER });
  const source = { chat_id: chatId, session_id: 'session-1', added_at: LATER };
  expect(await readRows('memory_sources')).toEqual([
    { ...source, memory_id: robin, message_id: nameId },
    { ...source, memory_id: leeks, message_id: gardenId },
  ]);
  const record = { chat_id: chatId, reply_id: replyId, call_id: 'call-1', is_repeat: false };
  expect(await readRows('memory_saves')).toMatchObject([
    { ...record, memory_id: robin, replaced_ids: [oldId], pinned_replaced_ids: [oldId] },
    { ...record, memory_id: leeks, replaced_ids: [], pinned_replaced_ids: [] },
  ]);
  expect(await marks(list)).toEqual({ savedAt: LATER, savedCount: 2, finishedAt: LATER });
  expect(fillMissingVectors).toHaveBeenCalledTimes(1);
});

databaseTest('kept points can be undone one by one, as every other save', async () => {
  const oldId = await insertTestMemory(pool, { text: 'Is called Robert' });
  const list = await propose([namePoint({ replaces: [oldId] }), gardenPoint()]);
  await save(list);
  const [robin] = await readRows('memory_saves');
  const { memories } = createMemoryParts(pool);
  expect(await memories.undo(robin.memory_id, robin.id, LATER)).toBeUndefined();
  expect(await currentTexts()).toEqual(['Is called Robert', 'Grows leeks']);
});

databaseTest.each(['call-1', undefined])(
  'an undone or deleted kept point keeps its words, with the call %s',
  async (callId) => {
    const list = await propose([namePoint(), gardenPoint()], callId);
    await save(list);
    const { memories, ownerChanges } = createMemoryParts(pool);
    const [robin, leeks] = await store.readMemorySaves(chatId);
    if (!robin || !leeks) throw new Error('Two saves are missing');
    expect(await memories.undo(robin.memoryId, robin.id, LATER)).toBeUndefined();
    expect(await store.readMemorySaves(chatId)).toMatchObject([
      { state: 'undone', text: 'Is called Robin' },
      { state: 'current', text: 'Grows leeks' },
    ]);
    expect(await ownerChanges.delete(leeks.memoryId, 0, LATER)).toBeUndefined();
    expect(await store.readMemorySaves(chatId)).toMatchObject([
      { state: 'undone', text: 'Is called Robin' },
      { state: 'gone', text: 'Grows leeks' },
    ]);
  },
);

databaseTest('a kept point that is known already is a repeat with a further source', async () => {
  const knownId = await insertTestMemory(pool, { text: 'Grows leeks' });
  const list = await propose([gardenPoint()]);
  expect(await save(list)).toEqual({ savedCount: 1, isRepeat: false });
  expect(await currentTexts()).toEqual(['Grows leeks']);
  expect(await readRows('memory_saves')).toMatchObject([
    { memory_id: knownId, call_id: null, is_repeat: true },
  ]);
  expect(await readRows('memory_sources')).toMatchObject([
    { memory_id: knownId, message_id: gardenId },
  ]);
});

databaseTest('with no point kept nothing is saved and the meeting is finished', async () => {
  const list = await propose([namePoint(), gardenPoint()]);
  expect(await save(list, [])).toEqual({ savedCount: 0, isRepeat: false });
  expect(await readRows('memories')).toEqual([]);
  expect(await readRows('memory_saves')).toEqual([]);
  expect(await marks(list)).toEqual({ savedAt: LATER, savedCount: 0, finishedAt: LATER });
  expect(fillMissingVectors).not.toHaveBeenCalled();
});

databaseTest('points kept later leave the time at which the meeting was finished', async () => {
  await save(await propose([namePoint()]), undefined, NOW);
  const list = await propose([gardenPoint()]);
  expect(await save(list)).toEqual({ savedCount: 1, isRepeat: false });
  expect(await marks(list)).toEqual({ savedAt: LATER, savedCount: 1, finishedAt: NOW });
});

databaseTest('points are kept after the chat was cleared', async () => {
  const list = await propose([namePoint()]);
  await store.clearChat(chatId);
  expect(await save(list)).toEqual({ savedCount: 1, isRepeat: false });
  expect(await currentTexts()).toEqual(['Is called Robin']);
  expect(await readRows('memory_sources')).toMatchObject([{ session_id: 'session-1' }]);
});

databaseTest('a refused point: a text that reads as a secret rolls all back', async () => {
  const list = await propose([namePoint(), gardenPoint()]);
  // Stored before the rule against secrets knew this text.
  await pool.query(
    `update meeting_lists set points = jsonb_set(points, '{1,text}', '"The PIN of my door is 4821"')`,
  );
  const refused = await save(list);
  expect(refused).toEqual({
    refused: 'point',
    pointId: list.pointIds[1],
    sentence:
      'Not saved: this point reads as a secret, and secrets are never kept as a memory. Leave it out.',
  });
  expect(await readRows('memories')).toEqual([]);
  expect(await readRows('memory_saves')).toEqual([]);
  expect(await marks(list)).toEqual(UNMARKED);
  expect(fillMissingVectors).not.toHaveBeenCalled();
  expect(await save(list, list.pointIds.slice(0, 1))).toEqual({ savedCount: 1, isRepeat: false });
});

databaseTest('a refused point: a secret in what the page does not show', async () => {
  const list = await propose([namePoint()]);
  await pool.query(
    `update meeting_lists set points = jsonb_set(points, '{0,searchWords}', '"PIN 4821"')`,
  );
  expect(await save(list)).toMatchObject({ refused: 'point', pointId: list.pointIds[0] });
  expect(await readRows('memories')).toEqual([]);
});

databaseTest.each(['deleted', 'corrected'])(
  'a refused point: the owner %s a memory from its message',
  async (change) => {
    await save(await propose([gardenPoint({ text: 'Has a garden' })]));
    const [{ id }] = await readRows('memories');
    const list = await propose([namePoint(), gardenPoint()]);
    const { ownerChanges } = createMemoryParts(pool);
    if (change === 'deleted') await ownerChanges.delete(id, 0, LATER);
    else await ownerChanges.correct(id, 'Has a small garden', LATER);
    const before = await readRows('memories');

    const pointId = list.pointIds[1];
    expect(await save(list)).toEqual({ refused: 'point', pointId, sentence: FORGOTTEN });
    expect(await readRows('memories')).toEqual(before);
    expect(await marks(list)).toMatchObject({ savedAt: null, savedCount: null });
  },
);

databaseTest('a memory to replace that is no longer current refuses nothing', async () => {
  const replacedId = await insertTestMemory(pool, { text: 'Is called Bob' });
  const deletedId = await insertTestMemory(pool, { text: 'Is called Bert' });
  const currentId = await insertTestMemory(pool, { text: 'Is called Robert' });
  const list = await propose([namePoint({ replaces: [replacedId, deletedId, currentId] })]);
  await pool.query('update memories set replaced_at = $2 where id = $1', [replacedId, NOW]);
  await pool.query('delete from memories where id = $1', [deletedId]);
  expect(await save(list)).toEqual({ savedCount: 1, isRepeat: false });
  expect(await currentTexts()).toEqual(['Is called Robin']);
  expect(await readRows('memory_saves')).toMatchObject([{ replaced_ids: [currentId] }]);
});

databaseTest('two points that name one memory are both saved', async () => {
  const oldId = await insertTestMemory(pool, { text: 'Is called Robert and grows leeks' });
  const otherId = await insertTestMemory(pool, { text: 'Grows okra' });
  const list = await propose([
    namePoint({ replaces: [oldId] }),
    gardenPoint({ replaces: [oldId, otherId] }),
  ]);
  expect(await save(list)).toEqual({ savedCount: 2, isRepeat: false });
  expect(await currentTexts()).toEqual(['Is called Robin', 'Grows leeks']);
  expect(await readRows('memory_saves')).toMatchObject([
    { replaced_ids: [oldId] },
    { replaced_ids: [otherId] },
  ]);
});

databaseTest.each([
  ['before', false],
  ['after', true],
])('a kept point stays when one %s it names its memory', async (_place, isReversed) => {
  const knownId = await insertTestMemory(pool, { text: 'Grows leeks', isPinned: true });
  const points = [
    gardenPoint({ text: 'Grows leeks and okra', replaces: [knownId] }),
    gardenPoint(),
  ];
  const list = await propose(isReversed ? points.toReversed() : points);
  expect(await save(list)).toEqual({ savedCount: 2, isRepeat: false });
  expect(await currentTexts()).toEqual(['Grows leeks', 'Grows leeks and okra']);
  const [known, other] = await readRows('memories');
  expect(known).toMatchObject({ id: knownId, is_pinned: true });
  expect(other.is_pinned).toBe(false);
  const saves = await store.readMemorySaves(chatId);
  expect(saves.find(({ memoryId }) => memoryId === other.id)?.canUndo).toBe(true);
});

databaseTest('two kept points stay when each names the memory of the other', async () => {
  const leeksId = await insertTestMemory(pool, { text: 'Grows leeks' });
  const okraId = await insertTestMemory(pool, { text: 'Grows okra' });
  const list = await propose([
    gardenPoint({ replaces: [okraId] }),
    gardenPoint({ text: 'Grows okra', replaces: [leeksId] }),
  ]);
  expect(await save(list)).toEqual({ savedCount: 2, isRepeat: false });
  expect(await readRows('memories')).toMatchObject([
    { id: leeksId, replaced_at: null },
    { id: okraId, replaced_at: null },
  ]);
});

databaseTest('the memory of a point that was left out can be replaced by a later one', async () => {
  const oldId = await insertTestMemory(pool, { text: 'Is called Robert and grows leeks' });
  const list = await propose([
    namePoint({ replaces: [oldId] }),
    gardenPoint({ replaces: [oldId] }),
  ]);
  await save(list, list.pointIds.slice(1));
  expect(await currentTexts()).toEqual(['Grows leeks']);
});

databaseTest('the same press again gives the first answer and writes nothing', async () => {
  const list = await propose([namePoint(), gardenPoint()]);
  expect(await save(list, list.pointIds.slice(0, 1))).toEqual({ savedCount: 1, isRepeat: false });
  const tables = ['memories', 'memory_sources', 'memory_saves', 'memory_events', 'meeting_lists'];
  const readAll = () => Promise.all([...tables, 'chats'].map(readRows));
  const before = await readAll();
  const repeat = { savedCount: 1, isRepeat: true };
  for (const kept of [list.pointIds.slice(0, 1), list.pointIds, [], ['unknown']]) {
    expect(await save(list, kept, new Date())).toEqual(repeat);
  }
  // The answer was lost, and meanwhile the talk went on.
  await propose([gardenPoint()]);
  await pool.query("update messages set status = 'running' where id = $1", [replyId]);
  expect(await save(list)).toEqual(repeat);
  await endReplies();
  await pool.query('delete from meeting_lists where id > $1', [list.id]);
  expect(await readAll()).toEqual(before);
  expect(fillMissingVectors).toHaveBeenCalledTimes(1);
});

databaseTest('two presses at once save once', async () => {
  const list = await propose([namePoint(), gardenPoint()]);
  const answers = await Promise.all([save(list), save(list, list.pointIds.slice(0, 1))]);
  const [first, second] = answers;
  expect(answers.map((answer) => 'isRepeat' in answer && answer.isRepeat).toSorted()).toEqual([
    false,
    true,
  ]);
  if ('refused' in first || 'refused' in second) throw new Error('A save was refused');
  expect(first.savedCount).toBe(second.savedCount);
  expect(await readRows('memory_saves')).toHaveLength(first.savedCount);
});

databaseTest('a save is refused while a reply runs, and for a list that is not there', async () => {
  const older = await propose([namePoint()]);
  const list = await propose([gardenPoint()]);
  const refusalOf = async (inChat: string, listId: string, kept: string[]) => {
    const answer = await saving.save(inChat, listId, kept, LATER);
    return 'refused' in answer ? answer.refused : answer;
  };
  expect(await saving.save(chatId, older.id, older.pointIds, LATER)).toEqual({
    refused: 'newer_list',
    sentence: 'Not saved: a newer list has come. Read it, then save.',
  });
  expect(await refusalOf(chatId, list.id, [...list.pointIds, ...older.pointIds])).toBe(
    'unknown_point',
  );
  expect(await refusalOf(chatId, '999', [])).toBe('no_list');
  const normalId = await store.createChat();
  expect(await refusalOf(normalId, list.id, list.pointIds)).toBe('no_meeting');
  await pool.query('update chats set meeting_finished_at = $2 where id = $1', [chatId, NOW]);
  const otherMeetingId = await createMeetings({ pool }).start(NOW);
  expect(await refusalOf(otherMeetingId, list.id, list.pointIds)).toBe('no_list');
  await expect(saving.save('999', list.id, [], LATER)).rejects.toThrow(ChatNotFoundError);

  await pool.query("update messages set status = 'running' where id = $1", [replyId]);
  expect(await refusalOf(chatId, list.id, list.pointIds)).toBe('reply_runs');
  expect(await refusalOf(chatId, list.id, [])).toBe('reply_runs');
  expect(await readRows('memories')).toEqual([]);
  expect((await readRows('meeting_lists')).every((row) => row.saved_at === null)).toBe(true);
});

databaseTest('a hanging meaning process holds no save back', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'meeting-saving-'));
  const connections: Socket[] = [];
  const model = createServer((connection) => connections.push(connection));
  try {
    model.listen(join(folder, 'model.sock'));
    await once(model, 'listening');
    const parts = createMemoryParts(pool, join(folder, 'model.sock'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const list = await propose([namePoint(), gardenPoint()]);
    let isFilled = false;
    const fill = vi.fn(() =>
      parts.fillMissingVectors().then(() => {
        isFilled = true;
      }),
    );
    const beside = createMeetingSaving({ pool, fillMissingVectors: fill });
    expect(await beside.save(chatId, list.id, list.pointIds, LATER)).toEqual({
      savedCount: 2,
      isRepeat: false,
    });
    await expect.poll(() => connections.length).toBe(1);
    expect(isFilled).toBe(false);
    expect(fill).toHaveBeenCalledTimes(1);
    for (const connection of connections) connection.destroy();
    await expect.poll(() => isFilled).toBe(true);
  } finally {
    model.close();
    vi.restoreAllMocks();
    await rm(folder, { recursive: true });
  }
});

// A busy machine can take longer than the default second to reach a lock.
const LOCK_WAIT = { timeout: 10_000 };

/** How many connections wait for a lock that another of this schema's transactions holds. */
async function waitingCount(): Promise<number> {
  const { rowCount } = await pool.query(
    `select distinct waiting.pid from pg_locks as waiting join pg_locks as works using (pid)
     where not waiting.granted and works.relation = 'messages'::regclass`,
  );
  return rowCount ?? 0;
}

const LOCK_MESSAGE = 'select from messages where id = $1 for update';
const LOCK_CHAT = 'select from chats where id = $1 for update';
const LOCK_MEMORY = 'select from memories where id = $1 for update';
const LOCK_TEXT =
  "select pg_advisory_xact_lock(4312, hashtext(concat(current_schema(), ' ', $1::text)))";
const LOCK_FORGETTING =
  "select pg_advisory_xact_lock(4313, hashtext(concat(current_schema(), ' ', $1::bigint)))";

type Lock = [statement: string, on: string];

/** Two locks in the order of everyone else, of which the list asks for the second one first. */
type Order = { points: NewPoint[]; first: Lock; second: Lock };

async function orderOfForgetting(): Promise<Order> {
  const { rows } = await pool.query(
    `select id from messages where id in ($1, $2)
     order by hashtext(concat(current_schema(), ' ', id))`,
    [nameId, gardenId],
  );
  const [lower, higher] = rows.map(({ id }) => id);
  const points = higher === nameId ? [namePoint(), gardenPoint()] : [gardenPoint(), namePoint()];
  return { points, first: [LOCK_FORGETTING, lower], second: [LOCK_FORGETTING, higher] };
}

async function orderOfMemories(): Promise<Order> {
  const lower = await insertTestMemory(pool, { text: 'Is called Robert' });
  const higher = await insertTestMemory(pool, { text: 'Is called Bob' });
  // Its row now lies behind the others, so without an order it would be locked last.
  await pool.query('update memories set use_count = 1 where id = $1', [lower]);
  const points = [namePoint({ replaces: [higher] }), gardenPoint({ replaces: [lower] })];
  return { points, first: [LOCK_MEMORY, lower], second: [LOCK_MEMORY, higher] };
}

/** The lower one is known by the text of a point alone. */
async function orderOfKnownMemory(): Promise<Order> {
  const known = await insertTestMemory(pool, { text: 'Grows leeks' });
  const higher = await insertTestMemory(pool, { text: 'Is called Robert' });
  const points = [namePoint({ replaces: [higher] }), gardenPoint()];
  return { points, first: [LOCK_MEMORY, known], second: [LOCK_MEMORY, higher] };
}

async function orderOfMessages(): Promise<Order> {
  // Its row now lies behind the other one, so without an order it would be locked last. Without the
  // count of the rows Postgres reads them by an index, which has them in order.
  await pool.query('update messages set text = text where id = $1', [nameId]);
  await pool.query('analyze messages');
  const first: Lock = [LOCK_MESSAGE, nameId];
  return { points: [gardenPoint()], first, second: [LOCK_MESSAGE, gardenId] };
}

const LOCK_ORDERS: [string, () => Promise<Order>][] = [
  ['the messages by ascending id', orderOfMessages],
  [
    // The reply of the list is no source, and the record of the save refers to it.
    "the list's reply, then the chat",
    async () => ({
      points: [namePoint()],
      first: [LOCK_MESSAGE, replyId],
      second: [LOCK_CHAT, chatId],
    }),
  ],
  [
    'the chat, then the texts',
    async () => ({
      points: [namePoint()],
      first: [LOCK_CHAT, chatId],
      second: [LOCK_TEXT, 'Is called Robin'],
    }),
  ],
  [
    'the texts in their order',
    async () => ({
      points: [namePoint(), gardenPoint()],
      first: [LOCK_TEXT, 'Grows leeks'],
      second: [LOCK_TEXT, 'Is called Robin'],
    }),
  ],
  [
    'all texts, then the memories',
    async () => {
      const oldId = await insertTestMemory(pool, { text: 'Is called Robert' });
      return {
        points: [gardenPoint({ replaces: [oldId] }), namePoint()],
        first: [LOCK_TEXT, 'Is called Robin'],
        second: [LOCK_MEMORY, oldId],
      };
    },
  ],
  ['the memories by ascending id', orderOfMemories],
  ['the memories that are known already with the others', orderOfKnownMemory],
  [
    'all memories, then the locks on forgetting',
    async () => {
      const oldId = await insertTestMemory(pool, { text: 'Is called Robert' });
      return {
        points: [gardenPoint(), namePoint({ replaces: [oldId] })],
        first: [LOCK_MEMORY, oldId],
        second: [LOCK_FORGETTING, gardenId],
      };
    },
  ],
  ['the locks on forgetting by their keys', orderOfForgetting],
];

databaseTest.each(LOCK_ORDERS)('a save locks %s', async (_name, arrange) => {
  const { points, first, second } = await arrange();
  const list = await propose(points);
  const other = await pool.connect();
  try {
    await other.query('begin');
    await other.query(first[0], [first[1]]);
    const saved = save(list);
    // In the wrong order it holds the second one by now, and Postgres ends one of the two (40P01).
    const otherGoesOn = async () => {
      await expect.poll(waitingCount, LOCK_WAIT).toBe(1);
      await other.query(second[0], [second[1]]);
      await other.query('commit');
    };
    const [answer] = await Promise.all([saved, otherGoesOn()]);
    expect(answer).toEqual({ savedCount: points.length, isRepeat: false });
  } finally {
    other.release(true);
  }
});

/** Deletes the chat as a page does that shows the new list each time it changed. */
async function deleteUntilGone(goingId: string): Promise<void> {
  for (;;) {
    const { deleted } = await store.readChatMemories(goingId);
    const deletedMemoryIds = deleted.map(({ id }) => id);
    try {
      await store.deleteChat(goingId, { deletedMemoryIds, keptMemoryIds: [], now: LATER });
      return;
    } catch (error) {
      if (!(error instanceof ChatMemoriesChangedError)) throw error;
    }
  }
}

async function addSource(memoryId: string, inChat: string, messageId: string): Promise<void> {
  await pool.query(
    `insert into memory_sources (memory_id, chat_id, session_id, message_id, added_at)
     values ($1, $2, 'session-0', $3, $4)`,
    [memoryId, inChat, messageId, NOW],
  );
}

databaseTest('a save beside two deletes, 100 rounds', { timeout: 120_000 }, async () => {
  const { ownerChanges } = createMemoryParts(pool);
  for (let round = 0; round < 100; round += 1) {
    if (round > 0) await startMeeting();
    const otherChatId = await store.createChat();
    const otherMessageId = await send('My name was Robert once', otherChatId);
    const { rows } = await pool.query(
      `select max(id) as id from messages where chat_id = $1 and role = 'assistant'`,
      [chatId],
    );
    replyId = rows[0].id;
    const elsewhereId = await insertTestMemory(pool, { text: 'Was called Robert' });
    await addSource(elsewhereId, otherChatId, otherMessageId);
    const fromBothId = await insertTestMemory(pool, { text: 'Robin has a garden' });
    for (const messageId of [nameId, gardenId]) await addSource(fromBothId, chatId, messageId);
    await pool.query('insert into memory_links values ($1, $2)', [elsewhereId, fromBothId]);
    const points = [namePoint({ replaces: [elsewhereId] }), gardenPoint()];
    const list = await propose(round % 4 < 2 ? points : points.toReversed());

    const deletesMeeting = round % 2 === 0;
    // A deadlock (40P01) rejects one of these, and so ends the test.
    const [answer] = await Promise.all([
      save(list).catch((error) => {
        if (deletesMeeting && error instanceof ChatNotFoundError) return undefined;
        throw error;
      }),
      deleteUntilGone(deletesMeeting ? chatId : otherChatId),
      ownerChanges.delete(fromBothId, 0, LATER),
    ]);

    const isSaved = answer !== undefined && !('refused' in answer);
    if (answer !== undefined && 'refused' in answer) expect(answer.sentence).toBe(FORGOTTEN);
    const texts = await currentTexts();
    const left = ['Is called Robin', 'Grows leeks'].filter((text) => texts.includes(text));
    expect(left).toHaveLength(isSaved && !deletesMeeting ? 2 : 0);
    expect(await readRows('memory_saves')).toHaveLength(isSaved && !deletesMeeting ? 2 : 0);
    if (!deletesMeeting) {
      expect(await marks(list)).toMatchObject({ savedCount: isSaved ? 2 : null });
      await deleteUntilGone(chatId);
    }
    await pool.query('truncate memories cascade');
  }
});
