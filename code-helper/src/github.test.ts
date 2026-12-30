import { EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { inspect } from 'node:util';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { parseAst } from 'vitest/node';
import {
  createStandInGithub,
  type StandInAnswer,
  type StandInGithub,
} from '../test/stand-in-github.ts';
import { createGithubGet } from './github.ts';
import type { GithubGet, GithubResult, Login } from './types.ts';

const LOGIN: Login = { account: 'work', token: 'not_a_real_login_1' };
const TIME_LIMIT_MILLISECONDS = 20_000;
const ANSWER_BYTES_LIMIT = 30_000_000;

let github: StandInGithub;
let githubGet: GithubGet;
let cleanups: (() => Promise<unknown>)[];
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  github = await createStandInGithub();
  githubGet = createGithubGet({ apiUrl: github.url });
  cleanups = [() => github.close()];
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const cleanup of cleanups) await cleanup();
});

async function openSecondServer(): Promise<StandInGithub> {
  const second = await createStandInGithub();
  cleanups.push(() => second.close());
  return second;
}

/** For an answer that the stand-in cannot give: one in pieces, or one that breaks off. */
async function openServerThat(answers: (response: ServerResponse) => void): Promise<GithubGet> {
  const server = createServer((_request, response) => answers(response));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(async () => {
    server.close();
    server.closeAllConnections();
  });
  const { port } = server.address() as AddressInfo;
  return createGithubGet({ apiUrl: `http://127.0.0.1:${port}` });
}

test('a request is a GET with the login in its header', async () => {
  github.answer('/repos/someone/notes', { body: { name: 'notes' } });
  const fetched = vi.spyOn(globalThis, 'fetch');

  expect(await githubGet(LOGIN, '/repos/someone/notes')).toStrictEqual({
    status: 'ok',
    body: { name: 'notes' },
  });
  expect(github.requests).toHaveLength(1);
  expect(github.requests[0]).toMatchObject({
    method: 'GET',
    path: '/repos/someone/notes',
    query: {},
    headers: {
      host: new URL(github.url).host,
      authorization: 'Bearer not_a_real_login_1',
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'code-helper',
    },
  });
  expect(fetched).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ method: 'GET', redirect: 'manual' }),
  );
});

test('the parts of a path and the query arrive as they were given', async () => {
  const branch = "fix/a b?c#d&e=f%2e!'()*~";
  const path = `/repos/someone/notes/branches/${encodeURIComponent(branch)}`;
  const query = { path: '../notes?page=2&x=/y#z', page: '1' };
  github.answer(path, { body: [] });

  expect(await githubGet(LOGIN, path, query)).toStrictEqual({ status: 'ok', body: [] });
  expect(github.requests[0]).toMatchObject({ path, query });
});

const STATUSES: [string, StandInAnswer, GithubResult['status']][] = [
  ['200 with JSON', { body: { name: 'notes' } }, 'ok'],
  ['200 with no rate left', { headers: { 'x-ratelimit-remaining': '0' } }, 'ok'],
  ['200 that is not JSON', { rawBody: '<html>' }, 'unreachable'],
  ['200 with an empty body', { rawBody: '' }, 'unreachable'],
  ['201 with JSON', { status: 201, body: { name: 'notes' } }, 'unreachable'],
  ['301', { status: 301 }, 'not_found'],
  ['302', { status: 302 }, 'unreachable'],
  ['400', { status: 400 }, 'unreachable'],
  ['401', { status: 401 }, 'login_refused'],
  ['403', { status: 403, body: { message: 'Resource not accessible' } }, 'forbidden'],
  ['403 that is not JSON', { status: 403, rawBody: '<html>rate limit' }, 'forbidden'],
  ['403 with rate left', { status: 403, headers: { 'x-ratelimit-remaining': '10' } }, 'forbidden'],
  ['403 with retry-after', { status: 403, headers: { 'retry-after': '60' } }, 'rate_limited'],
  [
    '403 with no rate left',
    { status: 403, headers: { 'x-ratelimit-remaining': '0' } },
    'rate_limited',
  ],
  [
    '403 about the rate limit',
    { status: 403, body: { message: 'You have exceeded a secondary rate limit.' } },
    'rate_limited',
  ],
  [
    '403 about the Rate Limit',
    { status: 403, body: { message: 'API Rate Limit exceeded' } },
    'rate_limited',
  ],
  ['404', { status: 404 }, 'not_found'],
  ['409', { status: 409 }, 'not_found'],
  ['410', { status: 410 }, 'not_found'],
  ['422', { status: 422 }, 'not_found'],
  [
    '429 with rate left',
    { status: 429, headers: { 'x-ratelimit-remaining': '10' } },
    'rate_limited',
  ],
  ['500', { status: 500 }, 'unreachable'],
  ['503', { status: 503 }, 'unreachable'],
];

