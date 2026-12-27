import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'waiting-strip.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

const STRIP = '.waiting-strip[data-shown="true"]';
const FLOATS = '.waiting-strip[data-floats="true"]';

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('the strip is a surface row in the reading column', () => {
  const strip = declared(STRIP);
  expect(strip).toContain('padding: var(--space-8) 0;');
  expect(strip).toContain('background: var(--color-surface);');
  const column = declared(`${STRIP} .waiting-strip-column`);
  expect(column).toContain('max-width: calc(600px + 2 * var(--space-16));');
  expect(column).toContain('margin: 0 auto;');
  expect(column).toContain('padding: 0 var(--space-16);');
  expect(stylesheet).not.toMatch(/border|shadow/);
});

test('the buttons wrap with Go to latest at the right', () => {
  const column = declared(`${STRIP} .waiting-strip-column`);
  expect(column).toContain('display: flex;');
  expect(column).toContain('flex-wrap: wrap;');
  expect(column).toContain('gap: var(--space-8);');
  expect(declared(`${STRIP} .quiet-button`)).toContain('padding: 0 var(--space-12);');
  const latest = declared(`${STRIP} .message-list-latest.quiet-button`);
  expect(latest).toContain('margin-left: auto;');
  expect(latest).toContain('position: static;');
  expect(latest).toContain('transform: none;');
});

test('the room of Go to latest is kept while it is hidden', () => {
  expect(stylesheet).not.toMatch(/display: none|visibility|opacity/);
});

test('nothing of the strip moves or fades', () => {
  expect(stylesheet).not.toMatch(/transition: (?!none)|animation|@keyframes/);
});

test('without the strip Show waiting command floats, and Go to latest goes at once', () => {
  const floating = declared(`${FLOATS} .waiting-strip-show`);
  expect(floating).toContain('position: absolute;');
  expect(floating).toContain('bottom: var(--space-4);');
  expect(floating).toContain('left: 50%;');
  expect(floating).toContain('max-width: calc(100% - 2 * var(--space-16));');
  expect(declared(`${FLOATS} .message-list-latest.quiet-button`)).toContain('transition: none;');
});

test('without a waiting command the strip has no look and takes no room', () => {
  const selectors = [...stylesheet.matchAll(/([^{}]+)\{/g)].map(([, selector]) => selector?.trim());
  expect(selectors).toHaveLength(6);
  for (const selector of selectors) {
    expect([STRIP, FLOATS].some((shown) => selector?.startsWith(shown))).toBe(true);
  }
});
