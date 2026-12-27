import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createCopyStore, roomFor } from './copy-store.ts';
import type { Copy, CopyStore } from './types.ts';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const START = Date.parse('2030-01-01T00:00:00Z');
const RANDOM_NAME = /^[0-9a-f]{32}$/;
const REPO = 'example-owner/example-repo';
const NOT_REMOVED = 'A path that is no real folder of a copy is not removed';

let directory: string;
let stateDirectory: string;
let copiesDirectory: string;
/** A folder that no removal may reach. */
let outside: string;
let time: number;
let store: CopyStore;
let copiesAdded: number;
let error: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'copy-store-'));
  stateDirectory = join(directory, 'state');
  copiesDirectory = join(directory, 'copies');
  outside = join(directory, 'outside');
  for (const folder of [stateDirectory, copiesDirectory, outside]) await mkdir(folder);
  await writeFile(join(outside, 'kept.txt'), 'kept');
  time = START;
  copiesAdded = 0;
  store = createCopyStore({ stateDirectory, copiesDirectory, now: () => new Date(time) });
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { recursive: true });
});

/**
 * Adds a copy with a real folder. Each one is twice as big as the one before. Its counts of files
 * and folders are 0 unless they are given, so that only its size takes room.
 */
async function addCopy({
  repo = REPO,
  branch = 'main',
  usedAt = time,
  fileCount = 0,
  folderCount = 0,
}: {
  repo?: string;
  branch?: string;
  usedAt?: number;
  fileCount?: number;
  folderCount?: number;
} = {}): Promise<Copy> {
  const folder = store.newFolder(repo);
  await mkdir(join(folder, 'docs'), { recursive: true });
  await writeFile(join(folder, 'docs', 'readme.txt'), 'text');
  const sizeBytes = 2 ** copiesAdded;
  copiesAdded += 1;
  const copy: Copy = {
    account: 'personal',
    repo,
    branch,
    commit: 'a'.repeat(40),
    folder,
    fileCount,
    folderCount,
    sizeBytes,
    leftOut: { links: 0, submodules: 0 },
    fetchedAt: new Date(time),
    checkedAt: new Date(time),
    usedAt: new Date(usedAt),
    isReplaced: false,
  };
  store.add(copy);
  return copy;
}

async function foldersOnDisk(): Promise<string[]> {
  const folders: string[] = [];
  const repos = join(copiesDirectory, 'repos');
  for (const owner of await readdir(repos)) {
    for (const name of await readdir(join(repos, owner))) {
      for (const random of await readdir(join(repos, owner, name))) {
        folders.push(join(repos, owner, name, random));
      }
    }
  }
  return folders;
}

/** The folders on disk are those of `copies`, and so is the list of the store. */
async function expectOnly(copies: Copy[]): Promise<void> {
  const expected = copies.map((copy) => copy.folder);
  expect((await foldersOnDisk()).sort()).toStrictEqual(expected.sort());

  // No two sets of copies have the same size together, so the size tells which ones are listed.
  // At a time before every use no copy may be removed, so asking changes nothing.
  const bytes = copies.reduce((sum, copy) => sum + copy.sizeBytes, 0);
  const timeBefore = time;
  time = 0;
  expect(await store.makeRoom(0, bytes)).toBe(true);
  expect(await store.makeRoom(0, bytes - 1)).toBe(false);
  time = timeBefore;
}

async function expectOutsideIsWhole(): Promise<void> {
  expect(await readdir(outside)).toStrictEqual(['kept.txt']);
  expect(await readFile(join(outside, 'kept.txt'), 'utf8')).toBe('kept');
}

test('the start: the two folders are made when they are absent', async () => {
  store.emptyAtStart();
  const stores = await lstat(join(stateDirectory, 'stores'));
  const repos = await lstat(join(copiesDirectory, 'repos'));
  expect(stores.isDirectory() && repos.isDirectory()).toBe(true);
  expect(stores.mode & 0o777).toBe(0o700);
  // The callers of the helper read the copies through their group.
  expect(repos.mode & 0o777 & ~0o750).toBe(0);
  expect(repos.mode & 0o700).toBe(0o700);
});

test('the start: the two folders are emptied, and what lies beside them stays', async () => {
  store.emptyAtStart();
  const copy = await addCopy();
  await mkdir(join(store.newStoreFolder(), 'objects'), { recursive: true });
  await writeFile(join(stateDirectory, 'other.txt'), 'other');
  await writeFile(join(copiesDirectory, 'other.txt'), 'other');

  store.emptyAtStart();

  expect(await readdir(join(stateDirectory, 'stores'))).toStrictEqual([]);
  expect(await readdir(join(copiesDirectory, 'repos'))).toStrictEqual([]);
  expect((await readdir(stateDirectory)).sort()).toStrictEqual(['other.txt', 'stores']);
  expect((await readdir(copiesDirectory)).sort()).toStrictEqual(['other.txt', 'repos']);
  expect(store.current(copy.repo, copy.branch)).toBeUndefined();
});

