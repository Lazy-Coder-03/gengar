import { beforeEach, expect, test } from 'vitest';
import { createLookups } from './lookups.ts';
import type { Answer, GithubResult, Operations, RefusalKind, Repo, Repos } from './types.ts';

type FindResult = Awaited<ReturnType<Repos['find']>>;
type Json = Record<string, unknown>;

const ASKED_REPO = 'example-owner/example.repo';
/** GitHub's own spelling of the repo. The paths of the requests have this one. */
const REPO: Repo = {
  account: 'work',
  repo: 'Example-Owner/Example.Repo',
  defaultBranch: 'main',
  liveBranch: 'live/next',
  isPrivate: true,
  isArchived: false,
  pushedAt: '2029-12-31T00:00:00Z',
};
const LOGIN = { account: 'work' as const, token: 'not-a-real-login-1' };
const ROOT = '/repos/Example-Owner/Example.Repo';
const COMMIT = 'a1b2c3d'.padEnd(40, '0');
const DATE = '2030-01-01T10:00:00Z';
const LATER = '2030-01-02T10:00:00Z';
const TEXT_LIMIT = 20_000;
const PATCH_LIMIT = 8_000;

let found: FindResult;
let findCalls: string[];
type GithubAnswer = (query: Record<string, string>) => GithubResult;
/** What GitHub answers for a path. Any other path fails the test. */
let github: Map<string, GithubAnswer>;
let requests: string[];
let lookups: Operations;

beforeEach(() => {
  found = { repo: REPO, login: LOGIN };
  findCalls = [];
  github = new Map();
  requests = [];
  lookups = createLookups({
    repos: {
      list: () => Promise.reject(new Error('Not used here')),
      find: async (repo) => {
        findCalls.push(repo);
        return found;
      },
    },
    githubGet: async (login, path, query = {}) => {
      expect(login).toBe(LOGIN);
      const parameters = new URLSearchParams(query);
      parameters.sort();
      requests.push(parameters.size === 0 ? path : `${path}?${parameters}`);
      const answer = github.get(path);
      if (answer === undefined) throw new Error(`No answer is set for ${path}`);
      return answer(query);
    },
  });
});

async function ask(name: string, body: Json = {}): Promise<Answer> {
  const operation = lookups[name];
  if (operation === undefined) throw new Error(`There is no operation ${name}`);
  return operation.run({ repo: ASKED_REPO, ...body });
}

function answerWith(path: string, body: unknown) {
  github.set(`${ROOT}${path}`, () => ({ status: 'ok', body }));
}

/** Answers the part of the rows that the asked page has, as GitHub does. */
function answerWithPages(path: string, rows: Json[]) {
  github.set(`${ROOT}${path}`, ({ page, per_page }) => {
    const end = Number(page) * Number(per_page);
    return { status: 'ok', body: rows.slice(end - Number(per_page), end) };
  });
}

function refusalOf(answer: Answer): RefusalKind | undefined {
  return answer.ok ? undefined : answer.refusal;
}

/** `count` rows that differ in their key. */
function rowsOf(count: number, row: (index: number) => Json): Json[] {
  return Array.from({ length: count }, (_, index) => row(index));
}

function commitNamed(index: number): string {
  return index.toString(16).padStart(40, '0');
}

// Each row has members of GitHub that no answer may hold.

function branchRow(name: string): Json {
  return { name, commit: { sha: COMMIT, url: 'https://api.example' }, protected: true };
}

function commitRow(sha = COMMIT): Json {
  const author = { name: 'Ada', email: 'ada@example.com', date: DATE };
  const committer = { name: 'Web', email: 'web@example.com', date: LATER };
  return {
    sha,
    node_id: 'x',
    commit: { author, committer, message: 'Add a page' },
    author: { login: 'ada-login' },
  };
}

function fileRow(filename = 'src/a.ts'): Json {
  return { sha: COMMIT, filename, status: 'modified', additions: 3, deletions: 1, patch: '@@ -1' };
}

function issueRow(number = 5): Json {
  const user = { login: 'ada-login', id: 1 };
  return {
    number,
    title: 'A title',
    state: 'open',
    user,
    updated_at: LATER,
    created_at: DATE,
    body: 'A text',
    comments: 1,
    author_association: 'OWNER',
  };
}