test.each(STATUSES)('GitHub answers %s', async (_what, answer, status) => {
  github.answer('/user/repos', answer);
  const result = await githubGet(LOGIN, '/user/repos');
  if (status === 'ok') expect(result).toStrictEqual({ status, body: answer.body ?? {} });
  else expect(result).toStrictEqual({ status });
});

test('an answer without a body is not logged as a failed request', async () => {
  github.answer('/user/repos', { status: 204, rawBody: '' });
  expect(await githubGet(LOGIN, '/user/repos')).toStrictEqual({ status: 'unreachable' });
  expect(warn).not.toHaveBeenCalled();
});

test('a network failure is logged with its code only', async () => {
  const gone = await createStandInGithub();
  await gone.close();
  const getFromGone = createGithubGet({ apiUrl: gone.url });

  expect(await getFromGone(LOGIN, '/user/repos')).toStrictEqual({ status: 'unreachable' });
  expect(warn.mock.calls).toStrictEqual([['A request to GitHub failed (ECONNREFUSED)']]);
});

test('GitHub has 20 seconds to begin its answer', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const arrived = Promise.withResolvers<void>();
  github.answer('/user/repos', () => {
    arrived.resolve();
    return { delayMilliseconds: 3 * TIME_LIMIT_MILLISECONDS };
  });
  const settled = vi.fn();
  const result = githubGet(LOGIN, '/user/repos').finally(settled);
  await arrived.promise;

  await vi.advanceTimersByTimeAsync(TIME_LIMIT_MILLISECONDS - 1);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(await result).toStrictEqual({ status: 'unreachable' });
  expect(warn.mock.calls).toStrictEqual([['A request to GitHub failed (TimeoutError)']]);
});

test('GitHub has the same 20 seconds to end its answer', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  // Fewer bytes than the header promises, so the rest never comes.
  github.answer('/user/repos', { headers: { 'content-length': '100' }, rawBody: '[' });
  const fetched = vi.spyOn(globalThis, 'fetch');
  const result = githubGet(LOGIN, '/user/repos');
  await fetched.mock.results[0]?.value;

  await vi.advanceTimersByTimeAsync(TIME_LIMIT_MILLISECONDS);
  expect(await result).toStrictEqual({ status: 'unreachable' });
  expect(warn.mock.calls).toStrictEqual([['A request to GitHub failed (TimeoutError)']]);
});

test('a piece of an answer gives GitHub no more time', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const pieces = new EventEmitter();
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    const response = await realFetch(url, options);
    const watched = new TransformStream({
      transform(piece, controller) {
        controller.enqueue(piece);
        pieces.emit('read');
      },
    });
    return new Response(response.body?.pipeThrough(watched), response);
  });
  const answering = Promise.withResolvers<ServerResponse>();
  const getInPieces = await openServerThat((response) => {
    response.write('[');
    answering.resolve(response);
  });

  const firstPiece = once(pieces, 'read');
  const settled = vi.fn();
  const result = getInPieces(LOGIN, '/user/repos').finally(settled);
  await firstPiece;
  await vi.advanceTimersByTimeAsync(12_000);

  const secondPiece = once(pieces, 'read');
  (await answering.promise).write('1');
  await secondPiece;
  await vi.advanceTimersByTimeAsync(TIME_LIMIT_MILLISECONDS - 12_000 - 1);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(await result).toStrictEqual({ status: 'unreachable' });
  expect(warn.mock.calls).toStrictEqual([['A request to GitHub failed (TimeoutError)']]);
});