test('the start: a link inside goes, and the folder it leads to stays whole', async () => {
  store.emptyAtStart();
  await mkdir(join(copiesDirectory, 'repos', 'example-owner'));
  await symlink(outside, join(copiesDirectory, 'repos', 'example-owner', 'example-repo'));
  await symlink(outside, join(copiesDirectory, 'repos', 'other-owner'));

  store.emptyAtStart();

  expect(await readdir(join(copiesDirectory, 'repos'))).toStrictEqual([]);
  await expectOutsideIsWhole();
});

test.each([
  ['stores', 'link'],
  ['stores', 'file'],
  ['repos', 'link'],
  ['repos', 'file'],
])('the start: %s being a %s is an error, and nothing is removed', async (name, kind) => {
  const settingsFolder = name === 'stores' ? stateDirectory : copiesDirectory;
  const path = join(settingsFolder, name);
  const other = name === 'stores' ? join(copiesDirectory, 'repos') : join(stateDirectory, 'stores');
  await mkdir(join(other, 'left'), { recursive: true });
  if (kind === 'link') await symlink(outside, path);
  else await writeFile(path, 'a file');

  expect(() => store.emptyAtStart()).toThrow('A folder of the code helper is a link or a file');

  expect((await lstat(path)).isDirectory()).toBe(false);
  expect(await readdir(other)).toStrictEqual(['left']);
  await expectOutsideIsWhole();
});

test.each(['state', 'copies'])('the start: a missing %s folder is an error', async (name) => {
  await rm(join(directory, name), { recursive: true });
  expect(() => store.emptyAtStart()).toThrow('ENOENT');
  expect(await readdir(directory)).not.toContain(name);
});

test('the life of a copy: added, used, replaced, removed', async () => {
  store.emptyAtStart();
  await expectOnly([]);
  expect(store.current(REPO, 'main')).toBeUndefined();

  const first = await addCopy();
  await expectOnly([first]);
  expect(store.current(REPO, 'main')).toBe(first);

  time = START + 10;
  store.markUsed(first);
  expect(first.usedAt).toStrictEqual(new Date(START + 10));
  expect(first.checkedAt).toStrictEqual(new Date(START));
  time = START + 20;
  store.markChecked(first);
  expect(first.checkedAt).toStrictEqual(new Date(START + 20));
  expect(first.usedAt).toStrictEqual(new Date(START + 10));
  await expectOnly([first]);

  time = START + 30;
  const second = await addCopy();
  expect(first).toMatchObject({ isReplaced: true, usedAt: new Date(START + 30) });
  expect(second.isReplaced).toBe(false);
  expect(store.current(REPO, 'main')).toBe(second);
  await expectOnly([first, second]);

  time = START + 40;
  store.replace(REPO, 'main');
  expect(second).toMatchObject({ isReplaced: true, usedAt: new Date(START + 40) });
  expect(first.usedAt).toStrictEqual(new Date(START + 30));
  expect(store.current(REPO, 'main')).toBeUndefined();
  await expectOnly([first, second]);

  await store.removeFolder(second.folder);
  await expectOnly([first]);

  time = START + 30 + HOUR;
  await store.cleanUp();
  await expectOnly([]);
  expect(error).not.toHaveBeenCalled();
});

test('the life of a copy: each branch has a folder of its own, at the same commit too', async () => {
  store.emptyAtStart();
  const main = await addCopy();
  const next = await addCopy({ branch: 'next' });
  const upperCase = await addCopy({ branch: 'Next' });

  expect(next.commit).toBe(main.commit);
  expect(store.current(REPO, 'main')).toBe(main);
  expect(store.current(REPO, 'next')).toBe(next);
  expect(store.current(REPO, 'Next')).toBe(upperCase);
  await expectOnly([main, next, upperCase]);
});

test('the life of a copy: a repo that is no longer open to the accounts loses every copy', async () => {
  store.emptyAtStart();
  await addCopy();
  await addCopy();
  await addCopy({ branch: 'next' });
  const otherName = await addCopy({ repo: 'example-owner/example' });
  const otherOwner = await addCopy({ repo: 'example/example-repo' });

  await store.removeRepo(REPO);

  expect(store.current(REPO, 'main')).toBeUndefined();
  expect(store.current(REPO, 'next')).toBeUndefined();
  await expectOnly([otherName, otherOwner]);
});

