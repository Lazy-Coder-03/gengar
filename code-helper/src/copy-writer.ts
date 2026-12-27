import { once } from 'node:events';
import { mkdir, open, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { runGit, startGit } from './git-runner.ts';
import { readFullCommit } from './inputs.ts';
import { errorKind } from './refusals.ts';
import type { CopyLimits, GitCall, LeftOut, TooBigNumbers, WriteCopy } from './types.ts';

// The group of the code helper's user may read a copy, and nothing in one can be run.
const FOLDER_MODE = 0o750;
const FILE_MODE = 0o640;
// `init` and `fetch` print a few lines.
const MESSAGES_BYTES_LIMIT = 1_000_000;
// The list is held in memory. One of 100,000 files with paths of 100 bytes takes 16,000,000.
const LIST_BYTES_LIMIT = 50_000_000;
// Linux takes no path of more than 4,096 bytes. A repo can nest its folders without end.
const ROW_LENGTH_LIMIT = 5_000;

// Git also knows protocols that run a program, such as `ext`.
const PROTOCOLS = ['https:', 'http:', 'file:'];
const BRANCH_IN_STORE = 'refs/copy/head';
const LIST_ROW = /^(\d{6}) (?:blob|tree|commit) ([0-9a-f]{40}) +(\d+|-)\t(.*)$/s;

type Order = Parameters<WriteCopy>[0];

/** What every call of git for one copy has in common. */
type Store = Pick<GitCall, 'gitFolder' | 'homeFolder' | 'settings' | 'signal'>;

/** `path` is in the form `pathInCopy` gives. */
type ListedEntry =
  | { kind: 'folder'; path: string }
  | { kind: 'file'; path: string; objectId: string; sizeBytes: number };

/** A folder stands before what is in it. */
type RepoList = { entries: ListedEntry[]; fileCount: number; sizeBytes: number; leftOut: LeftOut };

type StartedGit = { child: ReturnType<typeof startGit>; closed: Promise<unknown[]> };

/**
 * Fetches one commit into a store and writes its files from there. It never lets git check the
 * files out: that would make links, and could run a filter or a hook.
 */
export const writeCopy: WriteCopy = async (order) => {
  try {
    const store = await makeStore(order);
    const commit = await fetchBranch(store, order);
    const list = await listRepo(store, commit, order);
    if ('refusal' in list) return list;

    const { entries, fileCount, sizeBytes, leftOut } = list;
    await writeFolder(store, order.folder, entries);
    const folderCount = entries.length - fileCount;
    return { commit, fileCount, folderCount, sizeBytes, leftOut };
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
  const maximumOutputBytes = MESSAGES_BYTES_LIMIT;
  const result = await runGit({ ...store, subcommand, arguments: args, maximumOutputBytes });
  // What git printed stays out of the error: it can name a path or the URL.
  if (result.exitCode !== 0) throw errorWithCode('Git failed.', failureCode);
  return result.stdout;
}

/** Lists the commit, and ends git as soon as a limit is passed: a small repo can list without end. */
async function listRepo(
  store: Store,
  commit: string,
  { folder, limits }: Order,
): Promise<RepoList | ({ refusal: 'too_big' } & TooBigNumbers)> {
  const list: RepoList = {
    entries: [],
    fileCount: 0,
    sizeBytes: 0,
    leftOut: { links: 0, submodules: 0 },
  };
  // `-t` lists the folders too, also those that hold nothing.
  const git = await startReading(store, 'ls-tree', ['-r', '-t', '-z', '--long', commit], '');
  let listBytes = 0;
  let unfinishedRow = '';
  try {
    for await (const piece of git.child.stdout) {
      // One character a byte, since a name need not be UTF-8. Each row ends with a NUL.
      const rows = (unfinishedRow + piece.toString('latin1')).split('\0');
      unfinishedRow = rows.pop() ?? '';
      for (const row of rows) {
        addRow(list, row, folder);
        if (isOverLimit(list, limits)) return tooBig(list, limits);
      }
      if (unfinishedRow.length > ROW_LENGTH_LIMIT) throw brokenList();
      listBytes += piece.length;
      if (listBytes > LIST_BYTES_LIMIT) return tooBig(list, limits);
    }
  } finally {
    await stopReading(git);
  }
  await expectSuccess(git, store.signal);
  if (unfinishedRow !== '') throw brokenList();
  return list;
}

function isOverLimit(list: RepoList, limits: CopyLimits): boolean {
  return list.sizeBytes > limits.bytes || entryCount(list) > limits.files;
}

/** A folder takes room on the disk as a file does, and each row of the list takes time. */
function entryCount({ entries, leftOut }: RepoList): number {
  return entries.length + leftOut.links + leftOut.submodules;
}

function tooBig(list: RepoList, limits: CopyLimits): { refusal: 'too_big' } & TooBigNumbers {
  return {
    refusal: 'too_big',
    sizeBytes: list.sizeBytes,
    limitBytes: limits.bytes,
    fileCount: entryCount(list),
    limitFiles: limits.files,
  };
}

function addRow(list: RepoList, row: string, folder: string): void {
  const [, mode, objectId = '', size, name = ''] = LIST_ROW.exec(row) ?? [];
  if (mode === '120000') {
    list.leftOut.links += 1;
    return;
  }
  if (mode === '160000') {
    list.leftOut.submodules += 1;
    return;
  }

  const path = pathInCopy(folder, Buffer.from(name, 'latin1'));
  if (path === undefined) throw brokenList();
  if (mode === '040000') {
    list.entries.push({ kind: 'folder', path });
    return;
  }

  const isFile = mode === '100644' || mode === '100755';
  if (!isFile || size === '-') throw brokenList();
  const sizeBytes = Number(size);
  list.entries.push({ kind: 'file', path, objectId, sizeBytes });
  list.fileCount += 1;
  list.sizeBytes += sizeBytes;
}

/**
 * The whole path of a file or folder of the repo, with one character for each byte, or undefined when
 * nothing may be written there. `folder` is an absolute path without parts such as `..`.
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

/** Makes the folder with every entry in it, or leaves none. */
async function writeFolder(store: Store, folder: string, entries: ListedEntry[]): Promise<void> {
  const firstMade = await mkdir(folder, { recursive: true, mode: FOLDER_MODE });
  // Somebody else's folder, so it is not removed either.
  if (firstMade === undefined) throw errorWithCode('The folder is there already.', 'FOLDER_EXISTS');

  try {
    await writeEntries(store, entries);
  } catch (error) {
    await removeFolder(folder);
    throw error;
  }
}

async function writeEntries(store: Store, entries: ListedEntry[]): Promise<void> {
  // All folders come first: nobody reads what git prints while a folder is made.
  for (const folder of entries.filter((entry) => entry.kind === 'folder')) {
    store.signal.throwIfAborted();
    await mkdir(Buffer.from(folder.path, 'latin1'), { mode: FOLDER_MODE });
  }

  const files = entries.filter((entry) => entry.kind === 'file');
  const objectIds = files.map((file) => `${file.objectId}\n`).join('');
  const git = await startReading(store, 'cat-file', ['--batch'], objectIds);
  try {
    const output = createOutputReader(git.child.stdout);
    for (const file of files) {
      // The abort ends git, but what git printed before can hold many small files.
      store.signal.throwIfAborted();
      await output.expectText(`${file.objectId} blob ${file.sizeBytes}\n`);
      await writeFile(file.path, output.take(file.sizeBytes));
      await output.expectText('\n');
    }
    await output.expectEnd();
  } finally {
    await stopReading(git);
  }
  await expectSuccess(git, store.signal);
}

/** Starts git with `input`. The caller reads its output at once, since git's exit drops the unread. */
async function startReading(
  store: Store,
  subcommand: string,
  args: string[],
  input: string,
): Promise<StartedGit> {
  const child = startGit({ ...store, subcommand, arguments: args });
  const closed = once(child, 'close');
  // Git did not start and can lack its pipes. This throws the error that says why.
  if (child.pid === undefined) await closed;

  // Git ended before it read all of the input. Its output then ends early, and that is noticed.
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  child.stderr.resume();
  return { child, closed };
}

/** Waits for the end of git. A git that still has output to give ends for want of a reader. */
async function stopReading({ child, closed }: StartedGit): Promise<void> {
  child.stdout.destroy();
  await closed;
}

/** Output that was read to its end is whole only after this. */
async function expectSuccess({ closed }: StartedGit, signal: AbortSignal): Promise<void> {
  const [exitCode] = await closed;
  if (exitCode !== 0) throw errorWithCode('Git failed.', 'GIT_READ_FAILED');
  // An abort can cut the output of a git that has exited well.
  signal.throwIfAborted();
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

/** Git listed what no copy can hold, or not in the form that is read here. */
function brokenList(): Error {
  return errorWithCode('Git did not print a list that can be written.', 'GIT_LIST_BROKEN');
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
