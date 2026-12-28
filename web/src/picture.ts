import { isDroppedFolder } from './dropped-files.ts';
import { cleanName, withEnding } from './file-words.ts';

const LARGEST_FILE_BYTES = 7 * 1024 * 1024;
const LONGEST_SIDE_PIXELS = 3000;
const LONGEST_DRAWING_SIDE_PIXELS = 480;

const JPEG = 'image/jpeg';
const PNG = 'image/png';
const WEBP = 'image/webp';
// Stands for HEIC and AVIF too: they are one file format, and all three are sent as JPEG.
const HEIF = 'image/heif';
const TIFF = 'image/tiff';

const PNG_SIGNATURE = '\x89PNG\r\n\x1a\n';
const JPEG_SIGNATURE = '\xff\xd8\xff';
const TIFF_SIGNATURES = ['II*\0', 'MM\0*'];
// Every chunk of a PNG or a WebP has such a type. Anything else is damage, and there the walk ends.
const CHUNK_TYPE = /^[A-Za-z0-9 ]{4}$/;
const WEBP_ANIMATION_FLAG = 0x02;
const HEIF_BRANDS = [
  ...['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs'],
  ...['mif1', 'msf1', 'avif', 'avis'],
];

// Room for the list of brands a HEIC file starts with. Every other kind shows itself sooner.
const FIRST_BYTES = 512;

type StillPictureType = typeof JPEG | typeof PNG | typeof WEBP | typeof HEIF | typeof TIFF;
type Refusal = { ok: false; sentence: string };

export type Prepared =
  { ok: true; bytes: Blob; name: string; drawing?: HTMLCanvasElement } | Refusal;