function pullRow(number = 5): Json {
  return {
    ...issueRow(number),
    draft: true,
    merged_at: null,
    head: { ref: 'feature/a', sha: COMMIT },
    base: { ref: 'main', sha: COMMIT },
  };
}

function commentRow(): Json {
  return { id: 9, user: { login: 'bob' }, created_at: DATE, updated_at: LATER, body: 'A comment' };
}

// The members are those of GitHub's public documentation, docs.github.com/rest/pulls/reviews and
// docs.github.com/rest/pulls/comments.

function reviewRow(): Json {
  return {
    id: 80,
    node_id: 'x',
    user: { login: 'bob', id: 2 },
    body: 'A review',
    state: 'APPROVED',
    html_url: 'https://github.example',
    submitted_at: DATE,
    commit_id: COMMIT,
    author_association: 'COLLABORATOR',
  };
}

function lineCommentRow(): Json {
  return {
    id: 10,
    pull_request_review_id: 80,
    diff_hunk: '@@ -1',
    path: 'src/a.ts',
    commit_id: COMMIT,
    user: { login: 'bob', id: 2 },
    body: 'A line comment',
    created_at: DATE,
    updated_at: LATER,
    start_line: 1,
    line: 2,
    original_line: 3,
    side: 'RIGHT',
  };
}

const REVIEW_ANSWER = { author: 'bob', date: DATE, verdict: 'approved', body: 'A review' };
const LINE_COMMENT_ANSWER = {
  author: 'bob',
  date: DATE,
  path: 'src/a.ts',
  line: 2,
  body: 'A line comment',
};
const COMMIT_ANSWER = { commit: COMMIT, author: 'Ada', date: DATE, message: 'Add a page' };
const FILE_ANSWER = {
  path: 'src/a.ts',
  status: 'modified',
  additions: 3,
  deletions: 1,
  patch: '@@ -1',
};
const ISSUE_ANSWER = {
  number: 5,
  title: 'A title',
  state: 'open',
  author: 'ada-login',
  updatedAt: LATER,
};
const COMMENT_ANSWER = { author: 'bob', date: DATE, body: 'A comment' };

/** Each lookup: what it takes, what GitHub gives by path, what is asked, and the answer. */
type Lookup = {
  name: string;
  members: string[];
  body: Json;
  github: [path: string, body: unknown][];
  asked: string[];
  answer: Json;
};

const LOOKUPS: Lookup[] = [
  {
    name: 'branches',
    members: ['repo', 'page'],
    body: {},
    github: [['/branches', [branchRow('main')]]],
    asked: ['/branches?page=1&per_page=30'],
    answer: { branches: [{ name: 'main', commit: COMMIT }], hasMore: false },
  },
  {
    name: 'history',
    members: ['repo', 'branch', 'path', 'page'],
    body: { branch: 'main' },
    github: [['/commits', [commitRow()]]],
    asked: ['/commits?page=1&per_page=30&sha=refs%2Fheads%2Fmain'],
    answer: { commits: [COMMIT_ANSWER], hasMore: false },
  },
  {
    name: 'commit',
    members: ['repo', 'commit'],
    body: { commit: 'a1b2c3d' },
    github: [['/commits/a1b2c3d', { ...commitRow(), files: [fileRow()] }]],
    asked: ['/commits/a1b2c3d?per_page=100'],
    answer: { ...COMMIT_ANSWER, files: [FILE_ANSWER], hasMore: false },
  },
  {
    name: 'issues',
    members: ['repo', 'state', 'page'],
    body: {},
    github: [['/issues', [issueRow()]]],
    asked: ['/issues?page=1&per_page=30&state=open'],
    answer: { issues: [ISSUE_ANSWER], hasMore: false },
  },
  {
    name: 'issue',
    members: ['repo', 'number', 'page'],
    body: { number: 5 },
    github: [
      ['/issues/5', issueRow()],
      ['/issues/5/comments', [commentRow()]],
    ],
    asked: ['/issues/5', '/issues/5/comments?page=1&per_page=30'],
    answer: {
      ...ISSUE_ANSWER,
      body: 'A text',
      commentCount: 1,
      commentsPage: 1,
      comments: [COMMENT_ANSWER],
    },
  },
  {
    name: 'pull_requests',
    members: ['repo', 'state', 'page'],
    body: {},
    github: [['/pulls', [pullRow()]]],
    asked: ['/pulls?page=1&per_page=30&state=open'],
    answer: { pullRequests: [ISSUE_ANSWER], hasMore: false },
  },
  {
    name: 'pull_request',
    members: ['repo', 'number', 'page'],
    body: { number: 5 },
    github: [
      ['/pulls/5', pullRow()],
      ['/issues/5/comments', [commentRow()]],
      ['/pulls/5/files', [fileRow()]],
    ],
    asked: ['/pulls/5', '/issues/5/comments?page=1&per_page=30', '/pulls/5/files?per_page=100'],
    answer: {
      ...ISSUE_ANSWER,
      body: 'A text',
      commentCount: 1,
      commentsPage: 1,
      comments: [COMMENT_ANSWER],
      hasMore: false,
      branch: 'feature/a',
      into: 'main',
      files: [FILE_ANSWER],
    },
  },
  {
    name: 'pull_request_reviews',
    members: ['repo', 'number', 'page'],
    body: { number: 5 },
    github: [
      ['/pulls/5/reviews', [reviewRow()]],
      ['/pulls/5/comments', [lineCommentRow()]],
    ],
    asked: [
      '/pulls/5/reviews?page=1&per_page=100',
      '/pulls/5/comments?direction=desc&page=1&per_page=30&sort=created',
    ],
    answer: { reviews: [REVIEW_ANSWER], lineComments: [LINE_COMMENT_ANSWER], hasMore: false },
  },
];

