import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request, type Server } from 'node:http';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { refusal } from './refusals.ts';
import { createRequestServer } from './requests.ts';
import type { Answer, Operations } from './types.ts';

const TIME_LIMIT_MILLISECONDS = 10_000;
const BODY_BYTES_LIMIT = 4_096;
const RUNNING_LIMIT = 32;
const SAME_OPERATION_LIMIT = 24;
const LARGE_TEXT = 'a'.repeat(5_000_000);
const SECRET = 'not_a_real_login_1';

const run = vi.fn<(body: Record<string, unknown>) => Promise<Answer>>();
const operations: Operations = {
  repos: { members: [], run: async () => ({ ok: true, repos: [] }) },
  open: { members: ['repo', 'branch'], run },
  history: { members: ['repo'], run },
};

let directory: string;
let socketPath: string;
let server: Server;
let logged: ReturnType<typeof vi.spyOn>[];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'requests-'));
  // A socket's path has room for 107 bytes.
  if (directory.length > 80) {
    await rm(directory, { recursive: true });
    directory = await mkdtemp('/tmp/requests-');
  }
  socketPath = join(directory, 'socket');
  run.mockReset().mockResolvedValue({ ok: true });
  logged = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
    vi.spyOn(console, name).mockImplementation(() => {}),
  );
  server = createRequestServer(operations);
  server.listen(socketPath);
  await once(server, 'listening');
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
  await rm(directory, { recursive: true });
});

type Received = { status?: number; type?: string; answer: unknown };

function send(path: string, body: string, method = 'POST'): Promise<Received> {
  return new Promise((resolve, reject) => {
    // Without a length, a method such as GET would send its body as a request of its own.
    const headers = { 'content-length': Buffer.byteLength(body) };
    const sent = request({ socketPath, path, method, headers }, async (response) => {
      const text = (await response.toArray()).join('');
      const type = response.headers['content-type'];
      resolve({ status: response.statusCode, type, answer: text && JSON.parse(text) });
    });
    sent.on('error', reject);
    sent.end(body);
  });
}

function received(answer: Answer): Received {
  return { status: 200, type: 'application/json', answer };
}

const BAD_REQUEST = received(refusal('bad_request'));

/** Sends `text` as it is, and gives all that comes back until the server closes. */
async function sendText(text: string): Promise<string> {
  const socket = connect(socketPath);
  socket.write(text);
  return (await socket.toArray()).join('');
}

/** A caller the server knows of, so its time has begun. */
async function connectedCaller(): Promise<Socket> {
  const connected = once(server, 'connection');
  const socket = connect(socketPath);
  await connected;
  return socket;
}

/** Keeps each call of `open` and `history` running until its answer is given. */
function holdOpen(): PromiseWithResolvers<Answer>[] {
  const calls: PromiseWithResolvers<Answer>[] = [];
  run.mockImplementation(() => {
    const call = Promise.withResolvers<Answer>();
    calls.push(call);
    return call.promise;
  });
  return calls;
}

test('a request runs its operation with its body and gets the answer', async () => {
  run.mockResolvedValue({ ok: true, folder: '/srv/é', leftOut: { links: 1 } });
  const answer = await send('/open', '{ "repo": "owner/name", "branch": "é" }');
  expect(answer).toStrictEqual(received({ ok: true, folder: '/srv/é', leftOut: { links: 1 } }));
  expect(run.mock.calls).toStrictEqual([[{ repo: 'owner/name', branch: 'é' }]]);

  expect(await send('/repos', '{}')).toStrictEqual(received({ ok: true, repos: [] }));
  expect(run).toHaveBeenCalledOnce();
});

test('a refusal of an operation is answered as it is, with status 200', async () => {
  run.mockResolvedValue(refusal('too_big', { sizeBytes: 2_000, limitBytes: 1_000 }));
  expect(await send('/open', '{}')).toStrictEqual(
    received(refusal('too_big', { sizeBytes: 2_000, limitBytes: 1_000 })),
  );
});

