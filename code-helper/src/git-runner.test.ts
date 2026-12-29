import { type ChildProcess, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  commitToBranch,
  makeBareRepo,
  makeHangingRepo,
  type RepoEntry,
  releaseHangingRepo,
} from '../test/bare-repos.ts';
import { runGit, startGit } from './git-runner.ts';
import { errorKind } from './refusals.ts';
import type { GitCall } from './types.ts';

// The real functions run; the spy only tells whether a process was started.
vi.mock('node:child_process', { spy: true });

const FIXED_SETTINGS = [
  ['core.hooksPath', '/dev/null'],
  ['protocol.allow', 'never'],
  ['http.followRedirects', 'false'],
  ['credential.helper', ''],
  ['fetch.fsckObjects', 'true'],
  ['gc.auto', '0'],
  ['pack.threads', '1'],
];
const FILE_ALLOWED = { 'protocol.file.allow': 'always' };
const WAIT = { timeout: 5_000, interval: 20 };

let folder: string;
let origin: string;
let store: string;
let home: string;
let controller: AbortController;
let isHanging: boolean;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'git-runner-'));
  origin = join(folder, 'origin');
  store = join(folder, 'store');
  home = join(folder, 'home');
  mkdirSync(home);
  controller = new AbortController();
  isHanging = false;
  vi.mocked(spawn).mockClear();
});

// Also after a failed test no git is left: the abort ends what the runner can end, and the release
// lets a git that the runner failed to end come to its own end.
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  controller.abort();
  if (isHanging) releaseHangingRepo(origin);
  try {
    await waitUntilNoGitRuns();
  } finally {
    rmSync(folder, { recursive: true });
  }
});

function call(subcommand: string, args: string[], changes: Partial<GitCall> = {}): GitCall {
  return {
    subcommand,
    arguments: args,
    gitFolder: store,
    homeFolder: home,
    settings: {},
    signal: controller.signal,
    maximumOutputBytes: 100_000,
    ...changes,
  };
}

function initCall(changes: Partial<GitCall> = {}): GitCall {
  return call('init', ['--bare', '--quiet', '--template='], changes);
}

function fetchCall(branch: string, options: string[] = [], changes: Partial<GitCall> = {}) {
  const from = pathToFileURL(origin).href;
  const branches = `+refs/heads/${branch}:refs/copy/head`;
  const args = ['--depth=1', '--no-tags', ...options, '--', from, branches];
  return call('fetch', args, { settings: FILE_ALLOWED, ...changes });
}

async function makeHangingOrigin(): Promise<void> {
  await makeHangingRepo(origin);
  isHanging = true;
}

/** The running processes that have the test's own home folder: git and all that git started. */
function gitProcesses(): number[] {
  const pids = readdirSync('/proc').filter((name) => /^\d+$/.test(name));
  return pids.filter((pid) => environmentOf(pid).includes(`HOME=${home}`)).map(Number);
}

function environmentOf(pid: number | string | undefined): string[] {
  try {
    return readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').filter(Boolean);
  } catch (error) {
    // The process ended in the meantime, or belongs to another user.
    if (['ENOENT', 'ESRCH', 'EACCES', 'EPERM'].includes(errorKind(error))) return [];
    throw error;
  }
}

/** The next start gives this child and starts nothing. Without a `pid` it stands for a failed start. */
function nextStartGives(pid: number | undefined, exitCode: number | null = null): ChildProcess {
  const child = Object.assign(new EventEmitter(), { pid, exitCode, signalCode: null });
  vi.mocked(spawn).mockReturnValueOnce(child as ChildProcess);
  return child as ChildProcess;
}

async function waitUntilNoGitRuns(): Promise<void> {
  await vi.waitFor(() => expect(gitProcesses()).toEqual([]), WAIT);
}

/** Waits until git has started the processes that wait on the hanging repo. */
async function waitUntilGitHangs(): Promise<void> {
  await vi.waitFor(() => {
    const names = gitProcesses().map((pid) => readFileSync(`/proc/${pid}/cmdline`, 'utf8'));
    expect(names.some((name) => name.startsWith('git-upload-pack'))).toBe(true);
  }, WAIT);
}

