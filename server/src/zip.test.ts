import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { type FileForZip, zipOf } from './zip.ts';

const DAY = '2026-12-30';
const MEGABYTE = 1024 * 1024;
// Each file is packed on another thread, which adds up on a machine with much else to do.
const MANY_FILES_WAIT = 60_000;
const hasUnzip = spawnSync('unzip', ['-v']).status === 0;

const FILES: FileForZip[] = [
  { name: 'index.md', text: '# Memories\n' },
  { name: 'বাগান.md', text: 'টমেটো 🍅\n'.repeat(500) },
  { name: 'été-2.md', text: '' },
];

const running = () => new AbortController().signal;

async function zipped(files: Iterable<FileForZip>): Promise<Buffer> {
  const zip = await zipOf(files, DAY, running());
  if (!Buffer.isBuffer(zip)) throw new Error(`No zip was made: ${zip.refused}`);
  return zip;
}

/** Finds the files as most programs do: from the directory at the end of the zip. */
function readZip(zip: Buffer) {
  const end = zip.length - 22;
  expect(zip.readUInt32LE(end)).toBe(0x06054b50);
  const count = zip.readUInt16LE(end + 10);
  expect(zip.readUInt16LE(end + 8)).toBe(count);
  const directoryStart = zip.readUInt32LE(end + 16);
  expect(directoryStart + zip.readUInt32LE(end + 12)).toBe(end);

  const files = [];
  let place = directoryStart;
  for (let index = 0; index < count; index += 1) {
    expect(zip.readUInt32LE(place)).toBe(0x02014b50);
    const nameLength = zip.readUInt16LE(place + 28);
    const name = zip.subarray(place + 46, place + 46 + nameLength);
    const start = zip.readUInt32LE(place + 42);
    expect(zip.readUInt32LE(start)).toBe(0x04034b50);
    // What stands before a file is the same as in the directory, from the version to the lengths.
    expect(zip.subarray(start + 4, start + 30)).toEqual(zip.subarray(place + 6, place + 32));
    expect(zip.subarray(start + 30, start + 30 + nameLength)).toEqual(name);

    const contentStart = start + 30 + nameLength;
    const contentEnd = contentStart + zip.readUInt32LE(place + 20);
    const bytes = inflateRawSync(zip.subarray(contentStart, contentEnd));
    expect(bytes.length).toBe(zip.readUInt32LE(place + 24));
    expect(crc32(bytes)).toBe(zip.readUInt32LE(place + 16));
    files.push({
      name: name.toString('utf8'),
      text: bytes.toString('utf8'),
      isNameUtf8: (zip.readUInt16LE(place + 8) & 0x0800) !== 0,
      date: zip.readUInt16LE(place + 14),
    });
    place += 46 + nameLength;
  }
  expect(place).toBe(end);
  return files;
}

/** Tells how many files were taken from it. */
function counted(count: number, text: string) {
  const taken = { count: 0 };
  function* files(): Generator<FileForZip> {
    for (let index = 0; index < count; index += 1) {
      taken.count += 1;
      yield { name: `${index}.md`, text };
    }
  }
  return { files: files(), taken };
}

test('every file is read back as it was, by a UTF-8 name and with the day', async () => {
  const date = ((2026 - 1980) << 9) | (12 << 5) | 30;
  expect(readZip(await zipped(FILES))).toEqual(
    FILES.map((file) => ({ ...file, isNameUtf8: true, date })),
  );
});

test('a zip without a file can be read', async () => {
  expect(readZip(await zipped([]))).toEqual([]);
});

test.skipIf(!hasUnzip)('unzip finds no fault and reads the names', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'gengar-zip-'));
  try {
    const path = join(folder, 'memories.zip');
    await writeFile(path, await zipped(FILES));
    const checked = spawnSync('unzip', ['-t', path], { encoding: 'utf8' });
    expect(checked.stdout).toContain('No errors detected');
    expect(checked.status).toBe(0);
    const text = spawnSync('unzip', ['-p', path, 'index.md'], { encoding: 'utf8' }).stdout;
    expect(text).toBe('# Memories\n');
  } finally {
    await rm(folder, { recursive: true });
  }
});

describe('the limits', () => {
  test(
    '10,000 files fit',
    async () => {
      const { files } = counted(10_000, 'a');
      expect(readZip(await zipped(files))).toHaveLength(10_000);
    },
    MANY_FILES_WAIT,
  );

  test(
    'one file more is refused, and none is taken after it',
    async () => {
      const { files, taken } = counted(10_050, 'a');
      expect(await zipOf(files, DAY, running())).toEqual({ refused: 'too_much' });
      expect(taken.count).toBe(10_001);
    },
    MANY_FILES_WAIT,
  );

  test('32 MB fit', async () => {
    const { files } = counted(32, 'a'.repeat(MEGABYTE));
    expect(readZip(await zipped(files))).toHaveLength(32);
  });

  test('a byte more is refused, and no file is taken after it', async () => {
    const { files, taken } = counted(40, 'a'.repeat(MEGABYTE));
    function* oneByteFirst() {
      yield { name: 'first.md', text: 'a' };
      yield* files;
    }
    expect(await zipOf(oneByteFirst(), DAY, running())).toEqual({ refused: 'too_much' });
    expect(taken.count).toBe(32);
  });

  test('bytes are counted and not characters', async () => {
    const { files, taken } = counted(40, 'ট'.repeat(MEGABYTE));
    expect(await zipOf(files, DAY, running())).toEqual({ refused: 'too_much' });
    expect(taken.count).toBe(11);
  });
});

describe('the signal', () => {
  test('one that has ended already lets no file be taken', async () => {
    const { files, taken } = counted(3, 'a');
    await expect(zipOf(files, DAY, AbortSignal.abort(new Error('closed')))).rejects.toThrow(
      'closed',
    );
    expect(taken.count).toBe(0);
  });

  test('one that ends while a file is packed lets no other be taken', async () => {
    const { files, taken } = counted(3, 'a'.repeat(MEGABYTE));
    const controller = new AbortController();
    const zip = zipOf(files, DAY, controller.signal);
    controller.abort(new Error('closed'));
    await expect(zip).rejects.toThrow('closed');
    expect(taken.count).toBe(1);
  });
});
