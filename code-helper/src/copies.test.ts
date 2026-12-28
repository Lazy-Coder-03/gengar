import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type Played, playCopiesAndCleanUp } from '../test/seeded-player.ts';
import { createCopies } from './copies.ts';
import { createCopyStore } from './copy-store.ts';
import type {
  Answer,
  Copies,
  Copy,
  CopyStore,
  GithubResult,
  RefusalKind,
  Repo,
  WriteCopy,
} from './types.ts';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const START = Date.parse('2030-01-01T00:00:00Z');
const REPO = 'example-owner/example-repo';
const OTHER_REPO = 'example-owner/other-repo';
const LOGIN = { account: 'work' as const, token: 'not-a-real-login-1' };
/** Each file and each folder of a copy takes a block of the disk besides the content. */
const BLOCK = 4_096;
/** All copies together have room for four with one file of 1,000 bytes. */
const LIMITS = { bytes: 1_000, files: 4, allBytes: 4 * (1_000 + BLOCK) };
const LEFT_OUT = { links: 1, submodules: 2 };
const FIRST = 'a'.repeat(40);
const SECOND = 'b'.repeat(40);

type Order = Parameters<WriteCopy>[0];
type Written = Awaited<ReturnType<WriteCopy>>;
type FindResult = Awaited<ReturnType<Parameters<typeof createCopies>[0]['repos']['find']>>;

/** Stops a fake where it is: `reached` ends when the fake is there, and `release` lets it go on. */
type Gate<Value> = { reached: Promise<Value>; reach(value: Value): void } & {
  released: Promise<void>;
  release(): void;
};

let directory: string;
let time: number;
let store: CopyStore;
let copies: Copies;
let found: Map<string, FindResult>;
/** The repos that were looked for in the list, and what happens before each answer. */
let askedFor: string[];
let beforeFind: () => Promise<void>;
/** What GitHub answers for a path, and the paths it was asked for. */
let github: Map<string, GithubResult>;
let requests: string[];
let requestGates: Map<string, Gate<void>>;
/** What the writer was asked for, and what it does in place of a whole copy. */
let orders: Order[];
let writeGates: Gate<Order>[];
let writeResults: (() => Written)[];
let error: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'copies-'));
  const stateDirectory = join(directory, 'state');
  const copiesDirectory = join(directory, 'copies');
  await mkdir(stateDirectory);
  await mkdir(copiesDirectory);
  time = START;
  const now = () => new Date(time);
  store = createCopyStore({ stateDirectory, copiesDirectory, now });
  store.emptyAtStart();

  found = new Map();
  askedFor = [];
  beforeFind = async () => {};
  github = new Map();
  requests = [];
  requestGates = new Map();
  orders = [];
  writeGates = [];
  writeResults = [];
  for (const repo of [REPO, OTHER_REPO]) {
    found.set(repo, { repo: repoNamed(repo), login: LOGIN });
    github.set(`/repos/${repo}`, { status: 'ok', body: {} });
    setBranch(FIRST, { repo });
  }

  copies = createCopies({
    repos: {
      list: () => Promise.reject(new Error('Not used here')),
      find: async (repo) => {
        askedFor.push(repo);
        await beforeFind();
        return found.get(repo) ?? { refusal: 'not_in_list' };
      },
    },
    githubGet: async (login, path, query) => {
      expect(login).toBe(LOGIN);
      requests.push(query === undefined ? path : `${path}?${new URLSearchParams(query)}`);
      const gate = requestGates.get(path);
      requestGates.delete(path);
      gate?.reach();
      await gate?.released;
      return github.get(path) ?? { status: 'not_found' };
    },
    writeCopy,
    store,
    now,
    gitUrl: 'https://git.example',
    limits: LIMITS,
  });
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rm(directory, { recursive: true });
});

function repoNamed(repo: string): Repo {
  return {
    account: 'work',
    repo,
    defaultBranch: 'main',
    liveBranch: 'main',
    isPrivate: true,
    isArchived: false,
    pushedAt: '2029-12-31T00:00:00Z',
  };
}

function branchPath(repo = REPO, branch = 'main'): string {
  return `/repos/${repo}/branches/${encodeURIComponent(branch)}`;
}

function treePath(commit: string, repo = REPO): string {
  return `/repos/${repo}/git/trees/${commit}`;
}

/** Puts the branch at a commit whose files have these sizes. */
function setBranch(commit: string, { repo = REPO, branch = 'main', sizes = [100] } = {}): void {
  github.set(branchPath(repo, branch), { status: 'ok', body: { commit: { sha: commit } } });
  setTree(sizes.map(blob), { commit, repo });
}

function setTree(tree: unknown, { commit = FIRST, repo = REPO } = {}): void {
  github.set(treePath(commit, repo), { status: 'ok', body: { tree, truncated: true } });
}

function blob(size: number): object {
  return { path: `file-${size}`, type: 'blob', size };
}

