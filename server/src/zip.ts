import { promisify } from 'node:util';
import { crc32, deflateRaw } from 'node:zlib';

const MOST_FILES = 10_000;
// Of the texts before they are packed.
const MOST_BYTES = 32 * 1024 * 1024;

const FILE_SIGNATURE = 0x04034b50;
const DIRECTORY_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
// Version 2.0 of the format, the first with packed files.
const FORMAT_VERSION = 20;
const NAME_IS_UTF8 = 0x0800;
const PACKED_BY_DEFLATE = 8;

const pack = promisify(deflateRaw);

export type FileForZip = { name: string; text: string };

/**
 * A zip in memory, each file with the date of `day`, such as `2026-12-30`. Rejects with the reason
 * of the signal once that has ended. Whether there is one file too many shows only when it is taken,
 * so that one is taken, but it is not packed and none is taken after it.
 */
export async function zipOf(
  files: Iterable<FileForZip>,
  day: string,
  signal: AbortSignal,
): Promise<Buffer | { refused: 'too_much' }> {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let fileCount = 0;
  let textBytes = 0;
  let place = 0;

  signal.throwIfAborted();
  for (const { name, text } of files) {
    fileCount += 1;
    textBytes += Buffer.byteLength(text);
    if (fileCount > MOST_FILES || textBytes > MOST_BYTES) return { refused: 'too_much' };

    const nameBytes = Buffer.from(name);
    const content = Buffer.from(text);
    const packed = await pack(content);
    const details = fileDetails({ nameBytes, content, packed, day });
    const start = Buffer.concat([numbers([4, FILE_SIGNATURE]), details, nameBytes]);
    parts.push(start, packed);
    directory.push(directoryEntry(details, nameBytes, place));
    place += start.length + packed.length;
    // Before the loop takes the next file, which is made only then.
    signal.throwIfAborted();
  }

  const directoryBytes = Buffer.concat(directory);
  const end = numbers(
    [4, END_SIGNATURE],
    // The number of this disk, and of the one on which the directory starts.
    [2, 0],
    [2, 0],
    // The files on this disk, and on all.
    [2, fileCount],
    [2, fileCount],
    [4, directoryBytes.length],
    [4, place],
    // The length of a comment.
    [2, 0],
  );
  return Buffer.concat([...parts, directoryBytes, end]);
}

/** What stands both before a file and in the directory at the end. */
function fileDetails({
  nameBytes,
  content,
  packed,
  day,
}: {
  nameBytes: Buffer;
  content: Buffer;
  packed: Buffer;
  day: string;
}): Buffer {
  return numbers(
    [2, FORMAT_VERSION],
    [2, NAME_IS_UTF8],
    [2, PACKED_BY_DEFLATE],
    // The time, midnight.
    [2, 0],
    [2, zipDate(day)],
    [4, crc32(content)],
    [4, packed.length],
    [4, content.length],
    [2, nameBytes.length],
    // The length of extra members.
    [2, 0],
  );
}

function directoryEntry(details: Buffer, nameBytes: Buffer, place: number): Buffer {
  const madeBy = numbers([4, DIRECTORY_SIGNATURE], [2, FORMAT_VERSION]);
  const whereItIs = numbers(
    // The length of a comment, the number of the disk, and what kind of file it is.
    [2, 0],
    [2, 0],
    [2, 0],
    [4, 0],
    [4, place],
  );
  return Buffer.concat([madeBy, details, whereItIs, nameBytes]);
}

/** The format counts the years from 1980. */
function zipDate(day: string): number {
  const [year = 0, month = 0, date = 0] = day.split('-').map(Number);
  return ((year - 1980) << 9) | (month << 5) | date;
}

/** Writes each number in so many bytes, the lowest byte first. */
function numbers(...fields: [bytes: 2 | 4, value: number][]): Buffer {
  const written = Buffer.alloc(fields.reduce((sum, [bytes]) => sum + bytes, 0));
  let place = 0;
  for (const [bytes, value] of fields) place = written.writeUIntLE(value, place, bytes);
  return written;
}
