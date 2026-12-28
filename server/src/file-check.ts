import { isUtf8 } from 'node:buffer';

export const FILE_BYTES_LIMIT = 7 * 1024 * 1024;
const TEXT_FILE_BYTES_LIMIT = 400_000;
const MAX_PICTURE_SIDE_PIXELS = 3000;

const PNG_SIGNATURE = Buffer.from('\x89PNG\r\n\x1a\n', 'latin1');
const JPEG_SIGNATURE = Buffer.of(0xff, 0xd8, 0xff);
const GIF_EXTENSION = 0x21;
const GIF_FRAME = 0x2c;

type FileCheck = { mediaType: string } | { status: 400 | 413 | 415; refusal: string };
type PictureSize = { width: number; height: number };

/** Goes by the bytes alone, because a file's name and claimed type can be made up. */
export function checkFile(bytes: Buffer): FileCheck {
  if (bytes.length === 0) return { status: 400, refusal: 'An empty file cannot be sent' };
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return checkPicture('image/png', pngSize(bytes));
  if (bytes.subarray(0, 3).equals(JPEG_SIGNATURE)) {
    return checkPicture('image/jpeg', jpegSize(bytes));
  }
  if (['GIF87a', 'GIF89a'].includes(textAt(bytes, 0, 6))) {
    return checkPicture('image/gif', gifSize(bytes));
  }
  if (textAt(bytes, 0, 4) === 'RIFF' && textAt(bytes, 8, 4) === 'WEBP') {
    return checkPicture('image/webp', webpSize(bytes));
  }
  if (textAt(bytes, 0, 5) === '%PDF-') return checkPdf(bytes);
  return checkText(bytes);
}

function checkPicture(mediaType: string, size: PictureSize | undefined): FileCheck {
  // A JPEG may give a height of 0 and its real height only after the picture data.
  if (size === undefined || size.width === 0 || size.height === 0) {
    return { status: 415, refusal: 'This picture cannot be read' };
  }
  if (size.width > MAX_PICTURE_SIDE_PIXELS || size.height > MAX_PICTURE_SIDE_PIXELS) {
    const refusal = `A picture may be at most ${MAX_PICTURE_SIDE_PIXELS} pixels wide and high`;
    return { status: 413, refusal };
  }
  return { mediaType };
}

function checkPdf(bytes: Buffer): FileCheck {
  if (bytes.includes('/Encrypt')) {
    return { status: 415, refusal: 'A PDF with a password cannot be read' };
  }
  return { mediaType: 'application/pdf' };
}

function checkText(bytes: Buffer): FileCheck {
  if (bytes.includes(0) || !isUtf8(bytes)) {
    const refusal =
      'Only pictures (JPEG, PNG, GIF, WebP), PDF files and plain text in UTF-8 can be sent';
    return { status: 415, refusal };
  }
  if (bytes.length > TEXT_FILE_BYTES_LIMIT) {
    return { status: 413, refusal: 'A text file may be at most 400,000 bytes' };
  }
  return { mediaType: 'text/plain' };
}

/** Latin-1 keeps every byte as it is, where ASCII would drop the highest bit. */
function textAt(bytes: Buffer, start: number, length: number): string {
  return bytes.toString('latin1', start, start + length);
}

