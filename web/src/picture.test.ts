import { expect, test, vi } from 'vitest';
import { type PictureTools, type Prepared, preparedFile } from './picture.ts';

const LARGEST = 7 * 1024 * 1024;
const PNG_START = '\x89PNG\r\n\x1a\n';
const JPEG = '\xff\xd8\xff\xe1 the camera data and the picture';
const PNG = PNG_START + pngChunk('IHDR', 13) + pngChunk('IDAT', 20) + pngChunk('IEND', 0);
const ANIMATED_PNG = pngWithFrames(2);
const FRAME = webpChunk('ANMF', 20);
const ANIMATED_WEBP = extendedWebp(0x02, webpChunk('ANIM', 6), FRAME, FRAME);
const WEBP = 'RIFF\x40\0\0\0WEBPVP8 \x0a\0\0\0 the picture';
const HEIC = ftyp('heic', 'mif1', 'heic');
const AVIF = ftyp('avif', 'mif1', 'miaf');

const UNREADABLE = { ok: false, sentence: 'This picture cannot be read.' };
const NO_HEIC = {
  ok: false,
  sentence: 'This browser cannot read HEIC, the iPhone’s photo format. Choose it as a JPEG.',
};
const TOO_LARGE = { ok: false, sentence: 'A file may be at most 7 MiB.' };

function pngNumber(number: number) {
  const bytes = [24, 16, 8, 0].map((shift) => (number >>> shift) & 0xff);
  return String.fromCharCode(...bytes);
}

function pngChunk(type: string, length: number) {
  return `${pngNumber(length)}${type}${'x'.repeat(length)}sum.`;
}

function pngWithFrames(frames: number) {
  const mark = `${pngNumber(8)}acTL${pngNumber(frames)}\0\0\0\0sum.`;
  return PNG_START + pngChunk('IHDR', 13) + mark + pngChunk('IDAT', 20);
}

/** The length has its lowest byte first, and an odd one is followed by an empty byte. */
function webpChunk(type: string, length: number) {
  const lengthBytes = [...pngNumber(length)].reverse().join('');
  return `${type}${lengthBytes}${'x'.repeat(length)}${length % 2 === 1 ? '\0' : ''}`;
}

function extendedWebp(flags: number, ...chunks: string[]) {
  const head = `VP8X\x0a\0\0\0${String.fromCharCode(flags)}${'\0'.repeat(9)}`;
  return `RIFF\x40\0\0\0WEBP${head}${chunks.join('')}`;
}

function ftyp(mainBrand: string, ...otherBrands: string[]) {
  const length = String.fromCharCode(16 + 4 * otherBrands.length);
  return `\0\0\0${length}ftyp${mainBrand}\0\0\0\0${otherBrands.join('')}`;
}

/** One byte for each character. */
function chosen(content: string, name = 'chosen', type = '') {
  return new File([Uint8Array.from(content, (letter) => letter.charCodeAt(0))], name, { type });
}

type Drawn = { canvas: HTMLCanvasElement; width: number; height: number; onWhite: boolean };

/** Stands in for the browser, and notes what it was asked for. */
function standIns({
  width = 400,
  height = 300,
  sizes = [],
  ...replaced
}: { width?: number; height?: number; sizes?: number[] } & Partial<PictureTools> = {}) {
  const close = vi.fn();
  const drawn: Drawn[] = [];
  const written: { type: string; quality?: number }[] = [];
  const sizesLeft = [...sizes];
  const tools: PictureTools = {
    decode: vi.fn(async () => ({ width, height, close }) as unknown as ImageBitmap),
    draw(_picture, canvas, onWhite) {
      drawn.push({ canvas, width: canvas.width, height: canvas.height, onWhite });
      return true;
    },
    async write(_canvas, type, quality) {
      written.push({ type, quality });
      return new Blob([new Uint8Array(sizesLeft.shift() ?? 10)], { type });
    },
    ...replaced,
  };
  return { tools, close, drawn, written };
}

function sent(prepared: Prepared) {
  if (!prepared.ok) throw new Error(`Refused: ${prepared.sentence}`);
  return prepared;
}

test('the kind by the first bytes', async () => {
  const drawnAs: [string, string][] = [
    [JPEG, 'image/jpeg'],
    [PNG, 'image/png'],
    [WEBP, 'image/webp'],
    [HEIC, 'image/jpeg'],
    [AVIF, 'image/jpeg'],
    // The main brand alone, and one that only the list of the others names.
    [ftyp('heix'), 'image/jpeg'],
    [ftyp('XXXX', 'miaf', 'heic'), 'image/jpeg'],
  ];
  for (const [content, type] of drawnAs) {
    const { tools, written } = standIns();
    await preparedFile(chosen(content), tools);
    expect(written[0]?.type).toBe(type);
  }

  const kept = [
    'GIF87a the picture',
    'GIF89a the picture',
    '%PDF-1.7',
    'leeks',
    '\xff\xd8',
    'RIFF\x40\0\0\0WAVEfmt ',
    ftyp('isom', 'mp42'),
    'Leeks isheic',
    // A brand after the end of the list is no brand.
    `${ftyp('isom')}heic`,
  ];
  for (const content of kept) {
    const { tools } = standIns();
    const file = chosen(content);
    expect(sent(await preparedFile(file, tools)).bytes).toBe(file);
    expect(tools.decode).not.toHaveBeenCalled();
  }
});

