import { booleanField, dateField, ownMember } from './fields.ts';
import { repoPath } from './github.ts';
import { readBranch, readFullCommit, readRepoName } from './inputs.ts';
import type {
  Account,
  AccountState,
  CreateRepos,
  GithubGet,
  GithubResult,
  Login,
  Repo,
} from './types.ts';

const ACCOUNTS: Account[] = ['personal', 'work'];

// What `list` says can be this old. `find` asks again sooner for a repo it does not have.
const LIST_KEPT_MILLISECONDS = 10 * 60 * 1000;
// The first lookup of the newest branch can take 515 requests, and later ones 15 and one for each new
// commit. The 5,000 an hour that GitHub allows a login are for all its repos, so neither a good
// lookup nor a failed one is made again soon.
const LIVE_BRANCH_KEPT_MILLISECONDS = 60 * 60 * 1000;
const LIVE_BRANCH_ASK_AGAIN_MILLISECONDS = 10 * 60 * 1000;
// For a repo that was not found, or a login that failed, the list is asked for again after this
// long. A caller that asks on and on would otherwise use up what GitHub allows a login.
const ASK_AGAIN_MILLISECONDS = 60 * 1000;

// The most GitHub gives, so a listing takes the fewest requests.
const ROWS_PER_PAGE = 100;
// A listing always ends, also when GitHub gives full pages without end.
const PAGES_LIMIT = 100;
// How often one run lists every login at most. Two or three listings settle ordinary changes.
// Somebody who keeps renaming repos could keep a run going until a login has no requests left.
const LISTINGS_LIMIT = 5;
// The commit of each branch costs a request, so of a repo with very many only the first are looked at.
const BRANCH_PAGES_LIMIT = 5;
// A branch that is removed between two pages moves another one to a page that is already read. Two
// readings settle that. A repo that changes faster than it is read is looked up later.
const BRANCH_READINGS_LIMIT = 3;
// GitHub limits a login that sends many requests at the same time.
const REQUESTS_AT_A_TIME = 10;

/** What GitHub lists of a repo. */
type ListedRepo = Omit<Repo, 'account' | 'liveBranch'>;

type FailedState = Exclude<AccountState['state'], 'listed' | 'login_missing'>;

type LoginListing = {
  login: Login;
  state: 'listed' | FailedState;
  /** From the last listing of this login that came to its end. */
  repos: ListedRepo[];
};

type FoundRepo = { repo: Omit<Repo, 'liveBranch'>; login: Login };

/** What the listings of all logins say together. */
type RepoOverview = {
  /** By the repo's name in lower case. */
  repos: Map<string, FoundRepo>;
  accounts: AccountState[];
  hasFailedLogin: boolean;
};

/** Accounts by the repo's name in lower case. */
type AccountsOfRepos = Map<string, Account>;

type NewestBranch = {
  kept: Kept<string | undefined>;
  lastFound: string | undefined;
  /** Of the commits in the last whole reading of the branches. */
  commitDates: CommitDates;
};

type Branch = { name: string; commit: string };

/** The branches of all pages, read one page after the other. */
type BranchReading = {
  branches: Branch[];
  /** How many branches are left out because `readBranch` does not take their names. */
  otherNameCount: number;
  pageCount: number;
  isCut: boolean;
};

/** By the commit's id. A commit never changes, so its date is asked for once. */
type CommitDates = Map<string, string>;

type Kept<Result> = {
  /** The last result when it is new enough, else that of the run under way or of a new one. */
  noOlderThan(milliseconds: number, run: () => Promise<Result>): Promise<Result>;
};

