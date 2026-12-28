import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type RequestListener, type Server } from 'node:http';
import { createServer as createSocketServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { text } from 'node:stream/consumers';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createCodeHelperClient } from './code-helper-client.ts';

const COPIES = '/srv/not-a-real-folder/copies';
const SECRET = 'text-of-the-answer';
const AWAY = {
  ok: false,
  refusal: 'helper_away',
  message: 'The code helper gave no usable answer; ask again once after a minute, then stop.',
};
const ANSWER_BYTES_LIMIT = 17_000_000;

let folder: string;
let socketPath: string;
let helper: Server | undefined;
let log: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'code-client-'));
  // A socket's path has room for 107 bytes.
  if (folder.length > 80) {
    await rm(folder, { recursive: true });
    folder = await mkdtemp('/tmp/code-client-');
  }
  socketPath = join(folder, 'socket');
  helper = undefined;
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (helper) {
    helper.closeAllConnections();
    helper.close();
    await once(helper, 'close');
  }
  await rm(folder, { recursive: true });
});

async function startHelper(listener: RequestListener): Promise<void> {
  helper = createServer(listener).listen(socketPath);
  await once(helper, 'listening');
}

function answerWith(body: string, status = 200): Promise<void> {
  return startHelper((_request, response) => response.writeHead(status).end(body));
}

function createClient(waitMilliseconds?: number) {
  return createCodeHelperClient({ socketPath, copiesDirectory: COPIES, waitMilliseconds });
}

/** Asks once and gives the reason in the one line that was logged. */
async function reasonForAway(operation = 'repos'): Promise<string> {
  expect(await createClient().ask(operation, {})).toEqual(AWAY);
  expect(log).toHaveBeenCalledTimes(1);
  const line = String(log.mock.calls[0]);
  expect(line).not.toContain(SECRET);
  return line.replace(/^The code helper gave no usable answer \((.*)\)$/, '$1');
}

test('posts one JSON object and gives the answer', async () => {
  const requests: unknown[] = [];
  await startHelper(async (request, response) => {
    const { method, url, headers } = request;
    requests.push({ method, url, connection: headers.connection, body: await text(request) });
    response.end('{"ok":true,"branches":["main","größe"],"hasMore":false}');
  });
  const answer = await createClient().ask('branches', { repo: 'example-owner/notes', page: 2 });
  expect(answer).toEqual({ ok: true, branches: ['main', 'größe'], hasMore: false });
  expect(requests).toEqual([
    {
      method: 'POST',
      url: '/branches',
      connection: 'close',
      body: '{"repo":"example-owner/notes","page":2}',
    },
  ]);
  expect(log).not.toHaveBeenCalled();
});

test('keeps a character whose bytes come in two pieces', async () => {
  const bytes = Buffer.from('{"ok":true,"text":"ö"}');
  const middle = bytes.indexOf('ö') + 1;
  await startHelper((_request, response) => {
    response.write(bytes.subarray(0, middle));
    // Later, because pieces that come together are read as one.
    setTimeout(() => response.end(bytes.subarray(middle)), 50);
  });
  expect(await createClient().ask('repos', {})).toEqual({ ok: true, text: 'ö' });
});

test('says that the helper is away when there is no socket', async () => {
  expect(await reasonForAway()).toBe('ENOENT');
});

test('says that the helper is away when the connection is refused', async () => {
  // A listener that was killed leaves its socket behind; a file there is refused the same way.
  await writeFile(socketPath, '');
  expect(await reasonForAway()).toBe('ECONNREFUSED');
});

test.each([
  ['closes without an answer', '', 'ECONNRESET'],
  [
    'changes to another protocol',
    'HTTP/1.1 101 Switching Protocols\r\nconnection: upgrade\r\nupgrade: x\r\n\r\n',
    'a close without an answer',
  ],
  [
    'goes on after the headers with what is no HTTP',
    'HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\nno length of a piece\r\n',
    'ECONNRESET',
  ],
])('says that the helper is away when the connection %s', async (_name, sent, reason) => {
  const broken = createSocketServer((connection) => {
    connection.once('data', () => connection.end(sent));
  }).listen(socketPath);
  await once(broken, 'listening');
  try {
    expect(await reasonForAway()).toBe(reason);
  } finally {
    broken.close();
    await once(broken, 'close');
  }
});

test('says that the helper is away when the status is not 200', async () => {
  await answerWith(`{"ok":true,"text":"${SECRET}"}`, 400);
  expect(await reasonForAway()).toBe('status 400');
});

test.each([
  ['no JSON', SECRET, 'SyntaxError'],
  ['nothing', '', 'SyntaxError'],
  ['a list', `["${SECRET}"]`, 'an answer in another form'],
  ['null', 'null', 'an answer in another form'],
  ['a text', `"${SECRET}"`, 'an answer in another form'],
])('says that the helper is away when the answer is %s', async (_name, body, reason) => {
  await answerWith(body);
  expect(await reasonForAway()).toBe(reason);
});

