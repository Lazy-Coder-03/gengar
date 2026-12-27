import { existsSync } from 'node:fs';
import { roomFor } from './copy-store.ts';
import { ownMember } from './fields.ts';
import { repoPath } from './github.ts';
import { readBranch, readFullCommit } from './inputs.ts';
import { refusal, refusalOfGithub } from './refusals.ts';
import type { Answer, AnswerOf, Copy, CreateCopies, Login, RefusedAnswer, Repo } from './types.ts';

// Within this time a copy is answered without a request to GitHub.
const FRESH_MILLISECONDS = 60 * 60 * 1000;
// Whoever asked is told to ask again, rather than kept waiting behind other fetches.
const WAIT_LIMIT_MILLISECONDS = 10 * 60 * 1000;
// A fetch that hangs would keep all others waiting.
const FETCH_LIMIT_MILLISECONDS = 10 * 60 * 1000;

/** A repo from its first `open` until the accounts lose it. */
type KnownRepo = {
  /** The store lists no replaced copies, so the folders are kept here too. */
  folders: string[];
  /** Set when the accounts have lost the repo. A call that began before then sees it here. */
  removal?: Promise<void>;
  /** Aborted by the loss, so that a running fetch ends with it. */
  loss: AbortController;
  /** The turns that a call can still join, by commit and branch. */
  turns: Map<string, Turn>;
  /** How many calls wait for a turn or its fetch. */
  waitingCalls: number;
};

/** Every call that shares the turn gets its result. */
type Turn = Promise<Copy | RefusedAnswer>;

/** The branch was at `commit` when GitHub was asked. */
type FetchOrder = {
  repo: Repo;
  login: Login;
  branch: string;
  commit: string;
  known: KnownRepo;
};

/** `entryCount` counts files, folders, links and submodules. */
type RepoSize = { sizeBytes: number; entryCount: number };