export const createRepos: CreateRepos = ({ logins, liveBranches, githubGet, now, log }) => {
  let listings: LoginListing[] = logins.map((login) => ({
    login,
    state: 'github_unreachable',
    repos: [],
  }));
  /**
   * Every repo that was listed since the start. One leaves, or turns from work to personal, only
   * when two listings that follow each other miss it in the same way.
   */
  let known: AccountsOfRepos = new Map();
  const keptOverview = createKept<RepoOverview>(now);
  /** By the repo's name in lower case. */
  const newestBranches = new Map<string, NewestBranch>();

  function overviewNoOlderThan(milliseconds: number): Promise<RepoOverview> {
    return keptOverview.noOlderThan(milliseconds, async () => {
      await listUntilMissesRepeat();
      return overviewOf(listings, known);
    });
  }

  /**
   * A repo can move to a login that has answered already, or to a page that is already read, so a
   * listing can miss one that is there. The next listing then has it.
   */
  async function listUntilMissesRepeat(): Promise<void> {
    let missedBefore = new Set<string>();
    for (let count = 1; count <= LISTINGS_LIMIT; count += 1) {
      listings = await listAgain(listings);
      const accountsNow = accountsIn(listings);
      known = accountsIn(listings, known);
      // What a failed login has is unknown, so a second listing could not settle it.
      if (!isEveryAccountListed(listings)) return;

      const missedNow = missedRepos(known, accountsNow);
      if (missedNow.every((missed) => missedBefore.has(missed))) {
        known = accountsNow;
        return;
      }
      missedBefore = new Set(missedNow);
    }
    // What the logins have is not settled, so no repo may be called gone.
    listings = listings.map((listing) => ({ ...listing, state: 'github_unreachable' }));
  }

  function listAgain(before: LoginListing[]): Promise<LoginListing[]> {
    return Promise.all(before.map((listing) => listLogin(githubGet, listing)));
  }

  async function withLiveBranch({ repo, login }: FoundRepo): Promise<Repo> {
    return { ...repo, liveBranch: await liveBranchOf(repo, login) };
  }

  async function liveBranchOf(repo: FoundRepo['repo'], login: Login): Promise<string> {
    const liveBranch = liveBranches.get(repo.repo.toLowerCase()) ?? repo.defaultBranch;
    if (typeof liveBranch === 'string') return liveBranch;
    return (await newestBranchOf(repo, login)) ?? repo.defaultBranch;
  }

  async function newestBranchOf(repo: ListedRepo, login: Login): Promise<string | undefined> {
    const key = repo.repo.toLowerCase();
    const newest = newestBranches.get(key) ?? {
      kept: createKept(now),
      lastFound: undefined,
      commitDates: new Map(),
    };
    newestBranches.set(key, newest);

    const findNewest = async () => {
      const reading = await listBranches(githubGet, login, repo, log);
      if (reading === undefined) return undefined;
      const { branches, otherNameCount } = reading;
      if (otherNameCount > 0) {
        log(
          `Branches of ${repo.repo} left out of the search for the newest, for their names: ${otherNameCount}`,
        );
      }
      dropOtherDates(newest.commitDates, branches);
      const isLastFoundThere = branches.some(({ name }) => name === newest.lastFound);
      if (!isLastFoundThere) newest.lastFound = undefined;

      const branch = await newestOf(githubGet, login, repo, branches, newest.commitDates);
      if (branch !== undefined) newest.lastFound = branch;
      return branch;
    };
    const lookUp = async () => {
      const branch = await findNewest();
      if (branch === undefined) {
        log(
          `No newest branch of ${repo.repo} was found: the one found last is live, else the default branch`,
        );
      }
      return branch;
    };
    const branch = await newest.kept.noOlderThan(LIVE_BRANCH_KEPT_MILLISECONDS, lookUp);
    if (branch !== undefined) return branch;
    await newest.kept.noOlderThan(LIVE_BRANCH_ASK_AGAIN_MILLISECONDS, lookUp);
    return newest.lastFound;
  }

  return {
    async list() {
      let current = await overviewNoOlderThan(LIST_KEPT_MILLISECONDS);
      if (current.hasFailedLogin) current = await overviewNoOlderThan(ASK_AGAIN_MILLISECONDS);

      const repos = await Promise.all([...current.repos.values()].map(withLiveBranch));
      return { accounts: current.accounts, repos };
    },

    async find(repo) {
      const name = repo.toLowerCase();
      let current = await overviewNoOlderThan(LIST_KEPT_MILLISECONDS);
      if (current.hasFailedLogin || !current.repos.has(name)) {
        current = await overviewNoOlderThan(ASK_AGAIN_MILLISECONDS);
      }

      const found = current.repos.get(name);
      if (found !== undefined) return { repo: await withLiveBranch(found), login: found.login };
      for (const { state } of current.accounts) {
        if (state !== 'listed') return { refusal: state };
      }
      // Copies are removed on this answer, so it needs a whole list from every account.
      return { refusal: 'not_in_list' };
    },
  };
};

/** Keeps the last result of a run and lets only one run at a time go on. An error is not kept. */
function createKept<Result>(now: () => Date): Kept<Result> {
  let last: { result: Result; startedAt: number } | undefined;
  let underWay: Promise<Result> | undefined;

  function isNoOlderThan(milliseconds: number, startedAt: number): boolean {
    const age = now().getTime() - startedAt;
    // Below zero the clock was set back, and the real age is not known.
    return age >= 0 && age < milliseconds;
  }

  async function start(run: () => Promise<Result>): Promise<Result> {
    // The result can be as old as the first answer in it.
    const startedAt = now().getTime();
    try {
      const result = await run();
      last = { result, startedAt };
      return result;
    } finally {
      underWay = undefined;
    }
  }

  return {
    async noOlderThan(milliseconds, run) {
      if (last !== undefined && isNoOlderThan(milliseconds, last.startedAt)) return last.result;
      underWay ??= start(run);
      return underWay;
    },
  };
}