/** Writes real files as the real writer does, and as that one leaves nothing when it is aborted. */
async function writeCopy(order: Order): Promise<Written> {
  orders.push(order);
  const gate = writeGates.shift();
  const result = writeResults.shift();
  await mkdir(order.folder, { recursive: true });
  await writeFile(join(order.folder, 'part.txt'), 'part');
  if (gate !== undefined) {
    gate.reach(order);
    const aborted = new Promise<void>((resolve) => {
      order.signal.addEventListener('abort', () => resolve());
    });
    await Promise.race([gate.released, aborted]);
  }
  if (order.signal.aborted) {
    await rm(order.folder, { recursive: true });
    return { refusal: 'fetch_failed' };
  }
  if (result !== undefined) {
    const written = result();
    if ('refusal' in written) await rm(order.folder, { recursive: true });
    return written;
  }

  const repo = order.url.replace('https://git.example/', '').replace(/\.git$/, '');
  const body = okBody(branchPath(repo, order.branch)) as { commit: { sha: string } };
  const { tree } = okBody(treePath(body.commit.sha, repo)) as {
    tree: { type: string; size?: number }[];
  };
  await writeFile(join(order.folder, 'whole.txt'), body.commit.sha);
  const files = tree.filter((row) => row.type === 'blob');
  const sizeBytes = files.reduce((sum, row) => sum + (row.size ?? 0), 0);
  const folderCount = tree.filter((row) => row.type === 'tree').length;
  const { sha } = body.commit;
  return { commit: sha, fileCount: files.length, folderCount, sizeBytes, leftOut: LEFT_OUT };
}

function writtenAt(commit: string, { fileCount = 1, sizeBytes = 100 } = {}): Written {
  return { commit, fileCount, folderCount: 0, sizeBytes, leftOut: LEFT_OUT };
}

function okBody(path: string): unknown {
  const answer = github.get(path);
  if (answer?.status !== 'ok') throw new Error('The test has no such answer');
  return answer.body;
}

function createGate<Value>(): Gate<Value> {
  const reached = Promise.withResolvers<Value>();
  const released = Promise.withResolvers<void>();
  return {
    reached: reached.promise,
    reach: reached.resolve,
    released: released.promise,
    release: released.resolve,
  };
}

function holdRequest(path: string): Gate<void> {
  const gate = createGate<void>();
  requestGates.set(path, gate);
  return gate;
}

/** Holds the next write that no other gate holds. */
function holdWrite(): Gate<Order> {
  const gate = createGate<Order>();
  writeGates.push(gate);
  return gate;
}

