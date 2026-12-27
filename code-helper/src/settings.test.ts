import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  apiUrlFrom,
  folderFrom,
  gitUrlFrom,
  listenPathFrom,
  refuseFoldersThatOverlap,
} from './settings.ts';

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'settings-'));
});

afterEach(async () => {
  await rm(directory, { recursive: true });
});

test('an absolute listening path of at most 100 bytes is used', () => {
  expect(listenPathFrom('/run/code-helper/socket')).toBe('/run/code-helper/socket');
  const longest = `/${'a'.repeat(99)}`;
  expect(listenPathFrom(longest)).toBe(longest);
});

test.each([
  ['not set', undefined],
  ['empty', ''],
  ['relative', 'run/socket'],
  ['relative with a dot', './socket'],
  ['of 101 characters', `/${'a'.repeat(100)}`],
  ['of 51 characters that take 101 bytes', `/${'é'.repeat(50)}`],
])('a listening path that is %s is refused', (_what, value) => {
  expect(() => listenPathFrom(value)).toThrow(
    'GENGAR_CODE_LISTEN_PATH must be set to an absolute path of at most 100 bytes',
  );
});

test('a folder that exists is used, also through a link', async () => {
  expect(folderFrom('GENGAR_CODE_STATE_DIRECTORY', directory)).toBe(directory);
  const link = join(directory, 'link');
  await symlink(directory, link);
  expect(folderFrom('GENGAR_CODE_COPIES_DIRECTORY', link)).toBe(link);
});

test.each([undefined, '', 'state', './state'])('the folder "%s" is refused', (value) => {
  for (const name of ['CREDENTIALS_DIRECTORY', 'GENGAR_CODE_STATE_DIRECTORY'] as const) {
    expect(() => folderFrom(name, value)).toThrow(`${name} must be set to an absolute folder path`);
  }
});

test('a folder that does not exist, or is a file, is refused', async () => {
  const file = join(directory, 'file');
  await writeFile(file, '');
  const folderOf = (path: string) => () => folderFrom('GENGAR_CODE_COPIES_DIRECTORY', path);
  expect(folderOf(join(directory, 'missing'))).toThrow(
    new Error('GENGAR_CODE_COPIES_DIRECTORY could not be read (ENOENT)'),
  );
  expect(folderOf(file)).toThrow(new Error('GENGAR_CODE_COPIES_DIRECTORY must be a folder'));
});

test('folders beside each other are taken, also with the socket beside them', async () => {
  const folders = await makeFolders();
  expect(() => refuseFoldersThatOverlap(join(directory, 'socket'), folders)).not.toThrow();
  // One name only starts as the other does.
  const longer = `${folders.GENGAR_CODE_STATE_DIRECTORY}-copies`;
  await mkdir(longer);
  const changed = { ...folders, GENGAR_CODE_COPIES_DIRECTORY: longer };
  expect(() => refuseFoldersThatOverlap(join(directory, 'socket'), changed)).not.toThrow();
});

const FOLDER_SETTINGS = [
  'CREDENTIALS_DIRECTORY',
  'GENGAR_CODE_STATE_DIRECTORY',
  'GENGAR_CODE_COPIES_DIRECTORY',
] as const;

test.each(
  FOLDER_SETTINGS.flatMap((outer) => {
    const others = FOLDER_SETTINGS.filter((name) => name !== outer);
    return others.map((inner) => [inner, outer] as const);
  }),
)('%s in the folder of %s is refused, also through a link', async (inner, outer) => {
  const folders = await makeFolders();
  const below = join(folders[outer], 'repos', 'deep');
  await mkdir(below, { recursive: true });
  const link = join(directory, 'link');
  await symlink(below, link);

  const message = `${inner} must not lie in the folder of ${outer}`;
  for (const path of [below, link]) {
    expect(() =>
      refuseFoldersThatOverlap(join(directory, 'socket'), { ...folders, [inner]: path }),
    ).toThrow(new Error(message));
  }
  expect(() =>
    refuseFoldersThatOverlap(join(directory, 'socket'), { ...folders, [inner]: folders[outer] }),
  ).toThrow(/ must not lie in the folder of /);
});

