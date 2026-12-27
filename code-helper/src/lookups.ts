// The seven lookups in GitHub that need no copy. The texts in their answers can be written by
// anyone who may open an issue, so each member is read by itself and nothing else is passed on.
// Whoever shortens a long answer cuts its end, so `hasMore` stands before the lists.

import { dateField, numberField, ownMember, PATCH_CHARACTERS_LIMIT, textField } from './fields.ts';
import {
  readBranch,
  readCommit,
  readFullCommit,
  readNumber,
  readPage,
  readPath,
  readRepoName,
  readState,
} from './inputs.ts';
import { refusal } from './refusals.ts';
import type {
  Answer,
  AnswerOf,
  BranchList,
  ChangedFile,
  Comment,
  CommitRow,
  CreateLookups,
  IssueRow,
  Login,
  Operation,
  RefusedAnswer,
  Repo,
  State,
} from './types.ts';

// The answers go to a model, which pays for each row it reads.
const ROWS_PER_PAGE = 30;
// The most GitHub gives in one page.
const FILES_PER_PAGE = 100;

const REFUSAL_FOR = {
  not_found: 'not_found',
  forbidden: 'not_found',
  login_refused: 'login_refused',
  rate_limited: 'rate_limited',
  unreachable: 'github_unreachable',
} as const;

type FoundRepo = { repo: Repo; login: Login };

/** One page of a list of GitHub. */
type Page<Row> = { rows: Row[]; hasMore: boolean };

/** Undefined for a row that is left out. */
type ReadRow<Row> = (row: unknown) => Row | undefined;

