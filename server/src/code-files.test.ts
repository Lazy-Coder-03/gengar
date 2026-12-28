import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { listFiles, readFile, searchFiles } from './code-files.ts';

// The real functions run; the spies tell what was opened and started.
vi.mock('node:child_process', { spy: true });
vi.mock('node:fs/promises', { spy: true });

const SECRET = 'text-outside-the-copy';
const OUTSIDE = { refusal: 'Only a path inside the copy can be read, without a link.' };
const GONE = { refusal: 'This copy of the repo is gone; ask the same again.' };
const PATH_WITH_CODES =
  'In a path, characters that nobody sees are written as codes such as \\u200b, so it cannot be read by what is given here.';
const NOT_FOUND = { refusal: 'There is no such file or folder in this copy.' };
const NOT_READ = { refusal: 'This file or folder could not be read.' };
const NOT_STARTED = { refusal: 'The search could not be started.' };
const NOT_COMPLETE =
  'The search is not complete: a line is too long, the pattern is not valid or too large, or a file could not be read.';
const TEXT_CHARACTERS = 38_000;

const { spawn: realSpawn } =
  await vi.importActual<typeof import('node:child_process')>('node:child_process');
const { open: realOpen, readdir: realReaddir } =
  await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

let top: string;
let copiesDirectory: string;
let folder: string;
let log: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  top = await realpath(await mkdtemp(join(tmpdir(), 'code-files-')));
  copiesDirectory = join(top, 'copies');
  folder = join(copiesDirectory, 'repos', 'example-owner', 'notes', '0123');
  await mkdir(folder, { recursive: true });
  await writeFile(join(top, 'secret.txt'), `${SECRET}\n`);
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(open).mockClear();
  vi.mocked(spawn).mockClear();
});

afterEach(async () => {
  vi.useRealTimers();
  log.mockRestore();
  await rm(top, { recursive: true });
});

async function put(path: string, content: string | Buffer): Promise<string> {
  const place = join(folder, path);
  await mkdir(dirname(place), { recursive: true });
  await writeFile(place, content);
  return place;
}

function read(path: string, lines: { from?: number; to?: number } = {}) {
  return readFile({ folder, copiesDirectory, path, ...lines });
}

function list(path?: string) {
  return listFiles({ folder, copiesDirectory, path });
}

function search(pattern: string, isRegularExpression = false) {
  return searchFiles({ folder, copiesDirectory, pattern, isRegularExpression });
}

/** Holds the next look into a folder until the given function is called. */
function holdNextList(): () => void {
  const { promise, resolve } = Promise.withResolvers<void>();
  vi.mocked(readdir).mockClear();
  vi.mocked(readdir).mockImplementationOnce(async (...call) => {
    await promise;
    return realReaddir(...call);
  });
  return resolve;
}

/** Long enough for a list or a search that does not wait to look into a folder. */
async function giveTimeToStart(): Promise<void> {
  await vi.waitFor(() => expect(readdir).toHaveBeenCalled());
  for (let turn = 0; turn < 200; turn += 1) await nextTurn();
}

function startedProcess(index = 0): ChildProcess {
  return vi.mocked(spawn).mock.results[index]?.value;
}

test('reads the asked lines with their numbers', async () => {
  await put('src/a.ts', 'one\ntwö\n\nfour\n');
  expect(await read('src/a.ts')).toEqual({ text: '1\tone\n2\ttwö\n3\t\n4\tfour', leftOut: '' });
  expect(await read('./src/a.ts', { from: 2, to: 3 })).toEqual({
    text: '2\ttwö\n3\t',
    leftOut: '',
  });
  expect(await read('src/a.ts', { from: 4, to: 9 })).toEqual({ text: '4\tfour', leftOut: '' });
  expect(await read('src/a.ts', { from: 5 })).toEqual({
    refusal: 'This file has fewer than 5 lines.',
  });
  expect(await read('src/a.ts', { from: 3, to: 2 })).toEqual({
    refusal: 'The first line to read lies after the last one.',
  });
  await put('open-end', 'one\ntwo');
  expect(await read('open-end', { from: 2 })).toEqual({ text: '2\ttwo', leftOut: '' });
  await put('empty', '');
  expect(await read('empty')).toEqual({ text: 'This file is empty.', leftOut: '' });
});

