import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { Server, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { connectTo, type LineClient } from '../test/line-client.ts';
import type { Embed } from './model.ts';
import { createMeaningServer } from './server.ts';

const IDLE_SECONDS = 600;
const IDLE_MILLISECONDS = IDLE_SECONDS * 1_000;
const CONNECTIONS_LIMIT = 16;
const LINE_BYTES_LIMIT = 1_000_000;

let folder: string;
let path: string;
let server: Server;
let stop: () => Promise<void>;
let clients: LineClient[];
const onIdle = vi.fn();
const embed = vi.fn<Embed>();

beforeEach(async () => {
  // The clock of the test. The sockets do not use it.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onIdle.mockReset();
  embed.mockReset();
  embed.mockImplementation(async (text) => [text.length]);
  folder = await mkdtemp(join(tmpdir(), 'meaning-'));
  path = join(folder, 'socket');
  clients = [];
  ({ server, stop } = createMeaningServer({ embed, idleSeconds: IDLE_SECONDS, onIdle }));
  server.listen(path);
  await once(server, 'listening');
});

afterEach(async () => {
  for (const { socket } of clients) socket.destroy();
  await stop();
  vi.useRealTimers();
  await rm(folder, { recursive: true });
});

async function newClient(): Promise<LineClient> {
  const client = await connectTo(path);
  clients.push(client);
  return client;
}

const requestFor = (id: number, text: string) => ({ id, as: 'query', texts: [text] });

/** Holds back the answer to each text until the test gives it. */
function holdTexts(): { given(text: string): Promise<void>; release(text: string): void } {
  const waiting = new Map<string, () => void>();
  embed.mockImplementation(
    (text) => new Promise((resolve) => waiting.set(text.slice(7), () => resolve([text.length]))),
  );
  return {
    given: async (text) => {
      while (!waiting.has(text)) await nextTurn();
    },
    release: (text) => waiting.get(text)?.(),
  };
}

/** The bytes that buffers still in use take. */
function bytesInBuffers(): number {
  setFlagsFromString('--expose-gc');
  // Without this, a thread of V8 frees the buffers after the collection has returned.
  setFlagsFromString('--no-concurrent-array-buffer-sweeping');
  const collectGarbage: () => void = runInNewContext('gc');
  collectGarbage();
  return process.memoryUsage().arrayBuffers;
}

async function connectionCount(): Promise<number> {
  return new Promise((resolve, reject) => {
    server.getConnections((error, count) => (error ? reject(error) : resolve(count)));
  });
}

describe('the life of the process', () => {
  test('ends after the idle seconds without a request, also with a client connected', async () => {
    await newClient();
    vi.advanceTimersByTime(IDLE_MILLISECONDS - 1);
    expect(onIdle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onIdle).toHaveBeenCalledOnce();
  });

  test('a request at the last second starts the count again', async () => {
    vi.advanceTimersByTime(IDLE_MILLISECONDS - 1);
    const client = await newClient();
    client.send(requestFor(1, 'tea'));
    expect(await client.nextAnswer()).toEqual({ id: 1, vectors: [[10]] });

    vi.advanceTimersByTime(IDLE_MILLISECONDS - 1);
    expect(onIdle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onIdle).toHaveBeenCalledOnce();
  });

  test('does not end while one of two requests still runs', async () => {
    const texts = holdTexts();
    const [first, second] = [await newClient(), await newClient()];
    first.send(requestFor(1, 'tea'));
    second.send(requestFor(2, 'coffee'));
    await texts.given('tea');
    await texts.given('coffee');
    texts.release('tea');
    await first.nextAnswer();

    vi.advanceTimersByTime(2 * IDLE_MILLISECONDS);
    expect(onIdle).not.toHaveBeenCalled();
    texts.release('coffee');
    expect(await second.nextAnswer()).toEqual({ id: 2, vectors: [[13]] });
    vi.advanceTimersByTime(IDLE_MILLISECONDS);
    expect(onIdle).toHaveBeenCalledOnce();
  });

  test('two requests at once each get their own answer', async () => {
    const texts = holdTexts();
    const [first, second] = [await newClient(), await newClient()];
    first.send(requestFor(1, 'tea'));
    second.send(requestFor(1, 'coffee'));
    await texts.given('tea');
    await texts.given('coffee');

    texts.release('coffee');
    expect(await second.nextAnswer()).toEqual({ id: 1, vectors: [[13]] });
    texts.release('tea');
    expect(await first.nextAnswer()).toEqual({ id: 1, vectors: [[10]] });
  });

  test('a client that leaves halfway takes nothing from the next one', async () => {
    const leftInALine = await newClient();
    leftInALine.send('{"id":1,"as":"query","te');
    leftInALine.socket.destroy();

    const texts = holdTexts();
    const leftBeforeItsAnswer = await newClient();
    leftBeforeItsAnswer.send(requestFor(2, 'tea'));
    await texts.given('tea');
    leftBeforeItsAnswer.socket.destroy();

    const next = await newClient();
    next.send(requestFor(3, 'coffee'));
    await texts.given('coffee');
    texts.release('tea');
    texts.release('coffee');
    expect(await next.nextAnswer()).toEqual({ id: 3, vectors: [[13]] });
    while ((await connectionCount()) > 1) await nextTurn();

    vi.advanceTimersByTime(IDLE_MILLISECONDS);
    expect(onIdle).toHaveBeenCalledOnce();
  });

  test('stopping ends the connections and starts no new count', async () => {
    const texts = holdTexts();
    const client = await newClient();
    client.send(requestFor(1, 'tea'));
    await texts.given('tea');
    await stop();
    expect(await client.nextLine()).toBeUndefined();
    texts.release('tea');
    await nextTurn();
    vi.advanceTimersByTime(IDLE_MILLISECONDS);
    expect(onIdle).not.toHaveBeenCalled();
  });
});

test('answers the lines of one connection in turn, however they are cut', async () => {
  const client = await newClient();
  client.send(
    `${JSON.stringify(requestFor(1, 'tea'))}\n${JSON.stringify(requestFor(2, 'milk'))}\n`,
  );
  expect(await client.nextAnswer()).toEqual({ id: 1, vectors: [[10]] });
  expect(await client.nextAnswer()).toEqual({ id: 2, vectors: [[11]] });

  const line = Buffer.from(`${JSON.stringify(requestFor(3, 'নীল'))}\n`);
  const insideACharacter = line.indexOf('নীল') + 1;
  client.socket.write(line.subarray(0, insideACharacter));
  await nextTurn();
  client.socket.write(line.subarray(insideACharacter));
  expect(await client.nextAnswer()).toEqual({ id: 3, vectors: [[10]] });
  expect(embed).toHaveBeenLastCalledWith('query: নীল');
});

test.each([
  ['closes its connection', (client: LineClient) => client.socket.destroy()],
  ['ends its own side', (client: LineClient) => client.socket.end()],
])('stops before the next text when the client %s', async (_, leave) => {
  const texts = holdTexts();
  const client = await newClient();
  client.send({ id: 1, as: 'query', texts: ['tea', 'coffee'] });
  await texts.given('tea');
  const gone = vi.waitFor(async () => expect(await connectionCount()).toBe(0));
  leave(client);
  await gone;
  texts.release('tea');
  // More turns than the process takes between two texts.
  for (let turn = 0; turn < 10; turn += 1) await nextTurn();
  expect(embed).toHaveBeenCalledExactlyOnceWith('query: tea');

  vi.advanceTimersByTime(IDLE_MILLISECONDS);
  expect(onIdle).toHaveBeenCalledOnce();
});

test('a short question gets in between the texts of a long request', async () => {
  const [long, short] = [await newClient(), await newClient()];
  long.send({ id: 1, as: 'passage', texts: Array(32).fill('tea') });
  short.send(requestFor(2, 'coffee'));
  await long.nextAnswer();
  await short.nextAnswer();
  const textsBefore = embed.mock.calls.findIndex(([text]) => text === 'query: coffee');
  expect(textsBefore).toBeLessThan(5);
});

test('refuses a line that is no JSON and stays up', async () => {
  const client = await newClient();
  client.send('hello\n');
  expect(await client.nextAnswer()).toEqual({
    id: null,
    error: 'The line must be one JSON object',
  });
  client.send(requestFor(1, 'tea'));
  expect(await client.nextAnswer()).toEqual({ id: 1, vectors: [[10]] });
});

test('refuses a line over the limit and reads the next one', async () => {
  const client = await newClient();
  const request = JSON.stringify(requestFor(1, 'tea'));
  client.send(`${request.padEnd(LINE_BYTES_LIMIT)}\n`);
  expect(await client.nextAnswer()).toEqual({ id: 1, vectors: [[10]] });
  client.send(`${request.padEnd(LINE_BYTES_LIMIT + 1)}\n`);
  expect(await client.nextAnswer()).toEqual({
    id: null,
    error: 'A line must have at most 1000000 bytes',
  });
  client.send(requestFor(2, 'tea'));
  expect(await client.nextAnswer()).toEqual({ id: 2, vectors: [[10]] });
});

test('keeps nothing of a line over the limit while more of it comes', async () => {
  const [client, connected] = await Promise.all([newClient(), once(server, 'connection')]);
  const connection: Socket = connected[0];
  const piece = Buffer.alloc(LINE_BYTES_LIMIT, 'a');
  const before = bytesInBuffers();
  for (let count = 0; count < 40; count += 1) client.socket.write(piece);
  while (connection.bytesRead < 40 * LINE_BYTES_LIMIT) await nextTurn();

  expect(bytesInBuffers() - before).toBeLessThan(5 * LINE_BYTES_LIMIT);
  client.send('\n');
  expect(await client.nextAnswer()).toMatchObject({ id: null });
});

test('ends a connection whose line does not end in 30 seconds', async () => {
  const client = await newClient();
  client.send(requestFor(1, 'tea'));
  await client.nextAnswer();
  vi.advanceTimersByTime(29_999);
  // More bytes give no more time.
  client.send('{"id":2');
  await nextTurn();
  expect(await connectionCount()).toBe(1);
  vi.advanceTimersByTime(1);
  expect(await client.nextLine()).toBeUndefined();
});

test('ends a connection that does not take its answer in 10 seconds', async () => {
  // Far more than the kernel holds for a client that does not read.
  embed.mockResolvedValue(Array(1_000_000).fill(0.5));
  const client = await newClient();
  client.socket.pause();
  client.send(requestFor(1, 'tea'));
  while (embed.mock.calls.length === 0) await nextTurn();
  await nextTurn();

  vi.advanceTimersByTime(9_999);
  await nextTurn();
  expect(await connectionCount()).toBe(1);
  vi.advanceTimersByTime(1);
  await nextTurn();
  expect(await connectionCount()).toBe(0);
});

test('serves 16 clients at once and closes the connection of one more', async () => {
  for (let count = 0; count < CONNECTIONS_LIMIT; count += 1) await newClient();
  const oneMore = await newClient();
  expect(await oneMore.nextLine()).toBeUndefined();

  clients[0]?.socket.destroy();
  while ((await connectionCount()) === CONNECTIONS_LIMIT) await nextTurn();
  const next = await newClient();
  next.send(requestFor(1, 'tea'));
  expect(await next.nextAnswer()).toEqual({ id: 1, vectors: [[10]] });
});
