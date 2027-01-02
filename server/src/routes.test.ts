import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Client, type Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { buildApp } from './app.ts';
import { type Credit, createCredit } from './credit.ts';
import { inTransaction } from './database.ts';
import { createExplanations, type Explanations } from './explanations.ts';
import { FILE_BYTES_LIMIT } from './file-check.ts';
import { createLoopMoney, lockMoney } from './loop-money.ts';
import { createLoopRuns, type LoopRuns } from './loop-runs.ts';
import { createMeetingLists, type MeetingLists } from './meeting-lists.ts';
import { createMeetingSaving, type MeetingSaving } from './meeting-saving.ts';
import { createMeetings, type Meetings } from './meetings.ts';
import type { Memories, Memory, Refusal } from './memory.ts';
import type { ExportRefusal, MemoryExport } from './memory-export.ts';
import { MATCH_LIMITS } from './memory-match-limits.ts';
import type { CorrectionRefusal, DeleteRefusal, OwnerChanges } from './memory-owner.ts';
import { createMemoryReads, type MemoryReads, type OneMemory } from './memory-reads.ts';
import { createMemorySearch } from './memory-search.ts';
import { insertTestMemory } from './memory-test-rows.ts';
import { applyMigrations } from './migrate.ts';
import {
  createScriptedModel,
  type Model,
  type ModelCall,
  type ModelPiece,
  SCRIPTED_PIECES_WITH_STEPS,
  SCRIPTED_USAGE,
} from './model.ts';
import { createPushDevices, type PushDevices } from './push-devices.ts';
import { createPushKey } from './push-key.ts';
import { createReminders, type Reminders } from './reminders.ts';
import { createReplies, type Replies, type ReplyListener } from './replies.ts';
import { addChatRoutes } from './routes.ts';
import { createSessionFiles } from './session-files.ts';
import {
  createStore,
  type ReplyEvent,
  type ReplyStatus,
  type Store,
  type ToolCallSummary,
} from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const origin = 'http://localhost';

let pool: Pool;
let dropSchema: () => Promise<void>;
let store: Store;
const apps: FastifyInstance[] = [];

beforeEach(async () => {
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  store = createStore(pool);
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(apps.splice(0).map((app) => app.close()));
  vi.restoreAllMocks();
  if (url === undefined) return;
  await dropSchema();
});

// For tests that read no credit from the database.
const enoughCredit: Credit = {
  read: () => Promise.reject(new Error('Not read in this test')),
  whyUsedUp: async () => undefined,
};

const noSessionFiles = { removeLeft: async () => {} };

const noExplanations: Explanations = {
  explain: async () => {
    throw new Error('No explanation is asked for here');
  },
  stopAll: async () => {},
};

function open(
  model: Model = createScriptedModel(),
  whyAgentCannotSend = () => undefined as string | undefined,
  credit: Credit = enoughCredit,
  parts: {
    memories?: Memories;
    memoryReads?: MemoryReads;
    meetings?: Meetings;
    meetingLists?: Pick<MeetingLists, 'current'>;
    meetingSaving?: MeetingSaving;
    reminders?: Reminders;
    pushDevices?: PushDevices;
    loopRuns?: LoopRuns;
    wakeMeaningModel?: () => void;
    lastBackupPath?: string;
  } = {},
) {
  const app = buildApp({ mode: 'development' });
  const replies = createReplies({ store, model });
  const explanations = createExplanations({ store, model, credit, whyAgentCannotSend });
  const sessionFiles = createSessionFiles({ store });
  addChatRoutes(app, {
    store,
    replies,
    credit,
    explanations,
    sessionFiles,
    whyAgentCannotSend,
    ...parts,
  });
  apps.push(app);
  return { app, replies };
}

function endlessModel() {
  return createScriptedModel({ pauseMilliseconds: 60_000 });
}

// Sends a piece only once the one before it is saved, so each piece is one event, however long
// a save takes. It waits before the piece at `holdAt` until the test calls `release`.
function openHeldReply(
  holdAt: number,
  pieces: ModelPiece[] = ['One ', 'two ', 'three ', 'four'],
  whyAgentCannotSend?: () => string | undefined,
) {
  const calls: ModelCall[] = [];
  let release = () => {};
  let pieceSaved = () => {};
  const appendReplyText = store.appendReplyText;
  store.appendReplyText = async (replyId, text) => {
    const eventNumber = await appendReplyText(replyId, text);
    pieceSaved();
    return eventNumber;
  };

  const model: Model = {
    async *reply(call) {
      calls.push(call);
      const held = new Promise<void>((resolve) => {
        release = resolve;
        call.signal.addEventListener('abort', () => resolve());
      });
      for (const [index, piece] of pieces.entries()) {
        if (index === holdAt) await held;
        if (call.signal.aborted) return { status: 'stopped' };
        const saved = new Promise<void>((resolve) => {
          pieceSaved = resolve;
        });
        yield piece;
        // A tool call is saved before the model is asked for the next piece. Text is not.
        if (typeof piece === 'string') await saved;
      }
      return { status: 'done' };
    },
  };
  return { ...open(model, whyAgentCannotSend), calls, release: () => release() };
}

function post(app: FastifyInstance, path: string, payload?: object | string) {
  return app.inject({ method: 'POST', url: path, headers: { origin }, payload });
}

async function createChat(app: FastifyInstance): Promise<string> {
  return (await post(app, '/api/chats')).json().id;
}

async function send(app: FastifyInstance, chatId: string, text = 'Hello'): Promise<string> {
  const message = { text, sendId: randomUUID() };
  const response = await post(app, `/api/chats/${chatId}/messages`, message);
  expect(response.statusCode).toBe(202);
  return response.json().replyId;
}

async function untilFinished(replyId: string) {
  await vi.waitFor(async () => {
    expect((await store.readReply(replyId))?.status).not.toBe('running');
  }, 5000);
}

type SentEvent = { id: number | undefined; event: string; data: unknown };

function parseEvent(block: string): SentEvent | undefined {
  const fields = new Map<string, string>();
  for (const line of block.split('\n')) {
    const colon = line.indexOf(': ');
    if (colon > 0) fields.set(line.slice(0, colon), line.slice(colon + 2));
  }
  const event = fields.get('event');
  if (event === undefined) return undefined;
  const id = fields.has('id') ? Number(fields.get('id')) : undefined;
  return { id, event, data: JSON.parse(fields.get('data') ?? '') };
}

function parseEvents(body: string): SentEvent[] {
  return body
    .split('\n\n')
    .map(parseEvent)
    .filter((event) => event !== undefined);
}

function numbers(events: SentEvent[]) {
  return events.map((event) => event.id);
}

// Reads events over a real connection until it has `count` of them, then disconnects.
async function readEvents(address: string, count: number, headers: Record<string, string> = {}) {
  const leaving = new AbortController();
  const response = await fetch(address, { headers, signal: leaving.signal });
  if (!response.body) throw new Error('No body');
  let body = '';
  const decoder = new TextDecoder();
  for await (const chunk of response.body) {
    body += decoder.decode(chunk, { stream: true });
    if (parseEvents(body).length >= count) break;
  }
  leaving.abort();
  return parseEvents(body);
}

databaseTest('a chat is made, listed, written in and read', async () => {
  const { app } = open();
  const created = await post(app, '/api/chats');
  expect(created.statusCode).toBe(201);
  const chatId = created.json().id;
  expect(created.json()).toEqual({ id: expect.stringMatching(/^\d+$/) });

  const sent = await post(app, `/api/chats/${chatId}/messages`, {
    text: 'Hello there',
    sendId: 'send-1',
  });
  expect(sent.statusCode).toBe(202);
  const { replyId } = sent.json();
  expect(sent.json()).toEqual({ replyId: expect.stringMatching(/^\d+$/) });
  await untilFinished(replyId);

  const listed = await app.inject('/api/chats');
  expect(listed.statusCode).toBe(200);
  expect(listed.json()).toEqual({
    chats: [
      {
        id: chatId,
        title: null,
        firstWords: 'Hello there',
        beganWithFilesAlone: false,
        hasRunningReply: false,
        createdAt: expect.any(String),
        archivedAt: null,
      },
    ],
  });
  const read = await app.inject(`/api/chats/${chatId}`);
  expect(read.statusCode).toBe(200);
  expect(read.json().messages).toMatchObject([
    { role: 'user', text: 'Hello there', status: null, sendId: 'send-1', files: [] },
    {
      id: replyId,
      role: 'assistant',
      text: 'This is a scripted reply.',
      status: 'done',
      sendId: null,
      files: [],
    },
  ]);
});

databaseTest('an unknown chat or reply is answered with 404', async () => {
  const { app } = open();
  const userMessage = await store.startReply({
    chatId: await createChat(app),
    text: 'Hello',
    sendId: 'send-1',
    model: 'sonnet',
    effort: 'medium',
  });
  const noChat = { error: 'This chat does not exist' };
  const noReply = { error: 'This reply does not exist' };
  const responses = [
    [await app.inject('/api/chats/999'), noChat],
    [await post(app, '/api/chats/999/messages', { text: 'Hello', sendId: 'send-1' }), noChat],
    [await app.inject('/api/replies/999/events'), noReply],
    [await app.inject(`/api/replies/${userMessage.userMessageId}/events`), noReply],
    [await post(app, '/api/replies/999/stop'), noReply],
  ] as const;
  for (const [response, body] of responses) {
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual(body);
  }
});

databaseTest('checks what a message may be', async () => {
  const { app } = open();
  const chatId = await createChat(app);
  const path = `/api/chats/${chatId}/messages`;
  const sendId = 'send-1';
  const wrongFiles = [
    '1',
    { id: '1' },
    { name: 'a.txt' },
    { id: 1, name: 'a.txt' },
    { id: '', name: 'a.txt' },
    { id: '1a', name: 'a.txt' },
    { id: '1'.repeat(19), name: 'a.txt' },
    { id: '1', name: '' },
    { id: '1', name: 'a'.repeat(256) },
    { id: '1', name: 'a\0.txt' },
    { id: '1', name: 'a\u001f.txt' },
    { id: '1', name: 'a\u007f.txt' },
    { id: '1', name: 'a.txt\n' },
    { id: '1', name: 'a.txt', other: 'value' },
  ];
  const wrongBodies = [
    undefined,
    {},
    'null',
    '[]',
    'not JSON',
    { sendId },
    { text: '', sendId },
    { text: 5, sendId },
    { text: null, sendId },
    { text: true, sendId },
    { text: ['Hello'], sendId },
    { text: 'a'.repeat(100_001), sendId },
    { text: 'Hello\0', sendId },
    { text: 'Hello', sendId, other: 'value' },
    { text: 'Hello' },
    { text: 'Hello', sendId: '' },
    { text: 'Hello', sendId: 5 },
    { text: 'Hello', sendId: 'send_1' },
    { text: 'Hello', sendId: 'send-1\n' },
    { text: 'Hello', sendId: 'a'.repeat(65) },
    { text: '', sendId, files: [] },
    { text: 'Hello', sendId, files: { id: '1', name: 'a.txt' } },
    { text: 'Hello', sendId, files: null },
    { text: 'Hello', sendId, files: Array(6).fill({ id: '1', name: 'a.txt' }) },
    ...wrongFiles.map((file) => ({ text: 'Hello', sendId, files: [file] })),
  ];
  for (const payload of wrongBodies) {
    const headers = { origin, 'content-type': 'application/json' };
    const response = await app.inject({ method: 'POST', url: path, headers, payload });
    expect(response.statusCode, JSON.stringify(payload)?.slice(0, 50)).toBe(400);
    expect(response.json()).toEqual({ error: expect.any(String) });
  }
  const withNul = await post(app, path, { text: 'Hello\0', sendId });
  expect(withNul.json()).toEqual({
    error:
      'A message must be { text, sendId, files?, model?, effort? }: a text of up to 100,000 characters with no NUL character, empty only when there are files, at most 5 files as { id, name } with the id its upload gave, as a string, and a name of 1 to 255 characters and no control character, a sendId of 1 to 64 letters, digits or "-", a model of sonnet, opus, haiku or fable, and an effort of low, medium, high, xhigh or max',
  });
  const noBody = await post(app, path);
  expect(noBody.statusCode).toBe(400);
  expect(noBody.json()).toEqual(withNul.json());

  const tooLarge = await post(app, path, { sendId, text: 'a'.repeat(2 * 1024 * 1024) });
  expect(tooLarge.statusCode).toBe(413);
  expect(tooLarge.json()).toEqual({ error: 'Request body is too large' });
  expect(await store.readChat(chatId)).toEqual([]);

  const longest = '\u{1F600}'.repeat(100_000);
  // Written as escapes, each of these characters takes 12 bytes.
  const text = '\\ud83d\\ude00'.repeat(100_000);
  const payload = `{"text":"${text}","sendId":"${'a-9Z'.repeat(16)}"}`;
  const headers = { origin, 'content-type': 'application/json' };
  const accepted = await app.inject({ method: 'POST', url: path, headers, payload });
  expect(accepted.statusCode).toBe(202);
  expect((await store.readChat(chatId))?.[0]?.text).toBe(longest);
});

databaseTest('checks what an id and an event number may be', async () => {
  const { app } = open();
  const chatId = await createChat(app);
  const replyId = await send(app, chatId);
  await untilFinished(replyId);
  for (const id of ['abc', '-1', '1.5', '1a', '1'.repeat(19)]) {
    const responses = [
      await app.inject(`/api/chats/${id}`),
      await post(app, `/api/chats/${id}/messages`, { text: 'Hello', sendId: 'send-1' }),
      await app.inject(`/api/replies/${id}/events`),
      await post(app, `/api/replies/${id}/stop`),
      await app.inject(`/api/tool-calls/${id}`),
    ];
    for (const response of responses) {
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: 'An id must be a number of 1 to 18 digits' });
    }
  }
  expect((await app.inject(`/api/chats/${'9'.repeat(18)}`)).statusCode).toBe(404);

  const events = `/api/replies/${replyId}/events`;
  for (const after of ['-1', '1.5', 'abc', '']) {
    const byQuery = await app.inject(`${events}?after=${after}`);
    const byHeader = await app.inject({ url: events, headers: { 'last-event-id': after } });
    for (const response of [byQuery, byHeader]) {
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        error: 'An event number must be 0 or a whole number above it',
      });
    }
  }
});

databaseTest('refuses to send without a key, with a login file, or on a busy chat', async () => {
  const model = endlessModel();
  let refusal: string | undefined;
  const { app } = open(model, () => refusal);
  const chatId = await createChat(app);
  for (const reason of ['There is no key', 'There is a login file']) {
    refusal = reason;
    const response = await post(app, `/api/chats/${chatId}/messages`, {
      text: 'Hello',
      sendId: 'send-1',
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: reason });
  }
  expect(await store.readChat(chatId)).toEqual([]);

  refusal = undefined;
  await send(app, chatId);
  const busy = await post(app, `/api/chats/${chatId}/messages`, {
    text: 'Again',
    sendId: 'send-2',
  });
  expect(busy.statusCode).toBe(409);
  expect(busy.json()).toEqual({ error: 'This chat already has a reply running' });
  expect(await store.readChat(chatId)).toHaveLength(2);
  expect(model.calls).toHaveLength(1);
});

databaseTest('a repeated send gives the first reply and stores one message', async () => {
  let refusal: string | undefined;
  const { app, calls, release } = openHeldReply(0, ['One'], () => refusal);
  const chatId = await createChat(app);
  const message = { text: 'Hello', sendId: 'send-1' };
  const sendIn = (chat: string) => post(app, `/api/chats/${chat}/messages`, message);

  const [first, second] = await Promise.all([sendIn(chatId), sendIn(chatId)]);
  const { replyId } = first.json();
  expect((await store.readReply(replyId))?.status).toBe('running');
  release();
  await untilFinished(replyId);
  for (const response of [first, second, await sendIn(chatId)]) {
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ replyId });
  }
  expect(await store.readChat(chatId)).toHaveLength(2);
  expect(calls).toHaveLength(1);

  refusal = 'There is no key';
  expect((await sendIn(chatId)).statusCode).toBe(503);
  refusal = undefined;
  const inOtherChat = await sendIn(await createChat(app));
  expect(inOtherChat.statusCode).toBe(202);
  expect(inOtherChat.json().replyId).not.toBe(replyId);
  expect(calls).toHaveLength(2);
});

databaseTest('a send frees a chat whose reply end was lost, also by an id with zeros', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { app } = open();
  const chatId = await createChat(app);
  const finishReply = store.finishReply;
  const lost = vi.fn(async () => {
    throw new Error('The database is gone');
  });
  store.finishReply = lost;
  const firstId = await send(app, chatId);
  await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(2), 5000);
  store.finishReply = finishReply;
  const secondId = await send(app, `00${chatId}`, 'Again');
  expect((await store.readReply(firstId))?.status).toBe('done');
  await untilFinished(secondId);
});

databaseTest('refuses a sendId that was used for another message', async () => {
  const model = createScriptedModel({ pieces: ['One'] });
  const { app } = open(model);
  const chatId = await createChat(app);
  const sendText = (text: string) =>
    post(app, `/api/chats/${chatId}/messages`, { text, sendId: 'send-1' });
  const { replyId } = (await sendText('Hello')).json();
  await untilFinished(replyId);

  const refused = await sendText('Something else');
  expect(refused.statusCode).toBe(409);
  expect(refused.json()).toEqual({ error: 'This sendId was already used for another message' });
  const repeated = await sendText('Hello');
  expect(repeated.statusCode).toBe(202);
  expect(repeated.json()).toEqual({ replyId });
  expect(await store.readChat(chatId)).toHaveLength(2);
  expect(model.calls).toHaveLength(1);
});