test('says that the helper is away when the answer is cut after its headers', async () => {
  await startHelper((_request, response) => {
    // What came is whole JSON, so only the cut tells that it is not to be used.
    response.write(`{"ok":true,"text":"${SECRET}"}`, () => response.destroy());
  });
  expect(await reasonForAway()).toBe('ECONNRESET');
});

test('takes an answer of 17,000,000 bytes and no longer one', async () => {
  const start = '{"ok":true,"text":"';
  const longest = `${start}${'a'.repeat(ANSWER_BYTES_LIMIT - start.length - 2)}"}`;
  let body = longest;
  await startHelper((_request, response) => response.end(body));
  expect((await createClient().ask('repos', {})).ok).toBe(true);
  body = `${longest} `;
  expect(await reasonForAway()).toBe('an answer that is too long');
});

test.each([
  ['before the headers', false],
  ['after the headers', true],
])('it stops waiting and does not ask again, %s', async (_name, sendsHeaders) => {
  let requests = 0;
  const connectionClosed = Promise.withResolvers<void>();
  await startHelper((request, response) => {
    requests += 1;
    request.socket.once('close', () => connectionClosed.resolve());
    if (sendsHeaders) response.write(`{"ok":true,"text":"${SECRET}`);
  });
  expect(await createClient(100).ask('open', { repo: 'example-owner/notes' })).toEqual({
    ok: false,
    refusal: 'still_working',
    message: 'The code helper is still working on this; ask the same again in a minute.',
  });
  await connectionClosed.promise;
  // Time enough for a second request, had one been sent.
  await new Promise((done) => setTimeout(done, 100));
  expect(requests).toBe(1);
  expect(log).not.toHaveBeenCalled();
});

test('waits 50 seconds when no other time is given', async () => {
  await answerWith('{"ok":true}');
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  await createClient().ask('repos', {});
  expect(timeout.mock.calls).toEqual([[50_000]]);
});

test.each([
  ['text', '"true"'],
  ['number', '1'],
  ['null', 'null'],
])('what an answer may hold: no `ok` that is a %s', async (_name, ok) => {
  await answerWith(`{"ok":${ok},"refusal":"busy","message":"${SECRET}"}`);
  expect(await reasonForAway()).toBe('an answer in another form');
});

test.each([
  ['`ok`', '{"refusal":"busy","message":"text-of-the-answer"}'],
  ['the kind of a refusal', '{"ok":false,"message":"text-of-the-answer"}'],
  ['the sentence of a refusal', '{"ok":false,"refusal":"text-of-the-answer"}'],
  ['a text as the kind', '{"ok":false,"refusal":7,"message":"text-of-the-answer"}'],
  ['a text as the sentence', '{"ok":false,"refusal":"busy","message":["text-of-the-answer"]}'],
])('what an answer may hold: not one without %s', async (_name, body) => {
  await answerWith(body);
  expect(await reasonForAway()).toBe('an answer in another form');
});

test.each([
  { ok: false, refusal: 'too_big', message: 'The repo is too big.', fileCount: 3 },
  { ok: false, refusal: 'not_known_here', message: 'Another sentence.', folder: '/elsewhere' },
])('what an answer may hold: the refusal $refusal as it came', async (refusal) => {
  await answerWith(JSON.stringify(refusal));
  expect(await createClient().ask('open', {})).toEqual(refusal);
  expect(log).not.toHaveBeenCalled();
});

test.each([
  `${COPIES}/repos/example-owner/notes/0123`,
  `${COPIES}/repos/example-owner/other/../notes/0123`,
])('what an answer may hold: the folder %s', async (opened) => {
  await answerWith(JSON.stringify({ ok: true, folder: opened }));
  expect(await createClient().ask('open', {})).toEqual({ ok: true, folder: opened });
});

test.each([
  undefined,
  7,
  '',
  'repos/example-owner/notes/0123',
  // It leads into the copies from the folder the server runs in.
  relative(process.cwd(), `${COPIES}/repos/example-owner/notes/0123`),
  '/etc',
  COPIES,
  `${COPIES}/repos`,
  `${COPIES}/repos/`,
  `${COPIES}/repos-of-others/notes`,
  `${COPIES}/repos/../../elsewhere`,
])('what an answer may hold: not the folder %s', async (opened) => {
  await answerWith(JSON.stringify({ ok: true, folder: opened }));
  expect(await reasonForAway('open')).toBe('a folder outside the copies');
});

test('what an answer may hold: a `folder` of another operation is not checked', async () => {
  await answerWith('{"ok":true,"folder":"docs"}');
  expect(await createClient().ask('commit', {})).toEqual({ ok: true, folder: 'docs' });
});
