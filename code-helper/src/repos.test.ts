import { beforeEach, expect, test } from 'vitest';
import { createRepos } from './repos.ts';
import type { GithubGet, GithubResult, LiveBranch, Login, Repo, Repos } from './types.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const START = Date.parse('2030-01-01T00:00:00Z');

const PERSONAL: Login = { account: 'personal', token: 'not_a_real_login_1' };
const WORK: Login = { account: 'work', token: 'not_a_real_login_2' };
const SECOND_WORK: Login = { account: 'work', token: 'not_a_real_login_3' };

const LIVE_BRANCHES = new Map<string, LiveBranch>([
  ['example-owner/shop', 'release'],
  ['example-owner/board', 'next'],
  ['example-owner/app', { isNewest: true }],
]);

const UNREACHABLE: GithubResult = { status: 'unreachable' };
const REFUSED: GithubResult = { status: 'login_refused' };

type Request = { login: Login; path: string; query: Record<string, string> };

let time: number;
let requests: Request[];
/** What `/user/repos` gives each login. */
let rowsOf: Map<Login, unknown[]>;
/** The date of the newest commit of each branch of `app`. */
let branchDates: Record<string, string>;
/** Runs before each answer. What it returns is the answer in place of the usual one. */
let intercept: (request: Request) => GithubResult | undefined | Promise<GithubResult | undefined>;

beforeEach(() => {
  time = START;
  requests = [];
  rowsOf = new Map();
  branchDates = {};
  intercept = () => undefined;
});

const githubGet: GithubGet = async (login, path, query = {}) => {
  const request = { login, path, query };
  requests.push(request);
  const intercepted = await intercept(request);
  if (intercepted !== undefined) return intercepted;
  if (path === '/user/repos') return { status: 'ok', body: pageOf(rowsOf.get(login) ?? [], query) };

  const names = Object.keys(branchDates);
  if (path === '/repos/example-owner/app/branches') {
    const rows = names.map((name, index) => ({ name, commit: { sha: commitOf(index) } }));
    return { status: 'ok', body: pageOf(rows, query) };
  }
  const index = names.findIndex(
    (_, position) => path === `/repos/example-owner/app/git/commits/${commitOf(position)}`,
  );
  const date = branchDates[names[index] ?? ''];
  if (date === undefined) return { status: 'not_found' };
  return { status: 'ok', body: { author: { date: '2031-01-01T00:00:00Z' }, committer: { date } } };
};

function pageOf(rows: unknown[], query: Record<string, string>): unknown[] {
  const size = Number(query.per_page);
  const start = (Number(query.page ?? 1) - 1) * size;
  return rows.slice(start, start + size);
}

function commitOf(index: number): string {
  return index.toString(16).padStart(40, '0');
}

/** A repo as GitHub lists it, with some of the members the helper has no use for. */
function row(name: string, members: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1,
    full_name: `example-owner/${name}`,
    default_branch: 'main',
    private: true,
    archived: false,
    pushed_at: '2029-12-31T10:00:00Z',
    clone_url: 'https://github.com/example-owner/example.git',
    ...members,
  };
}

function manyRows(count: number): unknown[] {
  return Array.from({ length: count }, (_, index) => row(`repo-${index + 1}`));
}

function reposFor(...logins: Login[]): Repos {
  const now = () => new Date(time);
  return createRepos({ logins, liveBranches: LIVE_BRANCHES, githubGet, now });
}

async function namesIn(repos: Repos): Promise<string[]> {
  return (await repos.list()).repos.map((repo) => repo.repo.replace('example-owner/', ''));
}

function find(repos: Repos, name: string): ReturnType<Repos['find']> {
  return repos.find(`example-owner/${name}`);
}

/** The refusal, or the login that opens the repo. */
async function outcome(repos: Repos, name: string): Promise<unknown> {
  const found = await find(repos, name);
  return 'refusal' in found ? found.refusal : found.login;
}

function firstPagesAsked(login: Login): number {
  return requests.filter((request) => request.login === login && request.query.page === '1').length;
}

/** Holds back the answers to `login` until `release` is called. */
function holdAnswersTo(login: Login): { release: () => void } {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  intercept = (request) => (request.login === login ? promise : undefined);
  return { release: () => resolve(undefined) };
}

test('the list holds the repos of every login, with the members of a repo only', async () => {
  rowsOf.set(PERSONAL, [row('one', { private: false, archived: true })]);
  rowsOf.set(WORK, [row('two', { default_branch: 'trunk', pushed_at: null })]);

  expect(await reposFor(PERSONAL, WORK).list()).toStrictEqual({
    repos: [
      {
        account: 'work',
        repo: 'example-owner/two',
        defaultBranch: 'trunk',
        liveBranch: 'trunk',
        isPrivate: true,
        isArchived: false,
        pushedAt: '',
      },
      {
        account: 'personal',
        repo: 'example-owner/one',
        defaultBranch: 'main',
        liveBranch: 'main',
        isPrivate: false,
        isArchived: true,
        pushedAt: '2029-12-31T10:00:00Z',
      },
    ] satisfies Repo[],
    accounts: [
      { account: 'personal', state: 'listed' },
      { account: 'work', state: 'listed' },
    ],
  });
  const query = {
    affiliation: 'owner,collaborator,organization_member',
    per_page: '100',
    page: '1',
  };
  expect(requests).toStrictEqual([
    { login: PERSONAL, path: '/user/repos', query },
    { login: WORK, path: '/user/repos', query },
  ]);
});

