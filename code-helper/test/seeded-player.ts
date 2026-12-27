import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'vitest';
import { createCopies } from '../src/copies.ts';
import { createCopyStore } from '../src/copy-store.ts';
import { createRepos } from '../src/repos.ts';
import type {
  Account,
  Answer,
  Copies,
  Copy,
  CopyStore,
  GithubGet,
  GithubResult,
  Login,
  Repos,
  WriteCopy,
} from '../src/types.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const START = Date.parse('2030-01-01T00:00:00Z');
const STEPS = 40;

const LOGINS: Login[] = [
  { account: 'personal', token: 'not_a_real_login_1' },
  { account: 'work', token: 'not_a_real_login_2' },
];
const REPOS = ['shop', 'board', 'app', 'notes'].map((name) => `example-owner/${name}`);
// Each limit of the list and of the copies has a move below it and one above it.
const CLOCK_MOVES = [30 * SECOND, 2 * MINUTE, 11 * MINUTE, 2 * HOUR, 5 * DAY, 15 * DAY];
const CLOCK_MOVES_BACK = [-2 * MINUTE, -2 * HOUR, -5 * DAY];
const FAILURES = ['login_refused', 'rate_limited', 'unreachable'] as const;

// One file of one byte, which takes a block of the disk besides.
const ROOM_OF_A_COPY = 1 + 4_096;
const LIMITS = { bytes: 10, files: 10, allBytes: 1_000 * ROOM_OF_A_COPY };

/** How often a play came to what it is there to try. */
export type Played = {
  removedAsLost: number;
  keptWithoutWholeList: number;
  keptDuringFetch: number;
  stoppedBetweenRepos: number;
};

/**
 * Plays the life of copies with the real list of repos, the real store and a stand-in for GitHub and
 * git, and checks after each step what lies on the disk. The same seed plays the same steps.
 */
