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

/** What GitHub or git listed of a repo that is too big. It can be less than the whole size. */
export type TooBigNumbers = {
  sizeBytes?: number;
  limitBytes?: number;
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
  liveBranch: string;
  isPrivate: boolean;
  isArchived: boolean;
  pushedAt: string;
};

/** `listed` only when each login of the account listed to the end, else what its first failed one met. */
export type AccountState = {
  account: Account;
  state: 'listed' | 'login_missing' | 'login_refused' | 'rate_limited' | 'github_unreachable';
};

export type Repos = {
  list(): Promise<{ repos: Repo[]; accounts: AccountState[] }>;
  /** `not_in_list` only when every account is listed, else the refusal of the account that failed. */
  find(repo: string): Promise<{ repo: Repo; login: Login } | { refusal: RefusalKind }>;
};

export type CreateRepos = (dependencies: {
  logins: Login[];
  githubGet: GithubGet;
  now: () => Date;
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
// Dates are texts in the form `YYYY-MM-DDTHH:MM:SSZ`.

export type RepoList = { repos: Repo[]; accounts: AccountState[] };

export type OpenedCopy = {
  account: Account;
  repo: string;
  branch: string;
  commit: string;
  /** An absolute path. */
  folder: string;
  fetchedAt: string;
  fileCount: number;
  sizeBytes: number;
  leftOut: LeftOut;
};

export type BranchList = { branches: { name: string; commit: string }[]; hasMore: boolean };

export type CommitRow = { commit: string; author: string; date: string; message: string };

export type History = { commits: CommitRow[]; hasMore: boolean };

export type ChangedFile = {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string;
};

export type CommitDetail = CommitRow & { files: ChangedFile[]; hasMore: boolean };

/** An issue or a pull request in a list. */
export type IssueRow = {
  number: number;
  title: string;
  state: string;
  author: string;
  updatedAt: string;
};

export type IssueList = { issues: IssueRow[]; hasMore: boolean };

export type PullRequestList = { pullRequests: IssueRow[]; hasMore: boolean };

export type Comment = { author: string; date: string; body: string };

export type IssueDetail = IssueRow & { body: string; comments: Comment[]; hasMore: boolean };

/** `branch` is to be merged into the branch `into`. */
export type PullRequestDetail = IssueDetail & {
  branch: string;
  into: string;
  files: ChangedFile[];
};

/** What each operation takes and, when it is not refused, answers. */
export type OperationShapes = {
  repos: { input: Record<string, never>; answer: RepoList };
  open: { input: { repo: string; branch?: string }; answer: OpenedCopy };
  branches: { input: { repo: string }; answer: BranchList };
  history: {
    input: { repo: string; branch?: string; path?: string; page?: number };
    answer: History;
  };
  commit: { input: { repo: string; commit: string }; answer: CommitDetail };
  issues: { input: { repo: string; state?: State; page?: number }; answer: IssueList };
  issue: { input: { repo: string; number: number }; answer: IssueDetail };
  pull_requests: { input: { repo: string; state?: State; page?: number }; answer: PullRequestList };
  pull_request: { input: { repo: string; number: number }; answer: PullRequestDetail };
};

/** The whole answer of one operation, such as `AnswerOf<'open'>`. */
export type AnswerOf<Name extends keyof OperationShapes> =
  ({ ok: true } & OperationShapes[Name]['answer']) | RefusedAnswer;