/** Lists a login page by page. When a page fails, the repos of its last whole listing stay. */
async function listLogin(githubGet: GithubGet, before: LoginListing): Promise<LoginListing> {
  const { login } = before;
  const repos: ListedRepo[] = [];
  for (let page = 1; page <= PAGES_LIMIT; page += 1) {
    const answer = await githubGet(login, '/user/repos', {
      affiliation: 'owner,collaborator,organization_member',
      per_page: String(ROWS_PER_PAGE),
      page: String(page),
    });
    if (answer.status !== 'ok') return { ...before, state: failedStateOf(answer.status) };
    // Anything else than a list is no empty page: the login's repos are then unknown.
    if (!Array.isArray(answer.body)) return { ...before, state: 'github_unreachable' };

    for (const row of answer.body) {
      const repo = readListedRepo(row);
      if (repo !== undefined) repos.push(repo);
    }
    if (answer.body.length < ROWS_PER_PAGE) return { login, state: 'listed', repos };
  }
  return { ...before, state: 'github_unreachable' };
}

function failedStateOf(status: Exclude<GithubResult['status'], 'ok'>): FailedState {
  // Each login may list its own repos, so one that may not is as good as refused.
  if (status === 'login_refused' || status === 'forbidden') return 'login_refused';
  return status === 'rate_limited' ? 'rate_limited' : 'github_unreachable';
}

function readListedRepo(row: unknown): ListedRepo | undefined {
  const repo = readRepoName(ownMember(row, 'full_name'));
  const defaultBranch = readBranch(ownMember(row, 'default_branch'));
  if (repo === undefined || defaultBranch === undefined) return undefined;
  return {
    repo,
    defaultBranch,
    isPrivate: booleanField(row, 'private'),
    isArchived: booleanField(row, 'archived'),
    pushedAt: dateField(row, 'pushed_at'),
  };
}

/** Adds the listed repos to `earlier`. A repo that a work login gives is a work repo. */
function accountsIn(
  listings: LoginListing[],
  earlier: AccountsOfRepos = new Map(),
): AccountsOfRepos {
  const accounts = new Map(earlier);
  for (const { login, repos } of listings) {
    for (const { repo } of repos) {
      const name = repo.toLowerCase();
      if (login.account === 'work' || !accounts.has(name)) accounts.set(name, login.account);
    }
  }
  return accounts;
}

/** The known repos that are missed, each with how: listed as personal only, or not at all. */
function missedRepos(known: AccountsOfRepos, accountsNow: AccountsOfRepos): string[] {
  const names = [...known.keys()].filter((name) => accountsNow.get(name) !== known.get(name));
  return names.map((name) => `${name} ${accountsNow.get(name) ?? 'not listed'}`);
}

function overviewOf(listings: LoginListing[], known: AccountsOfRepos): RepoOverview {
  return {
    repos: reposByName(listings, known),
    accounts: statesOf(listings),
    hasFailedLogin: listings.some((listing) => listing.state !== 'listed'),
  };
}

/**
 * Each repo once. A work repo stays one, also when only a personal login can open it now: work code
 * stays apart.
 */
function reposByName(listings: LoginListing[], known: AccountsOfRepos): Map<string, FoundRepo> {
  const work = listings.filter((listing) => listing.login.account === 'work');
  const personal = listings.filter((listing) => listing.login.account === 'personal');
  const workFirst = [...work, ...personal];
  const listed = workFirst.filter((listing) => listing.state === 'listed');
  // The repos of a login that failed are old, and that login may no longer open them.
  const failed = workFirst.filter((listing) => listing.state !== 'listed');

  const found = new Map<string, FoundRepo>();
  for (const { login, repos } of [...listed, ...failed]) {
    for (const repo of repos) {
      const name = repo.repo.toLowerCase();
      if (found.has(name)) continue;
      found.set(name, { repo: { ...repo, account: known.get(name) ?? login.account }, login });
    }
  }
  return found;
}

/** Also false when an account has no login. */
function isEveryAccountListed(listings: LoginListing[]): boolean {
  return statesOf(listings).every(({ state }) => state === 'listed');
}

function statesOf(listings: LoginListing[]): AccountState[] {
  return ACCOUNTS.map((account) => {
    const ofAccount = listings.filter((listing) => listing.login.account === account);
    if (ofAccount.length === 0) return { account, state: 'login_missing' };
    const failed = ofAccount.find((listing) => listing.state !== 'listed');
    return { account, state: failed?.state ?? 'listed' };
  });
}