/** Every step that waits for no disk and no gate is done when this ends. */
async function settlePromises(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

/** Opens and expects a whole copy that is the branch's current one. */
async function openCopy(repo = REPO, branch?: string): Promise<Copy> {
  const answer = await copies.open(repo, branch);
  return expectWhole(answer);
}

function expectWhole(answer: Answer): Copy {
  expect(answer).toMatchObject({ ok: true });
  const { repo, branch, folder } = answer as unknown as Copy;
  const copy = store.current(repo, branch);
  if (copy === undefined) throw new Error('The answer names a copy that is not in the list');
  expect(copy.folder).toBe(folder);
  expect(existsSync(join(folder, 'whole.txt'))).toBe(true);
  return copy;
}

function expectRefusal(answer: Answer, kind: RefusalKind): void {
  expect(answer).toMatchObject({ ok: false, refusal: kind });
  expect(JSON.stringify(answer)).not.toContain(directory);
}

async function foldersOnDisk(): Promise<string[]> {
  const repos = join(directory, 'copies', 'repos');
  const folders: string[] = [];
  for (const path of await readdir(repos, { recursive: true })) {
    if (path.split('/').length === 3) folders.push(join(repos, path));
  }
  return folders;
}

/** The folders on disk are those of `expected`, and so is the list of the store. */
async function expectOnly(expected: Copy[]): Promise<void> {
  const folders = expected.map((copy) => copy.folder);
  expect((await foldersOnDisk()).sort()).toStrictEqual(folders.sort());
  // At a time before every use no copy may be removed, so asking for room only tells the sum.
  const roomOf = (copy: Copy) => copy.sizeBytes + (copy.fileCount + copy.folderCount) * BLOCK;
  const bytes = expected.reduce((sum, copy) => sum + roomOf(copy), 0);
  const timeBefore = time;
  time = 0;
  expect(await store.makeRoom(0, bytes)).toBe(true);
  expect(await store.makeRoom(0, bytes - 1)).toBe(false);
  time = timeBefore;
}

test('a first open asks for the branch, sums the tree, fetches and answers the copy', async () => {
  time = START + 789;
  setTree([{ path: 'docs', type: 'tree' }, blob(100), blob(23)]);
  writeResults.push(() => writtenAt(SECOND, { fileCount: 2, sizeBytes: 120 }));

  const answer = await copies.open(REPO);

  const folder = orders[0]?.folder;
  expect(answer).toStrictEqual({
    ok: true,
    account: 'work',
    repo: REPO,
    branch: 'main',
    // The branch moved between the request and the fetch.
    commit: SECOND,
    folder,
    fetchedAt: '2030-01-01T00:00:00Z',
    fileCount: 2,
    sizeBytes: 120,
    leftOut: LEFT_OUT,
  });
  expect(requests).toStrictEqual([branchPath(), `${treePath(FIRST)}?recursive=1`]);
  expect(orders).toStrictEqual([
    {
      url: `https://git.example/${REPO}.git`,
      branch: 'main',
      token: LOGIN.token,
      folder: expect.stringMatching(new RegExp(`^${directory}/copies/repos/${REPO}/[0-9a-f]{32}$`)),
      storeFolder: expect.stringMatching(new RegExp(`^${directory}/state/stores/[0-9a-f]{32}$`)),
      limits: { bytes: 1_000, files: 4 },
      signal: expect.any(AbortSignal),
    },
  ]);
  expect(await foldersOnDisk()).toStrictEqual([folder]);
});

test('a named branch is asked for in one part of the path, and has a copy of its own', async () => {
  setBranch(SECOND, { branch: 'feature/one' });
  const main = await openCopy();
  const feature = await openCopy(REPO, 'feature/one');
  expect(requests[2]).toBe(`/repos/${REPO}/branches/feature%2Fone`);
  expect(feature).toMatchObject({ branch: 'feature/one', commit: SECOND });
  await expectOnly([main, feature]);
});

test.each<RefusalKind>(['login_missing', 'login_refused', 'rate_limited', 'github_unreachable'])(
  'a repo that is not found for %s is refused, without a request and with its copy kept',
  async (kind) => {
    const copy = await openCopy();
    requests = [];
    found.set(REPO, { refusal: kind });
    expectRefusal(await copies.open(REPO), kind);
    expect(requests).toStrictEqual([]);
    await expectOnly([copy]);
  },
);

test('within the hour a copy is answered with no request, and counts as used', async () => {
  const first = await copies.open(REPO);
  requests = [];
  time += HOUR - 1;
  // GitHub takes a name in any case, and the list has one spelling.
  found.set(REPO.toUpperCase(), found.get(REPO) as FindResult);

  expect(await copies.open(REPO.toUpperCase())).toStrictEqual(first);

  expect(requests).toStrictEqual([]);
  expect(orders).toHaveLength(1);
  const copy = store.current(REPO, 'main');
  expect(copy?.usedAt).toStrictEqual(new Date(time));
  expect(copy?.checkedAt).toStrictEqual(new Date(START));
});

test.each([
  ['at exactly one hour', HOUR],
  ['with a check in the future', -1],
])('%s the branch is asked, and an unmoved one never waits for a turn', async (_, passed) => {
  const copy = await openCopy();
  const other = holdWrite();
  const running = copies.open(OTHER_REPO);
  await other.reached;
  requests = [];
  time += passed;

  expect(expectWhole(await copies.open(REPO))).toBe(copy);

  expect(requests).toStrictEqual([branchPath()]);
  expect([copy.checkedAt, copy.usedAt]).toStrictEqual([new Date(time), new Date(time)]);
  expect(copy.fetchedAt).toStrictEqual(new Date(START));
  other.release();
  await running;
});

test('after the clock is set back, a branch that moved is fetched', async () => {
  const old = await openCopy();
  setBranch(SECOND);
  time -= DAY;
  const copy = await openCopy();
  expect(copy.commit).toBe(SECOND);
  expect(old.isReplaced).toBe(true);
  await expectOnly([old, copy]);
});

test('the check counts from the start of a fetch, not from its end', async () => {
  const write = holdWrite();
  const opened = copies.open(REPO);
  await write.reached;
  time += 9 * MINUTE;
  write.release();
  const copy = expectWhole(await opened);
  expect(copy.checkedAt).toStrictEqual(new Date(START));
  expect(copy.fetchedAt).toStrictEqual(new Date(START));
  expect(copy.usedAt).toStrictEqual(new Date(time));
});

test('the life of a copy: fetched, fresh, due, replaced, kept, removed, unused, removed', async () => {
  const first = await openCopy();
  await expectOnly([first]);

  time += 30 * MINUTE;
  expect(await openCopy()).toBe(first);
  time += 30 * MINUTE;
  expect(await openCopy()).toBe(first);
  await expectOnly([first]);

  time += HOUR;
  setBranch(SECOND, { sizes: [200] });
  const second = await openCopy();
  expect(second.commit).toBe(SECOND);
  expect(first.isReplaced).toBe(true);
  const replacedAt = time;

  time = replacedAt + 59 * MINUTE;
  await copies.cleanUp();
  await expectOnly([first, second]);
  expect(await readFile(join(first.folder, 'whole.txt'), 'utf8')).toBe(FIRST);

  time = replacedAt + HOUR;
  await copies.cleanUp();
  await expectOnly([second]);

  time = replacedAt + 14 * DAY - 1;
  await copies.cleanUp();
  await expectOnly([second]);

  time = replacedAt + 14 * DAY;
  await copies.cleanUp();
  await expectOnly([]);

  time = START + 15 * DAY;
  const third = await openCopy();
  expect(third.folder).not.toBe(second.folder);
  await expectOnly([third]);
});

test('the life of a copy: a fetch stopped partway leaves no copy and no folder', async () => {
  const write = holdWrite();
  const opened = copies.open(REPO);
  const { folder } = await write.reached;
  expect(existsSync(folder)).toBe(true);
  copies.stop();
  expectRefusal(await opened, 'busy');
  await expectOnly([]);
});

/** Each way in which the helper learns that the accounts have lost the repo. */
const LOSSES: [name: string, lose: () => void][] = [
  ['the list', () => found.delete(REPO)],
  [
    'GitHub',
    () => {
      github.delete(branchPath(REPO, 'lost'));
      github.set(`/repos/${REPO}`, { status: 'not_found' });
    },
  ],
];

test.each(LOSSES)(
  'the life of a copy: a repo that %s loses during its fetch leaves no copy and no folder',
  async (_, lose) => {
    const old = await openCopy();
    setBranch(SECOND);
    time += HOUR;
    const write = holdWrite();
    const opened = copies.open(REPO);
    const { folder, signal } = await write.reached;
    const next = copies.open(OTHER_REPO);
    await settlePromises();
    expect(orders).toHaveLength(2);
    expect(signal.aborted).toBe(false);

    lose();
    expectRefusal(await copies.open(REPO, 'lost'), 'access_gone');
    expect(existsSync(old.folder)).toBe(false);

    // The write is never released: the loss ends it, and the next turn starts.
    expect(signal.aborted).toBe(true);
    expectRefusal(await opened, 'access_gone');
    expect(existsSync(folder)).toBe(false);
    await expectOnly([expectWhole(await next)]);
  },
);

test.each(LOSSES)(
  'the life of a copy: a repo that %s loses is not fetched by a call that waits',
  async (_, lose) => {
    const other = holdWrite();
    const running = copies.open(OTHER_REPO);
    await other.reached;
    const waiting = copies.open(REPO);
    await settlePromises();

    lose();
    const answer = await copies.open(REPO, 'lost');
    expect(answer).toMatchObject({ ok: false });

    other.release();
    expectRefusal(await waiting, 'access_gone');
    expect(orders).toHaveLength(1);
    await expectOnly([expectWhole(await running)]);
  },
);

test.each([
  ['the branch', branchPath()],
  ['the tree', treePath(SECOND)],
])(
  'the life of a copy: a repo lost while GitHub is asked for %s is not fetched',
  async (_, path) => {
    await openCopy();
    setBranch(SECOND);
    time += HOUR;
    const request = holdRequest(path);
    const opened = copies.open(REPO);
    await request.reached;
    found.delete(REPO);
    expectRefusal(await copies.open(REPO.toUpperCase()), 'access_gone');
    request.release();
    expectRefusal(await opened, 'access_gone');
    expect(orders).toHaveLength(1);
    await expectOnly([]);
  },
);

test('the life of a copy: a lost repo whose old commit is still shown is not answered', async () => {
  const copy = await openCopy();
  time += HOUR;
  const other = holdWrite();
  const running = copies.open(OTHER_REPO);
  await other.reached;
  const request = holdRequest(branchPath());
  const opened = copies.open(REPO);
  await request.reached;
  found.delete(REPO);
  const removal = copies.open(REPO);
  request.release();
  // The answer waits for the removal, and not for the fetch that runs.
  expectRefusal(await opened, 'access_gone');
  expect(existsSync(copy.folder)).toBe(false);
  await removal;
  other.release();
  await running;
});

test('the life of a copy: one that a clean-up takes during the request is fetched again', async () => {
  const old = await openCopy();
  time += 14 * DAY;
  const request = holdRequest(branchPath());
  const opened = copies.open(REPO);
  await request.reached;
  await copies.cleanUp();
  expect(existsSync(old.folder)).toBe(false);
  request.release();
  const copy = expectWhole(await opened);
  expect(copy.folder).not.toBe(old.folder);
  await expectOnly([copy]);
});

test('the life of a copy: a repo that comes back is fetched, also beside its old fetch', async () => {
  const write = holdWrite();
  const old = copies.open(REPO);
  await write.reached;
  const before = found.get(REPO) as FindResult;
  found.delete(REPO);
  expectRefusal(await copies.open(REPO.toUpperCase()), 'not_in_list');
  found.set(REPO, before);

  const opened = copies.open(REPO);
  expectRefusal(await old, 'access_gone');
  await expectOnly([expectWhole(await opened)]);
});

test('the life of a copy: a writer that throws leaves nothing, and the next fetch runs', async () => {
  writeResults.push(() => {
    throw new Error('The writer broke');
  });
  await expect(copies.open(REPO)).rejects.toThrow('The writer broke');
  await expectOnly([]);
  await expectOnly([await openCopy()]);
});

test.each(['cleanUp', 'makeRoom', 'newFolder', 'newStoreFolder', 'add'] as const)(
  'the life of a copy: a store that throws in %s leaves nothing, and the next fetch runs',
  async (name) => {
    vi.spyOn(store, name).mockImplementationOnce(() => {
      throw new Error('The store broke');
    });
    await expect(copies.open(REPO)).rejects.toThrow('The store broke');
    await expectOnly([]);
    await expectOnly([await openCopy()]);
    expect(error).not.toHaveBeenCalled();
  },
);

test.each([
  ['bytes', [blob(600), blob(401)], { sizeBytes: 1_001, fileCount: 2 }],
  [
    'files',
    [blob(1), blob(2), blob(3), { type: 'tree' }, { type: 'commit' }],
    { sizeBytes: 6, fileCount: 5 },
  ],
])('limits: a tree over the %s is refused, with nothing fetched', async (_, tree, numbers) => {
  const old = await openCopy();
  time += HOUR;
  setBranch(SECOND);
  setTree(tree, { commit: SECOND });
  const answer = await copies.open(REPO);
  expectRefusal(answer, 'too_big');
  expect(answer).toMatchObject({ ...numbers, limitBytes: 1_000, limitFiles: 4 });
  expect(orders).toHaveLength(1);
  expect(store.current(REPO, 'main')).toBeUndefined();
  await expectOnly([old]);
});

test('limits: a tree at both limits is fetched, also when GitHub cut it short', async () => {
  setTree([blob(400), blob(300), blob(300), { path: 'docs', type: 'tree', size: 0 }]);
  await expectOnly([await openCopy()]);
});

test("limits: the writer's own refusal is answered with its numbers", async () => {
  const old = await openCopy();
  time += HOUR;
  setBranch(SECOND);
  const numbers = { sizeBytes: 1_200, limitBytes: 1_000, fileCount: 3, limitFiles: 4 };
  writeResults.push(() => ({ refusal: 'too_big', ...numbers }));
  const answer = await copies.open(REPO);
  expectRefusal(answer, 'too_big');
  expect(answer).toMatchObject(numbers);
  expect(store.current(REPO, 'main')).toBeUndefined();
  await expectOnly([old]);
});

test.each([
  ['a short commit', { commit: { sha: 'a'.repeat(39) } }],
  ['a path as commit', { commit: { sha: '../../x' } }],
  ['no commit', {}],
  ['no object', null],
])('limits: a branch with %s is unreadable', async (_, body) => {
  github.set(branchPath(), { status: 'ok', body });
  expectRefusal(await copies.open(REPO), 'github_unreachable');
  expect(requests).toHaveLength(1);
});

test.each([
  ['no list', undefined],
  ['a list of another type', { length: 1 }],
  ['a size as text', [{ type: 'blob', size: '1' }]],
  ['a size below zero', [blob(2_000), blob(-1_500)]],
  ['half a byte', [blob(0.5)]],
  ['an endless size', [blob(Number.POSITIVE_INFINITY)]],
  ['a file without a size', [{ type: 'blob' }]],
])('limits: a tree with %s is unreadable, with the copy kept', async (_, tree) => {
  const copy = await openCopy();
  time += HOUR;
  setBranch(SECOND);
  setTree(tree, { commit: SECOND });
  expectRefusal(await copies.open(REPO), 'github_unreachable');
  expect(orders).toHaveLength(1);
  expect(store.current(REPO, 'main')).toBe(copy);
});

test('limits: a live branch with a name git would misread is unreadable', async () => {
  const repo = { ...repoNamed(REPO), liveBranch: '--upload-pack=x' };
  found.set(REPO, { repo, login: LOGIN });
  expectRefusal(await copies.open(REPO), 'github_unreachable');
  expect(requests).toStrictEqual([]);
});

test('limits: each file and each folder takes room besides the content', async () => {
  setTree([blob(1), blob(1), blob(1), { path: 'docs', type: 'tree' }]);
  const makeRoom = vi.spyOn(store, 'makeRoom');
  expect(await copies.open(REPO)).toMatchObject({ fileCount: 3, sizeBytes: 3 });
  expect(makeRoom).toHaveBeenCalledWith(4 * BLOCK + 3, LIMITS.allBytes);
});

test('limits: copies of nested folders fill the room of all copies', async () => {
  for (const branch of ['one', 'two', 'three']) setBranch(FIRST, { branch });
  // Two folders in each copy, and all copies have room for four.
  setTree([
    { path: 'docs', type: 'tree' },
    { path: 'docs/old', type: 'tree' },
  ]);
  const one = await openCopy(REPO, 'one');
  const two = await openCopy(REPO, 'two');
  expectRefusal(await copies.open(REPO, 'three'), 'busy');
  await expectOnly([one, two]);
});

test('limits: room is made before the fetch, and without room the call is told to wait', async () => {
  const names = ['one', 'two', 'three', 'four', 'five'];
  for (const branch of names) setBranch(FIRST, { branch, sizes: [1_000] });
  const one = await openCopy(REPO, 'one');
  time += 1;
  const two = await openCopy(REPO, 'two');
  const three = await openCopy(REPO, 'three');
  const four = await openCopy(REPO, 'four');

  time = START + HOUR - 1;
  expectRefusal(await copies.open(REPO, 'five'), 'busy');
  expect(orders).toHaveLength(4);
  await expectOnly([one, two, three, four]);

  time = START + HOUR;
  const write = holdWrite();
  const opened = copies.open(REPO, 'five');
  await write.reached;
  expect(existsSync(one.folder)).toBe(false);
  write.release();
  await expectOnly([two, three, four, expectWhole(await opened)]);
});

const HIDDEN = ['not_found', 'forbidden'] as const;

test.each(HIDDEN.flatMap((branch) => HIDDEN.map((repo) => [branch, repo] as const)))(
  'access: a branch that is %s in a repo that is %s removes every copy of the repo',
  async (branch, repo) => {
    setBranch(FIRST, { branch: 'dev' });
    await openCopy(REPO, 'dev');
    await openCopy();
    const other = await openCopy(OTHER_REPO);
    time += HOUR;
    setBranch(SECOND);
    await openCopy();
    expect(await foldersOnDisk()).toHaveLength(4);

    time += HOUR;
    requests = [];
    github.set(branchPath(), { status: branch });
    github.set(`/repos/${REPO}`, { status: repo });
    expectRefusal(await copies.open(REPO), 'access_gone');
    expect(requests).toStrictEqual([branchPath(), `/repos/${REPO}`]);
    await expectOnly([other]);
  },
);

test.each([
  ['not_found', 'no_such_branch'],
  ['forbidden', 'not_found'],
] as const)(
  'access: a branch that is %s in a repo that answers is refused as %s',
  async (status, kind) => {
    const copy = await openCopy();
    time += HOUR;
    github.set(branchPath(), { status });
    expectRefusal(await copies.open(REPO), kind);
    expect(copy.isReplaced).toBe(true);
    // A reader of the last answer keeps its hour.
    await expectOnly([copy]);
  },
);

test('access: a repo that left the list loses its copies, the replaced one too', async () => {
  const copy = await openCopy();
  time += HOUR;
  github.set(branchPath(), { status: 'not_found' });
  expectRefusal(await copies.open(REPO), 'no_such_branch');
  await expectOnly([copy]);

  found.delete(REPO);
  expectRefusal(await copies.open(REPO.toUpperCase()), 'access_gone');
  await expectOnly([]);
  expectRefusal(await copies.open(REPO), 'not_in_list');
});

test('access: a repo that left the list loses an older copy when a newer one is gone', async () => {
  setBranch(FIRST, { branch: 'dev' });
  const older = await openCopy();
  await openCopy(REPO, 'dev');
  time += 13 * DAY;
  await openCopy();
  time += DAY;
  await copies.cleanUp();
  await expectOnly([older]);
  found.delete(REPO);
  expectRefusal(await copies.open(REPO), 'access_gone');
  await expectOnly([]);
});

test('access: a repo outside the list has no copy to lose when a clean-up took it', async () => {
  await openCopy();
  time += 14 * DAY;
  await copies.cleanUp();
  found.delete(REPO);
  expectRefusal(await copies.open(REPO), 'not_in_list');
  expectRefusal(await copies.open('nobody/nothing'), 'not_in_list');
});

const STATUSES = [
  ['login_refused', 'login_refused'],
  ['rate_limited', 'rate_limited'],
  ['unreachable', 'github_unreachable'],
] as const;

/** Each request in turn is the one that GitHub refuses. */
test.each([
  ...STATUSES.map(([status, kind]) => ['branch', status, kind] as const),
  ...STATUSES.map(([status, kind]) => ['repo', status, kind] as const),
  ...STATUSES.map(([status, kind]) => ['tree', status, kind] as const),
  ['tree', 'not_found', 'not_found'] as const,
  ['tree', 'forbidden', 'not_found'] as const,
])('access: a %s that is %s keeps the copy as it is', async (asked, status, kind) => {
  const copy = await openCopy();
  const before = structuredClone(copy);
  time += HOUR;
  setBranch(SECOND);
  if (asked === 'repo') github.set(branchPath(), { status: 'not_found' });
  const paths = { branch: branchPath(), repo: `/repos/${REPO}`, tree: treePath(SECOND) };
  github.set(paths[asked], { status });

  expectRefusal(await copies.open(REPO), kind);
  expect(orders).toHaveLength(1);
  expect(store.current(REPO, 'main')).toStrictEqual(before);
  await expectOnly([copy]);
});

test('access: a fetch that fails keeps the copy as it is, and the next call tries again', async () => {
  const copy = await openCopy();
  const before = structuredClone(copy);
  time += HOUR;
  setBranch(SECOND);
  writeResults.push(() => ({ refusal: 'fetch_failed' }));
  expectRefusal(await copies.open(REPO), 'fetch_failed');
  expect(store.current(REPO, 'main')).toStrictEqual(before);
  await expectOnly([copy]);
  expect((await openCopy()).commit).toBe(SECOND);
});

test('one at a time: fetches run in the order asked, and a failed one does not stop the next', async () => {
  const branches = ['one', 'two', 'three'];
  for (const branch of branches) setBranch(FIRST, { branch });
  writeResults.push(() => ({ refusal: 'fetch_failed' }));
  const gates = branches.map(() => holdWrite());
  const opened = branches.map((branch) => copies.open(REPO, branch));

  const started: string[] = [];
  for (const gate of gates) {
    started.push((await gate.reached).branch);
    await settlePromises();
    expect(orders.map((order) => order.branch)).toStrictEqual(started);
    gate.release();
  }
  expect(started).toStrictEqual(branches);
  const [one, two, three] = await Promise.all(opened);
  expectRefusal(one as Answer, 'fetch_failed');
  await expectOnly([expectWhole(two as Answer), expectWhole(three as Answer)]);
});

test('one at a time: two calls for one branch give one fetch and one folder', async () => {
  const write = holdWrite();
  const first = copies.open(REPO);
  await write.reached;
  const second = copies.open(REPO, 'main');
  await settlePromises();
  time += MINUTE;
  write.release();
  const copy = expectWhole(await first);
  expect(await second).toStrictEqual(await first);
  expect(orders).toHaveLength(1);
  await expectOnly([copy]);
});

test('one at a time: a call takes a copy of its commit that an earlier turn happened to fetch', async () => {
  const write = holdWrite();
  const first = copies.open(REPO);
  await write.reached;
  time += 1;
  setBranch(SECOND);
  const second = copies.open(REPO);
  await settlePromises();
  write.release();
  expect(await first).toMatchObject({ commit: SECOND });
  expect(await second).toStrictEqual(await first);
  expect(orders).toHaveLength(1);
});

test('one at a time: a copy found at the turn of a call counts as used then', async () => {
  const gates = [holdWrite(), holdWrite()];
  const opened = [copies.open(REPO), copies.open(OTHER_REPO)];
  await gates[0]?.reached;
  opened.push(copies.open(REPO));
  await settlePromises();
  for (const gate of gates) {
    await gate.reached;
    time += 4 * MINUTE;
    gate.release();
  }
  const [copy] = (await Promise.all(opened)).map(expectWhole);
  expect(orders).toHaveLength(2);
  expect(copy?.usedAt).toStrictEqual(new Date(START + 8 * MINUTE));
});

test('one at a time: a branch that moves and goes back during a fetch is fetched again', async () => {
  const write = holdWrite();
  writeResults.push(() => writtenAt(SECOND));
  const first = copies.open(REPO);
  await write.reached;
  // Git has read SECOND, and GitHub names FIRST again.
  const second = copies.open(REPO);
  await settlePromises();
  write.release();
  expect(await first).toMatchObject({ commit: SECOND });
  expect(expectWhole(await second).commit).toBe(FIRST);
  expect(orders).toHaveLength(2);
});

test('one at a time: calls that come together for a repo that is too big ask for one tree', async () => {
  setTree([blob(1_001)]);
  const answers = await Promise.all([copies.open(REPO), copies.open(REPO), copies.open(REPO)]);
  for (const answer of answers) expectRefusal(answer, 'too_big');
  expect(requests.filter((path) => path.startsWith(treePath(FIRST)))).toHaveLength(1);

  // A refusal is not kept.
  setTree([blob(1_000)]);
  await expectOnly([await openCopy()]);
});

test('one at a time: calls that were told of two commits share no turn', async () => {
  const write = holdWrite();
  const running = copies.open(OTHER_REPO);
  await write.reached;
  setBranch(FIRST, { sizes: [1_001] });
  const first = copies.open(REPO);
  await settlePromises();
  setBranch(SECOND);
  const second = copies.open(REPO);
  await settlePromises();
  write.release();
  await running;
  expectRefusal(await first, 'too_big');
  expect(expectWhole(await second).commit).toBe(SECOND);
});

test('one at a time: a turn is joined until its git starts, and the next one from then on', async () => {
  const firstTree = holdRequest(treePath(FIRST));
  const write = holdWrite();
  writeResults.push(() => ({ refusal: 'fetch_failed' }));
  const first = copies.open(REPO);
  await firstTree.reached;
  const joined = copies.open(REPO);
  await settlePromises();
  firstTree.release();
  await write.reached;

  const secondTree = holdRequest(treePath(FIRST));
  const late = copies.open(REPO);
  await settlePromises();
  write.release();
  expectRefusal(await first, 'fetch_failed');
  expect(await joined).toStrictEqual(await first);

  // The end of the first turn leaves the second one open to later calls.
  await secondTree.reached;
  const later = copies.open(REPO);
  await settlePromises();
  secondTree.release();
  const copy = expectWhole(await late);
  expect(await later).toStrictEqual(await late);
  expect(requests.filter((path) => path.startsWith(treePath(FIRST)))).toHaveLength(2);
  expect(orders).toHaveLength(2);
  await expectOnly([copy]);
});

test('one at a time: calls about two branches at one commit share no turn', async () => {
  setBranch(FIRST, { branch: 'dev' });
  const answers = await Promise.all([copies.open(REPO), copies.open(REPO, 'dev')]);
  expect(orders.map((order) => order.branch)).toStrictEqual(['main', 'dev']);
  await expectOnly(answers.map(expectWhole));
});

test('the account is the one the repo has at the call, also in a shared turn and a kept copy', async () => {
  const write = holdWrite();
  const first = copies.open(REPO);
  await write.reached;
  found.set(REPO, { repo: { ...repoNamed(REPO), account: 'personal' }, login: LOGIN });
  const second = copies.open(REPO);
  await settlePromises();
  write.release();
  expect(await first).toMatchObject({ account: 'work' });
  expect(await second).toMatchObject({ account: 'personal' });
  expect(await copies.open(REPO)).toMatchObject({ account: 'personal' });
  time += HOUR;
  expect(await copies.open(REPO)).toMatchObject({ account: 'personal' });
  expect(orders).toHaveLength(1);
});

test('one at a time: a call that asked about a newer commit fetches it', async () => {
  const write = holdWrite();
  writeResults.push(() => writtenAt(FIRST));
  const first = copies.open(REPO);
  const { folder } = await write.reached;
  await writeFile(join(folder, 'whole.txt'), FIRST);
  setBranch(SECOND, { sizes: [200] });
  time += 1;
  const second = copies.open(REPO);
  await settlePromises();
  write.release();
  expect(await first).toMatchObject({ commit: FIRST, folder });
  expect(await second).toMatchObject({ commit: SECOND });
  expect(existsSync(folder)).toBe(true);
});

test.each([
  ['exactly 10 minutes', 10 * MINUTE, 2],
  ['longer', 10 * MINUTE + 1, 1],
])('one at a time: a call that waited %s', async (_, waited, fetches) => {
  const write = holdWrite();
  const first = copies.open(OTHER_REPO);
  await write.reached;
  const second = copies.open(REPO);
  await settlePromises();
  requests = [];
  time += waited;
  write.release();
  await first;

  const answer = await second;
  expect(orders).toHaveLength(fetches);
  if (fetches === 2) {
    expectWhole(answer);
  } else {
    expectRefusal(answer, 'busy');
    expect(requests).toStrictEqual([]);
  }
});

test('one at a time: a fetch is ended after 10 minutes, and the next one has its own 10', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const hanging = holdWrite();
  const next = holdWrite();
  const first = copies.open(REPO);
  const { signal } = await hanging.reached;
  const second = copies.open(OTHER_REPO);
  vi.advanceTimersByTime(10 * MINUTE - 1);
  expect(signal.aborted).toBe(false);
  vi.advanceTimersByTime(1);
  expect(signal.reason).toMatchObject({ name: 'TimeoutError' });
  expectRefusal(await first, 'fetch_failed');

  const order = await next.reached;
  vi.advanceTimersByTime(10 * MINUTE - 1);
  expect(order.signal.aborted).toBe(false);
  next.release();
  await expectOnly([expectWhole(await second)]);
  expect(vi.getTimerCount()).toBe(0);
});

