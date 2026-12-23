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

test('the page reaches the screen edges and can still be zoomed', () => {
  const viewport = attribute('meta[name="viewport"]', 'content');
  expect(viewport).toContain('viewport-fit=cover');
  expect(viewport).not.toMatch(/maximum-scale|minimum-scale|user-scalable/);
});

test('the page follows the phone into light and dark', () => {
  expect(attribute('meta[name="color-scheme"]', 'content')).toBe('light dark');
  const themeColors = readPage().querySelectorAll('meta[name="theme-color"]');
  expect(
    [...themeColors].map((tag) => [tag.getAttribute('media'), tag.getAttribute('content')]),
  ).toEqual([
    ['(prefers-color-scheme: light)', '#f4f8f9'],
    ['(prefers-color-scheme: dark)', '#0d1518'],
  ]);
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
    background_color: '#083540',
    theme_color: '#083540',
  });
  expect(manifest.icons.map((icon) => [icon.sizes, icon.purpose ?? 'any'])).toEqual([
    ['192x192', 'any'],
    ['512x512', 'any'],
    ['512x512', 'maskable'],
  ]);
  for (const icon of manifest.icons) {
    expect(icon.type).toBe('image/png');
    expect(existsSync(join(publicFolder, icon.src))).toBe(true);
  }
});