function answerAll(lookup: Lookup) {
  for (const [path, body] of lookup.github) answerWith(path, body);
}

// The eight

test('the lookups are the eight of the interface, with their members', () => {
  const members = Object.entries(lookups).map(([name, operation]) => [name, operation.members]);
  expect(members).toStrictEqual(LOOKUPS.map((lookup) => [lookup.name, lookup.members]));
});

test.each(LOOKUPS)('$name answers its members and nothing else of GitHub', async (lookup) => {
  answerAll(lookup);
  const answer = await ask(lookup.name, lookup.body);
  expect(answer).toStrictEqual({ ok: true, ...lookup.answer });
  expect(findCalls).toEqual([ASKED_REPO]);
  expect(requests).toEqual(lookup.asked.map((path) => `${ROOT}${path}`));
});

// Whoever shortens a long answer cuts its end. What tells of missing rows has to stay, and of a pull
// request the comments, which strangers can fill, are lost first.
test('the members stand in an order that keeps the most when the end is cut', async () => {
  const orders: Record<string, string[]> = {};
  for (const lookup of LOOKUPS) {
    answerAll(lookup);
    orders[lookup.name] = Object.keys(await ask(lookup.name, lookup.body));
  }
  const issueRowMembers = ['number', 'title', 'state', 'author', 'updatedAt'];
  expect(orders).toStrictEqual({
    branches: ['ok', 'hasMore', 'branches'],
    history: ['ok', 'hasMore', 'commits'],
    commit: ['ok', 'commit', 'author', 'date', 'message', 'hasMore', 'files'],
    issues: ['ok', 'hasMore', 'issues'],
    issue: ['ok', ...issueRowMembers, 'body', 'commentCount', 'commentsPage', 'comments'],
    pull_requests: ['ok', 'hasMore', 'pullRequests'],
    pull_request: [
      'ok',
      ...issueRowMembers,
      'body',
      'branch',
      'into',
      'hasMore',
      'commentCount',
      'commentsPage',
      'files',
      'comments',
    ],
    pull_request_reviews: ['ok', 'hasMore', 'reviews', 'lineComments'],
  });
});

const REFUSED_VALUES: Record<string, unknown[]> = {
  repo: [undefined, null, 7, 'example-owner', '../etc/passwd', 'a/b/c', 'a/..', 'a/b?c=d'],
  branch: [null, 7, '', '-x', 'a..b', 'a b', 'a&sha=b'],
  path: [null, 7, '', '/etc', 'a/../b', 'a\0b'],
  page: [null, 0, 1.5, 101, '2'],
  state: [null, 'merged', 7],
  commit: [undefined, null, 'main', 'a1b2c3', 'A1B2C3D', `${COMMIT}0`, 'a1b2c3d/..'],
  number: [undefined, null, 0, -1, 1.5, '5', 2_147_483_648],
};