test('finds a line far into a file, across the pieces it is read in', async () => {
  await put('long', `${'x'.repeat(100_000)}\n${'line\n'.repeat(50_000)}last\n`);
  expect(await read('long', { from: 50_001, to: 50_002 })).toEqual({
    text: '50001\tline\n50002\tlast',
    leftOut: '',
  });
  // The first piece of 65,536 bytes ends between the two bytes of the letter.
  await put('split', `${'x'.repeat(65_534)}\nö\n`);
  expect(await read('split', { from: 2 })).toEqual({ text: '2\tö', leftOut: '' });
});

test('says from which line a file does not fit', async () => {
  await put('many', `${'x'.repeat(99)}\n`.repeat(1_000));
  const answer = await read('many', { from: 101 });
  if ('refusal' in answer) throw new Error(answer.refusal);
  expect(answer.text.length).toBeLessThanOrEqual(TEXT_CHARACTERS);
  const next = 101 + answer.text.split('\n').length;
  expect(answer.leftOut).toBe(`Line ${next} and those after it do not fit.`);
  expect(answer.text.length + `\n${next}\t`.length + 99).toBeGreaterThan(TEXT_CHARACTERS);

  // The emoji has two halves, and the cut falls between them.
  await put('one-line', `${'x'.repeat(TEXT_CHARACTERS - 3)}😀\nnext\n`);
  expect(await read('one-line')).toEqual({
    text: `1\t${'x'.repeat(TEXT_CHARACTERS - 3)}\ufffd`,
    leftOut:
      'Line 1 is too long, so only its start is shown. Line 2 and those after it do not fit.',
  });
});

test('says that lines can follow a first line that is cut', async () => {
  const start = `2\t${'x'.repeat(TEXT_CHARACTERS - 2)}`;
  const isCut = 'Line 2 is too long, so only its start is shown.';
  // The end of the line lies beyond the piece in which the text is full.
  await put('a.txt', `first\n${'x'.repeat(100_000)}\nthird\n`);
  const leftOut = `${isCut} Any line after line 2 is not shown.`;
  expect(await read('a.txt', { from: 2 })).toEqual({ text: start, leftOut });
  expect(await read('a.txt', { from: 2, to: 3 })).toEqual({ text: start, leftOut });
  expect(await read('a.txt', { from: 2, to: 2 })).toEqual({ text: start, leftOut: isCut });
  // Read to its end, so it is known that no line follows.
  await put('a.txt', `first\n${'x'.repeat(TEXT_CHARACTERS - 6)}\r`);
  expect(await read('a.txt', { from: 2 })).toEqual({
    text: `2\t${'x'.repeat(TEXT_CHARACTERS - 6)}\\u00`,
    leftOut: isCut,
  });
});

test('refuses what is no line number', async () => {
  await put('a.txt', 'one\ntwo\n');
  const refusal = 'A line number is a whole number of at least 1.';
  for (const wrong of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(await read('a.txt', { from: wrong })).toEqual({ refusal });
    expect(await read('a.txt', { to: wrong })).toEqual({ refusal });
  }
});

test('reads at most 20,000,000 bytes of a file', async () => {
  const leftOut = 'Only the first 20000000 bytes of this file are read.';
  const content = Buffer.alloc(20_000_004, 'x');
  content.write('\nlast', 19_999_997);
  await put('big', content);
  expect(await read('big', { from: 2 })).toEqual({ text: '2\tla', leftOut });
  expect(await read('big', { from: 3 })).toEqual({ text: '', leftOut });
  await truncate(join(folder, 'big'), 20_000_000);
  expect(await read('big', { from: 2 })).toEqual({ text: '2\tla', leftOut: '' });
});

test('shows no byte of a binary file', async () => {
  await put('picture', Buffer.from('PNG\nvisible\0rest'));
  expect(await read('picture', { to: 1 })).toEqual({
    text: 'This is a binary file, so nothing of it is shown.',
    leftOut: '',
  });
});

test('reads no further than the asked lines, and closes the file', async () => {
  // The NUL would make the file a binary one.
  await put('late', `one\n${'x'.repeat(1_000_000)}\0`);
  expect(await read('late', { to: 1 })).toEqual({ text: '1\tone', leftOut: '' });
  const file = await vi.mocked(open).mock.results[0]?.value;
  expect(file.fd).toBe(-1);
});

