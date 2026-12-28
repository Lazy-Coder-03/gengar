export type Account = 'personal' | 'work';

/** A GitHub login. The token stays in this process: no log line, error or answer holds it. */
export type Login = { account: Account; token: string };

export type RefusalKind =
  | 'bad_request'
  | 'not_in_list'
  | 'no_such_branch'
  | 'not_found'
  | 'too_big'
  | 'access_gone'
  | 'login_refused'
  | 'login_missing'
  | 'rate_limited'
  | 'github_unreachable'
  | 'busy'
  | 'fetch_failed'
  | 'failed';

/**
 * How far counting a repo had come when it passed a limit. The whole repo has at least as much.
 */
export type TooBigNumbers = {
  sizeBytes?: number;
  limitBytes?: number;
  /** Folders, links and submodules count here too. */
  fileCount?: number;
  limitFiles?: number;
};

export type TooBigAnswer = { ok: false; refusal: 'too_big'; message: string } & TooBigNumbers;

export type RefusedAnswer =
  TooBigAnswer | { ok: false; refusal: Exclude<RefusalKind, 'too_big'>; message: string };

/** The answer of any operation. `AnswerOf` has the members of a certain one. */
export type Answer = { ok: true; [member: string]: unknown } | RefusedAnswer;

export type Refusal = {
  (kind: RefusalKind): RefusedAnswer;
  (kind: 'too_big', extra: TooBigNumbers): RefusedAnswer;
};

/** `members` are the only ones a request body may hold. */
export type Operation = {
  members: string[];
  run(body: Record<string, unknown>): Promise<Answer>;
};

/** Each operation under the name it has in the path of a request. */
export type Operations = Record<string, Operation>;

/** The server does not listen yet. */
export type CreateRequestServer = (operations: Operations) => import('node:http').Server;

/** An account can have several logins, one for each owner of repos. */
export type ReadLogins = (credentialsDirectory: string) => Login[];

/** The name of a branch, or that the newest branch is live. */
export type LiveBranch = string | { isNewest: true };

/** Only repos whose live branch is not the default one, by `owner/name` in lower case. */
export type ReadLiveBranches = (credentialsDirectory: string) => Map<string, LiveBranch>;

export type GithubResult =
  | { status: 'ok'; body: unknown }
  | { status: 'not_found' | 'forbidden' | 'login_refused' | 'rate_limited' | 'unreachable' };

/** The caller builds `path` from checked parts, each through `encodeURIComponent`. */
export type GithubGet = (
  login: Login,
  path: string,
  query?: Record<string, string>,
) => Promise<GithubResult>;

export type Repo = {
  account: Account;
  /** `owner/name` */
  repo: string;
  defaultBranch: string;
  /**
   * The branch an operation takes when its caller names none: the one the file `live-branches` gives
   * the repo, else the default branch.
   *
   * The newest branch is looked up at most once an hour. It is an old one when later lookups failed,
   * and the default branch when none was found since the start or the one found is no longer among
   * the first 500. A branch whose name has other characters than `A-Z a-z 0-9 . _ / -` is passed
   * over, also when it is the newest. When `open` without a branch answers `no_such_branch`, that branch is gone: ask
   * `branches` and name one.
   */
  liveBranch: string;
  isPrivate: boolean;
  isArchived: boolean;
  pushedAt: string;
};

/**
 * `listed` only when each login of the account listed to the end, else what its first failed one met.
 * The repos of an account that is not `listed` are those of its last whole listing since the start,
 * or none. `github_unreachable`: GitHub gave no whole or settled answer; ask again after a minute.
 */
export type AccountState = {
  account: Account;
  state: 'listed' | 'login_missing' | 'login_refused' | 'rate_limited' | 'github_unreachable';
};

export type Repos = {
  list(): Promise<{ repos: Repo[]; accounts: AccountState[] }>;
  /**
   * `login` is the one to ask GitHub with, and `repo.account` says whose repo it is. `not_in_list`
   * comes only when every account is listed, else the refusal of the first one that is not: the repo
   * is then in no list there is, though its name may be misspelt. `list` has the state of each.
   */
  find(repo: string): Promise<{ repo: Repo; login: Login } | { refusal: RefusalKind }>;
};

export type CreateRepos = (dependencies: {
  logins: Login[];
  liveBranches: ReturnType<ReadLiveBranches>;
  githubGet: GithubGet;
  now: () => Date;
  /** Takes a line for whoever runs the code helper. It can name a repo, and never a branch. */
  log: (line: string) => void;
}) => Repos;

export type GitCall = {
  subcommand: string;
  arguments: string[];
  gitFolder: string;
  homeFolder: string;
  /** Git settings by name, such as `core.symlinks`. */
  settings: Record<string, string>;
  signal: AbortSignal;
  maximumOutputBytes: number;
};