test('a JPEG named .txt is a picture', async () => {
  const { tools, written } = standIns();
  const file = chosen(JPEG, 'notes.txt', 'text/plain');
  const prepared = sent(await preparedFile(file, tools));
  expect(written).toEqual([{ type: 'image/jpeg', quality: 0.9 }]);
  expect(prepared.bytes).not.toBe(file);
  expect(prepared.name).toBe('notes.txt');

  // And a text that calls itself a picture is none.
  const text = chosen('leeks', 'leeks.jpg', 'image/jpeg');
  expect(sent(await preparedFile(text, tools)).bytes).toBe(text);
});

test('animated PNG and WebP', async () => {
  const longProfile = PNG_START + pngChunk('IHDR', 13) + pngChunk('iCCP', 70_000);
  const animated = [
    ANIMATED_PNG,
    longProfile + pngWithFrames(3).slice(PNG_START.length),
    ANIMATED_WEBP,
    extendedWebp(0x1a, webpChunk('ICCP', 70_001), FRAME, webpChunk('ANMF', 301), FRAME),
    extendedWebp(0x02, webpChunk('ANMF', 301), FRAME),
  ];
  for (const content of animated) {
    const { tools } = standIns();
    const file = chosen(content);
    const prepared = sent(await preparedFile(file, tools));
    expect(prepared.bytes).toBe(file);
    expect(prepared.drawing).toBeUndefined();
    expect(tools.decode).not.toHaveBeenCalled();
  }

  const still = [
    `${PNG}${pngChunk('acTL', 8)}`,
    longProfile + pngChunk('IDAT', 20),
    // The letters inside another chunk are no mark.
    `${PNG_START}${pngChunk('IHDR', 13)}\0\0\0\x08tEXtxxxxacTLsum.${pngChunk('IDAT', 20)}`,
    // Cut off before its picture data.
    PNG_START + pngChunk('IHDR', 13),
    // The mark of an animation, but no second frame.
    pngWithFrames(0),
    pngWithFrames(1),
    extendedWebp(0x02),
    extendedWebp(0x0a, FRAME, webpChunk('EXIF', 40)),
    // Camera data and transparency, but no animation.
    extendedWebp(0x18),
    extendedWebp(0x18, FRAME, FRAME),
    // Only the extended form has flags. Here the same byte belongs to the picture.
    `RIFF\x40\0\0\0WEBPVP8 \x0a\0\0\0\x02${'x'.repeat(9)}${FRAME}${FRAME}`,
    // What follows damage is not looked at.
    PNG_START + pngChunk('tEX\0', 4) + ANIMATED_PNG.slice(PNG_START.length),
  ];
  for (const content of still) {
    const { tools } = standIns();
    await preparedFile(chosen(content), tools);
    expect(tools.decode).toHaveBeenCalledTimes(1);
  }
});

test('a damaged picture is not searched to its end', async () => {
  const zeros = '\0'.repeat(100_000);
  for (const content of [PNG_START + zeros, extendedWebp(0x02) + zeros]) {
    const file = chosen(content);
    const slice = vi.spyOn(file, 'slice');
    const { tools } = standIns({ decode: cannotDecode });
    expect(await preparedFile(file, tools)).toEqual(UNREADABLE);
    expect(slice.mock.calls.length).toBeLessThan(5);
  }
});

test('a TIFF is refused', async () => {
  for (const content of ['II*\0 the camera data', 'MM\0* the camera data']) {
    const { tools } = standIns();
    expect(await preparedFile(chosen(content, 'a.dng'), tools)).toEqual(UNREADABLE);
    expect(tools.decode).not.toHaveBeenCalled();
  }
  const text = chosen('II* leeks');
  expect(sent(await preparedFile(text, standIns().tools)).bytes).toBe(text);
});