/** Undefined when GitHub does not give them all, or when each reading has other names. */
async function listBranches(
  githubGet: GithubGet,
  login: Login,
  repo: ListedRepo,
  log: (line: string) => void,
): Promise<BranchReading | undefined> {
  const first = await readBranchPages(githubGet, login, repo);
  if (first === undefined) return undefined;
  // One page is one answer of GitHub, so nothing can move while it is read.
  if (first.pageCount === 1) return first;

  const most = BRANCH_PAGES_LIMIT * ROWS_PER_PAGE;
  const cutLine = `The newest branch of ${repo.repo} is looked for among its first ${most} branches only`;
  let isCutLogged = first.isCut;
  if (first.isCut) log(cutLine);

  let before = first.branches;
  for (let count = 2; count <= BRANCH_READINGS_LIMIT; count += 1) {
    const again = await readBranchPages(githubGet, login, repo);
    if (again === undefined) return undefined;
    if (again.isCut && !isCutLogged) {
      log(cutLine);
      isCutLogged = true;
    }
    if (haveSameNames(before, again.branches)) return again;
    before = again.branches;
  }
  return undefined;
}

/** Undefined when a page fails: the newest branch could be on it. */
async function readBranchPages(
  githubGet: GithubGet,
  login: Login,
  repo: ListedRepo,
): Promise<BranchReading | undefined> {
  const branches: Branch[] = [];
  let otherNameCount = 0;
  for (let page = 1; page <= BRANCH_PAGES_LIMIT; page += 1) {
    const answer = await githubGet(login, `${repoPath(repo)}/branches`, {
      per_page: String(ROWS_PER_PAGE),
      page: String(page),
    });
    if (answer.status !== 'ok' || !Array.isArray(answer.body)) return undefined;

    for (const row of answer.body) {
      const name = readBranch(ownMember(row, 'name'));
      const commit = readFullCommit(ownMember(ownMember(row, 'commit'), 'sha'));
      if (name === undefined) otherNameCount += 1;
      if (name !== undefined && commit !== undefined) branches.push({ name, commit });
    }
    if (answer.body.length < ROWS_PER_PAGE) {
      return { branches, otherNameCount, pageCount: page, isCut: false };
    }
  }
  return { branches, otherNameCount, pageCount: BRANCH_PAGES_LIMIT, isCut: true };
}

function haveSameNames(some: Branch[], others: Branch[]): boolean {
  if (some.length !== others.length) return false;
  return some.every(({ name }, index) => name === others[index]?.name);
}

/** Every push gives a new commit, so without this the dates would grow until the next start. */
function dropOtherDates(dates: CommitDates, branches: Branch[]): void {
  const commits = new Set(branches.map(({ commit }) => commit));
  for (const commit of dates.keys()) {
    if (!commits.has(commit)) dates.delete(commit);
  }
}

/**
 * Adds the date of each branch's commit to `dates`, and asks only for those it lacks. False, with no
 * more requests, when one cannot be read.
 */
async function addMissingDates(
  githubGet: GithubGet,
  login: Login,
  repo: ListedRepo,
  branches: Branch[],
  dates: CommitDates,
): Promise<boolean> {
  const commits = new Set(branches.map(({ commit }) => commit));
  const missing = [...commits].filter((commit) => !dates.has(commit));
  for (let start = 0; start < missing.length; start += REQUESTS_AT_A_TIME) {
    const someCommits = missing.slice(start, start + REQUESTS_AT_A_TIME);
    const areRead = await Promise.all(
      someCommits.map(async (commit) => {
        const path = `${repoPath(repo)}/git/commits/${commit}`;
        const date = await dateOfCommit(githubGet, login, path);
        if (date !== '') dates.set(commit, date);
        return date !== '';
      }),
    );
    if (areRead.includes(false)) return false;
  }
  return true;
}

/** Undefined when a commit cannot be read: the newest of the others could be the wrong one. */
async function newestOf(
  githubGet: GithubGet,
  login: Login,
  repo: ListedRepo,
  branches: Branch[],
  dates: CommitDates,
): Promise<string | undefined> {
  if (!(await addMissingDates(githubGet, login, repo, branches, dates))) return undefined;

  let newest: { name: string; date: string } | undefined;
  for (const { name, commit } of branches) {
    const date = dates.get(commit) ?? '';
    // Dates in this form are in order as texts. A new branch starts on a commit of another one, and
    // until it has its own the default branch comes first.
    const isNewer = newest === undefined || date > newest.date;
    const isDefaultAsNew = date === newest?.date && name === repo.defaultBranch;
    if (isNewer || isDefaultAsNew) newest = { name, date };
  }
  return newest?.name;
}

/** Empty when GitHub does not give it. */
async function dateOfCommit(githubGet: GithubGet, login: Login, path: string): Promise<string> {
  const answer = await githubGet(login, path);
  if (answer.status !== 'ok') return '';
  return dateField(ownMember(answer.body, 'committer'), 'date');
}
