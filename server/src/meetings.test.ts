import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { buildApp } from './app.ts';
import { addMeetingRoutes } from './meeting-routes.ts';
import { createMeetings } from './meetings.ts';
import { applyMigrations } from './migrate.ts';
import { createStore } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const NOW = new Date('2027-02-01T10:00:00Z');
const LATER = new Date('2027-02-02T10:00:00Z');

let pool: Pool;
let dropSchema: () => Promise<void>;
let meetings: ReturnType<typeof createMeetings>;
const apps: FastifyInstance[] = [];

beforeEach(async () => {
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  meetings = createMeetings({ pool });
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  if (url === undefined) return;
  await dropSchema();
});

const finish = (chatId: string) =>
  pool.query('update chats set meeting_finished_at = $2 where id = $1', [chatId, LATER]);

async function readOpenedAt(): Promise<Date | null> {
  const { rows } = await pool.query('select opened_at from first_meeting');
  expect(rows).toHaveLength(1);
  return rows[0].opened_at;
}

async function countChats(): Promise<number> {
  const { rows } = await pool.query('select count(*)::int as count from chats');
  return rows[0].count;
}

function openApp(
  state: { noKey?: string; usedUp?: string; isDevelopmentMode?: boolean } = {},
): FastifyInstance {
  const app = buildApp({ mode: 'development' });
  app.register(async (routes) => {
    addMeetingRoutes(routes, {
      meetings,
      credit: { whyUsedUp: async () => state.usedUp },
      whyAgentCannotSend: () => state.noKey,
      isDevelopmentMode: state.isDevelopmentMode,
    });
  });
  apps.push(app);
  return app;
}

const post = (app: FastifyInstance, path: string) =>
  app.inject({ method: 'POST', url: path, headers: { origin: 'http://localhost' } });

const claim = (app: FastifyInstance) => post(app, '/api/meeting/opening');

async function isDue(app: FastifyInstance): Promise<boolean> {
  return (await app.inject('/api/meeting')).json().isOpeningDue;
}

databaseTest('a start makes one marked chat with a title and one whole message', async () => {
  const chatId = await meetings.start(NOW);
  const chats = await pool.query(
    'select id, title, is_first_meeting, meeting_finished_at, session_id, created_at from chats',
  );
  expect(chats.rows).toEqual([
    {
      id: chatId,
      title: 'First meeting',
      is_first_meeting: true,
      meeting_finished_at: null,
      session_id: null,
      created_at: NOW,
    },
  ]);
  const messages = await pool.query(
    'select chat_id, role, status, model, cost_usd, created_at, finished_at from messages',
  );
  expect(messages.rows).toEqual([
    {
      chat_id: chatId,
      role: 'assistant',
      status: 'done',
      model: null,
      cost_usd: null,
      created_at: NOW,
      finished_at: NOW,
    },
  ]);
  expect(await readOpenedAt()).toEqual(NOW);
});

databaseTest('a start gives the unfinished meeting until it is finished', async () => {
  const first = await meetings.start(NOW);
  expect(await meetings.start(LATER)).toBe(first);
  expect(await countChats()).toBe(1);
  await finish(first);

  const second = await meetings.start(LATER);
  expect(second).not.toBe(first);
  expect(await readOpenedAt()).toEqual(NOW);
});

databaseTest('the first message asks for the name, and later for what is new', async () => {
  const readTexts = async (chatId: string) => {
    const { rows } = await pool.query('select text from messages where chat_id = $1', [chatId]);
    return rows.map((row) => row.text);
  };
  const first = await meetings.start(NOW);
  expect(await readTexts(first)).toEqual([
    'I would like to get to know you: what you want from me, your work, the people who matter, your day, and how I should talk to you. I ask one question at a time.\n\nSay skip to any question, or leave and carry on later from the chat list on any device. Your other chats work as always. If you want none of it, open another chat: this one does not come back by itself. At the end I say back what I understood, and only what you keep there is saved.\n\nWhat should I call you?',
  ]);
  await finish(first);

  const second = await meetings.start(LATER);
  expect(await readTexts(second)).toEqual([
    'Let us go through it again, one question at a time. Say skip to any question, or leave and carry on later from the chat list. At the end I say back what is new, and only what you keep there is saved.\n\nWhat has changed, or what do I have wrong about you?',
  ]);

  // Without a finished meeting that is still there, the talk begins from the start again.
  const store = createStore(pool);
  await store.deleteChat(first);
  await store.deleteChat(second);
  expect(await readTexts(await meetings.start(LATER))).toEqual([
    expect.stringContaining('What should I call you?'),
  ]);
});