/** What the browser does with a picture. */
export type PictureTools = {
  /** Gives the picture turned the way its camera data says, and rejects when it cannot be read. */
  decode(file: Blob): Promise<ImageBitmap>;
  /** Fills the canvas with the picture. False when the browser has no room for the canvas. */
  draw(picture: ImageBitmap, canvas: HTMLCanvasElement, onWhite: boolean): boolean;
  /** Null when the canvas cannot be written. The bytes name the type the browser really wrote. */
  write(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null>;
};

const BROWSER_TOOLS: PictureTools = {
  decode(file) {
    return createImageBitmap(file, { imageOrientation: 'from-image' });
  },

  draw(picture, canvas, onWhite) {
    const context = canvas.getContext('2d');
    if (!context) return false;
    if (onWhite) {
      context.fillStyle = 'white';
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    context.imageSmoothingQuality = 'high';
    context.drawImage(picture, 0, 0, canvas.width, canvas.height);
    return true;
  },

  write(canvas, type, quality) {
    return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  },
};

/**
 * What is uploaded for a chosen file. A still picture is drawn again, which leaves the place it was
 * taken and all other camera data behind. One that cannot be drawn again is refused, never sent as
 * it was.
 */
export async function preparedFile(
  file: File,
  tools: PictureTools = BROWSER_TOOLS,
): Promise<Prepared> {
  if (isDroppedFolder(file)) return refusal('A folder cannot be sent.');
  if (file.size === 0) return refusal('An empty file cannot be sent.');

  let pictureType: StillPictureType | undefined;
  try {
    pictureType = await stillPictureType(file);
  } catch {
    // The file was moved, changed or taken away after it was chosen.
    return refusal('This file cannot be read.');
  }
  // The server takes no TIFF, and camera files of this kind hold the place too, so none is sent.
  if (pictureType === TIFF) return unreadable(pictureType);
  if (pictureType) return redrawnPicture(file, pictureType, tools);

  if (file.size > LARGEST_FILE_BYTES) return tooLarge();
  return { ok: true, bytes: file, name: cleanName(file.name) };
}

async function redrawnPicture(
  file: File,
  pictureType: StillPictureType,
  tools: PictureTools,
): Promise<Prepared> {
  let picture: ImageBitmap;
  try {
    picture = await tools.decode(file);
  } catch {
    return unreadable(pictureType);
  }

  try {
    const bytes = await redrawnBytes(picture, pictureType, tools);
    if (!bytes) return unreadable(pictureType);
    if (bytes.size > LARGEST_FILE_BYTES) return tooLarge();
    return {
      ok: true,
      bytes,
      name: sentName(file.name, pictureType, bytes.type),
      drawing: smallDrawing(picture, tools),
    };
  } finally {
    // A large photo would else stay in memory until the browser clears up by itself.
    picture.close();
  }
}

async function redrawnBytes(
  picture: ImageBitmap,
  pictureType: StillPictureType,
  tools: PictureTools,
): Promise<Blob | null> {
  const bytes = await firstRedrawing(picture, pictureType, tools);
  if (!bytes || bytes.size <= LARGEST_FILE_BYTES) return bytes;
  return writtenAs(JPEG, 0.8, picture, tools);
}

function firstRedrawing(picture: ImageBitmap, pictureType: StillPictureType, tools: PictureTools) {
  if (pictureType === PNG || pictureType === WEBP) {
    return writtenAs(pictureType, undefined, picture, tools);
  }
  return writtenAs(JPEG, 0.9, picture, tools);
}

async function writtenAs(
  type: string,
  quality: number | undefined,
  picture: ImageBitmap,
  tools: PictureTools,
): Promise<Blob | null> {
  const canvas = canvasFor(picture, LONGEST_SIDE_PIXELS);
  try {
    // JPEG has no transparency, and the browser would make those parts black.
    if (!tools.draw(picture, canvas, type === JPEG)) return null;
    return await tools.write(canvas, type, quality);
  } finally {
    // Without a size the canvas gives its memory back at once.
    canvas.width = 0;
    canvas.height = 0;
  }
}

function smallDrawing(picture: ImageBitmap, tools: PictureTools): HTMLCanvasElement | undefined {
  const canvas = canvasFor(picture, LONGEST_DRAWING_SIDE_PIXELS);
  return tools.draw(picture, canvas, false) ? canvas : undefined;
}

/** In the picture's proportions, and never larger than the picture. */
function canvasFor(picture: ImageBitmap, longestSide: number): HTMLCanvasElement {
  const scale = Math.min(1, longestSide / Math.max(picture.width, picture.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(picture.width * scale));
  canvas.height = Math.max(1, Math.round(picture.height * scale));
  return canvas;
}

function sentName(name: string, pictureType: StillPictureType, sentType: string): string {
  const clean = cleanName(name);
  if (sentType === pictureType) return clean;
  const ending = sentType === JPEG ? 'jpg' : sentType.replace('image/', '');
  // The new ending can make a long name too long again.
  return cleanName(withEnding(clean, ending));
}

function unreadable(pictureType: StillPictureType): Refusal {
  if (pictureType !== HEIF) return refusal('This picture cannot be read.');
  return refusal('This browser cannot read HEIC, the iPhone’s photo format. Choose it as a JPEG.');
}

function tooLarge(): Refusal {
  return refusal('A file may be at most 7 MiB.');
}

function refusal(sentence: string): Refusal {
  return { ok: false, sentence };
}

/**
 * The type of a picture that is to be drawn again. Undefined for every file that goes as it is: a
 * GIF or another animated picture, which drawing would leave with one frame, and all that is no
 * picture. Goes by the bytes alone, because a file's name and claimed type can be wrong.
 */
async function stillPictureType(file: File): Promise<StillPictureType | undefined> {
  const start = await bytesAt(file, 0, FIRST_BYTES);
  if (textAt(start, 0, 3) === JPEG_SIGNATURE) return JPEG;
  if (textAt(start, 0, 8) === PNG_SIGNATURE) return (await isAnimatedPng(file)) ? undefined : PNG;
  if (textAt(start, 0, 4) === 'RIFF' && textAt(start, 8, 4) === 'WEBP') {
    return (await isAnimatedWebp(file, start)) ? undefined : WEBP;
  }
  if (isHeif(start)) return HEIF;
  if (TIFF_SIGNATURES.includes(textAt(start, 0, 4))) return TIFF;
  return undefined;
}

/**
 * Walks the chunks, because a colour profile or camera data of any length can come first. One frame
 * is a still picture, whatever the mark says.
 */
async function isAnimatedPng(file: File): Promise<boolean> {
  let position = PNG_SIGNATURE.length;
  while (position < file.size) {
    const chunk = await bytesAt(file, position, 12);
    const type = textAt(chunk, 4, 4);
    // The data of this chunk starts with the number of frames.
    if (type === 'acTL') return numberAt(chunk, 8) > 1;
    // After the picture data the mark no longer counts, and browsers show a still picture.
    if (type === 'IDAT' || !CHUNK_TYPE.test(type)) return false;
    // The length leaves out itself, the type and the checksum, of 4 bytes each.
    position += 12 + numberAt(chunk, 0);
  }
  return false;
}

/** The mark alone does not count: a program can write it for a photo of one frame. */
async function isAnimatedWebp(file: File, start: Uint8Array): Promise<boolean> {
  const flags = start[20] ?? 0;
  if (textAt(start, 12, 4) !== 'VP8X' || (flags & WEBP_ANIMATION_FLAG) === 0) return false;

  let frames = 0;
  let position = 12;
  while (position < file.size) {
    const chunk = await bytesAt(file, position, 8);
    const type = textAt(chunk, 0, 4);
    if (!CHUNK_TYPE.test(type)) return false;
    if (type === 'ANMF') frames += 1;
    if (frames > 1) return true;
    // Unlike in a PNG, the length has its lowest byte first. An odd one is filled up to an even one.
    const length = numberAt(chunk.slice(4).reverse(), 0);
    position += 8 + length + (length % 2);
  }
  return false;
}

/** Such a file starts with a list of the formats it keeps to: its main one, then all the others. */
function isHeif(start: Uint8Array): boolean {
  if (textAt(start, 4, 4) !== 'ftyp') return false;
  if (HEIF_BRANDS.includes(textAt(start, 8, 4))) return true;
  const listEnd = Math.min(numberAt(start, 0), start.length);
  for (let position = 16; position < listEnd; position += 4) {
    if (HEIF_BRANDS.includes(textAt(start, position, 4))) return true;
  }
  return false;
}

async function bytesAt(file: File, position: number, length: number): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(position, position + length).arrayBuffer());
}

/** One character for each byte, whatever its value. */
function textAt(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

/** A whole number of 4 bytes, the highest first. Bytes past the end count as 0. */
function numberAt(bytes: Uint8Array, start: number): number {
  let number = 0;
  for (let index = start; index < start + 4; index += 1)
    number = number * 256 + (bytes[index] ?? 0);
  return number;
}
