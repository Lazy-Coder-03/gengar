import type {
  GithubResult,
  Refusal,
  RefusalKind,
  RefusedAnswer,
  TooBigAnswer,
  TooBigNumbers,
} from './types.ts';

const MESSAGES: Record<RefusalKind, string> = {
  bad_request: 'The request is not in the form the code helper takes.',
  not_in_list: 'That repo is not among the repos the two accounts can open.',
  no_such_branch: 'The repo has no branch of that name.',
  not_found:
    'GitHub has nothing under that name, number or commit, the repo can no longer be opened, or the login may not read it.',
  too_big: 'The repo is too big for a copy.',
  access_gone: 'The accounts can no longer open that repo; its copy is removed.',
  login_refused: 'GitHub refused the login.',
  login_missing:
    "The code helper has no login for at least one of the two accounts, so that account's repos are not known.",
  rate_limited: 'GitHub answers no more requests for now.',
  github_unreachable: 'GitHub could not be reached.',
  busy: 'The code helper is busy; ask again later.',
  fetch_failed: 'The copy could not be fetched.',
  failed: 'The code helper failed.',
};

const TOO_BIG_NUMBERS = ['sizeBytes', 'limitBytes', 'fileCount', 'limitFiles'] as const;

export const refusal: Refusal = (kind: RefusalKind, extra: TooBigNumbers = {}) => {
  const message = MESSAGES[kind];
  if (kind !== 'too_big') return { ok: false, refusal: kind, message };

  const answer: TooBigAnswer = { ok: false, refusal: kind, message };
  // One by one, so nothing else a caller passes along gets into an answer.
  for (const name of TOO_BIG_NUMBERS) {
    if (extra[name] !== undefined) answer[name] = extra[name];
  }
  return answer;
};

const KIND_FOR_STATUS = {
  not_found: 'not_found',
  forbidden: 'not_found',
  login_refused: 'login_refused',
  rate_limited: 'rate_limited',
  unreachable: 'github_unreachable',
} as const;

/** The refusal for a request that GitHub did not answer with what was asked for. */
export function refusalOfGithub(status: Exclude<GithubResult['status'], 'ok'>): RefusedAnswer {
  return refusal(KIND_FOR_STATUS[status]);
}

/** What a log line may say of an error. Its message can hold a login, a path or git's output. */
export function errorKind(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  // A timeout or an abort. Its code is an old number that says less than its name.
  if (error instanceof DOMException) return error.name;
  const code = 'code' in error ? error.code : undefined;
  return typeof code === 'string' || typeof code === 'number' ? String(code) : error.name;
}