test('the life of a copy: a repo is named while it has a copy, also a replaced one', async () => {
  store.emptyAtStart();
  await addCopy();
  await addCopy({ branch: 'dev' });
  await addCopy({ repo: 'example-owner/other-repo' });
  store.replace(REPO, 'main');
  store.replace(REPO, 'dev');
  expect(store.reposWithCopies()).toStrictEqual([REPO, 'example-owner/other-repo']);

  await store.removeRepo(REPO);
  expect(store.reposWithCopies()).toStrictEqual(['example-owner/other-repo']);
});

test('the life of a copy: a repo is the same one in capitals', async () => {
  store.emptyAtStart();
  const first = await addCopy({ repo: 'Example-Owner/Example-Repo' });
  expect(store.current(REPO, 'main')).toBe(first);

  const second = await addCopy();
  expect(first.isReplaced).toBe(true);
  await expectOnly([first, second]);

  await store.removeRepo('EXAMPLE-OWNER/EXAMPLE-REPO');
  await expectOnly([]);
});

test('the life of a copy: a new folder is under its repo, has a random name and is not made yet', async () => {
  store.emptyAtStart();
  const folder = store.newFolder(REPO);
  expect(dirname(folder)).toBe(join(copiesDirectory, 'repos', 'example-owner', 'example-repo'));
  expect(basename(folder)).toMatch(RANDOM_NAME);
  expect(await readdir(dirname(folder))).toStrictEqual([]);
  expect(store.newFolder(REPO)).not.toBe(folder);

  const storeFolder = store.newStoreFolder();
  expect(dirname(storeFolder)).toBe(join(stateDirectory, 'stores'));
  expect(basename(storeFolder)).toMatch(RANDOM_NAME);
  expect(await readdir(dirname(storeFolder))).toStrictEqual([]);
  expect(store.newStoreFolder()).not.toBe(storeFolder);
});

test('the life of a copy: no new folder is given for a wrong name or through a link', async () => {
  store.emptyAtStart();
  expect(() => store.newFolder('../outside')).toThrow('A repo has a name of the wrong form');
  await symlink(outside, join(copiesDirectory, 'repos', 'example-owner'));
  expect(() => store.newFolder(REPO)).toThrow('A folder of the code helper is a link or a file');
  await expectOutsideIsWhole();
});

test('old and too many: a replaced copy goes one hour after its replacement', async () => {
  store.emptyAtStart();
  const old = await addCopy();
  time = START + 5 * HOUR;
  const current = await addCopy();

  time = START + 6 * HOUR - 1;
  await store.cleanUp();
  await expectOnly([old, current]);

  time = START + 6 * HOUR;
  await store.cleanUp();
  await expectOnly([current]);
});

test('old and too many: a copy goes 14 days after its last use', async () => {
  store.emptyAtStart();
  const day13 = await addCopy({ branch: 'day-13', usedAt: START - 13 * DAY });
  const almost = await addCopy({ branch: 'almost', usedAt: START - 14 * DAY + 1 });
  await addCopy({ branch: 'day-14', usedAt: START - 14 * DAY });
  await addCopy({ branch: 'day-15', usedAt: START - 15 * DAY });
  const future = await addCopy({ branch: 'future', usedAt: START + 30 * DAY });

  await store.cleanUp();
  await expectOnly([day13, almost, future]);
});

test('old and too many: room is made from the least recently used copy on', async () => {
  store.emptyAtStart();
  // Of 1, 2, 4 and 8 bytes, and not in the order of their last use.
  const third = await addCopy({ branch: 'third', usedAt: START - 2 * HOUR });
  await addCopy({ branch: 'first', usedAt: START - 4 * HOUR });
  await addCopy({ branch: 'second', usedAt: START - 3 * HOUR });
  const fourth = await addCopy({ branch: 'fourth', usedAt: START - HOUR });

  expect(await store.makeRoom(6, 20)).toBe(true);
  expect(await foldersOnDisk()).toHaveLength(3);
  expect(store.current(REPO, 'first')).toBeUndefined();

  expect(await store.makeRoom(8, 20)).toBe(true);
  await expectOnly([third, fourth]);
});

test('old and too many: nothing is removed when the new bytes fit to the last one', async () => {
  store.emptyAtStart();
  const copy = await addCopy({ usedAt: START - 2 * HOUR });
  expect(await store.makeRoom(9, 10)).toBe(true);
  await expectOnly([copy]);
  expect(await store.makeRoom(10, 10)).toBe(true);
  await expectOnly([]);
});