test.each([
  [99, 1],
  [100, 2],
  [201, 3],
])('a login with %i repos is listed in %i pages', async (count, pages) => {
  rowsOf.set(PERSONAL, manyRows(count));

  expect(await namesIn(reposFor(PERSONAL))).toHaveLength(count);
  const asked = requests.map((request) => request.query.page);
  expect(asked).toStrictEqual(Array.from({ length: pages }, (_, index) => String(index + 1)));
});

test('a listing ends at its 100th page, and one that would go on has failed', async () => {
  rowsOf.set(PERSONAL, manyRows(9_999));
  rowsOf.set(WORK, manyRows(10_000));

  const { accounts } = await reposFor(PERSONAL, WORK).list();
  expect(accounts).toStrictEqual([
    { account: 'personal', state: 'listed' },
    { account: 'work', state: 'github_unreachable' },
  ]);
  const pagesOfWork = requests.filter(({ login }) => login === WORK).map(({ query }) => query.page);
  expect(pagesOfWork).toHaveLength(100);
  expect(pagesOfWork.at(-1)).toBe('100');
});

test('a repo that two logins of an account give is listed once, under the first', async () => {
  rowsOf.set(WORK, [row('shared')]);
  rowsOf.set(SECOND_WORK, [row('Shared'), row('other')]);
  const repos = reposFor(WORK, SECOND_WORK);

  expect(await namesIn(repos)).toStrictEqual(['shared', 'other']);
  expect(await outcome(repos, 'shared')).toBe(WORK);
  expect(await outcome(repos, 'other')).toBe(SECOND_WORK);
});

test.each([
  ['first', [WORK, PERSONAL]],
  ['last', [PERSONAL, WORK]],
])('a repo that both accounts list is a work repo when the work login is %s', async (_, logins) => {
  rowsOf.set(PERSONAL, [row('Shop'), row('own')]);
  rowsOf.set(WORK, [row('shop')]);
  const repos = reposFor(...logins);

  const { repos: listed } = await repos.list();
  expect(listed.map(({ account, repo }) => [account, repo])).toStrictEqual([
    ['work', 'example-owner/shop'],
    ['personal', 'example-owner/own'],
  ]);
  expect(await find(repos, 'shop')).toMatchObject({
    repo: { account: 'work', liveBranch: 'release' },
    login: WORK,
  });
});

test('a repo that a personal login gives twice stays a personal one', async () => {
  rowsOf.set(PERSONAL, [row('one'), row('one')]);

  expect((await reposFor(PERSONAL, WORK).list()).repos).toMatchObject([{ account: 'personal' }]);
});

test('a repo in the old rows of a work login stays a work repo, with a login that works', async () => {
  for (const login of [WORK, SECOND_WORK]) rowsOf.set(login, [row('Board')]);
  rowsOf.set(PERSONAL, [row('Board'), row('own')]);
  const repos = reposFor(PERSONAL, WORK, SECOND_WORK);
  await repos.list();
  const workRepo = { account: 'work', liveBranch: 'next' };

  // Another work login comes before the personal one.
  time += 10 * MINUTE;
  let failing = [WORK];
  intercept = ({ login }) => (failing.includes(login) ? REFUSED : undefined);
  expect(await find(repos, 'board')).toMatchObject({ repo: workRepo, login: SECOND_WORK });

  time += 10 * MINUTE;
  failing = [WORK, SECOND_WORK];
  expect(await find(repos, 'board')).toMatchObject({ repo: workRepo, login: PERSONAL });
  expect((await repos.list()).repos).toMatchObject([workRepo, { account: 'personal' }]);

  time += 10 * MINUTE;
  failing = [PERSONAL, WORK, SECOND_WORK];
  expect(await find(repos, 'board')).toMatchObject({ repo: workRepo, login: WORK });
});

test('a repo that the work logins list no longer is a personal one', async () => {
  rowsOf.set(PERSONAL, [row('board')]);
  rowsOf.set(WORK, [row('board')]);
  const repos = reposFor(PERSONAL, WORK);
  await repos.list();

  time += 10 * MINUTE;
  rowsOf.set(WORK, []);
  expect(await find(repos, 'board')).toMatchObject({
    repo: { account: 'personal', liveBranch: 'next' },
    login: PERSONAL,
  });
});

test('a row whose name or default branch is not in a known form is left out', async () => {
  rowsOf.set(PERSONAL, [
    row('bad', { full_name: '../../etc' }),
    row('bad', { full_name: 'example-owner/..' }),
    row('bad', { full_name: undefined }),
    row('bad', { default_branch: '--upload-pack=x' }),
    row('bad', { default_branch: null }),
    null,
    'text',
    row('good'),
  ]);

  expect(await namesIn(reposFor(PERSONAL))).toStrictEqual(['good']);
});

test('the rows that are left out still count for the length of a page', async () => {
  rowsOf.set(PERSONAL, [null, ...manyRows(99), row('on-page-two')]);

  expect(await namesIn(reposFor(PERSONAL))).toContain('on-page-two');
});