databaseTest('a reopened page goes on from the text it was given', async () => {
  const { app, release } = openHeldReply(2);
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  const chatId = await createChat(app);
  const replyId = await send(app, chatId);
  await readEvents(`${address}/api/replies/${replyId}/events`, 2);

  const [user, reply] = (await app.inject(`/api/chats/${chatId}`)).json().messages;
  expect(user.lastEventNumber).toBeNull();
  expect(reply).toMatchObject({ id: replyId, status: 'running', lastEventNumber: 2 });
  release();
  const path = `${address}/api/replies/${replyId}/events?after=${reply.lastEventNumber}`;
  const rest = await readEvents(path, Number.POSITIVE_INFINITY);
  expect(numbers(rest)).toEqual([3, 4, 5]);
  const texts = rest.slice(0, -1).map((event) => (event.data as { text: string }).text);
  expect(reply.text + texts.join('')).toBe('One two three four');
});

databaseTest('stops a running reply once', async () => {
  const { app } = open(endlessModel());
  const replyId = await send(app, await createChat(app));
  // The same reply, with its id written another way.
  const stopped = await post(app, `/api/replies/00${replyId}/stop`);
  expect(stopped.statusCode).toBe(204);
  expect((await store.readReply(replyId))?.status).toBe('stopped');
  const again = await post(app, `/api/replies/${replyId}/stop`);
  expect(again.statusCode).toBe(409);
  expect(again.json()).toEqual({ error: 'This reply is not running' });
});

databaseTest('a failure on the server is answered without its text', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { app } = open();
  vi.spyOn(store, 'listChats').mockRejectedValue(new Error('invented-key-1234'));
  vi.spyOn(store, 'readToolCall').mockRejectedValue(new Error('invented-key-1234'));
  for (const path of ['/api/chats', '/api/tool-calls/1']) {
    const response = await app.inject(path);
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: 'Something went wrong on the server' });
  }
  expect(log).toHaveBeenCalledTimes(2);
  expect(log.mock.calls.flat().map(String).join(' ')).not.toContain('invented-key-1234');
});

databaseTest('a finished reply replays and ends', async () => {
  const { app } = open(createScriptedModel({ pieces: ['One\ntwo'] }));
  const replyId = await send(app, await createChat(app));
  await untilFinished(replyId);
  const path = `/api/replies/${replyId}/events`;
  const response = await app.inject(path);
  expect(response.statusCode).toBe(200);
  expect(response.headers['content-type']).toBe('text/event-stream');
  expect(response.body).toContain('id: 1\nevent: text\ndata: {"text":"One\\ntwo"}\n\n');
  expect(response.body.endsWith('id: 2\nevent: finished\ndata: {"status":"done"}\n\n')).toBe(true);

  const inQuery = await app.inject(`${path}?after=1`);
  expect(numbers(parseEvents(inQuery.body))).toEqual([2]);
  const inHeader = await app.inject({ url: `${path}?after=2`, headers: { 'last-event-id': '1' } });
  expect(numbers(parseEvents(inHeader.body))).toEqual([2]);
  // Nothing is left to send, and the stream still ends.
  const afterTheEnd = await app.inject(`${path}?after=2`);
  expect(afterTheEnd.statusCode).toBe(200);
  expect(parseEvents(afterTheEnd.body)).toEqual([]);
});

databaseTest('reconnecting gives the rest once, with no gap or repeat', async () => {
  const { app, release } = openHeldReply(2);
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  for (const endsInBetween of [false, true]) {
    const replyId = await send(app, await createChat(app));
    const path = `${address}/api/replies/${replyId}/events`;
    const first = await readEvents(path, 2);
    expect(numbers(first)).toEqual([1, 2]);
    expect((await store.readReply(replyId))?.status).toBe('running');
    if (endsInBetween) {
      release();
      await untilFinished(replyId);
    }

    const reading = readEvents(path, Number.POSITIVE_INFINITY, { 'last-event-id': '2' });
    release();
    const rest = await reading;
    expect(numbers(rest)).toEqual([3, 4, 5]);
    expect([...first, ...rest].map(({ data }) => data)).toEqual([
      { text: 'One ' },
      { text: 'two ' },
      { text: 'three ' },
      { text: 'four' },
      { status: 'done' },
    ]);
  }
});

databaseTest('a page leaving never stops a reply', async () => {
  const { app, replies, release } = openHeldReply(1);
  const left = vi.fn();
  const subscribe = replies.subscribe;
  vi.spyOn(replies, 'subscribe').mockImplementation((replyId, listener) => {
    const unsubscribe = subscribe(replyId, listener);
    return () => {
      left();
      unsubscribe();
    };
  });
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  const replyId = await send(app, await createChat(app));
  await readEvents(`${address}/api/replies/${replyId}/events`, 1);
  await vi.waitFor(() => expect(left).toHaveBeenCalledTimes(1));
  expect((await store.readReply(replyId))?.status).toBe('running');
  release();
  await untilFinished(replyId);
  const events = await store.readReplyEvents(replyId, 0);
  expect(events.map((event) => event.number)).toEqual([1, 2, 3, 4, 5]);
  expect(events.at(-1)?.payload).toEqual({ status: 'done' });
});

databaseTest('shutting down stops replies and saves what arrived', async () => {
  const everythingSent = Promise.withResolvers<void>();
  const model: Model = {
    async *reply({ signal }) {
      yield 'One ';
      await new Promise((resolve) => setTimeout(resolve, 200));
      yield 'two';
      everythingSent.resolve();
      await new Promise((resolve) => signal.addEventListener('abort', resolve));
      return { status: 'stopped' };
    },
  };
  const calls: string[] = [];
  const app = buildApp({ mode: 'development' });
  const recordingStore = new Proxy(store, {
    get(target, name) {
      return (...parameters: unknown[]) => {
        calls.push(String(name));
        return Reflect.apply(Reflect.get(target, name), target, parameters);
      };
    },
  });
  const replies = createReplies({ store: recordingStore, model });
  addChatRoutes(app, {
    store: recordingStore,
    replies,
    credit: enoughCredit,
    explanations: noExplanations,
    sessionFiles: noSessionFiles,
    whyAgentCannotSend: () => undefined,
  });
  let callsAtPoolClose = -1;
  app.addHook('onClose', async () => {
    callsAtPoolClose = calls.length;
  });
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  const replyId = await send(app, await createChat(app));

  const response = await fetch(`${address}/api/replies/${replyId}/events`);
  const reader = response.body?.getReader();
  let body = '';
  while (!body.includes('id: 1\n')) {
    body += new TextDecoder().decode((await reader?.read())?.value);
  }
  await everythingSent.promise;
  await app.close();

  const saved = await pool.query('select text, status from messages where id = $1', [replyId]);
  expect(saved.rows).toEqual([{ text: 'One two', status: 'stopped' }]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(calls).toHaveLength(callsAtPoolClose);
  await expect(replies.start({ chatId: '1', text: 'Late', sendId: 'send-2' })).rejects.toThrow(
    'shutting down',
  );
});

databaseTest('one tool call is read whole, also by an id with zeros', async () => {
  const { app } = open();
  const chatId = await createChat(app);
  const { replyId } = await store.startReply({
    chatId,
    text: 'Hello',
    sendId: 'send-1',
    model: 'sonnet',
    effort: 'medium',
  });
  const input = { command: 'x'.repeat(3000) };
  const call = { replyId, name: 'Bash', input, textPosition: 0 };
  const { toolCallId } = await store.startToolCall(call);
  const result = 'y'.repeat(3000);
  await store.finishToolCall({ toolCallId, status: 'done', result });

  for (const id of [toolCallId, `00${toolCallId}`]) {
    const response = await app.inject(`/api/tool-calls/${id}`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      id: toolCallId,
      replyId,
      parentToolCallId: null,
      name: 'Bash',
      status: 'done',
      input,
      result,
    });
  }
  const unknown = await app.inject('/api/tool-calls/999');
  expect(unknown.statusCode).toBe(404);
  expect(unknown.json()).toEqual({ error: 'This step does not exist' });
});

async function readReplyMessage(app: FastifyInstance, chatId: string) {
  const { messages } = (await app.inject(`/api/chats/${chatId}`)).json();
  return messages[1] as {
    text: string;
    lastEventNumber: number;
    toolCalls: ToolCallSummary[];
  };
}

databaseTest('the steps in the stream follow the scripted pieces', async () => {
  const { app } = open(createScriptedModel({ pieces: SCRIPTED_PIECES_WITH_STEPS }));
  const chatId = await createChat(app);
  const replyId = await send(app, chatId);
  await untilFinished(replyId);
  const events = parseEvents((await app.inject(`/api/replies/${replyId}/events`)).body);

  const expected: { event: string; data: unknown }[] = [];
  const scriptedOrder: string[] = [];
  const toolCalls = new Map<string, ToolCallSummary>();
  const longResults = new Map<string, string>();
  let text = '';
  for (const piece of SCRIPTED_PIECES_WITH_STEPS) {
    if (typeof piece === 'string') {
      text += piece;
      scriptedOrder.push(piece);
      expected.push({ event: 'text', data: { text: piece } });
    } else if (piece.kind === 'tool_call_started') {
      // The store's id and the input's JSON text are the database's own, so they are read back.
      const sent = events[expected.length]?.data as ToolCallSummary;
      expect(sent.id).toMatch(/^\d+$/);
      expect(JSON.parse(sent.inputText)).toEqual(piece.input);
      const parent =
        piece.parentCallId === undefined ? undefined : toolCalls.get(piece.parentCallId);
      const toolCall: ToolCallSummary = {
        id: sent.id,
        parentToolCallId: parent?.id ?? null,
        name: piece.name,
        status: 'running',
        textPosition: text.length,
        inputText: sent.inputText,
        isInputCut: false,
        result: null,
        isResultCut: false,
      };
      toolCalls.set(piece.callId, toolCall);
      scriptedOrder.push(piece.name);
      expected.push({ event: 'tool_call_started', data: toolCall });
    } else {
      const toolCall = toolCalls.get(piece.callId) as ToolCallSummary;
      const isResultCut = piece.result.length > 2000;
      if (isResultCut) longResults.set(toolCall.id, piece.result);
      const result = piece.result.slice(0, 2000);
      const data = { ...toolCall, status: piece.status, result, isResultCut };
      expected.push({ event: 'tool_call_finished', data });
    }
  }
  expected.push({ event: 'finished', data: { status: 'done' } });
  expect(events.map(({ event, data }) => ({ event, data }))).toEqual(expected);
  const ids = [...toolCalls.values()].map((toolCall) => toolCall.id);
  expect(new Set(ids).size).toBe(toolCalls.size);

  expect(longResults.size).toBe(1);
  for (const [id, result] of longResults) {
    expect((await app.inject(`/api/tool-calls/${id}`)).json().result).toBe(result);
  }

  const reply = await readReplyMessage(app, chatId);
  const shownOrder: string[] = [];
  let shownLength = 0;
  for (const toolCall of reply.toolCalls) {
    shownOrder.push(reply.text.slice(shownLength, toolCall.textPosition), toolCall.name);
    shownLength = toolCall.textPosition;
  }
  shownOrder.push(reply.text.slice(shownLength));
  expect(shownOrder.filter((part) => part !== '')).toEqual(scriptedOrder);
});

const openToolCall: ModelPiece[] = [
  'One ',
  { kind: 'tool_call_started', callId: 'call-1', name: 'Read', input: { file_path: '/a' } },
  { kind: 'tool_call_finished', callId: 'call-1', status: 'done', result: 'Apples' },
  'two',
];

databaseTest('a reconnect after a step started gets its finish once', async () => {
  const { app, replies, release } = openHeldReply(2, openToolCall);
  const subscribe = vi.spyOn(replies, 'subscribe');
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  const replyId = await send(app, await createChat(app));
  const path = `${address}/api/replies/${replyId}/events`;
  const first = await readEvents(path, 2);
  expect(first.map(({ event }) => event)).toEqual(['text', 'tool_call_started']);

  const reading = readEvents(`${path}?after=2`, Number.POSITIVE_INFINITY);
  await vi.waitFor(() => expect(subscribe).toHaveBeenCalledTimes(2));
  expect((await store.readReply(replyId))?.status).toBe('running');
  release();
  const rest = await reading;
  expect(numbers(rest)).toEqual([3, 4, 5]);
  expect(rest.map(({ event }) => event)).toEqual(['tool_call_finished', 'text', 'finished']);
  const [started, finished] = [first[1], rest[0]].map((event) => event?.data as ToolCallSummary);
  expect(finished?.id).toBe(started?.id);
});

// What a page does with the events it gets after it read the chat.
function applyEvents(toolCalls: ToolCallSummary[], events: SentEvent[]): ToolCallSummary[] {
  const byId = new Map(toolCalls.map((toolCall) => [toolCall.id, toolCall]));
  for (const { event, data } of events) {
    if (event === 'tool_call_started' || event === 'tool_call_finished') {
      const toolCall = data as ToolCallSummary;
      byId.set(toolCall.id, toolCall);
    }
    if (event === 'finished') {
      for (const toolCall of byId.values()) {
        if (toolCall.status === 'running')
          byId.set(toolCall.id, { ...toolCall, status: 'interrupted' });
      }
    }
  }
  return [...byId.values()];
}

for (const [ending, status] of [
  ['finishes it', 'done'],
  ['is stopped', 'interrupted'],
]) {
  databaseTest(`a chat reopened with a step open, whose reply ${ending}`, async () => {
    const { app, release } = openHeldReply(2, openToolCall);
    const chatId = await createChat(app);
    const replyId = await send(app, chatId);
    await vi.waitFor(async () => {
      expect((await readReplyMessage(app, chatId)).toolCalls).toHaveLength(1);
    }, 5000);
    const reopened = await readReplyMessage(app, chatId);
    expect(reopened.toolCalls[0]?.status).toBe('running');

    if (status === 'done') release();
    else expect((await post(app, `/api/replies/${replyId}/stop`)).statusCode).toBe(204);
    await untilFinished(replyId);
    const path = `/api/replies/${replyId}/events?after=${reopened.lastEventNumber}`;
    const events = parseEvents((await app.inject(path)).body);
    const ended = await readReplyMessage(app, chatId);
    expect(ended.toolCalls[0]?.status).toBe(status);
    expect(applyEvents(reopened.toolCalls, events)).toEqual(ended.toolCalls);
  });
}

const access = {
  mode: 'access',
  publicOrigin: 'https://gengar.example.com',
  team: 'https://example.cloudflareaccess.com',
  audience: 'audience-1',
  email: 'owner@example.com',
} as const;
const { publicKey, privateKey } = await generateKeyPair('RS256');
const keys = createLocalJWKSet({
  keys: [{ ...(await exportJWK(publicKey)), kid: 'key-1', alg: 'RS256' }],
});

function tokenThatExpires(seconds: number): Promise<string> {
  return new SignJWT({ email: access.email })
    .setProtectedHeader({ alg: 'RS256', kid: 'key-1' })
    .setIssuer(access.team)
    .setAudience(access.audience)
    .setExpirationTime(seconds)
    .sign(privateKey);
}

// One running reply that the test drives by hand, so the clock can be a fake one.
function openWithOneReply() {
  const events: ReplyEvent[] = [{ number: 1, kind: 'text', payload: { text: 'One' } }];
  const reply: { status: ReplyStatus } = { status: 'running' };
  const listeners = new Set<ReplyListener>();
  let streamCount = 0;
  // What a test sets here happens after the rows are taken and before they are returned.
  const during: { read?: () => void } = {};
  const fakeStore = {
    readReply: async () => ({ chatId: '1', ...reply }),
    readChatMemories: async () => ({ deleted: [], staying: [] }),
    readReplyEvents: async (_id: string, after: number) => {
      const rows = events.filter((event) => event.number > after);
      const happen = during.read;
      during.read = undefined;
      happen?.();
      return rows;
    },
  } as Partial<Store> as Store;
  const replies: Replies = {
    start: async () => '1',
    compact: async () => '1',
    approve: async () => '1',
    clear: async () => {},
    deleteChat: async () => {},
    stop: async () => true,
    subscribe: (_id, listener) => {
      listeners.add(listener);
      streamCount += 1;
      return () => listeners.delete(listener);
    },
    stopAll: async () => {},
  };
  const app = buildApp(access, keys);
  addChatRoutes(app, {
    store: fakeStore,
    replies,
    credit: enoughCredit,
    explanations: noExplanations,
    sessionFiles: noSessionFiles,
    whyAgentCannotSend: () => undefined,
  });
  apps.push(app);

  async function openStream(path: string, expiresInSeconds: number) {
    const expires = Math.floor(Date.now() / 1000) + expiresInSeconds;
    const headers = { 'cf-access-jwt-assertion': await tokenThatExpires(expires) };
    const streamsBefore = streamCount;
    const stream = { body: undefined as string | undefined };
    const finished = app.inject({ url: path, headers }).then((response) => {
      stream.body = response.body;
    });
    // `vi.waitFor` would move the fake clock.
    while (streamCount === streamsBefore) await settle();
    return { stream, finished };
  }

  function tellPages(lost?: { error: string }) {
    for (const listener of listeners) listener(lost);
  }

  return { events, reply, listeners, during, openStream, tellPages };
}

function useFakeClock() {
  vi.useFakeTimers({
    now: new Date('2026-01-01T00:00:00Z'),
    toFake: ['setTimeout', 'clearTimeout', 'Date'],
  });
}

// Lets work that waits for no timer finish.
async function settle() {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}

const eventsPath = '/api/replies/1/events';

