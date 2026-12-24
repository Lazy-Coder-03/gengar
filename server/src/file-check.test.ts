import { expect, test } from 'vitest';
import { checkFile, FILE_BYTES_LIMIT } from './file-check.ts';

const wrongType = {
  status: 415,
  refusal: 'Only pictures (JPEG, PNG, GIF, WebP), PDF files and plain text in UTF-8 can be sent',
};
const unreadablePicture = { status: 415, refusal: 'This picture cannot be read' };
const largePicture = {
  status: 413,
  refusal: 'A picture may be at most 3000 pixels wide and high',
};

/** Text stands for its Latin-1 bytes, a number for one byte. */
function bytesOf(...parts: (string | number | Buffer)[]): Buffer {
  return Buffer.concat(
    parts.map((part) => {
      if (typeof part === 'number') return Buffer.of(part);
      return typeof part === 'string' ? Buffer.from(part, 'latin1') : part;
    }),
  );
}

function bigEndian(value: number, byteCount: number): Buffer {
  const bytes = Buffer.alloc(byteCount);
  bytes.writeUIntBE(value, 0, byteCount);
  return bytes;
}

function littleEndian(value: number, byteCount: number): Buffer {
  const bytes = Buffer.alloc(byteCount);
  bytes.writeUIntLE(value, 0, byteCount);
  return bytes;
}

// Each picture ends with the last byte of its size, so one byte less is cut short.

function png(width: number, height: number): Buffer {
  const signature = bytesOf(0x89, 'PNG\r\n', 0x1a, '\n');
  return bytesOf(signature, bigEndian(13, 4), 'IHDR', bigEndian(width, 4), bigEndian(height, 4));
}

function gif(width: number, height: number, version = '89a'): Buffer {
  return bytesOf('GIF', version, littleEndian(width, 2), littleEndian(height, 2));
}

function jpegSegment(marker: number, content: Buffer): Buffer {
  return bytesOf(0xff, marker, bigEndian(content.length + 2, 2), content);
}

function jpegFrame(width: number, height: number, marker = 0xc0): Buffer {
  return bytesOf(0xff, marker, 0, 17, 8, bigEndian(height, 2), bigEndian(width, 2));
}

function jpeg(width: number, height: number): Buffer {
  const applicationData = jpegSegment(0xe0, bytesOf('JFIF', 0));
  return bytesOf(0xff, 0xd8, applicationData, jpegFrame(width, height));
}

function webp(chunk: string, content: Buffer): Buffer {
  const size = littleEndian(content.length, 4);
  return bytesOf('RIFF', littleEndian(content.length + 12, 4), 'WEBP', chunk, size, content);
}

function lossyWebp(width: number, height: number): Buffer {
  const startCode = bytesOf(0x9d, 0x01, 0x2a);
  const sides = bytesOf(littleEndian(width, 2), littleEndian(height, 2));
  return webp('VP8 ', bytesOf(0x10, 0, 0, startCode, sides));
}

function losslessWebp(width: number, height: number): Buffer {
  // The two bits above the height tell of transparency and are set here.
  const sides = width - 1 + (height - 1) * 2 ** 14 + 2 ** 28;
  return webp('VP8L', bytesOf(0x2f, littleEndian(sides, 4)));
}

function extendedWebp(width: number, height: number): Buffer {
  const sides = bytesOf(littleEndian(width - 1, 3), littleEndian(height - 1, 3));
  return webp('VP8X', bytesOf(0x10, 0, 0, 0, sides));
}

const pictures = [
  { kind: 'PNG', mediaType: 'image/png', build: png, signatureBytes: 8 },
  { kind: 'GIF', mediaType: 'image/gif', build: gif, signatureBytes: 6 },
  { kind: 'JPEG', mediaType: 'image/jpeg', build: jpeg, signatureBytes: 3 },
  { kind: 'lossy WebP', mediaType: 'image/webp', build: lossyWebp, signatureBytes: 12 },
  { kind: 'lossless WebP', mediaType: 'image/webp', build: losslessWebp, signatureBytes: 12 },
  { kind: 'extended WebP', mediaType: 'image/webp', build: extendedWebp, signatureBytes: 12 },
];

test('the limit for a whole file is 7 MiB', () => {
  expect(FILE_BYTES_LIMIT).toBe(7_340_032);
});