export const createLookups: CreateLookups = ({ repos, githubGet }) => {
  /** `path` is the part after the repo. */
  async function ask(
    { repo, login }: FoundRepo,
    path: string,
    query: Record<string, string> = {},
  ): Promise<{ body: unknown } | RefusedAnswer> {
    const repoPath = repo.repo.split('/').map(encodeURIComponent).join('/');
    const result = await githubGet(login, `/repos/${repoPath}${path}`, query);
    return result.status === 'ok' ? { body: result.body } : refusal(REFUSAL_FOR[result.status]);
  }

  async function askForPage<Row>(
    found: FoundRepo,
    path: string,
    query: Record<string, string>,
    readRow: ReadRow<Row>,
  ): Promise<Page<Row> | RefusedAnswer> {
    const asked = await ask(found, path, { ...query, per_page: String(ROWS_PER_PAGE) });
    if ('refusal' in asked) return asked;
    return readRows(asked.body, ROWS_PER_PAGE, readRow) ?? refusal('github_unreachable');
  }

  function askForComments(found: FoundRepo, number: number) {
    // GitHub keeps the comments of a pull request with those of the issues.
    return askForPage(found, `/issues/${number}/comments`, {}, readComment);
  }

  async function answerBranches(found: FoundRepo): Promise<Answer> {
    const page = await askForPage(found, '/branches', {}, readBranchRow);
    if ('refusal' in page) return page;
    const { rows, hasMore } = page;
    return { ok: true, hasMore, branches: rows } satisfies AnswerOf<'branches'>;
  }

  async function answerHistory(
    found: FoundRepo,
    branch: string,
    path: string | undefined,
    page: number,
  ): Promise<Answer> {
    // The full name, because GitHub also takes a commit or a tag here: the short name of a branch
    // that is called like a commit would give the history of that commit.
    const query: Record<string, string> = { sha: `refs/heads/${branch}`, page: String(page) };
    if (path !== undefined) query.path = path;
    const commits = await askForPage(found, '/commits', query, readCommitRow);
    if ('refusal' in commits) return commits;
    const { rows, hasMore } = commits;
    return { ok: true, hasMore, commits: rows } satisfies AnswerOf<'history'>;
  }

  async function answerCommit(found: FoundRepo, commit: string): Promise<Answer> {
    const asked = await ask(found, `/commits/${commit}`, { per_page: String(FILES_PER_PAGE) });
    if ('refusal' in asked) return asked;
    const row = readCommitRow(asked.body);
    const files = readRows(ownMember(asked.body, 'files'), FILES_PER_PAGE, readFile);
    if (row === undefined || files === undefined) return refusal('github_unreachable');
    // GitHub also takes the name of a branch or a tag here, which can look like a commit.
    if (!row.commit.startsWith(commit)) return refusal('not_found');
    return {
      ok: true,
      ...row,
      hasMore: files.hasMore,
      files: files.rows,
    } satisfies AnswerOf<'commit'>;
  }

  async function answerIssue(found: FoundRepo, number: number): Promise<Answer> {
    const asked = await ask(found, `/issues/${number}`);
    if ('refusal' in asked) return asked;
    if (isPullRequest(asked.body)) return refusal('not_found');
    const row = readIssueRow(asked.body);
    if (row === undefined) return refusal('github_unreachable');

    const comments = await askForComments(found, number);
    if ('refusal' in comments) return comments;
    return {
      ok: true,
      ...row,
      body: textField(asked.body, 'body'),
      hasMore: comments.hasMore,
      comments: comments.rows,
    } satisfies AnswerOf<'issue'>;
  }

  async function answerPullRequest(found: FoundRepo, number: number): Promise<Answer> {
    const asked = await ask(found, `/pulls/${number}`);
    if ('refusal' in asked) return asked;
    const row = readPullRequestRow(asked.body);
    if (row === undefined) return refusal('github_unreachable');

    const comments = await askForComments(found, number);
    if ('refusal' in comments) return comments;

    const filesPath = `/pulls/${number}/files`;
    const askedFiles = await ask(found, filesPath, { per_page: String(FILES_PER_PAGE) });
    if ('refusal' in askedFiles) return askedFiles;
    const files = readRows(askedFiles.body, FILES_PER_PAGE, readFile);
    if (files === undefined) return refusal('github_unreachable');

    return {
      ok: true,
      ...row,
      body: textField(asked.body, 'body'),
      branch: textField(ownMember(asked.body, 'head'), 'ref'),
      into: textField(ownMember(asked.body, 'base'), 'ref'),
      hasMore: comments.hasMore || files.hasMore,
      files: files.rows,
      // Last, because on a public repo anyone can write long ones.
      comments: comments.rows,
    } satisfies AnswerOf<'pull_request'>;
  }

  async function answerIssues(found: FoundRepo, state: State, page: number): Promise<Answer> {
    const query = { state, page: String(page) };
    // GitHub lists the pull requests among the issues.
    const issues = await askForPage(found, '/issues', query, (row) =>
      isPullRequest(row) ? undefined : readIssueRow(row),
    );
    if ('refusal' in issues) return issues;
    const { rows, hasMore } = issues;
    return { ok: true, hasMore, issues: rows } satisfies AnswerOf<'issues'>;
  }

  async function answerPullRequests(found: FoundRepo, state: State, page: number): Promise<Answer> {
    const query = { state, page: String(page) };
    const pullRequests = await askForPage(found, '/pulls', query, readPullRequestRow);
    if ('refusal' in pullRequests) return pullRequests;
    const { rows, hasMore } = pullRequests;
    return { ok: true, hasMore, pullRequests: rows } satisfies AnswerOf<'pull_requests'>;
  }

  /** Every request goes to a repo of the list, with the login that can open it. */
  async function withRepo(
    repoName: string,
    answer: (found: FoundRepo) => Promise<Answer>,
  ): Promise<Answer> {
    const found = await repos.find(repoName);
    return 'refusal' in found ? refusal(found.refusal) : answer(found);
  }

  const branches: Operation = {
    members: ['repo'],
    async run(body) {
      const repoName = readRepoName(body.repo);
      if (repoName === undefined) return refusal('bad_request');
      return withRepo(repoName, answerBranches);
    },
  };

  const history: Operation = {
    members: ['repo', 'branch', 'path', 'page'],
    async run(body) {
      const repoName = readRepoName(body.repo);
      const branch = readBranch(body.branch);
      const path = readPath(body.path);
      const page = readPage(body.page);
      const isBranchRefused = body.branch !== undefined && branch === undefined;
      const isPathRefused = body.path !== undefined && path === undefined;
      if (repoName === undefined || page === undefined) return refusal('bad_request');
      if (isBranchRefused || isPathRefused) return refusal('bad_request');

      return withRepo(repoName, async (found) => {
        const askedBranch = branch ?? readBranch(found.repo.liveBranch);
        if (askedBranch === undefined) return refusal('github_unreachable');
        return answerHistory(found, askedBranch, path, page);
      });
    },
  };

  const commit: Operation = {
    members: ['repo', 'commit'],
    async run(body) {
      const repoName = readRepoName(body.repo);
      const name = readCommit(body.commit);
      if (repoName === undefined || name === undefined) return refusal('bad_request');
      return withRepo(repoName, (found) => answerCommit(found, name));
    },
  };

  /** A list of issues or of pull requests. */
  function listOperation(
    answer: (found: FoundRepo, state: State, page: number) => Promise<Answer>,
  ): Operation {
    return {
      members: ['repo', 'state', 'page'],
      async run(body) {
        const repoName = readRepoName(body.repo);
        const state = readState(body.state);
        const page = readPage(body.page);
        if (repoName === undefined || state === undefined || page === undefined) {
          return refusal('bad_request');
        }
        return withRepo(repoName, (found) => answer(found, state, page));
      },
    };
  }

  /** One issue or one pull request. */
  function numberOperation(
    answer: (found: FoundRepo, number: number) => Promise<Answer>,
  ): Operation {
    return {
      members: ['repo', 'number'],
      async run(body) {
        const repoName = readRepoName(body.repo);
        const number = readNumber(body.number);
        if (repoName === undefined || number === undefined) return refusal('bad_request');
        return withRepo(repoName, (found) => answer(found, number));
      },
    };
  }

  return {
    branches,
    history,
    commit,
    issues: listOperation(answerIssues),
    issue: numberOperation(answerIssue),
    pull_requests: listOperation(answerPullRequests),
    pull_request: numberOperation(answerPullRequest),
  };
};

