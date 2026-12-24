import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const webFolder = join(import.meta.dirname, '..');
const stylesheet = readFileSync(join(import.meta.dirname, 'tokens.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

const reducedMotionQuery = /@media \(prefers-reduced-motion: reduce\) \{(.*?\}) \}/;
const reducedMotionRules = reducedMotionQuery.exec(stylesheet)?.[1] ?? '';
const alwaysRules = stylesheet.replace(reducedMotionQuery, '');

function tokenValue(token: string, rules = alwaysRules): string {
  const value = new RegExp(`${token}: ([^;]+);`).exec(rules)?.[1];
  if (!value) throw new Error(`tokens.css has no ${token}`);
  return value;
}

type Color = { red: number; green: number; blue: number };

function colorOf(role: string): Color {
  const value = tokenValue(`--color-${role}`);
  if (!/^#[0-9a-f]{6}$/.test(value)) throw new Error(`--color-${role} is not six digits`);
  return {
    red: Number.parseInt(value.slice(1, 3), 16),
    green: Number.parseInt(value.slice(3, 5), 16),
    blue: Number.parseInt(value.slice(5, 7), 16),
  };
}

// As `color-mix(in srgb, …)` does it.
function mix(color: Color, share: number, other: Color): Color {
  return {
    red: color.red * share + other.red * (1 - share),
    green: color.green * share + other.green * (1 - share),
    blue: color.blue * share + other.blue * (1 - share),
  };
}

// Relative luminance and contrast as WCAG 2 defines them.
function linear(channel: number): number {
  const share = channel / 255;
  if (share <= 0.04045) return share / 12.92;
  return ((share + 0.055) / 1.055) ** 2.4;
}

function luminance({ red, green, blue }: Color): number {
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

function contrast(one: Color, other: Color): number {
  const lighter = Math.max(luminance(one), luminance(other));
  const darker = Math.min(luminance(one), luminance(other));
  return (lighter + 0.05) / (darker + 0.05);
}

// The files of a folder and the folders in it that are text and written by hand.
function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((path) => !/(^|\/)(node_modules|dist)\//.test(path))
    .filter((path) => /\.(css|html|json|svg|tsx?|webmanifest)$/.test(path))
    .map((path) => join(folder, path));
}

test('the page is dark whatever the setting of the device', () => {
  expect(alwaysRules.match(/:root \{/g)).toHaveLength(1);
  expect(alwaysRules).toContain('color-scheme: dark;');
});

test('nothing in the page or its browser tests names what the look no longer has', () => {
  const removed =
    /\blamp|prefers-color-scheme|--color-(ledge|on-lamp|focus-ring)|--motion-lamp|#083540/i;
  const browserTests = join(webFolder, '..', 'browser-tests');
  const files = [...sourceFiles(webFolder), ...sourceFiles(browserTests)];
  expect(files.length).toBeGreaterThan(60);
  // This file has to name them.
  const others = files.filter((file) => file !== import.meta.filename);
  expect(others.filter((file) => removed.test(readFileSync(file, 'utf8')))).toEqual([]);
});

test('every token a stylesheet uses has a value', () => {
  const styles = sourceFiles(import.meta.dirname).filter((file) => file.endsWith('.css'));
  const all = styles.map((file) => readFileSync(file, 'utf8')).join('\n');
  const used = all.matchAll(/var\((--(?:color|space|radius|font|motion)-[\w-]+)/g);
  const names = new Set([...used].map(([, name]) => name));
  expect(names.size).toBeGreaterThan(20);
  expect([...names].filter((name) => !alwaysRules.includes(` ${name}: `))).toEqual([]);
});

// The ratios are those docs/design-system.md gives.
test.each([
  ['text', 'page', 16.0],
  ['text', 'surface', 14.8],
  ['text', 'selected', 12.8],
  ['text', 'line', 10.4],
  ['text', 'sent', 10.5],
  ['text-muted', 'page', 8.6],
  ['text-muted', 'surface', 7.9],
  ['text-muted', 'selected', 6.9],
  ['link', 'page', 8.0],
  ['link', 'surface', 7.4],
  ['link', 'selected', 6.4],
  ['link', 'line', 5.2],
  ['danger', 'page', 12.0],
  ['danger', 'surface', 11.1],
])('%s can be read on %s', (role, background, ratio) => {
  const measured = contrast(colorOf(role), colorOf(background));
  expect(measured).toBeGreaterThanOrEqual(4.5);
  expect(measured.toFixed(1)).toBe(ratio.toFixed(1));
});

test.each([
  ['at rest', 1, 8.0],
  ['hovered', 0.85, 8.9],
  ['pressed', 0.75, 9.6],
])('the words on a violet button can be read %s', (_state, share, ratio) => {
  const fill = mix(colorOf('link'), share, colorOf('text'));
  const measured = contrast(colorOf('page'), fill);
  expect(measured).toBeGreaterThanOrEqual(4.5);
  expect(measured.toFixed(1)).toBe(ratio.toFixed(1));
});

test.each([
  ['edge', 'page', 4.4],
  ['edge', 'surface', 4.1],
  ['link', 'page', 8.0],
  ['link', 'surface', 7.4],
  ['point', 'page', 4.6],
])('a control or a stroke in %s stands out from %s', (role, background, ratio) => {
  const measured = contrast(colorOf(role), colorOf(background));
  expect(measured).toBeGreaterThanOrEqual(3);
  expect(measured.toFixed(1)).toBe(ratio.toFixed(1));
});

test('with reduced motion nothing slides, and a chat or the drawer fades quickly', () => {
  for (const motion of ['feedback', 'arrive', 'word']) {
    expect(tokenValue(`--motion-${motion}`, reducedMotionRules)).toBe('0ms linear');
  }
  for (const motion of ['transition', 'exit']) {
    expect(tokenValue(`--motion-${motion}`, reducedMotionRules)).toBe('100ms linear');
  }
});