test.each<[GithubResult, string]>([
  [{ status: 'login_refused' }, 'login_refused'],
  [{ status: 'forbidden' }, 'login_refused'],
  [{ status: 'rate_limited' }, 'rate_limited'],
  [{ status: 'unreachable' }, 'github_unreachable'],
  [{ status: 'not_found' }, 'github_unreachable'],
  [{ status: 'ok', body: { message: 'no list' } }, 'github_unreachable'],
  [{ status: 'ok', body: null }, 'github_unreachable'],
])('an answer %j to a listing gives the state %s, also as a refusal', async (answer, state) => {
  rowsOf.set(PERSONAL, [row('one')]);
  intercept = ({ login }) => (login === WORK ? answer : undefined);
  const repos = reposFor(PERSONAL, WORK);

  const { accounts } = await repos.list();
  expect(accounts).toStrictEqual([
    { account: 'personal', state: 'listed' },
    { account: 'work', state },
  ]);
  expect(await find(repos, 'unknown')).toStrictEqual({ refusal: state });
});

test('the list over time: it is kept 10 minutes and then asked again', async () => {
  rowsOf.set(PERSONAL, [row('one')]);
  const repos = reposFor(PERSONAL);
  await repos.list();
  rowsOf.set(PERSONAL, [row('one'), row('two')]);

  time = START + 10 * MINUTE - 1;
  expect(await namesIn(repos)).toStrictEqual(['one']);
  expect(await outcome(repos, 'one')).toBe(PERSONAL);
  expect(requests).toHaveLength(1);

  time = START + 10 * MINUTE;
  expect(await namesIn(repos)).toStrictEqual(['one', 'two']);
  expect(requests).toHaveLength(2);
});

test('the list over time: a clock that goes back does not keep the list longer', async () => {
  rowsOf.set(PERSONAL, [row('one')]);
  const repos = reposFor(PERSONAL);
  await repos.list();
  rowsOf.set(PERSONAL, [row('two')]);

  time = START - 24 * HOUR;
  expect(await namesIn(repos)).toStrictEqual(['two']);
  const asked = requests.length;
  expect(await namesIn(repos)).toStrictEqual(['two']);
  expect(requests).toHaveLength(asked);
});

test('the list over time: a slow listing is as old as its start', async () => {
  const repos = reposFor(PERSONAL);
  intercept = () => {
    time += 9 * MINUTE;
    return undefined;
  };
  await repos.list();
  expect(requests).toHaveLength(1);

  time += MINUTE;
  await repos.list();
  expect(requests).toHaveLength(2);
});

test('the list over time: a listing that fails on a later page keeps the last good rows', async () => {
  rowsOf.set(PERSONAL, [...manyRows(100), row('last')]);
  const repos = reposFor(PERSONAL, WORK);
  await repos.list();

  time += 10 * MINUTE;
  rowsOf.set(PERSONAL, [row('new'), ...manyRows(99), row('last')]);
  intercept = ({ query }) => (query.page === '2' ? UNREACHABLE : undefined);
  const failed = await repos.list();
  expect(failed.accounts[0]).toStrictEqual({ account: 'personal', state: 'github_unreachable' });
  expect(failed.repos).toHaveLength(101);
  expect(await outcome(repos, 'last')).toBe(PERSONAL);
  expect(await outcome(repos, 'new')).toBe('github_unreachable');

  time += MINUTE;
  intercept = () => undefined;
  expect(await outcome(repos, 'new')).toBe(PERSONAL);
  expect(await outcome(repos, 'repo-100')).toBe('not_in_list');
});

test('the list over time: a failed listing is asked again after a minute', async () => {
  rowsOf.set(PERSONAL, [row('one')]);
  const repos = reposFor(PERSONAL);
  intercept = () => UNREACHABLE;
  expect((await repos.list()).accounts[0]?.state).toBe('github_unreachable');
  intercept = () => undefined;

  time += MINUTE - 1;
  expect((await repos.list()).accounts[0]?.state).toBe('github_unreachable');
  expect(requests).toHaveLength(1);

  time += 1;
  expect((await repos.list()).accounts[0]?.state).toBe('listed');
  expect(await namesIn(repos)).toStrictEqual(['one']);
});

test('the list over time: one refused login of two makes its account refused', async () => {
  rowsOf.set(PERSONAL, [row('own')]);
  rowsOf.set(WORK, [row('of-refused')]);
  rowsOf.set(SECOND_WORK, [row('of-other')]);
  const repos = reposFor(PERSONAL, WORK, SECOND_WORK);
  await repos.list();

  time += 10 * MINUTE;
  intercept = ({ login }) => (login === WORK ? REFUSED : undefined);
  expect((await repos.list()).accounts).toStrictEqual([
    { account: 'personal', state: 'listed' },
    { account: 'work', state: 'login_refused' },
  ]);
  expect(await outcome(repos, 'of-other')).toBe(SECOND_WORK);
  expect(await outcome(repos, 'of-refused')).toBe(WORK);
  expect(await outcome(repos, 'in-neither')).toBe('login_refused');
});

