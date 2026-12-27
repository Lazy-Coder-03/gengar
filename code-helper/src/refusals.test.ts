import { expect, test } from 'vitest';
import { errorKind, refusal } from './refusals.ts';
import type { RefusalKind } from './types.ts';

const NUMBERS = { sizeBytes: 2_000, limitBytes: 1_000, fileCount: 20, limitFiles: 10 };

// Written out a second time, because callers show these sentences to end users.
const SENTENCES: [RefusalKind, string][] = [
  ['bad_request', 'The request is not in the form the code helper takes.'],
  ['not_in_list', 'That repo is not among the repos the two accounts can open.'],
  ['no_such_branch', 'The repo has no branch of that name.'],
  [
    'not_found',
    'GitHub has nothing under that name, number or commit, the repo can no longer be opened, or the login may not read it.',
  ],
  ['too_big', 'The repo is too big for a copy.'],
  ['access_gone', 'The accounts can no longer open that repo; its copy is removed.'],
  ['login_refused', 'GitHub refused the login.'],
  ['login_missing', 'The code helper has no login for that account.'],
  ['rate_limited', 'GitHub answers no more requests for now.'],
  ['github_unreachable', 'GitHub could not be reached.'],
  ['busy', 'The code helper is busy; ask again later.'],
  ['fetch_failed', 'The copy could not be fetched.'],
  ['failed', 'The code helper failed.'],
];

test.each(SENTENCES)('the refusal %s has its own sentence', (kind, message) => {
  expect(refusal(kind)).toStrictEqual({ ok: false, refusal: kind, message });
});

test.each(SENTENCES)('the refusal %s has numbers only when it is about size', (kind, message) => {
  const numbers = kind === 'too_big' ? NUMBERS : {};
  expect(refusal(kind, NUMBERS)).toStrictEqual({ ok: false, refusal: kind, message, ...numbers });
});

test('a repo that is too big can have only some of the numbers', () => {
  expect(refusal('too_big', { fileCount: 20, limitFiles: 10 })).toStrictEqual({
    ok: false,
    refusal: 'too_big',
    message: 'The repo is too big for a copy.',
    fileCount: 20,
    limitFiles: 10,
  });
});

test('nothing but the four numbers gets into a refusal', () => {
  const extra = { sizeBytes: 2_000, message: 'other', folder: '/srv/copies' };
  expect(refusal('too_big', extra)).toStrictEqual({
    ok: false,
    refusal: 'too_big',
    message: 'The repo is too big for a copy.',
    sizeBytes: 2_000,
  });
});

test('an error is named by its code, else by its name', () => {
  const message = 'not-a-real-login-1';
  expect(errorKind(Object.assign(new Error(message), { code: 'ENOENT' }))).toBe('ENOENT');
  expect(errorKind(Object.assign(new Error(message), { code: 128 }))).toBe('128');
  expect(errorKind(new TypeError(message))).toBe('TypeError');
});

// Its code is an old number, 23 for a timeout, which says nothing in a log.
test.each(['TimeoutError', 'AbortError'])('a DOMException is named %s, not by its code', (name) => {
  expect(errorKind(new DOMException('not-a-real-login-1', name))).toBe(name);
});

test('a code that is not a code is passed over', () => {
  const message = 'not-a-real-login-1';
  for (const code of [undefined, null, { message }, [message]]) {
    expect(errorKind(Object.assign(new Error(message), { code }))).toBe('Error');
  }
});

test.each(['not-a-real-login-1', { message: 'not-a-real-login-1' }, undefined, null])(
  'a thrown %j that is no error is not repeated',
  (thrown) => {
    expect(errorKind(thrown)).toBe('unknown error');
  },
);
