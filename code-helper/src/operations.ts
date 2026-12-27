import { readBranch, readRepoName } from './inputs.ts';
import { createLookups } from './lookups.ts';
import { errorKind, refusal } from './refusals.ts';
import type { AnswerOf, Copies, GithubGet, Operation, Operations, Repos } from './types.ts';

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;

/** The ten operations a caller can ask for. */
export function createOperations({
  repos,
  githubGet,
  copies,
}: {
  repos: Repos;
  githubGet: GithubGet;
  copies: Copies;
}): Operations {
  const listRepos: Operation = {
    members: [],
    async run() {
      const listing = await repos.list();
      const states = listing.accounts.map(({ state }) => state);
      const failedStates = states.filter((state) => state !== 'listed');
      const [firstFailed] = failedStates;
      if (firstFailed !== undefined && failedStates.length === states.length) {
        return refusal(firstFailed);
      }
      // The accounts come first, because whoever shortens a long answer cuts its end.
      return {
        ok: true,
        accounts: listing.accounts,
        repos: listing.repos,
      } satisfies AnswerOf<'repos'>;
    },
  };

  const open: Operation = {
    members: ['repo', 'branch'],
    async run(body) {
      const repoName = readRepoName(body.repo);
      const branch = readBranch(body.branch);
      const isBranchRefused = body.branch !== undefined && branch === undefined;
      if (repoName === undefined || isBranchRefused) return refusal('bad_request');
      return copies.open(repoName, branch);
    },
  };

  return { ...createLookups({ repos, githubGet }), repos: listRepos, open };
}

/** A fetch removes old copies too, but there can be none for weeks. */
export function cleanUpDaily(copies: Copies): NodeJS.Timeout {
  return setInterval(() => cleanUp(copies), DAY_MILLISECONDS).unref();
}

/** Nobody waits for it, so an error would end the code helper. The next day tries again. */
async function cleanUp(copies: Copies): Promise<void> {
  try {
    await copies.cleanUp();
  } catch (error) {
    console.error(`The daily clean-up failed (${errorKind(error)})`);
  }
}