test('keeps the stream open with a comment every 15 seconds', async () => {
  useFakeClock();
  const { events, reply, listeners, openStream } = openWithOneReply();
  const { stream, finished } = await openStream(eventsPath, 3600);
  await settle();
  vi.advanceTimersByTime(14_999);
  await settle();
  events.push({ number: 2, kind: 'text', payload: { text: 'two' } });
  for (const listener of listeners) listener();
  await settle();
  for (const milliseconds of [14_999, 1, 14_999, 1]) {
    vi.advanceTimersByTime(milliseconds);
    await settle();
  }
  events.push({ number: 3, kind: 'finished', payload: { status: 'done' } });
  reply.status = 'done';
  for (const listener of listeners) listener();
  await finished;

  const blocks = (stream.body ?? '').split('\n\n').filter((block) => block !== '');
  const kinds = blocks.map((block) => (block.startsWith(':') ? 'comment' : block.split('\n')[0]));
  expect(kinds).toEqual(['comment', 'id: 1', 'id: 2', 'comment', 'comment', 'id: 3']);
  expect(listeners.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

test('tells the page when a reply could not be saved', async () => {
  useFakeClock();
  const { listeners, openStream } = openWithOneReply();
  const { stream, finished } = await openStream(eventsPath, 3600);
  await settle();
  for (const listener of listeners) listener({ error: 'The reply could not be saved' });
  await finished;
  expect(parseEvents(stream.body ?? '')).toEqual([
    { id: 1, event: 'text', data: { text: 'One' } },
    {
      id: undefined,
      event: 'finished',
      data: { status: 'failed', error: 'The reply could not be saved' },
    },
  ]);
});

test('a stream ends when its login token expires', async () => {
  useFakeClock();
  const { events, reply, listeners, openStream } = openWithOneReply();
  const { stream, finished } = await openStream(eventsPath, 600);
  await settle();
  vi.advanceTimersByTime(599_000);
  await settle();
  expect(stream.body).toBeUndefined();
  vi.advanceTimersByTime(1000);
  await finished;
  expect(numbers(parseEvents(stream.body ?? ''))).toEqual([1]);
  expect(reply.status).toBe('running');
  expect(listeners.size).toBe(0);

  events.push({ number: 2, kind: 'finished', payload: { status: 'done' } });
  const next = await openStream(`${eventsPath}?after=1`, 600);
  reply.status = 'done';
  for (const listener of listeners) listener();
  await next.finished;
  expect(numbers(parseEvents(next.stream.body ?? ''))).toEqual([2]);
});

test('a login that lasts longer than a timer can does not end the stream at once', async () => {
  useFakeClock();
  const { listeners, openStream } = openWithOneReply();
  const { stream, finished } = await openStream(eventsPath, 30 * 24 * 3600);
  await settle();
  vi.advanceTimersByTime(1000);
  await settle();
  expect(stream.body).toBeUndefined();
  for (const listener of listeners) listener({ error: 'The reply could not be saved' });
  await finished;
});

const notSaved = { error: 'The reply could not be saved' };
const lostEvent = { id: undefined, event: 'finished', data: { status: 'failed', ...notSaved } };

test('tells the page of a lost reply while the store cannot be read', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { listeners, during, openStream, tellPages } = openWithOneReply();
  const { stream, finished } = await openStream(eventsPath, 3600);
  await settle();
  during.read = () => {
    throw new Error('The database is gone');
  };
  tellPages(notSaved);
  await finished;
  expect(parseEvents(stream.body ?? '')).toEqual([
    { id: 1, event: 'text', data: { text: 'One' } },
    lostEvent,
  ]);
  expect(listeners.size).toBe(0);
});

test('a reply that ends while the stream reads is sent to its end', async () => {
  const { events, reply, during, openStream, tellPages } = openWithOneReply();
  during.read = () => {
    events.push({ number: 2, kind: 'text', payload: { text: 'two' } });
    tellPages();
    events.push({ number: 3, kind: 'finished', payload: { status: 'done' } });
    reply.status = 'done';
    tellPages();
  };
  const { stream, finished } = await openStream(eventsPath, 3600);
  await finished;
  expect(numbers(parseEvents(stream.body ?? ''))).toEqual([1, 2, 3]);
});

test('a lost end that was saved meanwhile is sent once', async () => {
  const { events, openStream, tellPages } = openWithOneReply();
  // The status is read just before the end is saved, and the events just after.
  events.push({ number: 2, kind: 'finished', payload: { status: 'done' } });
  const { stream, finished } = await openStream(eventsPath, 3600);
  await settle();
  tellPages(notSaved);
  await finished;
  expect(numbers(parseEvents(stream.body ?? ''))).toEqual([1, 2]);
});

test('text saved during a read is sent before the loss of the reply', async () => {
  const { events, during, openStream, tellPages } = openWithOneReply();
  during.read = () => {
    events.push({ number: 2, kind: 'text', payload: { text: 'two' } });
    tellPages();
    tellPages(notSaved);
  };
  const { stream, finished } = await openStream(eventsPath, 3600);
  await finished;
  expect(numbers(parseEvents(stream.body ?? ''))).toEqual([1, 2, undefined]);
  expect(parseEvents(stream.body ?? '').at(-1)).toEqual(lostEvent);
});

// A machine that sleeps moves its clock on, but not its timers.
test('a login that expired while the machine slept ends the stream at the next event', async () => {
  useFakeClock();
  const { events, openStream, tellPages } = openWithOneReply();
  const { stream, finished } = await openStream(eventsPath, 600);
  await settle();
  vi.setSystemTime(Date.now() + 600_000);
  events.push({ number: 2, kind: 'text', payload: { text: 'two' } });
  tellPages();
  await finished;
  expect(numbers(parseEvents(stream.body ?? ''))).toEqual([1]);
});

test('a login that expired while the machine slept ends the stream at the next comment', async () => {
  useFakeClock();
  const { openStream } = openWithOneReply();
  const { stream, finished } = await openStream(eventsPath, 600);
  await settle();
  vi.setSystemTime(Date.now() + 600_000);
  vi.advanceTimersByTime(15_000);
  await finished;
  expect(stream.body).not.toContain(': waiting');
});

test('a stream whose events cannot be read ends without the reason', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { events, listeners, openStream } = openWithOneReply();
  const { stream, finished } = await openStream(eventsPath, 3600);
  await settle();
  events.filter = () => {
    throw new Error('invented-key-1234');
  };
  for (const listener of listeners) listener();
  await finished;
  expect(numbers(parseEvents(stream.body ?? ''))).toEqual([1]);
  expect(log).toHaveBeenCalled();
  const everything = [stream.body, ...log.mock.calls.flat()].map(String).join(' ');
  expect(everything).not.toContain('invented-key-1234');
  expect(listeners.size).toBe(0);
});

databaseTest('no answer of the routes is kept or read as another type', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { app } = open();
  const chatId = await createChat(app);
  const replyId = await send(app, chatId);
  await untilFinished(replyId);
  const answers = [
    [200, await app.inject('/api/chats')],
    [200, await app.inject(`/api/chats/${chatId}`)],
    [200, await app.inject(`/api/replies/${replyId}/events`)],
    [201, await post(app, '/api/chats')],
    [202, await post(app, `/api/chats/${chatId}/messages`, { text: 'Again', sendId: 'send-2' })],
    [400, await app.inject('/api/chats/x')],
    [403, await app.inject({ method: 'POST', url: '/api/chats' })],
    [404, await app.inject('/api/chats/999')],
    [409, await post(app, `/api/replies/${replyId}/stop`)],
  ] as const;
  store.listChats = async () => {
    throw new Error('The database is gone');
  };
  for (const [status, answer] of [...answers, [500, await app.inject('/api/chats')] as const]) {
    expect(answer.statusCode).toBe(status);
    expect(answer.headers).toMatchObject({
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
  }
});

test('a login refused on the routes is not kept either', async () => {
  const app = buildApp(access, keys);
  addChatRoutes(app, {
    store: {} as Store,
    replies: { stopAll: async () => {} } as Replies,
    credit: enoughCredit,
    explanations: noExplanations,
    sessionFiles: noSessionFiles,
    whyAgentCannotSend: () => undefined,
  });
  apps.push(app);
  const answer = await app.inject('/api/chats');
  expect(answer.statusCode).toBe(401);
  expect(answer.headers).toMatchObject({
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
});

databaseTest('a message is asked of the model and effort it names', async () => {
  const model = createScriptedModel();
  const { app } = open(model);
  const chatId = await createChat(app);
  const path = `/api/chats/${chatId}/messages`;
  const choices = [
    [
      { model: 'opus', effort: 'xhigh' },
      { model: 'opus', effort: 'xhigh' },
    ],
    [{ model: 'haiku' }, { model: 'haiku', effort: 'medium' }],
    // A choice holds for its own message only.
    [{}, { model: 'sonnet', effort: 'medium' }],
  ];
  for (const [named, used] of choices) {
    const answer = await post(app, path, { text: 'Hello', sendId: randomUUID(), ...named });
    expect(answer.statusCode).toBe(202);
    const { replyId } = answer.json();
    await untilFinished(replyId);
    expect(await store.readReply(replyId)).toMatchObject({ status: 'done' });
    expect(model.calls.at(-1)).toMatchObject(used as object);
    const { messages } = (await app.inject(`/api/chats/${chatId}`)).json();
    expect(messages.at(-1)).toMatchObject({ id: replyId, ...used });
  }
});

databaseTest('a model or effort that is not offered is refused and nothing is stored', async () => {
  const model = createScriptedModel();
  const { app } = open(model);
  const chatId = await createChat(app);
  const path = `/api/chats/${chatId}/messages`;
  for (const named of [
    { model: 'claude-sonnet-5-6' },
    { model: '' },
    { model: null },
    { effort: 'huge' },
    { effort: 3 },
  ]) {
    const answer = await post(app, path, { text: 'Hello', sendId: 'send-1', ...named });
    expect(answer.statusCode).toBe(400);
    expect(answer.json().error).toContain('sonnet');
  }
  expect((await app.inject(`/api/chats/${chatId}`)).json()).toEqual({ messages: [] });
  expect(model.calls).toHaveLength(0);
});

databaseTest('a repeat that names another model gives the first reply again', async () => {
  const model = createScriptedModel();
  const { app } = open(model);
  const chatId = await createChat(app);
  const path = `/api/chats/${chatId}/messages`;
  const message = { text: 'Hello', sendId: 'send-1' };
  const first = await post(app, path, { ...message, model: 'opus', effort: 'high' });
  const { replyId } = first.json();
  await untilFinished(replyId);
  const again = await post(app, path, { ...message, model: 'haiku', effort: 'low' });
  expect(again.statusCode).toBe(202);
  expect(again.json()).toEqual({ replyId });
  expect(model.calls).toHaveLength(1);
  const { messages } = (await app.inject(`/api/chats/${chatId}`)).json();
  expect(messages.at(-1)).toMatchObject({ id: replyId, model: 'opus', effort: 'high' });
});

databaseTest('a cleared chat goes on without what came before', async () => {
  const model = createScriptedModel();
  const { app } = open(model);
  const chatId = await createChat(app);
  await untilFinished(await send(app, chatId, 'My cat is called Pepper'));
  const cleared = await post(app, `/api/chats/${chatId}/clear`);
  expect(cleared.statusCode).toBe(204);
  await untilFinished(await send(app, chatId, 'Who is Pepper?'));
  expect(model.calls.at(-1)).toMatchObject({ text: 'Who is Pepper?', sessionId: undefined });
  const { messages } = (await app.inject(`/api/chats/${chatId}`)).json();
  expect(messages.map(({ role }: { role: string }) => role)).toEqual([
    'user',
    'assistant',
    'clear',
    'user',
    'assistant',
  ]);
});

databaseTest('clearing an unknown chat or one with a reply running is refused', async () => {
  const { app } = open(endlessModel());
  const chatId = await createChat(app);
  await send(app, chatId);
  const busy = await post(app, `/api/chats/${chatId}/clear`);
  expect(busy.statusCode).toBe(409);
  expect(busy.json()).toEqual({ error: 'This chat already has a reply running' });
  expect((await post(app, '/api/chats/999/clear')).statusCode).toBe(404);
  expect((await post(app, '/api/chats/x/clear')).statusCode).toBe(400);
});

databaseTest('a compaction is answered as a reply and shows as a step', async () => {
  const { app } = open(createScriptedModel({ usage: SCRIPTED_USAGE }));
  const chatId = await createChat(app);
  const path = `/api/chats/${chatId}/compact`;
  const refused = await post(app, path);
  expect(refused.statusCode).toBe(409);
  expect(refused.json()).toEqual({ error: 'This chat has nothing to compact' });

  await untilFinished(await send(app, chatId));
  const answer = await post(app, path);
  expect(answer.statusCode).toBe(202);
  const { replyId } = answer.json();
  await untilFinished(replyId);
  const { messages } = (await app.inject(`/api/chats/${chatId}`)).json();
  expect(messages).toHaveLength(3);
  expect(messages[2]).toMatchObject({
    id: replyId,
    role: 'assistant',
    text: '',
    status: 'done',
    costUsd: 0.01,
    usage: { inputTokens: 1_200, outputTokens: 300, cacheReadTokens: 9_000, cacheWriteTokens: 800 },
    contextUse: { tokens: 11_000, limitTokens: 200_000 },
    toolCalls: [{ name: 'compact', status: 'done', result: 'Compacted' }],
  });
  expect(JSON.parse(messages[2].toolCalls[0].inputText)).toEqual({
    trigger: 'manual',
    tokensBefore: 120_000,
    tokensAfter: 8_000,
  });
  expect((await post(app, path)).statusCode).toBe(409);
  expect((await post(app, '/api/chats/999/compact')).statusCode).toBe(404);
});

databaseTest('a clear or a compaction that lands late does nothing', async () => {
  const model = createScriptedModel({ usage: SCRIPTED_USAGE });
  const { app } = open(model);
  const chatId = await createChat(app);
  const path = `/api/chats/${chatId}`;
  const messagesOf = async () => (await app.inject(path)).json().messages;
  const late = { statusCode: 409, error: 'This chat has a newer message' };
  const answerTo = async (act: string, lastMessageId: string) => {
    const answer = await post(app, `${path}/${act}`, { lastMessageId });
    return { statusCode: answer.statusCode, error: answer.json().error };
  };

  const firstReplyId = await send(app, chatId);
  await untilFinished(firstReplyId);
  const compaction = await post(app, `${path}/compact`, { lastMessageId: firstReplyId });
  expect(compaction.statusCode).toBe(202);
  await untilFinished(compaction.json().replyId);
  // After this reply only its last message tells the late request from a new one.
  const secondReplyId = await send(app, chatId);
  await untilFinished(secondReplyId);
  const callCount = model.calls.length;
  let messages = await messagesOf();
  for (const act of ['compact', 'clear']) expect(await answerTo(act, firstReplyId)).toEqual(late);
  expect(await messagesOf()).toEqual(messages);
  expect(model.calls).toHaveLength(callCount);

  expect((await post(app, `${path}/clear`, { lastMessageId: secondReplyId })).statusCode).toBe(204);
  expect(await answerTo('clear', secondReplyId)).toEqual(late);
  await untilFinished(await send(app, chatId));
  messages = await messagesOf();
  expect(await answerTo('clear', secondReplyId)).toEqual(late);
  expect(await messagesOf()).toEqual(messages);
  // The session that began after the clear goes on.
  await untilFinished(await send(app, chatId, 'And now?'));
  expect(model.calls.at(-1)?.sessionId).toBeDefined();
});

test.each(['clear', 'compact'])('%s takes only a message id beside the chat', async (act) => {
  const { app } = open(createScriptedModel());
  for (const body of [{ lastMessageId: 'x' }, { lastMessageId: 7 }, { more: '7' }, []]) {
    expect((await post(app, `/api/chats/1/${act}`, body)).statusCode).toBe(400);
  }
});

test('the page can ask whether the nightly backup is late', async () => {
  const read = async (lastBackupPath?: string) => {
    const { app } = open(undefined, undefined, undefined, { lastBackupPath });
    return (await app.inject('/api/last-backup')).json();
  };
  expect(await read()).toEqual({ isLate: false, lastGoodAt: null });
  expect(await read('/nowhere/last-good')).toEqual({ isLate: true, lastGoodAt: null });
});

test('a compaction is refused while the agent cannot send', async () => {
  const { app } = open(createScriptedModel(), () => 'There is no key yet');
  const answer = await post(app, '/api/chats/1/compact');
  expect(answer.statusCode).toBe(503);
  expect(answer.json()).toEqual({ error: 'There is no key yet' });
});

databaseTest('the credit counts every reply, and paid calls stop when it is used up', async () => {
  const model = createScriptedModel({ usage: SCRIPTED_USAGE });
  const credit = createCredit(store, { sizeUsd: 0.02, cycleDay: 1 });
  const { app } = open(model, () => undefined, credit);
  const chatId = await createChat(app);
  const read = async () => (await app.inject('/api/credit')).json();
  expect(await read()).toEqual({
    usedUsd: 0,
    sizeUsd: 0.02,
    cycleStart: expect.stringMatching(/-01T00:00:00.000Z$/),
    cycleEnd: expect.stringMatching(/-01T00:00:00.000Z$/),
  });
  await untilFinished(await send(app, chatId));
  expect((await read()).usedUsd).toBe(0.01);
  const path = `/api/chats/${chatId}`;
  const last = { text: 'Hello', sendId: 'send-1' };
  const { replyId } = (await post(app, `${path}/messages`, last)).json();
  await untilFinished(replyId);
  expect((await read()).usedUsd).toBe(0.02);

  // The page got no answer and sends the last message again.
  const repeat = await post(app, `${path}/messages`, last);
  expect([repeat.statusCode, repeat.json()]).toEqual([202, { replyId }]);
  const message = { text: 'Hello', sendId: 'send-2' };
  for (const refused of [
    await post(app, `${path}/messages`, message),
    await post(app, `${path}/compact`),
  ]) {
    expect(refused.statusCode).toBe(402);
    expect(refused.json().error).toContain('credit of $0.02 is used up');
  }
  expect(model.calls).toHaveLength(2);
  expect((await app.inject(path)).json().messages).toHaveLength(4);
  expect((await post(app, `${path}/clear`)).statusCode).toBe(204);
});

databaseTest('a lost end is saved by the next message, though the credit is used up', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const model = createScriptedModel({ usage: SCRIPTED_USAGE });
  let usedUp: string | undefined;
  const credit = { ...enoughCredit, whyUsedUp: async () => usedUp };
  const { app } = open(model, () => undefined, credit);
  const chatId = await createChat(app);
  const finishReply = store.finishReply;
  const failingSave = vi.fn(async () => Promise.reject(new Error('The database is gone')));
  store.finishReply = failingSave;
  const replyId = await send(app, chatId);
  await vi.waitFor(() => expect(failingSave).toHaveBeenCalledTimes(2));
  await vi.waitFor(async () => expect(await stop(app, replyId)).toBe(409));
  store.finishReply = finishReply;

  usedUp = 'Used up';
  const refused = await post(app, `/api/chats/${chatId}/messages`, {
    text: 'Hi',
    sendId: 'send-2',
  });
  expect([refused.statusCode, refused.json()]).toEqual([402, { error: 'Used up' }]);
  expect(await store.readReply(replyId)).toMatchObject({ status: 'done' });
  expect((await app.inject(`/api/chats/${chatId}`)).json().messages).toHaveLength(2);
});

async function stop(app: FastifyInstance, replyId: string): Promise<number> {
  return (await post(app, `/api/replies/${replyId}/stop`)).statusCode;
}

function upload(
  app: FastifyInstance,
  payload?: Buffer | string,
  headers: Record<string, string> = {},
) {
  return app.inject({
    method: 'POST',
    url: '/api/files',
    headers: { origin, 'content-type': 'application/octet-stream', ...headers },
    payload,
  });
}

async function countFiles(): Promise<number> {
  return (await pool.query('select count(*)::int as count from files')).rows[0].count;
}

const fileHeaders = {
  'x-content-type-options': 'nosniff',
  'content-disposition': 'attachment',
  'content-security-policy': "default-src 'none'; sandbox",
  'cross-origin-resource-policy': 'same-origin',
  'cache-control': 'no-store',
};

databaseTest('a file of exactly the limit is stored and reads back', async () => {
  const { app } = open(createScriptedModel(), () => 'There is no key yet');
  // Only the file routes take bytes as a body.
  expect(app.hasContentTypeParser('application/octet-stream')).toBe(false);
  const bytes = Buffer.alloc(FILE_BYTES_LIMIT, 0xff);
  bytes.write('%PDF-1.7\n');
  const saved = await upload(app, bytes);
  expect(saved.statusCode).toBe(201);
  const { id } = saved.json();
  expect(saved.json()).toEqual({
    id: expect.stringMatching(/^\d+$/),
    mediaType: 'application/pdf',
    sizeBytes: FILE_BYTES_LIMIT,
  });

  for (const givenId of [id, `00${id}`]) {
    const read = await app.inject(`/api/files/${givenId}`);
    expect(read.statusCode).toBe(200);
    expect(read.headers).toMatchObject({ ...fileHeaders, 'content-type': 'application/pdf' });
    // A failed `toEqual` would print both files.
    expect(read.rawPayload.equals(bytes)).toBe(true);
  }
});

databaseTest('a refused file is answered with the reason and not stored', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { app } = open();
  const refusals = [
    [Buffer.alloc(0), 400, 'An empty file cannot be sent'],
    [Buffer.from('%PDF-1.7 /Encrypt'), 415, 'A PDF with a password cannot be read'],
    [Buffer.alloc(400_001, 'a'), 413, 'A text file may be at most 400,000 bytes'],
    [Buffer.alloc(FILE_BYTES_LIMIT + 1, 'a'), 413, 'A file may be at most 7 MiB'],
  ] as const;
  for (const [bytes, status, error] of refusals) {
    const refused = await upload(app, bytes);
    expect([refused.statusCode, refused.json()]).toEqual([status, { error }]);
  }
  expect(await countFiles()).toBe(0);
  expect(log).not.toHaveBeenCalled();
});

databaseTest('a body that is not sent as a file is refused', async () => {
  const { app } = open();
  const inject = { method: 'POST', url: '/api/files' } as const;
  const responses = [
    await upload(app, 'Leeks', { 'content-type': 'text/plain' }),
    await upload(app, '{"text":"Leeks"}', { 'content-type': 'application/json' }),
    await upload(app, '{"text":', { 'content-type': 'application/json' }),
    await upload(app, 'Leeks', { 'content-type': 'image/png' }),
    await app.inject({ ...inject, headers: { origin }, payload: Buffer.from('Leeks') }),
    await app.inject({ ...inject, headers: { origin } }),
  ];
  for (const response of responses) {
    expect(response.statusCode).toBe(415);
    expect(response.json()).toEqual({
      error:
        'A file is sent as the body of the request, with Content-Type: application/octet-stream',
    });
  }
  expect(await countFiles()).toBe(0);
});

databaseTest('only the file routes take bytes', async () => {
  const { app } = open();
  const headers = { origin, 'content-type': 'application/octet-stream' };
  const payload = Buffer.from('{}');
  const response = await app.inject({ method: 'POST', url: '/api/chats', headers, payload });
  expect(response.statusCode).toBe(415);
  expect((await app.inject('/api/chats')).json()).toEqual({ chats: [] });
});

databaseTest('a file with markup and a script is served as plain text to save', async () => {
  const { app } = open();
  for (const markup of [
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    '<!doctype html><html><script>alert(1)</script></html>',
  ]) {
    const saved = await upload(app, markup);
    expect(saved.json()).toMatchObject({ mediaType: 'text/plain' });
    const read = await app.inject(`/api/files/${saved.json().id}`);
    expect(read.statusCode).toBe(200);
    expect(read.headers).toMatchObject({
      ...fileHeaders,
      'content-type': 'text/plain; charset=utf-8',
    });
    expect(read.body).toBe(markup);
  }
});

databaseTest('an unknown or malformed file id is refused', async () => {
  const { app } = open();
  const unknown = await app.inject('/api/files/999');
  expect(unknown.statusCode).toBe(404);
  expect(unknown.json()).toEqual({ error: 'This file does not exist' });
  const malformed = await app.inject('/api/files/1a');
  expect(malformed.statusCode).toBe(400);
  expect(malformed.json()).toEqual({ error: 'An id must be a number of 1 to 18 digits' });
});

databaseTest('files need the page as origin and a valid login', async () => {
  const { app } = open();
  const otherSite = await upload(app, 'Leeks', { origin: 'https://other.example.com' });
  expect(otherSite.statusCode).toBe(403);

  const loginApp = buildApp(access, keys);
  addChatRoutes(loginApp, {
    store,
    replies: createReplies({ store, model: createScriptedModel() }),
    credit: enoughCredit,
    explanations: noExplanations,
    sessionFiles: noSessionFiles,
    whyAgentCannotSend: () => undefined,
  });
  apps.push(loginApp);
  const id = await store.saveFile(
    { mediaType: 'text/plain', bytes: Buffer.from('Leeks') },
    new Date(),
  );
  const expired = await tokenThatExpires(Math.floor(Date.now() / 1000) - 3600);
  const withoutLogin: Record<string, string>[] = [{}, { 'cf-access-jwt-assertion': expired }];
  for (const headers of withoutLogin) {
    const uploaded = await upload(loginApp, 'Leeks', { origin: access.publicOrigin, ...headers });
    expect(uploaded.statusCode).toBe(401);
    const read = await loginApp.inject({ url: `/api/files/${id}`, headers });
    expect(read.statusCode).toBe(401);
  }
  expect(await countFiles()).toBe(1);
});

databaseTest('a failed upload logs nothing of the file', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { app } = open();
  store.saveFile = async ({ mediaType, bytes }) => {
    throw new Error(`Could not save leeks.txt, ${mediaType}: ${bytes}`);
  };
  const failed = await upload(app, 'Invented secret');
  expect(failed.statusCode).toBe(500);
  expect(failed.json()).toEqual({ error: 'Something went wrong on the server' });
  expect(log.mock.calls).toEqual([['A chat request failed (Error)']]);
});

async function uploadedId(app: FastifyInstance, bytes: Buffer | string): Promise<string> {
  const saved = await upload(app, bytes);
  expect(saved.statusCode).toBe(201);
  return saved.json().id;
}

databaseTest('files reach the model with their message and stay readable', async () => {
  const model = createScriptedModel();
  const { app } = open(model);
  const chatId = await createChat(app);
  const path = `/api/chats/${chatId}`;
  const pdf = '%PDF-1.7\nLeeks';
  const pdfId = await uploadedId(app, pdf);
  const textId = await uploadedId(app, 'Leeks and potatoes');
  // The longest name there may be, counted in characters.
  const longName = '\u{1F96C}'.repeat(255);
  const sent = await post(app, `${path}/messages`, {
    text: 'What is in these?',
    sendId: 'send-1',
    files: [
      { id: `00${textId}`, name: longName },
      { id: pdfId, name: 'leeks.pdf' },
    ],
  });
  expect(sent.statusCode).toBe(202);
  await untilFinished(sent.json().replyId);
  expect(model.calls).toHaveLength(1);
  expect(model.calls[0]).toMatchObject({ text: 'What is in these?' });
  expect(model.calls[0]?.files).toEqual([
    { name: 'leeks.pdf', mediaType: 'application/pdf', bytes: Buffer.from(pdf) },
    { name: longName, mediaType: 'text/plain', bytes: Buffer.from('Leeks and potatoes') },
  ]);

  expect((await post(app, `${path}/clear`)).statusCode).toBe(204);
  for (const reader of [app, open().app]) {
    const { messages } = (await reader.inject(path)).json();
    expect(messages[0]).toMatchObject({ role: 'user', text: 'What is in these?' });
    expect(messages[0].files).toEqual([
      { id: pdfId, name: 'leeks.pdf', mediaType: 'application/pdf', sizeBytes: 14 },
      { id: textId, name: longName, mediaType: 'text/plain', sizeBytes: 18 },
    ]);
    expect((await reader.inject(`/api/files/${pdfId}`)).body).toBe(pdf);
    expect((await reader.inject(`/api/files/${textId}`)).body).toBe('Leeks and potatoes');
  }
});

databaseTest('a message can be files alone', async () => {
  const model = createScriptedModel();
  const { app } = open(model);
  const chatId = await createChat(app);
  const files = [];
  for (const name of ['1.txt', '2.txt', '3.txt', '4.txt', '5.txt']) {
    files.push({ id: await uploadedId(app, name), name });
  }
  const message = { text: '', sendId: 'send-1', files };
  const sent = await post(app, `/api/chats/${chatId}/messages`, message);
  expect(sent.statusCode).toBe(202);
  await untilFinished(sent.json().replyId);
  expect(model.calls[0]?.text).toBe('');
  expect(model.calls[0]?.files).toHaveLength(5);
  const { messages } = (await app.inject(`/api/chats/${chatId}`)).json();
  expect(messages[0]).toMatchObject({ role: 'user', text: '', files });
});

databaseTest('the chat list says which chats began with files alone', async () => {
  const { app } = open();
  const withFile = await createChat(app);
  const files = [{ id: await uploadedId(app, 'Beans'), name: 'list.txt' }];
  const message = { text: '', sendId: 'send-1', files };
  const sent = await post(app, `/api/chats/${withFile}/messages`, message);
  await untilFinished(sent.json().replyId);
  const withWords = await createChat(app);
  await untilFinished(await send(app, withWords));

  expect((await app.inject('/api/chats')).json().chats).toMatchObject([
    { id: withWords, firstWords: 'Hello', beganWithFilesAlone: false },
    { id: withFile, firstWords: '', beganWithFilesAlone: true },
  ]);
});

databaseTest(
  'a repeated send with files gives the first reply, other files are refused',
  async () => {
    const model = createScriptedModel();
    const { app } = open(model);
    const chatId = await createChat(app);
    const file = { id: await uploadedId(app, 'Leeks'), name: 'leeks.txt' };
    const otherFile = { id: await uploadedId(app, 'Leeks'), name: 'leeks.txt' };
    const sendFiles = (files: object[]) =>
      post(app, `/api/chats/${chatId}/messages`, { text: 'Hello', sendId: 'send-1', files });
    const first = await sendFiles([file]);
    const { replyId } = first.json();
    await untilFinished(replyId);

    const repeated = await sendFiles([file]);
    expect([repeated.statusCode, repeated.json()]).toEqual([202, { replyId }]);
    const refused = await sendFiles([otherFile]);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: 'This sendId was already used for another message' });
    expect(await store.readChat(chatId)).toHaveLength(2);
    expect(model.calls).toHaveLength(1);
  },
);

