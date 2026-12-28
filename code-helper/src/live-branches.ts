import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBranch, readRepoName } from './inputs.ts';
import { errorKind } from './refusals.ts';
import type { LiveBranch, ReadLiveBranches } from './types.ts';

const FILE_NAME = 'live-branches';
// No branch can have this name.
const NEWEST_SIGN = '*';

export const readLiveBranches: ReadLiveBranches = (credentialsDirectory) => {
  const liveBranches = new Map<string, LiveBranch>();
  const lines = readFile(join(credentialsDirectory, FILE_NAME)).split('\n');
  for (const [index, line] of lines.entries()) {
    const text = line.trim();
    if (text === '' || text.startsWith('#')) continue;

    const [repoText, branchText, ...rest] = text.split(/\s+/);
    const repo = readRepoName(repoText)?.toLowerCase();
    const branch =
      branchText === NEWEST_SIGN ? { isNewest: true as const } : readBranch(branchText);
    // Only where it is: no line of this file goes to the log, since it can name a private repo. A
    // skipped line would give answers about the wrong branch, and nothing would show it.
    if (repo === undefined || branch === undefined || rest.length > 0) {
      throw new Error(`Line ${index + 1} of ${FILE_NAME} is not a repo and its branch`);
    }
    if (liveBranches.has(repo)) {
      throw new Error(`Line ${index + 1} of ${FILE_NAME} names a repo a second time`);
    }
    liveBranches.set(repo, branch);
  }
  return liveBranches;
};

/** A missing file reads as an empty one: the default branch of every repo is live. */
function readFile(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    const kind = errorKind(error);
    if (kind === 'ENOENT') return '';
    throw new Error(`The file ${FILE_NAME} could not be read (${kind})`);
  }
}