export type RunGit = (
  call: GitCall,
) => Promise<{ exitCode: number; stdout: Buffer; stderr: string }>;

/** For output that is read as a stream, so none of it is held and it needs no maximum. */
export type StartGit = (
  call: Omit<GitCall, 'maximumOutputBytes'>,
) => import('node:child_process').ChildProcess;

/** What a repo holds that its copy does not. */
export type LeftOut = { links: number; submodules: number };

export type CopyLimits = { bytes: number; files: number };

/** `folder` does not exist before. After, it holds the whole copy or does not exist. */
export type WriteCopy = (order: {
  url: string;
  branch: string;
  token: string;
  folder: string;
  storeFolder: string;
  limits: CopyLimits;
  signal: AbortSignal;
}) => Promise<
  | { commit: string; fileCount: number; folderCount: number; sizeBytes: number; leftOut: LeftOut }
  | ({ refusal: 'too_big' } & TooBigNumbers)
  | { refusal: 'fetch_failed' }
>;

export type Copy = {
  account: Account;
  repo: string;
  branch: string;
  commit: string;
  folder: string;
  fileCount: number;
  folderCount: number;
  sizeBytes: number;
  leftOut: LeftOut;
  fetchedAt: Date;
  checkedAt: Date;
  usedAt: Date;
  isReplaced: boolean;
};

export type CopyStore = {
  emptyAtStart(): void;
  current(repo: string, branch: string): Copy | undefined;
  /** The name of each repo that has a copy, also when all of them are replaced. */
  reposWithCopies(): string[];
  newFolder(repo: string): string;
  newStoreFolder(): string;
  /** Marks the branch's current copy as replaced and used now, as `replace` does. */
  add(copy: Copy): void;
  markChecked(copy: Copy): void;
  markUsed(copy: Copy): void;
  replace(repo: string, branch: string): void;
  removeRepo(repo: string): Promise<void>;
  removeFolder(folder: string): Promise<void>;
  cleanUp(): Promise<void>;
  /** False when room could only be made by removing a copy that is still in use. */
  makeRoom(bytesNeeded: number, limitBytes: number): Promise<boolean>;
};

export type CreateCopyStore = (dependencies: {
  stateDirectory: string;
  copiesDirectory: string;
  now: () => Date;
}) => CopyStore;

export type Copies = {
  open(repo: string, branch?: string): Promise<Answer>;
  /** Removes the old copies, and those of each repo that a whole list no longer has. */
  cleanUp(): Promise<void>;
  stop(): void;
};

export type CreateCopies = (dependencies: {
  repos: Repos;
  githubGet: GithubGet;
  writeCopy: WriteCopy;
  store: CopyStore;
  now: () => Date;
  gitUrl: string;
  /** `bytes` and `files` are for one copy, `allBytes` for all copies, the replaced ones too. */
  limits: CopyLimits & { allBytes: number };
}) => Copies;

export type CreateLookups = (dependencies: { repos: Repos; githubGet: GithubGet }) => Operations;

/** Which issues or pull requests a list holds. */
export type State = 'open' | 'closed' | 'all';

// The members of the answers. A text, number or boolean that GitHub left out is empty, 0 or false.
// A text that was too long ends with a line `[cut]`.
// Dates are texts in the form `YYYY-MM-DDTHH:MM:SSZ`.
// `hasMore` says that there may be more rows than these. Rows that cannot be read are left out, so a
// page can be empty and still have more. Page 100 is the last one that can be asked for.

/**
 * Every repo in one answer. Only when both accounts are `listed` is the list whole, with the repos of
 * the work account first.
 */
export type RepoList = { accounts: AccountState[]; repos: Repo[] };

export type OpenedCopy = {
  account: Account;
  repo: string;
  branch: string;
  commit: string;
  /** An absolute path. */
  folder: string;
  /** An old date is no old copy: less than an hour ago the branch was still at `commit`. */
  fetchedAt: string;
  fileCount: number;
  sizeBytes: number;
  leftOut: LeftOut;
};

/** 30 branches a page, by name and not by their age. `open` and `history` take one of any page. */
export type BranchList = { branches: { name: string; commit: string }[]; hasMore: boolean };

export type CommitRow = { commit: string; author: string; date: string; message: string };

/** Also empty when the repo has nothing at the `path`. */
export type History = { commits: CommitRow[]; hasMore: boolean };

export type ChangedFile = {
  /** The new path of a renamed file. The old one is not given. */
  path: string;
  status: string;
  additions: number;
  deletions: number;
  /** Also empty for a binary file and for a very large one. */
  patch: string;
};