test('old and too many: each file and each folder takes 4,096 bytes of room besides', async () => {
  store.emptyAtStart();
  expect(roomFor(10, 3)).toBe(12_298);
  // Of 1 and 2 bytes.
  const old = await addCopy({ branch: 'old', usedAt: START - 2 * HOUR, folderCount: 2 });
  const recent = await addCopy({ branch: 'recent', fileCount: 1 });
  expect(await store.makeRoom(10, 3 * 4_096 + 13)).toBe(true);
  expect(await foldersOnDisk()).toHaveLength(2);
  expect(await store.makeRoom(10, 4_096 + 11)).toBe(false);
  expect(store.current(REPO, 'old')).toBe(old);

  expect(await store.makeRoom(10, 3 * 4_096 + 12)).toBe(true);
  expect(await foldersOnDisk()).toStrictEqual([recent.folder]);
});

test('old and too many: a replaced copy counts, and stays for its hour', async () => {
  store.emptyAtStart();
  const replaced = await addCopy({ usedAt: START - 5 * HOUR });
  const current = await addCopy();
  // 1 byte replaced and 2 bytes current.
  expect(await store.makeRoom(7, 10)).toBe(true);
  expect(await store.makeRoom(8, 10)).toBe(false);
  await expectOnly([replaced, current]);

  time = START + HOUR;
  store.markUsed(current);
  expect(await store.makeRoom(8, 10)).toBe(true);
  await expectOnly([current]);
});

test('old and too many: a copy used less than an hour ago stays, and then nothing goes', async () => {
  store.emptyAtStart();
  const old = await addCopy({ branch: 'old', usedAt: START - 2 * HOUR });
  const recent = await addCopy({ branch: 'recent', usedAt: START - HOUR + 1 });
  const future = await addCopy({ branch: 'future', usedAt: START + DAY });

  // Without the old copy 6 bytes are left, so 4 of 10 are free at most.
  expect(await store.makeRoom(5, 10)).toBe(false);
  await expectOnly([old, recent, future]);
  expect(await store.makeRoom(11, 10)).toBe(false);
  await expectOnly([old, recent, future]);

  expect(await store.makeRoom(4, 10)).toBe(true);
  await expectOnly([recent, future]);
});

test.each([
  ['there is room', 10, true],
  ['there is none', 0, false],
])('old and too many: the answer that %s waits for a clean-up', async (_what, limit, hasRoom) => {
  store.emptyAtStart();
  const old = await addCopy({ usedAt: START - 14 * DAY });

  const cleanUp = store.cleanUp();
  expect(await store.makeRoom(10, limit)).toBe(hasRoom);
  await expect(lstat(old.folder)).rejects.toThrow('ENOENT');
  await cleanUp;
});

test('the life of a copy: a second removal of a repo waits for the first', async () => {
  store.emptyAtStart();
  const copy = await addCopy();

  const first = store.removeRepo(REPO);
  await store.removeRepo(REPO);
  await expect(lstat(copy.folder)).rejects.toThrow('ENOENT');
  await first;
});

test('nothing outside is removed: a copy leaves the list before its folder goes', async () => {
  store.emptyAtStart();
  const byFolder = await addCopy({ branch: 'by-folder' });
  const byRepo = await addCopy({ repo: 'example-owner/by-repo' });
  const byRoom = await addCopy({ branch: 'by-room', usedAt: START - DAY });
  const byAge = await addCopy({ branch: 'by-age', usedAt: START - 14 * DAY });

  const removals: [Copy, () => Promise<unknown>][] = [
    [byFolder, () => store.removeFolder(byFolder.folder)],
    [byRepo, () => store.removeRepo(byRepo.repo)],
    [byAge, () => store.cleanUp()],
    [byRoom, () => store.makeRoom(0, 0)],
  ];
  for (const [copy, remove] of removals) {
    const removal = remove();
    expect(store.current(copy.repo, copy.branch)).toBeUndefined();
    expect((await lstat(copy.folder)).isDirectory()).toBe(true);
    await removal;
    await expect(lstat(copy.folder)).rejects.toThrow('ENOENT');
  }
  await expectOnly([]);
});