test('one at a time: a stop ends the fetch that runs and starts none that waits', async () => {
  const write = holdWrite();
  const running = copies.open(REPO);
  const { signal } = await write.reached;
  const waiting = copies.open(OTHER_REPO);
  await settlePromises();
  requests = [];

  copies.stop();
  expect(signal.aborted).toBe(true);
  expectRefusal(await running, 'busy');
  expectRefusal(await waiting, 'busy');
  expectRefusal(await copies.open(OTHER_REPO), 'busy');
  expect(requests).toStrictEqual([branchPath(OTHER_REPO)]);
  expect(orders).toHaveLength(1);
  await expectOnly([]);
});

test.each([
  ['branch', branchPath()],
  ['tree', treePath(FIRST)],
])('one at a time: a stop while GitHub is asked for the %s starts no fetch', async (_, path) => {
  const request = holdRequest(path);
  const opened = copies.open(REPO);
  await request.reached;
  copies.stop();
  request.release();
  expectRefusal(await opened, 'busy');
  expect(orders).toStrictEqual([]);
});

test.each(['cleanUp', 'makeRoom'] as const)(
  'one at a time: a stop or a loss during %s starts no fetch',
  async (name) => {
    const { [name]: real } = store;
    const spy = vi.spyOn(store, name) as unknown as ReturnType<typeof vi.fn>;
    spy.mockImplementationOnce(async (...values: [number, number]) => {
      found.delete(REPO);
      await copies.open(REPO);
      return real(...values);
    });
    expectRefusal(await copies.open(REPO), 'access_gone');

    spy.mockImplementationOnce(async (...values: [number, number]) => {
      copies.stop();
      return real(...values);
    });
    const makeRoom = name === 'makeRoom' ? spy : vi.spyOn(store, 'makeRoom');
    makeRoom.mockClear();
    expectRefusal(await copies.open(OTHER_REPO), 'busy');
    // A call that is off takes no other copy's room.
    expect(makeRoom).toHaveBeenCalledTimes(name === 'makeRoom' ? 1 : 0);
    expect(orders).toStrictEqual([]);
    await expectOnly([]);
  },
);