test('the list over time: an account reports its first login that failed', async () => {
  intercept = ({ login }) => (login === WORK ? { status: 'rate_limited' } : REFUSED);

  const { accounts } = await reposFor(WORK, SECOND_WORK).list();
  expect(accounts).toContainEqual({ account: 'work', state: 'rate_limited' });
});

test('the list over time: an account without a login is missing, the other is listed', async () => {
  rowsOf.set(WORK, [row('one')]);
  const repos = reposFor(WORK);

  expect((await repos.list()).accounts).toStrictEqual([
    { account: 'personal', state: 'login_missing' },
    { account: 'work', state: 'listed' },
  ]);
  expect(await outcome(repos, 'one')).toBe(WORK);
  expect(await outcome(repos, 'two')).toBe('login_missing');

  // A minute later the missing login is no reason to list again.
  time += MINUTE;
  await repos.list();
  expect(firstPagesAsked(WORK)).toBe(1);
});

test('find ignores case and answers the spelling of the list', async () => {
  rowsOf.set(PERSONAL, [row('one')]);
  rowsOf.set(WORK, [row('Mixed-Case', { full_name: 'Example-Owner/Mixed-Case' })]);

  const found = await reposFor(PERSONAL, WORK).find('example-OWNER/mixed-case');
  expect(found).toStrictEqual({
    repo: {
      account: 'work',
      repo: 'Example-Owner/Mixed-Case',
      defaultBranch: 'main',
      liveBranch: 'main',
      isPrivate: true,
      isArchived: false,
      pushedAt: '2029-12-31T10:00:00Z',
    } satisfies Repo,
    login: WORK,
  });
});

test('find lists again for an unknown repo, at most once a minute', async () => {
  const repos = reposFor(PERSONAL, WORK);
  await repos.list();
  rowsOf.set(WORK, [row('new')]);

  time += MINUTE - 1;
  expect(await outcome(repos, 'new')).toBe('not_in_list');
  expect(firstPagesAsked(WORK)).toBe(1);

  time += 1;
  expect(await outcome(repos, 'new')).toBe(WORK);
  expect(firstPagesAsked(WORK)).toBe(2);
  expect(await outcome(repos, 'other')).toBe('not_in_list');
  expect(firstPagesAsked(WORK)).toBe(2);
});

test('find makes one listing for an unknown repo when nothing is listed yet', async () => {
  const repos = reposFor(PERSONAL, WORK);

  expect(await outcome(repos, 'unknown')).toBe('not_in_list');
  expect(requests).toHaveLength(2);
});

test('find: two calls at once share one listing', async () => {
  rowsOf.set(PERSONAL, [row('one')]);
  const repos = reposFor(PERSONAL, WORK);

  const outcomes = await Promise.all([outcome(repos, 'one'), outcome(repos, 'two')]);
  expect(outcomes).toStrictEqual([PERSONAL, 'not_in_list']);
  expect(requests).toHaveLength(2);
});

test('find: a call while a listing runs waits for all of it', async () => {
  rowsOf.set(PERSONAL, [row('one')]);
  rowsOf.set(WORK, [row('two')]);
  const repos = reposFor(PERSONAL, WORK);
  const held = holdAnswersTo(WORK);

  const first = outcome(repos, 'unknown');
  const ended: string[] = [];
  const second = outcome(repos, 'two').finally(() => ended.push('second'));
  await new Promise(setImmediate);
  expect(ended).toStrictEqual([]);

  held.release();
  expect(await second).toBe(WORK);
  expect(await first).toBe('not_in_list');
  expect(requests).toHaveLength(2);
});

test('find: a known repo does not wait for a listing that another call started', async () => {
  rowsOf.set(PERSONAL, [row('one')]);
  const repos = reposFor(PERSONAL, WORK);
  await repos.list();
  time += MINUTE;
  const held = holdAnswersTo(WORK);
  const unknown = outcome(repos, 'unknown');
  await new Promise(setImmediate);
  expect(firstPagesAsked(WORK)).toBe(2);

  expect(await outcome(repos, 'one')).toBe(PERSONAL);

  held.release();
  expect(await unknown).toBe('not_in_list');
});

test('find: calls that share a listing that fails all get its failure', async () => {
  const repos = reposFor(PERSONAL, WORK);
  await repos.list();
  time += MINUTE;
  intercept = ({ login }) => (login === PERSONAL ? { status: 'rate_limited' } : undefined);

  const outcomes = await Promise.all([outcome(repos, 'one'), outcome(repos, 'two')]);
  expect(outcomes).toStrictEqual(['rate_limited', 'rate_limited']);
});

test('find: an error in a listing is passed on, and the next call lists again', async () => {
  rowsOf.set(PERSONAL, [row('one')]);
  const repos = reposFor(PERSONAL);
  intercept = () => Promise.reject(new Error('invented'));
  await expect(find(repos, 'one')).rejects.toThrow('invented');

  intercept = () => undefined;
  expect(await outcome(repos, 'one')).toBe(PERSONAL);
});

test('find: a repo that moved to the other login is found with that login', async () => {
  rowsOf.set(PERSONAL, [row('moved')]);
  const repos = reposFor(PERSONAL, WORK);
  expect(await outcome(repos, 'moved')).toBe(PERSONAL);

  time += 10 * MINUTE;
  rowsOf.set(PERSONAL, []);
  rowsOf.set(WORK, [row('moved')]);
  expect(await outcome(repos, 'moved')).toBe(WORK);
});

