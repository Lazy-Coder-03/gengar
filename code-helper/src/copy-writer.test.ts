import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { makeBareRepo, makeHangingRepo, releaseHangingRepo } from '../test/bare-repos.ts';
import { createStandInGithub, type StandInGithub } from '../test/stand-in-github.ts';
import { pathInCopy, writeCopy } from './copy-writer.ts';
import { runGit, startGit } from './git-runner.ts';

// The real functions run, unless a test puts one answer in the place of theirs.
vi.mock('node:child_process', { spy: true });
vi.mock('node:fs/promises', { spy: true });
vi.mock('./git-runner.ts', { spy: true });

const { runGit: realRunGit } =
  await vi.importActual<typeof import('./git-runner.ts')>('./git-runner.ts');
const { open: realOpen } =
  await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

const TOKEN = 'not_a_real_login_1';
const ENCODED_LOGIN = Buffer.from(`x-access-token:${TOKEN}`).toString('base64');
const FETCH_FAILED = { refusal: 'fetch_failed' };
const WAIT = { timeout: 5_000, interval: 20 };

let folder: string;
let origin: string;
let state: string;
let copies: string;
let copy: string;
let controller: AbortController;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'copy-writer-'));
  origin = join(folder, 'origin');
  state = join(folder, 'state');
  copies = join(folder, 'copies');
  copy = join(copies, 'someone', 'notes', 'random');
  mkdirSync(state);
  mkdirSync(copies);
  controller = new AbortController();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.mocked(open).mockReset();
  vi.mocked(rm).mockReset();
  vi.mocked(runGit).mockReset();
  vi.mocked(startGit).mockReset();
  vi.mocked(spawn).mockClear();
  warn.mockRestore();
  rmSync(folder, { recursive: true });
});

function write(changes: Partial<Parameters<typeof writeCopy>[0]> = {}) {
  return writeCopy({
    url: pathToFileURL(origin).href,
    branch: 'main',
    token: TOKEN,
    folder: copy,
    storeFolder: join(state, 'random'),
    limits: { bytes: 10_000_000, files: 100 },
    signal: controller.signal,
    ...changes,
  });
}

type Written = { mode: string; content: Buffer };

/** Every file by its path, one character a byte. Fails for a link and for a folder of another mode. */
function writtenFiles(inFolder = Buffer.from(copy), prefix = ''): Record<string, Written> {
  expect(modeOf(inFolder)).toBe('750');
  const files: Record<string, Written> = {};
  for (const entry of readdirSync(inFolder, { withFileTypes: true, encoding: 'buffer' })) {
    const path = Buffer.concat([inFolder, Buffer.from('/'), entry.name]);
    const name = prefix + entry.name.toString('latin1');
    if (entry.isDirectory()) {
      Object.assign(files, writtenFiles(path, `${name}/`));
      continue;
    }
    expect(entry.isFile()).toBe(true);
    files[name] = { mode: modeOf(path), content: readFileSync(path) };
  }
  return files;
}

function modeOf(path: Buffer): string {
  return (statSync(path).mode & 0o7777).toString(8);
}

function plainFile(content: string | Buffer): Written {
  return { mode: '640', content: Buffer.from(content) };
}

function expectNothingLeft(): void {
  expect(existsSync(copy)).toBe(false);
  expect(readdirSync(state)).toEqual([]);
}

/** The next `ls-tree` lists these rows, whatever the repo holds. */
function nextListIs(rows: string[]): void {
  vi.mocked(runGit).mockImplementation(async (call) => {
    if (call.subcommand !== 'ls-tree') return realRunGit(call);
    return { exitCode: 0, stdout: Buffer.from(rows.map((row) => `${row}\0`).join('')), stderr: '' };
  });
}

/** The next `cat-file` prints what the test writes to the stream that this gives. */
function nextContentsComeFrom(exitCode = 0): PassThrough {
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    // No process has this number.
    pid: 4_194_305,
    stdin: new PassThrough(),
    stdout,
    stderr: new PassThrough(),
  });
  stdout.once('close', () => child.emit('close', exitCode));
  vi.mocked(startGit).mockReturnValueOnce(child as unknown as ReturnType<typeof startGit>);
  return stdout;
}