databaseTest('a message with an unknown file or too much text in files is refused', async () => {
  const model = createScriptedModel();
  const { app } = open(model);
  const chatId = await createChat(app);
  const overHalfLimitBytes = Buffer.alloc(200_001, 'a');
  const large = [
    { id: await uploadedId(app, overHalfLimitBytes), name: 'one.txt' },
    { id: await uploadedId(app, overHalfLimitBytes), name: 'two.txt' },
  ];
  const refusals = [
    [
      [{ id: '999', name: 'leeks.txt' }],
      409,
      'A file of this message does not exist or already belongs to a message',
    ],
    [large, 413, 'The text files of one message may be at most 400,000 bytes together'],
  ] as const;
  for (const [files, status, error] of refusals) {
    const message = { text: 'Hello', sendId: 'send-1', files };
    const refused = await post(app, `/api/chats/${chatId}/messages`, message);
    expect([refused.statusCode, refused.json()]).toEqual([status, { error }]);
  }
  expect(await store.readChat(chatId)).toEqual([]);
  expect(model.calls).toHaveLength(0);
});

function change(app: FastifyInstance, method: 'PUT' | 'DELETE', path: string, payload?: object) {
  return app.inject({ method, url: path, headers: { origin }, payload });
}

function scriptedAnswer(answer: string) {
  const calls: ModelCall[] = [];
  const model: Model = {
    async *reply(call) {
      calls.push(call);
      yield answer;
      return { status: 'done' };
    },
  };
  return { ...model, calls };
}

async function startStoredReply(chatId: string): Promise<string> {
  const message = { chatId, text: 'Tidy up', sendId: randomUUID() };
  return (await store.startReply({ ...message, model: 'opus', effort: 'low' })).replyId;
}

/** A reply that has ended and left one command waiting. */
async function addWaiting(
  chatId: string,
  command: string,
  kind: { isSudo?: boolean; protectedService?: string } = {},
): Promise<string> {
  const { isSudo = false, protectedService = null } = kind;
  const replyId = await startStoredReply(chatId);
  const added = await store.addWaitingCommand({
    chatId,
    replyId,
    callId: 'call-1',
    input: { command, description: 'Tidy up' },
    command,
    isSudo,
    protectedService,
    waitsBecause: 'delete',
    isCodeNoted: false,
  });
  if ('refused' in added) throw new Error(added.refused);
  await store.finishReply({ replyId, status: 'done' });
  return added.commandId;
}

function decide(app: FastifyInstance, commandId: string, payload?: object | string) {
  return post(app, `/api/commands/${commandId}/decision`, payload);
}

async function readCommands(chatId: string) {
  const messages = (await store.readChat(chatId)) ?? [];
  return messages.flatMap((message) => message.commands);
}

const explainable = "echo 'done' # it is harmless";

databaseTest('a command and a step with its text share one explanation', async () => {
  const model = scriptedAnswer('It prints a word.');
  const { app } = open(model);
  const chatId = await createChat(app);
  const commandId = await addWaiting(chatId, explainable);
  const replyId = await startStoredReply(chatId);
  const step = { replyId, name: 'Bash', textPosition: 0, input: { command: explainable } };
  const { toolCallId } = await store.startToolCall(step);

  const first = await post(app, `/api/commands/00${commandId}/explanation`);
  expect([first.statusCode, first.json()]).toEqual([200, { explanation: 'It prints a word.' }]);
  const second = await post(app, `/api/tool-calls/00${toolCallId}/explanation`);
  expect([second.statusCode, second.json()]).toEqual([200, { explanation: 'It prints a word.' }]);
  expect(model.calls).toHaveLength(1);
  expect((await readCommands(chatId))[0]?.explanation).toBe('It prints a word.');
});

databaseTest('what cannot be explained', async () => {
  const model = scriptedAnswer('It prints a word.');
  const { app } = open(model);
  const chatId = await createChat(app);
  await addWaiting(chatId, explainable);
  const replyId = await startStoredReply(chatId);
  async function stepWith(name: string, input: unknown) {
    const step = { replyId, name, textPosition: 0, input };
    return `/api/tool-calls/${(await store.startToolCall(step)).toolCallId}/explanation`;
  }

  const refusals: [string, number, string][] = [
    ['/api/commands/99/explanation', 404, 'This command does not exist'],
    ['/api/tool-calls/99/explanation', 404, 'This step does not exist'],
  ];
  const noCommand = 'This step has no command to explain';
  refusals.push([await stepWith('Read', { command: 'ls' }), 409, noCommand]);
  refusals.push([await stepWith('Bash', { command: 7 }), 409, noCommand]);
  refusals.push([await stepWith('Bash', { command: ' ' }), 409, noCommand]);
  refusals.push([await stepWith('Bash', null), 409, noCommand]);
  const tooLong = { command: 'a'.repeat(10_001) };
  refusals.push([await stepWith('Bash', tooLong), 409, 'This command is too long to explain']);
  for (const [path, status, error] of refusals) {
    const response = await post(app, path);
    expect([path, response.statusCode, response.json()]).toEqual([path, status, { error }]);
  }
  expect(model.calls).toEqual([]);
});