test('lists the files of a folder in the order of their paths', async () => {
  for (const path of ['b.ts', 'a/z.ts', 'a-b.ts', 'a/b/c.ts', '.hidden']) await put(path, '');
  await put('line\nbreak\t\u0085\u2028.ts', '');
  await mkdir(join(folder, 'nothing'));
  expect(await list()).toEqual({
    text: '.hidden\na-b.ts\na/b/c.ts\na/z.ts\nb.ts\nline\\u000abreak\\u0009\\u0085\\u2028.ts',
    leftOut: PATH_WITH_CODES,
  });
  expect(await list('a/')).toEqual({ text: 'a/b/c.ts\na/z.ts', leftOut: '' });
  expect(await list('nothing')).toEqual({ text: 'No file was found.', leftOut: '' });
  expect(await list('b.ts')).toEqual({ refusal: 'This path is not a folder.' });
});

test('passes over a folder whose name is not UTF-8, and says so', async () => {
  const leftOut = 'A folder is left out, because its name is not UTF-8.';
  const strange = Buffer.concat([Buffer.from(join(folder, 'd')), Buffer.from([0xff])]);
  await mkdir(strange);
  expect(await list()).toEqual({ text: 'No file was found.', leftOut });
  await put('ok.ts', '');
  expect(await list()).toEqual({ text: 'ok.ts', leftOut });
  // The name that the folder is given in its place is that of a file.
  await put('d\ufffd', '');
  expect(await list()).toEqual({ text: 'd\ufffd\nok.ts', leftOut });
  await put('really-\ufffd/a.ts', '');
  expect(await list('really-\ufffd')).toEqual({ text: 'really-\ufffd/a.ts', leftOut: '' });
});

test('says that a file has a name that is not UTF-8', async () => {
  const leftOut = 'A path is not UTF-8, and what is given for it can be the path of another file.';
  const strange = Buffer.concat([Buffer.from(join(folder, 'e')), Buffer.from([0xff])]);
  await writeFile(strange, 'needle\n');
  expect(await list()).toEqual({ text: 'e\ufffd', leftOut });
  expect(await search('needle')).toEqual({ text: 'e\ufffd\t1\tneedle', leftOut });
  await put('e\ufffd', 'other\n');
  expect(await list()).toEqual({ text: 'e\ufffd\ne\ufffd', leftOut });
  // The name of this one is UTF-8, though it holds the same character.
  expect(await search('other')).toEqual({ text: 'e\ufffd\t1\tother', leftOut: '' });

  // Nothing is said of the name in a match that is one too many.
  const script = "for i in $(seq 200); do printf 'a\\0001:x\\n'; done; printf 'e\\377\\0001:x\\n'";
  vi.mocked(spawn).mockImplementationOnce((_command, _args, options) =>
    realSpawn('/bin/sh', ['-c', script], options),
  );
  expect(await search('x')).toMatchObject({ leftOut: 'Only the first 200 matches are given.' });
});

test('walks a folder once when another one reads as the same name', async () => {
  // Walked by the name alone, each level would double the walk, and no file ends it.
  const level = Buffer.from('/d\ufffd');
  const strange = Buffer.concat([Buffer.from('/d'), Buffer.from([0xff])]);
  let place = Buffer.from(folder);
  for (let depth = 0; depth < 60; depth += 1) {
    await mkdir(Buffer.concat([place, strange]));
    place = Buffer.concat([place, level]);
    await mkdir(place);
  }
  vi.mocked(readdir).mockClear();
  expect(await list()).toEqual({
    text: 'No file was found.',
    leftOut: 'A folder is left out, because its name is not UTF-8.',
  });
  expect(readdir).toHaveBeenCalledTimes(61);
});

test('looks into at most 10,000 folders for a list', { timeout: 30_000 }, async () => {
  await mkdir(join(folder, 'f'));
  await put('z/a.ts', '');
  // It comes after the folder that is one too many, so it is not listed as if nothing were missing.
  await put('zz.ts', '');
  // The other limit of a list stays out of this, however slow the machine is.
  vi.useFakeTimers({ toFake: ['performance'] });
  // One empty folder stands for many, because making them takes long.
  function repeatEmptyFolder(times: number): void {
    vi.mocked(readdir).mockImplementationOnce(async (...call) => {
      const [empty, ...others] = await realReaddir(...call);
      if (empty === undefined) throw new Error('The folder of the copy is empty.');
      return [...Array(times).fill(empty), ...others];
    });
  }
  // With the folder of the copy and `z` these are 10,000.
  repeatEmptyFolder(9_998);
  expect(await list()).toEqual({ text: 'z/a.ts\nzz.ts', leftOut: '' });
  repeatEmptyFolder(9_999);
  expect(await list()).toEqual({
    text: 'No file was found.',
    leftOut: 'The list stopped after 10000 folders.',
  });
});