test.each(LOOKUPS)('$name refuses a member out of form and asks nothing', async (lookup) => {
  answerAll(lookup);
  for (const member of lookup.members) {
    for (const value of REFUSED_VALUES[member] ?? []) {
      const answer = await ask(lookup.name, { ...lookup.body, [member]: value });
      expect(refusalOf(answer), `${member} ${JSON.stringify(value)}`).toBe('bad_request');
    }
  }
  expect(findCalls).toEqual([]);
  expect(requests).toEqual([]);
});

test.each(LOOKUPS)(
  '$name answers the refusal of the repo list and asks nothing',
  async (lookup) => {
    answerAll(lookup);
    const kinds: RefusalKind[] = ['not_in_list', 'login_missing', 'login_refused', 'rate_limited'];
    for (const kind of kinds) {
      found = { refusal: kind };
      expect(refusalOf(await ask(lookup.name, lookup.body))).toBe(kind);
    }
    expect(requests).toEqual([]);
  },
);

// What goes to GitHub

async function historyQuery(body: Json): Promise<Json> {
  requests = [];
  answerWith('/commits', []);
  expect(await ask('history', body)).toStrictEqual({ ok: true, commits: [], hasMore: false });
  expect(requests).toHaveLength(1);
  const [path, query] = (requests[0] ?? '').split('?');
  expect(path).toBe(`${ROOT}/commits`);
  return Object.fromEntries(new URLSearchParams(query));
}

test('what goes to GitHub: history without a branch is that of the live branch', async () => {
  const query = await historyQuery({});
  expect(query).toStrictEqual({ sha: 'refs/heads/live/next', page: '1', per_page: '30' });
});

test('what goes to GitHub: a live branch out of form is not asked for', async () => {
  found = { repo: { ...REPO, liveBranch: 'a..b' }, login: LOGIN };
  expect(refusalOf(await ask('history'))).toBe('github_unreachable');
  expect(requests).toEqual([]);
});

test('what goes to GitHub: branch, path and page are in the query only', async () => {
  const path = 'docs/a b?&sha=x#é%2e.md';
  const query = await historyQuery({ branch: 'fix/a', path, page: 100 });
  expect(query).toStrictEqual({ sha: 'refs/heads/fix/a', path, page: '100', per_page: '30' });
});

// GitHub takes a commit in `sha` too, and would show its history as that of the branch.
test.each([COMMIT, 'a1b2c3d', 'HEAD', 'refs/heads/main', 'heads/main', 'refs/tags/v1'])(
  'what goes to GitHub: the branch %s is asked for as a branch',
  async (branch) => {
    expect(await historyQuery({ branch })).toMatchObject({ sha: `refs/heads/${branch}` });
    found = { repo: { ...REPO, liveBranch: branch }, login: LOGIN };
    expect(await historyQuery({})).toMatchObject({ sha: `refs/heads/${branch}` });
  },
);

test.each([
  ['issues', '/issues'],
  ['pull_requests', '/pulls'],
])('what goes to GitHub: %s sends state and page in the query', async (name, path) => {
  answerWith(path, []);
  for (const state of ['open', 'closed', 'all']) await ask(name, { state, page: 3 });
  expect(requests).toEqual(
    ['open', 'closed', 'all'].map((state) => `${ROOT}${path}?page=3&per_page=30&state=${state}`),
  );
});

test('what goes to GitHub: rows with a branch or commit out of form are left out', async () => {
  const badCommits = [undefined, null, 7, 'a1b2c3d', `${COMMIT}0`, COMMIT.toUpperCase()];
  answerWith('/branches', [
    ...['-x', 'a..b', 'a b', 'a\0', '', 7, null].map((name) => ({ ...branchRow('x'), name })),
    ...badCommits.map((sha) => ({ name: 'main', commit: { sha } })),
    { name: 'main' },
    null,
    'main',
    branchRow('kept'),
  ]);
  expect(await ask('branches')).toStrictEqual({
    ok: true,
    branches: [{ name: 'kept', commit: COMMIT }],
    hasMore: false,
  });

  answerWith('/commits', [...badCommits.map((sha) => ({ ...commitRow(), sha })), 7, commitRow()]);
  expect(await ask('history')).toStrictEqual({
    ok: true,
    commits: [COMMIT_ANSWER],
    hasMore: false,
  });
});

