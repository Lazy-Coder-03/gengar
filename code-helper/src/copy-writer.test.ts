import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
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
import { mkdir, open, rm } from 'node:fs/promises';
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

const { runGit: realRunGit, startGit: realStartGit } =
  await vi.importActual<typeof import('./git-runner.ts')>('./git-runner.ts');
const { mkdir: realMkdir, open: realOpen } =
  await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

const TOKEN = 'not_a_real_login_1';
const ENCODED_LOGIN = Buffer.from(`x-access-token:${TOKEN}`).toString('base64');
const FETCH_FAILED = { refusal: 'fetch_failed' };
// Long, because it only ends a wait that would never end. What a test waits for is a state.
const WAIT = { timeout: 30_000, interval: 20 };
// Most tests start git and write files, which takes longer on a slow disk.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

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
  vi.mocked(mkdir).mockReset();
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

type StartedGit = ReturnType<typeof startGit>;

/** In place of this subcommand, git prints what the test writes to the stream that this gives. */
function standInFor(subcommand: string, exitCode = 0): PassThrough {
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    // No process has this number.
    pid: 4_194_305,
    stdin: new PassThrough(),
    stdout,
    stderr: new PassThrough(),
  });
  stdout.once('close', () => child.emit('close', exitCode));
  startsInstead(subcommand, () => child as unknown as StartedGit);
  return stdout;
}

function startsInstead(subcommand: string, start: () => StartedGit): void {
  const before = vi.mocked(startGit).getMockImplementation() ?? realStartGit;
  vi.mocked(startGit).mockImplementation((call) => {
    return call.subcommand === subcommand ? start() : (before(call) as StartedGit);
  });
}

/** Git lists these rows, whatever the repo holds. */
function listIs(rows: string[]): void {
  standInFor('ls-tree').end(rows.map((row) => `${row}\0`).join(''));
}

function fileRow(name: string, sizeBytes: number, id = '1'.repeat(40)): string {
  return `100644 blob ${id} ${String(sizeBytes).padStart(7)}\t${name}`;
}

function folderRow(name: string): string {
  return `040000 tree ${'1'.repeat(40)}       -\t${name}`;
}

function startedGit(subcommand: string): StartedGit | undefined {
  const { calls, results } = vi.mocked(startGit).mock;
  return results[calls.findIndex(([call]) => call.subcommand === subcommand)]?.value;
}

function expectNoFileRead(): void {
  expect(startedGit('cat-file')).toBeUndefined();
}

// To compare 6 MB byte by byte takes seconds, and more than the usual 5 on a busy machine.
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
    folderCount: 2,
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
    ['ls-tree', '-r', '-t', '-z', '--long', commit],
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

test('contents that git prints before the slow making of a folder ends are not lost', async () => {
  await makeBareRepo(origin, [{ path: 'src/a.txt', content: 'a\n' }]);
  vi.mocked(mkdir).mockImplementation(async (...args) => {
    // A `cat-file` that runs already prints everything and ends before the folder is there. When
    // none has started, there is nothing to wait for.
    const reading = startedGit('cat-file');
    if (String(args[0]).endsWith('/src') && reading) await once(reading, 'close');
    return realMkdir(...args);
  });

  expect(await write()).toMatchObject({ fileCount: 1 });
  expect(writtenFiles()).toEqual({ 'src/a.txt': plainFile('a\n') });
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
    expectNoFileRead();
    expectNothingLeft();
  });

  test.each([
    ['a part git should have refused', fileRow('../escape', 2)],
    ['a folder part git should have refused', folderRow('a/.git')],
    ['a kind of entry that is not known', `100600 blob ${'1'.repeat(40)}       2\ta.txt`],
    ['a file without a size', `100644 blob ${'1'.repeat(40)}       -\ta.txt`],
    ['a row that is cut', '100644 blob 111'],
  ])('a list with %s is refused before a file is written', async (_what, row) => {
    await makeBareRepo(origin, [{ path: 'a.txt', content: 'a\n' }]);
    listIs([row]);

    expect(await write()).toEqual(FETCH_FAILED);
    expectNoFileRead();
    expectNothingLeft();
  });
});

