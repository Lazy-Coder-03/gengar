import { afterEach, expect, test, vi } from 'vitest';
import { cleanUpDaily, createOperations } from './operations.ts';
import { refusal } from './refusals.ts';
import type { AccountState, Answer, Copies, Repo, Repos } from './types.ts';

const DAY = 24 * 60 * 60 * 1000;
const REPO: Repo = {
  account: 'work',
  repo: 'example-owner/example-repo',
  defaultBranch: 'main',
  liveBranch: 'production',
  isPrivate: true,
  isArchived: false,
  pushedAt: '2030-01-01T00:00:00Z',
};
const OPENED: Answer = { ok: true, folder: '/srv/copies/repos/example-owner/example-repo/1' };

const list = vi.fn<Repos['list']>();
const openCopy = vi.fn<Copies['open']>(async () => OPENED);
const cleanUp = vi.fn<Copies['cleanUp']>(async () => {});
const copies: Copies = { open: openCopy, cleanUp, stop: () => {} };
const operations = createOperations({
  repos: { list, find: async () => ({ refusal: 'not_in_list' }) },
  githubGet: () => Promise.reject(new Error('Not used here')),
  copies,
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function run(name: string, body: Record<string, unknown> = {}): Promise<Answer> {
  const operation = operations[name];
  if (operation === undefined) throw new Error(`There is no operation ${name}`);
  return operation.run(body);
}

function accountsWith(
  personal: AccountState['state'],
  work: AccountState['state'],
): AccountState[] {
  return [
    { account: 'personal', state: personal },
    { account: 'work', state: work },
  ];
}

test('the ten operations stand together, each with the members it takes', () => {
  const members = Object.entries(operations).map(([name, operation]) => [name, operation.members]);
  expect(Object.fromEntries(members)).toStrictEqual({
    repos: [],
    open: ['repo', 'branch'],
    branches: ['repo', 'page'],
    history: ['repo', 'branch', 'path', 'page'],
    commit: ['repo', 'commit'],
    issues: ['repo', 'state', 'page'],
    issue: ['repo', 'number', 'page'],
    pull_requests: ['repo', 'state', 'page'],
    pull_request: ['repo', 'number', 'page'],
    pull_request_reviews: ['repo', 'number', 'page'],
  });
});

test.each([
  ['both accounts are listed', accountsWith('listed', 'listed')],
  ['only the first one is', accountsWith('listed', 'login_missing')],
  ['only the second one is', accountsWith('rate_limited', 'listed')],
])('repos: the list is answered when %s, the accounts first', async (_what, accounts) => {
  list.mockResolvedValue({ repos: [REPO], accounts });
  const answer = await run('repos');
  expect(answer).toStrictEqual({ ok: true, accounts, repos: [REPO] });
  // A caller that shortens a long answer cuts its end.
  expect(Object.keys(answer)).toStrictEqual(['ok', 'accounts', 'repos']);
});

test('repos: with no account listed, the answer is what the first one met', async () => {
  list.mockResolvedValue({
    repos: [REPO],
    accounts: accountsWith('rate_limited', 'login_missing'),
  });
  expect(await run('repos')).toStrictEqual(refusal('rate_limited'));
});

test('open: the copy of the named branch, or of no branch, is asked for', async () => {
  expect(await run('open', { repo: REPO.repo })).toStrictEqual(OPENED);
  expect(await run('open', { repo: REPO.repo, branch: 'feature/one' })).toStrictEqual(OPENED);
  expect(openCopy.mock.calls).toStrictEqual([
    [REPO.repo, undefined],
    [REPO.repo, 'feature/one'],
  ]);
});

test.each([
  {},
  { repo: '../../etc' },
  { repo: 7 },
  { repo: REPO.repo, branch: '..' },
  { repo: REPO.repo, branch: '-x' },
  { repo: REPO.repo, branch: 'a b' },
  { repo: REPO.repo, branch: 'main:refs/heads/z' },
  { repo: REPO.repo, branch: 'main\0' },
  { repo: REPO.repo, branch: '' },
  { repo: REPO.repo, branch: null },
])('open: %j is a bad request and opens nothing', async (body) => {
  expect(await run('open', body)).toStrictEqual(refusal('bad_request'));
  expect(openCopy).not.toHaveBeenCalled();
});

test('old copies are cleaned up once a day, by a timer that keeps no process alive', () => {
  vi.useFakeTimers();
  const timer = cleanUpDaily(copies);
  expect(timer.hasRef()).toBe(false);

  vi.advanceTimersByTime(DAY - 1);
  expect(cleanUp).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(cleanUp).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(DAY);
  expect(cleanUp).toHaveBeenCalledTimes(2);
});

test('a daily clean-up that fails is logged by its kind, and the next day has its own', async () => {
  vi.useFakeTimers();
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  cleanUp.mockRejectedValueOnce(new TypeError('text that may hold a path'));
  const timer = cleanUpDaily(copies);

  await vi.advanceTimersByTimeAsync(DAY);
  expect(error.mock.calls).toStrictEqual([['The daily clean-up failed (TypeError)']]);
  await vi.advanceTimersByTimeAsync(DAY);
  expect(cleanUp).toHaveBeenCalledTimes(2);
  expect(error).toHaveBeenCalledOnce();
  clearInterval(timer);
  error.mockRestore();
});