test('a copy holds every file byte for byte, and the answer names its commit', async () => {
  const big = Buffer.alloc(3_000_000, Buffer.from(Array.from({ length: 251 }, (_, byte) => byte)));
  const commit = await makeBareRepo(origin, [
    { path: 'README.md', content: 'Notes\r\n' },
    { path: 'empty', content: '' },
    { path: 'src/deep/big.bin', content: big },
    { path: 'src/deep/same.bin', content: big },
    { path: 'src/run.sh', content: '#!/bin/sh\n', isExecutable: true },
  ]);

  expect(await write()).toStrictEqual({
    commit,
    fileCount: 5,
    sizeBytes: 6_000_017,
    leftOut: { links: 0, submodules: 0 },
  });

  expect(writtenFiles()).toEqual({
    'README.md': plainFile('Notes\r\n'),
    empty: plainFile(''),
    'src/deep/big.bin': plainFile(big),
    'src/deep/same.bin': plainFile(big),
    'src/run.sh': plainFile('#!/bin/sh\n'),
  });
  expect(readdirSync(state)).toEqual([]);
  expect(warn).not.toHaveBeenCalled();
});

test('git gets fixed arguments, and only the protocol of the URL is allowed', async () => {
  const commit = await makeBareRepo(origin, [{ path: 'a.txt', content: 'a\n' }]);

  await write();

  const calls = [...vi.mocked(runGit).mock.calls, ...vi.mocked(startGit).mock.calls];
  expect(calls.map(([call]) => [call.subcommand, ...call.arguments])).toEqual([
    ['init', '--bare', '--template='],
    [
      'fetch',
      '--depth=1',
      '--no-tags',
      '--no-recurse-submodules',
      '--no-write-fetch-head',
      '--porcelain',
      '--',
      pathToFileURL(origin).href,
      '+refs/heads/main:refs/copy/head',
    ],
    ['ls-tree', '-r', '-z', '--long', commit],
    ['cat-file', '--batch'],
  ]);
  for (const [call] of calls) expect(call.settings).toEqual({ 'protocol.file.allow': 'always' });
});

test('a protocol that could run a program is refused before git starts', async () => {
  expect(await write({ url: 'ext::sh -c true' })).toEqual(FETCH_FAILED);
  expect(spawn).not.toHaveBeenCalled();
  expectNothingLeft();
});

test('a commit without files gives an empty copy', async () => {
  const commit = await makeBareRepo(origin, []);

  expect(await write()).toMatchObject({ commit, fileCount: 0, sizeBytes: 0 });
  expect(writtenFiles()).toEqual({});
});

test('a hostile repo yields only plain files', async () => {
  const marker = join(folder, 'marker');
  const program = `#!/bin/sh\ntouch ${marker}\n`;
  const files = {
    '.gitattributes': '* filter=mark ident eol=crlf\nhidden.txt export-ignore\n',
    '.gitconfig': `[filter "mark"]\n\tsmudge = touch ${marker}\n`,
    '.gitmodules': '[submodule "library"]\n\tpath = library\n\turl = ./library\n',
    '.lfsconfig': '[lfs]\n\turl = http://127.0.0.1:1/\n',
    'hidden.txt': 'left out of an archive\n',
    'hooks/post-checkout': program,
    'hooks/reference-transaction': program,
    'ident.txt': '$Id$\nline\n',
    'large.bin': `version https://git-lfs.github.com/spec/v1\noid sha256:${'0'.repeat(64)}\nsize 12\n`,
  };
  await makeBareRepo(origin, [
    ...Object.entries(files).map(([path, content]) => ({ path, content, isExecutable: true })),
    { path: 'passwords', linkTo: '/etc/passwd' },
    { path: 'src/outside', linkTo: '../../..' },
    { path: 'library', submoduleCommit: '1'.repeat(40) },
  ]);

  expect(await write()).toMatchObject({ fileCount: 9, leftOut: { links: 2, submodules: 1 } });

  const expected = Object.entries(files).map(([path, content]) => [path, plainFile(content)]);
  expect(writtenFiles()).toEqual(Object.fromEntries(expected));
  expect(existsSync(marker)).toBe(false);
});