test('an answer that breaks off is not read, also when what came is JSON', async () => {
  const getBrokenOff = await openServerThat((response) => {
    response.writeHead(200, { 'content-length': '100' });
    response.write('[]', () => response.socket?.destroy());
  });
  expect(await getBrokenOff(LOGIN, '/user/repos')).toStrictEqual({ status: 'unreachable' });
  expect(warn.mock.calls).toStrictEqual([['A request to GitHub failed (UND_ERR_SOCKET)']]);
});

test('an answer leaves no timer behind', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  github.answer('/user/repos', { body: [] });
  const cleared = vi.spyOn(globalThis, 'clearTimeout');
  const started = vi.spyOn(globalThis, 'setTimeout');
  await githubGet(LOGIN, '/user/repos');
  const timer = started.mock.calls.findIndex((call) => call[1] === TIME_LIMIT_MILLISECONDS);
  expect(cleared).toHaveBeenCalledWith(started.mock.results[timer]?.value);
});

test('an answer of 30,000,000 bytes is read and one of a byte more is not', async () => {
  // The two quotation marks belong to the bytes.
  const text = 'a'.repeat(ANSWER_BYTES_LIMIT - 2);
  github.answer('/largest', { rawBody: `"${text}"` });
  github.answer('/too-large', { rawBody: `"${text}a"` });

  const largest = await githubGet(LOGIN, '/largest');
  // Compared as a boolean, because a failure would print 30 million characters.
  expect(largest.status === 'ok' && largest.body === text).toBe(true);
  expect(await githubGet(LOGIN, '/too-large')).toStrictEqual({ status: 'unreachable' });
  expect(warn.mock.calls).toStrictEqual([['An answer of GitHub was too large to read']]);
});

test('a letter cut between two pieces of an answer is read whole', async () => {
  // Three bytes each, which no usual size of a piece is a multiple of.
  const text = '€'.repeat(500_000);
  github.answer('/user/repos', { rawBody: `"${text}"` });
  const result = await githubGet(LOGIN, '/user/repos');
  expect(result.status === 'ok' && result.body === text).toBe(true);
});

test('a path stays on its host', async () => {
  const second = await openSecondServer();
  const secondHost = new URL(second.url).host;
  const fetched = vi.spyOn(globalThis, 'fetch');
  const paths = [
    '',
    '/',
    'user/repos',
    second.url,
    `//${secondHost}/user`,
    `/\\${secondHost}/user`,
    `\\\\${secondHost}/user`,
    `@${secondHost}/user`,
    `.${secondHost}/user`,
    '/repos/../user',
    '/repos/..',
    '/repos/..%2Fuser',
    '/repos/%2e%2e%2Fuser',
    '/repos/..%5Cuser',
    '/repos/a%2F..%2Fuser',
    '/repos/a%5C..',
    '/repos/%2e%2e/user',
    '/repos/.%2E/user',
    '/repos/./user',
    '/repos//user',
    '/repos/',
    '/user?page=2',
    '/user#top',
    '/user\n',
    '/us\ner',
    '/us\ter',
    '/us\u0000er',
    '/us\u007fer',
    ' /user',
    '/us er',
  ];
  for (const path of paths) {
    await expect(githubGet(LOGIN, path), JSON.stringify(path)).rejects.toStrictEqual(
      new Error('A path for GitHub is not in the form the code helper sends'),
    );
  }
  expect(fetched).not.toHaveBeenCalled();
  expect(github.requests).toHaveLength(0);
  expect(second.requests).toHaveLength(0);
});

test('two dots inside a name are sent as they are', async () => {
  const paths = ['/repos/o/a..b', '/repos/o/a..', '/repos/o/..b', '/repos/o/...', '/o/fix%2Fa..b'];
  for (const path of paths) {
    github.answer(path, { body: [] });
    expect(await githubGet(LOGIN, path), path).toStrictEqual({ status: 'ok', body: [] });
  }
  expect(github.requests.map((request) => request.path)).toStrictEqual(paths);
});