test.each(['repos', 'owner', 'repo', 'copy'])(
  'nothing outside is removed: a link in place of the %s folder is not followed',
  async (place) => {
    store.emptyAtStart();
    const copy = await addCopy();
    const nameFolder = dirname(copy.folder);
    const ownerFolder = dirname(nameFolder);
    const places: Record<string, string> = {
      repos: dirname(ownerFolder),
      owner: ownerFolder,
      repo: nameFolder,
      copy: copy.folder,
    };
    const linkPath = places[place] ?? '';
    // The outside folder holds the rest of the path, so a removal through the link would find it.
    const target = join(outside, copy.folder.slice(linkPath.length));
    await mkdir(target, { recursive: true });
    await writeFile(join(target, 'kept.txt'), 'kept');
    await rm(linkPath, { recursive: true });
    await symlink(outside, linkPath);

    await store.removeFolder(copy.folder);

    expect(await readFile(join(target, 'kept.txt'), 'utf8')).toBe('kept');
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true);
    expect(store.current(copy.repo, copy.branch)).toBeUndefined();
    expect(error.mock.calls).toStrictEqual([[NOT_REMOVED]]);
  },
);

test('nothing outside is removed: a link inside a copy goes without what it leads to', async () => {
  store.emptyAtStart();
  const copy = await addCopy();
  await symlink(outside, join(copy.folder, 'docs', 'link'));
  await symlink(join(outside, 'kept.txt'), join(copy.folder, 'file-link'));

  await store.removeFolder(copy.folder);

  await expectOnly([]);
  await expectOutsideIsWhole();
  expect(error).not.toHaveBeenCalled();
});

test('nothing outside is removed: a path of another form removes nothing', async () => {
  store.emptyAtStart();
  const copy = await addCopy();
  const nameFolder = dirname(copy.folder);
  const ownerFolder = dirname(nameFolder);
  const random = basename(copy.folder);
  const wrongPaths = [
    '',
    '/',
    outside,
    copiesDirectory,
    dirname(ownerFolder),
    ownerFolder,
    nameFolder,
    `${nameFolder}/`,
    `${copy.folder}/`,
    `${copy.folder}/docs`,
    `${nameFolder}//${random}`,
    `${nameFolder}/.`,
    `${nameFolder}/..`,
    `${nameFolder}/../example-repo/${random}`,
    `${ownerFolder}/../${random}`,
    `${ownerFolder}/./${random}`,
    `${copy.folder}/../../../../../outside`,
    `${nameFolder}/${random.slice(1)}`,
    `${nameFolder}/${random}\n`,
    copy.folder.slice(1),
    join('repos', 'example-owner', 'example-repo', random),
    join(outside, 'example-owner', 'example-repo', random),
    `${dirname(ownerFolder)}-other/example-owner/example-repo/${random}`,
  ];
  // Real folders with names that no copy has.
  for (const name of ['not-random', random.toUpperCase().replace(/^./, 'A')]) {
    await mkdir(join(nameFolder, name));
    wrongPaths.push(join(nameFolder, name));
  }
  await mkdir(join(ownerFolder, 'name.git', random), { recursive: true });
  wrongPaths.push(join(ownerFolder, 'name.git', random));
  await mkdir(join(outside, 'example-owner', 'example-repo', random), { recursive: true });
  const before = await readdir(directory, { recursive: true });

  for (const path of wrongPaths) await store.removeFolder(path);

  expect(await readdir(directory, { recursive: true })).toStrictEqual(before);
  expect(store.current(REPO, 'main')).toBe(copy);
  expect(error.mock.calls).toStrictEqual(wrongPaths.map(() => [NOT_REMOVED]));
});

test('nothing outside is removed: a folder without a copy goes, and one that is gone is no failure', async () => {
  store.emptyAtStart();
  const folder = store.newFolder(REPO);
  await store.removeFolder(folder);
  await mkdir(folder);
  await store.removeFolder(folder);
  await expectOnly([]);
  expect(error).not.toHaveBeenCalled();
});

test('nothing outside is removed: a removal that stops partway leaves no copy in the list', async () => {
  store.emptyAtStart();
  const stuck = await addCopy({ usedAt: START - 15 * DAY });
  await addCopy({ branch: 'next', usedAt: START - 15 * DAY });
  // A file can only be removed from a folder that can be written to.
  await chmod(join(stuck.folder, 'docs'), 0o500);
  try {
    await store.cleanUp();
    // The copies after the stuck one are still removed.
    expect(await foldersOnDisk()).toStrictEqual([stuck.folder]);
  } finally {
    await chmod(join(stuck.folder, 'docs'), 0o700);
  }

  expect(store.current(REPO, 'main')).toBeUndefined();
  expect(await store.makeRoom(10, 10)).toBe(true);
  expect(error.mock.calls).toStrictEqual([
    ['The folder of a copy is not removed until the next start (EACCES)'],
  ]);

  store.emptyAtStart();
  await expectOnly([]);
});
