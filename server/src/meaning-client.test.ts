import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMeaningClient, MEANING_WAIT_MILLISECONDS } from './meaning-client.ts';

const SECRET = 'text-of-the-memory';
const VECTOR = [1, ...new Array<number>(383).fill(0)];

let folder: string;
let socketPath: string;
let server: Server | undefined;
let connections: Socket[];
let log: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'meaning-'));
  socketPath = join(folder, 'socket');
  server = undefined;
  connections = [];
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (server) {
    for (const connection of connections) connection.destroy();
    server.close();
    await once(server, 'close');
  }
  await rm(folder, { recursive: true });
});

type Request = { id: number; as: string; texts: string[] };

async function startServer(answer: (connection: Socket, request: Request) => void) {
  server = createServer((connection) => {
    connections.push(connection);
    connection.on('error', () => {});
    connection.once('data', (data) => answer(connection, JSON.parse(String(data))));
  }).listen(socketPath);
  await once(server, 'listening');
}

function answerWith(members: (request: Request) => object): Promise<void> {
  return startServer((connection, request) => {
    connection.write(`${JSON.stringify({ id: request.id, ...members(request) })}\n`);
  });
}

function embed(waitMilliseconds = MEANING_WAIT_MILLISECONDS) {
  return createMeaningClient({ socketPath, waitMilliseconds }).embed([SECRET], 'query');
}

/** Asks once and gives the kind in the one line that was logged. */
async function kindOfFailure(waitMilliseconds?: number): Promise<string> {
  expect(await embed(waitMilliseconds)).toBeUndefined();
  expect(log).toHaveBeenCalledTimes(1);
  const line = String(log.mock.calls[0]);
  expect(line).not.toContain(SECRET);
  return line.replace(/^The meaning model gave no usable answer \((.*)\)$/, '$1');
}

test('waits 3.5 seconds for the meaning model', () => {
  expect(MEANING_WAIT_MILLISECONDS).toBe(3_500);
});

test('sends one line for each request and gives the vectors', async () => {
  const requests: Request[] = [];
  await answerWith((request) => {
    requests.push(request);
    return { vectors: request.texts.map(() => VECTOR) };
  });
  const client = createMeaningClient({ socketPath, waitMilliseconds: 1_000 });
  expect(await client.embed(['one', 'two'], 'passage')).toEqual([VECTOR, VECTOR]);
  expect(await client.embed(['three'], 'query')).toEqual([VECTOR]);
  expect(requests).toEqual([
    { id: 1, as: 'passage', texts: ['one', 'two'] },
    { id: 2, as: 'query', texts: ['three'] },
  ]);
  expect(connections).toHaveLength(2);
  expect(log).not.toHaveBeenCalled();
});

test('closes the connection only after the whole answer has come', async () => {
  let wasEndedEarly = false;
  let closed: Promise<unknown> | undefined;
  await startServer((connection, { id }) => {
    closed = once(connection, 'close');
    const line = `${JSON.stringify({ id, vectors: [VECTOR] })}\n`;
    connection.write(line.slice(0, 100));
    setTimeout(() => {
      wasEndedEarly = connection.readableEnded;
      connection.write(line.slice(100));
    }, 30);
  });
  expect(await embed()).toEqual([VECTOR]);
  await closed;
  expect(wasEndedEarly).toBe(false);
});

test('gives no vectors and logs nothing without a socket path', async () => {
  const client = createMeaningClient({ waitMilliseconds: 1_000 });
  expect(await client.embed([SECRET], 'query')).toBeUndefined();
  expect(log).not.toHaveBeenCalled();
});

test('asks nothing for no texts', async () => {
  expect(
    await createMeaningClient({ socketPath, waitMilliseconds: 1_000 }).embed([], 'query'),
  ).toEqual([]);
  expect(log).not.toHaveBeenCalled();
});

test('gives no vectors without a socket', async () => {
  expect(await kindOfFailure()).toBe('ENOENT');
});

test('gives no vectors when the connection is refused', async () => {
  await writeFile(socketPath, '');
  expect(await kindOfFailure()).toBe('ECONNREFUSED');
});

test('gives up after the wait and closes the connection', async () => {
  let closed: Promise<unknown> | undefined;
  await startServer((connection) => {
    closed = once(connection, 'close');
  });
  const started = performance.now();
  expect(await kindOfFailure(100)).toBe('no answer in time');
  expect(performance.now() - started).toBeLessThan(1_000);
  await closed;
});

test('leaves no timer behind after an answer', async () => {
  await answerWith(() => ({ vectors: [VECTOR] }));
  const cleared = vi.spyOn(global, 'clearTimeout');
  const set = vi.spyOn(global, 'setTimeout');
  await embed(60_000);
  const call = set.mock.calls.findIndex(([, milliseconds]) => milliseconds === 60_000);
  expect(cleared).toHaveBeenCalledWith(set.mock.results[call]?.value);
});

test('gives no vectors for half an answer', async () => {
  await startServer((connection) => {
    connection.end('{"id":1,"vectors":[[0.1,');
  });
  expect(await kindOfFailure()).toBe('a close without a whole answer');
});

test('reads no more of an answer than its bound', async () => {
  await startServer((connection) => {
    connection.write('a'.repeat(1_000_001));
  });
  expect(await kindOfFailure()).toBe('an answer that is too long');
});

test('gives no vectors for a line that is not JSON and logs nothing of it', async () => {
  await startServer((connection) => {
    connection.write(`${SECRET}\n`);
  });
  expect(await kindOfFailure()).toBe('SyntaxError');
});

test.each([
  ['an error', { error: SECRET }, 'an error from the meaning process'],
  ['another id', { id: 99, vectors: [VECTOR] }, 'an answer to another request'],
  ['no vectors', {}, 'an answer in another form'],
  ['too few vectors', { vectors: [] }, 'unusable vectors'],
  ['too many vectors', { vectors: [VECTOR, VECTOR] }, 'unusable vectors'],
  ['a vector that is no list', { vectors: [SECRET] }, 'unusable vectors'],
  ['a short vector', { vectors: [VECTOR.slice(1)] }, 'unusable vectors'],
  ['a long vector', { vectors: [[...VECTOR, 1]] }, 'unusable vectors'],
  ['a null', { vectors: [[null, ...VECTOR.slice(1)]] }, 'unusable vectors'],
  ['a text for a number', { vectors: [['1', ...VECTOR.slice(1)]] }, 'unusable vectors'],
  ['a number too large', { vectors: [[1e300, ...VECTOR.slice(1)]] }, 'unusable vectors'],
  ['zeros only', { vectors: [new Array(384).fill(0)] }, 'unusable vectors'],
  ['numbers that round to zero', { vectors: [new Array(384).fill(1e-60)] }, 'unusable vectors'],
])('gives no vectors for %s', async (_name, members, kind) => {
  await answerWith(() => members);
  expect(await kindOfFailure()).toBe(kind);
});

test('gives no vectors for an answer that is not an object', async () => {
  await startServer((connection) => {
    connection.write('null\n');
  });
  expect(await kindOfFailure()).toBe('an answer in another form');
});

test('logs a failure once a minute at most', async () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(1_000);
  const client = createMeaningClient({ socketPath, waitMilliseconds: 1_000 });
  await client.embed([SECRET], 'query');
  clock.mockReturnValue(60_999);
  await client.embed([SECRET], 'query');
  expect(log).toHaveBeenCalledTimes(1);
  clock.mockReturnValue(61_000);
  await client.embed([SECRET], 'query');
  expect(log).toHaveBeenCalledTimes(2);
});