test('find: a login that lists the repo now is used before one with old rows', async () => {
  rowsOf.set(PERSONAL, [row('moved')]);
  const repos = reposFor(PERSONAL, WORK);
  await repos.list();

  time += 10 * MINUTE;
  rowsOf.set(WORK, [row('moved')]);
  intercept = ({ login }) => (login === PERSONAL ? REFUSED : undefined);
  expect(await outcome(repos, 'moved')).toBe(WORK);
  expect(await namesIn(repos)).toStrictEqual(['moved']);
});

test('find: a repo that moves between the logins during a listing is not called gone', async () => {
  rowsOf.set(WORK, [row('moved')]);
  const repos = reposFor(PERSONAL, WORK);
  await repos.list();

  time += 10 * MINUTE;
  // The first login has answered without the repo when it leaves the second one.
  intercept = async ({ login }) => {
    if (login === WORK) {
      await new Promise(setImmediate);
      rowsOf.set(PERSONAL, [row('moved')]);
      rowsOf.set(WORK, []);
    }
    return undefined;
  };
  expect(await outcome(repos, 'moved')).toBe(PERSONAL);
  // Gone in one listing and personal in the next, so a third one has to agree.
  expect(firstPagesAsked(PERSONAL)).toBe(4);
});

test('find: a repo that slips to a page already read is not called gone', async () => {
  rowsOf.set(PERSONAL, manyRows(150));
  const repos = reposFor(PERSONAL, WORK);
  await repos.list();

  time += 10 * MINUTE;
  // The first row goes away between the two pages, so row 101 becomes row 100.
  intercept = ({ query }) => {
    if (query.page === '2') rowsOf.set(PERSONAL, manyRows(150).slice(1));
    return undefined;
  };
  expect(await outcome(repos, 'repo-101')).toBe(PERSONAL);
  expect(await outcome(repos, 'repo-1')).toBe('not_in_list');
});

test('find: a repo that is gone is listed for twice, and a failure then is the answer', async () => {
  rowsOf.set(PERSONAL, [row('gone')]);
  const repos = reposFor(PERSONAL, WORK);
  await repos.list();
  rowsOf.set(PERSONAL, []);

  time += 10 * MINUTE;
  intercept = ({ login }) => {
    return login === PERSONAL && firstPagesAsked(PERSONAL) === 3 ? UNREACHABLE : undefined;
  };
  expect(await outcome(repos, 'gone')).toBe('github_unreachable');
  expect(firstPagesAsked(PERSONAL)).toBe(3);

  time += MINUTE;
  expect(await outcome(repos, 'gone')).toBe('not_in_list');
  expect(firstPagesAsked(PERSONAL)).toBe(5);
});

/**
 * Gives `login` the 150 repos that `rowsIn` has for each listing, counted from 1. In the listings
 * with these numbers the first repo goes away between the two pages, so the first row of page 2 is
 * on neither.
 */
function slipIn(
  login: Login,
  listingNumbers: number[],
  rowsIn: (listingNumber: number) => unknown[] = () => manyRows(150),
): void {
  intercept = (request) => {
    if (request.login !== login) return undefined;
    const listingNumber = firstPagesAsked(login);
    const rows = rowsIn(listingNumber);
    const slips = request.query.page === '2' && listingNumbers.includes(listingNumber);
    rowsOf.set(login, slips ? rows.slice(1) : rows);
    return undefined;
  };
}

/** Lets page 2 of the listing with this number fail. The rest stays as it was. */
function failSecondPageOf(login: Login, listingNumber: number): void {
  const before = intercept;
  intercept = (request) => {
    const isPage = request.login === login && request.query.page === '2';
    if (isPage && firstPagesAsked(login) === listingNumber) return UNREACHABLE;
    return before(request);
  };
}

test('find: a repo that slips again after a listing that failed is not called gone', async () => {
  rowsOf.set(PERSONAL, manyRows(150));
  const repos = reposFor(PERSONAL, WORK);
  await repos.list();

  time += 10 * MINUTE;
  slipIn(PERSONAL, [2, 4]);
  failSecondPageOf(PERSONAL, 3);
  expect(await outcome(repos, 'repo-101')).toBe('github_unreachable');

  time += MINUTE;
  expect(await outcome(repos, 'repo-101')).toBe(PERSONAL);
  expect(firstPagesAsked(PERSONAL)).toBe(5);
});

test('find: a repo that moves to a login that fails, and slips there, is not called gone', async () => {
  rowsOf.set(PERSONAL, [row('repo-101')]);
  const repos = reposFor(PERSONAL, WORK);
  await repos.list();

  time += 10 * MINUTE;
  rowsOf.set(PERSONAL, []);
  intercept = ({ login }) => (login === WORK ? { status: 'rate_limited' } : undefined);
  expect(await outcome(repos, 'repo-101')).toBe('rate_limited');
  // The login that failed makes the answer uncertain, so a second listing would show nothing.
  expect(firstPagesAsked(PERSONAL)).toBe(2);

  time += MINUTE;
  slipIn(WORK, [3]);
  expect(await outcome(repos, 'repo-101')).toBe(WORK);
});