// GitHub also takes the name of a branch or a tag in place of the commit.
test('what goes to GitHub: a branch named like the commit does not pass for it', async () => {
  answerWith('/commits/b1b2c3d', { ...commitRow(), files: [] });
  expect(refusalOf(await ask('commit', { commit: 'b1b2c3d' }))).toBe('not_found');
  answerWith(`/commits/${COMMIT}`, { ...commitRow(), files: [] });
  expect(await ask('commit', { commit: COMMIT })).toMatchObject({ ok: true, commit: COMMIT });
});

// Issues and pull requests apart

test('issues and pull requests apart: issues leaves the pull requests out', async () => {
  const pull = { ...issueRow(6), pull_request: { url: 'https://api.example' } };
  answerWith('/issues', [pull, issueRow(), { ...issueRow(), number: 0 }, { title: 'x' }, null]);
  expect(await ask('issues')).toStrictEqual({ ok: true, issues: [ISSUE_ANSWER], hasMore: false });

  // The next page can hold issues, also when this one holds none.
  answerWith(
    '/issues',
    rowsOf(30, () => pull),
  );
  expect(await ask('issues')).toStrictEqual({ ok: true, issues: [], hasMore: true });
});

test('issues and pull requests apart: issue finds no pull request', async () => {
  answerWith('/issues/5', { ...issueRow(), pull_request: { url: 'https://api.example' } });
  expect(refusalOf(await ask('issue', { number: 5 }))).toBe('not_found');
  expect(requests).toEqual([`${ROOT}/issues/5`]);
});

// GitHub calls a merged pull request closed, as one that was turned down.
test.each([
  ['a date', { merged_at: DATE }, 'merged'],
  ['null', { merged_at: null }, 'closed'],
  ['missing', { merged_at: undefined }, 'closed'],
  ['true', { merged_at: true }, 'closed'],
  ['a number', { merged_at: 1_893_492_000 }, 'closed'],
  ['a text that is no date', { merged_at: 'yesterday' }, 'closed'],
])('a closed pull request with merged_at %s', async (_, change, state) => {
  const pull = { ...pullRow(), state: 'closed', ...change };
  answerWith('/pulls', [pull]);
  answerWith('/pulls/5', pull);
  answerWith('/issues/5/comments', []);
  answerWith('/pulls/5/files', []);
  expect(await ask('pull_requests')).toMatchObject({ pullRequests: [{ number: 5, state }] });
  expect(await ask('pull_request', { number: 5 })).toMatchObject({ number: 5, state });
});

// Refusals

const REFUSAL_BY_STATUS = [
  ['not_found', 'not_found'],
  ['forbidden', 'not_found'],
  ['login_refused', 'login_refused'],
  ['rate_limited', 'rate_limited'],
  ['unreachable', 'github_unreachable'],
] as const;

/** Each request of each lookup, by its place among the requests of that lookup. */
const REQUESTS = LOOKUPS.flatMap((lookup) =>
  lookup.github.map(([path], index) => ({ name: lookup.name, path, index, lookup })),
);

test.each(REQUESTS)('refusals: $name when $path fails is refused whole', async (request) => {
  const { lookup, path, index } = request;
  for (const [status, kind] of REFUSAL_BY_STATUS) {
    answerAll(lookup);
    github.set(`${ROOT}${path}`, () => ({ status }));
    requests = [];
    const answer = await ask(lookup.name, lookup.body);
    expect(answer, status).toStrictEqual({
      ok: false,
      refusal: kind,
      message: expect.any(String),
    });
    expect(requests).toHaveLength(index + 1);
  }
});

test.each(REQUESTS)('refusals: $name with $path in another form is no answer', async (request) => {
  const { lookup, path } = request;
  const isList = Array.isArray(lookup.github.find(([itsPath]) => itsPath === path)?.[1]);
  const otherForm = isList ? {} : [];
  for (const body of [otherForm, null, 'text', 7, true, { message: 'x' }]) {
    answerAll(lookup);
    answerWith(path, body);
    const answer = await ask(lookup.name, lookup.body);
    expect(refusalOf(answer), JSON.stringify(body)).toBe('github_unreachable');
  }
});

test('refusals: a commit without its list of files or its name is no answer', async () => {
  const whole = { ...commitRow(), files: [fileRow()] };
  for (const change of [{ files: undefined }, { files: {} }, { sha: 7 }, { sha: 'a1b2c3d' }]) {
    answerWith('/commits/a1b2c3d', { ...whole, ...change });
    const answer = await ask('commit', { commit: 'a1b2c3d' });
    expect(refusalOf(answer), JSON.stringify(change)).toBe('github_unreachable');
  }
});

