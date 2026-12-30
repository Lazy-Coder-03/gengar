import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { readLastBackup } from './last-backup.ts';

const now = new Date('2026-01-10T12:00:00Z');
let folder: string;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'gengar-last-backup-'));
});

afterAll(() => rm(folder, { recursive: true }));

async function readWith(content: string) {
  const path = join(folder, 'last-good');
  await writeFile(path, content);
  return await readLastBackup(path, now);
}

test.each([
  ['of last night', '2026-01-10T02:40:00Z', false],
  ['of 48 hours ago', '2026-01-08T12:00:00Z', false],
  ['a second older', '2026-01-08T11:59:59Z', true],
  ['from later than now', '2026-01-10T12:00:01Z', true],
])('a backup %s', async (_case, time, isLate) => {
  // As the script writes it, with a line break.
  expect(await readWith(`${time}\n`)).toEqual({ isLate, lastGoodAt: new Date(time) });
});

test.each(['', 'yesterday'])('a file with "%s" tells of no backup', async (content) => {
  expect(await readWith(content)).toEqual({ isLate: true, lastGoodAt: null });
});

test('neither does a missing file', async () => {
  const path = join(folder, 'missing');
  expect(await readLastBackup(path, now)).toEqual({ isLate: true, lastGoodAt: null });
});

test('where nobody makes backups none is late', async () => {
  expect(await readLastBackup(undefined, now)).toEqual({ isLate: false, lastGoodAt: null });
});
