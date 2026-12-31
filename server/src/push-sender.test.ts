import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { inspect } from 'node:util';
import { Worker } from 'node:worker_threads';
import { jwtVerify } from 'jose';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { PushMode } from './push-endpoint.ts';
import type { PushKey } from './push-key.ts';
import { createPushSender } from './push-sender.ts';
import {
  createStandInDevice,
  createStandInPushService,
  type StandInPushAnswer,
  type StandInPushService,
} from './stand-in-push-service.ts';

const NOW = new Date('2027-01-01T03:30:00Z');
const ADDRESS = 'https://gengar.example.com';
const PAYLOAD = 'words-of-the-reminder';
const PATH = '/device-address';
const OPTIONS = { ttlSeconds: 3_600, topic: 'reminder-1' };

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const { d = '' } = privateKey.export({ format: 'jwk' });
const { x = '', y = '' } = publicKey.export({ format: 'jwk' });
const point = [Buffer.of(4), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')];
const key: PushKey = { privateKey, publicKey: Buffer.concat(point).toString('base64url') };

const device = createStandInDevice();
const never = new AbortController().signal;

let service: StandInPushService;
let log: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
  service = await createStandInPushService();
});

afterEach(async () => {
  // Every test, whatever it sends, keeps the log free of what is private.
  const lines = inspect(log.mock.calls, { depth: null });
  for (const secret of [PATH, PAYLOAD, d, device.p256dh, device.auth, '127.0.0.1', 'eyJ']) {
    expect(lines).not.toContain(secret);
  }
  vi.restoreAllMocks();
  await service.close();
});

function send(change: { endpoint?: string; signal?: AbortSignal; payload?: string } = {}) {
  const mode: PushMode = { name: 'development', pushService: service.url };
  const sender = createPushSender({ key, publicAddress: ADDRESS, mode, now: () => NOW });
  const endpoint = change.endpoint ?? `${service.url}${PATH}`;
  const { p256dh, auth } = device;
  return sender.send(
    { endpoint, p256dh, auth },
    change.payload ?? PAYLOAD,
    OPTIONS,
    change.signal ?? never,
  );
}

test('a push has the sealed payload, the token and the headers of its kind', async () => {
  expect(await send()).toBe('taken');
  expect(log).not.toHaveBeenCalled();
  expect(service.requests).toHaveLength(1);
  const [request] = service.requests;
  if (request === undefined) throw new Error('No request came');
  expect(request).toMatchObject({ method: 'POST', path: PATH });
  expect(request.headers).toMatchObject({
    ttl: '3600',
    urgency: 'high',
    topic: 'reminder-1',
    'content-encoding': 'aes128gcm',
    'content-type': 'application/octet-stream',
    'content-length': String(request.body.length),
  });
  expect(device.open(request.body)).toBe(PAYLOAD);

  const [, token = '', sentKey] =
    /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(request.headers.authorization ?? '') ?? [];
  expect(sentKey).toBe(key.publicKey);
  const { payload } = await jwtVerify(token, createPublicKey(privateKey), { currentDate: NOW });
  expect(payload).toMatchObject({ aud: service.url, sub: ADDRESS });
});

test.each([
  [201, 'taken'],
  [404, 'gone'],
  [410, 'gone'],
  [429, 'not-taken'],
  [503, 'not-taken'],
  [500, 'unknown'],
  [502, 'unknown'],
  [504, 'unknown'],
  [200, 'unknown'],
  [202, 'unknown'],
  [204, 'unknown'],
  [400, 'unknown'],
  [401, 'unknown'],
  [403, 'unknown'],
  [408, 'unknown'],
  [413, 'unknown'],
])('each answer: %i is %s', async (status, result) => {
  service.answerNext({ status });
  expect(await send()).toBe(result);
  // A request that was repeated could tell the owner twice.
  expect(service.requests).toHaveLength(1);
  const lines = result === 'taken' || result === 'gone' ? [] : [[refusalLine(status)]];
  expect(log.mock.calls).toEqual(lines);
});

test('each answer: 407 is unknown, though fetch gives it as a failure', async () => {
  service.answerNext({ status: 407 });
  expect(await send()).toBe('unknown');
  expect(service.requests).toHaveLength(1);
  expect(log).toHaveBeenCalledTimes(1);
});

// A 421 says that this server handles no request for the host, so the first one told nobody.
test('each answer: 421 is unknown, after fetch has asked once more by itself', async () => {
  service.answerNext({ status: 421 }, { status: 421 });
  expect(await send()).toBe('unknown');
  expect(service.requests).toHaveLength(2);
  expect(log.mock.calls).toEqual([[refusalLine(421)]]);
});

function refusalLine(status: number): string {
  return `A push service did not confirm a notification (status ${status})`;
}

test.each(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT'])(
  'no route: %s is not-taken, since no connection was there',
  async (code) => {
    const cause = Object.assign(new Error(`${code} ${service.url}${PATH}`), { code });
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed', { cause }));
    expect(await send()).toBe('not-taken');
    expect(log.mock.calls).toEqual([[`A push service gave no answer (${code})`]]);
  },
);

test('each answer: a port where nothing listens is not-taken', async () => {
  await service.close();
  expect(await send()).toBe('not-taken');
  expect(log.mock.calls).toEqual([['A push service gave no answer (ECONNREFUSED)']]);
  service = await createStandInPushService();
});

test('each answer: a broken connection is unknown', async () => {
  service.answerNext('broken connection');
  expect(await send()).toBe('unknown');
  expect(service.requests).toHaveLength(1);
  expect(log).toHaveBeenCalledTimes(1);
});