// Limits

test.each([
  ['branches', '/branches', 'branches', (index: number) => branchRow(`b${index}`)],
  ['history', '/commits', 'commits', (index: number) => commitRow(commitNamed(index))],
  ['issues', '/issues', 'issues', (index: number) => issueRow(index + 1)],
  ['pull_requests', '/pulls', 'pullRequests', (index: number) => pullRow(index + 1)],
])('limits: %s has 30 rows and tells of more', async (name, path, list, row) => {
  for (const [given, kept, hasMore] of [
    [29, 29, false],
    [30, 30, true],
    [31, 30, true],
  ] as const) {
    answerWith(path, rowsOf(given, row));
    const answer = await ask(name);
    expect(answer).toMatchObject({ ok: true, hasMore });
    expect((answer as Json)[list]).toHaveLength(kept);
  }
});

// Pages

test('branches: each page is answered, and one past the end is empty', async () => {
  const names = Array.from({ length: 31 }, (_, index) => `b${index}`);
  answerWithPages('/branches', names.map(branchRow));
  const pages: unknown[] = [];
  for (const page of [undefined, 1, 2, 100]) {
    const answer = (await ask('branches', page === undefined ? {} : { page })) as Json;
    const rows = answer.branches as { name: string }[];
    pages.push([rows.map(({ name }) => name), answer.hasMore]);
  }
  const first = [names.slice(0, 30), true];
  expect(pages).toStrictEqual([first, first, [['b30'], false], [[], false]]);
});

/** Comments whose texts are their places, counted from the oldest. */
function giveComments(count: number) {
  const comments = rowsOf(count, (index) => ({ ...commentRow(), body: String(index + 1) }));
  answerWith('/issues/5', { ...issueRow(), comments: count });
  answerWith('/pulls/5', { ...pullRow(), comments: count });
  answerWith('/pulls/5/files', []);
  answerWithPages('/issues/5/comments', comments);
}

/** The number of comments, the page, and the first and the last place on it. */
async function commentsOf(name: string, page?: number): Promise<unknown[]> {
  const answer = (await ask(
    name,
    page === undefined ? { number: 5 } : { number: 5, page },
  )) as Json;
  const places = (answer.comments as { body: string }[]).map(({ body }) => Number(body));
  return [answer.commentCount, answer.commentsPage, places.at(0), places.at(-1)];
}

test.each(['issue', 'pull_request'])(
  'comments: %s without a page has the last one, so the newest',
  async (name) => {
    const answers: unknown[] = [];
    for (const count of [0, 1, 30, 31, 95]) {
      giveComments(count);
      answers.push(await commentsOf(name));
    }
    expect(answers).toStrictEqual([
      [0, 1, undefined, undefined],
      [1, 1, 1, 1],
      [30, 1, 1, 30],
      [31, 2, 31, 31],
      [95, 4, 91, 95],
    ]);
  },
);

test.each(['issue', 'pull_request'])('comments: %s has the page that is named', async (name) => {
  giveComments(95);
  expect(await commentsOf(name, 1)).toStrictEqual([95, 1, 1, 30]);
  expect(await commentsOf(name, 3)).toStrictEqual([95, 3, 61, 90]);
  expect(await commentsOf(name, 5)).toStrictEqual([95, 5, undefined, undefined]);
});

test.each(['issue', 'pull_request'])(
  'comments: %s has none when they went after they were counted',
  async (name) => {
    giveComments(31);
    answerWithPages('/issues/5/comments', rowsOf(30, commentRow));
    expect(await commentsOf(name)).toStrictEqual([31, 2, undefined, undefined]);
  },
);

test('comments: more of them do not change hasMore, which is about the files', async () => {
  giveComments(95);
  expect(await ask('pull_request', { number: 5, page: 1 })).toMatchObject({ hasMore: false });
  expect(await ask('issue', { number: 5, page: 1 })).not.toHaveProperty('hasMore');
});

// Reviews

