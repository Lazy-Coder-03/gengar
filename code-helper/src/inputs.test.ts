import { expect, test } from 'vitest';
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

const FULL_COMMIT = '0123456789abcdef0123456789abcdef01234567';
const NOT_TEXT = [undefined, null, 3, true, {}, [], ['owner/name'], { toString: () => 'main' }];

test.each([
  'owner/name',
  'Some-Owner/some.name_1-x',
  'o/n',
  'owner/.github',
  'owner/git',
  'owner/...',
  `${'o'.repeat(39)}/${'n'.repeat(100)}`,
])('repo name "%s" is read', (value) => {
  expect(readRepoName(value)).toBe(value);
});

test.each([
  '',
  'name',
  '/name',
  'owner/',
  '../x',
  'a/b/c',
  '/owner/name',
  'owner/name/',
  'owner/.',
  'owner/..',
  'owner/name.git',
  'owner/.git',
  'own.er/name',
  'own_er/name',
  'owner/na me',
  'owner/name;ls',
  'owner/$(ls)',
  'owner/na\0me',
  'owner/name\n',
  'owner\n/name',
  'owner/name\r',
  'owner\\name',
  'owner/%2e%2e',
  'owner/n\u00e4me',
  `${'o'.repeat(40)}/name`,
  `owner/${'n'.repeat(101)}`,
])('repo name %j is refused', (value) => {
  expect(readRepoName(value)).toBeUndefined();
});

test.each(['main', 'feature/some-thing_1.2', 'a', 'main.locked', 'lock', 'b'.repeat(255)])(
  'branch "%s" is read',
  (value) => {
    expect(readBranch(value)).toBe(value);
  },
);

test.each([
  '',
  '-main',
  '--upload-pack=ls',
  '/main',
  '.main',
  'main/',
  'main.',
  'main.lock',
  'a..b',
  '../main',
  'a//b',
  'a b',
  'a;b',
  '$(ls)',
  'a\0b',
  'main\n',
  'a:b',
  'a~1',
  'a^',
  '@{1}',
  '*',
  'a\\b',
  'b'.repeat(256),
])('branch %j is refused', (value) => {
  expect(readBranch(value)).toBeUndefined();
});

test('a commit of a caller has 7 to 40 characters', () => {
  expect(readCommit('0123abc')).toBe('0123abc');
  expect(readCommit(FULL_COMMIT)).toBe(FULL_COMMIT);
  expect(readCommit('0123ab')).toBeUndefined();
  expect(readCommit(`${FULL_COMMIT}8`)).toBeUndefined();
});

test('a full commit has exactly 40 characters', () => {
  expect(readFullCommit(FULL_COMMIT)).toBe(FULL_COMMIT);
  expect(readFullCommit(FULL_COMMIT.slice(1))).toBeUndefined();
  expect(readFullCommit(`${FULL_COMMIT}8`)).toBeUndefined();
});

test.each([
  FULL_COMMIT.toUpperCase(),
  FULL_COMMIT.replace('f', 'g'),
  FULL_COMMIT.replace('0', '-'),
  FULL_COMMIT.replace('0', ' '),
  `${FULL_COMMIT}\n`,
  `${FULL_COMMIT.slice(1)}\n`,
])('commit %j is refused', (value) => {
  expect(readCommit(value)).toBeUndefined();
  expect(readFullCommit(value)).toBeUndefined();
});

test.each([1, 116, 2_147_483_647])('number %d is read', (value) => {
  expect(readNumber(value)).toBe(value);
});

test.each([
  0,
  -1,
  1.5,
  2_147_483_648,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  '3',
  '',
  null,
  undefined,
  true,
  [3],
])('number %j is refused', (value) => {
  expect(readNumber(value)).toBeUndefined();
});

test('a page is 1 to 100, and the first one when none is named', () => {
  expect(readPage(1)).toBe(1);
  expect(readPage(100)).toBe(100);
  expect(readPage(undefined)).toBe(1);
});

test.each([0, -1, 1.5, 101, '3', null, true, [3]])('page %j is refused', (value) => {
  expect(readPage(value)).toBeUndefined();
});

test('a state is one of three, and open when none is named', () => {
  expect(readState('open')).toBe('open');
  expect(readState('closed')).toBe('closed');
  expect(readState('all')).toBe('all');
  expect(readState(undefined)).toBe('open');
});

test.each(['', 'Open', 'merged', 'open ', 'open\n', 'constructor', null, 1, ['open']])(
  'state %j is refused',
  (value) => {
    expect(readState(value)).toBeUndefined();
  },
);

test.each([
  'README.md',
  'src/some file.ts',
  'src/..name/a..b',
  'src/...',
  '.github/workflows',
  'src/\u00fcber $(x);.ts',
  'p'.repeat(1_000),
])('path "%s" is read', (value) => {
  expect(readPath(value)).toBe(value);
});

test.each([
  '',
  '/etc/passwd',
  '..',
  '../x',
  'src/../x',
  'src/..',
  'a\0b',
  'a\nb',
  'a\rb',
  'a\u001b[31m',
  'a\u007fb',
  'a\u0085b',
  'p'.repeat(1_001),
])('path %j is refused', (value) => {
  expect(readPath(value)).toBeUndefined();
});

test.each(NOT_TEXT)('%j is not taken for a text', (value) => {
  for (const read of [readRepoName, readBranch, readCommit, readFullCommit, readPath]) {
    expect(read(value), read.name).toBeUndefined();
  }
});