test('one at a time: a clean-up and a removal do not wait for the fetch that runs', async () => {
  const lost = await openCopy(OTHER_REPO);
  const write = holdWrite();
  const running = copies.open(REPO);
  const { folder } = await write.reached;
  time += 14 * DAY;
  await copies.cleanUp();
  expect(existsSync(lost.folder)).toBe(false);
  expect(existsSync(folder)).toBe(true);
  write.release();
  await expectOnly([expectWhole(await running)]);
});

test('clean-up: old copies go before each fetch, and the store does the work', async () => {
  const old = await openCopy(OTHER_REPO);
  time += 14 * DAY;
  const write = holdWrite();
  const opened = copies.open(REPO);
  await write.reached;
  expect(existsSync(old.folder)).toBe(false);
  write.release();
  const copy = expectWhole(await opened);

  const cleanUp = vi.spyOn(store, 'cleanUp');
  await copies.cleanUp();
  expect(cleanUp).toHaveBeenCalledOnce();
  await expectOnly([copy]);
});

test('clean-up: a repo that left the lists loses its copies, the replaced one too', async () => {
  const kept = await openCopy(OTHER_REPO);
  await openCopy();
  time += HOUR;
  setBranch(SECOND);
  await openCopy();
  found.delete(REPO);
  askedFor = [];

  await copies.cleanUp();
  await expectOnly([kept]);
  expect(askedFor).toStrictEqual([OTHER_REPO, REPO]);
});