test('a socket in a folder that a start could empty, or in none, is refused', async () => {
  const folders = await makeFolders();
  const inState = join(folders.GENGAR_CODE_STATE_DIRECTORY, 'socket');
  expect(() => refuseFoldersThatOverlap(inState, folders)).toThrow(
    new Error('GENGAR_CODE_LISTEN_PATH must not lie in the folder of GENGAR_CODE_STATE_DIRECTORY'),
  );
  expect(() => refuseFoldersThatOverlap(join(directory, 'none', 'socket'), folders)).toThrow(
    new Error('GENGAR_CODE_LISTEN_PATH could not be read (ENOENT)'),
  );
});

async function makeFolders() {
  const folders = {
    CREDENTIALS_DIRECTORY: join(directory, 'credentials'),
    GENGAR_CODE_STATE_DIRECTORY: join(directory, 'state'),
    GENGAR_CODE_COPIES_DIRECTORY: join(directory, 'copies'),
  };
  for (const folder of Object.values(folders)) await mkdir(folder);
  return folders;
}

test("GitHub's API has a default URL", () => {
  expect(apiUrlFrom(undefined)).toBe('https://api.github.com');
});

test.each([
  ['https://api.example', 'https://api.example'],
  ['https://api.example/', 'https://api.example'],
  ['https://api.example:8443', 'https://api.example:8443'],
  ['http://127.0.0.1:5001', 'http://127.0.0.1:5001'],
])('the API URL "%s" is used', (value, url) => {
  expect(apiUrlFrom(value)).toBe(url);
});

test.each([
  ['', 'nothing'],
  ['api-secret.example', 'no scheme'],
  ['http://api-secret.example', 'http to another host'],
  ['http://localhost:5001/#secret', 'http to a name of this machine'],
  ['http://127.0.0.1.secret.example', 'a host that only starts as this machine'],
  ['ftp://api-secret.example', 'another scheme'],
  ['ftp://127.0.0.1:5001', 'another scheme of this machine'],
  ['file:///srv/secret', 'a file'],
  ['https://secret@api.example', 'a name'],
  ['https://name:secret@api.example', 'a password'],
  ['https://:secret@api.example', 'a password alone'],
  ['https://api.example/secret', 'a path'],
  ['https://api.example/?token=secret', 'a query'],
  ['https://api.example/#secret', 'a hash'],
  ['https://api-secret.example/?', 'an empty query'],
  ['https://api-secret.example/#', 'an empty hash'],
  ['https://secret example', 'a host that cannot be'],
])('the API URL "%s" is refused and not shown: %s', (value) => {
  expect(errorOf(() => apiUrlFrom(value))).toStrictEqual(
    new Error(
      'GENGAR_CODE_API_URL must be an https URL, or an http one of 127.0.0.1, with nothing after its host and port and no login',
    ),
  );
});

test('git has a default URL', () => {
  expect(gitUrlFrom(undefined)).toBe('https://github.com');
});

test.each([
  ['https://git.example', 'https://git.example'],
  ['https://git.example/', 'https://git.example'],
  ['https://git.example/mirror/', 'https://git.example/mirror'],
  ['file:///srv/bare', 'file:///srv/bare'],
])('the git URL "%s" is used, without a slash at its end', (value, url) => {
  expect(gitUrlFrom(value)).toBe(url);
});

test.each([
  ['', 'nothing'],
  ['/srv/secret', 'a path alone'],
  ['http://127.0.0.1:5001/secret', 'http'],
  ['ssh://git-secret.example', 'another scheme'],
  ['ext::sh -c secret', 'a program'],
  ['https://secret@git.example', 'a name'],
  ['https://name:secret@git.example', 'a password'],
  ['https://:secret@git.example', 'a password alone'],
  ['https://git.example/?token=secret', 'a query'],
  ['https://git.example/#secret', 'a hash'],
  ['https://git-secret.example/?', 'an empty query'],
  ['https://git-secret.example/#', 'an empty hash'],
  ['file://secret/git', 'a folder that is one slash short'],
])('the git URL "%s" is refused and not shown: %s', (value) => {
  expect(errorOf(() => gitUrlFrom(value))).toStrictEqual(
    new Error(
      'GENGAR_CODE_GIT_URL must be an https URL, or a file URL without a host, with no login, query or hash',
    ),
  );
});

// The whole error is compared, because a URL that cannot be read is also in a member of its error.
function errorOf(read: () => unknown): unknown {
  try {
    read();
  } catch (error) {
    expect(error).not.toHaveProperty('cause');
    expect(error).not.toHaveProperty('input');
    return error;
  }
  return undefined;
}