test('ends a list after 10 seconds with the files found so far', async () => {
  await put('a/a.ts', '');
  await put('b/b.ts', '');
  await put('c/c.ts', '');
  vi.useFakeTimers({ toFake: ['performance'] });
  // The look into the folder of the copy takes 10 seconds, and the one into the first folder more.
  vi.mocked(readdir).mockImplementationOnce(async (...call) => {
    vi.advanceTimersByTime(10_000);
    return realReaddir(...call);
  });
  vi.mocked(readdir).mockImplementationOnce(async (...call) => {
    vi.advanceTimersByTime(1);
    return realReaddir(...call);
  });
  expect(await list()).toEqual({
    text: 'a/a.ts',
    leftOut: 'The list stopped after 10 seconds.',
  });
});

test('lists at most 1,000 files and says so', async () => {
  const names = Array.from({ length: 1_000 }, (_, index) => `f${String(index).padStart(4, '0')}`);
  for (const name of names) await put(`many/${name}`, '');
  const text = names.map((name) => `many/${name}`).join('\n');
  expect(await list()).toEqual({ text, leftOut: '' });

  await put('many/g', '');
  await put('not-looked-at/file', '');
  vi.mocked(readdir).mockClear();
  const leftOut = 'Only the first 1000 files are listed; list a folder below for others.';
  expect(await list()).toEqual({ text, leftOut });
  expect(vi.mocked(readdir).mock.calls.map(([place]) => place)).toEqual([
    folder,
    join(folder, 'many'),
  ]);
});

test('lists no more paths than fit in a result', async () => {
  for (let index = 100; index < 400; index += 1) await put(`${index}${'n'.repeat(196)}`, '');
  // It comes last and is not listed, so nothing is said of its name.
  await writeFile(Buffer.concat([Buffer.from(join(folder, 'z')), Buffer.from([0xff])]), '');
  const answer = await list();
  // 200 characters each with the line break, and the last one has none.
  expect(answer).toMatchObject({
    leftOut: 'Only the first 190 files are listed; list a folder below for others.',
  });
});

test('nothing outside the copy is read: paths', async () => {
  const other = join(copiesDirectory, 'repos', 'example-owner', 'other');
  await mkdir(other);
  await writeFile(join(other, 'file'), SECRET);
  for (const path of ['../../other/file', 'a/../../../other/file', '..', '/etc/passwd', 'a\0b']) {
    expect(await read(path)).toEqual(OUTSIDE);
    expect(await list(path)).toEqual(OUTSIDE);
  }
  expect(await read(join(top, 'secret.txt'))).toEqual(OUTSIDE);
  // Two dots in a name lead nowhere.
  await put('a..b', 'text');
  expect(await read('a..b')).toEqual({ text: '1\ttext', leftOut: '' });
});

test('nothing outside the copy is read: links', async () => {
  await put('inside.txt', 'inside\n');
  await symlink(join(top, 'secret.txt'), join(folder, 'link'));
  await symlink(top, join(folder, 'linked-folder'));
  await symlink('inside.txt', join(folder, 'link-inside'));
  await symlink(join(top, 'missing'), join(folder, 'broken'));

  for (const path of ['link', 'linked-folder/secret.txt', 'link-inside']) {
    expect(await read(path)).toEqual(OUTSIDE);
  }
  expect(await read('broken')).toEqual(NOT_FOUND);
  expect(open).not.toHaveBeenCalled();
  // A link put there after the checks is not followed either.
  const file = await lstat(join(folder, 'inside.txt'));
  vi.mocked(realpath).mockResolvedValueOnce(folder).mockResolvedValueOnce(join(folder, 'link'));
  vi.mocked(lstat)
    .mockResolvedValueOnce(await lstat(folder))
    .mockResolvedValueOnce(file);
  expect(await read('link')).toEqual(NOT_READ);
  expect(log.mock.calls).toEqual([['A file or folder of a copy could not be read (ELOOP)']]);
  expect(await list('linked-folder')).toEqual(OUTSIDE);
  expect(await list()).toEqual({ text: 'inside.txt', leftOut: '' });
  expect(await search(SECRET)).toEqual({ text: 'No match was found.', leftOut: '' });
});