export const createCopies: CreateCopies = (dependencies) => {
  const { repos, githubGet, writeCopy, store, now, gitUrl, limits } = dependencies;
  const shutdown = new AbortController();
  const knownRepos = new Map<string, KnownRepo>();
  /** Ends when every turn so far has ended. It never fails. */
  let newestTurn: Promise<unknown> = Promise.resolve();

  /** Fetches run one at a time, because each can take a gigabyte of the disk and of the line. */
  function inTurn<Result>(work: () => Promise<Result>): Promise<Result> {
    const turn = newestTurn.then(work);
    // The caller of this turn gets its failure. The next turn only waits for the end.
    newestTurn = turn.catch(() => {});
    return turn;
  }

  function knownRepo(repo: string): KnownRepo {
    // GitHub takes the name of a repo in any case.
    const name = repo.toLowerCase();
    const known = knownRepos.get(name) ?? newKnownRepo();
    knownRepos.set(name, known);
    return known;
  }

  /** Never waits for a turn. A fetch of the repo that runs is ended, and one that waits never starts. */
  async function removeRepo(repo: string): Promise<void> {
    const removal = store.removeRepo(repo);
    const known = knownRepo(repo);
    known.removal = removal;
    known.loss.abort();
    knownRepos.delete(repo.toLowerCase());
    await removal;
  }

  async function answerNotInList(repo: string): Promise<Answer> {
    const known = knownRepos.get(repo.toLowerCase());
    if (known === undefined) return refusal('not_in_list');
    const hasCopy = known.folders.some((folder) => existsSync(folder));
    await removeRepo(repo);
    return refusal(hasCopy ? 'access_gone' : 'not_in_list');
  }

  async function removeIfLost(repo: string): Promise<void> {
    const found = await repos.find(repo);
    const isNotInList = 'refusal' in found && found.refusal === 'not_in_list';
    // Read only now: a fetch can start or end while the list is asked for.
    const isFetching = (knownRepos.get(repo.toLowerCase())?.waitingCalls ?? 0) > 0;
    if (isNotInList && !isFetching) await answerNotInList(repo);
  }

  function isFresh(copy: Copy): boolean {
    const age = now().getTime() - copy.checkedAt.getTime();
    // A time in the future means that the clock was set back, so the age is not known.
    return age >= 0 && age < FRESH_MILLISECONDS;
  }

  /** GitHub shows the branch to no one or not to this login. The repo itself tells the reason. */
  async function answerBranchNotShown(
    status: 'not_found' | 'forbidden',
    repo: Repo,
    login: Login,
    branch: string,
  ): Promise<Answer> {
    const result = await githubGet(login, repoPath(repo));
    if (result.status === 'not_found' || result.status === 'forbidden') {
      await removeRepo(repo.repo);
      return refusal('access_gone');
    }
    if (result.status !== 'ok') return refusalOfGithub(result.status);

    store.replace(repo.repo, branch);
    return refusal(status === 'not_found' ? 'no_such_branch' : 'not_found');
  }

  /** Whether the fetch may no longer start. `openChecked` tells a lost repo from a stop. */
  function isCalledOff(known: KnownRepo): boolean {
    return shutdown.signal.aborted || known.removal !== undefined;
  }

  /**
   * Calls about the same commit share a turn and its answer until its git starts. Git then reads the
   * branch after all of them asked, so what it reads is right for each.
   */
  function sharedTurn(order: FetchOrder): Turn {
    const { turns } = order.known;
    // A commit has always 40 characters, so no two pairs give the same name.
    const name = `${order.commit}${order.branch}`;
    const shared = turns.get(name);
    if (shared !== undefined) return shared;

    const askedAt = now();
    const turn = inTurn(async () => {
      let settled: Copy | RefusedAnswer | undefined;
      try {
        settled = await settleWithoutFetch(order, askedAt);
      } finally {
        turns.delete(name);
      }
      if (settled !== undefined) return settled;
      // Asked last, so that no git starts for a call that is off.
      return isCalledOff(order.known) ? refusal('busy') : fetchCopy(order);
    });
    turns.set(name, turn);
    return turn;
  }

  async function waitForTurn(order: FetchOrder): Turn {
    const { known } = order;
    known.waitingCalls += 1;
    try {
      return await sharedTurn(order);
    } finally {
      known.waitingCalls -= 1;
    }
  }

  /** Undefined when the copy has to be fetched and there is room for it. */
  async function settleWithoutFetch(
    order: FetchOrder,
    askedAt: Date,
  ): Promise<Copy | RefusedAnswer | undefined> {
    const { repo, login, branch, commit, known } = order;
    const waited = now().getTime() - askedAt.getTime();
    if (isCalledOff(known) || waited > WAIT_LIMIT_MILLISECONDS) return refusal('busy');

    // An earlier turn can have been for the same branch.
    const copy = store.current(repo.repo, branch);
    if (copy?.commit === commit) {
      store.markUsed(copy);
      return copy;
    }

    const path = `${repoPath(repo)}/git/trees/${commit}`;
    const tree = await githubGet(login, path, { recursive: '1' });
    if (tree.status !== 'ok') return refusalOfGithub(tree.status);
    const size = readSize(tree.body);
    if (size === undefined) return refusal('github_unreachable');
    if (size.sizeBytes > limits.bytes || size.entryCount > limits.files) {
      store.replace(repo.repo, branch);
      return refusal('too_big', {
        sizeBytes: size.sizeBytes,
        limitBytes: limits.bytes,
        fileCount: size.entryCount,
        limitFiles: limits.files,
      });
    }

    await store.cleanUp();
    // Asked again, so that no other copy is removed for a call that is off.
    if (isCalledOff(known)) return refusal('busy');
    const hasRoom = await store.makeRoom(roomFor(size.sizeBytes, size.entryCount), limits.allBytes);
    return hasRoom ? undefined : refusal('busy');
  }

  async function fetchCopy(order: FetchOrder): Promise<Copy | RefusedAnswer> {
    const { repo, login, branch, known } = order;
    const folder = store.newFolder(repo.repo);
    // Git reads the branch at some moment after this one, so the copy is never older than it says.
    const startedAt = now();
    let isAdded = false;
    try {
      const written = await withTimeLimit(known.loss.signal, (signal) =>
        writeCopy({
          url: `${gitUrl}/${repo.repo}.git`,
          branch,
          token: login.token,
          folder,
          storeFolder: store.newStoreFolder(),
          limits: { bytes: limits.bytes, files: limits.files },
          signal,
        }),
      );
      if (known.removal !== undefined) return refusal('access_gone');
      if ('refusal' in written) {
        // After a stop the same call works again, and `fetch_failed` would tell the caller to give up.
        const isStopped = shutdown.signal.aborted;
        if (written.refusal === 'fetch_failed') return refusal(isStopped ? 'busy' : 'fetch_failed');
        store.replace(repo.repo, branch);
        return refusal('too_big', written);
      }

      const copy: Copy = {
        account: repo.account,
        repo: repo.repo,
        branch,
        commit: written.commit,
        folder,
        fileCount: written.fileCount,
        folderCount: written.folderCount,
        sizeBytes: written.sizeBytes,
        leftOut: written.leftOut,
        fetchedAt: startedAt,
        checkedAt: startedAt,
        usedAt: now(),
        isReplaced: false,
      };
      store.add(copy);
      isAdded = true;
      known.folders = [...known.folders.filter((other) => existsSync(other)), folder];
      return copy;
    } finally {
      // A folder that no copy in the list has would never be removed.
      if (!isAdded) await store.removeFolder(folder);
    }
  }

  async function withTimeLimit<Result>(
    lossSignal: AbortSignal,
    work: (signal: AbortSignal) => Promise<Result>,
  ): Promise<Result> {
    const limit = new AbortController();
    const timer = setTimeout(() => {
      limit.abort(new DOMException('The fetch took too long', 'TimeoutError'));
    }, FETCH_LIMIT_MILLISECONDS);
    try {
      return await work(AbortSignal.any([shutdown.signal, lossSignal, limit.signal]));
    } finally {
      clearTimeout(timer);
    }
  }

  /** The copy is missing or due, so GitHub is asked where the branch is. */
  async function openChecked(repo: Repo, login: Login, branch: string): Promise<Answer> {
    const known = knownRepo(repo.repo);
    const path = `${repoPath(repo)}/branches/${encodeURIComponent(branch)}`;
    const result = await githubGet(login, path);
    if (result.status === 'not_found' || result.status === 'forbidden') {
      return answerBranchNotShown(result.status, repo, login, branch);
    }
    if (result.status !== 'ok') return refusalOfGithub(result.status);
    const commit = readFullCommit(ownMember(ownMember(result.body, 'commit'), 'sha'));
    if (commit === undefined) return refusal('github_unreachable');
    if (known.removal !== undefined) return answerAccessGone(known.removal);

    // Asked only now: a copy from before the request can be removed or replaced since.
    const copy = store.current(repo.repo, branch);
    if (copy?.commit === commit) {
      store.markChecked(copy);
      store.markUsed(copy);
      return answerWith(copy, repo);
    }

    const fetched = await waitForTurn({ repo, login, branch, commit, known });
    if (known.removal !== undefined) return answerAccessGone(known.removal);
    return 'refusal' in fetched ? fetched : answerWith(fetched, repo);
  }

  return {
    async open(repoName, branchName) {
      const found = await repos.find(repoName);
      if ('refusal' in found) {
        if (found.refusal === 'not_in_list') return answerNotInList(repoName);
        return refusal(found.refusal);
      }
      const { repo, login } = found;
      const branch = branchName ?? readBranch(repo.liveBranch);
      if (branch === undefined) return refusal('github_unreachable');

      const copy = store.current(repo.repo, branch);
      if (copy === undefined || !isFresh(copy)) return openChecked(repo, login, branch);
      store.markUsed(copy);
      return answerWith(copy, repo);
    },

    async cleanUp() {
      await store.cleanUp();
      for (const repo of store.reposWithCopies()) {
        if (shutdown.signal.aborted) return;
        await removeIfLost(repo);
      }
    },

    stop() {
      shutdown.abort();
    },
  };
};