test.each([301, 302, 303, 307, 308])('a redirect is not followed (%i)', async (status) => {
  const other = await createStandInPushService();
  try {
    service.answerNext({ status, headers: { location: `${service.url}/same` } });
    expect(await send()).toBe('unknown');
    service.answerNext({ status, headers: { location: `${other.url}/other` } });
    expect(await send()).toBe('unknown');
    expect(service.requests.map(({ path }) => path)).toEqual([PATH, PATH]);
    expect(other.requests).toEqual([]);
    expect(log.mock.calls).toEqual([[refusalLine(status)], [refusalLine(status)]]);
  } finally {
    await other.close();
  }
});

test('a huge answer', async () => {
  const size = 50_000_000;
  service.answerNext({ status: 201, bodyBytes: size });
  expect(await send()).toBe('taken');
  // Part of it stands in the buffers of the connection before the end of it is seen.
  await vi.waitFor(() => expect(service.requests[0]?.isConnectionClosed()).toBe(true));
  expect(service.requests[0]?.answeredBytes()).toBeLessThan(size / 2);
});

test('an answer whose body never ends does not hold the send up', async () => {
  service.answerNext({ status: 201, bodyBytes: Infinity });
  expect(await send()).toBe('taken');
  await vi.waitFor(() => expect(service.requests[0]?.isConnectionClosed()).toBe(true));
});

// Waits the 10 s of `fetch` itself, so it also holds that the limit of a send is longer.
test('a connection that never stood is not-taken', { timeout: 30_000 }, async () => {
  const { port, close } = await listenWithoutRoom();
  try {
    const pushService = `http://127.0.0.1:${port}`;
    const mode: PushMode = { name: 'development', pushService };
    const sender = createPushSender({ key, publicAddress: ADDRESS, mode, now: () => NOW });
    const { p256dh, auth } = device;
    const endpoint = `${pushService}${PATH}`;
    expect(await sender.send({ endpoint, p256dh, auth }, PAYLOAD, OPTIONS, never)).toBe(
      'not-taken',
    );
    expect(log.mock.calls).toEqual([['A push service gave no answer (UND_ERR_CONNECT_TIMEOUT)']]);
  } finally {
    await close();
  }
});

/** A port of this machine that answers no attempt to connect. */
async function listenWithoutRoom() {
  // Its thread sleeps, so it takes no connection out of the queue, which then stays full.
  const listener = new Worker(
    `const { parentPort } = require('node:worker_threads');
     const server = require('node:net').createServer();
     server.listen({ port: 0, host: '127.0.0.1', backlog: 1 }, () => {
       parentPort.postMessage(server.address().port);
       setImmediate(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0));
     });`,
    { eval: true },
  );
  const [port] = (await once(listener, 'message')) as [number];
  const waiting = Array.from({ length: 4 }, () => connect(port, '127.0.0.1').on('error', () => {}));
  // Time for the first of them to fill the queue.
  await wait(200);
  return {
    port,
    async close() {
      for (const socket of waiting) socket.destroy();
      await listener.terminate();
    },
  };
}

test('no answer in 15 seconds is unknown', async () => {
  const waits: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds) => {
    waits.push(milliseconds);
    return timeout(50);
  });
  service.answerNext('no answer');
  expect(await send()).toBe('unknown');
  expect(waits).toEqual([15_000]);
  expect(service.requests).toHaveLength(1);
  expect(log.mock.calls).toEqual([['A push service gave no answer (TimeoutError)']]);
});

test('the signal ends a send at once', async () => {
  service.answerNext('no answer');
  const stop = new AbortController();
  const sending = send({ signal: stop.signal });
  await vi.waitFor(() => expect(service.requests).toHaveLength(1));
  const stoppedAt = performance.now();
  stop.abort();
  expect(await sending).toBe('unknown');
  expect(performance.now() - stoppedAt).toBeLessThan(1_000);
  await vi.waitFor(() => expect(service.requests[0]?.isConnectionClosed()).toBe(true));
});

test('nothing is sent once the signal has ended', async () => {
  expect(await send({ signal: AbortSignal.abort() })).toBe('unknown');
  expect(service.requests).toEqual([]);
});

test('no request to a refused address', async () => {
  // A server of its own, which any request would reach if the check were missing.
  let requestCount = 0;
  const server = createServer((_request, response) => {
    requestCount += 1;
    response.writeHead(201).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  expect(await send({ endpoint: `http://127.0.0.1:${port}${PATH}` })).toBe('unknown');
  expect(await send({ endpoint: 'no address' })).toBe('unknown');
  expect(requestCount).toBe(0);
  expect(service.requests).toEqual([]);
  const line = 'A notification was not sent, because the address of its device is not allowed';
  expect(log.mock.calls).toEqual([[line], [line]]);
  server.close();
  await once(server, 'close');
});

test('a payload that is too long is refused before anything is sent', async () => {
  await expect(send({ payload: 'a'.repeat(4_000) })).rejects.toThrow('longer than 4096 bytes');
  expect(service.requests).toEqual([]);
});

test('the stand-in listens on this machine alone and answers by its script', async () => {
  expect(service.url).toMatch(/^http:\/\/127\.0\.0\.1:[0-9]+$/);
  const answers: StandInPushAnswer[] = [{ status: 503 }, { status: 410 }];
  service.answerNext(...answers);
  expect([await send(), await send(), await send()]).toEqual(['not-taken', 'gone', 'taken']);
  expect(service.requests).toHaveLength(3);
});