test('each kind and what is uploaded', async () => {
  const redrawn: [string, string, string, { type: string; quality?: number }][] = [
    [JPEG, 'a.jpeg', 'a.jpeg', { type: 'image/jpeg', quality: 0.9 }],
    [HEIC, 'a.heic', 'a.jpg', { type: 'image/jpeg', quality: 0.9 }],
    [AVIF, 'a.avif', 'a.jpg', { type: 'image/jpeg', quality: 0.9 }],
    [PNG, 'a.png', 'a.png', { type: 'image/png' }],
    [WEBP, 'a.webp', 'a.webp', { type: 'image/webp' }],
  ];
  for (const [content, name, sentName, writing] of redrawn) {
    const { tools, written } = standIns();
    const prepared = sent(await preparedFile(chosen(content, name), tools));
    expect(written).toEqual([writing]);
    expect(prepared.bytes.type).toBe(writing.type);
    expect(prepared.name).toBe(sentName);
  }

  for (const content of ['GIF89a the picture', ANIMATED_PNG, ANIMATED_WEBP, '%PDF-', 'a']) {
    const file = chosen(content, 'a\n.bin');
    expect(await preparedFile(file, standIns().tools)).toEqual({
      ok: true,
      bytes: file,
      name: 'a.bin',
    });
  }

  // A browser that cannot write WebP gives PNG.
  const { tools } = standIns({
    write: async () => new Blob(['drawn'], { type: 'image/png' }),
  });
  const prepared = sent(await preparedFile(chosen(WEBP, 'a.webp'), tools));
  expect(prepared.bytes.type).toBe('image/png');
  expect(prepared.name).toBe('a.png');
});

async function sizeDrawn(width: number, height: number) {
  const { tools, drawn } = standIns({ width, height });
  await preparedFile(chosen(JPEG), tools);
  return [drawn[0]?.width, drawn[0]?.height];
}

test('3001 by 1500 becomes 3000 by 1499 or 1500', async () => {
  const [width, height] = await sizeDrawn(3001, 1500);
  expect(width).toBe(3000);
  expect([1499, 1500]).toContain(height);
  expect(await sizeDrawn(3000, 4000)).toEqual([2250, 3000]);
  // A side never rounds to nothing.
  expect(await sizeDrawn(9000, 1)).toEqual([3000, 1]);
});

test('3000 stays', async () => {
  expect(await sizeDrawn(3000, 1500)).toEqual([3000, 1500]);
  expect(await sizeDrawn(20, 3000)).toEqual([20, 3000]);
  expect(await sizeDrawn(12, 9)).toEqual([12, 9]);
});

test('IMG_4211.HEIC is sent as IMG_4211.jpg', async () => {
  const { tools } = standIns();
  expect(sent(await preparedFile(chosen(JPEG, 'a\n.jpg'), tools)).name).toBe('a.jpg');
  expect(sent(await preparedFile(chosen(HEIC, 'IMG_4211.HEIC'), tools)).name).toBe('IMG_4211.jpg');
  // The new ending keeps the name within its limit.
  const long = sent(await preparedFile(chosen(HEIC, 'a'.repeat(255)), tools)).name;
  expect(long).toBe(`${'a'.repeat(251)}.jpg`);
});

test('a drawn picture comes with a small drawing of it', async () => {
  const { tools, drawn } = standIns({ width: 3000, height: 4000 });
  const { drawing } = sent(await preparedFile(chosen(JPEG), tools));
  expect([drawing?.width, drawing?.height]).toEqual([360, 480]);
  expect(drawn[1]?.canvas).toBe(drawing);

  const small = standIns({ width: 12, height: 9 });
  const ofSmall = sent(await preparedFile(chosen(PNG), small.tools)).drawing;
  expect([ofSmall?.width, ofSmall?.height]).toEqual([12, 9]);
});

async function cannotDecode(): Promise<ImageBitmap> {
  throw new DOMException('The source image could not be decoded.', 'InvalidStateError');
}

test('a picture that cannot be decoded is refused', async () => {
  const { tools } = standIns({ decode: cannotDecode });
  for (const content of [JPEG, PNG, WEBP]) {
    expect(await preparedFile(chosen(content), tools)).toEqual(UNREADABLE);
  }
  for (const content of [HEIC, AVIF, ftyp('mif1')]) {
    expect(await preparedFile(chosen(content), tools)).toEqual(NO_HEIC);
  }
});

test('a picture that cannot be written is refused', async () => {
  const notWritten = standIns({ write: async () => null });
  const notDrawn = standIns({ draw: () => false });
  for (const { tools } of [notWritten, notDrawn]) {
    expect(await preparedFile(chosen(JPEG), tools)).toEqual(UNREADABLE);
    expect(await preparedFile(chosen(HEIC), tools)).toEqual(NO_HEIC);
  }
  expect(notDrawn.written).toEqual([]);

  // The first writing is too large, and the second one fails.
  const { tools } = standIns({
    write: async (_canvas, type) =>
      type === 'image/png' ? new Blob([new Uint8Array(LARGEST + 1)], { type }) : null,
  });
  expect(await preparedFile(chosen(PNG), tools)).toEqual(UNREADABLE);
});

