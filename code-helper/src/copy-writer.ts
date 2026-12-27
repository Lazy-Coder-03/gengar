import { once } from 'node:events';
import { mkdir, open, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { runGit, startGit } from './git-runner.ts';
import { readFullCommit } from './inputs.ts';
import { errorKind } from './refusals.ts';
import type { GitCall, LeftOut, WriteCopy } from './types.ts';

// The group of the code helper's user may read a copy, and nothing in one can be run.
const FOLDER_MODE = 0o750;
const FILE_MODE = 0o640;
// `init` and `fetch` print a few lines.
const MESSAGES_BYTES_LIMIT = 1_000_000;
// The list is held in memory. One of 100,000 files with paths of 100 bytes takes 16,000,000.
const LIST_BYTES_LIMIT = 50_000_000;

// Git also knows protocols that run a program, such as `ext`.
const PROTOCOLS = ['https:', 'http:', 'file:'];
const BRANCH_IN_STORE = 'refs/copy/head';
const LIST_ROW = /^(\d{6}) (?:blob|commit) ([0-9a-f]{40}) +(\d+|-)\t(.*)$/s;

type Order = Parameters<WriteCopy>[0];

/** What every call of git for one copy has in common. */
type Store = Pick<GitCall, 'gitFolder' | 'homeFolder' | 'settings' | 'signal'>;

/** `path` is in the form `pathInCopy` gives. */
type ListedFile = { objectId: string; sizeBytes: number; path: string };

type FileList = { files: ListedFile[]; sizeBytes: number; leftOut: LeftOut };

/**
 * Fetches one commit into a store and writes its files from there. It never lets git check the
 * files out: that would make links, and could run a filter or a hook.
 */
export const writeCopy: WriteCopy = async (order) => {
  const { limits } = order;
  const limitNumbers = { limitBytes: limits.bytes, limitFiles: limits.files };
  try {
    const store = await makeStore(order);
    const commit = await fetchBranch(store, order);

    const list = await listFiles(store, commit, order.folder);
    if (list === undefined) return { refusal: 'too_big', ...limitNumbers };
    const { files, sizeBytes, leftOut } = list;
    const fileCount = files.length;
    if (sizeBytes > limits.bytes || fileCount > limits.files) {
      return { refusal: 'too_big', sizeBytes, fileCount, ...limitNumbers };
    }

    await writeFolder(store, order.folder, files);
    return { commit, fileCount, sizeBytes, leftOut };
  } catch (error) {
    // Whatever failed, of git or of the disk, there is no copy and the caller is told only that.
    console.warn(`A copy could not be written (${errorKind(error)})`);
    return { refusal: 'fetch_failed' };
  } finally {
    await removeFolder(order.storeFolder);
  }
};

async function makeStore(order: Order): Promise<Store> {
  const store = {
    gitFolder: join(order.storeFolder, 'store'),
    homeFolder: join(order.storeFolder, 'home'),
    settings: settingsFor(order.url, order.token),
    signal: order.signal,
  };
  await mkdir(store.homeFolder, { recursive: true, mode: 0o700 });
  await runToSuccess(store, 'init', ['--bare', '--template='], 'GIT_INIT_FAILED');
  return store;
}

/** Allows the protocol of the URL alone, and gives the login to the host of the URL alone. */
function settingsFor(url: string, token: string): Record<string, string> {
  const { protocol, origin } = new URL(url);
  if (!PROTOCOLS.includes(protocol)) {
    throw errorWithCode('The code helper fetches nothing over this protocol.', 'PROTOCOL_REFUSED');
  }
  const settings = { [`protocol.${protocol.slice(0, -1)}.allow`]: 'always' };
  if (protocol === 'file:') return settings;

  const login = Buffer.from(`x-access-token:${token}`).toString('base64');
  return { ...settings, [`http.${origin}/.extraHeader`]: `Authorization: Basic ${login}` };
}

/** Gives the commit of the branch. */
async function fetchBranch(store: Store, { url, branch }: Order): Promise<string> {
  const options = ['--depth=1', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head'];
  const branches = `+refs/heads/${branch}:${BRANCH_IN_STORE}`;
  // `--porcelain` prints one row: a sign, the old commit, the new one and the name in the store.
  const args = [...options, '--porcelain', '--', url, branches];
  const printed = await runToSuccess(store, 'fetch', args, 'GIT_FETCH_FAILED');

  const [, , newCommit, name] = printed.toString().trimEnd().split(' ');
  const commit = readFullCommit(newCommit);
  if (commit === undefined || name !== BRANCH_IN_STORE) {
    throw errorWithCode('Git did not name the commit it fetched.', 'GIT_COMMIT_MISSING');
  }
  return commit;
}

async function runToSuccess(
  store: Store,
  subcommand: string,
  args: string[],
  failureCode: string,
): Promise<Buffer> {
  const maximumOutputBytes = subcommand === 'ls-tree' ? LIST_BYTES_LIMIT : MESSAGES_BYTES_LIMIT;
  const result = await runGit({ ...store, subcommand, arguments: args, maximumOutputBytes });
  // What git printed stays out of the error: it can name a path or the URL.
  if (result.exitCode !== 0) throw errorWithCode('Git failed.', failureCode);
  return result.stdout;
}

/** Undefined when the list itself is too long to hold. */
async function listFiles(
  store: Store,
  commit: string,
  folder: string,
): Promise<FileList | undefined> {
  let printed: Buffer;
  try {
    const args = ['-r', '-z', '--long', commit];
    printed = await runToSuccess(store, 'ls-tree', args, 'GIT_LIST_FAILED');
  } catch (error) {
    if (errorKind(error) === 'GIT_OUTPUT_TOO_LARGE') return undefined;
    throw error;
  }

  const list: FileList = { files: [], sizeBytes: 0, leftOut: { links: 0, submodules: 0 } };
  // One character a byte, since a name need not be UTF-8. Each row ends with a NUL.
  const rows = printed.toString('latin1').split('\0').slice(0, -1);
  for (const row of rows) addRow(list, row, folder);
  return list;
}

function addRow(list: FileList, row: string, folder: string): void {
  const [, mode, objectId = '', size, name = ''] = LIST_ROW.exec(row) ?? [];
  if (mode === '120000') {
    list.leftOut.links += 1;
    return;
  }
  if (mode === '160000') {
    list.leftOut.submodules += 1;
    return;
  }

  const isFile = mode === '100644' || mode === '100755';
  const path = pathInCopy(folder, Buffer.from(name, 'latin1'));
  if (!isFile || size === '-' || path === undefined) {
    throw errorWithCode('The repo holds an entry that is not written.', 'ENTRY_REFUSED');
  }
  const sizeBytes = Number(size);
  list.files.push({ objectId, sizeBytes, path });
  list.sizeBytes += sizeBytes;
}

/**
 * The whole path of a file of the repo, with one character for each byte, or undefined when no file
 * may be written there. `folder` is an absolute path without parts such as `..`.
 */
export function pathInCopy(folder: string, name: Buffer): string | undefined {
  const root = Buffer.from(folder).toString('latin1');
  const relativePath = name.toString('latin1');
  if (relativePath.includes('\0')) return undefined;
  if (relativePath.split('/').some(isRefusedPart)) return undefined;

  const path = `${root}/${relativePath}`;
  return resolve(root, relativePath) === path ? path : undefined;
}

/** A program that finds a `.git` in a copy would take the settings in it for the user's own. */
function isRefusedPart(part: string): boolean {
  return ['', '.', '..', '.git'].includes(part.toLowerCase());
}

/** Makes the folder with every file in it, or leaves none. */
async function writeFolder(store: Store, folder: string, files: ListedFile[]): Promise<void> {
  const firstMade = await mkdir(folder, { recursive: true, mode: FOLDER_MODE });
  // Somebody else's folder, so it is not removed either.
  if (firstMade === undefined) throw errorWithCode('The folder is there already.', 'FOLDER_EXISTS');

  try {
    await writeFiles(store, folder, files);
  } catch (error) {
    await removeFolder(folder);
    throw error;
  }
}

async function writeFiles(store: Store, folder: string, files: ListedFile[]): Promise<void> {
  const git = startGit({ ...store, subcommand: 'cat-file', arguments: ['--batch'] });
  const closed = once(git, 'close');
  // Git did not start and can lack its pipes. This throws the error that says why.
  if (git.pid === undefined) await closed;

  // Git ended before it read every id. Its output then ends early too, and that fails the copy.
  git.stdin.on('error', () => {});
  git.stdin.end(files.map((file) => `${file.objectId}\n`).join(''));
  git.stderr.resume();

  try {
    const output = createOutputReader(git.stdout);
    const root = Buffer.from(folder).toString('latin1');
    const madeFolders = new Set<string>();
    for (const file of files) {
      await output.expectText(`${file.objectId} blob ${file.sizeBytes}\n`);
      await makeFoldersOf(file.path, root, madeFolders);
      await writeFile(file.path, output.take(file.sizeBytes));
      await output.expectText('\n');
    }
    await output.expectEnd();
  } finally {
    // After a failure git still has output to give. Without a reader it ends.
    git.stdout.destroy();
    await closed;
  }

  const [exitCode] = await closed;
  if (exitCode !== 0) throw errorWithCode('Git failed.', 'GIT_CONTENT_FAILED');
  // An abort can cut the output of a git that has exited well.
  store.signal.throwIfAborted();
}

/** Makes the folders between `root` and the file. One that is there but not in `madeFolders` fails. */
async function makeFoldersOf(path: string, root: string, madeFolders: Set<string>): Promise<void> {
  const names = path.slice(root.length + 1).split('/');
  let folder = root;
  for (const name of names.slice(0, -1)) {
    folder = `${folder}/${name}`;
    if (madeFolders.has(folder)) continue;
    await mkdir(Buffer.from(folder, 'latin1'), { mode: FOLDER_MODE });
    madeFolders.add(folder);
  }
}

async function writeFile(path: string, content: AsyncIterable<Buffer>): Promise<void> {
  // `wx` makes a new file or fails: it follows no link and writes over nothing.
  const file = await open(Buffer.from(path, 'latin1'), 'wx', FILE_MODE);
  try {
    await file.writeFile(content);
  } finally {
    await file.close();
  }
}

/** Reads what git prints from its start to its end, and holds one piece of it at a time. */
function createOutputReader(output: AsyncIterable<Buffer>) {
  const pieces = output[Symbol.asyncIterator]();
  let unread: Buffer = Buffer.alloc(0);

  async function* take(byteCount: number): AsyncGenerator<Buffer> {
    let missingBytes = byteCount;
    while (missingBytes > 0) {
      if (unread.length === 0) {
        const next = await pieces.next();
        if (next.done) throw brokenContent();
        unread = next.value;
      }
      const piece = unread.subarray(0, missingBytes);
      unread = unread.subarray(piece.length);
      missingBytes -= piece.length;
      yield piece;
    }
  }

  async function expectText(text: string): Promise<void> {
    const found: Buffer[] = [];
    for await (const piece of take(text.length)) found.push(piece);
    if (Buffer.concat(found).toString('latin1') !== text) throw brokenContent();
  }

  async function expectEnd(): Promise<void> {
    if (unread.length > 0 || !(await pieces.next()).done) throw brokenContent();
  }

  return { take, expectText, expectEnd };
}

/** Git gave other contents than it listed, or not all of them. */
function brokenContent(): Error {
  return errorWithCode('Git did not print the contents it listed.', 'GIT_CONTENT_BROKEN');
}

/** A folder that stays is only logged: what the caller asked for is settled by then. */
async function removeFolder(folder: string): Promise<void> {
  try {
    await rm(folder, { recursive: true, force: true });
  } catch (error) {
    console.warn(`A folder of a copy could not be removed (${errorKind(error)})`);
  }
}

function errorWithCode(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}
