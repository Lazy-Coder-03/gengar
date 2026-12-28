import { expect, test } from 'vitest';
import { errorKind, refusal, refusalOfGithub } from './refusals.ts';
import type {
  Answer,
  AnswerOf,
  ChangedFile,
  CommitRow,
  IssueDetail,
  IssueRow,
  OperationShapes,
  RefusalKind,
  TooBigNumbers,
} from './types.ts';

const NUMBERS = { sizeBytes: 2_000, limitBytes: 1_000, fileCount: 20, limitFiles: 10 };

// Written out a second time, because callers show these sentences to end users.
const SENTENCES: [RefusalKind, string][] = [
  ['bad_request', 'The request is not in the form the code helper takes.'],
  ['not_in_list', 'That repo is not among the repos the two accounts can open.'],
  ['no_such_branch', 'The repo has no branch of that name.'],
  [
    'not_found',
    'GitHub has nothing under that name, number or commit, the repo can no longer be opened, or the login may not read it.',
  ],
  ['too_big', 'The repo is too big for a copy.'],
  ['access_gone', 'The accounts can no longer open that repo; its copy is removed.'],
  ['login_refused', 'GitHub refused the login.'],
  [
    'login_missing',
    "The code helper has no login for at least one of the two accounts, so that account's repos are not known.",
  ],
  ['rate_limited', 'GitHub answers no more requests for now.'],
  ['github_unreachable', 'GitHub could not be reached.'],
  ['busy', 'The code helper is busy; ask again later.'],
  ['fetch_failed', 'The copy could not be fetched.'],
  ['failed', 'The code helper failed.'],
];

test.each(SENTENCES)('the refusal %s has its own sentence', (kind, message) => {
  expect(refusal(kind)).toStrictEqual({ ok: false, refusal: kind, message });
});

test.each(SENTENCES)('the refusal %s has numbers only when it is about size', (kind, message) => {
  // The type refuses this call for the other kinds. The numbers must not get through it either.
  const refuseWithNumbers = refusal as (kind: RefusalKind, extra: TooBigNumbers) => Answer;
  const numbers = kind === 'too_big' ? NUMBERS : {};
  expect(refuseWithNumbers(kind, NUMBERS)).toStrictEqual({
    ok: false,
    refusal: kind,
    message,
    ...numbers,
  });
});

test('a repo that is too big can have only some of the numbers', () => {
  expect(refusal('too_big', { fileCount: 20, limitFiles: 10 })).toStrictEqual({
    ok: false,
    refusal: 'too_big',
    message: 'The repo is too big for a copy.',
    fileCount: 20,
    limitFiles: 10,
  });
});

test.each([
  ['not_found', 'not_found'],
  // The end user cannot act on the difference, and GitHub itself often hides it.
  ['forbidden', 'not_found'],
  ['login_refused', 'login_refused'],
  ['rate_limited', 'rate_limited'],
  ['unreachable', 'github_unreachable'],
] as const)('what GitHub answers as %s is refused as %s', (status, kind) => {
  expect(refusalOfGithub(status)).toStrictEqual(refusal(kind));
});

test('nothing but the four numbers gets into a refusal', () => {
  const extra = { sizeBytes: 2_000, message: 'other', folder: '/srv/copies' };
  expect(refusal('too_big', extra)).toStrictEqual({
    ok: false,
    refusal: 'too_big',
    message: 'The repo is too big for a copy.',
    sizeBytes: 2_000,
  });
});

test('an error is named by its code, else by its name', () => {
  const message = 'not-a-real-login-1';
  expect(errorKind(Object.assign(new Error(message), { code: 'ENOENT' }))).toBe('ENOENT');
  expect(errorKind(Object.assign(new Error(message), { code: 128 }))).toBe('128');
  expect(errorKind(new TypeError(message))).toBe('TypeError');
});

// Its code is an old number, 23 for a timeout, which says nothing in a log.
test.each(['TimeoutError', 'AbortError'])('a DOMException is named %s, not by its code', (name) => {
  expect(errorKind(new DOMException('not-a-real-login-1', name))).toBe(name);
});

test('a code that is not a code is passed over', () => {
  const message = 'not-a-real-login-1';
  for (const code of [undefined, null, { message }, [message]]) {
    expect(errorKind(Object.assign(new Error(message), { code }))).toBe('Error');
  }
});

test.each(['not-a-real-login-1', { message: 'not-a-real-login-1' }, undefined, null])(
  'a thrown %j that is no error is not repeated',
  (thrown) => {
    expect(errorKind(thrown)).toBe('unknown error');
  },
);