test('no refusal carries bytes', async () => {
  const failing: Partial<PictureTools>[] = [
    { decode: cannotDecode },
    { draw: () => false },
    { write: async () => null },
    { write: async () => new Blob([new Uint8Array(LARGEST + 1)], { type: 'image/jpeg' }) },
  ];
  for (const replaced of failing) {
    for (const content of [JPEG, PNG, WEBP, HEIC, AVIF]) {
      const prepared = await preparedFile(chosen(content), standIns(replaced).tools);
      expect(Object.keys(prepared).sort()).toEqual(['ok', 'sentence']);
      expect(prepared.ok).toBe(false);
    }
  }
});

test('a large picture is drawn once more', async () => {
  const png = standIns({ sizes: [LARGEST + 1, LARGEST] });
  const prepared = sent(await preparedFile(chosen(PNG, 'a.png'), png.tools));
  expect(png.written).toEqual([{ type: 'image/png' }, { type: 'image/jpeg', quality: 0.8 }]);
  expect(png.drawn.slice(0, 2).map(({ onWhite }) => onWhite)).toEqual([false, true]);
  expect(prepared.bytes.type).toBe('image/jpeg');
  expect(prepared.bytes.size).toBe(LARGEST);
  expect(prepared.name).toBe('a.jpg');

  const jpeg = standIns({ sizes: [LARGEST + 1, LARGEST + 1] });
  expect(await preparedFile(chosen(JPEG), jpeg.tools)).toEqual(TOO_LARGE);
  expect(jpeg.written.map(({ quality }) => quality)).toEqual([0.9, 0.8]);

  // Exactly 7 MiB is not too large, so it is drawn once.
  const fits = standIns({ sizes: [LARGEST] });
  expect(sent(await preparedFile(chosen(PNG), fits.tools)).bytes.type).toBe('image/png');
  expect(fits.written).toHaveLength(1);
});

test('7 MiB passes and one byte more does not', async () => {
  for (const start of ['leeks', 'GIF89a']) {
    const { tools } = standIns();
    const fits = new File([start, new Uint8Array(LARGEST - start.length)], 'a');
    expect(sent(await preparedFile(fits, tools)).bytes).toBe(fits);
    const over = new File([start, new Uint8Array(LARGEST - start.length + 1)], 'a');
    expect(await preparedFile(over, tools)).toEqual(TOO_LARGE);
  }

  // A photo is measured after it was drawn again.
  const photo = new File([chosen(JPEG), new Uint8Array(LARGEST)], 'a.jpg');
  expect(sent(await preparedFile(photo, standIns().tools)).bytes.size).toBe(10);
});

test('an empty file', async () => {
  const empty = { ok: false, sentence: 'An empty file cannot be sent.' };
  expect(await preparedFile(chosen('', 'a.jpg', 'image/jpeg'), standIns().tools)).toEqual(empty);
});

test('a file that is gone since it was chosen', async () => {
  const file = chosen(JPEG);
  vi.spyOn(file, 'slice').mockReturnValue({
    arrayBuffer: () => Promise.reject(new DOMException('It is gone.', 'NotReadableError')),
  } as unknown as Blob);
  expect(await preparedFile(file, standIns().tools)).toEqual({
    ok: false,
    sentence: 'This file cannot be read.',
  });
});

test('the canvas keeps its size until it is written', async () => {
  const { tools } = standIns({
    async write(canvas, type) {
      await Promise.resolve();
      return new Blob([`${canvas.width} by ${canvas.height}`], { type });
    },
  });
  expect(await sent(await preparedFile(chosen(JPEG), tools)).bytes.text()).toBe('400 by 300');
});

test('a decoded picture is let go, also after a failure', async () => {
  const cases = [
    standIns(),
    standIns({ sizes: [LARGEST + 1, 10] }),
    standIns({ sizes: [LARGEST + 1, LARGEST + 1] }),
    standIns({ write: async () => null }),
  ];
  for (const { tools, close, drawn } of cases) {
    const prepared = await preparedFile(chosen(JPEG), tools);
    expect(close).toHaveBeenCalledTimes(1);
    const small = prepared.ok ? prepared.drawing : undefined;
    const full = drawn.filter(({ canvas }) => canvas !== small);
    expect(full.length).toBeGreaterThan(0);
    for (const { canvas } of full) expect([canvas.width, canvas.height]).toEqual([0, 0]);
  }

  const canvases: HTMLCanvasElement[] = [];
  const notDrawn = standIns({
    draw(_picture, canvas) {
      canvases.push(canvas);
      return false;
    },
  });
  await preparedFile(chosen(JPEG), notDrawn.tools);
  expect(notDrawn.close).toHaveBeenCalledTimes(1);
  expect(canvases.map(({ width, height }) => [width, height])).toEqual([[0, 0]]);
});