describe('limits', () => {
  // 12 bytes, and 6 entries: 2 files, 2 folders, a link and a submodule.
  async function makeRepoOfSix(): Promise<string> {
    return makeBareRepo(origin, [
      { path: 'five', content: '12345' },
      { path: 'a/b/seven', content: '1234567' },
      { path: 'link', linkTo: 'five' },
      { path: 'library', submoduleCommit: '1'.repeat(40) },
    ]);
  }

  test('a repo at both limits is copied', async () => {
    const commit = await makeRepoOfSix();

    expect(await write({ limits: { bytes: 12, files: 6 } })).toStrictEqual({
      commit,
      fileCount: 2,
      folderCount: 2,
      sizeBytes: 12,
      leftOut: { links: 1, submodules: 1 },
    });
  });

  test('a repo with more bytes than allowed is refused', async () => {
    await makeRepoOfSix();

    expect(await write({ limits: { bytes: 11, files: 6 } })).toMatchObject({
      refusal: 'too_big',
      sizeBytes: 12,
      limitBytes: 11,
      limitFiles: 6,
    });
    expectNoFileRead();
    expect(readdirSync(copies)).toEqual([]);
    expectNothingLeft();
  });

  test('a repo with more files, folders, links and submodules than allowed is refused', async () => {
    await makeRepoOfSix();

    expect(await write({ limits: { bytes: 12, files: 5 } })).toMatchObject({
      refusal: 'too_big',
      limitBytes: 12,
      fileCount: 6,
      limitFiles: 5,
    });
    expectNoFileRead();
    expect(readdirSync(copies)).toEqual([]);
    expectNothingLeft();
  });

  test.each([
    ['files', (index: number) => fileRow(`${index}`, 0), 0, 4],
    ['folders', (index: number) => folderRow(`${index}`), 0, 4],
    ['links', (index: number) => `120000 blob ${'1'.repeat(40)}       4\t${index}`, 0, 4],
    ['submodules', (index: number) => `160000 commit ${'1'.repeat(40)}       -\t${index}`, 0, 4],
    ['bytes', (index: number) => fileRow(`${index}`, 60), 120, 2],
  ])('a list of %s without end stops at the limit', async (_what, row, sizeBytes, fileCount) => {
    await makeBareRepo(origin, []);
    const list = standInFor('ls-tree');
    // The list goes on after these, so an answer comes only from a writer that stops by itself.
    for (let index = 0; index < 10; index += 1) list.write(`${row(index)}\0`);

    expect(await write({ limits: { bytes: 100, files: 3 } })).toStrictEqual({
      refusal: 'too_big',
      sizeBytes,
      limitBytes: 100,
      fileCount,
      limitFiles: 3,
    });
    expect(list.destroyed).toBe(true);
    expectNoFileRead();
    expectNothingLeft();
  });

  test('a list that is too long to hold is refused as too big', async () => {
    await makeBareRepo(origin, []);
    const list = standInFor('ls-tree');
    const rows = Array.from({ length: 1_000 }, (_, index) => fileRow(`${index}`.repeat(1_200), 0));
    const part = `${rows.join('\0')}\0`;
    for (let written = 0; written <= 50_000_000; written += part.length) list.write(part);

    expect(await write({ limits: { bytes: 1, files: 1_000_000 } })).toMatchObject({
      refusal: 'too_big',
      limitFiles: 1_000_000,
    });
    expectNothingLeft();
  });

  test('a row without end fails the copy', async () => {
    await makeBareRepo(origin, []);
    standInFor('ls-tree').write(fileRow('a/'.repeat(5_000), 0));

    expect(await write()).toEqual(FETCH_FAILED);
    expectNothingLeft();
  });

  test.each([
    ['of a git that failed at its end', `${fileRow('a.txt', 2)}\0`, 1],
    ['that ends inside a row', fileRow('a.txt', 2), 0],
  ])('a list %s fails the copy', async (_what, output, exitCode) => {
    await makeBareRepo(origin, []);
    standInFor('ls-tree', exitCode).end(output);

    expect(await write()).toEqual(FETCH_FAILED);
    expectNoFileRead();
    expectNothingLeft();
  });
});