test.each([
  '',
  'push',
  'clone',
  'config',
  'Fetch',
  'fetch ',
  '--exec-path=/tmp',
  '-c',
  'constructor',
])('the subcommand %j is refused before any process starts', async (subcommand) => {
  const refused = 'The code helper does not run this git subcommand.';

  await expect(runGit(call(subcommand, []))).rejects.toThrow(refused);
  expect(() => startGit(call(subcommand, []))).toThrow(refused);
  expect(spawn).not.toHaveBeenCalled();
});

test('the four subcommands run, and each gives its exit code and output', async () => {
  const commit = await makeBareRepo(origin, [{ path: 'a.txt', content: 'hello\n' }]);

  expect(await runGit(initCall())).toEqual({ exitCode: 0, stdout: Buffer.alloc(0), stderr: '' });
  expect((await runGit(fetchCall('main'))).exitCode).toBe(0);
  const list = await runGit(call('ls-tree', ['--name-only', commit]));
  expect(list).toEqual({ exitCode: 0, stdout: Buffer.from('a.txt\n'), stderr: '' });
  const file = await runGit(call('cat-file', ['blob', `${commit}:a.txt`]));
  expect(file.stdout.toString()).toBe('hello\n');
});

test('a git that fails gives its exit code and what it says', async () => {
  await runGit(initCall());

  const result = await runGit(call('ls-tree', ['no-such-branch']));

  expect(result.exitCode).toBe(128);
  expect(result.stderr).toContain('Not a valid object name');
});

test('a git that reads its input finds it at its end', async () => {
  await runGit(initCall());

  const result = await runGit(call('cat-file', ['--batch']));

  expect(result).toEqual({ exitCode: 0, stdout: Buffer.alloc(0), stderr: '' });
});

test('a program that cannot start is an error', async () => {
  const missing = join(folder, 'missing');

  await expect(runGit(initCall({ homeFolder: missing }))).rejects.toMatchObject({ code: 'ENOENT' });
});

test('a git that cannot start for want of file descriptors is an error', async () => {
  // Such a child has no pipes, and its error comes a moment later.
  const child = nextStartGives(undefined);
  const shortage = Object.assign(new Error('spawn git EMFILE'), { code: 'EMFILE' });
  process.nextTick(() => child.emit('error', shortage));

  await expect(runGit(initCall())).rejects.toBe(shortage);
});

test('environment: git gets the fixed variables, the fixed settings and those of the caller', async () => {
  await runGit(initCall());
  const programs = join(folder, 'programs');
  mkdirSync(programs);
  writeFileSync(join(programs, 'git'), '#!/bin/sh\nexit 3\n', { mode: 0o755 });
  vi.stubEnv('PATH', programs);
  vi.stubEnv('HOME', programs);
  vi.stubEnv('GIT_TRACE', join(folder, 'trace'));
  vi.stubEnv('GIT_DIR', programs);
  vi.stubEnv('GIT_SSH_COMMAND', 'false');
  const header = 'Authorization: Basic not-a-real-login-1';
  const settings = { 'http.https://github.com/.extraHeader': header, ...FILE_ALLOWED };

  const child = startGit(call('cat-file', ['--batch'], { settings }));
  // A process that has just started can still show an empty environment. One that answers has its own.
  child.stdin.write('nothing\n');
  expect(String(await once(child.stdout, 'data'))).toBe('nothing missing\n');

  const pairs = [...FIXED_SETTINGS, ...Object.entries(settings)];
  const expected = [
    'PATH=/usr/bin:/bin',
    `HOME=${home}`,
    'LC_ALL=C',
    'GIT_CONFIG_NOSYSTEM=1',
    'GIT_CONFIG_GLOBAL=/dev/null',
    'GIT_ATTR_NOSYSTEM=1',
    'GIT_TERMINAL_PROMPT=0',
    `GIT_CONFIG_COUNT=${pairs.length}`,
    ...pairs.map(([name], index) => `GIT_CONFIG_KEY_${index}=${name}`),
    ...pairs.map(([, value], index) => `GIT_CONFIG_VALUE_${index}=${value}`),
  ];
  expect(environmentOf(child.pid).sort()).toEqual(expected.sort());
  expect(readFileSync(`/proc/${child.pid}/cmdline`, 'utf8').split('\0')).toEqual([
    'git',
    `--git-dir=${store}`,
    'cat-file',
    '--batch',
    '',
  ]);
  expect(readlinkSync(`/proc/${child.pid}/exe`)).toBe(realpathSync('/usr/bin/git'));
  expect(readdirSync(folder)).not.toContain('trace');
});

