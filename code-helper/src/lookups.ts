// The eight lookups in GitHub that need no copy. The texts in their answers can be written by
// anyone who may open an issue, so each member is read by itself and nothing else is passed on.
// Whoever shortens a long answer cuts its end, so what tells of missing rows stands before the lists.

import { dateField, numberField, ownMember, PATCH_CHARACTERS_LIMIT, textField } from './fields.ts';
import { repoPath } from './github.ts';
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
import { refusal, refusalOfGithub } from './refusals.ts';
import type {
  Answer,
  AnswerOf,
  BranchList,
  ChangedFile,
  Comment,
  CommentsPage,
  CommitRow,
  CreateLookups,
  IssueRow,
  LineComment,
  Login,
  Operation,
  RefusedAnswer,
  Repo,
  Review,
  State,
  Verdict,
} from './types.ts';

// The answers go to a model, which pays for each row it reads.
const ROWS_PER_PAGE = 30;
// The most GitHub gives in one page.
const FILES_PER_PAGE = 100;
const REVIEWS_PER_PAGE = 100;

const VERDICTS = new Map<unknown, Verdict>([
  ['APPROVED', 'approved'],
  ['CHANGES_REQUESTED', 'changes_requested'],
  ['COMMENTED', 'commented'],
  ['DISMISSED', 'dismissed'],
  ['PENDING', 'pending'],
]);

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
    const result = await githubGet(login, `${repoPath(repo)}${path}`, query);
    return result.status === 'ok' ? { body: result.body } : refusalOfGithub(result.status);
  }

  async function askForPage<Row>(
    found: FoundRepo,
    path: string,
    query: Record<string, string>,
    readRow: ReadRow<Row>,
    rowsPerPage = ROWS_PER_PAGE,
  ): Promise<Page<Row> | RefusedAnswer> {
    const asked = await ask(found, path, { ...query, per_page: String(rowsPerPage) });
    if ('refusal' in asked) return asked;
    return readRows(asked.body, rowsPerPage, readRow) ?? refusal('github_unreachable');
  }

  /** `issue` is what GitHub gave for the issue or the pull request. */
  async function askForComments(
    found: FoundRepo,
    number: number,
    issue: unknown,
    namedPage: number | undefined,
  ): Promise<CommentsPage | RefusedAnswer> {
    const commentCount = numberField(issue, 'comments');
    // GitHub gives the oldest first and takes no other order here, so the newest are on the last page.
    const lastPage = Math.max(1, Math.ceil(commentCount / ROWS_PER_PAGE));
    const commentsPage = namedPage ?? lastPage;
    // GitHub keeps the comments of a pull request with those of the issues.
    const path = `/issues/${number}/comments`;
    const comments = await askForPage(found, path, { page: String(commentsPage) }, readComment);
    if ('refusal' in comments) return comments;
    return { commentCount, commentsPage, comments: comments.rows };
  }

  async function answerBranches(found: FoundRepo, page: number): Promise<Answer> {
    const branches = await askForPage(found, '/branches', { page: String(page) }, readBranchRow);
    if ('refusal' in branches) return branches;
    const { rows, hasMore } = branches;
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

  async function answerIssue(
    found: FoundRepo,
    number: number,
    commentsPage: number | undefined,
  ): Promise<Answer> {
    const asked = await ask(found, `/issues/${number}`);
    if ('refusal' in asked) return asked;
    if (isPullRequest(asked.body)) return refusal('not_found');
    const row = readIssueRow(asked.body);
    if (row === undefined) return refusal('github_unreachable');

    const comments = await askForComments(found, number, asked.body, commentsPage);
    if ('refusal' in comments) return comments;
    return {
      ok: true,
      ...row,
      body: textField(asked.body, 'body'),
      ...comments,
    } satisfies AnswerOf<'issue'>;
  }

  async function answerPullRequest(
    found: FoundRepo,
    number: number,
    commentsPage: number | undefined,
  ): Promise<Answer> {
    const asked = await ask(found, `/pulls/${number}`);
    if ('refusal' in asked) return asked;
    const row = readPullRequestRow(asked.body);
    if (row === undefined) return refusal('github_unreachable');

    const askedComments = await askForComments(found, number, asked.body, commentsPage);
    if ('refusal' in askedComments) return askedComments;
    const { comments, ...commentNumbers } = askedComments;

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
      hasMore: files.hasMore,
      ...commentNumbers,
      files: files.rows,
      // Last, because on a public repo anyone can write long ones.
      comments,
    } satisfies AnswerOf<'pull_request'>;
  }

  async function answerReviews(found: FoundRepo, number: number, page = 1): Promise<Answer> {
    const path = `/pulls/${number}`;
    // GitHub gives the reviews oldest first and takes no other order.
    const query = { page: String(page) };
    const reviews = await askForPage(found, `${path}/reviews`, query, readReview, REVIEWS_PER_PAGE);
    if ('refusal' in reviews) return reviews;

    const newestFirst = { ...query, sort: 'created', direction: 'desc' };
    const lineComments = await askForPage(found, `${path}/comments`, newestFirst, readLineComment);
    if ('refusal' in lineComments) return lineComments;

    return {
      ok: true,
      hasMore: reviews.hasMore || lineComments.hasMore,
      reviews: reviews.rows,
      lineComments: lineComments.rows,
    } satisfies AnswerOf<'pull_request_reviews'>;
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
    members: ['repo', 'page'],
    async run(body) {
      const repoName = readRepoName(body.repo);
      const page = readPage(body.page);
      if (repoName === undefined || page === undefined) return refusal('bad_request');
      return withRepo(repoName, (found) => answerBranches(found, page));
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

  /** One issue or one pull request. `namedPage` is undefined when the caller names none. */
  function numberOperation(
    answer: (found: FoundRepo, number: number, namedPage: number | undefined) => Promise<Answer>,
  ): Operation {
    return {
      members: ['repo', 'number', 'page'],
      async run(body) {
        const repoName = readRepoName(body.repo);
        const number = readNumber(body.number);
        const page = readPage(body.page);
        if (repoName === undefined || number === undefined || page === undefined) {
          return refusal('bad_request');
        }
        const namedPage = body.page === undefined ? undefined : page;
        return withRepo(repoName, (found) => answer(found, number, namedPage));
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
    pull_request_reviews: numberOperation(answerReviews),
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

function readReview(row: unknown): Review | undefined {
  if (typeof row !== 'object' || row === null) return undefined;
  return {
    author: textField(ownMember(row, 'user'), 'login'),
    date: dateField(row, 'submitted_at'),
    verdict: VERDICTS.get(ownMember(row, 'state')) ?? '',
    body: textField(row, 'body'),
  };
}

function readLineComment(row: unknown): LineComment | undefined {
  const comment = readComment(row);
  if (comment === undefined) return undefined;
  const { author, date, body } = comment;
  return { author, date, path: textField(row, 'path'), line: numberField(row, 'line'), body };
}