function pngSize(bytes: Buffer): PictureSize | undefined {
  if (bytes.length < 24 || textAt(bytes, 12, 4) !== 'IHDR') return undefined;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** Goes over every frame, because a browser makes room for one that is larger than the screen. */
function gifSize(bytes: Buffer): PictureSize | undefined {
  if (bytes.length < 10) return undefined;
  let width = bytes.readUInt16LE(6);
  let height = bytes.readUInt16LE(8);
  // A screen without a size is refused, also when a frame has one.
  if (width === 0 || height === 0) return { width, height };

  let position = 13 + gifColorTableLength(bytes[10]);
  while (position < bytes.length) {
    const blockStart = bytes[position];
    if (blockStart === GIF_EXTENSION) {
      position = endOfGifData(bytes, position + 2);
      continue;
    }
    // The end of the picture, or a byte at which a browser stops too.
    if (blockStart !== GIF_FRAME) break;

    if (position + 9 > bytes.length) return undefined;
    width = Math.max(width, bytes.readUInt16LE(position + 1) + bytes.readUInt16LE(position + 5));
    height = Math.max(height, bytes.readUInt16LE(position + 3) + bytes.readUInt16LE(position + 7));
    const tableLength = gifColorTableLength(bytes[position + 9]);
    // One byte before the data tells how it is packed.
    position = endOfGifData(bytes, position + 10 + tableLength + 1);
  }
  return { width, height };
}

/** The highest bit says that there is a table, and the lowest three how many colours it has. */
function gifColorTableLength(flags = 0): number {
  return flags & 0x80 ? 3 * 2 ** ((flags & 0x07) + 1) : 0;
}

/** Each part begins with its length, and one of length 0 is the last. */
function endOfGifData(bytes: Buffer, start: number): number {
  let position = start;
  while (position < bytes.length) {
    const length = bytes.readUInt8(position);
    position += 1 + length;
    if (length === 0) break;
  }
  return position;
}

/** Walks the segments, because a preview picture in the camera data has a frame of its own. */
function jpegSize(bytes: Buffer): PictureSize | undefined {
  let position = 2;
  while (bytes[position] === 0xff) {
    // A marker may have more than one FF before it.
    while (bytes[position] === 0xff) position += 1;
    const marker = bytes[position];
    const segmentStart = position + 1;
    if (marker === undefined || !startsJpegSegment(marker)) return undefined;
    if (segmentStart + 2 > bytes.length) return undefined;

    if (isJpegFrame(marker)) {
      if (segmentStart + 7 > bytes.length) return undefined;
      return {
        width: bytes.readUInt16BE(segmentStart + 5),
        height: bytes.readUInt16BE(segmentStart + 3),
      };
    }

    // The length counts its own two bytes. One below two leads to a byte that starts no marker.
    position = segmentStart + bytes.readUInt16BE(segmentStart);
  }
  return undefined;
}

/** False for D0 to D9, which have no length, for DA, where the picture data starts, and below C0. */
function startsJpegSegment(marker: number): boolean {
  return marker >= 0xc0 && (marker < 0xd0 || marker > 0xda);
}

function isJpegFrame(marker: number): boolean {
  const isTable = marker === 0xc4 || marker === 0xcc;
  const isReserved = marker === 0xc8;
  return marker <= 0xcf && !isTable && !isReserved;
}

function webpSize(bytes: Buffer): PictureSize | undefined {
  const firstChunk = textAt(bytes, 12, 4);
  if (firstChunk === 'VP8 ') return lossyWebpSize(bytes);
  if (firstChunk === 'VP8L') return losslessWebpSize(bytes);
  if (firstChunk === 'VP8X') return extendedWebpSize(bytes);
  return undefined;
}

function lossyWebpSize(bytes: Buffer): PictureSize | undefined {
  if (bytes.length < 30 || textAt(bytes, 23, 3) !== '\x9d\x01\x2a') return undefined;
  // The two highest bits of each side are a scale, not part of the size.
  return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
}

function losslessWebpSize(bytes: Buffer): PictureSize | undefined {
  if (bytes.length < 25 || bytes[20] !== 0x2f) return undefined;
  // Each side is stored less one in 14 bits, the width in the lowest.
  const sides = bytes.readUInt32LE(21);
  return { width: (sides & 0x3fff) + 1, height: ((sides >>> 14) & 0x3fff) + 1 };
}

function extendedWebpSize(bytes: Buffer): PictureSize | undefined {
  if (bytes.length < 30) return undefined;
  return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
}
