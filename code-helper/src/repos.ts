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

const LIST_KEPT_MILLISECONDS = 10 * 60 * 1000;
const LIVE_BRANCH_KEPT_MILLISECONDS = 60 * 60 * 1000;
// A repo that was not found, or an answer that failed, is asked for again after this long. A caller
// that asks on and on would otherwise use up what GitHub allows a login.
const ASK_AGAIN_MILLISECONDS = 60 * 1000;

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

/** What GitHub lists of a repo. Its live branch is looked up apart. */
type ListedRepo = Omit<Repo, 'liveBranch'>;

type FailedState = Exclude<AccountState['state'], 'listed' | 'login_missing'>;

type LoginListing = {
  login: Login;
  state: 'listed' | FailedState;
  /** From the last listing of this login that came to its end. */
  repos: ListedRepo[];
};

type FoundRepo = { repo: ListedRepo; login: Login };

type Kept<Result> = {
  /** The last result when it is new enough, else that of the run under way or of a new one. */
  noOlderThan(milliseconds: number, run: () => Promise<Result>): Promise<Result>;
};

export const createRepos: CreateRepos = ({ logins, githubGet, now }) => {
  // Replaced only when every login has answered, so no call sees half of a listing.
  let listings: LoginListing[] = logins.map((login) => ({
    login,
    state: 'github_unreachable',
    repos: [],
  }));
  const keptListings = createKept<LoginListing[]>(now);
  /** By the repo's name in lower case. */
  const keptNewestBranches = new Map<string, Kept<string | undefined>>();

  function listingsNoOlderThan(milliseconds: number): Promise<LoginListing[]> {
    return keptListings.noOlderThan(milliseconds, async () => {
      let after = await listAgain(listings);
      // A repo can move to a login that has answered already, or to a page that is already read.
      // Only a second listing without it shows that it is gone.
      if (hasLostRepo(listings, after)) after = await listAgain(after);
      listings = after;
      return after;
    });
  }

  function listAgain(before: LoginListing[]): Promise<LoginListing[]> {
    return Promise.all(before.map((listing) => listLogin(githubGet, listing)));
  }

  async function withLiveBranch({ repo, login }: FoundRepo): Promise<Repo> {
    return { ...repo, liveBranch: await liveBranchOf(repo, login) };
  }

  async function liveBranchOf(repo: ListedRepo, login: Login): Promise<string> {
    if (repo.account !== 'work') return repo.defaultBranch;
    const name = repo.repo.toLowerCase().split('/')[1] ?? '';
    if (name === NEWEST_BRANCH_IS_LIVE) {
      return (await newestBranchOf(repo, login)) ?? repo.defaultBranch;
    }
    return FIXED_LIVE_BRANCHES.get(name) ?? repo.defaultBranch;
  }

  async function newestBranchOf(repo: ListedRepo, login: Login): Promise<string | undefined> {
    const key = repo.repo.toLowerCase();
    const kept = keptNewestBranches.get(key) ?? createKept<string | undefined>(now);
    keptNewestBranches.set(key, kept);

    const lookUp = () => lookUpNewestBranch(githubGet, login, repo);
    const branch = await kept.noOlderThan(LIVE_BRANCH_KEPT_MILLISECONDS, lookUp);
    return branch ?? kept.noOlderThan(ASK_AGAIN_MILLISECONDS, lookUp);
  }

  return {
    async list() {
      let current = await listingsNoOlderThan(LIST_KEPT_MILLISECONDS);
      const hasFailed = current.some((listing) => listing.state !== 'listed');
      if (hasFailed) current = await listingsNoOlderThan(ASK_AGAIN_MILLISECONDS);

      const found = [...reposByName(current).values()];
      return { repos: await Promise.all(found.map(withLiveBranch)), accounts: statesOf(current) };
    },

    async find(repo) {
      const name = repo.toLowerCase();
      let current = await listingsNoOlderThan(LIST_KEPT_MILLISECONDS);
      if (!reposByName(current).has(name)) {
        current = await listingsNoOlderThan(ASK_AGAIN_MILLISECONDS);
      }

      const found = reposByName(current).get(name);
      if (found !== undefined) return { repo: await withLiveBranch(found), login: found.login };
      for (const { state } of statesOf(current)) {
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
      const repo = readListedRepo(row, login.account);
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

function readListedRepo(row: unknown, account: Account): ListedRepo | undefined {
  const repo = readRepoName(ownMember(row, 'full_name'));
  const defaultBranch = readBranch(ownMember(row, 'default_branch'));
  if (repo === undefined || defaultBranch === undefined) return undefined;
  return {
    account,
    repo,
    defaultBranch,
    isPrivate: booleanField(row, 'private'),
    isArchived: booleanField(row, 'archived'),
    pushedAt: dateField(row, 'pushed_at'),
  };
}

/**
 * Each repo once, by its name in lower case. A repo that a work login gives is a work repo, also
 * when only a personal login can open it now: work code stays apart.
 */
function reposByName(listings: LoginListing[]): Map<string, FoundRepo> {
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
      const earlier = found.get(name);
      if (earlier === undefined) {
        found.set(name, { repo, login });
      } else if (login.account === 'work') {
        found.set(name, { repo: { ...earlier.repo, account: 'work' }, login: earlier.login });
      }
    }
  }
  return found;
}

function hasLostRepo(before: LoginListing[], after: LoginListing[]): boolean {
  const namesAfter = reposByName(after);
  return [...reposByName(before).keys()].some((name) => !namesAfter.has(name));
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
  const answer = await githubGet(login, `${repoPath}/branches`, {
    per_page: String(LIVE_BRANCH_CANDIDATES),
  });
  if (answer.status !== 'ok' || !Array.isArray(answer.body)) return undefined;

  const branches: { name: string; commit: string }[] = [];
  for (const row of answer.body) {
    const name = readBranch(ownMember(row, 'name'));
    const commit = readFullCommit(ownMember(ownMember(row, 'commit'), 'sha'));
    if (name !== undefined && commit !== undefined) branches.push({ name, commit });
  }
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
