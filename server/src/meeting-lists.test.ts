import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createMeetingLists, type NewPoint } from './meeting-lists.ts';
import { PROPOSE_DESCRIPTION } from './meeting-tools.ts';
import { createMeetings } from './meetings.ts';
import type { Origin } from './memory.ts';
import { insertTestMemory } from './memory-test-rows.ts';
import { applyMigrations } from './migrate.ts';
import { ChatBusyError, createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const NOW = new Date('2027-02-01T10:00:00Z');
const MESSAGE = 'Call me Robin, I grow leeks behind the house';

let pool: Pool;
let dropSchema: () => Promise<void>;
let store: Store;
let lists: ReturnType<typeof createMeetingLists>;
let chatId: string;
let messageId: string;
let origin: Origin;

beforeEach(async () => {
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  store = createStore(pool);
  lists = createMeetingLists({ pool });
  await startMeeting();
});

afterEach(async () => {
  if (url === undefined) return;
  await dropSchema();
});

async function startMeeting() {
  chatId = await createMeetings({ pool }).start(NOW);
  messageId = await send(MESSAGE);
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
  origin = { chatId: inChat, replyId: rows[1].id, sessionId: 'session-1' };
  return rows[0].id;
}

function point(members: Partial<NewPoint> = {}): NewPoint {
  return {
    text: 'Is called Robin',
    kind: 'person',
    subjects: [],
    searchWords: '',
    quote: 'Call me Robin',
    ...members,
  };
}

const propose = (points: NewPoint[], callId?: string) => lists.propose(origin, callId, points, NOW);

async function proposed(points: NewPoint[]) {
  const answer = await propose(points);
  if ('refused' in answer) throw new Error(answer.sentence);
  return answer;
}

async function storedLists() {
  const { rows } = await pool.query('select * from meeting_lists order by id');
  return rows;
}

async function idsOfNewest(): Promise<string[]> {
  const newest = (await storedLists()).at(-1);
  return newest.points.map(({ id }: { id: string }) => id);
}

async function hasOtherText(): Promise<boolean> {
  const { rows } = await pool.query('select has_other_text from chats where id = $1', [chatId]);
  return rows[0].has_other_text;
}

/** Marks the newest list alone, as a save does. */
const markSaved = () =>
  pool.query(
    'update meeting_lists set saved_at = now() where id = (select max(id) from meeting_lists)',
  );

databaseTest('propose stores each point whole, with the newest message that says it', async () => {
  const newestId = await send(`Again: ${MESSAGE}`);
  const memoryId = await insertTestMemory(pool, { text: 'Is called Robert' });
  const whole = point({
    text: ' Is\ncalled Robin ',
    subjects: [' Robin ', '  '],
    searchWords: 'name\nnaam',
    replaces: [memoryId, memoryId],
    suggestPin: true,
  });
  expect(await propose([whole, point({ text: 'Grows leeks', kind: 'project' })], 'call-1')).toEqual(
    {
      missingTexts: [],
    },
  );
  const id = expect.stringMatching(/^[0-9a-f-]{36}$/);
  expect(await storedLists()).toEqual([
    {
      id: expect.any(String),
      chat_id: chatId,
      reply_id: origin.replyId,
      call_id: 'call-1',
      session_id: 'session-1',
      created_at: NOW,
      saved_at: null,
      saved_count: null,
      points: [
        {
          id,
          text: 'Is called Robin',
          kind: 'person',
          subjects: ['Robin'],
          searchWords: 'name naam',
          replaces: [memoryId],
          suggestPin: true,
          sourceMessageId: newestId,
        },
        {
          id,
          text: 'Grows leeks',
          kind: 'project',
          subjects: [],
          searchWords: '',
          replaces: [],
          suggestPin: false,
          sourceMessageId: newestId,
        },
      ],
    },
  ]);
  expect(new Set(await idsOfNewest()).size).toBe(2);
});

databaseTest.each<[string, Partial<NewPoint>, string]>([
  ['a text that is too long', { text: 'leeks '.repeat(51) }, 'text'],
  ['a quote in no message', { quote: 'I grow marrows in the yard' }, 'no_source'],
  ['a text that another point has', { text: ' Is\ncalled Robin' }, 'same_text'],
  ['a subject that is too long', { subjects: ['Robin', 'leeks '.repeat(11)] }, 'too_long'],
  ['search words that are too long', { searchWords: 'leeks '.repeat(51) }, 'too_long'],
  ['a secret in the text', { text: 'The door code is 4821' }, 'secret'],
  ['a secret in a subject', { subjects: ['PIN 4821'] }, 'secret'],
  ['a secret in the search words', { searchWords: 'PIN 4821' }, 'secret'],
  ['a secret over two members', { text: 'It is 4821', subjects: ['PIN'] }, 'secret'],
  ['a memory that is not there', { replaces: ['4821'] }, 'unknown_memory'],
])('propose refuses the whole call for %s', async (_name, members, refused) => {
  const answer = await propose([point(), point({ text: 'Has a door', ...members })]);
  expect(answer).toEqual({ refused, sentence: expect.stringContaining('point 2') });
  expect(JSON.stringify(answer)).not.toMatch(/4821|marrows|leeks/);
  expect(await storedLists()).toEqual([]);
});

databaseTest('propose refuses to replace a memory that was replaced', async () => {
  const replaces = [await insertTestMemory(pool, { replacedAt: NOW })];
  expect(await propose([point({ replaces })])).toMatchObject({ refused: 'unknown_memory' });
});

databaseTest('propose takes 30 points and refuses 31', async () => {
  const points = Array.from({ length: 31 }, (_, index) => point({ text: `Has hive ${index}` }));
  expect(await propose(points)).toMatchObject({ refused: 'too_many' });
  expect(await storedLists()).toEqual([]);
  await proposed(points.slice(1));
  expect(await idsOfNewest()).toHaveLength(30);
});

databaseTest('propose refuses a chat that is no meeting and a reply that has ended', async () => {
  await endReplies();
  expect(await propose([point()])).toMatchObject({ refused: 'reply_ended' });
  expect(await propose([])).toMatchObject({ refused: 'reply_ended' });
  await send(MESSAGE, await store.createChat());
  expect(await propose([point()])).toMatchObject({ refused: 'no_meeting' });
  expect(await storedLists()).toEqual([]);
});

databaseTest('propose keeps the id of a point whose text was in an unsaved list', async () => {
  const name = point();
  const leeks = point({ text: 'Grows leeks' });
  await proposed([name, leeks]);
  const [nameId, leeksId] = await idsOfNewest();
  await proposed([leeks]);
  expect(await idsOfNewest()).toEqual([leeksId]);
  await proposed([name, leeks]);
  expect(await idsOfNewest()).toEqual([nameId, leeksId]);
  await markSaved();
  await proposed([name, leeks]);
  const afterSave = await idsOfNewest();
  for (const id of [nameId, leeksId]) expect(afterSave).not.toContain(id);
  await proposed([leeks, name]);
  expect(await idsOfNewest()).toEqual(afterSave.toReversed());
});

databaseTest('propose keeps only subjects of the text beside text of others', async () => {
  const input = point({ subjects: ['robin', 'Rob', 'Pune'], searchWords: 'name naam' });
  await pool.query('update chats set has_other_text = true');
  await proposed([input]);
  expect((await storedLists())[0].points).toMatchObject([
    { text: 'Is called Robin', subjects: ['robin'], searchWords: '' },
  ]);
  expect(await propose([point({ searchWords: 'PIN 4821' })])).toMatchObject({ refused: 'secret' });
  const long = { subjects: ['Robin', 'leeks '.repeat(11)], searchWords: 'leeks '.repeat(51) };
  await proposed([point(long)]);
  expect((await storedLists()).at(-1).points).toMatchObject([
    { subjects: ['Robin'], searchWords: '' },
  ]);
});

databaseTest('lost points: an empty call does not empty a list that is open', async () => {
  await proposed([point()]);
  expect(await propose([])).toEqual({
    refused: 'open_list',
    sentence: expect.stringContaining('every point'),
  });
  expect(await storedLists()).toHaveLength(1);
  await markSaved();
  await proposed([]);
  await proposed([]);
  expect((await storedLists()).map(({ points }) => points.length)).toEqual([1, 0, 0]);
});

databaseTest('lost points: the answer names the texts that are missing', async () => {
  await proposed([point(), point({ text: 'Grows leeks' }), point({ text: 'Keeps bees' })]);
  await endReplies();
  await store.clearChat(chatId);
  await send('Yes, go on');
  expect(await proposed([point({ text: 'Keeps bees' })])).toEqual({
    missingTexts: ['Is called Robin', 'Grows leeks'],
  });
  await markSaved();
  expect(await proposed([point()])).toEqual({ missingTexts: [] });
});

databaseTest('lost points: texts from before a clear mark the chat again', async () => {
  await pool.query('update chats set has_other_text = true');
  await proposed([point(), point({ text: 'Grows leeks' })]);
  await endReplies();
  await store.clearChat(chatId);
  await send('Yes, go on');
  expect(await hasOtherText()).toBe(false);
  expect(await proposed([point()])).toEqual({ missingTexts: ['Grows leeks'] });
  expect(await hasOtherText()).toBe(true);
  const later = point({ text: 'Keeps bees', subjects: ['Lantern Street'], searchWords: 'hives' });
  await proposed([point(), later]);
  expect((await storedLists()).at(-1).points[1]).toMatchObject({ subjects: [], searchWords: '' });
});

databaseTest(
  'lost points: a chat is not marked when no text comes from before a clear',
  async () => {
    await proposed([point()]);
    await endReplies();
    await store.clearChat(chatId);
    await send('Yes, go on');
    await proposed([point(), point({ text: 'Grows leeks' })]);
    expect(await hasOtherText()).toBe(false);
    expect(await proposed([point()])).toEqual({ missingTexts: ['Grows leeks'] });
    expect(await hasOtherText()).toBe(false);
  },
);

test('lost points: the tool says that a list holds every point', () => {
  expect(PROPOSE_DESCRIPTION).toContain('Each call makes a new list in place of the one before');
  expect(PROPOSE_DESCRIPTION).toContain('give every point');
  expect(PROPOSE_DESCRIPTION).toContain('unchanged ones word for word');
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

/** Holds the owner's message until the delete waits for it, and the proposal behind the delete. */
async function deleteFirst<Deleted, Proposed>(
  startDelete: () => Promise<Deleted>,
  startProposal: () => Promise<Proposed>,
): Promise<[Deleted, Proposed]> {
  const holder = await pool.connect();
  try {
    await holder.query('begin');
    await holder.query('select from messages where id = $1 for update', [messageId]);
    const deleted = startDelete();
    await expect.poll(waitingCount, LOCK_WAIT).toBe(1);
    const answer = startProposal();
    await expect.poll(waitingCount, LOCK_WAIT).toBe(2);
    await holder.query('commit');
    return await Promise.all([deleted, answer]);
  } finally {
    holder.release(true);
  }
}

databaseTest('a proposal beside a delete, 100 rounds', { timeout: 60_000 }, async () => {
  for (let round = 0; round < 100; round += 1) {
    if (round > 0) await startMeeting();
    // A deadlock (40P01) rejects one of these, and so ends the test.
    const startProposal = () => propose([point(), point({ text: 'Grows leeks' })]);
    const startDelete = async () => {
      if (round % 2 === 1) await endReplies();
      try {
        await store.deleteChat(chatId);
      } catch (error) {
        if (!(error instanceof ChatBusyError)) throw error;
      }
    };
    const [, answer] =
      round < 8
        ? await deleteFirst(startDelete, startProposal)
        : await Promise.all([startDelete(), startProposal()]);

    const isDeleted = !(await store.hasChat(chatId));
    expect(isDeleted).toBe(round % 2 === 1);
    const stored = await storedLists();
    if (isDeleted || 'refused' in answer) expect(stored).toEqual([]);
    else expect(stored).toMatchObject([{ points: [{}, {}] }]);
    if (isDeleted) {
      // Which one it is depends on how far the delete was: the chat, its message or its reply.
      if ('refused' in answer) {
        expect(['no_meeting', 'no_source', 'reply_ended']).toContain(answer.refused);
      }
      continue;
    }
    expect(answer).not.toHaveProperty('refused');
    await endReplies();
    await store.deleteChat(chatId);
  }
});
