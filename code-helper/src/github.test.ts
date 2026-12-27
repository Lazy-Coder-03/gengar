import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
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
    '/repos/a..b',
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

const TYPES_OF_HTTP = /import type [^'";]+ from 'node:http'/g;
const SERVER_OF_HTTP = /import \{((?:\s*(?:createServer|type \w+),?)+)\s*\} from 'node:http'/g;
// As in `import('node:http').Server`. A module loaded while the code runs has no such member.
const TYPE_IN_PLACE = /import\('node:http'\)\.[A-Z]/g;

/** The rules that keep every request in `github.ts`, which only sends GET, and what breaks them. */
async function brokenRequestRules(folder: string): Promise<string[]> {
  const broken: string[] = [];
  const names = await readdir(folder, { recursive: true });
  for (const name of names.sort()) {
    if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue;
    const code = await readFile(join(folder, name), 'utf8');
    if (name !== 'github.ts' && /\bfetch\(/.test(code)) broken.push(`${name} calls fetch`);
    if (/['"`](node:)?(https|http2|net|tls)['"`]/.test(code)) {
      broken.push(`${name} imports a module that opens connections`);
    }
    const otherUses = code
      .replaceAll(TYPES_OF_HTTP, '')
      .replaceAll(SERVER_OF_HTTP, '')
      .replaceAll(TYPE_IN_PLACE, '');
    if (/['"`](node:)?http['"`]/.test(otherUses)) {
      broken.push(`${name} imports more of node:http than its server`);
    }
  }
  return broken;
}

test("the helper's code holds no request that writes", async () => {
  expect(await brokenRequestRules(import.meta.dirname)).toStrictEqual([]);

  const folder = await mkdtemp(join(tmpdir(), 'request-rules-'));
  cleanups.push(() => rm(folder, { recursive: true }));
  await mkdir(join(folder, 'inner'));
  const connects = 'imports a module that opens connections';
  const usesHttp = 'imports more of node:http than its server';
  const planted: [name: string, code: string, broken?: string][] = [
    ['github.ts', 'await fetch(url);'],
    ['a.test.ts', "import { request } from 'node:https'; await fetch(url);"],
    ['b-server.ts', "import { createServer, type Server } from 'node:http';"],
    ['c-server.ts', "import {\n  createServer,\n  type Server,\n} from 'node:http';"],
    ['d-types.ts', "import type { Server } from 'node:http';\nlet a: import('node:http').Server;"],
    ['e-names.ts', "store.fetched(1); prefetch(2); const net = 'fetch_failed';"],
    ['f.ts', "await fetch(url, { method: 'POST' });", 'calls fetch'],
    ['g.ts', 'await globalThis.fetch(url);', 'calls fetch'],
    ['h.ts', "import { request } from 'node:https';", connects],
    ['i.ts', "import { connect } from 'node:http2';", connects],
    ['j.ts', "import { connect } from 'node:net';", connects],
    ['k.ts', "const { connect } = await import('node:tls');", connects],
    ['l.ts', "import { request } from 'node:http';", usesHttp],
    ['m.ts', "import { createServer, request } from 'node:http';", usesHttp],
    ['n.ts', "import http from 'node:http';", usesHttp],
    ['o.ts', "import * as http from 'node:http';", usesHttp],
    ['p.ts', "const { request } = await import('node:http');", usesHttp],
    ['q.ts', "import type { Server } from 'node:http';\nimport http from 'http';", usesHttp],
    ['inner/github.ts', 'await fetch(url);', 'calls fetch'],
  ];
  for (const [name, code] of planted) await writeFile(join(folder, name), code);

  const expected = planted.filter(([, , broken]) => broken !== undefined);
  expect((await brokenRequestRules(folder)).sort()).toStrictEqual(
    expected.map(([name, , broken]) => `${name} ${broken}`).sort(),
  );
});