databaseTest('an explanation that does not come says why', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const model = scriptedAnswer(' ');
  let unavailable: string | undefined = 'There is no key yet';
  let usedUp: string | undefined;
  const credit = { ...enoughCredit, whyUsedUp: async () => usedUp };
  const { app } = open(model, () => unavailable, credit);
  const commandId = await addWaiting(await createChat(app), explainable);
  async function ask(body?: object) {
    const response = await post(app, `/api/commands/${commandId}/explanation`, body);
    return [response.statusCode, response.json().error];
  }
  expect(await ask()).toEqual([503, 'There is no key yet']);
  unavailable = undefined;
  usedUp = 'Used up';
  expect(await ask()).toEqual([402, 'Used up']);
  usedUp = undefined;
  expect(model.calls).toEqual([]);
  expect(await ask({ skipIfFailed: true })).toEqual([502, 'This command was not explained']);
  expect(await ask({ skipIfFailed: true })).toEqual([502, 'This command was not explained']);
  const input = { command: explainable };
  const replyId = await startStoredReply(await createChat(app));
  const step = { replyId, name: 'Bash', textPosition: 0, input };
  const stepPath = `/api/tool-calls/${(await store.startToolCall(step)).toolCallId}/explanation`;
  expect((await post(app, stepPath, { skipIfFailed: true })).statusCode).toBe(502);
  expect(model.calls).toHaveLength(1);
  expect(log).toHaveBeenCalledOnce();
  expect((await ask({ skipIfFailed: 1 }))[0]).toBe(400);
  expect((await ask({ again: true }))[0]).toBe(400);
  expect(await ask()).toEqual([502, 'This command was not explained']);
  expect(model.calls).toHaveLength(2);
  log.mockRestore();
});

databaseTest('deciding a command', async () => {
  const model = createScriptedModel();
  const { app } = open(model);
  const chatId = await createChat(app);
  const allowedId = await addWaiting(chatId, 'rm old.txt');
  const deniedId = await addWaiting(chatId, 'rm new.txt');

  const denied = await decide(app, deniedId, { decision: 'deny' });
  expect([denied.statusCode, denied.body]).toEqual([204, '']);
  expect(model.calls).toHaveLength(0);

  const allowed = await decide(app, `00${allowedId}`, { decision: 'allow' });
  expect(allowed.statusCode).toBe(202);
  const { replyId } = allowed.json();
  expect(allowed.json()).toEqual({ replyId: expect.stringMatching(/^\d+$/) });
  await untilFinished(replyId);
  expect(model.calls).toHaveLength(1);
  expect(model.calls[0]).toMatchObject({ model: 'opus', effort: 'low' });
  expect((await store.readChat(chatId))?.at(-1)).toMatchObject({ id: replyId, status: 'done' });
  expect(await readCommands(chatId)).toMatchObject([
    { id: allowedId, status: 'allowed', decidedAt: expect.any(Date) },
    { id: deniedId, status: 'denied', decidedAt: expect.any(Date) },
  ]);
  expect(await store.listAlwaysAllowedCommands()).toEqual([]);
});

databaseTest('always allow from the page', async () => {
  const { app } = open();
  const chatId = await createChat(app);
  const path = '/api/always-allowed-commands';
  const onceId = await addWaiting(chatId, 'rm once.txt');
  const once = await decide(app, onceId, { decision: 'allow', alwaysAllow: false });
  await untilFinished(once.json().replyId);
  expect((await app.inject(path)).json()).toEqual({ alwaysAllowedCommands: [] });

  const alwaysId = await addWaiting(chatId, 'rm old.txt');
  const always = await decide(app, alwaysId, { decision: 'allow', alwaysAllow: true });
  expect(always.statusCode).toBe(202);
  await untilFinished(always.json().replyId);
  const listed = await app.inject(path);
  expect(listed.statusCode).toBe(200);
  expect(listed.json()).toEqual({
    alwaysAllowedCommands: [{ id: '1', command: 'rm old.txt', createdAt: expect.any(String) }],
  });

  const badId = await change(app, 'DELETE', `${path}/one`);
  expect([badId.statusCode, badId.json()]).toEqual([
    400,
    { error: 'An id must be a number of 1 to 18 digits' },
  ]);
  const removed = await change(app, 'DELETE', `${path}/1`);
  expect([removed.statusCode, removed.body]).toEqual([204, '']);
  expect((await app.inject(path)).json()).toEqual({ alwaysAllowedCommands: [] });
  const gone = await change(app, 'DELETE', `${path}/1`);
  expect([gone.statusCode, gone.json()]).toEqual([
    404,
    { error: 'This always allowed command does not exist' },
  ]);
});

databaseTest('a decision that is refused', async () => {
  const model = createScriptedModel();
  let whyNotSent: string | undefined;
  let usedUp: string | undefined;
  const credit = { ...enoughCredit, whyUsedUp: async () => usedUp };
  const { app } = open(model, () => whyNotSent, credit);
  const chatId = await createChat(app);
  const ordinaryId = await addWaiting(chatId, 'rm old.txt');
  const sudoId = await addWaiting(chatId, 'sudo rm old.txt', { isSudo: true });
  const serviceId = await addWaiting(chatId, 'docker rm web', { protectedService: 'docker' });
  const before = await store.readChat(chatId);

  async function expectRefused(
    commandId: string,
    body: object | string | undefined,
    status: number,
    error: string,
  ) {
    const refused = await decide(app, commandId, body);
    expect([body, refused.statusCode, refused.json()]).toEqual([body, status, { error }]);
    expect(await store.readChat(chatId)).toEqual(before);
    expect(await store.listAlwaysAllowedCommands()).toEqual([]);
  }

  const allow = { decision: 'allow' };
  const allowAlways = { decision: 'allow', alwaysAllow: true };
  await expectRefused('1a', allow, 400, 'An id must be a number of 1 to 18 digits');
  const wrongBodies = [
    undefined,
    {},
    { decision: 'maybe' },
    { alwaysAllow: true },
    { decision: 'allow', alwaysAllow: 'true' },
    { decision: 'allow', other: 'value' },
    { decision: 'deny', alwaysAllow: true },
    { decision: 'deny', alwaysAllow: false },
  ];
  const notADecision =
    'A decision must be { decision, alwaysAllow? }: a decision of allow or deny, and an alwaysAllow of true or false, which only goes with allow';
  for (const body of wrongBodies) await expectRefused(ordinaryId, body, 400, notADecision);

  await expectRefused('999', allow, 404, 'This command does not exist');
  await expectRefused('999', { decision: 'deny' }, 404, 'This command does not exist');
  const noSudo = 'Gengar has no sudo helper yet, so this command cannot run';
  await expectRefused(sudoId, allow, 409, noSudo);
  await expectRefused(`00${sudoId}`, allow, 409, noSudo);
  await expectRefused(sudoId, allowAlways, 409, noSudo);
  const notAlways = 'A command that touches a protected service cannot always be allowed';
  await expectRefused(serviceId, allowAlways, 409, notAlways);

  usedUp = 'Used up';
  await expectRefused(ordinaryId, allow, 402, 'Used up');
  whyNotSent = 'There is no key yet';
  await expectRefused(ordinaryId, allow, 503, 'There is no key yet');
  expect(model.calls).toHaveLength(0);

  // Denying calls no model, so neither refusal holds for it.
  expect((await decide(app, serviceId, { decision: 'deny' })).statusCode).toBe(204);
  whyNotSent = undefined;
  usedUp = undefined;
  const decided = await store.readChat(chatId);
  for (const body of [allow, { decision: 'deny' }]) {
    const again = await decide(app, serviceId, body);
    expect([again.statusCode, again.json()]).toEqual([
      409,
      { error: 'This command no longer waits for a decision' },
    ]);
  }
  expect(await store.readChat(chatId)).toEqual(decided);
});

databaseTest('a stop still stops the reply when the store cannot be read', async () => {
  const { app } = open(endlessModel());
  const replyId = await send(app, await createChat(app));
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(store, 'readReply').mockRejectedValueOnce(new Error('The database is gone'));
  expect((await post(app, `/api/replies/${replyId}/stop`)).statusCode).toBe(204);
  expect(log.mock.calls).toEqual([['A reply was stopped though the store failed (Error)']]);
  expect((await store.readReply(replyId))?.status).toBe('stopped');
  // Nothing runs any more, so the failure of the read is the answer.
  vi.spyOn(store, 'readReply').mockRejectedValueOnce(new Error('The database is gone'));
  expect((await post(app, `/api/replies/${replyId}/stop`)).statusCode).toBe(500);
});

databaseTest('a command is not allowed while its chat has a reply running', async () => {
  const { app } = open(endlessModel());
  const chatId = await createChat(app);
  const commandId = await addWaiting(chatId, 'rm old.txt');
  await send(app, chatId);
  const busy = await decide(app, commandId, { decision: 'allow' });
  expect([busy.statusCode, busy.json()]).toEqual([
    409,
    { error: 'This chat already has a reply running' },
  ]);
  expect(await readCommands(chatId)).toMatchObject([{ status: 'waiting', decidedAt: null }]);
  expect((await decide(app, commandId, { decision: 'deny' })).statusCode).toBe(204);
});

databaseTest('a decision made twice at once counts once', async () => {
  const model = createScriptedModel();
  const { app } = open(model);
  const chatId = await createChat(app);
  const commandId = await addWaiting(chatId, 'rm old.txt');
  const allow = { decision: 'allow' };
  const answers = await Promise.all([decide(app, commandId, allow), decide(app, commandId, allow)]);
  expect(answers.map(({ statusCode }) => statusCode).sort()).toEqual([202, 409]);
  const refused = answers.find(({ statusCode }) => statusCode === 409);
  expect(refused?.json()).toEqual({ error: 'This command no longer waits for a decision' });
  const allowed = answers.find(({ statusCode }) => statusCode === 202);
  await untilFinished(allowed?.json().replyId);
  expect(model.calls).toHaveLength(1);
});

databaseTest('only the logged-in page decides', async () => {
  const app = buildApp(access, keys);
  addChatRoutes(app, {
    store,
    replies: createReplies({ store, model: createScriptedModel() }),
    credit: enoughCredit,
    explanations: noExplanations,
    sessionFiles: noSessionFiles,
    whyAgentCannotSend: () => undefined,
  });
  apps.push(app);
  const chatId = await store.createChat();
  const commandId = await addWaiting(chatId, 'rm old.txt');
  const alwaysId = await addWaiting(chatId, 'rm new.txt');
  const allowed = await store.allowCommand({
    commandId: alwaysId,
    chatId,
    alwaysAllow: true,
    now: new Date(),
  });
  await store.finishReply({ replyId: allowed.replyId, status: 'done' });
  const before = await store.readChat(chatId);

  const path = '/api/always-allowed-commands';
  const decision = {
    method: 'POST',
    url: `/api/commands/${commandId}/decision`,
    payload: { decision: 'allow' },
  } as const;
  const removal = { method: 'DELETE', url: `${path}/1` } as const;
  const now = Math.floor(Date.now() / 1000);
  const expired = await tokenThatExpires(now - 3600);
  const withoutLogin: Record<string, string>[] = [{}, { 'cf-access-jwt-assertion': expired }];
  for (const login of withoutLogin) {
    const headers = { origin: access.publicOrigin, ...login };
    expect((await app.inject({ ...decision, headers })).statusCode).toBe(401);
    expect((await app.inject({ ...removal, headers })).statusCode).toBe(401);
    expect((await app.inject({ url: path, headers })).statusCode).toBe(401);
  }
  const valid = { 'cf-access-jwt-assertion': await tokenThatExpires(now + 3600) };
  const otherPages: Record<string, string>[] = [{}, { origin: 'https://other.example.com' }];
  for (const otherPage of otherPages) {
    const headers = { ...valid, ...otherPage };
    expect((await app.inject({ ...decision, headers })).statusCode).toBe(403);
    expect((await app.inject({ ...removal, headers })).statusCode).toBe(403);
  }
  expect(await store.readChat(chatId)).toEqual(before);
  expect(await store.listAlwaysAllowedCommands()).toHaveLength(1);

  const headers = { ...valid, origin: access.publicOrigin };
  const decided = await app.inject({ ...decision, headers });
  expect(decided.statusCode).toBe(202);
  await untilFinished(decided.json().replyId);
});

databaseTest('from a waiting command to its run', async () => {
  const model = createScriptedModel();
  const { app } = open(model);
  const chatId = await createChat(app);
  const command = 'rm "old list.txt"';
  const commandId = await addWaiting(chatId, command);
  const waiting = (await app.inject(`/api/chats/${chatId}`)).json().messages[1].commands;
  expect(waiting).toMatchObject([{ id: commandId, command, status: 'waiting' }]);

  const { replyId } = (await decide(app, commandId, { decision: 'allow' })).json();
  await untilFinished(replyId);
  expect(model.calls[0]?.text).toContain(JSON.stringify(command));
  const use = { chatId, replyId, callId: 'call-2', input: { command }, now: new Date() };
  expect(await store.useApproval(use)).toBe(true);
  expect(await store.useApproval(use)).toBe(false);
  expect(await readCommands(chatId)).toMatchObject([{ id: commandId, status: 'used' }]);

  const deniedCommand = 'rm new.txt';
  const deniedId = await addWaiting(chatId, deniedCommand);
  expect((await decide(app, deniedId, { decision: 'deny' })).statusCode).toBe(204);
  const deniedUse = { ...use, input: { command: deniedCommand }, now: new Date() };
  expect(await store.useApproval(deniedUse)).toBe(false);
});

databaseTest('a chat is archived and put back', async () => {
  const { app } = open();
  const chatId = await createChat(app);
  expect((await post(app, `/api/chats/${chatId}/archive`)).statusCode).toBe(204);
  const archived = await app.inject('/api/chats');
  expect(archived.json().chats).toMatchObject([{ id: chatId, archivedAt: expect.any(String) }]);
  expect((await post(app, `/api/chats/${chatId}/unarchive`)).statusCode).toBe(204);
  const putBack = await app.inject('/api/chats');
  expect(putBack.json().chats).toMatchObject([{ id: chatId, archivedAt: null }]);
  expect((await post(app, '/api/chats/999/archive')).statusCode).toBe(404);
  expect((await post(app, '/api/chats/999/unarchive')).statusCode).toBe(404);
});

databaseTest('a chat is deleted while it replies, and its open stream ends', async () => {
  const { app } = open(endlessModel());
  const chatId = await createChat(app);
  const replyId = await send(app, chatId);
  const stream = app.inject(`/api/replies/${replyId}/events`);

  const deleted = await change(app, 'DELETE', `/api/chats/${chatId}`);
  expect(deleted.statusCode).toBe(204);
  await stream;
  expect((await app.inject(`/api/chats/${chatId}`)).statusCode).toBe(404);
  // Until the next start, because the agent may still be exiting.
  expect(await store.listLeftSessions()).toHaveLength(1);
  const again = await change(app, 'DELETE', `/api/chats/${chatId}`);
  expect(again.statusCode).toBe(404);
});

const OLDER_VERSIONS_NOTE =
  'An older version that is not listed is deleted with the memory that replaced it, and stays when that one is kept.';
const CHANGED = 'The memories of this chat have changed';

/** A chat with a message, and a reply that runs until something stops it. */
async function openRunningChat() {
  const model = endlessModel();
  const { app } = open(model);
  const chatId = await createChat(app);
  const replyId = await send(app, chatId);
  const isStopped = () => model.calls[0]?.signal.aborted;
  return { app, chatId, replyId, isStopped };
}

/** A memory with a source in each of these chats, which have a message already. */
async function memoryFrom(
  chatIds: string[],
  members: Parameters<typeof insertTestMemory>[1] = {},
): Promise<string> {
  const id = await insertTestMemory(pool, members);
  for (const chatId of chatIds) {
    await pool.query(
      `insert into memory_sources (memory_id, chat_id, session_id, message_id, added_at)
       select $1, $2, 'session-1', min(id), $3 from messages where chat_id = $2`,
      [id, chatId, new Date('2027-01-15T09:00:00Z')],
    );
  }
  return id;
}

async function storedMemoryIds(): Promise<string[]> {
  const { rows } = await pool.query('select id from memories order by id');
  return rows.map((row) => row.id);
}

function deleteChat(app: FastifyInstance, chatId: string, payload?: object) {
  return change(app, 'DELETE', `/api/chats/${chatId}`, payload);
}

databaseTest('the list of the memories that a delete would take', async () => {
  const { app, chatId } = await openRunningChat();
  const otherChatId = await createChat(app);
  await send(app, otherChatId);
  const catId = await memoryFrom([chatId], { text: 'Has a cat called Pepper', kind: 'person' });
  const teaId = await memoryFrom([chatId], { isPinned: true });
  const leeksId = await memoryFrom([chatId, otherChatId], { text: 'Grows leeks' });

  const listed = await app.inject(`/api/chats/${chatId}/memories`);
  expect(listed.statusCode).toBe(200);
  const createdAt = '2027-01-15T09:00:00.000Z';
  const current = { kind: 'preference', isPinned: false, isReplaced: false, createdAt };
  expect(listed.json()).toEqual({
    deleted: [
      { ...current, id: teaId, text: 'Prefers tea to coffee', isPinned: true },
      { ...current, id: catId, text: 'Has a cat called Pepper', kind: 'person' },
    ],
    staying: [
      { ...current, id: leeksId, text: 'Grows leeks', reason: 'It also came up in another chat.' },
    ],
    olderVersionsNote: OLDER_VERSIONS_NOTE,
  });

  const unknown = await app.inject('/api/chats/999/memories');
  expect(unknown.statusCode).toBe(404);
  expect(unknown.json()).toEqual({ error: 'This chat does not exist' });
  const malformed = await app.inject('/api/chats/1a/memories');
  expect(malformed.statusCode).toBe(400);
  expect(malformed.json()).toEqual({ error: 'An id must be a number of 1 to 18 digits' });
});