test.each(pictures)('a $kind passes up to 3000 pixels a side', ({ mediaType, build }) => {
  expect(checkFile(build(3000, 3000))).toEqual({ mediaType });
  expect(checkFile(build(1, 1))).toEqual({ mediaType });
  expect(checkFile(build(3001, 10))).toEqual(largePicture);
  expect(checkFile(build(10, 3001))).toEqual(largePicture);
});

test.each(pictures)('a $kind cut short at any byte is refused', ({ build, signatureBytes }) => {
  const whole = build(20, 10);
  for (let length = 1; length < whole.length; length++) {
    const result = checkFile(whole.subarray(0, length));
    if (length >= signatureBytes) expect(result).toEqual(unreadablePicture);
    else expect(result).not.toHaveProperty('mediaType', expect.stringMatching('image/'));
  }
});

test.each(pictures)('a $kind with any one byte changed never throws', ({ build }) => {
  const whole = build(20, 10);
  for (let position = 0; position < whole.length; position++) {
    for (const value of [0, 1, 0x7f, 0xff]) {
      const changed = Buffer.from(whole);
      changed[position] = value;
      expect(() => checkFile(changed)).not.toThrow();
    }
  }
});

test.each([
  { kind: 'PNG', build: png },
  { kind: 'GIF', build: gif },
  { kind: 'JPEG', build: jpeg },
  { kind: 'lossy WebP', build: lossyWebp },
])('a $kind with a side of 0 is refused', ({ build }) => {
  expect(checkFile(build(0, 10))).toEqual(unreadablePicture);
  expect(checkFile(build(10, 0))).toEqual(unreadablePicture);
});

test('both versions of a GIF are pictures, and no other', () => {
  expect(checkFile(gif(20, 10, '87a'))).toEqual({ mediaType: 'image/gif' });
  expect(checkFile(gif(20, 10, '88a'))).toEqual(wrongType);
});

test('a PNG that does not start with its header chunk is refused', () => {
  const changed = png(20, 10);
  changed.write('IDAT', 12, 'latin1');
  expect(checkFile(changed)).toEqual(unreadablePicture);
});

test.each([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf])(
  'a JPEG frame with marker %i gives the size',
  (marker) => {
    const picture = (width: number) => bytesOf(0xff, 0xd8, jpegFrame(width, 10, marker));
    expect(checkFile(picture(3000))).toEqual({ mediaType: 'image/jpeg' });
    expect(checkFile(picture(3001))).toEqual(largePicture);
  },
);

test.each([
  { name: 'a Huffman table', marker: 0xc4 },
  { name: 'the reserved marker', marker: 0xc8 },
  { name: 'an arithmetic coding table', marker: 0xcc },
  { name: 'a quantization table', marker: 0xdb },
  { name: 'application data', marker: 0xe1 },
])('a frame inside $name of a JPEG is not its size', ({ marker }) => {
  const segment = jpegSegment(marker, jpegFrame(3001, 3001));
  const picture = bytesOf(0xff, 0xd8, segment, jpegFrame(20, 10));
  expect(checkFile(picture)).toEqual({ mediaType: 'image/jpeg' });
  expect(checkFile(bytesOf(0xff, 0xd8, segment))).toEqual(unreadablePicture);
});

test('a JPEG may have fill bytes before a marker', () => {
  const picture = (width: number) => bytesOf(0xff, 0xd8, 0xff, 0xff, jpegFrame(width, 10));
  expect(checkFile(picture(3000))).toEqual({ mediaType: 'image/jpeg' });
  expect(checkFile(picture(3001))).toEqual(largePicture);
  expect(checkFile(bytesOf(0xff, 0xd8, 0xff, 0xff, 0xff))).toEqual(unreadablePicture);
});

test.each([
  { name: 'a segment shorter than its own length field', before: bytesOf(0xff, 0xe0, 0, 1) },
  { name: 'a segment that runs past the end', before: bytesOf(0xff, 0xe0, 0xff, 0xff) },
  { name: 'a byte that starts no marker', before: bytesOf(0xff, 0xe0, 0, 2, 0xe0, 0, 2) },
  { name: 'a marker below the frame markers', before: bytesOf(0xff, 0xbf, 0, 2) },
  { name: 'a restart marker', before: bytesOf(0xff, 0xd0, 0, 2) },
  { name: 'the picture data', before: bytesOf(0xff, 0xda, 0, 2) },
])('a JPEG with $name before its frame is refused', ({ before }) => {
  expect(checkFile(bytesOf(0xff, 0xd8, before, jpegFrame(20, 10)))).toEqual(unreadablePicture);
});