test('find: a repo that slips in the second listing only is not called gone', async () => {
  rowsOf.set(PERSONAL, [...manyRows(150), row('gone')]);
  const repos = reposFor(PERSONAL, WORK);
  await repos.list();

  time += 10 * MINUTE;
  slipIn(PERSONAL, [3]);
  expect(await outcome(repos, 'repo-101')).toBe(PERSONAL);
  expect(await outcome(repos, 'gone')).toBe('not_in_list');
  expect(firstPagesAsked(PERSONAL)).toBe(4);
});

test('find: a new repo that slips in the second listing is not called unknown', async () => {
  rowsOf.set(PERSONAL, [row('gone')]);
  const repos = reposFor(PERSONAL, WORK);
  await repos.list();

  time += 10 * MINUTE;
  slipIn(PERSONAL, [3]);
  expect(await outcome(repos, 'repo-101')).toBe(PERSONAL);
});

test('find: a repo that leaves the work login and then slips is a personal one, not gone', async () => {
  rowsOf.set(PERSONAL, manyRows(150));
  rowsOf.set(WORK, [row('repo-101')]);
  const repos = reposFor(PERSONAL, WORK);
  expect(await find(repos, 'repo-101')).toMatchObject({ repo: { account: 'work' }, login: WORK });

  time += 10 * MINUTE;
  rowsOf.set(WORK, []);
  slipIn(PERSONAL, [3]);
  expect(await find(repos, 'repo-101')).toMatchObject({
    repo: { account: 'personal' },
    login: PERSONAL,
  });
  // Personal, on no page, and then personal in two listings that follow each other.
  expect(firstPagesAsked(PERSONAL)).toBe(5);
});

test('find: a repo that a listing in between has is not called gone', async () => {
  rowsOf.set(PERSONAL, manyRows(150));
  const repos = reposFor(PERSONAL, WORK);
  await repos.list();

  time += 10 * MINUTE;
  // In the third listing the row that slips is another one.
  const swapped = manyRows(150);
  swapped.splice(100, 2, row('repo-102'), row('repo-101'));
  slipIn(PERSONAL, [2, 3, 4], (listing) => (listing === 3 ? swapped : manyRows(150)));
  expect(await outcome(repos, 'repo-101')).toBe(PERSONAL);
  expect(firstPagesAsked(PERSONAL)).toBe(5);
});

/** Gives the first repo of the personal login a new name in each listing up to this number. */
function renameUntil(lastListingNumber: number): void {
  intercept = ({ login }) => {
    const listingNumber = Math.min(firstPagesAsked(PERSONAL), lastListingNumber);
    if (login === PERSONAL) rowsOf.set(PERSONAL, [row(`name-${listingNumber}`), row('stays')]);
    return undefined;
  };
}

test('find: a repo renamed at each listing ends the run after five, with nothing gone', async () => {
  renameUntil(6);
  const repos = reposFor(PERSONAL, WORK);
  await repos.list();

  time += 10 * MINUTE;
  expect(await outcome(repos, 'name-1')).toBe('github_unreachable');
  expect(firstPagesAsked(PERSONAL)).toBe(6);
  expect(await outcome(repos, 'stays')).toBe(PERSONAL);
  expect((await repos.list()).accounts).toStrictEqual([
    { account: 'personal', state: 'github_unreachable' },
    { account: 'work', state: 'github_unreachable' },
  ]);
  expect(firstPagesAsked(PERSONAL)).toBe(6);

  time += MINUTE;
  expect(await outcome(repos, 'name-1')).toBe('not_in_list');
  expect(await outcome(repos, 'name-6')).toBe(PERSONAL);
  expect(firstPagesAsked(PERSONAL)).toBe(8);
});

test('find: a fifth listing that agrees with the fourth is the answer', async () => {
  renameUntil(5);
  const repos = reposFor(PERSONAL, WORK);
  await repos.list();

  time += 10 * MINUTE;
  expect(await outcome(repos, 'name-1')).toBe('not_in_list');
  expect(firstPagesAsked(PERSONAL)).toBe(6);
});

test('find: a work repo that slips stays a work repo, also when the next listing fails', async () => {
  const rows = manyRows(150);
  rows[100] = row('shop');
  rowsOf.set(PERSONAL, [row('shop')]);
  rowsOf.set(WORK, rows);
  const repos = reposFor(PERSONAL, WORK);
  await repos.list();
  const workRepo = { account: 'work', liveBranch: 'release' };

  time += 10 * MINUTE;
  slipIn(WORK, [2, 4, 6], () => rows);
  expect(await find(repos, 'shop')).toMatchObject({ repo: workRepo, login: WORK });
  expect(firstPagesAsked(WORK)).toBe(3);

  time += 10 * MINUTE;
  failSecondPageOf(WORK, 5);
  expect(await find(repos, 'shop')).toMatchObject({ repo: workRepo, login: PERSONAL });

  time += MINUTE;
  expect(await find(repos, 'shop')).toMatchObject({ repo: workRepo, login: WORK });
  expect(firstPagesAsked(WORK)).toBe(7);
});