test.each(['GET', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'])(
  'the method %s is refused',
  async (method) => {
    expect(await send('/open', '{}', method)).toStrictEqual(BAD_REQUEST);
    expect(run).not.toHaveBeenCalled();
  },
);

test.each([
  '/',
  '/other',
  '/constructor',
  '/__proto__',
  '/toString',
  '/hasOwnProperty',
  '/Open',
  '/open/',
  '//open',
  '/open?repo=a',
  '/%6fpen',
  'http://localhost/open',
  '*open',
])('the path %s is refused', async (path) => {
  expect(await send(path, '{}')).toStrictEqual(BAD_REQUEST);
  expect(run).not.toHaveBeenCalled();
});

test.each([
  ['nothing', ''],
  ['no JSON', '{ "repo": '],
  ['two objects', '{}{}'],
  ['a list', '[]'],
  ['null', 'null'],
  ['a text', '"repo"'],
  ['a number', '1'],
  ['a member the operation does not name', '{ "repo": "owner/name", "page": 1 }'],
  ['a member every object inherits', '{ "constructor": 1 }'],
  ['a prototype', '{ "__proto__": { "repo": "owner/name" } }'],
])('a body that holds %s is refused', async (_what, body) => {
  expect(await send('/open', body)).toStrictEqual(BAD_REQUEST);
  expect(run).not.toHaveBeenCalled();
});

test('a body has at most 4,096 bytes', async () => {
  const longest = JSON.stringify({ repo: 'a'.repeat(BODY_BYTES_LIMIT - '{"repo":""}'.length) });
  expect(await send('/open', longest)).toStrictEqual(received({ ok: true }));
  expect(run).toHaveBeenCalledOnce();

  expect(await send('/open', `${longest} `)).toStrictEqual(BAD_REQUEST);
  // Fewer characters than the limit, and more bytes.
  expect(await send('/open', JSON.stringify({ repo: 'é'.repeat(2_100) }))).toStrictEqual(
    BAD_REQUEST,
  );
  expect(run).toHaveBeenCalledOnce();
});

test.each([
  ['a length', 'content-length: 1000000\r\n\r\n', ''],
  ['chunks', 'transfer-encoding: chunked\r\n\r\n', '1001\r\n'],
])('a body with %s is read no further than the limit', async (_what, header, chunkStart) => {
  // The rest never comes, so an answer shows that the server does not wait for it.
  const start = `POST /open HTTP/1.1\r\nhost: helper\r\n${header}${chunkStart}`;
  const text = await sendText(start + ' '.repeat(BODY_BYTES_LIMIT + 1));
  expect(text).toMatch(/^HTTP\/1\.1 200 OK\r\n/);
  expect(text).toContain(JSON.stringify(refusal('bad_request')));
  expect(run).not.toHaveBeenCalled();
});

test('a connection takes one request', async () => {
  const one = 'POST /open HTTP/1.1\r\nhost: helper\r\ncontent-length: 2\r\n\r\n{}';
  const text = await sendText(one + one);
  expect(text.match(/HTTP\/1\.1/g)).toHaveLength(1);
  expect(text.toLowerCase()).toContain('connection: close');
  expect(run).toHaveBeenCalledOnce();
});

test.each([
  ['rejects', () => Promise.reject(Object.assign(new Error(SECRET), { code: 'ENOSPC' })), 'ENOSPC'],
  [
    'throws at once',
    () => {
      throw new TypeError(SECRET);
    },
    'TypeError',
  ],
  ['throws a text', () => Promise.reject(SECRET), 'unknown error'],
  ['answers what is no JSON', async (): Promise<Answer> => ({ ok: true, size: 1n }), 'TypeError'],
])('a failure shows nothing of its cause: an operation that %s', async (_what, fail, kind) => {
  run.mockImplementation(fail);
  const answer = await send('/open', `{ "repo": "${SECRET}" }`);
  expect(answer).toStrictEqual(received(refusal('failed')));
  expect(logged.flatMap((spy) => spy.mock.calls)).toStrictEqual([
    [`The operation open failed (${kind})`],
  ]);
});

test('a refused request is not logged', async () => {
  await send(`/${SECRET}`, '{}');
  await send('/open', SECRET);
  expect(logged.flatMap((spy) => spy.mock.calls)).toStrictEqual([]);
});

test('callers: two at once both get their own answer', async () => {
  const calls = holdOpen();
  const first = send('/open', '{ "repo": "first" }');
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  const second = send('/open', '{ "repo": "second" }');
  await vi.waitFor(() => expect(calls).toHaveLength(2));

  calls[1]?.resolve({ ok: true, number: 2 });
  expect(await second).toStrictEqual(received({ ok: true, number: 2 }));
  calls[0]?.resolve({ ok: true, number: 1 });
  expect(await first).toStrictEqual(received({ ok: true, number: 1 }));
});

test.each([
  ['nothing', ''],
  ['a part of the head', 'POST /open HTTP/1.1\r\n'],
  ['a part of the body', 'POST /open HTTP/1.1\r\nhost: helper\r\ncontent-length: 2\r\n\r\n{'],
])('callers: one that sends %s is closed after 10 seconds', async (_what, text) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const caller = await connectedCaller();
  const closed = once(caller.resume(), 'close');
  vi.advanceTimersByTime(TIME_LIMIT_MILLISECONDS - 1);
  // A byte that comes late gives no new time.
  if (text !== '') await new Promise((resolve) => caller.write(text, resolve));
  // Another caller's whole round, in which a close would have arrived.
  await send('/repos', '{}');
  expect(caller.closed).toBe(false);

  vi.advanceTimersByTime(1);
  await closed;
  expect(run).not.toHaveBeenCalled();
});

