import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, rmSync } from 'node:fs';
import { lstat, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { readRepoName } from './inputs.ts';
import { errorKind } from './refusals.ts';
import type { Copy, CreateCopyStore } from './types.ts';

// A caller may still read the folder of its last answer for this long.
const IN_USE_MILLISECONDS = 60 * 60 * 1000;
// A repo nobody asked about for two weeks is fetched again when it is needed.
const UNUSED_MILLISECONDS = 14 * 24 * 60 * 60 * 1000;

// The disk gives out whole blocks, so a file of one byte takes as much, and so does a folder.
const BLOCK_BYTES = 4_096;

const RANDOM_NAME = /^[0-9a-f]{32}$/;

// Only the helper reads the stores. The copies are also read by its group.
const STORES_MODE = 0o700;
const COPIES_MODE = 0o750;

/**
 * The list of copies is only in memory. A copy leaves it before its folder is removed, so a
 * removal that fails never leaves a copy in the list that is not whole.
 */
export const createCopyStore: CreateCopyStore = ({ stateDirectory, copiesDirectory, now }) => {
  const storesFolder = join(resolve(stateDirectory), 'stores');
  const reposFolder = join(resolve(copiesDirectory), 'repos');
  let copies: Copy[] = [];
  /** Ends when every removal asked for so far is done. It never fails. */
  let removals = Promise.resolve();

  function current(repo: string, branch: string): Copy | undefined {
    return copies.find(
      (copy) => !copy.isReplaced && isSameRepo(copy.repo, repo) && copy.branch === branch,
    );
  }

  function replace(repo: string, branch: string): void {
    const replaced = current(repo, branch);
    if (replaced === undefined) return;
    replaced.isReplaced = true;
    // Its hour starts now, for a caller that has just been given its folder.
    replaced.usedAt = now();
  }

  function millisecondsSinceUse(copy: Copy): number {
    return now().getTime() - copy.usedAt.getTime();
  }

  function isInUse(copy: Copy): boolean {
    return millisecondsSinceUse(copy) < IN_USE_MILLISECONDS;
  }

  function isOld(copy: Copy): boolean {
    if (copy.isReplaced) return !isInUse(copy);
    return millisecondsSinceUse(copy) >= UNUSED_MILLISECONDS;
  }

  /**
   * Every removal of a copy goes through here. The list changes at once. The folders go after those
   * of earlier calls, which are no longer in the list but still take room and can still be read.
   */
  function removeFolders(folders: string[]): Promise<void> {
    copies = copies.filter((copy) => !folders.includes(copy.folder));
    removals = removals.then(async () => {
      for (const folder of folders) await removeFromDisk(folder, reposFolder);
    });
    return removals;
  }

  return {
    emptyAtStart() {
      // Both are looked at first, so a wrong one stops the start with nothing removed.
      const hasStores = isFolderThere(storesFolder);
      const hasRepos = isFolderThere(reposFolder);
      copies = [];
      if (hasStores) rmSync(storesFolder, { recursive: true });
      if (hasRepos) rmSync(reposFolder, { recursive: true });
      // Not recursive, because a missing settings folder is an error.
      mkdirSync(storesFolder, { mode: STORES_MODE });
      mkdirSync(reposFolder, { mode: COPIES_MODE });
    },

    current,

    reposWithCopies() {
      return [...new Set(copies.map((copy) => copy.repo))];
    },

    newFolder(repo) {
      if (readRepoName(repo) === undefined) throw new Error('A repo has a name of the wrong form');
      let folder = reposFolder;
      for (const part of repo.split('/')) {
        folder = join(folder, part);
        if (!isFolderThere(folder)) mkdirSync(folder, { mode: COPIES_MODE });
      }
      return join(folder, randomName());
    },

    newStoreFolder() {
      return join(storesFolder, randomName());
    },

    add(copy) {
      replace(copy.repo, copy.branch);
      copies.push(copy);
    },

    markChecked(copy) {
      copy.checkedAt = now();
    },

    markUsed(copy) {
      copy.usedAt = now();
    },

    replace,

    async removeRepo(repo) {
      const ofRepo = copies.filter((copy) => isSameRepo(copy.repo, repo));
      await removeFolders(ofRepo.map((copy) => copy.folder));
    },

    async removeFolder(folder) {
      await removeFolders([folder]);
    },

    async cleanUp() {
      await removeFolders(copies.filter(isOld).map((copy) => copy.folder));
    },

    async makeRoom(bytesNeeded, limitBytes) {
      const removable = copies.filter((copy) => !isInUse(copy));
      removable.sort((one, other) => one.usedAt.getTime() - other.usedAt.getTime());

      let bytesAfter = bytesNeeded;
      for (const copy of copies) bytesAfter += roomOf(copy);
      const foldersToRemove: string[] = [];
      for (const copy of removable) {
        if (bytesAfter <= limitBytes) break;
        foldersToRemove.push(copy.folder);
        bytesAfter -= roomOf(copy);
      }

      // Removing some of them would cost their next fetch and still make too little room.
      const hasRoom = bytesAfter <= limitBytes;
      await removeFolders(hasRoom ? foldersToRemove : []);
      return hasRoom;
    },
  };
};

/** The bytes that a copy with so many files and folders counts for in the limit of all copies. */
export function roomFor(sizeBytes: number, entryCount: number): number {
  return sizeBytes + entryCount * BLOCK_BYTES;
}

function roomOf({ sizeBytes, fileCount, folderCount }: Copy): number {
  return roomFor(sizeBytes, fileCount + folderCount);
}

/** GitHub takes the name of a repo in any case. The name of a branch it does not. */
function isSameRepo(one: string, other: string): boolean {
  return one.toLowerCase() === other.toLowerCase();
}

function randomName(): string {
  return randomBytes(16).toString('hex');
}

/** False when nothing is at the path. A link or a file there is an error. */
function isFolderThere(path: string): boolean {
  const found = lstatSync(path, { throwIfNoEntry: false });
  if (found === undefined) return false;
  if (!found.isDirectory()) throw new Error('A folder of the code helper is a link or a file');
  return true;
}

/** Never throws: what is left stays until the next start empties the folder of all copies. */
async function removeFromDisk(folder: string, reposFolder: string): Promise<void> {
  try {
    if (!(await isRealFolderOfCopy(folder, reposFolder))) {
      console.error('A path that is no real folder of a copy is not removed');
      return;
    }
    // A link inside the folder is removed itself, not what it leads to.
    await rm(folder, { recursive: true });
  } catch (error) {
    const kind = errorKind(error);
    // Nothing is there, such as after a fetch that wrote no copy.
    if (kind === 'ENOENT') return;
    console.error(`The folder of a copy is not removed until the next start (${kind})`);
  }
}

/** Whether the path is `<repos>/<owner>/<name>/<random>` and each folder from `<repos>` on is no link. */
async function isRealFolderOfCopy(folder: string, reposFolder: string): Promise<boolean> {
  if (!folder.startsWith(`${reposFolder}/`)) return false;
  const parts = folder.slice(reposFolder.length + 1).split('/');
  const [owner, name, random] = parts;
  if (parts.length !== 3 || random === undefined || !RANDOM_NAME.test(random)) return false;
  if (readRepoName(`${owner}/${name}`) === undefined) return false;

  let path = reposFolder;
  if (!(await lstat(path)).isDirectory()) return false;
  for (const part of parts) {
    path = join(path, part);
    if (!(await lstat(path)).isDirectory()) return false;
  }
  return true;
}