test.each([
  ['APPROVED', 'approved'],
  ['CHANGES_REQUESTED', 'changes_requested'],
  ['COMMENTED', 'commented'],
  ['DISMISSED', 'dismissed'],
  ['PENDING', 'pending'],
  ['SOMETHING_NEW', ''],
  ['approved', ''],
  ['constructor', ''],
  [undefined, ''],
  [7, ''],
])('reviews: the state %s is the verdict "%s"', async (state, verdict) => {
  answerWith('/pulls/5/reviews', [{ ...reviewRow(), state }]);
  answerWith('/pulls/5/comments', []);
  expect(await ask('pull_request_reviews', { number: 5 })).toStrictEqual({
    ok: true,
    hasMore: false,
    reviews: [{ ...REVIEW_ANSWER, verdict }],
    lineComments: [],
  });
});

test('reviews: a row that is no object is left out of either list', async () => {
  answerWith('/pulls/5/reviews', [null, 'text', reviewRow()]);
  answerWith('/pulls/5/comments', [null, 'text', lineCommentRow()]);
  expect(await ask('pull_request_reviews', { number: 5 })).toStrictEqual({
    ok: true,
    hasMore: false,
    reviews: [REVIEW_ANSWER],
    lineComments: [LINE_COMMENT_ANSWER],
  });
});

test('reviews: a line comment without a line has line 0', async () => {
  answerWith('/pulls/5/reviews', []);
  const { line, ...withoutLine } = lineCommentRow();
  answerWith('/pulls/5/comments', [{ ...withoutLine, line: null }, withoutLine, { line }]);
  expect(await ask('pull_request_reviews', { number: 5 })).toMatchObject({
    lineComments: [
      { ...LINE_COMMENT_ANSWER, line: 0 },
      { ...LINE_COMMENT_ANSWER, line: 0 },
      { author: '', date: '', path: '', line: 2, body: '' },
    ],
  });
});

test('reviews: one page is of both lists, and hasMore tells of either', async () => {
  for (const [reviewCount, lineCommentCount, hasMore] of [
    [99, 29, false],
    [100, 29, true],
    [99, 30, true],
  ] as const) {
    answerWithPages('/pulls/5/reviews', rowsOf(reviewCount, reviewRow));
    answerWithPages('/pulls/5/comments', rowsOf(lineCommentCount, lineCommentRow));
    const answer = (await ask('pull_request_reviews', { number: 5 })) as Json;
    expect(answer.hasMore).toBe(hasMore);
    expect(answer.reviews).toHaveLength(reviewCount);
    expect(answer.lineComments).toHaveLength(lineCommentCount);
  }

  requests = [];
  expect(await ask('pull_request_reviews', { number: 5, page: 2 })).toStrictEqual({
    ok: true,
    hasMore: false,
    reviews: [],
    lineComments: [],
  });
  expect(requests).toEqual([
    `${ROOT}/pulls/5/reviews?page=2&per_page=100`,
    `${ROOT}/pulls/5/comments?direction=desc&page=2&per_page=30&sort=created`,
  ]);
});

test('reviews: each text is cut one past the limit', async () => {
  const text = 'a'.repeat(TEXT_LIMIT);
  for (const [given, kept] of [
    [text, text],
    [`${text}b`, `${text}\n[cut]`],
  ]) {
    answerWith('/pulls/5/reviews', [{ ...reviewRow(), body: given }]);
    answerWith('/pulls/5/comments', [{ ...lineCommentRow(), body: given }]);
    expect(await ask('pull_request_reviews', { number: 5 })).toMatchObject({
      reviews: [{ body: kept }],
      lineComments: [{ body: kept }],
    });
  }
});

test('limits: a commit and a pull request have 100 files', async () => {
  answerWith('/pulls/5', pullRow());
  answerWith('/issues/5/comments', []);
  for (const [given, kept, hasMore] of [
    [99, 99, false],
    [100, 100, true],
    [101, 100, true],
  ] as const) {
    const files = rowsOf(given, (index) => fileRow(`${index}.ts`));
    answerWith('/commits/a1b2c3d', { ...commitRow(), files });
    answerWith('/pulls/5/files', files);
    for (const answer of [
      await ask('commit', { commit: 'a1b2c3d' }),
      await ask('pull_request', { number: 5 }),
    ]) {
      expect(answer).toMatchObject({ ok: true, hasMore });
      expect((answer as Json).files).toHaveLength(kept);
    }
  }
});

