import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { once } from 'node:events';
import { errorKind } from './refusals.ts';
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
  // Git did not start and can lack its pipes. This throws the error that says why.
  if (child.pid === undefined) await once(child, 'close');
  child.stdin.end();

  let outputBytes = 0;
  function keepIn(chunks: Buffer[]) {
    return (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > maximumOutputBytes) return stopWaitingForGit(child);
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
 * Starts git for a caller that reads its output as a stream.
 *
 * The caller listens for the `error` of the child before it touches the pipes: a child without a
 * `pid` did not start and can lack them. When it writes to stdin, it handles the `error` of that too.
 *
 * The caller starts to read at once, since output that nobody reads is dropped when git exits. The
 * output is whole only when the stream came to its `end`, the exit code is 0 and the signal is not
 * aborted: an abort after git has exited cuts the output, and the exit code is 0 all the same.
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

  const stopWaiting = () => stopWaitingForGit(child);
  call.signal.addEventListener('abort', stopWaiting);
  child.once('close', () => call.signal.removeEventListener('abort', stopWaiting));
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

/** Brings the child to its `close`: by ending git or, when git has exited, by closing its output. */
function stopWaitingForGit(child: ChildProcessWithoutNullStreams): void {
  // Git did not start, so there is nothing to end, and its pipes can be missing.
  if (child.pid === undefined) return;

  const hasExited = child.exitCode !== null || child.signalCode !== null;
  if (!hasExited) {
    endGroup(child.pid);
    return;
  }

  // Its number can belong to a stranger by now, so no signal is sent. A process that git left
  // behind can still hold the output open, and without this the wait for `close` has no end.
  child.stdout.destroy();
  child.stderr.destroy();
}

function endGroup(groupId: number): void {
  // Minus 0 or minus 1 would also signal processes that are not git's.
  if (!Number.isInteger(groupId) || groupId <= 1) return;
  try {
    process.kill(-groupId, 'SIGKILL');
  } catch (error) {
    // The whole group has ended, and the child's `exit` event is still to come.
    if (errorKind(error) !== 'ESRCH') throw error;
  }
}

function errorWithCode(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}