test('a login does not follow a redirect', async () => {
  const second = await openSecondServer();
  const headers = { location: `${second.url}/user/repos` };
  second.answer('/user/repos', { body: [] });

  github.answer('/moved', { status: 301, headers });
  expect(await githubGet(LOGIN, '/moved')).toStrictEqual({ status: 'not_found' });
  github.answer('/elsewhere', { status: 302, headers });
  expect(await githubGet(LOGIN, '/elsewhere')).toStrictEqual({ status: 'unreachable' });

  expect(github.requests).toHaveLength(2);
  expect(second.requests).toStrictEqual([]);
});

test('a login is never shown', async () => {
  const logged = [warn];
  for (const name of ['log', 'info', 'error', 'debug'] as const) {
    logged.push(vi.spyOn(console, name).mockImplementation(() => {}));
  }
  const seen: unknown[] = [];

  for (const status of [200, 301, 401, 403, 404, 429, 500]) {
    github.answer('/echo', ({ headers }) => ({
      status,
      statusText: `Refused ${headers.authorization}`,
      headers: { 'x-echo': `${headers.authorization}` },
      body: { message: `rate limit of ${headers.authorization}`, headers },
    }));
    seen.push(await githubGet(LOGIN, '/echo'));
  }
  expect(seen[0]).toStrictEqual({ status: 'unreachable' });
  expect(warn.mock.calls).toStrictEqual([['An answer of GitHub held the login and was dropped']]);

  github.answer('/echo', ({ headers }) => ({ rawBody: `not JSON: ${headers.authorization}` }));
  seen.push(await githubGet(LOGIN, '/echo'));
  // `fetch` names a header it refuses in its error.
  const unfit = { ...LOGIN, token: `${LOGIN.token}\n` };
  seen.push(await githubGet({ ...LOGIN, token: `${LOGIN.token}\u0000` }, '/echo'));
  seen.push(await githubGet(unfit, '/echo'));
  seen.push(await githubGet(LOGIN, `/${LOGIN.token}?`).catch((error: unknown) => error));

  const calls = logged.flatMap((spy) => spy.mock.calls);
  expect(calls.length).toBeGreaterThan(1);
  expect(inspect([seen, calls], { depth: 10, showHidden: true })).not.toContain(LOGIN.token);
});

// None of these can open a connection or start a program.
const ALLOWED_MODULES = [
  'node:crypto',
  'node:events',
  'node:fs',
  'node:fs/promises',
  'node:path',
  'node:stream',
  'node:stream/promises',
  'node:url',
];
// The last one loads a module without an import.
const REFUSED_NAMES = ['fetch', 'WebSocket', 'EventSource', 'getBuiltinModule'];

type CodeNode = { type: string; [member: string]: unknown };
type ImportNode = CodeNode & {
  source: { value?: unknown };
  specifiers?: { imported?: { name?: string }; importKind?: string }[];
};

/** Every node of parsed code. Comments are not among them, and quoted text is no `Identifier`. */
function* nodesIn(value: unknown): Generator<CodeNode> {
  if (typeof value !== 'object' || value === null) return;
  if ('type' in value && typeof value.type === 'string') yield value as CodeNode;
  for (const member of Object.values(value)) yield* nodesIn(member);
}

/** The name in `fetch(url)`, `{ fetch }`, `globalThis.fetch` and `globalThis['fetch']`. */
function nameUsedBy(node: CodeNode): string {
  if (node.type === 'Identifier') return String(node.name);
  if (node.type !== 'MemberExpression') return '';
  return String((node.property as { value?: unknown }).value);
}

