// These values come from a caller, or from GitHub or git. They become part of a folder's name, of
// an argument of git or of a request to GitHub, so only known forms are let through.
const REPO_NAME = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,255}$/;
const COMMIT = /^[0-9a-f]{7,40}$/;
const FULL_COMMIT = /^[0-9a-f]{40}$/;
const CONTROL_CHARACTER = /\p{Cc}/u;

// The largest number a signed 32-bit integer holds.
const NUMBER_LIMIT = 2_147_483_647;
// At 30 rows a page these are the newest 3,000 rows, more than a question needs.
const PAGE_LIMIT = 100;
// The path goes into the address of a request, where one character can take nine. Servers refuse an
// address that is too long.
const PATH_CHARACTERS_LIMIT = 1_000;

const STATES = ['open', 'closed', 'all'] as const;
export type State = (typeof STATES)[number];

/** A repo as `owner/name`. */
export function readRepoName(value: unknown): string | undefined {
  if (typeof value !== 'string' || !REPO_NAME.test(value)) return undefined;
  // A name of only dots would lead out of the owner's folder.
  if (value.endsWith('/.') || value.endsWith('/..')) return undefined;
  if (value.endsWith('.git')) return undefined;
  return value;
}

export function readBranch(value: unknown): string | undefined {
  if (typeof value !== 'string' || !BRANCH.test(value)) return undefined;
  // Git would take a name with a leading `-` for an option, and allows no branch the other forms.
  if (/^[-/.]/.test(value) || /(?:\/|\.|\.lock)$/.test(value)) return undefined;
  if (value.includes('..') || value.includes('//')) return undefined;
  return value;
}

/** A commit as a caller names it, which can be shortened. */
export function readCommit(value: unknown): string | undefined {
  return typeof value === 'string' && COMMIT.test(value) ? value : undefined;
}

/** A commit as GitHub and git name it. */
export function readFullCommit(value: unknown): string | undefined {
  return typeof value === 'string' && FULL_COMMIT.test(value) ? value : undefined;
}

/** The number of an issue or a pull request. */
export function readNumber(value: unknown): number | undefined {
  return wholeNumberUpTo(NUMBER_LIMIT, value);
}

/** The first page when the caller names none. */
export function readPage(value: unknown): number | undefined {
  return value === undefined ? 1 : wholeNumberUpTo(PAGE_LIMIT, value);
}

/** `open` when the caller names none. */
export function readState(value: unknown): State | undefined {
  return value === undefined ? 'open' : STATES.find((state) => state === value);
}

/** A path inside a repo. It is for the query of a request only, never for a folder on this machine. */
export function readPath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (value === '' || value.length > PATH_CHARACTERS_LIMIT) return undefined;
  if (value.startsWith('/') || CONTROL_CHARACTER.test(value)) return undefined;
  if (value.split('/').includes('..')) return undefined;
  return value;
}

function wholeNumberUpTo(limit: number, value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
  return value >= 1 && value <= limit ? value : undefined;
}