test('callers: one waits for its answer as long as the operation runs', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const calls = holdOpen();
  const answer = send('/open', '{}');
  await once(server, 'request');
  while (calls.length === 0) await new Promise(setImmediate);
  vi.advanceTimersByTime(100 * TIME_LIMIT_MILLISECONDS);
  calls[0]?.resolve({ ok: true });
  expect(await answer).toStrictEqual(received({ ok: true }));
  expect(vi.getTimerCount()).toBe(0);
});

test('callers: a closed connection leaves no timer behind', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const connected = once(server, 'connection');
  const answer = send('/other', '{}');
  const [socket] = await connected;
  expect(vi.getTimerCount()).toBe(1);
  await Promise.all([answer, once(socket, 'close')]);
  expect(vi.getTimerCount()).toBe(0);
});

test('callers: one that goes before its body is whole runs nothing', async () => {
  const caller = await connectedCaller();
  const arrived = once(server, 'request');
  caller.write('POST /open HTTP/1.1\r\nhost: helper\r\ncontent-length: 2\r\n\r\n{');
  const [incoming] = await arrived;
  caller.destroy();
  await vi.waitFor(() => expect(incoming.socket.closed).toBe(true));

  expect(await send('/repos', '{}')).toStrictEqual(received({ ok: true, repos: [] }));
  expect(run).not.toHaveBeenCalled();
});

/** Sends as many of `open` as may run, then `history` until `count` operations run. */
async function fillPlaces(
  calls: PromiseWithResolvers<Answer>[],
  count: number,
): Promise<Promise<Received>[]> {
  const answers: Promise<Received>[] = [];
  const start = calls.length;
  for (let index = start; index < count; index += 1) {
    answers.push(send(index < SAME_OPERATION_LIMIT ? '/open' : '/history', '{}'));
  }
  await untilRunning(calls, count);
  return answers;
}

// Not `vi.waitFor`, which moves fake timers on.
async function untilRunning(calls: unknown[], count: number): Promise<void> {
  while (calls.length < count) await new Promise(setImmediate);
}

const OPEN_REQUEST = 'POST /open HTTP/1.1\r\nhost: helper\r\ncontent-length: 2\r\n\r\n{}';

test('32 operations run at a time, and one more is busy and runs nothing', async () => {
  const calls = holdOpen();
  const answers = await fillPlaces(calls, RUNNING_LIMIT - 1);
  expect(await send('/repos', '{}')).toStrictEqual(received({ ok: true, repos: [] }));
  answers.push(...(await fillPlaces(calls, RUNNING_LIMIT)));

  expect(await send('/repos', '{}')).toStrictEqual(received(refusal('busy')));
  expect(await send('/history', '{}')).toStrictEqual(received(refusal('busy')));
  expect(await send('/open', '[]')).toStrictEqual(BAD_REQUEST);
  expect(calls).toHaveLength(RUNNING_LIMIT);

  for (const call of calls) call.resolve({ ok: true });
  expect(await Promise.all(answers)).toStrictEqual(answers.map(() => received({ ok: true })));
});