databaseTest('the list of a chat that is deleted while it is read is no empty list', async () => {
  const { app } = open();
  const { readChatMemories, readMemorySaves } = store;
  store.readChatMemories = async (id) => {
    await store.deleteChat(id);
    return readChatMemories(id);
  };
  store.readMemorySaves = async (id) => {
    await store.deleteChat(id);
    return readMemorySaves(id);
  };
  for (const list of ['memories', 'memory-saves']) {
    const chatId = await createChat(app);
    const listed = await app.inject(`/api/chats/${chatId}/${list}`);
    expect(listed.statusCode, list).toBe(404);
    expect(listed.json()).toEqual({ error: 'This chat does not exist' });
  }
});

databaseTest('the saves of a chat', async () => {
  const { app, chatId, replyId } = await openRunningChat();
  const memoryId = await memoryFrom([chatId], { text: 'Grows leeks' });
  const { rows } = await pool.query(
    `insert into memory_saves
       (chat_id, reply_id, memory_id, is_repeat, replaced_ids, pinned_replaced_ids, left_out,
        created_at)
     values ($1, $2, $3, true, '{}', '{}', '{kind}', now()) returning id`,
    [chatId, replyId, memoryId],
  );
  const listed = await app.inject(`/api/chats/0${chatId}/memory-saves`);
  expect(listed.statusCode).toBe(200);
  expect(listed.json()).toEqual({
    memorySaves: [
      {
        id: rows[0].id,
        replyId,
        toolCallId: null,
        memoryId,
        text: 'Grows leeks',
        isRepeat: true,
        leftOut: ['kind'],
        replaced: [],
        tookOverPin: false,
        state: 'current',
        replacedByText: null,
        canUndo: false,
        isPinned: false,
        isPinSuggested: false,
      },
    ],
  });
  const unknown = await app.inject('/api/chats/999/memory-saves');
  expect(unknown.statusCode).toBe(404);
  expect(unknown.json()).toEqual({ error: 'This chat does not exist' });
  expect((await app.inject('/api/chats/1a/memory-saves')).statusCode).toBe(400);
});

databaseTest('the look before a delete reads no messages', async () => {
  const { app } = open();
  const emptyChatId = await createChat(app);
  const fullChatId = await createChat(app);
  await pool.query(
    `with replies as (
       insert into messages (chat_id, role, text, status)
       select $1, 'assistant', 'Leeks', 'done' from generate_series(1, 500) returning id
     )
     insert into tool_calls (reply_id, name, input, text_position, status, result)
     select id, 'Read', '{}', 0, 'done', 'Leeks' from replies`,
    [fullChatId],
  );
  const query = vi.spyOn(Client.prototype, 'query');
  for (const list of ['memories', 'memory-saves']) {
    const statements = [];
    for (const chatId of [emptyChatId, fullChatId]) {
      query.mockClear();
      expect((await app.inject(`/api/chats/${chatId}/${list}`)).statusCode).toBe(200);
      statements.push(query.mock.calls.map(([statement]) => statementText(statement)));
    }
    const [forEmpty, forFull] = statements;
    expect(forFull).toEqual(forEmpty);
    expect(forFull).toHaveLength(2);
    expect(forFull?.join()).not.toMatch(/\bmessages\b/);
  }
});

/** The pool gives a statement to its connection as text or as an object with the text in it. */
function statementText(statement: unknown): string {
  return typeof statement === 'string' ? statement : (statement as { text: string }).text;
}

databaseTest('nothing to delete: what stays is listed, and an id is refused', async () => {
  const { app, chatId, isStopped } = await openRunningChat();
  const otherChatId = await createChat(app);
  await send(app, otherChatId);
  const id = await memoryFrom([chatId, otherChatId]);
  const listed = await app.inject(`/api/chats/${chatId}/memories`);
  expect(listed.json()).toMatchObject({
    deleted: [],
    staying: [{ id }],
    olderVersionsNote: OLDER_VERSIONS_NOTE,
  });

  const withAnId = await deleteChat(app, chatId, { deletedMemoryIds: [id], keptMemoryIds: [] });
  expect(withAnId.statusCode).toBe(409);
  expect(withAnId.json()).toEqual({ error: CHANGED, ...listed.json() });
  expect(isStopped()).toBe(false);
});

databaseTest('no body: a chat goes when no memory goes with it', async () => {
  const { app, chatId, isStopped } = await openRunningChat();
  const otherChatId = await createChat(app);
  await send(app, otherChatId);
  const id = await memoryFrom([chatId, otherChatId]);
  expect((await deleteChat(app, chatId)).statusCode).toBe(204);
  expect(isStopped()).toBe(true);
  expect(await storedMemoryIds()).toEqual([id]);
  const emptyChatId = await createChat(app);
  const emptyLists = { deletedMemoryIds: [], keptMemoryIds: [] };
  expect((await deleteChat(app, emptyChatId, emptyLists)).statusCode).toBe(204);
});

databaseTest('a replaced row that stays is listed as replaced', async () => {
  const { app, chatId } = await openRunningChat();
  const otherChatId = await createChat(app);
  await send(app, otherChatId);
  const newerId = await memoryFrom([otherChatId], { text: 'Lives in Pune' });
  const id = await memoryFrom([chatId, otherChatId], {
    text: 'Lives in Delhi',
    replacedAt: new Date('2027-01-20T09:00:00Z'),
    replacedBy: newerId,
  });
  const listed = await app.inject(`/api/chats/${chatId}/memories`);
  expect(listed.json()).toMatchObject({ deleted: [], staying: [{ id, isReplaced: true }] });
});

databaseTest('not confirmed: a chat with memories stays and its reply runs on', async () => {
  const { app, chatId, replyId, isStopped } = await openRunningChat();
  const ids = [await memoryFrom([chatId]), await memoryFrom([chatId], { text: 'Grows leeks' })];
  const refusal = {
    error:
      'This chat has 2 memories that would be deleted with it, and the request does not say which to keep',
  };
  const whileReplying = await deleteChat(app, chatId);
  expect(whileReplying.statusCode).toBe(428);
  expect(whileReplying.json()).toEqual(refusal);
  expect(isStopped()).toBe(false);
  expect((await store.readReply(replyId))?.status).toBe('running');

  expect(await stop(app, replyId)).toBe(204);
  const afterwards = await deleteChat(app, chatId);
  expect(afterwards.statusCode).toBe(428);
  expect(afterwards.json()).toEqual(refusal);
  expect(await storedMemoryIds()).toEqual(ids);
});

databaseTest('a memory pinned after the list was read is not deleted unseen', async () => {
  const { app, chatId, replyId, isStopped } = await openRunningChat();
  const id = await memoryFrom([chatId]);
  const lists = { deletedMemoryIds: [id], keptMemoryIds: [] };
  await pool.query('update memories set is_pinned = true where id = $1', [id]);
  const refused = await deleteChat(app, chatId, { ...lists, pinnedMemoryIds: [] });
  expect(refused.statusCode).toBe(409);
  expect(refused.json()).toMatchObject({ error: CHANGED, deleted: [{ id, isPinned: true }] });
  expect(isStopped()).toBe(false);
  expect(await stop(app, replyId)).toBe(204);
  expect(await storedMemoryIds()).toEqual([id]);

  const seen = await deleteChat(app, chatId, { ...lists, pinnedMemoryIds: [`0${id}`] });
  expect(seen.statusCode).toBe(204);
  expect(await storedMemoryIds()).toEqual([]);
});

databaseTest('the list changed: a missing or an unknown id is answered with the list', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { app, chatId, replyId, isStopped } = await openRunningChat();
  const teaId = await memoryFrom([chatId]);
  const leeksId = await memoryFrom([chatId], { text: 'Grows leeks' });
  const listed = (await app.inject(`/api/chats/${chatId}/memories`)).json();
  const wrongLists = [
    { deletedMemoryIds: [], keptMemoryIds: [] },
    { deletedMemoryIds: [teaId], keptMemoryIds: [] },
    { deletedMemoryIds: [teaId], keptMemoryIds: ['999'] },
    { deletedMemoryIds: [teaId, leeksId], keptMemoryIds: ['999'] },
  ];
  async function expectRefusals() {
    for (const lists of wrongLists) {
      const answer = await deleteChat(app, chatId, lists);
      expect(answer.statusCode, JSON.stringify(lists)).toBe(409);
      expect(answer.json()).toEqual({ error: CHANGED, ...listed });
    }
  }
  await expectRefusals();
  expect(isStopped()).toBe(false);
  // Without a running reply only the store refuses.
  expect(await stop(app, replyId)).toBe(204);
  await expectRefusals();
  expect(await storedMemoryIds()).toEqual([teaId, leeksId]);
  expect(log).not.toHaveBeenCalled();
});

databaseTest('an id twice is no decision', async () => {
  const { app, chatId, isStopped } = await openRunningChat();
  const teaId = await memoryFrom([chatId]);
  const leeksId = await memoryFrom([chatId], { text: 'Grows leeks' });
  for (const lists of [
    { deletedMemoryIds: [teaId], keptMemoryIds: [teaId] },
    { deletedMemoryIds: [teaId, leeksId], keptMemoryIds: [leeksId] },
    { deletedMemoryIds: [teaId, leeksId, `0${teaId}`], keptMemoryIds: [] },
  ]) {
    const answer = await deleteChat(app, chatId, lists);
    expect(answer.statusCode, JSON.stringify(lists)).toBe(409);
    expect(answer.json().error).toBe(CHANGED);
  }
  expect(isStopped()).toBe(false);
});

databaseTest('a confirmed delete stops the reply, takes the one and keeps the other', async () => {
  const { app, chatId, isStopped } = await openRunningChat();
  const teaId = await memoryFrom([chatId]);
  const leeksId = await memoryFrom([chatId], { text: 'Grows leeks' });
  const lists = { deletedMemoryIds: [`0${teaId}`], keptMemoryIds: [`0${leeksId}`] };
  const before = Date.now();
  expect((await deleteChat(app, chatId, lists)).statusCode).toBe(204);
  expect(isStopped()).toBe(true);
  expect(await storedMemoryIds()).toEqual([leeksId]);
  const { rows } = await pool.query('select memory_id, action, at from memory_events');
  expect(rows).toEqual([{ memory_id: leeksId, action: 'kept', at: expect.any(Date) }]);
  expect(rows[0].at.getTime()).toBeGreaterThanOrEqual(before);
  expect(rows[0].at.getTime()).toBeLessThanOrEqual(Date.now());
  // The memories went with the chat, so their ids are not compared with an empty list.
  const again = await deleteChat(app, chatId, lists);
  expect(again.statusCode).toBe(404);
  expect(again.json()).toEqual({ error: 'This chat does not exist' });
});

databaseTest('a chat with more than 1,000 memories is deleted with all of them', async () => {
  const { app, chatId } = await openRunningChat();
  await pool.query(
    `with added as (
       insert into memories (text, kind, subjects, search_words, created_at)
       select 'Grows leek number ' || number, 'preference', '{}', '', $2
       from generate_series(1, 1001) as number
       returning id
     )
     insert into memory_sources (memory_id, chat_id, session_id, message_id, added_at)
     select id, $1, 'session-1', (select min(id) from messages where chat_id = $1), $2 from added`,
    [chatId, new Date('2027-01-15T09:00:00Z')],
  );
  const deletedMemoryIds = await storedMemoryIds();
  expect(deletedMemoryIds).toHaveLength(1001);
  const lists = { deletedMemoryIds, keptMemoryIds: [] };
  expect((await deleteChat(app, chatId, lists)).statusCode).toBe(204);
  expect(await storedMemoryIds()).toEqual([]);
});

databaseTest('older deleted, newer kept: each goes its own way', async () => {
  const { app, chatId } = await openRunningChat();
  const newerId = await memoryFrom([chatId], { text: 'Lives in Pune' });
  const olderId = await memoryFrom([chatId], {
    text: 'Lives in Delhi',
    replacedAt: new Date('2027-01-20T09:00:00Z'),
    replacedBy: newerId,
  });
  // The owner kept it once, so it is named beside the one that replaced it.
  await pool.query("insert into memory_events (memory_id, action, at) values ($1, 'kept', $2)", [
    olderId,
    new Date('2027-01-18T09:00:00Z'),
  ]);
  const listed = (await app.inject(`/api/chats/${chatId}/memories`)).json();
  expect(listed.deleted).toHaveLength(2);
  expect(listed.deleted).toContainEqual(expect.objectContaining({ id: olderId, isReplaced: true }));

  const lists = { deletedMemoryIds: [olderId], keptMemoryIds: [newerId] };
  expect((await deleteChat(app, chatId, lists)).statusCode).toBe(204);
  expect(await storedMemoryIds()).toEqual([newerId]);
});

databaseTest('changed after the stop: the same answers, with the reply stopped', async () => {
  const { app, chatId, replyId } = await openRunningChat();
  const finishReply = store.finishReply;
  let teaId = '';
  store.finishReply = async (input) => {
    teaId = await memoryFrom([chatId]);
    return finishReply(input);
  };
  const unconfirmed = await deleteChat(app, chatId);
  expect(unconfirmed.statusCode).toBe(428);
  expect(unconfirmed.json()).toEqual({
    error:
      'This chat has 1 memory that would be deleted with it, and the request does not say whether to keep it',
  });
  expect((await store.readReply(replyId))?.status).toBe('stopped');

  store.finishReply = finishReply;
  const nextReplyId = await send(app, chatId);
  store.finishReply = async (input) => {
    await memoryFrom([chatId], { text: 'Grows leeks' });
    return finishReply(input);
  };
  const changed = await deleteChat(app, chatId, { deletedMemoryIds: [teaId], keptMemoryIds: [] });
  expect(changed.statusCode).toBe(409);
  expect(changed.json()).toEqual({
    error: CHANGED,
    ...(await app.inject(`/api/chats/${chatId}/memories`)).json(),
  });
  expect(changed.json().deleted).toHaveLength(2);
  expect((await store.readReply(nextReplyId))?.status).toBe('stopped');
});

databaseTest('checks what the body of a delete may be', async () => {
  const { app, chatId, isStopped } = await openRunningChat();
  const keptMemoryIds: string[] = [];
  const wrongBodies = [
    {},
    [],
    { deletedMemoryIds: [] },
    { keptMemoryIds },
    { deletedMemoryIds: '1', keptMemoryIds },
    { deletedMemoryIds: null, keptMemoryIds },
    { deletedMemoryIds: [1], keptMemoryIds },
    { deletedMemoryIds: ['1a'], keptMemoryIds },
    { deletedMemoryIds: [''], keptMemoryIds },
    { deletedMemoryIds: ['1'.repeat(19)], keptMemoryIds },
    { deletedMemoryIds: Array(10_001).fill('1'), keptMemoryIds },
    { deletedMemoryIds: [], keptMemoryIds: Array(10_001).fill('1') },
    { deletedMemoryIds: [], keptMemoryIds, pinnedMemoryIds: [1] },
    { deletedMemoryIds: [], keptMemoryIds, pinnedMemoryIds: null },
    { deletedMemoryIds: [], keptMemoryIds, other: 'value' },
  ];
  for (const payload of wrongBodies) {
    const answer = await deleteChat(app, chatId, payload);
    expect(answer.statusCode, JSON.stringify(payload).slice(0, 50)).toBe(400);
    expect(answer.json()).toEqual({
      error:
        'A delete takes no body or { deletedMemoryIds, keptMemoryIds, pinnedMemoryIds }: lists of at most 10,000 memory ids each, as strings, the last one optional',
    });
  }
  // As many as may be named, so it is the list that does not fit.
  const longestList = Array(10_000).fill('1'.repeat(18));
  const most = { deletedMemoryIds: longestList, keptMemoryIds: longestList };
  expect((await deleteChat(app, chatId, most)).statusCode).toBe(409);
  expect(isStopped()).toBe(false);
});

const suggested: Memory = {
  id: '7',
  text: 'Is allergic to walnuts',
  kind: 'person',
  subjects: ['walnuts'],
  searchWords: 'nuts food',
  endsOn: null,
  isPinned: false,
  pinSuggestedAt: new Date('2027-01-16T09:00:00Z'),
  useCount: 0,
  lastUsedAt: null,
  createdAt: new Date('2027-01-15T09:00:00Z'),
  replacedAt: null,
  replacedBy: null,
};

function createFakeMemories(refusal?: Refusal) {
  return {
    save: vi.fn<Memories['save']>(),
    undo: vi.fn<Memories['undo']>(async () => refusal),
    setPinned: vi.fn<Memories['setPinned']>(async () => refusal),
    pinSuggestions: vi.fn<Memories['pinSuggestions']>(async () => [suggested]),
  };
}

/** The routes without a database. */
function openMemoryRoutes(
  memories?: Memories,
  app = buildApp({ mode: 'development' }),
  memoryReads?: MemoryReads,
  ownerChanges?: OwnerChanges,
  memoryExport?: MemoryExport,
) {
  addChatRoutes(app, {
    store: {} as Store,
    replies: { stopAll: async () => {} } as Replies,
    credit: enoughCredit,
    explanations: noExplanations,
    sessionFiles: noSessionFiles,
    whyAgentCannotSend: () => undefined,
    memories,
    memoryReads,
    ownerChanges,
    memoryExport,
  });
  apps.push(app);
  return app;
}

const unknownMemory: Refusal = { refused: 'unknown_memory', sentence: 'No such memory' };

test('undo takes back a memory or says why not', async () => {
  const memories = createFakeMemories();
  const undone = await post(openMemoryRoutes(memories), '/api/memories/007/undo', {
    saveId: '031',
  });
  expect(undone.statusCode).toBe(204);
  expect(memories.undo.mock.calls).toEqual([['7', '31', expect.any(Date)]]);

  const notLatest: Refusal = { refused: 'not_latest', sentence: 'Something came after it' };
  const alreadyUndone: Refusal = { refused: 'already_undone', sentence: 'Undone before' };
  for (const [refusal, status, body] of [
    [unknownMemory, 404, { error: 'No such memory' }],
    [notLatest, 409, { error: 'Something came after it', refused: 'not_latest' }],
    [alreadyUndone, 409, { error: 'Undone before', refused: 'already_undone' }],
  ] as const) {
    const app = openMemoryRoutes(createFakeMemories(refusal));
    const refused = await post(app, '/api/memories/7/undo', { saveId: '31' });
    expect(refused.statusCode).toBe(status);
    expect(refused.json()).toEqual(body);
  }
});

