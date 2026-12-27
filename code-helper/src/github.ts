// The only file that sends requests to GitHub's API, and it only sends GET.

import { ownMember } from './fields.ts';
import { errorKind } from './refusals.ts';
import type { GithubGet, GithubResult, Repo } from './types.ts';

// From the start of the request to the last byte of its answer.
const TIME_LIMIT_MILLISECONDS = 20_000;
// A tree of 100,000 entries, the most GitHub lists, is about 25,000,000 bytes.
const ANSWER_BYTES_LIMIT = 30_000_000;

// The characters `encodeURIComponent` leaves or writes. A `\` is not among them: a URL reads it as
// a `/`, so `/\host` would change the host as `//host` does.
const PATH = /^(\/[A-Za-z0-9._~!'()*%-]+)+$/;
// A whole part `..`, also when it or the slash beside it is encoded: a server can decode a part
// before it reads the path. A repo may be named `a..b`.
const PARENT_PART = /(?:\/|%2f|%5c)(?:\.|%2e){2}(?=\/|%2f|%5c|$)/i;

type HttpAnswer = {
  status: number;
  headers: Headers;
  /** Undefined when it is over the limit. */
  text: string | undefined;
};

export function createGithubGet({ apiUrl }: { apiUrl: string }): GithubGet {
  return async (login, path, query = {}) => {
    const url = urlFor(apiUrl, path, query);
    let answer: HttpAnswer;
    try {
      answer = await sendGet(url, login.token);
    } catch (error) {
      console.warn(`A request to GitHub failed (${failureKind(error)})`);
      return { status: 'unreachable' };
    }
    return resultOf(answer, login.token);
  };
}

/** Where GitHub's API has the repo. The path of a part of it goes after this. */
export function repoPath({ repo }: Pick<Repo, 'repo'>): string {
  return `/repos/${repo.split('/').map(encodeURIComponent).join('/')}`;
}

function urlFor(apiUrl: string, path: string, query: Record<string, string>): URL {
  const isPlainPath = PATH.test(path) && !PARENT_PART.test(path);
  // A URL leaves out a part such as `.`, so its path has to be the one that was given.
  if (!isPlainPath || new URL(path, apiUrl).pathname !== path) {
    throw new Error('A path for GitHub is not in the form the code helper sends');
  }
  const url = new URL(path, apiUrl);
  url.search = new URLSearchParams(query).toString();
  return url;
}

async function sendGet(url: URL, token: string): Promise<HttpAnswer> {
  const request = new AbortController();
  const timer = setTimeout(() => {
    request.abort(new DOMException('GitHub took too long', 'TimeoutError'));
  }, TIME_LIMIT_MILLISECONDS);
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'code-helper',
      },
      // A redirect could lead to another host, and the login must not go there.
      redirect: 'manual',
      signal: request.signal,
    });
    return { status: response.status, headers: response.headers, text: await readText(response) };
  } finally {
    clearTimeout(timer);
  }
}

async function readText(response: Response): Promise<string | undefined> {
  const pieces: Uint8Array[] = [];
  let byteCount = 0;
  // Leaving the loop early also ends the connection. A status such as 204 comes without a body.
  for await (const piece of response.body ?? []) {
    byteCount += piece.length;
    if (byteCount > ANSWER_BYTES_LIMIT) return undefined;
    pieces.push(piece);
  }
  return Buffer.concat(pieces).toString('utf8');
}

/** `fetch` gives every network failure the same name and puts the error with the code in `cause`. */
function failureKind(error: unknown): string {
  if (error instanceof Error && error.cause instanceof Error) return errorKind(error.cause);
  return errorKind(error);
}

function resultOf(answer: HttpAnswer, token: string): GithubResult {
  switch (answer.status) {
    case 200:
      return resultOfText(answer.text, token);
    case 301:
    case 404:
    case 409:
    case 410:
    case 422:
      return { status: 'not_found' };
    case 401:
      return { status: 'login_refused' };
    case 403:
      return { status: isAboutRate(answer) ? 'rate_limited' : 'forbidden' };
    case 429:
      return { status: 'rate_limited' };
    default:
      return { status: 'unreachable' };
  }
}

function resultOfText(text: string | undefined, token: string): GithubResult {
  if (text === undefined) {
    console.warn('An answer of GitHub was too large to read');
    return { status: 'unreachable' };
  }
  if (text.includes(token)) {
    console.warn('An answer of GitHub held the login and was dropped');
    return { status: 'unreachable' };
  }
  const body = parseJson(text);
  if (body === undefined) {
    console.warn('An answer of GitHub was not JSON');
    return { status: 'unreachable' };
  }
  return { status: 'ok', body };
}

/** GitHub also answers 403, not only 429, when a login has asked too much. */
function isAboutRate({ headers, text }: HttpAnswer): boolean {
  if (headers.has('retry-after') || headers.get('x-ratelimit-remaining') === '0') return true;
  const message = ownMember(parseJson(text ?? ''), 'message');
  return typeof message === 'string' && message.toLowerCase().includes('rate limit');
}

/** Undefined when the text is not JSON, which no JSON text gives. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    // The error quotes the text, so nothing of it is passed on.
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}