test('environment: a protocol is refused until a setting of the caller allows it', async () => {
  await makeBareRepo(origin, [{ path: 'a.txt', content: 'hello\n' }]);
  await runGit(initCall());

  const refused = await runGit(fetchCall('main', [], { settings: {} }));

  expect(refused.exitCode).toBe(128);
  expect(refused.stderr).toContain("transport 'file' not allowed");
});

test('a started git reads what the caller writes and its output is a stream', async () => {
  const content = Buffer.alloc(3_000_000, 'big');
  const commit = await makeBareRepo(origin, [{ path: 'big.bin', content }]);

  const child = startGit(call('cat-file', ['--batch=%(objectsize)'], { gitFolder: origin }));
  child.stdin.end(`${commit}:big.bin\n`);

  expect(await text(child.stdout)).toBe(`3000000\n${content}\n`);
});

test('a git that hangs is ended with its whole group when the signal is aborted', async () => {
  await makeHangingOrigin();
  await runGit(initCall());
  const fetching = runGit(fetchCall('main'));
  const ended = expect(fetching).rejects.toMatchObject({ name: 'AbortError' });
  await waitUntilGitHangs();
  expect(gitProcesses().length).toBeGreaterThan(1);

  controller.abort();

  await ended;
  await waitUntilNoGitRuns();
});

test('a git that hangs after too much output is ended with its whole group', async () => {
  await makeHangingOrigin();
  await runGit(initCall());
  const pipe = join(origin, 'packed-refs');
  // `cat` waits on the pipe before the output comes, and does not end by itself when git is gone.
  const uploadPack = `--upload-pack=cat ${pipe} >&2 & head -c 2000 /dev/zero >&2; git-upload-pack`;

  const fetching = runGit(fetchCall('main', [uploadPack], { maximumOutputBytes: 1_000 }));

  await expect(fetching).rejects.toMatchObject({ code: 'GIT_OUTPUT_TOO_LARGE' });
  await waitUntilNoGitRuns();
});

test('a git that hangs and was started as a stream is ended when the signal is aborted', async () => {
  await makeHangingOrigin();
  await runGit(initCall());
  const child = startGit(fetchCall('main'));
  await waitUntilGitHangs();
  const closed = once(child, 'close');

  controller.abort();

  expect(await closed).toEqual([null, 'SIGKILL']);
  await waitUntilNoGitRuns();
});

test('a git that something else ended is an error', async () => {
  await makeHangingOrigin();
  await runGit(initCall());
  const fetching = runGit(fetchCall('main'));
  const ended = expect(fetching).rejects.toMatchObject({ code: 'GIT_ENDED' });
  const child = vi.mocked(spawn).mock.results.at(-1)?.value;
  await waitUntilGitHangs();

  // The whole group, since a process that git started would hold the output open.
  process.kill(-child.pid, 'SIGKILL');

  await ended;
  await waitUntilNoGitRuns();
});

test('an abort sends no signal once git itself has exited, and still ends the wait', async () => {
  await makeHangingOrigin();
  await runGit(initCall());
  const pipe = join(origin, 'packed-refs');
  // Git fails at once, and a process it leaves behind keeps its output open.
  const fetching = runGit(fetchCall('main', [`--upload-pack=cat ${pipe} >&2 & exit 1;`]));
  const ended = expect(fetching).rejects.toMatchObject({ name: 'AbortError' });
  const child = vi.mocked(spawn).mock.results.at(-1)?.value;
  await once(child, 'exit');
  const kill = vi.spyOn(process, 'kill');

  controller.abort();

  await ended;
  expect(kill).not.toHaveBeenCalled();
});

test.each([undefined, 0, 1, -7, 2.5, Number.NaN])(
  'an abort sends no signal to the process number %s',
  (pid) => {
    // Nothing is signalled for real, also when the check is broken: minus 1 means every process.
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    nextStartGives(pid);
    startGit(initCall());

    controller.abort();

    expect(kill).not.toHaveBeenCalled();
  },
);

test.each([
  { code: 'ESRCH', outcome: 'is ignored, since the group has ended', isThrown: false },
  { code: 'EPERM', outcome: 'is thrown', isThrown: true },
])('the error $code of the signal to the group $outcome', ({ code, isThrown }) => {
  const failure = Object.assign(new Error('kill'), { code });
  const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
    throw failure;
  });
  // Never aborted, so the real `kill` is not reached after the test. No process has this number.
  const { signal } = new AbortController();
  const added = vi.spyOn(signal, 'addEventListener');
  nextStartGives(4_194_305);
  startGit(initCall({ signal }));
  const endGit = added.mock.calls[0]?.[1] as () => void;

  if (isThrown) expect(endGit).toThrow(failure);
  else expect(endGit).not.toThrow();
  expect(kill).toHaveBeenCalledWith(-4_194_305, 'SIGKILL');
});

