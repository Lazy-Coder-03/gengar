import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { readLiveBranches } from './live-branches.ts';

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'live-branches-'));
});

afterEach(async () => {
  await rm(directory, { recursive: true });
});

function write(text: string): Promise<void> {
  return writeFile(join(directory, 'live-branches'), text);
}

test('each line gives a repo its branch, or its newest one', async () => {
  await write(
    '# The repos whose default branch is not live\n\nExample-Owner/Shop release/1\n  example-owner/app\t*  \r\nsomeone/board next',
  );

  expect(readLiveBranches(directory)).toStrictEqual(
    new Map<string, unknown>([
      ['example-owner/shop', 'release/1'],
      ['example-owner/app', { isNewest: true }],
      ['someone/board', 'next'],
    ]),
  );
});

test.each([
  ['is missing', undefined],
  ['is empty', ''],
  ['has comments alone', '# example-owner/shop release\n'],
])('there is no exception when the file %s', async (_, text) => {
  if (text !== undefined) await write(text);
  expect(readLiveBranches(directory).size).toBe(0);
});

test.each([
  ['no branch', 'example-owner/secret-name'],
  ['no owner', 'secret-name release'],
  ['a third word', 'example-owner/secret-name release now'],
  ['a comment at its end', 'example-owner/secret-name release # why'],
  ['a branch that git would take for an option', 'example-owner/secret-name --upload-pack=x'],
  ['a repo that leads out of its folder', 'secret-name/.. release'],
])('a line with %s stops the start, and only its place is said', async (_, line) => {
  await write(`example-owner/shop release\n${line}\n`);
  expect(() => readLiveBranches(directory)).toThrow(
    new Error('Line 2 of live-branches is not a repo and its branch'),
  );
});

test('a repo that stands there twice stops the start, also in other letters', async () => {
  await write('example-owner/shop release\n\nExample-Owner/SHOP next\n');
  expect(() => readLiveBranches(directory)).toThrow(
    new Error('Line 3 of live-branches names a repo a second time'),
  );
});

test('a file that cannot be read stops the start', async () => {
  await mkdir(join(directory, 'live-branches'));
  expect(() => readLiveBranches(directory)).toThrow(
    new Error('The file live-branches could not be read (EISDIR)'),
  );
});