/** Undefined when `list` is no list: that is no empty page, but an answer that cannot be used. */
function readRows<Row>(list: unknown, limit: number, readRow: ReadRow<Row>): Page<Row> | undefined {
  if (!Array.isArray(list)) return undefined;
  const rows: Row[] = [];
  for (const given of list.slice(0, limit)) {
    const row = readRow(given);
    if (row !== undefined) rows.push(row);
  }
  // Counted before rows are left out, because the next page does not depend on them.
  return { rows, hasMore: list.length >= limit };
}

function readBranchRow(row: unknown): BranchList['branches'][number] | undefined {
  const name = readBranch(ownMember(row, 'name'));
  const commit = readFullCommit(ownMember(ownMember(row, 'commit'), 'sha'));
  return name === undefined || commit === undefined ? undefined : { name, commit };
}

function readCommitRow(row: unknown): CommitRow | undefined {
  const commit = readFullCommit(ownMember(row, 'sha'));
  if (commit === undefined) return undefined;
  const details = ownMember(row, 'commit');
  // The author in git, because many have no account at GitHub.
  const author = ownMember(details, 'author');
  return {
    commit,
    author: textField(author, 'name'),
    date: dateField(author, 'date'),
    message: textField(details, 'message'),
  };
}

function readFile(row: unknown): ChangedFile | undefined {
  const path = textField(row, 'filename');
  if (path === '') return undefined;
  return {
    path,
    status: textField(row, 'status'),
    additions: numberField(row, 'additions'),
    deletions: numberField(row, 'deletions'),
    patch: textField(row, 'patch', PATCH_CHARACTERS_LIMIT),
  };
}

function isPullRequest(issue: unknown): boolean {
  return ownMember(issue, 'pull_request') !== undefined;
}

/** Of an issue or a pull request: GitHub gives both the same members. */
function readIssueRow(row: unknown): IssueRow | undefined {
  const number = readNumber(ownMember(row, 'number'));
  if (number === undefined) return undefined;
  return {
    number,
    title: textField(row, 'title'),
    state: textField(row, 'state'),
    author: textField(ownMember(row, 'user'), 'login'),
    updatedAt: dateField(row, 'updated_at'),
  };
}

function readPullRequestRow(row: unknown): IssueRow | undefined {
  const pullRequest = readIssueRow(row);
  if (pullRequest === undefined) return undefined;
  // GitHub calls a merged one closed, which reads as if it was turned down.
  const isMerged = dateField(row, 'merged_at') !== '';
  return isMerged ? { ...pullRequest, state: 'merged' } : pullRequest;
}

function readComment(row: unknown): Comment | undefined {
  // A comment has no key to be known by, so a row is left out only when it is no object at all.
  if (typeof row !== 'object' || row === null) return undefined;
  return {
    author: textField(ownMember(row, 'user'), 'login'),
    date: dateField(row, 'created_at'),
    body: textField(row, 'body'),
  };
}