test('find: a known repo is asked for again a minute after a login failed', async () => {
  for (const login of [PERSONAL, WORK]) rowsOf.set(login, [row('shop')]);
  const repos = reposFor(PERSONAL, WORK);
  intercept = ({ login }) => (login === WORK ? UNREACHABLE : undefined);
  expect(await find(repos, 'shop')).toMatchObject({ repo: { account: 'personal' } });
  intercept = () => undefined;

  time += MINUTE - 1;
  expect(await find(repos, 'shop')).toMatchObject({ repo: { account: 'personal' } });
  expect(requests).toHaveLength(2);

  time += 1;
  expect(await find(repos, 'shop')).toMatchObject({
    repo: { account: 'work', liveBranch: 'release' },
    login: WORK,
  });
});

test('the states of the accounts come before the repos, which can be many', async () => {
  expect(Object.keys(await reposFor(PERSONAL, WORK).list())).toStrictEqual(['accounts', 'repos']);
});

test('live branch: the repos of the file have theirs, and all others the default branch', async () => {
  // The same name under another owner is another repo.
  rowsOf.set(PERSONAL, [row('Board'), row('shop', { full_name: 'someone/shop' })]);
  rowsOf.set(WORK, [row('Shop'), row('plain')]);
  const repos = reposFor(PERSONAL, WORK);

  const { repos: listed } = await repos.list();
  expect(listed.map(({ repo, liveBranch }) => [repo, liveBranch])).toStrictEqual([
    ['example-owner/Shop', 'release'],
    ['example-owner/plain', 'main'],
    ['example-owner/Board', 'next'],
    ['someone/shop', 'main'],
  ]);
  expect(await find(repos, 'shop')).toMatchObject({ repo: { liveBranch: 'release' } });
  expect(requests).toHaveLength(2);
});

async function liveBranchOfApp(repos: Repos): Promise<string | undefined> {
  const found = await find(repos, 'app');
  return 'repo' in found ? found.repo.liveBranch : undefined;
}

/** Leaves out the requests for the list of repos. */
function lookupsAsked(): Request[] {
  return requests.filter((request) => request.path !== '/user/repos');
}

test('live branch: app has the branch with the newest commit', async () => {
  rowsOf.set(WORK, [row('app')]);
  branchDates = {
    main: '2029-01-01T00:00:00Z',
    'release/2': '2029-03-01T00:00:00Z',
    old: '2028-12-31T23:59:59Z',
  };
  const repos = reposFor(PERSONAL, WORK);

  expect(await liveBranchOfApp(repos)).toBe('release/2');
  expect((await repos.list()).repos[0]?.liveBranch).toBe('release/2');
  expect(lookupsAsked()).toHaveLength(4);
  expect(lookupsAsked()[0]).toStrictEqual({
    login: WORK,
    path: '/repos/example-owner/app/branches',
    query: { per_page: '100' },
  });
});

test('live branch: the default branch is taken before others with a commit as new', async () => {
  rowsOf.set(WORK, [row('app')]);
  const date = '2029-01-01T00:00:00Z';
  branchDates = { feature: date, main: date, other: date };

  expect(await liveBranchOfApp(reposFor(WORK))).toBe('main');
});

/** Gives `app` branches `b1`, `b2` and so on, each with a newer commit than the one before. */
function setBranches(count: number): void {
  for (let day = 1; day <= count; day += 1) {
    const date = new Date(Date.UTC(2029, 0, day)).toISOString().replace('.000Z', 'Z');
    branchDates[`b${day}`] = date;
  }
}

test('live branch: of more than 100 branches the first 100 are looked at', async () => {
  rowsOf.set(WORK, [row('app')]);
  setBranches(101);

  expect(await liveBranchOfApp(reposFor(WORK))).toBe('b100');
  expect(lookupsAsked()).toHaveLength(101);
});

test('live branch: at most ten commits are asked for at a time', async () => {
  rowsOf.set(WORK, [row('app')]);
  setBranches(25);
  let underWay = 0;
  let mostUnderWay = 0;
  intercept = async () => {
    underWay += 1;
    mostUnderWay = Math.max(mostUnderWay, underWay);
    await new Promise(setImmediate);
    underWay -= 1;
    return undefined;
  };

  expect(await liveBranchOfApp(reposFor(WORK))).toBe('b25');
  expect(mostUnderWay).toBe(10);
});

test('live branch: no more commits are asked for after one that cannot be read', async () => {
  rowsOf.set(WORK, [row('app')]);
  setBranches(100);
  intercept = ({ path }) => (path.endsWith(commitOf(12)) ? { status: 'rate_limited' } : undefined);

  expect(await liveBranchOfApp(reposFor(WORK))).toBe('main');
  // The branches, and two times ten commits.
  expect(lookupsAsked()).toHaveLength(21);
});

test('live branch: it is kept an hour, and calls at once share one lookup', async () => {
  rowsOf.set(WORK, [row('app')]);
  branchDates = { main: '2029-01-01T00:00:00Z', next: '2029-02-01T00:00:00Z' };
  const repos = reposFor(WORK);
  expect(await Promise.all([liveBranchOfApp(repos), liveBranchOfApp(repos)])).toStrictEqual([
    'next',
    'next',
  ]);
  expect(lookupsAsked()).toHaveLength(3);
  branchDates = { main: '2029-03-01T00:00:00Z', next: '2029-02-01T00:00:00Z' };

  time = START + HOUR - 1;
  expect(await liveBranchOfApp(repos)).toBe('next');
  time = START + HOUR;
  expect(await liveBranchOfApp(repos)).toBe('main');
});