test('nothing outside the copy is read: a parent folder swapped after the checks', async () => {
  await put('src/secret.txt', 'inside\n');
  let readBytes: ReturnType<typeof vi.spyOn> | undefined;
  vi.mocked(open).mockImplementationOnce(async (...call) => {
    await rename(join(folder, 'src'), join(folder, 'src-before'));
    await symlink(top, join(folder, 'src'));
    const file = await realOpen(...call);
    readBytes = vi.spyOn(file, 'createReadStream');
    return file;
  });
  expect(await read('src/secret.txt')).toEqual(OUTSIDE);
  expect(readBytes).not.toHaveBeenCalled();
  const file = await vi.mocked(open).mock.results[0]?.value;
  expect(file.fd).toBe(-1);
});

test('nothing outside the copy is read: what is no plain file', async () => {
  const notAFile = { refusal: 'This path is not a file.' };
  await put('src/a.ts', '');
  execFileSync('/usr/bin/mkfifo', [join(folder, 'pipe')]);
  // Under this folder the path would be too long for a socket.
  const socketFolder = await mkdtemp(join(process.env.IDLEFLOW_TMP ?? '/tmp', 'code-files-'));
  const socket = createServer().listen(join(socketFolder, 'socket'));
  try {
    await once(socket, 'listening');
    execFileSync('/usr/bin/mv', [join(socketFolder, 'socket'), folder]);
    for (const path of ['src', 'pipe', 'socket']) expect(await read(path)).toEqual(notAFile);
  } finally {
    socket.close();
    await rm(socketFolder, { recursive: true });
  }

  // Only root can make a device, so a file is taken for one: the folder is looked at first.
  const ofFolder = await lstat(folder);
  const ofDevice = await lstat('/dev/null');
  vi.mocked(lstat).mockResolvedValueOnce(ofFolder).mockResolvedValueOnce(ofDevice);
  expect(await read('src/a.ts')).toEqual(notAFile);
  expect(open).not.toHaveBeenCalled();
  expect(await list()).toEqual({ text: 'src/a.ts', leftOut: '' });
});

test('nothing outside the copy is read: folders', async () => {
  const repos = join(copiesDirectory, 'repos');
  await symlink(top, join(repos, 'link'));
  await symlink(folder, join(repos, 'link-to-copy'));
  await writeFile(join(repos, 'file'), SECRET);
  await mkdir(join(top, 'copies', 'repos-other'));
  const refused = [
    top,
    copiesDirectory,
    repos,
    `${repos}/`,
    join(copiesDirectory, 'repos-other'),
    `${folder}/../../../../..`,
    relative(process.cwd(), folder),
    `${folder}\0`,
    join(repos, 'link'),
    join(repos, 'link', 'copies'),
    join(repos, 'link-to-copy'),
    join(repos, 'file'),
  ];
  for (const wrong of refused) {
    const copy = { folder: wrong, copiesDirectory };
    expect(await readFile({ ...copy, path: 'secret.txt' })).toEqual(OUTSIDE);
    expect(await listFiles(copy)).toEqual(OUTSIDE);
    expect(await searchFiles({ ...copy, pattern: SECRET })).toEqual(OUTSIDE);
  }
  expect(open).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
});

test('says that a copy is gone, or a file in it is missing', async () => {
  expect(await read('missing')).toEqual(NOT_FOUND);
  await put('file', 'text');
  expect(await read('file/below')).toEqual(NOT_FOUND);
  expect(await list('missing')).toEqual(NOT_FOUND);
  await mkdir(join(folder, 'removed'));
  vi.mocked(readdir).mockImplementationOnce(async (...call) => {
    const entries = await realReaddir(...call);
    await rm(join(folder, 'removed'), { recursive: true });
    return entries;
  });
  expect(await list()).toEqual(NOT_FOUND);
  await rm(folder, { recursive: true });
  expect(await read('file')).toEqual(GONE);
  expect(await list()).toEqual(GONE);
  expect(await search('text')).toEqual(GONE);
  expect(spawn).not.toHaveBeenCalled();
});