test('an undo that names no save is refused', async () => {
  const memories = createFakeMemories();
  const app = openMemoryRoutes(memories);
  const wrongBodies = [
    undefined,
    {},
    { saveId: 31 },
    { saveId: '' },
    { saveId: '31a' },
    { saveId: '1'.repeat(19) },
    { saveId: '31', other: 'value' },
  ];
  for (const wrong of wrongBodies) {
    const answer = await post(app, '/api/memories/7/undo', wrong);
    expect(answer.statusCode).toBe(400);
    expect(answer.json()).toEqual({
      error: 'An undo must be { saveId }: the id of a save, as a string',
    });
  }
  const malformed = await post(app, '/api/memories/7a/undo', { saveId: '31' });
  expect(malformed.statusCode).toBe(400);
  expect(malformed.json()).toEqual({ error: 'An id must be a number of 1 to 18 digits' });
  expect(memories.undo).not.toHaveBeenCalled();
});

test('pin sets and takes off the pin of a memory', async () => {
  const memories = createFakeMemories();
  const app = openMemoryRoutes(memories);
  for (const isPinned of [true, false]) {
    const answer = await change(app, 'PUT', '/api/memories/7/pin', { isPinned });
    expect(answer.statusCode).toBe(204);
    expect(memories.setPinned).toHaveBeenLastCalledWith('7', isPinned, expect.any(Date));
  }
  for (const wrong of [undefined, {}, { isPinned: 'true' }, { isPinned: true, other: 'value' }]) {
    const answer = await change(app, 'PUT', '/api/memories/7/pin', wrong);
    expect(answer.statusCode).toBe(400);
    expect(answer.json()).toEqual({ error: 'A pin must be { isPinned }: true or false' });
  }
  expect(memories.setPinned).toHaveBeenCalledTimes(2);

  const refusingApp = openMemoryRoutes(createFakeMemories(unknownMemory));
  const refused = await change(refusingApp, 'PUT', '/api/memories/7/pin', { isPinned: true });
  expect(refused.statusCode).toBe(404);
  expect(refused.json()).toEqual({ error: 'No such memory' });
});

test('pin suggestions are listed', async () => {
  const listed = await openMemoryRoutes(createFakeMemories()).inject(
    '/api/memories/pin-suggestions',
  );
  expect(listed.statusCode).toBe(200);
  expect(listed.headers['cache-control']).toBe('no-store');
  expect(listed.json()).toEqual({ pinSuggestions: [JSON.parse(JSON.stringify(suggested))] });
});

const oneMemory: OneMemory = {
  id: '7',
  placeId: '3',
  text: 'Is allergic to walnuts',
  kind: 'person',
  topics: ['walnuts'],
  strength: 0.5,
  isPinned: false,
  createdAt: new Date('2027-01-15T09:00:00Z'),
  linkedIds: ['9'],
  lastUsedAt: null,
  endsOn: null,
  state: 'current',
  newerId: null,
  olderVersions: 1,
  sources: [{ chatId: '2', addedAt: new Date('2027-01-15T09:00:00Z') }],
  sourcesGone: null,
  history: [
    { what: 'changed_in_chat', at: new Date('2027-01-15T09:00:00Z'), before: ['Dislikes nuts'] },
  ],
  historyCount: 1,
};

function createFakeReads() {
  return {
    all: vi.fn<MemoryReads['all']>(async () => ({ memories: [oneMemory], count: 2_001 })),
    one: vi.fn<MemoryReads['one']>(async (id) => (id === '7' ? oneMemory : undefined)),
    search: vi.fn<MemoryReads['search']>(async () => [oneMemory]),
  };
}

test('GET /api/memories gives the list, which no member of a request enlarges', async () => {
  const reads = createFakeReads();
  const app = openMemoryRoutes(undefined, undefined, reads);
  for (const path of ['/api/memories', '/api/memories?limit=9999&count=9999']) {
    const listed = await app.inject(path);
    expect(listed.statusCode).toBe(200);
    expect(listed.headers['cache-control']).toBe('no-store');
    expect(listed.json()).toEqual({
      memories: [JSON.parse(JSON.stringify(oneMemory))],
      count: 2_001,
    });
    expect(reads.all).toHaveBeenLastCalledWith(expect.any(Date));
  }
});

test('GET /api/memories/:id gives one memory or says that there is none', async () => {
  const reads = createFakeReads();
  const app = openMemoryRoutes(createFakeMemories(), undefined, reads);
  const found = await app.inject('/api/memories/007');
  expect(found.statusCode).toBe(200);
  expect(found.headers['cache-control']).toBe('no-store');
  expect(found.json()).toEqual(JSON.parse(JSON.stringify(oneMemory)));
  expect(reads.one.mock.calls).toEqual([['7', expect.any(Date)]]);

  const missing = await app.inject('/api/memories/8');
  expect(missing.statusCode).toBe(404);
  expect(missing.json()).toEqual({ error: 'This memory does not exist' });
  for (const wrong of ['7a', '1'.repeat(19)]) {
    const malformed = await app.inject(`/api/memories/${wrong}`);
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json()).toEqual({ error: 'An id must be a number of 1 to 18 digits' });
  }
  expect(reads.one).toHaveBeenCalledTimes(2);
  // The list of suggested pins is no id.
  expect((await app.inject('/api/memories/pin-suggestions')).statusCode).toBe(200);
});

test('POST /api/memories/search gives what is found', async () => {
  const reads = createFakeReads();
  const app = openMemoryRoutes(undefined, undefined, reads);
  for (const query of ['nuts', ' ', '\u{1f330}'.repeat(300)]) {
    const found = await post(app, '/api/memories/search', { query });
    expect(found.statusCode).toBe(200);
    expect(found.headers['cache-control']).toBe('no-store');
    expect(found.json()).toEqual({ memories: [JSON.parse(JSON.stringify(oneMemory))] });
    expect(reads.search).toHaveBeenLastCalledWith(query, expect.any(Date));
  }
});

test('POST /api/memories/search needs a query of 1 to 300 characters', async () => {
  const reads = createFakeReads();
  const app = openMemoryRoutes(undefined, undefined, reads);
  for (const wrong of [
    undefined,
    {},
    { query: '' },
    { query: 'a'.repeat(301) },
    { query: 7 },
    { query: null },
    { query: 'nuts', limit: 50 },
  ]) {
    const answer = await post(app, '/api/memories/search', wrong);
    expect(answer.statusCode).toBe(400);
    expect(answer.json()).toEqual({
      error: 'A search must be { query }: a text of 1 to 300 characters',
    });
  }
  expect(reads.search).not.toHaveBeenCalled();
});

/** The reads with a search that has no meaning model. */
function readsOfDatabase() {
  const embedder = { embed: async () => undefined };
  return createMemoryReads({ pool, search: createMemorySearch(pool, embedder, MATCH_LIMITS) });
}

databaseTest('a search logs no word', async () => {
  const outputs = [
    vi.spyOn(console, 'error').mockImplementation(() => {}),
    vi.spyOn(console, 'warn').mockImplementation(() => {}),
    vi.spyOn(console, 'log').mockImplementation(() => {}),
  ];
  const id = await insertTestMemory(pool, { text: 'Hides the key under the fern' });
  const { app } = open(undefined, undefined, undefined, { memoryReads: readsOfDatabase() });
  const search = () => post(app, '/api/memories/search', { query: 'fern' });
  expect((await search()).json().memories).toMatchObject([{ id }]);

  const blocker = await pool.connect();
  await blocker.query('begin; lock table memories in access exclusive mode');
  const late = await search();
  await blocker.query('rollback');
  expect(late.statusCode).toBe(503);
  expect(late.json()).toEqual({ error: 'The memories could not be read in time' });

  await blocker.query('alter table memories rename to renamed_memories');
  blocker.release();
  const failed = await search();
  expect(failed.statusCode).toBe(500);
  expect(failed.body).not.toContain('fern');

  const logged = outputs.flatMap(({ mock }) => mock.calls.map((call) => call.join(' ')));
  expect(logged).toHaveLength(2);
  expect(logged[0]).toBe('A read of the memories took too long (57014)');
  expect(logged[1]).not.toContain('fern');
});

function createFakeChanges(refusal?: DeleteRefusal, correction?: CorrectionRefusal) {
  return {
    delete: vi.fn<OwnerChanges['delete']>(async () => refusal),
    correct: vi.fn<OwnerChanges['correct']>(async () => correction ?? { id: '12' }),
  };
}

test('DELETE /api/memories/:id deletes a memory or says why not', async () => {
  const changes = createFakeChanges();
  const app = openMemoryRoutes(undefined, undefined, undefined, changes);
  const deleted = await change(app, 'DELETE', '/api/memories/007', { olderVersions: 2 });
  expect(deleted.statusCode).toBe(204);
  expect(deleted.body).toBe('');
  expect(changes.delete.mock.calls).toEqual([['7', 2, expect.any(Date)]]);

  const sentence = 'Something changed';
  const current = { id: '9', text: 'Dislikes nuts', olderVersions: 1, isPinned: true };
  for (const [refusal, status, body] of [
    [{ refused: 'unknown_memory', sentence }, 404, { error: sentence }],
    [
      { refused: 'changed', sentence, current },
      409,
      { error: sentence, refused: 'changed', current },
    ],
    [
      { refused: 'changed', sentence, current: null },
      409,
      { error: sentence, refused: 'changed', current: null },
    ],
  ] as [DeleteRefusal, number, unknown][]) {
    const refusing = openMemoryRoutes(undefined, undefined, undefined, createFakeChanges(refusal));
    const refused = await change(refusing, 'DELETE', '/api/memories/7', { olderVersions: 0 });
    expect(refused.statusCode).toBe(status);
    expect(refused.headers['cache-control']).toBe('no-store');
    expect(refused.json()).toEqual(body);
  }
});

test('DELETE /api/memories/:id needs the number of older versions', async () => {
  const changes = createFakeChanges();
  const app = openMemoryRoutes(undefined, undefined, undefined, changes);
  for (const wrong of [
    undefined,
    {},
    { olderVersions: '2' },
    { olderVersions: -1 },
    { olderVersions: 1.5 },
    { olderVersions: null },
    { olderVersions: 2, other: 'value' },
  ]) {
    const answer = await change(app, 'DELETE', '/api/memories/7', wrong);
    expect(answer.statusCode).toBe(400);
    expect(answer.json()).toEqual({
      error:
        'A delete must be { olderVersions }: the number of older versions that the memory had when it was read',
    });
  }
  const malformed = await change(app, 'DELETE', '/api/memories/7a', { olderVersions: 2 });
  expect(malformed.statusCode).toBe(400);
  expect(malformed.json()).toEqual({ error: 'An id must be a number of 1 to 18 digits' });
  expect(changes.delete).not.toHaveBeenCalled();
});

test('PUT /api/memories/:id/text corrects a memory or says why not', async () => {
  const changes = createFakeChanges();
  const app = openMemoryRoutes(undefined, undefined, undefined, changes);
  const corrected = await change(app, 'PUT', '/api/memories/007/text', { text: 'Likes nuts' });
  expect(corrected.statusCode).toBe(200);
  expect(corrected.headers['cache-control']).toBe('no-store');
  expect(corrected.json()).toEqual({ id: '12' });
  expect(changes.correct.mock.calls).toEqual([['7', 'Likes nuts', expect.any(Date)]]);

  const sentence = 'Something is wrong with it';
  const current = { id: '9', text: 'Dislikes nuts', isPinned: true };
  const refusals: [CorrectionRefusal, number, unknown][] = [
    [{ refused: 'unknown_memory', sentence }, 404, { error: sentence }],
    [{ refused: 'text', sentence }, 409, { error: sentence, refused: 'text' }],
    [{ refused: 'secret', sentence }, 409, { error: sentence, refused: 'secret' }],
    [{ refused: 'same_text', sentence }, 409, { error: sentence, refused: 'same_text' }],
    [
      { refused: 'changed', sentence, current },
      409,
      { error: sentence, refused: 'changed', current },
    ],
    [
      { refused: 'changed', sentence, current: null },
      409,
      { error: sentence, refused: 'changed', current: null },
    ],
  ];
  for (const [refusal, status, body] of refusals) {
    const refusing = createFakeChanges(undefined, refusal);
    const refusingApp = openMemoryRoutes(undefined, undefined, undefined, refusing);
    const refused = await change(refusingApp, 'PUT', '/api/memories/7/text', { text: 'x' });
    expect(refused.statusCode).toBe(status);
    expect(refused.headers['cache-control']).toBe('no-store');
    expect(refused.json()).toEqual(body);
  }
});

test('PUT /api/memories/:id/text needs a text', async () => {
  const changes = createFakeChanges();
  const app = openMemoryRoutes(undefined, undefined, undefined, changes);
  for (const wrong of [
    undefined,
    {},
    { text: 7 },
    { text: null },
    { text: ['x'] },
    { text: 'x', kind: 'plan' },
  ]) {
    const answer = await change(app, 'PUT', '/api/memories/7/text', wrong);
    expect(answer.statusCode).toBe(400);
    expect(answer.json()).toEqual({
      error: 'A correction must be { text }: the new text of the memory',
    });
  }
  const malformed = await change(app, 'PUT', '/api/memories/7a/text', { text: 'x' });
  expect(malformed.statusCode).toBe(400);
  expect(malformed.json()).toEqual({ error: 'An id must be a number of 1 to 18 digits' });
  expect(changes.correct).not.toHaveBeenCalled();
});

databaseTest('a read of the memories that takes too long is a 503 without their text', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const text = 'Hides the key under the fern';
  const id = await insertTestMemory(pool, { text });
  const { app } = open(undefined, undefined, undefined, {
    memoryReads: readsOfDatabase(),
  });
  const blocker = await pool.connect();
  await blocker.query('begin; lock table memories in access exclusive mode');
  for (const path of ['/api/memories', `/api/memories/${id}`]) {
    const late = await app.inject(path);
    expect(late.statusCode).toBe(503);
    expect(late.json()).toEqual({ error: 'The memories could not be read in time' });
  }
  await blocker.query('rollback');
  blocker.release();
  expect(log.mock.calls).toEqual(Array(2).fill(['A read of the memories took too long (57014)']));
  expect((await app.inject(`/api/memories/${id}`)).json()).toMatchObject({ text });
});

function createFakeExport(refusal?: ExportRefusal) {
  return {
    make: vi.fn<MemoryExport['make']>(
      async () => refusal ?? { name: 'gengar-memories-2026-12-30.zip', zip: Buffer.from('a zip') },
    ),
  };
}

function openExportRoute(memoryExport: MemoryExport) {
  return openMemoryRoutes(undefined, undefined, undefined, undefined, memoryExport);
}

test('POST /api/memories/export gives the zip as a file to save', async () => {
  const memoryExport = createFakeExport();
  const app = openExportRoute(memoryExport);
  for (const withReplaced of [true, false]) {
    const made = await post(app, '/api/memories/export', { withReplaced });
    expect(made.statusCode).toBe(200);
    expect(made.headers).toMatchObject({
      'content-type': 'application/zip',
      'content-disposition': 'attachment; filename="gengar-memories-2026-12-30.zip"',
      'content-length': '5',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    expect(made.body).toBe('a zip');
    expect(memoryExport.make).toHaveBeenLastCalledWith(
      withReplaced,
      expect.any(Date),
      expect.any(AbortSignal),
    );
  }
});

test('POST /api/memories/export needs to be told about the replaced ones', async () => {
  const memoryExport = createFakeExport();
  const app = openExportRoute(memoryExport);
  for (const wrong of [
    undefined,
    {},
    { withReplaced: 'true' },
    { withReplaced: 1 },
    { withReplaced: null },
    { withReplaced: true, other: 'value' },
  ]) {
    const answer = await post(app, '/api/memories/export', wrong);
    expect(answer.statusCode).toBe(400);
    expect(answer.json()).toEqual({ error: 'An export must be { withReplaced }: true or false' });
  }
  expect(memoryExport.make).not.toHaveBeenCalled();
});

test('POST /api/memories/export says why there is no zip', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const sentence = 'Something is in the way';
  for (const [refused, status, body] of [
    ['too_much', 413, { error: sentence, refused: 'too_much' }],
    ['busy', 503, { error: sentence, refused: 'busy' }],
    ['too_long', 503, { error: sentence, refused: 'too_long' }],
  ] as const) {
    const app = openExportRoute(createFakeExport({ refused, sentence }));
    const answer = await post(app, '/api/memories/export', { withReplaced: false });
    expect(answer.statusCode).toBe(status);
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(answer.headers['content-disposition']).toBeUndefined();
    expect(answer.json()).toEqual(body);
  }
  expect(log).not.toHaveBeenCalled();

  const secret = 'Hides the key under the fern';
  const failing = createFakeExport();
  const app = openExportRoute(failing);
  for (const [error, status, body, logged] of [
    [
      Object.assign(new Error(secret), { code: '57014' }),
      503,
      { error: 'The memories could not be read in time' },
      'A read of the memories took too long (57014)',
    ],
    [
      new Error(secret),
      500,
      { error: 'Something went wrong on the server' },
      'A chat request failed (Error)',
    ],
  ] as const) {
    failing.make.mockRejectedValueOnce(error);
    const answer = await post(app, '/api/memories/export', { withReplaced: false });
    expect(answer.statusCode).toBe(status);
    expect(answer.json()).toEqual(body);
    expect(log.mock.lastCall).toEqual([logged]);
  }
});

test('an export whose connection closed before it began is ended at once', async () => {
  const app = buildApp({ mode: 'development' });
  const reached = Promise.withResolvers<void>();
  // Holds the request between its body and the route until the connection is gone.
  app.addHook('preHandler', async (_request, reply) => {
    const isClosed = new Promise((resolve) => reply.raw.once('close', resolve));
    reached.resolve();
    await isClosed;
  });
  const wasEnded = Promise.withResolvers<boolean>();
  openMemoryRoutes(undefined, app, undefined, undefined, {
    async make(_withReplaced, _now, signal) {
      wasEnded.resolve(signal.aborted);
      return { refused: 'busy', sentence: 'Nobody reads this' };
    },
  });
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const page = new AbortController();
  const answer = fetch(`${address}/api/memories/export`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ withReplaced: false }),
    signal: page.signal,
  });
  answer.catch(() => {});
  await reached.promise;
  page.abort();
  expect(await wasEnded.promise).toBe(true);
});