// `npm run types` checks the tests from here on: an answer with a missing, misspelt or extra member
// does not compile, and a `@ts-expect-error` line fails when the line below it does compile.
const DATE = '2026-12-26T21:21:47Z';
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const COMMIT_ROW = {
  commit: COMMIT,
  author: 'someone',
  date: DATE,
  message: 'A message',
} satisfies CommitRow;
const FILE = {
  path: 'a.ts',
  status: 'modified',
  additions: 2,
  deletions: 1,
  patch: '@@',
} satisfies ChangedFile;
const ISSUE_ROW = {
  number: 116,
  title: 'A title',
  state: 'open',
  author: 'someone',
  updatedAt: DATE,
} satisfies IssueRow;
const DETAIL = {
  ...ISSUE_ROW,
  body: 'A text',
  commentCount: 1,
  commentsPage: 1,
  comments: [{ author: 'someone', date: DATE, body: 'A comment' }],
} satisfies IssueDetail;
const OPENED = {
  ok: true,
  account: 'work',
  repo: 'owner/name',
  branch: 'main',
  commit: COMMIT,
  folder: '/srv/copies/repos/owner/name/0123456789abcdef0123456789abcdef',
  fetchedAt: DATE,
  fileCount: 20,
  sizeBytes: 2_000,
  leftOut: { links: 1, submodules: 0 },
} satisfies AnswerOf<'open'>;

const ANSWERS = {
  repos: {
    ok: true,
    repos: [
      {
        account: 'work',
        repo: 'owner/name',
        defaultBranch: 'main',
        liveBranch: 'main',
        isPrivate: true,
        isArchived: false,
        pushedAt: DATE,
      },
    ],
    accounts: [{ account: 'work', state: 'listed' }],
  },
  open: OPENED,
  branches: { ok: true, branches: [{ name: 'main', commit: COMMIT }], hasMore: false },
  history: { ok: true, commits: [COMMIT_ROW], hasMore: false },
  commit: { ok: true, ...COMMIT_ROW, files: [FILE], hasMore: false },
  issues: { ok: true, issues: [ISSUE_ROW], hasMore: false },
  issue: { ok: true, ...DETAIL },
  pull_requests: { ok: true, pullRequests: [ISSUE_ROW], hasMore: false },
  pull_request: {
    ok: true,
    ...DETAIL,
    branch: 'topic',
    into: 'main',
    files: [FILE],
    hasMore: false,
  },
  pull_request_reviews: {
    ok: true,
    reviews: [{ author: 'someone', date: DATE, verdict: 'approved', body: 'A review' }],
    lineComments: [{ author: 'someone', date: DATE, path: 'a.ts', line: 2, body: 'A comment' }],
    hasMore: false,
  },
} satisfies { [Name in keyof OperationShapes]: AnswerOf<Name> };

const FULL_INPUTS = {
  repos: {},
  open: { repo: 'owner/name', branch: 'main' },
  branches: { repo: 'owner/name', page: 2 },
  history: { repo: 'owner/name', branch: 'main', path: 'src', page: 2 },
  commit: { repo: 'owner/name', commit: COMMIT },
  issues: { repo: 'owner/name', state: 'all', page: 2 },
  issue: { repo: 'owner/name', number: 116, page: 2 },
  pull_requests: { repo: 'owner/name', state: 'closed', page: 2 },
  pull_request: { repo: 'owner/name', number: 116, page: 2 },
  pull_request_reviews: { repo: 'owner/name', number: 116, page: 2 },
} satisfies { [Name in keyof OperationShapes]: Required<OperationShapes[Name]['input']> };

test('each of the ten operations has a type for its input and its answer', () => {
  const answers: Answer[] = Object.values(ANSWERS);
  expect(answers).toHaveLength(10);
  expect(Object.keys(FULL_INPUTS)).toEqual(Object.keys(ANSWERS));
});

test('an answer or an input of another form does not compile', () => {
  const { folder, ...withoutFolder } = OPENED;
  // @ts-expect-error `folder` is missing.
  withoutFolder satisfies AnswerOf<'open'>;
  // @ts-expect-error `foldr` is misspelt.
  ({ ...withoutFolder, foldr: folder }) satisfies AnswerOf<'open'>;
  // @ts-expect-error The member of a pull request list is `pullRequests`.
  ({ ok: true, issues: [ISSUE_ROW], hasMore: false }) satisfies AnswerOf<'pull_requests'>;
  // @ts-expect-error A merged pull request is among the closed ones.
  ({ repo: 'owner/name', state: 'merged' }) satisfies OperationShapes['pull_requests']['input'];
  ({ repo: 'owner/name' }) satisfies OperationShapes['history']['input'];
  expect(folder).toBe(OPENED.folder);
});

test('only the type of a too_big answer has the four numbers', () => {
  // @ts-expect-error `busy` takes no numbers.
  const busy = refusal('busy', { sizeBytes: 2_000 });
  // @ts-expect-error `busy` has no numbers to read.
  expect(!busy.ok && busy.refusal === 'busy' && busy.sizeBytes).toBeUndefined();
  const tooBig = refusal('too_big', { sizeBytes: 2_000 });
  expect(!tooBig.ok && tooBig.refusal === 'too_big' && tooBig.sizeBytes).toBe(2_000);
});