test('says that a copy is gone when it was removed during a list or a search', async () => {
  function removeCopyAfterNextLook(): void {
    vi.mocked(readdir).mockImplementationOnce(async (...call) => {
      const entries = await realReaddir(...call);
      await rm(folder, { recursive: true });
      return entries;
    });
  }
  removeCopyAfterNextLook();
  expect(await list()).toEqual(GONE);
  // Here the list still has folders to look into.
  await put('a/a.ts', '');
  await put('b/b.ts', '');
  removeCopyAfterNextLook();
  expect(await list()).toEqual(GONE);

  await mkdir(folder);
  vi.mocked(spawn).mockImplementationOnce((_command, _args, options) =>
    realSpawn('/bin/sh', ['-c', 'rmdir "$PWD"; exec grep -rn needle'], options),
  );
  expect(await search('needle')).toEqual(GONE);
  expect(startedProcess().exitCode).toBe(1);
});

test('refuses a file that may not be read, and logs only the kind', async () => {
  await chmod(await put('closed', SECRET), 0);
  expect(await read('closed')).toEqual(NOT_READ);
  expect(await read('n'.repeat(300))).toEqual(NOT_READ);
  expect(log.mock.calls).toEqual([
    ['A file or folder of a copy could not be read (EACCES)'],
    ['A file or folder of a copy could not be read (ENAMETOOLONG)'],
  ]);
});

test('a pattern is never an option', async () => {
  await put('a.txt', 'x --file=/etc/passwd\ny -r /\nz a.c abc\n');
  expect(await search('--file=/etc/passwd')).toEqual({
    text: 'a.txt\t1\tx --file=/etc/passwd',
    leftOut: '',
  });
  expect(await search('-r /')).toEqual({ text: 'a.txt\t2\ty -r /', leftOut: '' });
  expect(await search('-r /', true)).toEqual({ text: 'a.txt\t2\ty -r /', leftOut: '' });
  expect(await search('a.c a')).toEqual({ text: 'a.txt\t3\tz a.c abc', leftOut: '' });
  expect(await search('^z.*c$', true)).toEqual({ text: 'a.txt\t3\tz a.c abc', leftOut: '' });
  expect(await search('$(id)')).toEqual({ text: 'No match was found.', leftOut: '' });

  const start = ['--as=268435456', 'grep', '-rnI', '--null'];
  const options = {
    cwd: folder,
    env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    stdio: ['ignore', 'pipe', 'ignore'],
  };
  const calls = vi.mocked(spawn).mock.calls;
  expect(calls[1]).toEqual(['/usr/bin/prlimit', [...start, '-F', '-e', '-r /', '--'], options]);
  expect(calls[2]).toEqual(['/usr/bin/prlimit', [...start, '-E', '-e', '-r /', '--'], options]);

  for (const pattern of ['a\nb', 'a\0b']) {
    expect(await search(pattern)).toEqual({ refusal: 'A pattern is one line of text.' });
  }
  expect(spawn).toHaveBeenCalledTimes(calls.length);
});

test('a search passes over a binary file', async () => {
  await put('picture', Buffer.from('needle\n\0'));
  expect(await search('needle')).toEqual({ text: 'No match was found.', leftOut: '' });
});

test('limits: matches and the length of a line', async () => {
  await put('a.txt', 'needle\n'.repeat(200));
  const all = Array.from({ length: 200 }, (_, index) => `a.txt\t${index + 1}\tneedle`).join('\n');
  expect(await search('needle')).toEqual({ text: all, leftOut: '' });
  await put('a.txt', 'needle\n'.repeat(201));
  expect(await search('needle')).toEqual({
    text: all,
    leftOut: 'Only the first 200 matches are given.',
  });

  await put('a.txt', `${'x'.repeat(500)}\n${'x'.repeat(499)}😀\n`);
  expect(await search('x')).toEqual({
    text: `a.txt\t1\t${'x'.repeat(500)}\na.txt\t2\t${'x'.repeat(499)}\ufffd`,
    leftOut: 'A line is cut after 500 characters.',
  });

  await put('a.txt', `${'x'.repeat(500)}\n`.repeat(100));
  const answer = await search('x');
  if ('refusal' in answer) throw new Error(answer.refusal);
  expect(answer.text.length).toBeLessThanOrEqual(TEXT_CHARACTERS);
  const count = answer.text.split('\n').length;
  expect(answer.leftOut).toBe(`Only the first ${count} matches are given.`);
});