test('live branch: a branch or commit that is not in a known form is left out', async () => {
  rowsOf.set(WORK, [row('app')]);
  branchDates = { main: '2029-01-01T00:00:00Z', '--upload-pack=x': '2029-02-01T00:00:00Z' };
  expect(await liveBranchOfApp(reposFor(WORK))).toBe('main');

  intercept = ({ path }) => {
    if (!path.endsWith('/branches')) return undefined;
    const body = [{ name: 'next', commit: { sha: '../../user' } }, null, { name: 'other' }];
    return { status: 'ok', body };
  };
  requests = [];
  expect(await liveBranchOfApp(reposFor(WORK))).toBe('main');
  expect(lookupsAsked()).toHaveLength(1);
});

test.each<[string, string, GithubResult]>([
  ['the branches cannot be read', 'branches', UNREACHABLE],
  ['the branches are no list', 'branches', { status: 'ok', body: {} }],
  ['there is no branch', 'branches', { status: 'ok', body: [] }],
  ['one commit cannot be read', commitOf(1), { status: 'rate_limited' }],
  ['one commit has no date', commitOf(1), { status: 'ok', body: { committer: {} } }],
])(
  'live branch: the default branch for 10 minutes when %s, if none was found',
  async (_, pathEnd, answer) => {
    rowsOf.set(WORK, [row('app')]);
    branchDates = { main: '2029-01-01T00:00:00Z', next: '2029-02-01T00:00:00Z' };
    // The newest of those that can be read would be a wrong answer.
    branchDates.older = '2029-01-15T00:00:00Z';
    const repos = reposFor(WORK);
    intercept = ({ path }) => (path.endsWith(`/${pathEnd}`) ? answer : undefined);
    expect(await liveBranchOfApp(repos)).toBe('main');
    intercept = () => undefined;

    const asked = requests.length;
    time += 10 * MINUTE - 1;
    expect(await liveBranchOfApp(repos)).toBe('main');
    expect(requests).toHaveLength(asked);

    time += 1;
    expect(await liveBranchOfApp(repos)).toBe('next');
  },
);

test('live branch: when a lookup fails, the last branch that was found stays live', async () => {
  rowsOf.set(WORK, [row('app')]);
  branchDates = { main: '2029-01-01T00:00:00Z', next: '2029-02-01T00:00:00Z' };
  const repos = reposFor(WORK);
  expect(await liveBranchOfApp(repos)).toBe('next');

  branchDates.main = '2029-03-01T00:00:00Z';
  intercept = ({ path }) => (path.endsWith(commitOf(1)) ? UNREACHABLE : undefined);
  time += HOUR;
  expect(await liveBranchOfApp(repos)).toBe('next');
  time += 10 * MINUTE;
  expect(await liveBranchOfApp(repos)).toBe('next');

  intercept = () => undefined;
  time += 10 * MINUTE;
  expect(await liveBranchOfApp(repos)).toBe('main');
});

test('live branch: a branch that is deleted is not live, also when the lookup fails', async () => {
  rowsOf.set(WORK, [row('app')]);
  branchDates = { main: '2029-01-01T00:00:00Z', next: '2029-02-01T00:00:00Z' };
  const repos = reposFor(WORK);
  expect(await liveBranchOfApp(repos)).toBe('next');

  // While the branches cannot be read, nothing says that it is deleted.
  branchDates = { main: '2029-01-01T00:00:00Z', other: '2029-01-02T00:00:00Z' };
  intercept = ({ path }) => (path.endsWith('/branches') ? UNREACHABLE : undefined);
  time += HOUR;
  expect(await liveBranchOfApp(repos)).toBe('next');

  intercept = ({ path }) => (path.endsWith(commitOf(1)) ? UNREACHABLE : undefined);
  time += 10 * MINUTE;
  expect(await liveBranchOfApp(repos)).toBe('main');
});

test('live branch: a login that was replaced is not used for the next lookup', async () => {
  rowsOf.set(WORK, [row('app')]);
  branchDates = { main: '2029-01-01T00:00:00Z' };
  const repos = reposFor(WORK, SECOND_WORK);
  await liveBranchOfApp(repos);

  time += HOUR;
  rowsOf.set(WORK, []);
  rowsOf.set(SECOND_WORK, [row('app')]);
  requests = [];
  await liveBranchOfApp(repos);
  expect(new Set(lookupsAsked().map(({ login }) => login))).toStrictEqual(new Set([SECOND_WORK]));
});

test('no answer holds a login, apart from the login itself that find gives', async () => {
  rowsOf.set(PERSONAL, [row('one')]);
  intercept = ({ login }) => (login === WORK ? REFUSED : undefined);
  const repos = reposFor(PERSONAL, WORK);
  const found = await find(repos, 'one');

  const answers = [await repos.list(), await find(repos, 'two'), 'repo' in found && found.repo];
  expect(JSON.stringify(answers)).not.toContain('not_a_real_login');
});
