import { chmodSync, statSync } from 'node:fs';
import { createCopies } from './copies.ts';
import { createCopyStore } from './copy-store.ts';
import { writeCopy } from './copy-writer.ts';
import { createGithubGet } from './github.ts';
import { readLiveBranches } from './live-branches.ts';
import { readLogins } from './logins.ts';
import { cleanUpDaily, createOperations } from './operations.ts';
import { createRepos } from './repos.ts';
import { createRequestServer } from './requests.ts';
import {
  apiUrlFrom,
  folderFrom,
  gitUrlFrom,
  listenPathFrom,
  refuseFoldersThatOverlap,
} from './settings.ts';

const LIMITS = {
  // One repo alone cannot push all others out of the room for all copies.
  bytes: 1_000_000_000,
  // The most GitHub lists of a repo.
  files: 100_000,
  allBytes: 5_000_000_000,
};
// The owner and the group may ask, and nobody else.
const SOCKET_MODE = 0o660;
// Writing to a socket is connecting to it. The group may not until the start is done, and others have
// no right at any time.
const RIGHTS_REFUSED_AT_FIRST = 0o027;
// A request to GitHub can go on for 20 seconds, and after a stop nobody waits for its answer.
const STOP_LIMIT_MILLISECONDS = 2_000;

// Nobody but the owner can write to what is made here, so until its mode is set nobody else can
// connect to the socket.
process.umask(RIGHTS_REFUSED_AT_FIRST);

const environment = process.env;
const listenPath = listenPathFrom(environment.GENGAR_CODE_LISTEN_PATH);
const folderOf = (name: Parameters<typeof folderFrom>[0]) => folderFrom(name, environment[name]);
const credentialsDirectory = folderOf('CREDENTIALS_DIRECTORY');
const stateDirectory = folderOf('GENGAR_CODE_STATE_DIRECTORY');
const copiesDirectory = folderOf('GENGAR_CODE_COPIES_DIRECTORY');
refuseFoldersThatOverlap(listenPath, {
  CREDENTIALS_DIRECTORY: credentialsDirectory,
  GENGAR_CODE_STATE_DIRECTORY: stateDirectory,
  GENGAR_CODE_COPIES_DIRECTORY: copiesDirectory,
});
const gitUrl = gitUrlFrom(environment.GENGAR_CODE_GIT_URL);
const githubGet = createGithubGet({ apiUrl: apiUrlFrom(environment.GENGAR_CODE_API_URL) });

const now = () => new Date();
const repos = createRepos({
  logins: readLogins(credentialsDirectory),
  liveBranches: readLiveBranches(credentialsDirectory),
  githubGet,
  now,
  log: (line) => console.warn(line),
});
const store = createCopyStore({ stateDirectory, copiesDirectory, now });
const copies = createCopies({ repos, githubGet, writeCopy, store, now, gitUrl, limits: LIMITS });
const server = createRequestServer(createOperations({ repos, githubGet, copies }));

function stop(): void {
  // Ends a running git, which would go on without this process.
  copies.stop();
  server.close();
  // One caller that does not read its answer would keep the server open.
  server.closeAllConnections();
  setTimeout(() => {
    console.warn('The code helper stopped before its last work had ended');
    process.exit();
  }, STOP_LIMIT_MILLISECONDS).unref();
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, stop);

// Listening comes first: it fails when another helper runs, whose copies must stay. All of the
// callback runs before the first request is read.
server.listen(listenPath, () => {
  if ((statSync(listenPath).mode & RIGHTS_REFUSED_AT_FIRST) !== 0) {
    throw new Error('The socket was made with too many rights for its group or for others');
  }
  chmodSync(listenPath, SOCKET_MODE);
  store.emptyAtStart();
  cleanUpDaily(copies);
  console.log('code helper listening');
});
