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

export type Answer =
  | { ok: true; [member: string]: unknown }
  | ({ ok: false; refusal: RefusalKind; message: string } & TooBigNumbers);

/** The numbers go into the answer for `too_big` only. */
export type Refusal = (kind: RefusalKind, extra?: TooBigNumbers) => Answer;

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
  | { commit: string; fileCount: number; sizeBytes: number; leftOut: LeftOut }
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
