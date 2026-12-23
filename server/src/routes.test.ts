import type { FastifyInstance } from 'fastify';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { buildApp } from './app.ts';
import { applyMigrations } from './migrate.ts';
import { createScriptedModel, type Model } from './model.ts';
import { createReplies, type Replies, type ReplyListener } from './replies.ts';
import { addChatRoutes } from './routes.ts';
import { createStore, type ReplyEvent, type ReplyStatus, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const origin = 'http://localhost';
const slowPieces = { pieces: ['One ', 'two ', 'three ', 'four'], pauseMilliseconds: 130 };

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

function open(
  model: Model = createScriptedModel(),
  whyAgentCannotSend = () => undefined as string | undefined,
) {
  const app = buildApp({ mode: 'development' });
  const replies = createReplies({ store, model });
  addChatRoutes(app, { store, replies, whyAgentCannotSend });
  apps.push(app);
  return { app, replies };
}

function post(app: FastifyInstance, path: string, payload?: object | string) {
  return app.inject({ method: 'POST', url: path, headers: { origin }, payload });
}

async function createChat(app: FastifyInstance): Promise<string> {
  return (await post(app, '/api/chats')).json().id;
}

async function send(app: FastifyInstance, chatId: string, text = 'Hello'): Promise<string> {
  const response = await post(app, `/api/chats/${chatId}/messages`, { text });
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

  const sent = await post(app, `/api/chats/${chatId}/messages`, { text: 'Hello there' });
  expect(sent.statusCode).toBe(202);
  const { replyId } = sent.json();
  expect(sent.json()).toEqual({ replyId: expect.stringMatching(/^\d+$/) });
  await untilFinished(replyId);

  const listed = await app.inject('/api/chats');
  expect(listed.statusCode).toBe(200);
  expect(listed.json()).toEqual({
    chats: [{ id: chatId, firstWords: 'Hello there', createdAt: expect.any(String) }],
  });
  const read = await app.inject(`/api/chats/${chatId}`);
  expect(read.statusCode).toBe(200);
  expect(read.json().messages).toMatchObject([
    { role: 'user', text: 'Hello there', status: null },
    { id: replyId, role: 'assistant', text: 'This is a scripted reply.', status: 'done' },
  ]);
});

databaseTest('an unknown chat or reply is answered with 404', async () => {
  const { app } = open();
  const userMessage = await store.startReply({
    chatId: await createChat(app),
    text: 'Hello',
    model: 'sonnet',
    effort: 'medium',
  });
  const noChat = { error: 'This chat does not exist' };
  const noReply = { error: 'This reply does not exist' };
  const responses = [
    [await app.inject('/api/chats/999'), noChat],
    [await post(app, '/api/chats/999/messages', { text: 'Hello' }), noChat],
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
  const wrongBodies = [
    undefined,
    {},
    'null',
    '[]',
    'not JSON',
    { text: '' },
    { text: 5 },
    { text: null },
    { text: true },
    { text: ['Hello'] },
    { text: 'a'.repeat(100_001) },
    { text: 'Hello\0' },
    { text: 'Hello', model: 'opus' },
  ];
  for (const payload of wrongBodies) {
    const headers = { origin, 'content-type': 'application/json' };
    const response = await app.inject({ method: 'POST', url: path, headers, payload });
    expect(response.statusCode, JSON.stringify(payload)?.slice(0, 50)).toBe(400);
    expect(response.json()).toEqual({ error: expect.any(String) });
  }
  const tooLarge = await post(app, path, { text: 'a'.repeat(2 * 1024 * 1024) });
  expect(tooLarge.statusCode).toBe(413);
  expect(tooLarge.json()).toEqual({ error: expect.any(String) });
  expect(await store.readChat(chatId)).toEqual([]);

  const longest = '\u{1F600}'.repeat(100_000);
  // Written as escapes, each of these characters takes 12 bytes.
  const payload = `{"text":"${'\\ud83d\\ude00'.repeat(100_000)}"}`;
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
      await post(app, `/api/chats/${id}/messages`, { text: 'Hello' }),
      await app.inject(`/api/replies/${id}/events`),
      await post(app, `/api/replies/${id}/stop`),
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
  const model = createScriptedModel(slowPieces);
  let refusal: string | undefined;
  const { app } = open(model, () => refusal);
  const chatId = await createChat(app);
  for (const reason of ['There is no key', 'There is a login file']) {
    refusal = reason;
    const response = await post(app, `/api/chats/${chatId}/messages`, { text: 'Hello' });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: reason });
  }
  expect(await store.readChat(chatId)).toEqual([]);

  refusal = undefined;
  await send(app, chatId);
  const busy = await post(app, `/api/chats/${chatId}/messages`, { text: 'Again' });
  expect(busy.statusCode).toBe(409);
  expect(busy.json()).toEqual({ error: 'This chat already has a reply running' });
  expect(await store.readChat(chatId)).toHaveLength(2);
  expect(model.calls).toHaveLength(1);
});

databaseTest('stops a running reply once', async () => {
  const { app } = open(createScriptedModel(slowPieces));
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
  const response = await app.inject('/api/chats');
  expect(response.statusCode).toBe(500);
  expect(response.json()).toEqual({ error: 'Something went wrong on the server' });
  expect(log).toHaveBeenCalled();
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
  const { app } = open(createScriptedModel(slowPieces));
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  for (const endsInBetween of [false, true]) {
    const replyId = await send(app, await createChat(app));
    const path = `${address}/api/replies/${replyId}/events`;
    const first = await readEvents(path, 2);
    expect(numbers(first)).toEqual([1, 2]);
    expect((await store.readReply(replyId))?.status).toBe('running');
    if (endsInBetween) await untilFinished(replyId);

    const rest = await readEvents(path, Number.POSITIVE_INFINITY, { 'last-event-id': '2' });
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
  const { app, replies } = open(createScriptedModel(slowPieces));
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
  addChatRoutes(app, { store: recordingStore, replies, whyAgentCannotSend: () => undefined });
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
  await expect(replies.start({ chatId: '1', text: 'Late' })).rejects.toThrow('shutting down');
});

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
  const fakeStore = {
    readReply: async () => ({ chatId: '1', ...reply }),
    readReplyEvents: async (_id: string, after: number) =>
      events.filter((event) => event.number > after),
  } as Partial<Store> as Store;
  const replies: Replies = {
    start: async () => '1',
    stop: async () => true,
    subscribe: (_id, listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stopAll: async () => {},
  };
  const app = buildApp(access, keys);
  addChatRoutes(app, { store: fakeStore, replies, whyAgentCannotSend: () => undefined });
  apps.push(app);

  async function openStream(path: string, expiresInSeconds: number) {
    const expires = Math.floor(Date.now() / 1000) + expiresInSeconds;
    const headers = { 'cf-access-jwt-assertion': await tokenThatExpires(expires) };
    const stream = { body: undefined as string | undefined };
    const finished = app.inject({ url: path, headers }).then((response) => {
      stream.body = response.body;
    });
    // `vi.waitFor` would move the fake clock.
    while (listeners.size === 0) await settle();
    return { stream, finished };
  }

  return { events, reply, listeners, openStream };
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