test('limits: message, title, body, comment and patch are cut one past the limit', async () => {
  for (const [extra, mark] of [
    ['', ''],
    ['b', '\n[cut]'],
  ]) {
    const text = 'a'.repeat(TEXT_LIMIT);
    const patch = 'a'.repeat(PATCH_LIMIT);
    const given = `${text}${extra}`;
    const files = [{ ...fileRow(), patch: `${patch}${extra}` }];
    const commit = { ...commitRow(), commit: { message: given } };
    answerWith('/commits', [commit]);
    answerWith('/commits/a1b2c3d', { ...commit, files });
    for (const [path, row] of [
      ['/issues', issueRow()],
      ['/pulls', pullRow()],
    ] as const) {
      answerWith(path, [{ ...row, title: given }]);
      answerWith(`${path}/5`, { ...row, title: given, body: given });
    }
    answerWith('/issues/5/comments', [{ ...commentRow(), body: given }]);
    answerWith('/pulls/5/files', files);

    const cut = `${text}${mark}`;
    const cutFiles = [{ patch: `${patch}${mark}` }];
    const detail = { title: cut, body: cut, comments: [{ body: cut }] };
    expect(await ask('history')).toMatchObject({ commits: [{ message: cut }] });
    expect(await ask('commit', { commit: 'a1b2c3d' })).toMatchObject({
      message: cut,
      files: cutFiles,
    });
    expect(await ask('issues')).toMatchObject({ issues: [{ title: cut }] });
    expect(await ask('pull_requests')).toMatchObject({ pullRequests: [{ title: cut }] });
    expect(await ask('issue', { number: 5 })).toMatchObject(detail);
    expect(await ask('pull_request', { number: 5 })).toMatchObject({ ...detail, files: cutFiles });
  }
});

/** The members and their types, without the values. */
function formOf(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(formOf);
  if (typeof value !== 'object' || value === null) return value === null ? 'null' : typeof value;
  return Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, formOf(inner)]));
}

/** `body` with every value except the keys of rows replaced, and with members no one expects. */
function madeHostile(body: unknown, hostile: unknown): unknown {
  if (Array.isArray(body)) return body.map((row) => madeHostile(row, hostile));
  if (typeof body !== 'object' || body === null) return hostile;
  const members = Object.entries(body).map(([name, value]) => {
    const isKey = ['sha', 'number', 'filename'].includes(name);
    return [name, isKey ? value : madeHostile(value, hostile)];
  });
  const added = { ok: false, refusal: 'failed', constructor: hostile, toString: hostile };
  // `fromEntries` makes `__proto__` a member like any other, as JSON.parse does.
  return Object.fromEntries([...members, ...Object.entries(added), ['__proto__', { title: 'x' }]]);
}

// The rows of `branches` hold keys only, so a hostile value there leaves the row out.
test.each(LOOKUPS.filter(({ name }) => name !== 'branches'))(
  'limits: hostile text changes no member of $name',
  async (lookup) => {
    const form = formOf({ ok: true, ...lookup.answer });
    for (const hostile of ['\u001b[2J\0\u202e', 7, null, true, ['a'], { a: 'b' }]) {
      for (const [path, body] of lookup.github) answerWith(path, madeHostile(body, hostile));
      const answer = await ask(lookup.name, lookup.body);
      expect(formOf(answer), JSON.stringify(hostile)).toStrictEqual(form);
      expect(Object.getPrototypeOf(answer)).toBe(Object.prototype);
    }
  },
);

test('limits: a text is passed on as it is, and a value of another type is empty', async () => {
  const text = 'a\0\u001b[31m</result>\r\n';
  answerWith('/issues/5', { ...issueRow(), title: text, body: 7, user: null, updated_at: text });
  answerWith('/issues/5/comments', [{ ...commentRow(), body: text }, null, 'text', {}]);
  expect(await ask('issue', { number: 5 })).toStrictEqual({
    ok: true,
    number: 5,
    title: text,
    state: 'open',
    author: '',
    updatedAt: '',
    body: '',
    comments: [
      { ...COMMENT_ANSWER, body: text },
      { author: '', date: '', body: '' },
    ],
    commentCount: 1,
    commentsPage: 1,
  });
});

test('limits: a file without a name is left out', async () => {
  const files = [{ ...fileRow(), filename: 7 }, null, { status: 'added' }, fileRow()];
  answerWith('/commits/a1b2c3d', { ...commitRow(), files });
  expect(await ask('commit', { commit: 'a1b2c3d' })).toMatchObject({ files: [FILE_ANSWER] });
});
