import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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