export async function playCopiesAndCleanUp(seed: number, directory: string): Promise<Played> {
  const random = randomFrom(seed);
  const pick = <Value>(values: readonly Value[]): Value => {
    return values[Math.floor(random() * values.length)] as Value;
  };
  const played: Played = {
    removedAsLost: 0,
    keptWithoutWholeList: 0,
    keptDuringFetch: 0,
    stoppedBetweenRepos: 0,
  };

  let time = START;
  const now = () => new Date(time);
  /** Which login has the repo. One that is missing here is open to neither. */
  const accountOf = new Map<string, Account>(REPOS.map((repo) => [repo, pick(LOGINS).account]));
  const commitNumbers = new Map(REPOS.map((repo) => [repo, 1]));
  const failureOf = new Map<Account, (typeof FAILURES)[number]>();
  /** What each login listed last, without an entry when that failed. */
  const lastListed = new Map<Account, string[]>();

  let store: CopyStore;
  let copies: Copies;
  /** Every copy that has to be on the disk or to have a reason why it is gone. */
  let made: Copy[] = [];
  let mayBeGone = new Set<Copy>();
  let mustBeGone = new Set<Copy>();
  /** The repos that were looked for in the list since the step began. */
  let askedFor: string[] = [];
  let stopAfterAsking = Number.POSITIVE_INFINITY;
  let openRepo: string | undefined;
  let writing: { repo: string; folder: string } | undefined;
  let holdWrite: { reach(): void; released: Promise<void> } | undefined;

  const githubGet: GithubGet = async (login, path) => {
    const failure = failureOf.get(login.account);
    if (path === '/user/repos') {
      lastListed.delete(login.account);
      if (failure !== undefined) return { status: failure };
      const names = REPOS.filter((repo) => accountOf.get(repo) === login.account);
      lastListed.set(login.account, names);
      const rows = names.map((name) => ({ full_name: name, default_branch: 'main' }));
      return { status: 'ok', body: rows };
    }
    if (failure !== undefined) return { status: failure };
    const repo = path.split('/').slice(2, 4).join('/');
    if (accountOf.get(repo) !== login.account) return { status: 'not_found' };
    return answerAbout(path, commitOf(repo));
  };

  function commitOf(repo: string): string {
    return String(commitNumbers.get(repo)).padStart(40, '0');
  }

  function moveBranch(repo: string): void {
    commitNumbers.set(repo, (commitNumbers.get(repo) ?? 0) + 1);
  }

  const writeCopy: WriteCopy = async ({ url, folder, signal }) => {
    const repo = url.replace('https://git.example/', '').replace(/\.git$/, '');
    const commit = commitOf(repo);
    writing = { repo, folder };
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'whole.txt'), commit);
    holdWrite?.reach();
    await holdWrite?.released;
    writing = undefined;
    if (signal.aborted) return { refusal: 'fetch_failed' };
    const leftOut = { links: 0, submodules: 0 };
    return { commit, fileCount: 1, folderCount: 0, sizeBytes: 1, leftOut };
  };

  function isInNoWholeListing(repo: string): boolean {
    if (lastListed.size < LOGINS.length) return false;
    return ![...lastListed.values()].flat().includes(repo);
  }

  /** Marks what the answer of the list means for the copies there are now. */
  async function findAndNote(repos: Repos, repo: string): ReturnType<Repos['find']> {
    askedFor.push(repo);
    const found = await repos.find(repo);
    if (askedFor.length > stopAfterAsking) copies.stop();
    if (!('refusal' in found)) return found;
    const ofRepo = made.filter((copy) => copy.repo === repo);
    if (found.refusal !== 'not_in_list') {
      played.keptWithoutWholeList += ofRepo.length;
      return found;
    }

    expect(isInNoWholeListing(repo), 'only a whole listing calls a repo gone').toBe(true);
    if (writing?.repo === repo) {
      played.keptDuringFetch += ofRepo.length;
      return found;
    }
    for (const copy of ofRepo) {
      mayBeGone.add(copy);
      // An `open` of the repo can be about to fetch, which keeps the copies too.
      if (openRepo !== repo) mustBeGone.add(copy);
    }
    return found;
  }

  /** Each start empties the folders, so no copy from before is there after it. */
  function startHelper(): void {
    const repos = createRepos({
      logins: LOGINS,
      liveBranches: new Map(),
      githubGet,
      now,
      log: () => {},
    });
    const realStore = createCopyStore({
      stateDirectory: join(directory, 'state'),
      copiesDirectory: join(directory, 'copies'),
      now,
    });
    realStore.emptyAtStart();
    store = {
      ...realStore,
      add(copy) {
        realStore.add(copy);
        made.push(copy);
      },
    };
    copies = createCopies({
      repos: { list: () => repos.list(), find: (repo) => findAndNote(repos, repo) },
      githubGet,
      writeCopy,
      store,
      now,
      gitUrl: 'https://git.example',
      limits: LIMITS,
    });
    made = [];
    stopAfterAsking = Number.POSITIVE_INFINITY;
  }

  function isOld(copy: Copy): boolean {
    return time - copy.usedAt.getTime() >= (copy.isReplaced ? HOUR : 14 * DAY);
  }

  async function checkDisk(): Promise<void> {
    const folders = await foldersOnDisk(join(directory, 'copies', 'repos'));
    const whole = folders.filter((folder) => folder !== writing?.folder);
    const left = made.filter((copy) => whole.includes(copy.folder));
    expect(whole.sort(), 'each folder is a copy').toStrictEqual(
      left.map((copy) => copy.folder).sort(),
    );
    for (const copy of made) {
      if (left.includes(copy)) {
        expect(mustBeGone.has(copy), 'a copy of a repo that left the lists is there').toBe(false);
        continue;
      }
      expect(mayBeGone.has(copy) || isOld(copy), 'a copy is gone without a reason').toBe(true);
      if (mustBeGone.has(copy)) played.removedAsLost += 1;
    }
    made = left;
    await checkListOfStore();
  }

  async function checkListOfStore(): Promise<void> {
    const repos = [...new Set(made.map((copy) => copy.repo))];
    expect(store.reposWithCopies().sort()).toStrictEqual(repos.sort());
    // At a time before every use no copy may be removed, so asking for room only tells the sum.
    const timeBefore = time;
    time = 0;
    const bytes = made.length * ROOM_OF_A_COPY;
    expect(await store.makeRoom(0, bytes), 'the store lists no copy too many').toBe(true);
    expect(await store.makeRoom(0, bytes - 1), 'the store lists each copy').toBe(false);
    time = timeBefore;
  }

  async function open(repo: string): Promise<Answer> {
    openRepo = repo;
    const before = made.filter((copy) => copy.repo === repo);
    const answer = await copies.open(repo);
    openRepo = undefined;
    if (answer.ok) {
      expect(made.map((copy) => copy.folder)).toContain(answer.folder);
    } else if (['access_gone', 'not_in_list'].includes(answer.refusal)) {
      for (const copy of before) {
        mayBeGone.add(copy);
        mustBeGone.add(copy);
      }
    }
    return answer;
  }

  /** The repos that still have a copy once the old ones are gone. */
  function reposToAskFor(): string[] {
    const kept = made.filter((copy) => !isOld(copy) && !mustBeGone.has(copy));
    return [...new Set(kept.map((copy) => copy.repo))];
  }

  async function cleanUp(): Promise<void> {
    const repos = reposToAskFor();
    askedFor = [];
    await copies.cleanUp();
    expect(askedFor.sort(), 'each repo with a copy is asked for once').toStrictEqual(repos.sort());
  }

  /** Moves the branch of a repo that has a copy, so that the next `open` fetches beside that one. */
  function copyThatIsDue(): string {
    const repo = made.length === 0 ? pick(REPOS) : pick(made).repo;
    failureOf.clear();
    moveBranch(repo);
    time += HOUR;
    return repo;
  }

  /** The clean-up comes while git writes, when the call has to fetch at all. */
  async function cleanUpDuringFetch(): Promise<void> {
    const repo = random() < 0.5 ? pick(REPOS) : copyThatIsDue();
    const reached = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    holdWrite = { reach: reached.resolve, released: released.promise };
    const opened = open(repo);
    await Promise.race([reached.promise, opened]);
    const isFetching = writing !== undefined;
    // The clean-up then gets a new list, which no longer has the repo that is fetched.
    if (isFetching && random() < 0.5) {
      accountOf.delete(repo);
      time += 11 * MINUTE;
    }
    await cleanUp();
    await checkDisk();
    released.resolve();
    const answer = await opened;
    holdWrite = undefined;
    if (isFetching) expect(answer.ok, 'a clean-up ends no fetch').toBe(true);
  }

  async function stopDuringCleanUp(): Promise<void> {
    const repoCount = reposToAskFor().length;
    askedFor = [];
    stopAfterAsking = Math.floor(random() * repoCount);
    await copies.cleanUp();
    expect(askedFor, 'nothing is asked after the stop').toHaveLength(
      Math.min(repoCount, stopAfterAsking + 1),
    );
    if (askedFor.length < repoCount) played.stoppedBetweenRepos += 1;
    await checkDisk();
    startHelper();
  }

  const steps: (() => unknown)[] = [
    () => open(pick(REPOS)),
    () => open(pick(REPOS)),
    () => open(pick(REPOS)),
    () => cleanUp(),
    () => cleanUp(),
    () => cleanUpDuringFetch(),
    // With no write held back, the two take turns at each request.
    () => Promise.all([open(pick(REPOS)), copies.cleanUp()]),
    () => (time += pick(CLOCK_MOVES)),
    () => (time += pick(CLOCK_MOVES)),
    () => (time += pick(CLOCK_MOVES_BACK)),
    () => accountOf.delete(pick(REPOS)),
    () => accountOf.set(pick(REPOS), pick(LOGINS).account),
    () => failureOf.set(pick(LOGINS).account, pick(FAILURES)),
    () => failureOf.clear(),
    () => failureOf.clear(),
    () => moveBranch(pick(REPOS)),
  ];

  for (const folder of ['state', 'copies']) await mkdir(join(directory, folder));
  startHelper();
  for (let step = 1; step <= STEPS; step += 1) {
    mayBeGone = new Set();
    mustBeGone = new Set();
    // A stop ends the helper, so it comes seldom.
    await (random() < 0.05 ? stopDuringCleanUp() : pick(steps)());
    await checkDisk();
  }
  return played;
}

function answerAbout(path: string, commit: string): GithubResult {
  if (path.includes('/branches/')) return { status: 'ok', body: { commit: { sha: commit } } };
  if (path.includes('/git/trees/')) {
    return { status: 'ok', body: { tree: [{ type: 'blob', size: 1 }] } };
  }
  return { status: 'ok', body: {} };
}

async function foldersOnDisk(repos: string): Promise<string[]> {
  const paths = await readdir(repos, { recursive: true });
  return paths.filter((path) => path.split('/').length === 3).map((path) => join(repos, path));
}

/** Numbers from 0 to below 1, always the same ones for a seed (the mulberry32 generator). */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}