/** True for `fetch(url, { method: 'GET' })`, where nothing in the options can put in another method. */
function isGetCall(node: CodeNode): boolean {
  if (node.type !== 'CallExpression' || nameUsedBy(node.callee as CodeNode) !== 'fetch')
    return false;
  const [, options] = node.arguments as [CodeNode?, CodeNode?];
  if (options?.type !== 'ObjectExpression') return false;
  const members = options.properties as CodeNode[];
  // A `...rest` or a `[name]` can hold the method, and the last one of two counts.
  if (members.some(({ type, computed }) => type !== 'Property' || computed)) return false;
  const methods = members.filter(({ key }) => {
    const { name, value } = key as { name?: string; value?: unknown };
    return (name ?? value) === 'method';
  });
  return (
    methods.length === 1 && (methods[0]?.value as { value?: unknown } | undefined)?.value === 'GET'
  );
}

/** False for `import type` and `import('node:http').Server`, which are gone when the code runs. */
function loadsModule(node: CodeNode): node is ImportNode {
  if (node.importKind === 'type' || node.exportKind === 'type') return false;
  if (node.type === 'ImportExpression' || node.type === 'ImportDeclaration') return true;
  return node.type.startsWith('Export') && Boolean(node.source);
}

function mayLoad(node: ImportNode, file: string): boolean {
  const module = node.source.value;
  // A name that is put together while the code runs cannot be checked.
  if (typeof module !== 'string') return false;
  if (ALLOWED_MODULES.includes(module)) return true;
  if (module === 'node:child_process') return file === 'git-runner.ts';
  if (module === 'node:http') return node.type === 'ImportDeclaration' && takesOnlyServer(node);
  // The scan sees only the files in the folder, and not the tests among them.
  const isOwnFile = /^\.\.?\/.*(?<!\.test)\.ts$/.test(module);
  return isOwnFile && resolve('/src', dirname(file), module).startsWith('/src/');
}

function takesOnlyServer(node: ImportNode): boolean {
  const values = (node.specifiers ?? []).filter((specifier) => specifier.importKind !== 'type');
  return values.every((specifier) => specifier.imported?.name === 'createServer');
}

/** The rules that keep every request in `github.ts`, which only sends GET, and what breaks them. */
async function brokenRequestRules(folder: string): Promise<string[]> {
  // A set, because `{ fetch }` holds the name twice.
  const broken = new Set<string>();
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory() || entry.name.endsWith('.test.ts')) continue;
    const path = join(entry.parentPath, entry.name);
    const file = relative(folder, path);
    if (!file.endsWith('.ts')) {
      broken.add(`${file} is not a .ts file`);
      continue;
    }
    const nodes = [...nodesIn(parseAst(await readFile(path, 'utf8'), { lang: 'ts' }))];
    const fetches = nodes.filter((node) => nameUsedBy(node) === 'fetch');
    if (file === 'github.ts' && fetches.length !== nodes.filter(isGetCall).length) {
      broken.add('github.ts uses fetch for more than a GET');
    }
    for (const node of nodes) {
      const name = nameUsedBy(node);
      const isFetchInGithubFile = file === 'github.ts' && name === 'fetch';
      if (REFUSED_NAMES.includes(name) && !isFetchInGithubFile) broken.add(`${file} uses ${name}`);
      if (loadsModule(node) && !mayLoad(node, file)) broken.add(`${file} loads a refused module`);
    }
  }
  return [...broken].sort();
}

