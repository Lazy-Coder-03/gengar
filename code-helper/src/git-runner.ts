import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { once } from 'node:events';
import type { GitCall, RunGit } from './types.ts';

const SUBCOMMANDS = ['init', 'fetch', 'ls-tree', 'cat-file'];

// A repo on GitHub is somebody else's data. These keep git from running a program, following a
// redirect with the login, asking for another login or taking objects it finds broken.
const FIXED_SETTINGS = {
  'core.hooksPath': '/dev/null',
  // The caller allows the one protocol of its URL.
  'protocol.allow': 'never',
  'http.followRedirects': 'false',
  'credential.helper': '',
  'fetch.fsckObjects': 'true',
  // No clean-up goes on in the background after git has exited.
  'gc.auto': '0',
  // Each thread takes memory of its own.
  'pack.threads': '1',
};

/**
 * Runs git to its end and gives what it printed, also when git failed. Throws when git was ended:
 * the signal's reason, `GIT_OUTPUT_TOO_LARGE` when stdout and stderr together pass the maximum, or
 * `GIT_ENDED` when something else ended it.
 */
export const runGit: RunGit = async ({ maximumOutputBytes, ...call }) => {
  const child = startGit(call);
  child.stdin.end();

  let outputBytes = 0;
  function keepIn(chunks: Buffer[]) {
    return (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > maximumOutputBytes) return endGroup(child);
      chunks.push(chunk);
    };
  }
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on('data', keepIn(stdout));
  child.stderr.on('data', keepIn(stderr));

  // Unlike `exit`, `close` waits for every process that holds the output open.
  const [exitCode] = await once(child, 'close');

  call.signal.throwIfAborted();
  if (outputBytes > maximumOutputBytes) {
    throw errorWithCode('Git gave more output than allowed.', 'GIT_OUTPUT_TOO_LARGE');
  }
  if (exitCode === null) throw errorWithCode('Git was ended by a signal.', 'GIT_ENDED');

  return {
    exitCode,
    stdout: Buffer.concat(stdout),
    stderr: Buffer.concat(stderr).toString(),
  };
};

/**
 * Starts git for a caller that reads its output as a stream. The caller handles the `error` of the
 * child and, when it writes to it, of its stdin. The output is whole only when the exit code is 0:
 * a git that is ended has none.
 */
export function startGit(
  call: Omit<GitCall, 'maximumOutputBytes'>,
): ChildProcessWithoutNullStreams {
  if (!SUBCOMMANDS.includes(call.subcommand)) {
    throw new Error('The code helper does not run this git subcommand.');
  }
  call.signal.throwIfAborted();

  const child = spawn('git', [`--git-dir=${call.gitFolder}`, call.subcommand, ...call.arguments], {
    cwd: call.homeFolder,
    env: gitEnvironment(call.homeFolder, call.settings),
    // Git starts more processes. In a group of their own, one signal ends them all.
    detached: true,
  });

  const endThisGroup = () => endGroup(child);
  call.signal.addEventListener('abort', endThisGroup);
  child.once('close', () => call.signal.removeEventListener('abort', endThisGroup));
  return child;
}

/** The whole environment of git: nothing of this process's own is passed on. */
function gitEnvironment(homeFolder: string, settings: Record<string, string>) {
  const environment: Record<string, string> = {
    PATH: '/usr/bin:/bin',
    HOME: homeFolder,
    LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
  };

  // Settings go here and not into the arguments, which every user of the machine can read.
  const pairs = [...Object.entries(FIXED_SETTINGS), ...Object.entries(settings)];
  environment.GIT_CONFIG_COUNT = String(pairs.length);
  for (const [index, [name, value]] of pairs.entries()) {
    environment[`GIT_CONFIG_KEY_${index}`] = name;
    environment[`GIT_CONFIG_VALUE_${index}`] = value;
  }
  return environment;
}

function endGroup(child: ChildProcessWithoutNullStreams): void {
  const hasExited = child.exitCode !== null || child.signalCode !== null;
  if (hasExited) {
    // Its number can belong to a stranger by now, so no signal is sent. A process that git left
    // behind can still hold the output open, and without this the wait for `close` has no end.
    child.stdout.destroy();
    child.stderr.destroy();
    return;
  }

  const groupId = child.pid;
  // Git did not start. Minus 0 or minus 1 would also signal processes that are not git's.
  if (groupId === undefined || !Number.isInteger(groupId) || groupId <= 1) return;
  process.kill(-groupId, 'SIGKILL');
}

function errorWithCode(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}