test('the scale bits of a lossy WebP are not part of its size', () => {
  expect(checkFile(lossyWebp(0x4000 + 3000, 0xc000 + 3000))).toEqual({ mediaType: 'image/webp' });
  expect(checkFile(lossyWebp(0x4000 + 3001, 10))).toEqual(largePicture);
});

test('a side of an extended WebP is read from all three of its bytes', () => {
  expect(checkFile(extendedWebp(65_537, 10))).toEqual(largePicture);
  expect(checkFile(extendedWebp(10, 65_537))).toEqual(largePicture);
});

test.each([
  { name: 'a lossy frame without its start code', picture: lossyWebp(20, 10), position: 23 },
  { name: 'a lossless frame without its signature', picture: losslessWebp(20, 10), position: 20 },
  { name: 'an unknown first chunk', picture: extendedWebp(20, 10), position: 15 },
])('a WebP with $name is refused', ({ picture, position }) => {
  picture[position] = 0;
  expect(checkFile(picture)).toEqual(unreadablePicture);
});

test('a PDF passes unless it is encrypted', () => {
  expect(checkFile(bytesOf('%PDF-1.7\n', 0xe2, 0, '\n%%EOF'))).toEqual({
    mediaType: 'application/pdf',
  });
  expect(checkFile(bytesOf('%PDF-1.7\n', 0, 'trailer << /Encrypt 5 0 R >>'))).toEqual({
    status: 415,
    refusal: 'A PDF with a password cannot be read',
  });
});

test.each([
  { name: 'accented text', text: 'Grüße, 世界 🙂\n' },
  { name: 'an SVG', text: '<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>' },
  { name: 'an HTML document', text: '<!doctype html><script>alert(1)</script>' },
  { name: 'text about encryption', text: '/Encrypt %PDF-1.7' },
])('$name is plain text', ({ text }) => {
  expect(checkFile(Buffer.from(text))).toEqual({ mediaType: 'text/plain' });
});

test.each([
  { name: 'a ZIP', bytes: bytesOf('PK', 3, 4, 20, 0, 0, 0) },
  { name: 'a Linux executable', bytes: bytesOf(0x7f, 'ELF', 2, 1, 1, 0) },
  { name: 'a Windows executable', bytes: bytesOf('MZ', 0x90, 0, 3, 0) },
  { name: 'UTF-16 text', bytes: Buffer.from('\ufeffHello', 'utf16le') },
  { name: 'text with a NUL', bytes: Buffer.from('Hello\0') },
  { name: 'Latin-1 text', bytes: bytesOf('caf', 0xe9, '!') },
  { name: 'text cut inside a character', bytes: Buffer.from('世').subarray(0, 2) },
  { name: 'a WAV file', bytes: bytesOf('RIFF', 4, 0, 0, 0, 'WAVE') },
  { name: 'WebP letters without RIFF', bytes: bytesOf('RIFX', 4, 0, 0, 0, 'WEBP') },
])('$name is refused', ({ bytes }) => {
  expect(checkFile(bytes)).toEqual(wrongType);
});

test('a signature that is not at the start does not count', () => {
  expect(checkFile(bytesOf(0, png(20, 10)))).toEqual(wrongType);
  expect(checkFile(bytesOf(' ', jpeg(20, 10)))).toEqual(wrongType);
});

test('an empty file is refused', () => {
  expect(checkFile(Buffer.alloc(0))).toEqual({
    status: 400,
    refusal: 'An empty file cannot be sent',
  });
});

test('a text file passes up to 400,000 bytes', () => {
  expect(checkFile(Buffer.alloc(400_000, 'a'))).toEqual({ mediaType: 'text/plain' });
  expect(checkFile(Buffer.alloc(400_001, 'a'))).toEqual({
    status: 413,
    refusal: 'A text file may be at most 400,000 bytes',
  });
  expect(checkFile(Buffer.alloc(400_001))).toEqual(wrongType);
});
