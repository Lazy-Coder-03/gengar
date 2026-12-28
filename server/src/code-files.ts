import { isUtf8 } from 'node:buffer';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { type FileHandle, lstat, open, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { CODE_RESULT_CHARACTERS } from './code-result-limit.ts';
import { replaceUnseen } from './code-texts.ts';
import { errorKind } from './replies.ts';

// The rest of a tool result is for `leftOut` and the words that the tool adds.
const TEXT_CHARACTERS = CODE_RESULT_CHARACTERS - 2_000;
const SCANNED_BYTES = 20_000_000;
const LISTED_FILES = 1_000;
const WALKED_FOLDERS = 10_000;
const GIVEN_MATCHES = 200;
const MATCH_CHARACTERS = 500;
const SEARCH_BYTES = 2_000_000;
// For one search or one list, since the others wait for it.
const TURN_MILLISECONDS = 10_000;
// One long line or a pattern with large repeats can take grep more than 1 GB, and it runs inside
// the memory limit of the server.
const SEARCH_MEMORY_BYTES = 268_435_456;
// Those behind the running one. The last of them waits for five turns, so about 50 seconds.
const WAITING_LIMIT = 5;

const OUTSIDE = 'Only a path inside the copy can be read, without a link.';
const GONE = 'This copy of the repo is gone; ask the same again.';
const NOT_FOUND = 'There is no such file or folder in this copy.';
const NOT_READ = 'This file or folder could not be read.';
const BUSY = 'Too many searches and lists are waiting; ask again in a minute.';
const PATH_NOT_UTF8 =
  'A path is not UTF-8, and what is given for it can be the path of another file.';
const PATH_WITH_CODES =
  'In a path, characters that nobody sees are written as codes such as \\u200b, so it cannot be read by what is given here.';
const NOT_STARTED = 'The search could not be started.';
const NOT_COMPLETE =
  'The search is not complete: a line is too long, the pattern is not valid or too large, or a file could not be read.';

export type CodeFilesAnswer = { text: string; leftOut: string } | { refusal: string };

/** `folder` is what the code helper answered to `open`. Nothing in a copy changes afterwards. */
type Copy = { folder: string; copiesDirectory: string };

/** Its message is the refusal. */
class RefusedError extends Error {}

/** Gives the lines `from` to `to`, each as its number, a tab and its text. */
export async function readFile(
  input: Copy & { path: string; from?: number; to?: number },
): Promise<CodeFilesAnswer> {
  const { path, from = 1, to } = input;
  try {
    if (!isLineNumber(from) || (to !== undefined && !isLineNumber(to))) {
      throw new RefusedError('A line number is a whole number of at least 1.');
    }
    if (to !== undefined && from > to) {
      throw new RefusedError('The first line to read lies after the last one.');
    }
    const place = await placeInCopy(await checkedFolder(input), path);
    // Before it is opened, because opening a device can already do something.
    if (!(await lstat(place)).isFile()) throw new RefusedError('This path is not a file.');

    const file = await open(place, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      // A folder on the way can have become a link since the checks. This is the file that is open.
      if ((await realpath(`/proc/self/fd/${file.fd}`)) !== place) throw new RefusedError(OUTSIDE);
      return await numberedLines(file, from, to ?? Number.POSITIVE_INFINITY);
    } finally {
      await file.close();
    }
  } catch (error) {
    return refusalFrom(error);
  }
}

let lastInQueue: Promise<unknown> = Promise.resolve();
let unfinished = 0;

/** Runs one search or list at a time, because each may take much of the server's memory. */
async function inTurn(work: () => Promise<CodeFilesAnswer>): Promise<CodeFilesAnswer> {
  if (unfinished > WAITING_LIMIT) return { refusal: BUSY };
  unfinished += 1;
  const answer = lastInQueue.then(work).finally(() => {
    unfinished -= 1;
  });
  // Work that throws tells its own caller, and the next one runs all the same.
  lastInQueue = answer.catch(() => {});
  return answer;
}

/** Gives the path of each file under `path`, as it is seen from the top of the copy. */
export function listFiles(input: Copy & { path?: string }): Promise<CodeFilesAnswer> {
  return inTurn(() => listCopy(input));
}

/** Gives each matching line as its path, a tab, its number, a tab and its text. */
export function searchFiles(
  input: Copy & { pattern: string; isRegularExpression?: boolean },
): Promise<CodeFilesAnswer> {
  return inTurn(() => searchCopy(input));
}

async function listCopy(input: Copy & { path?: string }): Promise<CodeFilesAnswer> {
  try {
    const folder = await checkedFolder(input);
    const place = await placeInCopy(folder, input.path ?? '');
    if (!(await lstat(place)).isDirectory()) throw new RefusedError('This path is not a folder.');

    const walk: Walk = {
      files: [],
      folderCount: 0,
      endsAt: performance.now() + TURN_MILLISECONDS,
      isFolderLeftOut: false,
    };
    try {
      await addFilesUnder(place, walk);
    } catch (error) {
      // When the whole copy is gone, this throws the refusal that says so.
      if (errorKind(error) === 'ENOENT') await checkedFolder(input);
      throw error;
    }
    // Files that went with the copy would be missing without a word.
    await checkedFolder(input);
    const { files, problem } = walk;
    const leftOut = problem === undefined ? [] : [problem];
    if (walk.isFolderLeftOut) {
      leftOut.push('A folder is left out, because its name is not UTF-8.');
    }
    if (files.length === 0) return { text: 'No file was found.', leftOut: leftOut.join(' ') };

    const names = files.slice(0, LISTED_FILES).map((file) => relative(folder, file.place));
    const paths = names.map(escaped);
    const { text, count } = linesThatFit(paths);
    if (count < files.length) {
      leftOut.push(`Only the first ${count} files are listed; list a folder below for others.`);
    }
    if (files.slice(0, count).some((file) => !file.isNameUtf8)) leftOut.push(PATH_NOT_UTF8);
    if (names.slice(0, count).some((name, index) => name !== paths[index])) {
      leftOut.push(PATH_WITH_CODES);
    }
    return { text, leftOut: leftOut.join(' ') };
  } catch (error) {
    return refusalFrom(error);
  }
}

async function searchCopy(
  input: Copy & { pattern: string; isRegularExpression?: boolean },
): Promise<CodeFilesAnswer> {
  const { pattern, isRegularExpression = false } = input;
  try {
    // No argument can hold a NUL, and grep takes each line of a pattern as a pattern of its own.
    if (/[\0\n]/.test(pattern)) throw new RefusedError('A pattern is one line of text.');
    const folder = await checkedFolder(input);
    const { output, problem } = await runGrep(folder, pattern, isRegularExpression);
    // Matches that went with the copy would be missing without a word.
    await checkedFolder(input);

    const matches = matchesFrom(output);
    const leftOut = problem === undefined ? [] : [problem];
    if (matches.length === 0) return { text: 'No match was found.', leftOut: leftOut.join(' ') };

    const lines = matches.slice(0, GIVEN_MATCHES).map((match) => match.line);
    const { text, count } = linesThatFit(lines);
    if (count < matches.length) leftOut.push(`Only the first ${count} matches are given.`);
    if (matches.slice(0, count).some((match) => match.isCut)) {
      leftOut.push(`A line is cut after ${MATCH_CHARACTERS} characters.`);
    }
    if (matches.slice(0, count).some((match) => !match.isPathUtf8)) leftOut.push(PATH_NOT_UTF8);
    if (matches.slice(0, count).some((match) => match.hasPathCodes)) leftOut.push(PATH_WITH_CODES);
    return { text, leftOut: leftOut.join(' ') };
  } catch (error) {
    return refusalFrom(error);
  }
}

/** The client compares the folder as text only, so links and a missing folder are seen here. */
async function checkedFolder({ folder, copiesDirectory }: Copy): Promise<string> {
  const reposFolder = join(resolve(copiesDirectory), 'repos');
  const place = resolve(folder);
  if (folder.includes('\0') || !isAbsolute(folder) || !place.startsWith(reposFolder + sep)) {
    throw new RefusedError(OUTSIDE);
  }
  try {
    if ((await realpath(place)) !== place) throw new RefusedError(OUTSIDE);
    if (!(await lstat(place)).isDirectory()) throw new RefusedError(OUTSIDE);
  } catch (error) {
    if (errorKind(error) === 'ENOENT') throw new RefusedError(GONE);
    throw error;
  }
  return place;
}

async function placeInCopy(folder: string, path: string): Promise<string> {
  if (path.includes('\0') || isAbsolute(path) || path.split('/').includes('..')) {
    throw new RefusedError(OUTSIDE);
  }
  const place = resolve(folder, path);
  // This looks a link up without opening what it names.
  if ((await realpath(place)) !== place) throw new RefusedError(OUTSIDE);
  return place;
}

function refusalFrom(error: unknown): { refusal: string } {
  if (error instanceof RefusedError) return { refusal: error.message };
  if (!(error instanceof Error) || !('syscall' in error)) throw error;
  const kind = errorKind(error);
  if (kind === 'ENOENT' || kind === 'ENOTDIR') return { refusal: NOT_FOUND };
  console.error(`A file or folder of a copy could not be read (${kind})`);
  return { refusal: NOT_READ };
}

function isLineNumber(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1;
}

async function numberedLines(file: FileHandle, from: number, to: number): Promise<CodeFilesAnswer> {
  const { size } = await file.stat();
  if (size === 0) return { text: 'This file is empty.', leftOut: '' };

  const wantedLines = to - from + 1;
  const decoder = new TextDecoder();
  let linesToSkip = from - 1;
  let found = '';
  let isScanned = true;
  for await (const bytes of file.createReadStream({ end: SCANNED_BYTES - 1, autoClose: false })) {
    if (bytes.includes(0)) {
      return { text: 'This is a binary file, so nothing of it is shown.', leftOut: '' };
    }
    const text = decoder.decode(bytes, { stream: true });
    let start = 0;
    while (linesToSkip > 0 && start < text.length) {
      const lineBreak = text.indexOf('\n', start);
      start = lineBreak === -1 ? text.length : lineBreak + 1;
      if (lineBreak !== -1) linesToSkip -= 1;
    }
    found += text.slice(start);
    if (found.length > TEXT_CHARACTERS || found.split('\n').length > wantedLines) {
      isScanned = false;
      break;
    }
  }
  if (isScanned && linesToSkip === 0) found += decoder.decode();

  const lines = found.split(/\r?\n/);
  // What follows the last line break is no line.
  if (lines.at(-1) === '') lines.pop();
  const leftOut: string[] = [];
  if (isScanned && size > SCANNED_BYTES) {
    leftOut.push(`Only the first ${SCANNED_BYTES} bytes of this file are read.`);
  }
  if (lines.length === 0) {
    if (leftOut.length === 0) throw new RefusedError(`This file has fewer than ${from} lines.`);
    return { text: '', leftOut: leftOut.join(' ') };
  }

  const wanted = lines.slice(0, wantedLines);
  const { text, count, isCut } = linesThatFit(
    wanted.map((line, index) => `${from + index}\t${escapedText(line)}`),
  );
  if (isCut) leftOut.push(`Line ${from} is too long, so only its start is shown.`);
  if (!isScanned && lines.length === 1 && wantedLines > 1) {
    // The reading stopped in this line or at its end, so whether another one follows is not known.
    leftOut.push(`Any line after line ${from} is not shown.`);
  }
  if (count < wanted.length) leftOut.push(`Line ${from + count} and those after it do not fit.`);
  return { text, leftOut: leftOut.join(' ') };
}

type Walk = {
  files: { place: string; isNameUtf8: boolean }[];
  folderCount: number;
  /** On the clock of `performance.now()`. */
  endsAt: number;
  isFolderLeftOut: boolean;
  /** Set when a limit ended the walk early. */
  problem?: string;
};

/** Adds files in the order of their paths, until there is one too many or a limit is reached. */
async function addFilesUnder(folder: string, walk: Walk): Promise<void> {
  if (walk.folderCount === WALKED_FOLDERS) {
    walk.problem = `The list stopped after ${WALKED_FOLDERS} folders.`;
    return;
  }
  if (performance.now() > walk.endsAt) {
    walk.problem = `The list stopped after ${TURN_MILLISECONDS / 1_000} seconds.`;
    return;
  }
  walk.folderCount += 1;

  const entries = await readdir(folder, { withFileTypes: true, encoding: 'buffer' });
  const named = entries.map((entry) => {
    const name = entry.name.toString('utf8');
    // With its slash a folder sorts as the paths of its files do.
    return { entry, name, sortName: entry.isDirectory() ? `${name}/` : name };
  });
  named.sort((one, other) => (one.sortName < other.sortName ? -1 : 1));

  for (const { entry, name } of named) {
    if (walk.problem !== undefined || walk.files.length > LISTED_FILES) return;
    const place = join(folder, name);
    // A link counts as neither.
    if (entry.isFile()) walk.files.push({ place, isNameUtf8: isUtf8(entry.name) });
    if (!entry.isDirectory()) continue;
    // A name that is not UTF-8 reads as another one, and that can be the name of a folder too.
    if (isUtf8(entry.name)) await addFilesUnder(place, walk);
    else walk.isFolderLeftOut = true;
  }
}

/** Gives what grep printed, and a sentence when that is not every match. */
async function runGrep(folder: string, pattern: string, isRegularExpression: boolean) {
  const grep = await startGrep(folder, pattern, isRegularExpression);
  let problem: string | undefined;
  function stop(sentence: string): void {
    problem ??= sentence;
    grep.kill('SIGKILL');
  }

  const chunks: Buffer[] = [];
  let size = 0;
  grep.stdout.on('data', (chunk: Buffer) => {
    chunks.push(chunk);
    size += chunk.length;
    if (size > SEARCH_BYTES) stop(`The search stopped after ${SEARCH_BYTES} bytes of matches.`);
  });
  const timer = setTimeout(
    () => stop(`The search stopped after ${TURN_MILLISECONDS / 1_000} seconds.`),
    TURN_MILLISECONDS,
  );
  const [exitCode] = await once(grep, 'close');
  clearTimeout(timer);

  // prlimit ends with one of these when it could not start grep.
  if (exitCode === 126 || exitCode === 127) throw new RefusedError(NOT_STARTED);
  // 0 is a match and 1 is none. Anything else, a signal too, can have cost matches.
  if (exitCode !== 0 && exitCode !== 1) problem ??= NOT_COMPLETE;
  return { output: Buffer.concat(chunks), problem };
}

async function startGrep(folder: string, pattern: string, isRegularExpression: boolean) {
  const kindOfPattern = isRegularExpression ? '-E' : '-F';
  try {
    // prlimit becomes grep, so the process id is that of grep. Without `--null` a file name could
    // pass for the end of a path and a line number.
    const grep = spawn(
      '/usr/bin/prlimit',
      [`--as=${SEARCH_MEMORY_BYTES}`, 'grep', '-rnI', '--null', kindOfPattern, '-e', pattern, '--'],
      {
        cwd: folder,
        env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    // It did not start and can lack its pipe. This throws the error that says why.
    if (grep.pid === undefined) await once(grep, 'close');
    return grep;
  } catch (error) {
    console.error(`A search in a copy could not be started (${errorKind(error)})`);
    throw new RefusedError(NOT_STARTED);
  }
}

type Match = { line: string; isCut: boolean; isPathUtf8: boolean; hasPathCodes: boolean };

/**
 * Reads `<path> NUL <number>:<text> line break`, one match after the other, and stops at the first
 * one over the limit. A path can hold a line break but no NUL, and a text no line break.
 */
function matchesFrom(output: Buffer): Match[] {
  const matches: Match[] = [];
  let start = 0;
  while (start < output.length && matches.length <= GIVEN_MATCHES) {
    const pathEnd = output.indexOf(0, start);
    if (pathEnd === -1) break;
    const numberEnd = output.indexOf(':', pathEnd);
    if (numberEnd === -1) break;
    const lineBreak = output.indexOf('\n', numberEnd);
    const textEnd = lineBreak === -1 ? output.length : lineBreak;

    const name = output.toString('utf8', start, pathEnd);
    const path = escaped(name);
    const number = output.toString('utf8', pathEnd + 1, numberEnd);
    const line = output.toString('utf8', numberEnd + 1, textEnd);
    // The carriage return of a CRLF line end is no part of the text.
    const whole = lineBreak === -1 ? line : line.replace(/\r$/, '');
    // Escaping 2 MB would hold up the server. One character more than is given shows the cut.
    const text = escapedText(whole.slice(0, MATCH_CHARACTERS + 1));
    matches.push({
      line: `${path}\t${number}\t${cutAt(text, MATCH_CHARACTERS)}`,
      // Without its line break the match was cut when the search was stopped.
      isCut: text.length > MATCH_CHARACTERS || lineBreak === -1,
      isPathUtf8: isUtf8(output.subarray(start, pathEnd)),
      hasPathCodes: path !== name,
    });
    start = textEnd + 1;
  }
  return matches;
}

/** Joins as many whole lines as fit. Of a first line that is too long it gives the start. */
function linesThatFit(lines: string[]): { text: string; count: number; isCut: boolean } {
  const [first = '', ...others] = lines;
  let text = cutAt(first, TEXT_CHARACTERS);
  let count = 1;
  for (const line of others) {
    if (text.length + 1 + line.length > TEXT_CHARACTERS) break;
    text += `\n${line}`;
    count += 1;
  }
  return { text, count, isCut: first.length > TEXT_CHARACTERS };
}

function cutAt(text: string, characters: number): string {
  // The cut can leave half of a character, which is no valid text in a request to the model.
  return text.slice(0, characters).toWellFormed();
}

/** Writes what nobody sees, and what could start a new line or a new column, as its code. */
function escaped(text: string): string {
  return replaceUnseen(text, asCodes).replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, asCodes);
}

function asCodes(characters: string): string {
  return Array.from(characters, (character) => {
    const code = (character.codePointAt(0) ?? 0).toString(16).padStart(4, '0');
    return code.length > 4 ? `\\u{${code}}` : `\\u${code}`;
  }).join('');
}

/** The same for the text of a line, where a tab is common and starts no column. */
function escapedText(text: string): string {
  return text.split('\t').map(escaped).join('\t');
}