describe('file names', () => {
  test('odd names are written as they are', async () => {
    const names = [
      ' a space ',
      'line\nbreak',
      '-rf',
      '$(touch marker)/`id`;"\'\\',
      'Größe/日本語.txt',
      '.gitignore',
      '..a/...',
      // Two files for Linux, one for a disk that takes upper and lower case as the same.
      'readme',
      'README',
    ];
    const notUtf8 = Buffer.from([0x6e, 0xe4, 0x2f, 0xff]);
    const entries = [...names, notUtf8].map((path, index) => ({ path, content: `${index}` }));
    await makeBareRepo(origin, entries);

    expect(await write()).toMatchObject({ fileCount: 10 });

    const expected = entries.map(({ path, content }) => {
      return [Buffer.from(path).toString('latin1'), plainFile(content)];
    });
    expect(writtenFiles()).toEqual(Object.fromEntries(expected));
  });

  test.each([
    '',
    '/etc/passwd',
    'a//b',
    'a/',
    '.',
    'a/./b',
    '..',
    '../a',
    'a/../../b',
    '.git',
    '.git/config',
    'a/.GIT/config',
    'a/.Git',
    'a\0b',
  ])('the name %j is refused', (name) => {
    expect(pathInCopy('/copies/one', Buffer.from(name))).toBeUndefined();
  });

  test('a path that resolves outside the folder it is for is refused', () => {
    expect(pathInCopy('/copies/one', Buffer.from('a/b'))).toBe('/copies/one/a/b');
    expect(pathInCopy('/copies/one/..', Buffer.from('a/b'))).toBeUndefined();
    expect(pathInCopy('copies', Buffer.from('a/b'))).toBeUndefined();
  });

  test.each(['.git/config', 'docs/../../escape.txt'])('a tree with %s is refused', async (path) => {
    await makeBareRepo(origin, [
      { path: 'a.txt', content: 'a\n' },
      { path, content: 'hostile\n' },
    ]);

    expect(await write()).toEqual(FETCH_FAILED);
    expect(startGit).not.toHaveBeenCalled();
    expectNothingLeft();
  });

  test.each([
    ['a part git should have refused', `100644 blob ${'1'.repeat(40)}       2\t../escape`],
    ['a kind of entry that is not known', `040000 tree ${'1'.repeat(40)}       -\tfolder`],
    ['a file without a size', `100644 blob ${'1'.repeat(40)}       -\ta.txt`],
    ['a row that is cut', '100644 blob 111'],
  ])('a list with %s is refused before a file is written', async (_what, row) => {
    await makeBareRepo(origin, [{ path: 'a.txt', content: 'a\n' }]);
    nextListIs([row]);

    expect(await write()).toEqual(FETCH_FAILED);
    expect(startGit).not.toHaveBeenCalled();
    expectNothingLeft();
  });
});

describe('limits', () => {
  // 12 bytes in 2 files. The link is not in the copy and does not count.
  beforeEach(async () => {
    await makeBareRepo(origin, [
      { path: 'five', content: '12345' },
      { path: 'seven', content: '1234567' },
      { path: 'link', linkTo: 'five' },
    ]);
  });

  test('a repo at both limits is copied', async () => {
    expect(await write({ limits: { bytes: 12, files: 2 } })).toMatchObject({
      fileCount: 2,
      sizeBytes: 12,
    });
  });

  test.each([
    { bytes: 11, files: 2 },
    { bytes: 12, files: 1 },
  ])('a repo over a limit of $bytes bytes and $files files is refused', async (limits) => {
    expect(await write({ limits })).toStrictEqual({
      refusal: 'too_big',
      sizeBytes: 12,
      limitBytes: limits.bytes,
      fileCount: 2,
      limitFiles: limits.files,
    });
    expect(startGit).not.toHaveBeenCalled();
    expect(readdirSync(copies)).toEqual([]);
    expectNothingLeft();
  });

  test('a list that is too long to hold is refused as too big', async () => {
    vi.mocked(runGit).mockImplementation((call) => {
      if (call.subcommand !== 'ls-tree') return realRunGit(call);
      return realRunGit({ ...call, maximumOutputBytes: 10 });
    });

    expect(await write({ limits: { bytes: 12, files: 2 } })).toStrictEqual({
      refusal: 'too_big',
      limitBytes: 12,
      limitFiles: 2,
    });
    expectNothingLeft();
  });
});