test("the helper's code holds no request that writes", async () => {
  expect(await brokenRequestRules(import.meta.dirname)).toStrictEqual([]);

  const folder = await mkdtemp(join(tmpdir(), 'request-rules-'));
  cleanups.push(() => rm(folder, { recursive: true }));
  await mkdir(join(folder, 'inner'));
  const loads = 'loads a refused module';
  const planted: [name: string, code: string, broken?: string][] = [
    ['github.ts', "await fetch(url, { method: 'GET', headers });"],
    ['git-runner.ts', "import { spawn } from 'node:child_process';\nspawn('git', ['fetch']);"],
    ['skipped.test.ts', "import { request } from 'node:https'; await fetch(url);"],
    ['server.ts', "import { createServer, type Server } from 'node:http';"],
    ['types.ts', "import type { Server } from 'node:https';\nlet a: import('node:http').Server;"],
    ['words.ts', "// fetch(url)\nprefetch('fetch', { 'fetch.fsckObjects': /'/ }); /* WebSocket */"],
    ['files.ts', "import { join } from 'node:path';\nexport { a } from './inner/own.ts';"],
    ['inner/own.ts', "import { words } from '../words.ts';"],

    ['call.ts', "await fetch(url, { method: 'POST' });", 'uses fetch'],
    ['global.ts', 'await globalThis.fetch(url);', 'uses fetch'],
    ['quoted.ts', "await globalThis['fetch'](url);", 'uses fetch'],
    ['called.ts', 'await fetch.call(undefined, url);', 'uses fetch'],
    ['handed.ts', 'createSender({ fetch });', 'uses fetch'],
    ['renamed.ts', 'const send = fetch;', 'uses fetch'],
    ['optional.ts', 'await fetch?.(url);', 'uses fetch'],
    ['after-quote.ts', "const quote = /'/; fetch(url); const other = /'/;", 'uses fetch'],
    ['inner/github.ts', 'await fetch(url);', 'uses fetch'],
    ['socket.ts', 'new WebSocket(url);', 'uses WebSocket'],
    ['events.ts', 'new EventSource(url);', 'uses EventSource'],
    ['built-in.ts', "process.getBuiltinModule('node:https');", 'uses getBuiltinModule'],

    ['https.ts', "import { request } from 'node:https';", loads],
    ['http2.ts', "import { connect } from 'node:http2';", loads],
    ['net.ts', "import { connect } from 'node:net';", loads],
    ['tls.ts', "const { connect } = await import('node:tls');", loads],
    ['dgram.ts', "import { createSocket } from 'node:dgram';", loads],
    ['inner-http.ts', "import { ClientRequest } from '_http_client';", loads],
    ['package.ts', "import { request } from 'undici';", loads],
    ['joined.ts', "await import('node:' + name);", loads],
    ['passed-on.ts', "export { request } from 'node:https';", loads],
    ['all-passed-on.ts', "export * from 'node:http';", loads],
    ['program.ts', "import { spawn } from 'node:child_process';", loads],
    ['inner/git-runner.ts', "import { spawn } from 'node:child_process';", loads],
    ['http-request.ts', "import { createServer, request } from 'node:http';", loads],
    ['http-renamed.ts', "import { request as createServer } from 'node:http';", loads],
    ['http-default.ts', "import http from 'node:http';", loads],
    ['http-all.ts', "import * as http from 'node:http';", loads],
    ['http-later.ts', "const { request } = await import('node:http');", loads],
    ['http-short.ts', "import http from 'http';", loads],
    ['uses-a-test.ts', "import { send } from './skipped.test.ts';", loads],
    ['outside.ts', "import { send } from '../server/send.ts';", loads],

    ['module.mts', '', 'is not a .ts file'],
    ['script.js', '', 'is not a .ts file'],
  ];
  for (const [name, code] of planted) await writeFile(join(folder, name), code);

  const expected = planted.filter(([, , broken]) => broken !== undefined);
  expect(await brokenRequestRules(folder)).toStrictEqual(
    expected.map(([name, , broken]) => `${name} ${broken}`).sort(),
  );
});

test.each([
  "await fetch(url, { method: 'GET' }); await fetch(url, { method: 'POST' });",
  "await fetch(url, { 'method': 'DELETE' });",
  'await fetch(url, { method });',
  "await fetch(url, { method: 'GET', ...options });",
  "await fetch(url, { method: 'GET', ['method']: 'PUT' });",
  "await fetch(url, { method: 'GET', method: 'PATCH' });",
  'await fetch(url, options);',
  'await fetch(request);',
  "const send = fetch; await fetch(url, { method: 'GET' });",
  "await globalThis['fetch'](url, { method: 'POST' });",
])('the file of the requests may not hold %j', async (code) => {
  const folder = await mkdtemp(join(tmpdir(), 'only-get-'));
  cleanups.push(() => rm(folder, { recursive: true }));
  await writeFile(join(folder, 'github.ts'), code);
  expect(await brokenRequestRules(folder)).toStrictEqual([
    'github.ts uses fetch for more than a GET',
  ]);
});