test('limits: 2,000,000 bytes', async () => {
  await put('a.txt', 'x'.repeat(20_000_000));
  expect(await search('x')).toEqual({
    text: `a.txt\t1\t${'x'.repeat(500)}`,
    leftOut:
      'The search stopped after 2000000 bytes of matches. A line is cut after 500 characters.',
  });
  expect(startedProcess().signalCode).toBe('SIGKILL');
});

test('limits: 10 seconds', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.mocked(spawn).mockImplementationOnce((_command, _args, options) =>
    realSpawn('/bin/sh', ['-c', "printf 'a.txt\\0007:found\\n'; exec sleep 60"], options),
  );
  const found = search('found');
  while (vi.getTimerCount() === 0) await nextTurn();
  const child = startedProcess();
  // The match has come in once the pipe has given it.
  while ((child.stdout as Socket).bytesRead === 0) await nextTurn();
  await vi.advanceTimersByTimeAsync(9_999);
  expect(child.killed).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await found).toEqual({
    text: 'a.txt\t7\tfound',
    leftOut: 'The search stopped after 10 seconds.',
  });
  expect(child.signalCode).toBe('SIGKILL');
  // A search that ends by itself leaves no timer behind.
  expect(await search('found')).toEqual({ text: 'No match was found.', leftOut: '' });
  expect(vi.getTimerCount()).toBe(0);
});

test('one search at a time', async () => {
  await put('a.txt', 'needle\n');
  const othersRunning: number[] = [];
  const started: ChildProcess[] = [];
  vi.mocked(spawn).mockImplementation((...call) => {
    const running = started.filter((child) => child.exitCode === null && child.signalCode === null);
    othersRunning.push(running.length);
    const child = realSpawn(...call);
    started.push(child);
    return child;
  });
  try {
    // The one in the middle is refused, and the next one still runs.
    const answers = await Promise.all([search('needle'), search('a\nb'), search('needle')]);
    const found = { text: 'a.txt\t1\tneedle', leftOut: '' };
    expect(answers).toEqual([found, { refusal: 'A pattern is one line of text.' }, found]);
    expect(othersRunning).toEqual([0, 0]);
  } finally {
    vi.mocked(spawn).mockReset();
  }
});

test('lists and searches wait for each other', async () => {
  await put('a.txt', 'needle\n');
  const release = holdNextList();
  const answers = [list(), list(), search('needle')];
  await giveTimeToStart();
  expect(readdir).toHaveBeenCalledTimes(1);
  expect(spawn).not.toHaveBeenCalled();
  release();
  const listed = { text: 'a.txt', leftOut: '' };
  expect(await Promise.all(answers)).toEqual([
    listed,
    listed,
    { text: 'a.txt\t1\tneedle', leftOut: '' },
  ]);
});

test('refuses a search or a list when five wait already', async () => {
  const busy = { refusal: 'Too many searches and lists are waiting; ask again in a minute.' };
  await put('a.txt', 'needle\n');
  const release = holdNextList();
  const running = list();
  const waiting = [search('needle'), list(), search('needle'), list(), search('needle')];
  const refused = [search('needle'), list()];
  // They are answered while the first one still runs.
  await giveTimeToStart();
  release();
  expect(await Promise.all(refused)).toEqual([busy, busy]);
  for (const answer of [await running, ...(await Promise.all(waiting))]) {
    expect(answer).toHaveProperty('text');
  }
  expect(await list()).toEqual({ text: 'a.txt', leftOut: '' });
});

test('the text of a line forges no other line', async () => {
  const forged = 'needle\rother.ts\t7\tx\u2028other.ts\t8\ty\u2029\u0085\u001b';
  const safe = 'needle\\u000dother.ts\t7\tx\\u2028other.ts\t8\ty\\u2029\\u0085\\u001b';
  await put('a.txt', `${forged}\n`);
  expect(await search('needle')).toEqual({ text: `a.txt\t1\t${safe}`, leftOut: '' });
  expect(await read('a.txt')).toEqual({ text: `1\t${safe}`, leftOut: '' });

  // The cut counts what is given, not what the file holds.
  await put('a.txt', `needle${'\r'.repeat(100)}\n`);
  expect(await search('needle')).toEqual({
    text: `a.txt\t1\tneedle${'\\u000d'.repeat(82)}\\u`,
    leftOut: 'A line is cut after 500 characters.',
  });
});

