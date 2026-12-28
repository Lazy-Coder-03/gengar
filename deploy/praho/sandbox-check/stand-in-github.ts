// Stands in for GitHub, so the code helper can run with invented logins: its API, whose address
// it prints, and a repo in the given folder that git fetches from.
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { commitToBranch, makeBareRepo } from '../../../code-helper/test/bare-repos.ts';
import { createStandInGithub } from '../../../code-helper/test/stand-in-github.ts';

const NOTES = 'example-owner/notes';
const WEBSITE = 'example-company/website';
// test-on-ci.sh writes these logins into the login files. Any other login is refused.
const REPO_BY_LOGIN = new Map([
  ['Bearer x_personal', NOTES],
  ['Bearer x_work', WEBSITE],
]);

const folder = process.argv[2];
if (folder === undefined) throw new Error('Usage: node stand-in-github.ts <folder>');

const repoFolder = join(folder, `${NOTES}.git`);
mkdirSync(dirname(repoFolder));
await makeBareRepo(repoFolder, [{ path: 'notes.txt', content: 'text of main\n' }]);
const content = 'text of release\n';
const commit = await commitToBranch(repoFolder, 'release', [{ path: 'notes.txt', content }]);

const github = await createStandInGithub();
github.answer('/user/repos', ({ headers }) => {
  const repo = REPO_BY_LOGIN.get(headers.authorization ?? '');
  if (repo === undefined) return { status: 401, body: { message: 'Bad credentials' } };
  return { body: [{ full_name: repo, default_branch: 'main', private: true }] };
});
github.answer(`/repos/${NOTES}/branches/release`, { body: { commit: { sha: commit } } });
github.answer(`/repos/${NOTES}/git/trees/${commit}`, {
  body: { tree: [{ path: 'notes.txt', type: 'blob', size: content.length }] },
});
console.log(github.url);