databaseTest('the state names the unfinished meeting and knows a finished one', async () => {
  const fresh = { wasOpened: false, unfinishedChatId: null, wasFinished: false };
  await createStore(pool).createChat();
  expect(await meetings.read()).toEqual(fresh);

  const first = await meetings.start(NOW);
  expect(await meetings.read()).toEqual({ ...fresh, wasOpened: true, unfinishedChatId: first });
  await finish(first);
  expect(await meetings.read()).toEqual({ ...fresh, wasOpened: true, wasFinished: true });
  const second = await meetings.start(LATER);
  expect(await meetings.read()).toEqual({
    wasOpened: true,
    unfinishedChatId: second,
    wasFinished: true,
  });
});

databaseTest('a chat is told apart as a meeting, a normal chat or none', async () => {
  const chatId = await createStore(pool).createChat();
  expect(await meetings.isMeeting(chatId)).toBe(false);
  expect(await meetings.readChat(chatId)).toEqual({ meeting: null });

  const meetingId = await meetings.start(NOW);
  expect(await meetings.isMeeting(meetingId)).toBe(true);
  expect(await meetings.readChat(meetingId)).toEqual({ meeting: { isFinished: false } });
  await finish(meetingId);
  expect(await meetings.isMeeting(meetingId)).toBe(true);
  expect(await meetings.readChat(meetingId)).toEqual({ meeting: { isFinished: true } });

  expect(await meetings.isMeeting('999')).toBe(false);
  expect(await meetings.readChat('999')).toBeUndefined();
});

databaseTest('two starts at once give one chat', async () => {
  // Again and again, because two that happen to run one after the other prove nothing.
  for (let round = 0; round < 20; round += 1) {
    const [first, second] = await Promise.all([meetings.start(NOW), meetings.start(NOW)]);
    expect(first).toBe(second);
    await finish(first);
    expect(await countChats()).toBe(round + 1);
  }
});

databaseTest('the table itself refuses a second unfinished meeting', async () => {
  const insert = 'insert into chats (is_first_meeting, meeting_finished_at) values (true, $1)';
  await pool.query(insert, [NOW]);
  await pool.query(insert, [NOW]);
  await pool.query(insert, [null]);
  await expect(pool.query(insert, [null])).rejects.toThrow('one_unfinished_meeting');
  // Normal chats are not counted.
  await pool.query('insert into chats default values');
  await pool.query('insert into chats default values');
});

databaseTest('the opening is given to one of two claims at once', async () => {
  const app = openApp();
  for (let round = 1; round <= 20; round += 1) {
    expect(await isDue(app)).toBe(true);
    const answers = await Promise.all([claim(app), claim(app)]);
    expect(answers.map((answer) => answer.statusCode).sort()).toEqual([200, 409]);
    const given = answers.find((answer) => answer.statusCode === 200);
    const refused = answers.find((answer) => answer.statusCode === 409);
    expect(refused?.json()).toEqual({ error: 'The first meeting does not open by itself now' });
    const { chatId } = given?.json() ?? {};
    expect((await meetings.read()).unfinishedChatId).toBe(chatId);
    expect(await countChats()).toBe(round);
    expect(await isDue(app)).toBe(false);

    await finish(chatId);
    await pool.query('update first_meeting set opened_at = null');
  }
});

databaseTest('the opening beside a start at the same moment leaves one chat', async () => {
  for (let round = 1; round <= 20; round += 1) {
    const [claimed, started] = await Promise.all([meetings.claimOpening(NOW), meetings.start(NOW)]);
    expect([started, undefined]).toContain(claimed);
    expect(await countChats()).toBe(round);
    await finish(started);
    await pool.query('update first_meeting set opened_at = null');
  }
});

databaseTest('the opening is used up by a start from the foot', async () => {
  const app = openApp();
  expect((await post(app, '/api/meeting')).statusCode).toBe(200);
  expect(await isDue(app)).toBe(false);
  expect((await claim(app)).statusCode).toBe(409);
  expect(await countChats()).toBe(1);
});

databaseTest('the opening never comes again once its chat is deleted', async () => {
  const app = openApp();
  const { chatId } = (await claim(app)).json();
  await createStore(pool).deleteChat(chatId);
  expect(await readOpenedAt()).not.toBeNull();
  expect(await isDue(app)).toBe(false);
  expect((await claim(app)).statusCode).toBe(409);
  expect(await countChats()).toBe(0);
});

databaseTest.each([
  ['without a key', { noKey: 'There is no key' }],
  ['with the credit used up', { usedUp: 'The credit is used up' }],
  ['in development mode', { isDevelopmentMode: true }],
])('the opening is not due %s, and stays for later', async (_name, state) => {
  const app = openApp(state);
  expect(await isDue(app)).toBe(false);
  expect((await claim(app)).statusCode).toBe(409);
  expect(await countChats()).toBe(0);
  expect(await readOpenedAt()).toBeNull();
  expect(await isDue(openApp())).toBe(true);
});