test('characters that nobody sees are written as codes', async () => {
  const hidden = 'needle\u{e0068}\u{e0069}\u202e\u200b end';
  const shown = 'needle\\u{e0068}\\u{e0069}\\u202e\\u200b end';
  await put(`${hidden}.txt`, `${hidden}\n`);
  expect(await list()).toEqual({ text: `${shown}.txt`, leftOut: PATH_WITH_CODES });
  expect(await search('needle')).toEqual({
    text: `${shown}.txt\t1\t${shown}`,
    leftOut: PATH_WITH_CODES,
  });
  expect(await read(`${hidden}.txt`)).toEqual({ text: `1\t${shown}`, leftOut: '' });
});

test('emoji of several parts and words that need a joiner stay as they are', async () => {
  // A family, a warning sign in colour, and a Persian word with a non-joiner.
  const words = 'needle \u{1f469}\u200d\u{1f467} \u26a0\ufe0f \u0645\u06cc\u200c\u0631\u0648\u0645';
  await put(`${words}.txt`, `${words}\n`);
  expect(await list()).toEqual({ text: `${words}.txt`, leftOut: '' });
  expect(await read(`${words}.txt`)).toEqual({ text: `1\t${words}`, leftOut: '' });
});

test('the line end of a CRLF file is no part of the text', async () => {
  await put('a.txt', 'needle\r\n\r\nneedle\r\r\nlast\r');
  expect(await read('a.txt')).toEqual({
    text: '1\tneedle\n2\t\n3\tneedle\\u000d\n4\tlast\\u000d',
    leftOut: '',
  });
  expect(await search('needle')).toEqual({
    text: 'a.txt\t1\tneedle\na.txt\t3\tneedle\\u000d',
    leftOut: '',
  });
});

test('a file name forges no path or line', async () => {
  await put('a.ts:12:fake', 'x\nneedle\n');
  await put('b\nc.ts:3:evil', 'x\nx\nx\nneedle: 9:text\n');
  const answer = await search('needle');
  if ('refusal' in answer) throw new Error(answer.refusal);
  expect(answer.text.split('\n').sort()).toEqual([
    'a.ts:12:fake\t2\tneedle',
    'b\\u000ac.ts:3:evil\t4\tneedle: 9:text',
  ]);
});

test('memory: a pattern that is too large ends the search under the limit', async () => {
  await put('a.txt', 'aaa\n');
  const found = search('((a{1,200}){1,200}){1,20}', true);
  while (vi.mocked(spawn).mock.calls.length === 0) await nextTurn();
  const child = startedProcess();
  // prlimit sets the limit before it becomes grep.
  while (child.exitCode === null && nameOf(child) !== 'grep') await nextTurn();
  expect(readFileSync(`/proc/${child.pid}/limits`, 'utf8')).toMatch(
    /^Max address space +268435456 +268435456 +bytes/m,
  );
  expect(await found).toEqual({ text: 'No match was found.', leftOut: NOT_COMPLETE });
  expect(child.exitCode).toBe(2);
});

function nameOf(child: ChildProcess): string {
  return readFileSync(`/proc/${child.pid}/comm`, 'utf8').trim();
}

test('memory: a file that may not be read costs no match of the others', async () => {
  await put('a.txt', 'needle\n');
  await chmod(await put('closed', 'needle\n'), 0);
  expect(await search('needle')).toEqual({ text: 'a.txt\t1\tneedle', leftOut: NOT_COMPLETE });
  expect(await search('(', true)).toEqual({ text: 'No match was found.', leftOut: NOT_COMPLETE });
});

test('memory: a search that cannot be started is refused', async () => {
  const missing = '/not-a-real-folder/prlimit';
  vi.mocked(spawn).mockImplementationOnce((_command, args, options) =>
    realSpawn(missing, args, options),
  );
  expect(await search('needle')).toEqual(NOT_STARTED);
  // Longer than one argument may be.
  expect(await search('x'.repeat(200_000))).toEqual(NOT_STARTED);
  expect(log.mock.calls).toEqual([
    ['A search in a copy could not be started (ENOENT)'],
    ['A search in a copy could not be started (E2BIG)'],
  ]);

  // prlimit starts and finds no grep.
  vi.mocked(spawn).mockImplementationOnce((command, args, options) =>
    realSpawn(command, args, { ...options, env: { PATH: '/not-a-real-folder' } }),
  );
  expect(await search('needle')).toEqual(NOT_STARTED);
});