test.each<RefusalKind>(['login_missing', 'login_refused', 'rate_limited', 'github_unreachable'])(
  'clean-up: with %s nobody knows whether a repo left the lists, so its copy stays',
  async (kind) => {
    const copy = await openCopy();
    found.set(REPO, { refusal: kind });
    await copies.cleanUp();
    await expectOnly([copy]);
  },
);

test('clean-up: a repo that left the lists while it is fetched goes at the next clean-up', async () => {
  const old = await openCopy();
  time += HOUR;
  setBranch(SECOND);
  const otherWrite = holdWrite();
  const write = holdWrite();
  const other = copies.open(OTHER_REPO);
  await otherWrite.reached;
  // The fetch begins to wait for its turn only while the clean-up asks for the list.
  let opened: Promise<Answer> | undefined;
  beforeFind = async () => {
    beforeFind = async () => {};
    opened = copies.open(REPO);
    await settlePromises();
    found.delete(REPO);
  };
  await copies.cleanUp();
  expect(existsSync(old.folder)).toBe(true);

  otherWrite.release();
  await other;
  await write.reached;
  await copies.cleanUp();
  expect(existsSync(old.folder)).toBe(true);
  write.release();
  if (opened === undefined) throw new Error('The clean-up asked for no repo');
  const copy = expectWhole(await opened);
  expect(copy.folder).not.toBe(old.folder);

  await copies.cleanUp();
  await expectOnly([expectWhole(await other)]);
});

test('a seeded player and the clean-up: 200 seeds leave only copies that may be there', async () => {
  const total: Played = {
    removedAsLost: 0,
    keptWithoutWholeList: 0,
    keptDuringFetch: 0,
    stoppedBetweenRepos: 0,
  };
  for (let seed = 1; seed <= 200; seed += 1) {
    const ownDirectory = join(directory, `seed-${seed}`);
    await mkdir(ownDirectory);
    const played = await playCopiesAndCleanUp(seed, ownDirectory).catch((cause: unknown) => {
      throw new Error(`The play of seed ${seed} failed: ${cause}`, { cause });
    });
    for (const name of Object.keys(total) as (keyof Played)[]) total[name] += played[name];
  }
  // A play that never came to one of these would prove nothing about it.
  for (const count of Object.values(total)) expect(count).toBeGreaterThan(50);
}, 60_000);
