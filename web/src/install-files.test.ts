import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { expect, test } from 'vitest';

const webFolder = join(import.meta.dirname, '..');
const publicFolder = join(webFolder, 'public');

function readPage(): Document {
  const html = readFileSync(join(webFolder, 'index.html'), 'utf8');
  return new DOMParser().parseFromString(html, 'text/html');
}

function attribute(selector: string, name: string): string | null | undefined {
  return readPage().querySelector(selector)?.getAttribute(name);
}

// The first chunk of a PNG begins at byte 12 with its name, then the width and the height.
function sizeOfPng(name: string): string {
  const file = readFileSync(join(publicFolder, name));
  expect(file.toString('latin1', 1, 4)).toBe('PNG');
  expect(file.toString('latin1', 12, 16)).toBe('IHDR');
  return `${file.readUInt32BE(16)}x${file.readUInt32BE(20)}`;
}

/** The neighbour nearest to `left + up - upLeft`, as filter 4 of the PNG format asks. */
function paethNeighbour(left: number, up: number, upLeft: number): number {
  const target = left + up - upLeft;
  const toLeft = Math.abs(target - left);
  const toUp = Math.abs(target - up);
  const toUpLeft = Math.abs(target - upLeft);
  if (toLeft <= toUp && toLeft <= toUpLeft) return left;
  if (toUp <= toUpLeft) return up;
  return upLeft;
}

/** The colour at a place given in hundredths of the width and height, from a PNG of 8 bits a channel. */
function colorInPng(name: string, x: number, y: number): string {
  const file = readFileSync(join(publicFolder, name));
  const size = file.readUInt32BE(16);
  // 2 is RGB and 6 has the alpha as well.
  const bytes = file[25] === 6 ? 4 : 3;
  const packed: Buffer[] = [];
  for (let at = 8; at < file.length; at += file.readUInt32BE(at) + 12) {
    if (file.toString('latin1', at + 4, at + 8) !== 'IDAT') continue;
    packed.push(file.subarray(at + 8, at + 8 + file.readUInt32BE(at)));
  }
  const data = inflateSync(Buffer.concat(packed));
  const width = size * bytes;
  let row = new Uint8Array(width);
  for (let line = 0; line <= Math.floor((y * size) / 100); line += 1) {
    const above = row;
    const start = line * (width + 1);
    const filter = data[start];
    row = data.slice(start + 1, start + 1 + width);
    for (let i = 0; i < width; i += 1) {
      const left = row[i - bytes] ?? 0;
      const up = above[i] ?? 0;
      let guess = 0;
      if (filter === 1) guess = left;
      if (filter === 2) guess = up;
      if (filter === 3) guess = Math.floor((left + up) / 2);
      if (filter === 4) guess = paethNeighbour(left, up, above[i - bytes] ?? 0);
      row[i] = (row[i] ?? 0) + guess;
    }
  }
  const at = Math.floor((x * size) / 100) * bytes;
  return `#${Buffer.from(row.subarray(at, at + 3)).toString('hex')}`;
}

test('the page reaches the screen edges and can still be zoomed', () => {
  const viewport = attribute('meta[name="viewport"]', 'content');
  expect(viewport).toContain('viewport-fit=cover');
  expect(viewport).not.toMatch(/maximum-scale|minimum-scale|user-scalable/);
});

test('the browser around the page is dark whatever the setting of the device', () => {
  expect(attribute('meta[name="color-scheme"]', 'content')).toBe('dark');
  expect(readPage().querySelectorAll('meta[name="theme-color"]')).toHaveLength(1);
  expect(attribute('meta[name="theme-color"]', 'content')).toBe('#110c19');
  expect(attribute('meta[name="theme-color"]', 'media')).toBeNull();
});

test('the page links the manifest, fetched with the login, and both icons', () => {
  expect(attribute('link[rel="manifest"]', 'href')).toBe('/manifest.webmanifest');
  expect(attribute('link[rel="manifest"]', 'crossorigin')).toBe('use-credentials');
  expect(attribute('link[rel="apple-touch-icon"]', 'href')).toBe('/apple-touch-icon.png');
  expect(attribute('link[rel="icon"]', 'href')).toBe('/favicon.svg');
  expect(attribute('link[rel="icon"]', 'type')).toBe('image/svg+xml');
  expect(existsSync(join(publicFolder, 'apple-touch-icon.png'))).toBe(true);
  expect(existsSync(join(publicFolder, 'favicon.svg'))).toBe(true);
});

test('the page has no inline script or style, which the server policy refuses', () => {
  const page = readPage();
  expect(page.querySelectorAll('script:not([src])')).toHaveLength(0);
  expect(page.querySelectorAll('style, [style]')).toHaveLength(0);
});

test('the manifest installs Gengar as its own window, with icons that exist', () => {
  const text = readFileSync(join(publicFolder, 'manifest.webmanifest'), 'utf8');
  const manifest = JSON.parse(text) as {
    icons: { src: string; sizes: string; type: string; purpose?: string }[];
  };
  expect(manifest).toMatchObject({
    name: 'Gengar',
    short_name: 'Gengar',
    display: 'standalone',
    start_url: '/',
    background_color: '#110c19',
    theme_color: '#110c19',
  });
  expect(manifest.icons.map((icon) => [icon.sizes, icon.purpose ?? 'any'])).toEqual([
    ['192x192', 'any'],
    ['512x512', 'any'],
    ['512x512', 'maskable'],
  ]);
  for (const icon of manifest.icons) {
    expect(icon.type).toBe('image/png');
    expect(sizeOfPng(icon.src)).toBe(icon.sizes);
  }
});

test('the icon of an iPhone is 180 px wide and high', () => {
  expect(sizeOfPng('apple-touch-icon.png')).toBe('180x180');
});

test('the icon in the browser has the violet and the red of the page', () => {
  const icon = readFileSync(join(publicFolder, 'favicon.svg'), 'utf8');
  const fills = [...icon.matchAll(/fill="([^"]+)"/g)].map(([, fill]) => fill);
  expect(fills).toEqual(['#110c19', '#b896f4', '#b896f4', '#e8364e']);
});

test.each(['icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'])(
  '%s shows the same mark as the icon in the browser',
  (name) => {
    expect(colorInPng(name, 50, 10)).toBe('#110c19');
    expect(colorInPng(name, 50, 38)).toBe('#b896f4');
    expect(colorInPng(name, 40, 62)).toBe('#b896f4');
    expect(colorInPng(name, 69, 62)).toBe('#e8364e');
  },
);

test('only the built page registers the worker, whose files exist', () => {
  const start = readFileSync(join(import.meta.dirname, 'main.tsx'), 'utf8');
  expect(start).toContain('if (import.meta.env.PROD) void registerWorker();');
  const worker = readFileSync(join(publicFolder, 'service-worker.js'), 'utf8');
  const [, icon] = worker.match(/const ICON = '\/([^']+)';/) ?? [];
  expect(sizeOfPng(icon ?? '')).toBe('192x192');
});
