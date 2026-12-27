import { booleanField, dateField, ownMember } from './fields.ts';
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

// A new repo is found sooner, so this only bounds how long a repo that is gone still counts.
const LIST_KEPT_MILLISECONDS = 10 * 60 * 1000;
// A lookup of the newest branch can take 101 requests. The 5,000 an hour that GitHub allows a login
// are for all its repos, so neither a good lookup nor a failed one is made again soon.
const LIVE_BRANCH_KEPT_MILLISECONDS = 60 * 60 * 1000;
const LIVE_BRANCH_ASK_AGAIN_MILLISECONDS = 10 * 60 * 1000;
// For a repo that was not found, or a login that failed, the list is asked for again after this long. A caller
// that asks on and on would otherwise use up what GitHub allows a login.
const ASK_AGAIN_MILLISECONDS = 60 * 1000;

// The most GitHub gives, so a listing takes the fewest requests.
const ROWS_PER_PAGE = 100;
// A listing always ends, also when GitHub gives full pages without end.
const PAGES_LIMIT = 100;
// One page, the largest GitHub gives. Each branch in it costs a request.
const LIVE_BRANCH_CANDIDATES = 100;
// GitHub limits a login that sends many requests at the same time.
const REQUESTS_AT_A_TIME = 10;

// In the work account, by the repo's name. For all other repos the default branch is live.
const FIXED_LIVE_BRANCHES = new Map([
  ['shop', 'release'],
  ['board', 'next'],
]);
const NEWEST_BRANCH_IS_LIVE = 'app';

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
};

type Branch = { name: string; commit: string };

type Kept<Result> = {
  /** The last result when it is new enough, else that of the run under way or of a new one. */
  noOlderThan(milliseconds: number, run: () => Promise<Result>): Promise<Result>;
};

export const createRepos: CreateRepos = ({ logins, githubGet, now }) => {
  let listings: LoginListing[] = logins.map((login) => ({
    login,
    state: 'github_unreachable',
    repos: [],
  }));
  /**
   * Every repo that was listed since the start. One leaves, or turns from work to personal, only
   * when two listings to the end agree, however many listings failed in between.
   */
  let known: AccountsOfRepos = new Map();
  const keptOverview = createKept<RepoOverview>(now);
  /** By the repo's name in lower case. */
  const newestBranches = new Map<string, NewestBranch>();

  function overviewNoOlderThan(milliseconds: number): Promise<RepoOverview> {
    return keptOverview.noOlderThan(milliseconds, async () => {
      // Each repo that was missed, and how: listed as personal only, or not at all.
      const missesBefore = new Set<string>();
      let newMisses: string[];
      // A repo can move to a login that has answered already, or to a page that is already read, so
      // a listing can miss one that is there. It ends when each miss was already met the same way.
      do {
        listings = await listAgain(listings);
        const listed = accountsIn(listings);
        known = accountsIn(listings, known);
        // What a failed login has is unknown, so a second listing could not settle it.
        if (!isEveryAccountListed(listings)) return overviewOf(listings, known);

        const missed = [...known.keys()].filter((name) => listed.get(name) !== known.get(name));
        const misses = missed.map((name) => `${name} ${listed.get(name) ?? 'not listed'}`);
        newMisses = misses.filter((miss) => !missesBefore.has(miss));
        for (const miss of newMisses) missesBefore.add(miss);
      } while (newMisses.length > 0);

      known = accountsIn(listings);
      return overviewOf(listings, known);
    });
  }

  function listAgain(before: LoginListing[]): Promise<LoginListing[]> {
    return Promise.all(before.map((listing) => listLogin(githubGet, listing)));
  }

  async function withLiveBranch({ repo, login }: FoundRepo): Promise<Repo> {
    return { ...repo, liveBranch: await liveBranchOf(repo, login) };
  }

  async function liveBranchOf(repo: FoundRepo['repo'], login: Login): Promise<string> {
    if (repo.account !== 'work') return repo.defaultBranch;
    const name = repo.repo.toLowerCase().split('/')[1] ?? '';
    if (name === NEWEST_BRANCH_IS_LIVE) {
      return (await newestBranchOf(repo, login)) ?? repo.defaultBranch;
    }
    return FIXED_LIVE_BRANCHES.get(name) ?? repo.defaultBranch;
  }

  async function newestBranchOf(repo: ListedRepo, login: Login): Promise<string | undefined> {
    const key = repo.repo.toLowerCase();
    const newest = newestBranches.get(key) ?? { kept: createKept(now), lastFound: undefined };
    newestBranches.set(key, newest);

    const lookUp = async () => {
      const branch = await lookUpNewestBranch(githubGet, login, repo);
      if (branch !== undefined) newest.lastFound = branch;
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

/** Undefined when a request fails: the newest of the other branches could be the wrong one. */
async function lookUpNewestBranch(
  githubGet: GithubGet,
  login: Login,
  { repo, defaultBranch }: ListedRepo,
): Promise<string | undefined> {
  const repoPath = `/repos/${repo.split('/').map(encodeURIComponent).join('/')}`;
  const branches = await listBranches(githubGet, login, repoPath);
  const dates = await datesOfCommits(githubGet, login, repoPath, branches);
  if (dates === undefined) return undefined;
  return newestOf(branches, dates, defaultBranch);
}

/** Empty when GitHub does not give them. */
async function listBranches(
  githubGet: GithubGet,
  login: Login,
  repoPath: string,
): Promise<Branch[]> {
  const answer = await githubGet(login, `${repoPath}/branches`, {
    per_page: String(LIVE_BRANCH_CANDIDATES),
  });
  if (answer.status !== 'ok' || !Array.isArray(answer.body)) return [];

  const branches: Branch[] = [];
  for (const row of answer.body) {
    const name = readBranch(ownMember(row, 'name'));
    const commit = readFullCommit(ownMember(ownMember(row, 'commit'), 'sha'));
    if (name !== undefined && commit !== undefined) branches.push({ name, commit });
  }
  return branches;
}

/** The date of each branch's commit. Undefined, with no more requests, when one cannot be read. */
async function datesOfCommits(
  githubGet: GithubGet,
  login: Login,
  repoPath: string,
  branches: Branch[],
): Promise<string[] | undefined> {
  const dates: string[] = [];
  for (let start = 0; start < branches.length; start += REQUESTS_AT_A_TIME) {
    const someBranches = branches.slice(start, start + REQUESTS_AT_A_TIME);
    const someDates = await Promise.all(
      someBranches.map(({ commit }) =>
        dateOfCommit(githubGet, login, `${repoPath}/git/commits/${commit}`),
      ),
    );
    if (someDates.includes('')) return undefined;
    dates.push(...someDates);
  }
  return dates;
}

function newestOf(branches: Branch[], dates: string[], defaultBranch: string): string | undefined {
  let newest: { name: string; date: string } | undefined;
  for (const [index, { name }] of branches.entries()) {
    const date = dates[index] ?? '';
    // Dates in this form are in order as texts. A new branch starts on a commit of another one, and
    // until it has its own the default branch comes first.
    const isNewer = newest === undefined || date > newest.date;
    const isDefaultAsNew = date === newest?.date && name === defaultBranch;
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
