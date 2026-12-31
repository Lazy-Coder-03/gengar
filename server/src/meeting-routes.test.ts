import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { buildApp } from './app.ts';
import type { Credit } from './credit.ts';
import { createExplanations } from './explanations.ts';
import { createMeetingLists, type NewPoint } from './meeting-lists.ts';
import { addMeetingRoutes } from './meeting-routes.ts';
import { createMeetingSaving, type MeetingSaving } from './meeting-saving.ts';
import { createMeetings } from './meetings.ts';
import { insertTestMemory } from './memory-test-rows.ts';
import { applyMigrations } from './migrate.ts';
import { createScriptedModel, type Model, type ModelCall } from './model.ts';
import { createReplies } from './replies.ts';
import { addChatRoutes } from './routes.ts';
import { createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';
import { createTitles, type Titles } from './titles.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

let pool: Pool;
let dropSchema: () => Promise<void>;
let store: Store;
let calls: ModelCall[];
let titles: Titles | undefined;
let app: FastifyInstance | undefined;

beforeEach(async () => {
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  store = createStore(pool);
  calls = [];
});

afterEach(async () => {
  await app?.close();
  await titles?.stopAll();
  app = undefined;
  titles = undefined;
  if (url === undefined) return;
  await dropSchema();
});

function open(
  state: {
    noKey?: string;
    usedUp?: string;
    isDevelopmentMode?: boolean;
    meetingSaving?: MeetingSaving;
  } = {},
): FastifyInstance {
  const { noKey, usedUp, isDevelopmentMode, meetingSaving } = state;
  const scripted = createScriptedModel();
  const model: Model = {
    reply(call) {
      calls.push(call);
      return scripted.reply(call);
    },
  };
  const credit: Credit = {
    read: () => Promise.reject(new Error('Not read in this test')),
    whyUsedUp: async () => usedUp,
  };
  const whyAgentCannotSend = () => noKey;
  titles = createTitles({ store, model, credit, whyAgentCannotSend });
  app = buildApp({ mode: 'development' });
  addChatRoutes(app, {
    store,
    replies: createReplies({ store, model, onReplyDone: titles.add }),
    credit,
    explanations: createExplanations({ store, model, credit, whyAgentCannotSend }),
    sessionFiles: { removeLeft: async () => {} },
    whyAgentCannotSend,
    meetings: createMeetings({ pool }),
    meetingSaving,
    isDevelopmentMode,
  });
  return app;
}

const post = (to: FastifyInstance, path: string, payload?: object) =>
  to.inject({ method: 'POST', url: path, headers: { origin: 'http://localhost' }, payload });

databaseTest('the meeting is started from the page and read back', async () => {
  const page = open();
  const before = await page.inject('/api/meeting');
  expect(before.statusCode).toBe(200);
  expect(before.headers['cache-control']).toBe('no-store');
  expect(before.json()).toEqual({ isOpeningDue: true, unfinishedChatId: null, wasFinished: false });

  const started = await post(page, '/api/meeting');
  expect(started.statusCode).toBe(200);
  const { chatId } = started.json();
  expect(started.json()).toEqual({ chatId: expect.any(String) });
  expect((await post(page, '/api/meeting')).json()).toEqual({ chatId });
  expect((await page.inject('/api/meeting')).json()).toEqual({
    isOpeningDue: false,
    unfinishedChatId: chatId,
    wasFinished: false,
  });

  const { chats } = (await page.inject('/api/chats')).json();
  expect(chats).toMatchObject([{ id: chatId, title: 'First meeting', hasRunningReply: false }]);
  const { messages } = (await page.inject(`/api/chats/${chatId}`)).json();
  expect(messages).toMatchObject([
    { role: 'assistant', status: 'done', error: null, costUsd: null, usage: null, toolCalls: [] },
  ]);
  expect(calls).toEqual([]);
});

databaseTest('two starts at once are given the same chat', async () => {
  const page = open();
  const answers = await Promise.all([post(page, '/api/meeting'), post(page, '/api/meeting')]);
  expect(answers.map((answer) => answer.statusCode)).toEqual([200, 200]);
  expect(answers[0].json()).toEqual(answers[1].json());
  expect(await store.listChats()).toHaveLength(1);
});

databaseTest.each([
  ['a key', { noKey: 'There is no key' }],
  ['credit', { usedUp: 'The credit is used up' }],
])('a meeting starts without %s', async (_name, state) => {
  const started = await post(open(state), '/api/meeting');
  expect(started.statusCode).toBe(200);
  expect(await store.readChat(started.json().chatId)).toHaveLength(1);
  expect(calls).toEqual([]);
});

databaseTest('in development mode a meeting starts by hand alone', async () => {
  const page = open({ isDevelopmentMode: true });
  expect((await page.inject('/api/meeting')).json()).toMatchObject({ isOpeningDue: false });
  expect((await post(page, '/api/meeting/opening')).statusCode).toBe(409);
  expect(await store.listChats()).toEqual([]);
  expect((await post(page, '/api/meeting')).statusCode).toBe(200);
  expect(await store.listChats()).toHaveLength(1);
});

databaseTest('no title is asked for after a reply in a meeting', async () => {
  const page = open();
  const { chatId } = (await post(page, '/api/meeting')).json();
  const { id: normalId } = (await post(page, '/api/chats')).json();
  for (const id of [chatId, normalId]) {
    const message = { text: 'Call me Robin', sendId: randomUUID() };
    expect((await post(page, `/api/chats/${id}/messages`, message)).statusCode).toBe(202);
    await vi.waitFor(async () => {
      expect((await store.listChats()).some((chat) => chat.hasRunningReply)).toBe(false);
    }, 5000);
  }
  // Titles are made in order, so the one of the later chat comes after any of the meeting.
  await vi.waitFor(async () => {
    const chats = await store.listChats();
    expect(chats.find((chat) => chat.id === normalId)?.title).toEqual(expect.any(String));
  }, 5000);
  expect(calls.filter((call) => call.sideCallInstructions !== undefined)).toHaveLength(1);
  expect((await store.listChats()).find((chat) => chat.id === chatId)?.title).toBe('First meeting');
});

databaseTest('a chat says whether it is a meeting and whether that is finished', async () => {
  const page = open();
  const { id } = (await post(page, '/api/chats')).json();
  const { chatId } = (await post(page, '/api/meeting')).json();
  const read = (chat: string) => page.inject(`/api/chats/${chat}/meeting`);
  expect((await read(id)).json()).toEqual({ meeting: null });
  expect((await read(chatId)).json()).toEqual({ meeting: { isFinished: false, list: null } });
  await pool.query('update chats set meeting_finished_at = now() where id = $1', [chatId]);
  expect((await read(chatId)).json()).toEqual({ meeting: { isFinished: true, list: null } });

  const unknown = await read('999');
  expect(unknown.statusCode).toBe(404);
  expect(unknown.json()).toEqual({ error: 'This chat does not exist' });
  const notAnId = await read('leeks');
  expect(notAnId.statusCode).toBe(400);
  expect(notAnId.json()).toEqual({ error: 'An id must be a number of 1 to 18 digits' });
});

databaseTest('the list of a meeting is given until it is saved', async () => {
  const meetingLists = createMeetingLists({ pool });
  const meetings = createMeetings({ pool });
  const page = buildApp({ mode: 'development' });
  app = page;
  addMeetingRoutes(page, {
    meetings,
    meetingLists,
    credit: { whyUsedUp: async () => undefined },
    whyAgentCannotSend: () => undefined,
  });
  const chatId = await meetings.start(new Date());
  const { rows } = await pool.query(
    `insert into messages (chat_id, role, text, status)
     values ($1, 'user', 'Call me Robin', null), ($1, 'assistant', '', 'running') returning id`,
    [chatId],
  );
  const current = await insertTestMemory(pool, { text: 'Is called Robert' });
  const replacedLater = await insertTestMemory(pool, { text: 'Is called Bob' });
  const pointOf = (text: string, replaces: string[] = []): NewPoint => ({
    text,
    kind: 'person',
    subjects: [],
    searchWords: '',
    quote: 'Call me Robin',
    replaces,
  });
  const origin = { chatId, replyId: rows[1].id, sessionId: 'session-1' };
  const name = pointOf('Is called Robin', [replacedLater, current]);
  await meetingLists.propose(origin, undefined, [pointOf('An older list')], new Date());
  await meetingLists.propose(origin, undefined, [name, pointOf('Likes tea')], new Date());
  await pool.query('update memories set replaced_at = now() where id = $1', [replacedLater]);

  const read = async () => (await page.inject(`/api/chats/${chatId}/meeting`)).json();
  const id = expect.any(String);
  const points = [
    { id, text: 'Is called Robin', replaces: [{ id: current, text: 'Is called Robert' }] },
    { id, text: 'Likes tea', replaces: [] },
  ];
  expect(await read()).toEqual({ meeting: { isFinished: false, list: { id, points } } });
  await pool.query(
    'update meeting_lists set saved_at = now() where id = (select max(id) from meeting_lists)',
  );
  expect(await read()).toEqual({ meeting: { isFinished: false, list: null } });
});

databaseTest('the start and the opening refuse a request from another site', async () => {
  const page = open();
  for (const path of ['/api/meeting', '/api/meeting/opening']) {
    const headers = { origin: 'https://example.com' };
    const refused = await page.inject({ method: 'POST', url: path, headers });
    expect(refused.statusCode).toBe(403);
  }
  expect(await store.listChats()).toEqual([]);
});

const ask = { kept: ['point-1'] };

function openWithSaving(meetingSaving: MeetingSaving): FastifyInstance {
  app = buildApp({ mode: 'development' });
  addMeetingRoutes(app, {
    meetings: createMeetings({ pool }),
    meetingSaving,
    credit: { whyUsedUp: async () => undefined },
    whyAgentCannotSend: () => undefined,
  });
  return app;
}

databaseTest('a save makes the kept points memories, and the meeting is finished', async () => {
  const page = openWithSaving(
    createMeetingSaving({ pool, fillMissingVectors: () => new Promise(() => {}) }),
  );
  const chatId = await createMeetings({ pool }).start(new Date());
  const { rows } = await pool.query(
    `insert into messages (chat_id, role, text, status)
     values ($1, 'user', 'Call me Robin', null), ($1, 'assistant', '', 'running') returning id`,
    [chatId],
  );
  const origin = { chatId, replyId: rows[1].id, sessionId: 'session-1' };
  const point: NewPoint = {
    text: 'Is called Robin',
    kind: 'person',
    subjects: [],
    searchWords: '',
    quote: 'Call me Robin',
  };
  const lists = createMeetingLists({ pool });
  await lists.propose(origin, undefined, [point, { ...point, text: 'Likes tea' }], new Date());
  const list = await lists.current(chatId);
  const kept = [list?.points[0]?.id];
  const save = (body: object) =>
    post(page, `/api/chats/${chatId}/meeting/lists/${list?.id}/save`, body);

  const beside = await save({ kept });
  expect(beside.statusCode).toBe(409);
  expect(beside.json()).toEqual({
    error: 'Not saved: a reply is running in this chat. Wait for its end.',
  });
  await pool.query("update messages set status = 'done' where status = 'running'");
  const saved = await save({ kept });
  expect(saved.statusCode).toBe(200);
  expect(saved.json()).toEqual({ savedCount: 1, isRepeat: false });
  expect((await save({ kept: [] })).json()).toEqual({ savedCount: 1, isRepeat: true });
  const memories = await pool.query('select text from memories');
  expect(memories.rows).toEqual([{ text: 'Is called Robin' }]);
  expect((await page.inject(`/api/chats/${chatId}/meeting`)).json()).toEqual({
    meeting: { isFinished: true, list: null },
  });
});

databaseTest.each([
  ['no_meeting', 404],
  ['no_list', 404],
  ['unknown_point', 400],
  ['reply_runs', 409],
  ['newer_list', 409],
  ['point', 422],
] as const)('a save that is refused as %s is answered with %i', async (refused, status) => {
  const sentence = 'Not saved: a reason.';
  const named = refused === 'point' ? { pointId: 'point-1' } : {};
  const save = vi.fn<MeetingSaving['save']>(async () => ({ refused, sentence, ...named }));
  const answer = await post(openWithSaving({ save }), '/api/chats/7/meeting/lists/3/save', ask);
  expect(answer.statusCode).toBe(status);
  expect(answer.json()).toEqual({ error: sentence, ...named });
  expect(save).toHaveBeenCalledExactlyOnceWith('7', '3', ['point-1'], expect.any(Date));
});

databaseTest('a save with a body or an id that is none reaches nothing', async () => {
  const save = vi.fn<MeetingSaving['save']>();
  const meetings = createMeetings({ pool });
  const page = open({ meetingSaving: { save } });
  const path = `/api/chats/${await meetings.start(new Date())}/meeting/lists/3/save`;
  for (const body of [undefined, {}, { kept: 'point-1' }, { kept: [1] }, { ...ask, more: 1 }]) {
    const refused = await post(page, path, body);
    expect(refused.statusCode, JSON.stringify(body)).toBe(400);
    expect(refused.json()).toEqual({
      error: 'A save must be { kept }: a list of the ids of the points to keep',
    });
  }
  for (const wrong of ['/api/chats/a/meeting/lists/3/save', '/api/chats/1/meeting/lists/a/save']) {
    const refused = await post(page, wrong, ask);
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toEqual({ error: 'An id must be a number of 1 to 18 digits' });
  }
  const headers = { origin: 'https://example.com' };
  const elsewhere = await page.inject({ method: 'POST', url: path, headers, payload: ask });
  expect(elsewhere.statusCode).toBe(403);
  expect(save).not.toHaveBeenCalled();
});
