import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readLogins } from './logins.ts';

let directory: string;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'logins-'));
  // Both files are there. A test writes over the ones it needs or removes one.
  for (const account of ['personal', 'work']) await writeFile(loginFile(account), '');
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { recursive: true });
});

function loginFile(account: string): string {
  return join(directory, `login-${account}`);
}

test('each line of the two files is a login of its account', async () => {
  await writeFile(
    join(directory, 'login-personal'),
    'not_a_real_login_1\nnot_a_real_login_2\nnot_a_real_login_3\n',
  );
  await writeFile(join(directory, 'login-work'), 'not_a_real_login_4');

  expect(readLogins(directory)).toStrictEqual([
    { account: 'personal', token: 'not_a_real_login_1' },
    { account: 'personal', token: 'not_a_real_login_2' },
    { account: 'personal', token: 'not_a_real_login_3' },
    { account: 'work', token: 'not_a_real_login_4' },
  ]);
  expect(warn).not.toHaveBeenCalled();
});

test('a missing file gives no login for its account alone', async () => {
  await rm(loginFile('personal'));
  await writeFile(join(directory, 'login-work'), 'not_a_real_login_1\n');
  expect(readLogins(directory)).toStrictEqual([{ account: 'work', token: 'not_a_real_login_1' }]);
  expect(warn.mock.calls).toStrictEqual([['The account personal has no login file']]);
});

test('with no file at all there is a line for each account', async () => {
  for (const account of ['personal', 'work']) await rm(loginFile(account));
  expect(readLogins(directory)).toStrictEqual([]);
  expect(warn.mock.calls).toStrictEqual([
    ['The account personal has no login file'],
    ['The account work has no login file'],
  ]);
});

test('an empty file gives no login for its account alone', async () => {
  await writeFile(join(directory, 'login-personal'), 'not_a_real_login_1\n');
  await writeFile(join(directory, 'login-work'), '');
  expect(readLogins(directory)).toStrictEqual([
    { account: 'personal', token: 'not_a_real_login_1' },
  ]);
  expect(warn).not.toHaveBeenCalled();
});

test('a login has 1 to 255 characters', async () => {
  const longest = 'a'.repeat(255);
  await writeFile(join(directory, 'login-personal'), `b\n${longest}\n${longest}a\n`);
  expect(readLogins(directory).map((login) => login.token)).toStrictEqual(['b', longest]);
  expect(warn.mock.calls).toStrictEqual([
    ['Line 3 of login-personal is not a login and is skipped'],
  ]);
});

test.each([
  ['a space inside', 'not_a_real login_1'],
  ['a space at the end', 'not_a_real_login_1 '],
  ['a carriage return at the end', 'not_a_real_login_1\r'],
  ['a carriage return inside', 'not_a_real\rlogin_1'],
  ['a line separator inside', 'not_a_real\u2028login_1'],
  ['the text of a header', 'Authorization: Bearer not_a_real_login_1'],
  ['a hyphen', 'not-a-real-login-1'],
  ['a letter outside the alphabet', 'not_a_real_login_é'],
  ['nothing', ''],
])('a line with %s is skipped, and the warning does not show it', async (_what, line) => {
  await writeFile(join(directory, 'login-work'), `not_a_real_login_2\n${line}\nnot_a_real_login_3`);
  expect(readLogins(directory)).toStrictEqual([
    { account: 'work', token: 'not_a_real_login_2' },
    { account: 'work', token: 'not_a_real_login_3' },
  ]);
  expect(warn.mock.calls).toStrictEqual([['Line 2 of login-work is not a login and is skipped']]);
});

test('a file that cannot be read is an error with its code only', async () => {
  await rm(loginFile('work'));
  await mkdir(loginFile('work'));
  let thrown: unknown;
  try {
    readLogins(directory);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toStrictEqual(new Error('The file login-work could not be read (EISDIR)'));
  expect(thrown).not.toHaveProperty('cause');
});
