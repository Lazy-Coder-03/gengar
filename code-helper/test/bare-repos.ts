import { execFile, execFileSync } from 'node:child_process';
import { closeSync, constants, openSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

type EntryContent =
  | { content: string | Buffer; isExecutable?: boolean }
  | { linkTo: string }
  | { submoduleCommit: string };

/** A part `.git` or `..` in `path` is written as it is. A Buffer can hold a name that is not UTF-8. */
export type RepoEntry = EntryContent & { path: string | Buffer };

// Fixed names and dates, so the same entries always give the same commit.
const ENVIRONMENT = {
  PATH: '/usr/bin:/bin',
  LC_ALL: 'C',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Test Author',
  GIT_AUTHOR_EMAIL: 'author@example.com',
  GIT_AUTHOR_DATE: '2026-01-02T03:04:05Z',
  GIT_COMMITTER_NAME: 'Test Author',
  GIT_COMMITTER_EMAIL: 'author@example.com',
  GIT_COMMITTER_DATE: '2026-01-02T03:04:05Z',
};

/** Makes a bare repo at `folder` with `entries` on the branch `main`, and gives the commit. */
export async function makeBareRepo(folder: string, entries: RepoEntry[]): Promise<string> {
  await git(folder, ['init', '--bare', '--quiet', '--template=', '--initial-branch=main']);
  return commitToBranch(folder, 'main', entries);
}

/** Points `branch` at a new commit that holds `entries` and nothing else, and gives the commit. */
export async function commitToBranch(
  folder: string,
  branch: string,
  entries: RepoEntry[],
): Promise<string> {
  const tree = await writeTree(folder, entries.map(withBytePath));
  const commit = await git(folder, ['commit-tree', tree, '-m', 'A commit of the tests']);
  await git(folder, ['update-ref', `refs/heads/${branch}`, commit]);
  return commit;
}

/** Makes a repo that a fetch waits on until the fetch is ended or `releaseHangingRepo` runs. */
export async function makeHangingRepo(folder: string): Promise<void> {
  await makeBareRepo(folder, [{ path: 'file.txt', content: 'never fetched\n' }]);
  // Git reads this file first. To open a pipe for reading waits for a writer, and none comes.
  execFileSync('mkfifo', [packedRefs(folder)], { env: ENVIRONMENT });
}

/** Lets each git that waits on the repo go on to its own end, without a signal. */
export function releaseHangingRepo(folder: string): void {
  // Open for both ways, a pipe never waits. The close gives the end of the file to each reader.
  const pipe = openSync(packedRefs(folder), constants.O_RDWR);
  unlinkSync(packedRefs(folder));
  closeSync(pipe);
}

function packedRefs(folder: string): string {
  return join(folder, 'packed-refs');
}

type BytePathEntry = EntryContent & { path: string };

// One character a byte, so a name that is not UTF-8 can be split and joined as text.
function withBytePath(entry: RepoEntry): BytePathEntry {
  return { ...entry, path: Buffer.from(entry.path).toString('latin1') };
}

async function writeTree(folder: string, entries: BytePathEntry[]): Promise<string> {
  const rows: string[] = [];
  const entriesOfFolders = new Map<string, BytePathEntry[]>();

  for (const entry of entries) {
    const slash = entry.path.indexOf('/');
    if (slash === -1) {
      rows.push(await treeRow(folder, entry));
      continue;
    }
    const name = entry.path.slice(0, slash);
    const inFolder = entriesOfFolders.get(name) ?? [];
    inFolder.push({ ...entry, path: entry.path.slice(slash + 1) });
    entriesOfFolders.set(name, inFolder);
  }

  for (const [name, inFolder] of entriesOfFolders) {
    rows.push(`040000 tree ${await writeTree(folder, inFolder)}\t${name}\0`);
  }
  return git(folder, ['mktree', '-z'], Buffer.from(rows.join(''), 'latin1'));
}

async function treeRow(folder: string, entry: BytePathEntry): Promise<string> {
  if ('submoduleCommit' in entry) return `160000 commit ${entry.submoduleCommit}\t${entry.path}\0`;
  if ('linkTo' in entry) {
    return `120000 blob ${await writeBlob(folder, entry.linkTo)}\t${entry.path}\0`;
  }
  const mode = entry.isExecutable ? '100755' : '100644';
  return `${mode} blob ${await writeBlob(folder, entry.content)}\t${entry.path}\0`;
}

function writeBlob(folder: string, content: string | Buffer): Promise<string> {
  return git(folder, ['hash-object', '-w', '--stdin'], content);
}

/** Runs git on the repo at `folder` and gives what it printed. */
function git(folder: string, args: string[], input?: string | Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      [`--git-dir=${folder}`, ...args],
      { env: ENVIRONMENT },
      (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
    );
    // A git that fails early leaves the rest of the input unread.
    child.stdin?.on('error', reject);
    child.stdin?.end(input);
  });
}