/**
 * The first 100 files, and `hasMore` is true when there can be others. The commit can
 * come from a fork, and `author` is what its committer wrote. It is the repo's own only when the
 * `history` of a branch has it.
 */
export type CommitDetail = CommitRow & { files: ChangedFile[]; hasMore: boolean };

/**
 * An issue or a pull request in a list. `state` is `open` or `closed`, and for a pull request also
 * `merged`. Asking for the closed pull requests lists the merged ones too.
 */
export type IssueRow = {
  number: number;
  title: string;
  state: string;
  author: string;
  updatedAt: string;
};

/**
 * The newest first, by when they were made. GitHub counts pull requests among the issues and they are
 * taken out here, so a page can be short or empty and still have more.
 */
export type IssueList = { issues: IssueRow[]; hasMore: boolean };

/** The newest first, by when they were made. */
export type PullRequestList = { pullRequests: IssueRow[]; hasMore: boolean };

export type Comment = { author: string; date: string; body: string };

/**
 * 30 comments a page, counted from the oldest. `commentsPage` is the page of `comments`: the last one
 * when the caller named none, so the newest comments, which can be fewer than 30. The pages before it
 * have the older ones. `commentCount` is how many there are on all pages. `comments` is empty past the
 * last page, also when comments were deleted between the count and the page.
 */
export type CommentsPage = { commentCount: number; commentsPage: number; comments: Comment[] };

export type IssueDetail = IssueRow & { body: string } & CommentsPage;

/**
 * `branch` is to be merged into the branch `into`. It can be a branch of a fork, and `open` and
 * `history` read that name as the repo's own branch. `files` are the first 100, and `hasMore` is about
 * them alone.
 *
 * `comments` are those of the conversation. `pull_request_reviews` has the reviews and the comments on
 * lines of code.
 */
export type PullRequestDetail = IssueDetail & {
  branch: string;
  into: string;
  files: ChangedFile[];
  hasMore: boolean;
};

export type Verdict = 'approved' | 'changes_requested' | 'commented' | 'dismissed' | 'pending';

/** `verdict` is empty when GitHub gives a state that is none of these. */
export type Review = { author: string; date: string; verdict: Verdict | ''; body: string };

/** `line` is 0 when the comment has no line now, such as one on a whole file or on older code. */
export type LineComment = {
  author: string;
  date: string;
  path: string;
  line: number;
  body: string;
};

/**
 * One page of both lists: 100 reviews, the oldest first, and 30 comments on lines of code, the newest
 * first. `hasMore` is true when either list can have more, and the other one can then be empty.
 */
export type ReviewList = { reviews: Review[]; lineComments: LineComment[]; hasMore: boolean };

/**
 * What each operation takes and, when it is not refused, answers. A member that is not wanted is left
 * out, not null. A value in another form is a `bad_request`.
 *
 * - `repo`: `owner/name`, in any case.
 * - `branch`: 1 to 255 letters, digits and `.`, `_`, `/`, `-`, in its exact case. The live branch when
 *   left out. A branch with another character cannot be asked for and is missing from `branches`.
 * - `commit`: 7 to 40 of `0-9a-f`.
 * - `number`: a whole number from 1.
 * - `page`: 1 to 100, and 1 when left out. Of `issue` and `pull_request` it is the page of the
 *   comments, and the last one when left out.
 * - `state`: `open` when left out. `merged` is none that can be asked for.
 * - `path`: relative to the repo, at most 1,000 characters, with no leading `/` and no part `..`.
 */
export type OperationShapes = {
  repos: { input: Record<string, never>; answer: RepoList };
  open: { input: { repo: string; branch?: string }; answer: OpenedCopy };
  branches: { input: { repo: string; page?: number }; answer: BranchList };
  history: {
    input: { repo: string; branch?: string; path?: string; page?: number };
    answer: History;
  };
  commit: { input: { repo: string; commit: string }; answer: CommitDetail };
  issues: { input: { repo: string; state?: State; page?: number }; answer: IssueList };
  issue: { input: { repo: string; number: number; page?: number }; answer: IssueDetail };
  pull_requests: { input: { repo: string; state?: State; page?: number }; answer: PullRequestList };
  pull_request: {
    input: { repo: string; number: number; page?: number };
    answer: PullRequestDetail;
  };
  pull_request_reviews: {
    input: { repo: string; number: number; page?: number };
    answer: ReviewList;
  };
};

/** The whole answer of one operation, such as `AnswerOf<'open'>`. */
export type AnswerOf<Name extends keyof OperationShapes> =
  ({ ok: true } & OperationShapes[Name]['answer']) | RefusedAnswer;