test('one operation runs 24 times at a time, and the others still answer', async () => {
  const calls = holdOpen();
  const answers = await fillPlaces(calls, SAME_OPERATION_LIMIT);
  expect(await send('/open', '{}')).toStrictEqual(received(refusal('busy')));
  expect(calls).toHaveLength(SAME_OPERATION_LIMIT);
  expect(await send('/repos', '{}')).toStrictEqual(received({ ok: true, repos: [] }));

  calls[0]?.resolve({ ok: true });
  await answers[0];
  answers.push(send('/open', '{}'));
  await untilRunning(calls, SAME_OPERATION_LIMIT + 1);
  expect(await send('/open', '{}')).toStrictEqual(received(refusal('busy')));

  for (const call of calls) call.resolve({ ok: true });
  expect(await Promise.all(answers)).toStrictEqual(answers.map(() => received({ ok: true })));
});

test('a place is free when its answer is read, also after an error', async () => {
  const calls = holdOpen();
  const answers = await fillPlaces(calls, RUNNING_LIMIT);

  calls[0]?.resolve({ ok: true });
  await answers[0];
  answers.push(send('/open', '{}'));
  await untilRunning(calls, RUNNING_LIMIT + 1);
  expect(await send('/repos', '{}')).toStrictEqual(received(refusal('busy')));

  calls[1]?.reject(new Error(SECRET));
  expect(await answers[1]).toStrictEqual(received(refusal('failed')));
  expect(await send('/repos', '{}')).toStrictEqual(received({ ok: true, repos: [] }));

  for (const call of calls) call.resolve({ ok: true });
  await Promise.all(answers);
});

test('the place of a caller that has gone is free when its operation ends', async () => {
  const calls = holdOpen();
  const caller = await connectedCaller();
  const arrived = once(server, 'request');
  caller.write(OPEN_REQUEST);
  const [incoming] = await arrived;
  await untilRunning(calls, 1);
  const answers = await fillPlaces(calls, RUNNING_LIMIT);

  const closed = once(incoming.socket, 'close');
  caller.destroy();
  await closed;
  expect(await send('/repos', '{}')).toStrictEqual(received(refusal('busy')));

  calls[0]?.resolve({ ok: true });
  expect(await send('/repos', '{}')).toStrictEqual(received({ ok: true, repos: [] }));
  // One place and no more.
  answers.push(send('/open', '{}'));
  await untilRunning(calls, RUNNING_LIMIT + 1);
  expect(await send('/repos', '{}')).toStrictEqual(received(refusal('busy')));

  for (const call of calls) call.resolve({ ok: true });
  await Promise.all(answers);
});

test('an answer that is not read keeps its place for 10 seconds, then its connection is closed', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const calls = holdOpen();
  const caller = await connectedCaller();
  const arrived = once(server, 'request');
  caller.write(OPEN_REQUEST);
  const [incoming] = await arrived;
  await untilRunning(calls, 1);
  const answers = await fillPlaces(calls, RUNNING_LIMIT);
  // The time begins with the answer, however long the operations run.
  vi.advanceTimersByTime(100 * TIME_LIMIT_MILLISECONDS);

  // More than the connection holds for a caller that does not read.
  calls[0]?.resolve({ ok: true, text: LARGE_TEXT });
  expect(await send('/repos', '{}')).toStrictEqual(received(refusal('busy')));
  vi.advanceTimersByTime(TIME_LIMIT_MILLISECONDS - 1);
  expect(await send('/repos', '{}')).toStrictEqual(received(refusal('busy')));
  expect(incoming.socket.destroyed).toBe(false);

  const closed = once(incoming.socket, 'close');
  vi.advanceTimersByTime(1);
  await closed;
  expect(await send('/repos', '{}')).toStrictEqual(received({ ok: true, repos: [] }));

  for (const call of calls) call.resolve({ ok: true });
  expect(await Promise.all(answers)).toStrictEqual(answers.map(() => received({ ok: true })));
  expect(vi.getTimerCount()).toBe(0);
  caller.destroy();
});

test('a large answer arrives whole', async () => {
  run.mockResolvedValue({ ok: true, text: LARGE_TEXT });
  expect(await send('/open', '{}')).toStrictEqual(received({ ok: true, text: LARGE_TEXT }));
});