/** The folders are gone only after the removal. */
async function answerAccessGone(removal: Promise<void>): Promise<Answer> {
  await removal;
  return refusal('access_gone');
}

function newKnownRepo(): KnownRepo {
  return { folders: [], loss: new AbortController(), turns: new Map(), waitingCalls: 0 };
}

/**
 * The sum of what GitHub listed, or undefined when a size cannot be read. A list that GitHub cut
 * short is summed as it is: the fetch measures the whole repo.
 */
function readSize(tree: unknown): RepoSize | undefined {
  const rows = ownMember(tree, 'tree');
  if (!Array.isArray(rows)) return undefined;
  let sizeBytes = 0;
  for (const row of rows) {
    const size = ownMember(row, 'size');
    const isFile = ownMember(row, 'type') === 'blob';
    // Only a folder and a submodule have none.
    if (size === undefined && !isFile) continue;
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return undefined;
    sizeBytes += size;
  }
  return { sizeBytes, entryCount: rows.length };
}

/** The account is that of the repo now: it can change while the copy stays. */
function answerWith(copy: Copy, { account }: Repo): Answer {
  return {
    ok: true,
    account,
    repo: copy.repo,
    branch: copy.branch,
    commit: copy.commit,
    folder: copy.folder,
    fetchedAt: copy.fetchedAt.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    fileCount: copy.fileCount,
    sizeBytes: copy.sizeBytes,
    leftOut: copy.leftOut,
  } satisfies AnswerOf<'open'>;
}