test('an abort leaves a git that did not start and has no pipes alone', () => {
  const { signal } = new AbortController();
  const added = vi.spyOn(signal, 'addEventListener');
  nextStartGives(undefined, -24);
  startGit(initCall({ signal }));

  expect(added.mock.calls[0]?.[1]).not.toThrow();
});

test('no process starts for a signal that is aborted already', async () => {
  controller.abort();

  await expect(runGit(initCall())).rejects.toMatchObject({ name: 'AbortError' });
  expect(spawn).not.toHaveBeenCalled();
});

test('the signal keeps nothing of a git that ended', async () => {
  const added = vi.spyOn(controller.signal, 'addEventListener');
  const removed = vi.spyOn(controller.signal, 'removeEventListener');

  await runGit(initCall());

  expect(added).toHaveBeenCalledOnce();
  expect(removed).toHaveBeenCalledWith('abort', added.mock.calls[0]?.[1]);
});

test('output of exactly the maximum is given, one byte more is refused', async () => {
  const content = Buffer.alloc(200_000, 'x');
  const commit = await makeBareRepo(origin, [{ path: 'big.bin', content }]);
  const read = (maximumOutputBytes: number) =>
    runGit(
      call('cat-file', ['blob', `${commit}:big.bin`], { gitFolder: origin, maximumOutputBytes }),
    );

  expect((await read(200_000)).stdout.equals(content)).toBe(true);
  await expect(read(199_999)).rejects.toMatchObject({ code: 'GIT_OUTPUT_TOO_LARGE' });
});

test.each([
  ['.git', '.git/config'],
  ['..', 'docs/../../escape.txt'],
])('what git refuses: a tree with a %s part leaves no object in the store', async (_, path) => {
  await makeBareRepo(origin, [{ path: 'good.txt', content: 'good\n' }]);
  await commitToBranch(origin, 'hostile', [{ path, content: 'hostile\n' }]);
  await runGit(initCall());

  const result = await runGit(fetchCall('hostile'));

  expect(result.exitCode).toBe(128);
  const objects = await runGit(call('cat-file', ['--batch-all-objects', '--batch-check']));
  expect(objects).toEqual({ exitCode: 0, stdout: Buffer.alloc(0), stderr: '' });
  // The same check of a fetch that git accepts, so an empty list above means something.
  expect((await runGit(fetchCall('main'))).exitCode).toBe(0);
  const accepted = await runGit(call('cat-file', ['--batch-all-objects', '--batch-check']));
  expect(accepted.stdout.toString()).toContain(' blob 5\n');
});

test('the test repos hold files, links, submodules and odd names as given', async () => {
  const notUtf8 = Buffer.from([0x6e, 0xe4, 0x6d, 0x65]);
  const entries: RepoEntry[] = [
    { path: 'src/deep/run.sh', content: '#!/bin/sh\n', isExecutable: true },
    { path: 'src/link', linkTo: '../../outside' },
    { path: 'vendor/library', submoduleCommit: '1'.repeat(40) },
    { path: '-a "b"\n\\ä', content: 'odd\n' },
    { path: notUtf8, content: 'not UTF-8\n' },
  ];
  const commit = await makeBareRepo(origin, entries);

  const list = await runGit(call('ls-tree', ['-r', '-z', '--long', commit], { gitFolder: origin }));

  const rows = list.stdout.toString('latin1').split('\0').filter(Boolean);
  const kindsSizesAndNames = rows.map((row) => row.replace(/ [0-9a-f]{40} +/, ' '));
  const bytes = (name: string | Buffer) => Buffer.from(name).toString('latin1');
  expect(kindsSizesAndNames.sort()).toEqual(
    [
      '100755 blob 10\tsrc/deep/run.sh',
      '120000 blob 13\tsrc/link',
      '160000 commit -\tvendor/library',
      `100644 blob 4\t${bytes('-a "b"\n\\ä')}`,
      `100644 blob 10\t${bytes(notUtf8)}`,
    ].sort(),
  );
});