describe('the contents git prints', () => {
  const id = '1'.repeat(40);

  beforeEach(async () => {
    await makeBareRepo(origin, [{ path: 'a.txt', content: 'a\n' }]);
    nextListIs([`100644 blob ${id}       6\tsix.txt`]);
  });

  test('a file is written while its content still comes', async () => {
    const contents = nextContentsComeFrom();
    const writing = write();
    contents.write(`${id} blob 6\nabc`);
    await vi.waitFor(() => expect(readFileSync(join(copy, 'six.txt'), 'utf8')).toBe('abc'), WAIT);
    contents.end('def\n');

    expect(await writing).toMatchObject({ fileCount: 1, sizeBytes: 6 });
    expect(writtenFiles()).toEqual({ 'six.txt': plainFile('abcdef') });
  });

  test.each([
    ['shorter than its size', `${id} blob 6\nabcd\n`],
    ['shorter, with another after it', `${id} blob 6\nabcd\n${id} blob 6\nabcdef\n`],
    ['longer than its size', `${id} blob 6\nabcdefgh\n`],
    ['of another size than listed', `${id} blob 4\nabcd\n`],
    ['of another object', `${'2'.repeat(40)} blob 6\nabcdef\n`],
    ['missing', `${id} missing\n`],
    ['followed by more output', `${id} blob 6\nabcdef\nmore`],
    ['without its last line break', `${id} blob 6\nabcdef`],
  ])('a content that is %s fails the copy', async (_what, output) => {
    nextContentsComeFrom().end(output);

    expect(await write()).toEqual(FETCH_FAILED);
    expect(warn.mock.calls).toEqual([['A copy could not be written (GIT_CONTENT_BROKEN)']]);
    expectNothingLeft();
  });

  test('whole contents of a git that failed at its end fail the copy', async () => {
    nextContentsComeFrom(1).end(`${id} blob 6\nabcdef\n`);

    expect(await write()).toEqual(FETCH_FAILED);
    expectNothingLeft();
  });

  test('whole contents fail the copy when the signal was aborted', async () => {
    const contents = nextContentsComeFrom();
    const writing = write();
    contents.write(`${id} blob 6\nabc`);
    await vi.waitFor(() => expect(existsSync(join(copy, 'six.txt'))).toBe(true), WAIT);
    controller.abort();
    contents.end('def\n');

    expect(await writing).toEqual(FETCH_FAILED);
    expectNothingLeft();
  });

  test('a git that did not start and has no pipes fails the copy', async () => {
    const child = new EventEmitter() as ReturnType<typeof startGit>;
    vi.mocked(startGit).mockImplementationOnce(() => {
      const shortage = Object.assign(new Error('spawn git EMFILE'), { code: 'EMFILE' });
      process.nextTick(() => child.emit('error', shortage));
      return child;
    });

    expect(await write()).toEqual(FETCH_FAILED);
    expect(warn.mock.calls).toEqual([['A copy could not be written (EMFILE)']]);
    expectNothingLeft();
  });
});

describe('a login goes to one host as a header', () => {
  const requestPath = '/someone/notes.git/info/refs';
  let github: StandInGithub;
  let other: StandInGithub;

  beforeEach(async () => {
    github = await createStandInGithub();
    other = await createStandInGithub();
    github.answer(requestPath, { status: 403 });
  });

  afterEach(async () => {
    await github.close();
    await other.close();
  });

  test('the host of the URL gets it, and nothing else shows it', async () => {
    const answer = await write({ url: `${github.url}/someone/notes.git` });

    expect(answer).toStrictEqual(FETCH_FAILED);
    expect(github.requests).toHaveLength(1);
    expect(github.requests[0]?.headers.authorization).toBe(`Basic ${ENCODED_LOGIN}`);
    const args = vi.mocked(spawn).mock.calls.map((call) => call[1]);
    expect(args).toHaveLength(2);
    const shown = JSON.stringify([args, warn.mock.calls]);
    expect(shown).not.toContain(TOKEN);
    expect(shown).not.toContain(ENCODED_LOGIN);
    expectNothingLeft();
  });

  test('the same settings send no login to another host', async () => {
    await write({ url: `${github.url}/someone/notes.git` });
    const settings = vi.mocked(runGit).mock.calls.at(-1)?.[0].settings;
    expect(settings).toEqual({
      'protocol.http.allow': 'always',
      [`http.${github.url}/.extraHeader`]: `Authorization: Basic ${ENCODED_LOGIN}`,
    });

    await makeBareRepo(origin, []);
    await realRunGit({
      subcommand: 'fetch',
      arguments: [`${other.url}/someone/notes.git`],
      gitFolder: origin,
      homeFolder: state,
      settings: settings ?? {},
      signal: controller.signal,
      maximumOutputBytes: 10_000,
    });

    expect(other.requests).toHaveLength(1);
    expect(other.requests[0]?.headers).not.toHaveProperty('authorization');
  });

  test('a redirect is not followed', async () => {
    const location = `${other.url}${requestPath}?service=git-upload-pack`;
    github.answer(requestPath, { status: 302, headers: { location } });

    expect(await write({ url: `${github.url}/someone/notes.git` })).toEqual(FETCH_FAILED);
    expect(github.requests).toHaveLength(1);
    expect(other.requests).toEqual([]);
    expectNothingLeft();
  });
});