describe('the contents git prints', () => {
  const id = '1'.repeat(40);

  beforeEach(async () => {
    await makeBareRepo(origin, [{ path: 'a.txt', content: 'a\n' }]);
    listIs([fileRow('six.txt', 6)]);
  });

  test('a file is written while its content still comes', async () => {
    const contents = standInFor('cat-file');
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
    ['followed by another byte than a line break', `${id} blob 6\nabcdefg`],
    ['without its last line break', `${id} blob 6\nabcdef`],
  ])('a content that is %s fails the copy', async (_what, output) => {
    standInFor('cat-file').end(output);

    expect(await write()).toEqual(FETCH_FAILED);
    expect(warn.mock.calls).toEqual([['A copy could not be written (GIT_CONTENT_BROKEN)']]);
    expectNothingLeft();
  });

  test('whole contents of a git that failed at its end fail the copy', async () => {
    standInFor('cat-file', 1).end(`${id} blob 6\nabcdef\n`);

    expect(await write()).toEqual(FETCH_FAILED);
    expectNothingLeft();
  });

  test('whole contents fail the copy when the signal was aborted', async () => {
    const contents = standInFor('cat-file');
    const writing = write();
    contents.write(`${id} blob 6\nabc`);
    await vi.waitFor(() => expect(existsSync(join(copy, 'six.txt'))).toBe(true), WAIT);
    controller.abort();
    contents.end('def\n');

    expect(await writing).toEqual(FETCH_FAILED);
    expectNothingLeft();
  });

  test('a git that did not start and has no pipes fails the copy', async () => {
    startsInstead('cat-file', () => {
      const child = new EventEmitter() as StartedGit;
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

  test.each([
    ['no commit', '* 0 1 refs/copy/head\n'],
    ['another branch', `* 0 ${'1'.repeat(40)} refs/heads/other\n`],
  ])('a fetch that names %s leaves nothing', async (_what, printed) => {
    vi.mocked(runGit).mockImplementation(async (call) => {
      if (call.subcommand !== 'fetch') return realRunGit(call);
      return { exitCode: 0, stdout: Buffer.from(printed), stderr: '' };
    });
    listIs([]);

    expect(await write()).toEqual(FETCH_FAILED);
    expect(warn.mock.calls).toEqual([['A copy could not be written (GIT_COMMIT_MISSING)']]);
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

  test('an abort ends the making of folders and files that need nothing more of git', async () => {
    await makeBareRepo(origin, []);
    listIs([folderRow('a'), folderRow('b'), fileRow('c', 0), fileRow('d', 0)]);
    const id = '1'.repeat(40);
    standInFor('cat-file').end(`${id} blob 0\n\n${id} blob 0\n\n`);
    vi.mocked(open).mockImplementationOnce((...args) => {
      controller.abort();
      return realOpen(...args);
    });

    expect(await write()).toEqual(FETCH_FAILED);
    expect(open).toHaveBeenCalledOnce();

    controller = new AbortController();
    listIs([folderRow('a'), folderRow('b')]);
    standInFor('cat-file').end();
    vi.mocked(mkdir).mockClear();
    vi.mocked(mkdir).mockImplementation((...args) => {
      if (String(args[0]).endsWith('/a')) controller.abort();
      return realMkdir(...args);
    });

    expect(await write()).toEqual(FETCH_FAILED);
    const made = vi.mocked(mkdir).mock.calls.map(([path]) => String(path));
    expect(made).toContain(join(copy, 'a'));
    expect(made).not.toContain(join(copy, 'b'));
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
    ['a file where a folder is needed', [fileRow('a', 2), folderRow('a')]],
    ['a folder where a file is needed', [folderRow('a'), fileRow('a', 2)]],
    ['the same folder twice', [folderRow('a'), folderRow('a')]],
    ['the same file twice', [fileRow('a', 2), fileRow('a', 2)]],
  ])('%s leaves nothing', async (_what, rows) => {
    await makeBareRepo(origin, [{ path: 'x', content: 'x\n' }]);
    // The id git gives to the content `x\n`.
    const id = '587be6b4c3f93f93c489c0111bba5596147a26cb';
    listIs(rows.map((row) => row.replace('1'.repeat(40), id)));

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