const memoryRequests = [
  { method: 'POST', url: '/api/memories/7/undo', payload: { saveId: '31' } },
  { method: 'PUT', url: '/api/memories/7/pin', payload: { isPinned: true } },
  { method: 'GET', url: '/api/memories/pin-suggestions' },
  { method: 'GET', url: '/api/memories' },
  { method: 'GET', url: '/api/memories/7' },
  { method: 'POST', url: '/api/memories/search', payload: { query: 'nuts' } },
  { method: 'DELETE', url: '/api/memories/7', payload: { olderVersions: 0 } },
  { method: 'PUT', url: '/api/memories/7/text', payload: { text: 'Likes nuts' } },
  { method: 'POST', url: '/api/memories/export', payload: { withReplaced: true } },
] as const;

test('without the memories their routes do not exist', async () => {
  const app = openMemoryRoutes();
  for (const request of memoryRequests) {
    expect((await app.inject({ ...request, headers: { origin } })).statusCode).toBe(404);
  }
});

test('only the logged-in page reaches the memories', async () => {
  const memories = createFakeMemories();
  const reads = createFakeReads();
  const changes = createFakeChanges();
  const memoryExport = createFakeExport();
  const app = openMemoryRoutes(memories, buildApp(access, keys), reads, changes, memoryExport);
  const requests = [
    ...memoryRequests,
    { method: 'GET', url: '/api/chats/1/memories' },
    { method: 'DELETE', url: '/api/chats/1' },
  ] as const;
  const now = Math.floor(Date.now() / 1000);
  const expired = await tokenThatExpires(now - 3600);
  const withoutLogin: Record<string, string>[] = [{}, { 'cf-access-jwt-assertion': expired }];
  for (const login of withoutLogin) {
    const headers = { origin: access.publicOrigin, ...login };
    for (const request of requests) {
      expect((await app.inject({ ...request, headers })).statusCode).toBe(401);
    }
  }
  const valid = { 'cf-access-jwt-assertion': await tokenThatExpires(now + 3600) };
  const otherPages: Record<string, string>[] = [{}, { origin: 'https://other.example.com' }];
  for (const otherPage of otherPages) {
    const headers = { ...valid, ...otherPage };
    for (const request of requests.filter(({ method }) => method !== 'GET')) {
      expect((await app.inject({ ...request, headers })).statusCode).toBe(403);
    }
  }
  expect(memories.undo).not.toHaveBeenCalled();
  expect(memories.setPinned).not.toHaveBeenCalled();
  expect(reads.all).not.toHaveBeenCalled();
  expect(reads.one).not.toHaveBeenCalled();
  expect(reads.search).not.toHaveBeenCalled();
  expect(changes.delete).not.toHaveBeenCalled();
  expect(changes.correct).not.toHaveBeenCalled();
  expect(memoryExport.make).not.toHaveBeenCalled();
  const listed = await app.inject({ url: '/api/memories/pin-suggestions', headers: valid });
  expect(listed.statusCode).toBe(200);
});

databaseTest('the reminder routes come with the store', async () => {
  const reminders = createReminders({ pool, now: () => new Date('2026-12-31T12:34:00Z') });
  const answersWith = async (parts: { reminders?: Reminders }) => {
    const { app } = open(undefined, undefined, undefined, parts);
    return app.inject('/api/reminders');
  };
  expect((await answersWith({})).statusCode).toBe(404);
  const listed = await answersWith({ reminders });
  expect(listed.statusCode).toBe(200);
  expect(listed.headers['cache-control']).toBe('no-store');
  expect(listed.json()).toEqual({ nowWords: 'Thu 31 Dec 2026, 18:04', reminders: [] });
});

databaseTest('the push routes come with the devices', async () => {
  const { publicKey } = await createPushKey({ pool }).read();
  const mode = { name: 'development', pushService: undefined } as const;
  const pushDevices = createPushDevices({ pool, mode, now: () => new Date() });
  const answersWith = async (parts: { pushDevices?: PushDevices }) => {
    const { app } = open(undefined, undefined, undefined, parts);
    return app.inject('/api/push');
  };
  expect((await answersWith({})).statusCode).toBe(404);
  const read = await answersWith({ pushDevices });
  expect(read.statusCode).toBe(200);
  expect(read.headers['cache-control']).toBe('no-store');
  expect(read.json()).toEqual({
    publicKey,
    hideWords: false,
    devicesOn: 0,
    quietHours: { from: '22:00', to: '07:00' },
  });
});

const wakes: [string, boolean, () => void][] = [
  ['works', false, () => {}],
  ['never returns', false, () => new Promise(() => {})],
  [
    'throws',
    true,
    () => {
      throw new Error('Invented secret');
    },
  ],
  ['fails later', true, () => Promise.reject(new Error('Invented secret'))],
];

databaseTest.each(wakes)(
  'the wake of the meaning model that %s changes no answer',
  async (_name, isFailing, wake) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const chatId = await store.createChat();
    const wakeMeaningModel = vi.fn(wake);
    const { app } = open(undefined, undefined, undefined, { wakeMeaningModel });
    const { app: appWithout } = open();
    for (const path of ['/api/chats', `/api/chats/${chatId}`]) {
      wakeMeaningModel.mockClear();
      const answer = await app.inject(path);
      expect(answer.statusCode).toBe(200);
      expect(answer.json()).toEqual((await appWithout.inject(path)).json());
      expect(wakeMeaningModel).toHaveBeenCalledTimes(1);
    }
    const logged = Array(isFailing ? 2 : 0).fill(['The meaning model could not be woken (Error)']);
    expect(log.mock.calls).toEqual(logged);
  },
);

databaseTest("a meeting's list is given when the routes have the lists", async () => {
  const meetings = createMeetings({ pool });
  const meetingLists = createMeetingLists({ pool });
  const chatId = await meetings.start(new Date());
  const text = 'Call me Robin, I grow leeks';
  const started = await store.startReply({
    chatId,
    text,
    sendId: randomUUID(),
    model: 'sonnet',
    effort: 'low',
  });
  const reply = { chatId, replyId: started.replyId, sessionId: started.newSessionId ?? '' };
  const point = { text: 'Is called Robin', quote: text, subjects: [], searchWords: '' };
  await meetingLists.propose(reply, 'call-1', [{ ...point, kind: 'person' }], new Date());

  const parts = { meetings, meetingLists };
  const { app } = open(createScriptedModel(), undefined, enoughCredit, parts);
  expect((await app.inject(`/api/chats/${chatId}/meeting`)).json()).toEqual({
    meeting: {
      isFinished: false,
      list: {
        id: expect.any(String),
        points: [{ id: expect.any(String), text: 'Is called Robin', replaces: [] }],
      },
    },
  });

  const without = open(createScriptedModel(), undefined, enoughCredit, { meetings }).app;
  expect((await without.inject(`/api/chats/${chatId}/meeting`)).json()).toEqual({
    meeting: { isFinished: false, list: null },
  });
});

databaseTest('the save of a meeting is there when the routes have the saving', async () => {
  const meetings = createMeetings({ pool });
  const meetingSaving = createMeetingSaving({ pool, fillMissingVectors: async () => {} });
  const chatId = await meetings.start(new Date());
  const path = (id: string) => `/api/chats/${id}/meeting/lists/1/save`;
  const parts = { meetings, meetingSaving };
  const { app } = open(createScriptedModel(), undefined, enoughCredit, parts);
  const noList = await post(app, path(chatId), { kept: [] });
  expect(noList.statusCode).toBe(404);
  expect(noList.json()).toEqual({ error: 'Not saved: this meeting has no such list.' });
  const noChat = await post(app, path('999'), { kept: [] });
  expect(noChat.statusCode).toBe(404);
  expect(noChat.json()).toEqual({ error: 'This chat does not exist' });

  const without = open(createScriptedModel(), undefined, enoughCredit, { meetings }).app;
  const noRoute = await post(without, path(chatId), { kept: [] });
  expect(noRoute.statusCode).toBe(404);
  expect(noRoute.json()).toMatchObject({ error: 'Not Found' });
});

const RUN_REFUSED = {
  error: 'This chat is a run of a loop. It takes no message and cannot be changed',
};

/** A loop with a run that has ended, whose one reply cost this much. */
async function addRunChat(costUsd = 0.5) {
  const now = new Date();
  const { rows } = await pool.query(
    `insert into loops (name, task, when_kind, last_day, next_run_at, made_at)
     values ('Free disk space', 'Look at each disk', 'self', '2099-01-31', $1, $1) returning id`,
    [now],
  );
  const loopId: string = rows[0].id;
  const chatId = await store.createChat();
  await pool.query('update chats set loop_id = $2 where id = $1', [chatId, loopId]);
  await pool.query(
    `insert into loop_runs (loop_id, chat_id, started_at, ended_at, state, result, words)
     values ($1, $2, $3, $3, 'ended', 'said', 'Disk C is nearly full')`,
    [loopId, chatId, now],
  );
  const replyId = await startReplyIn(chatId);
  const totals = { ...SCRIPTED_USAGE, costUsd };
  await store.finishReply({ replyId, status: 'done', session: { sessionId: 'run-1', totals } });
  await pool.query('update messages set finished_at = $1 where id = $2', [now, replyId]);
  return { loopId, chatId, now };
}

async function startReplyIn(chatId: string): Promise<string> {
  const message = { chatId, text: 'Look at each disk', sendId: randomUUID() };
  return (await store.startReply({ ...message, model: 'haiku', effort: 'medium' })).replyId;
}

async function readRunTables() {
  const tables = ['chats', 'messages', 'loop_runs', 'side_calls'];
  const reads = tables.map((table) => pool.query(`select * from ${table} order by id`));
  return (await Promise.all(reads)).map(({ rows }) => rows);
}

databaseTest.each<['POST' | 'DELETE', string, object?]>([
  ['POST', '/messages', { text: 'Hello', sendId: 'send-1' }],
  ['POST', '/compact'],
  ['POST', '/clear'],
  ['POST', '/archive'],
  ['POST', '/unarchive'],
  ['DELETE', ''],
])('a run takes no message: %s %s', async (method, path, payload) => {
  const { app } = open();
  const { chatId } = await addRunChat();
  if (path === '/unarchive') await store.archiveChat(chatId, new Date());
  const before = await readRunTables();
  const url = `/api/chats/${chatId}${path}`;
  const refused = await app.inject({ method, url, headers: { origin }, payload });
  expect(refused.statusCode).toBe(409);
  expect(refused.json()).toEqual(RUN_REFUSED);
  expect(await readRunTables()).toEqual(before);
});

databaseTest('a refused delete of a run does not stop its reply', async () => {
  const { app, replies } = open(endlessModel());
  const { chatId } = await addRunChat();
  const replyId = await replies.start({ chatId, text: 'Look again', sendId: 'send-1' });
  const url = `/api/chats/${chatId}`;
  const refused = await app.inject({ method: 'DELETE', url, headers: { origin } });
  expect(refused.statusCode).toBe(409);
  expect(refused.json()).toEqual(RUN_REFUSED);
  expect((await store.readReply(replyId))?.status).toBe('running');
});

databaseTest('a run is not in the list of chats, and can be read', async () => {
  const { app } = open();
  const { chatId } = await addRunChat();
  const ownersChatId = await createChat(app);
  const { chats } = (await app.inject('/api/chats')).json();
  expect(chats.map(({ id }: { id: string }) => id)).toEqual([ownersChatId]);
  const read = await app.inject(`/api/chats/${chatId}`);
  expect(read.json().messages).toMatchObject([{ role: 'user' }, { role: 'assistant' }]);
});

const LOOP_CREDIT = { sizeUsd: 200, cycleDay: 1 };

function createTestLoopRuns(now: Date): LoopRuns {
  return createLoopRuns({
    pool,
    money: createLoopMoney({ pool, credit: LOOP_CREDIT, now: () => now }),
    store,
    credit: LOOP_CREDIT,
    stopReply: async () => false,
    now: () => now,
  });
}

databaseTest('no budget from a deleted run chat', async () => {
  const { app } = open();
  const { loopId, chatId, now } = await addRunChat(5);
  const money = createLoopMoney({ pool, credit: LOOP_CREDIT, now: () => now });
  const reserve = () =>
    inTransaction(pool, async (client) => {
      await lockMoney(client);
      return money.reserveFor(client, loopId);
    });
  expect(await reserve()).toMatchObject({ stoppedBy: 'own' });
  const url = `/api/chats/${chatId}`;
  const refused = await app.inject({ method: 'DELETE', url, headers: { origin } });
  expect(refused.statusCode).toBe(409);
  expect(await money.monthOf(loopId)).toBe(5);
  expect(await reserve()).toMatchObject({ stoppedBy: 'own' });
});

databaseTest('a run chat that read code cannot be cleared', async () => {
  const { app } = open();
  const { loopId, chatId, now } = await addRunChat();
  await pool.query('update chats set has_read_code = true where id = $1', [chatId]);
  expect((await post(app, `/api/chats/${chatId}/clear`)).statusCode).toBe(409);
  expect(await store.hasReadCode(chatId)).toBe(true);

  const loopRuns = createTestLoopRuns(now);
  await loopRuns.start(loopId, (message) => startReplyIn(message.chatId));
  const { rows } = await pool.query('select chat_id from loop_runs order by id desc limit 1');
  const next = await loopRuns.ofChat(rows[0].chat_id);
  expect(next?.runBefore).toEqual({ at: now, result: 'said' });
});

/** A run that waits for the answer to a command, and the routes with the runs of loops. */
async function openWaitingRun(credit = enoughCredit) {
  const { loopId, chatId, now } = await addRunChat();
  const commandId = await addWaiting(chatId, 'rm old.txt');
  await pool.query("update loop_runs set state = 'waiting', result = null, ended_at = null");
  const loopRuns = createTestLoopRuns(now);
  const { app, replies } = open(createScriptedModel(), undefined, credit, { loopRuns });
  const readRunState = async () =>
    (await pool.query('select state, reserved_usd from loop_runs')).rows[0];
  return { app, replies, loopId, chatId, commandId, readRunState };
}

const ALLOW = { decision: 'allow' };

databaseTest.each([
  ['ended', 'ended_at = now()', 'The loop has ended, so this command cannot be allowed'],
  ['deleted', 'deleted_at = now()', 'The loop was deleted, so this command cannot be allowed'],
  ['run_ended', 'deleted_at = null', 'This run has ended, so this command cannot be allowed'],
])('loopClosed names the reason of the refusal: %s', async (reason, change, sentence) => {
  const { app, chatId, commandId } = await openWaitingRun();
  const [waiting] = await readCommands(chatId);
  expect(waiting?.loopClosed).toBeNull();
  await pool.query(`update loops set ${change}`);
  await pool.query("update loop_runs set state = 'ended', result = 'closed', ended_at = now()");
  const [closed] = await readCommands(chatId);
  expect(closed).toMatchObject({ status: 'waiting', loopClosed: reason });
  const refused = await decide(app, commandId, ALLOW);
  expect([refused.statusCode, refused.json()]).toEqual([409, { error: sentence }]);
});

databaseTest.each([
  [500, 'the store fails'],
  [503, 'the server shuts down'],
])('a reply that does not start answers with its failure: %i, %s', async (status) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { app, replies, chatId, commandId, readRunState } = await openWaitingRun();
  if (status === 500) {
    vi.spyOn(store, 'allowCommand').mockRejectedValueOnce(new Error('The database is gone'));
  } else {
    await replies.stopAll();
  }
  expect((await decide(app, commandId, ALLOW)).statusCode).toBe(status);
  expect(await readRunState()).toEqual({ state: 'waiting', reserved_usd: null });
  expect(await readCommands(chatId)).toMatchObject([{ status: 'waiting' }]);
});

databaseTest('explaining in a run without credit is 402', async () => {
  const usedUp = { ...enoughCredit, whyUsedUp: async () => 'Used up' };
  const { app, commandId } = await openWaitingRun(usedUp);
  const refused = await post(app, `/api/commands/${commandId}/explanation`);
  expect([refused.statusCode, refused.json()]).toEqual([402, { error: 'Used up' }]);
});

test('no command sentence in the README ends in a full stop', () => {
  const readme = readFileSync(join(import.meta.dirname, '../../README.md'), 'utf8');
  const [, table = ''] = readme.split('routes refuse with these sentences:\n\n');
  const [rows = ''] = table.split('\n\n');
  const refusals = [...rows.matchAll(/^\| (\d+) \| `([^`]+)`/gm)];
  // Every row but the two of the head.
  expect(refusals).toHaveLength(rows.split('\n').length - 2);
  expect(new Set(refusals.map(([, status]) => status))).toEqual(
    new Set(['400', '404', '409', '502']),
  );
  // The page puts words of its own before and after them.
  for (const [, , sentence] of refusals) expect(sentence).not.toMatch(/\.$|^Not allowed/);
});