describe('what is left behind', () => {
  test('a failed fetch leaves nothing, and what git said is in no answer or log', async () => {
    await makeBareRepo(origin, [{ path: 'a.txt', content: 'a\n' }]);

    expect(await write({ branch: 'missing' })).toStrictEqual(FETCH_FAILED);
    expect(warn.mock.calls).toEqual([['A copy could not be written (GIT_FETCH_FAILED)']]);
    expectNothingLeft();
  });

  test('a fetch that hangs leaves nothing once the signal is aborted', async () => {
    await makeHangingRepo(origin);
    try {
      const writing = write();
      const isFetching = () => vi.mocked(runGit).mock.calls.at(-1)?.[0].subcommand === 'fetch';
      await vi.waitFor(() => expect(isFetching()).toBe(true), WAIT);
      controller.abort();

      expect(await writing).toEqual(FETCH_FAILED);
      expectNothingLeft();
    } finally {
      releaseHangingRepo(origin);
    }
  });

  test('an abort while files are written leaves nothing', async () => {
    const content = Buffer.alloc(5_000_000, 'big');
    await makeBareRepo(origin, [{ path: 'big.bin', content }]);
    vi.mocked(open).mockImplementationOnce((...args) => {
      controller.abort();
      return realOpen(...args);
    });

    expect(await write()).toEqual(FETCH_FAILED);
    expect(open).toHaveBeenCalledOnce();
    expectNothingLeft();
  });

  test('a folder that cannot be written to leaves nothing', async () => {
    await makeBareRepo(origin, [{ path: 'a.txt', content: 'a\n' }]);
    chmodSync(copies, 0o500);

    expect(await write()).toEqual(FETCH_FAILED);
    expect(warn.mock.calls).toEqual([['A copy could not be written (EACCES)']]);
    expectNothingLeft();
  });

  test('a name that is too long for the disk leaves nothing of the files before it', async () => {
    await makeBareRepo(origin, [
      { path: 'a.txt', content: 'a\n' },
      { path: Buffer.from([0x62, 0xff]), content: 'not UTF-8\n' },
      { path: 'c'.repeat(300), content: Buffer.alloc(5_000_000, 'big') },
    ]);

    expect(await write()).toEqual(FETCH_FAILED);
    expect(open).toHaveBeenCalledTimes(3);
    expectNothingLeft();
  });

  test('a full disk leaves nothing', async () => {
    const content = Buffer.alloc(5_000_000, 'big');
    await makeBareRepo(origin, [{ path: 'big.bin', content }]);
    // Each write to this device fails as on a full disk.
    vi.mocked(open).mockImplementationOnce(() => realOpen('/dev/full', 'w'));

    expect(await write()).toEqual(FETCH_FAILED);
    expect(warn.mock.calls).toEqual([['A copy could not be written (ENOSPC)']]);
    expectNothingLeft();
  });

  test.each([
    ['a file where a folder is needed', ['a', 'a/b']],
    ['a folder where a file is needed', ['a/b', 'a']],
    ['the same file twice', ['a', 'a']],
  ])('%s leaves nothing', async (_what, names) => {
    await makeBareRepo(origin, [{ path: 'x', content: 'x\n' }]);
    // The id git gives to the content `x\n`.
    const id = '587be6b4c3f93f93c489c0111bba5596147a26cb';
    nextListIs(names.map((name) => `100644 blob ${id}       2\t${name}`));

    expect(await write()).toEqual(FETCH_FAILED);
    expect(warn.mock.calls).toEqual([['A copy could not be written (EEXIST)']]);
    expectNothingLeft();
  });

  test('a folder that is there already is not touched', async () => {
    await makeBareRepo(origin, [{ path: 'a.txt', content: 'a\n' }]);
    mkdirSync(copy, { recursive: true });
    writeFileSync(join(copy, 'kept.txt'), 'kept\n');

    expect(await write()).toEqual(FETCH_FAILED);
    expect(readdirSync(copy)).toEqual(['kept.txt']);
    expect(readdirSync(state)).toEqual([]);
  });

  test('a store that cannot be removed is logged, and the copy is answered', async () => {
    const commit = await makeBareRepo(origin, [{ path: 'a.txt', content: 'a\n' }]);
    const failure = Object.assign(new Error('rm'), { code: 'EBUSY' });
    vi.mocked(rm).mockRejectedValueOnce(failure);

    expect(await write()).toMatchObject({ commit });
    expect(warn.mock.calls).toEqual([['A folder of a copy could not be removed (EBUSY)']]);
  });
});
