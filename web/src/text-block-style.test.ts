import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'text-block.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('the text is code on the surface colour, with a radius of 8 and a padding of 12', () => {
  const text = declared('.text-block-text');
  expect(text).toContain('background: var(--color-surface);');
  expect(text).toContain('border-radius: var(--radius-8);');
  expect(text).toContain('padding: var(--space-12);');
  expect(text).toContain('font: var(--font-code);');
});

// `hidden` would let a selection or a search scroll the first lines out of sight.
test('the text is clipped at its own box and nothing scrolls inside it', () => {
  expect(declared('.text-block-text')).toContain('overflow: clip;');
  expect(stylesheet).not.toMatch(/overflow[-xy]*: (?:auto|scroll|hidden)/);
  expect(stylesheet).not.toContain('height: 100');
  expect(stylesheet).not.toContain('max-height');
});

// `unicode-bidi` is not inherited, so it has to stand on the blocks that hold the letters.
test('each piece shows its letters as they are stored, wraps anywhere and keeps its blanks', () => {
  const piece = declared('.text-block-piece');
  expect(piece).toContain('unicode-bidi: bidi-override;');
  expect(piece).toContain('white-space: break-spaces;');
  expect(piece).toContain('overflow-wrap: anywhere;');
});

test('marks reach no other piece above and at most 4 px below', () => {
  expect(declared('.text-block-piece')).toContain('clip-path: inset(0 -100vmax -4px);');
});

test('the button is a text button of 44 px', () => {
  const button = declared('.text-block-button');
  expect(button).toContain('min-height: 44px;');
  expect(button).toContain('color: var(--color-link);');
  expect(declared('.text-block-button:hover')).toContain('var(--color-selected)');
  expect(declared('.text-block-button:active')).toContain('var(--color-line)');
});

test('Show less sticks above Go to latest, on the colour of the page', () => {
  const list = readFileSync(join(import.meta.dirname, 'message-list.css'), 'utf8');
  const foot = /scroll-padding-bottom: ([^;]+);/.exec(list)?.[1];
  const button = declared('.text-block-button[data-whole="true"]');
  expect(foot).toBeDefined();
  expect(button).toContain('position: sticky;');
  expect(button).toContain(`bottom: ${foot};`);
  expect(button).toContain('background: var(--color-page);');
  expect(declared('.text-block-button')).not.toContain('sticky');
});

test('Show less sticks at the foot of the list while the strip holds Go to latest', () => {
  const list = readFileSync(join(import.meta.dirname, 'message-list.css'), 'utf8');
  const area = '.message-list-area:has(.waiting-strip[data-shown="true"])';
  const foot = list
    .split(`${area} .message-list {`)[1]
    ?.match(/scroll-padding-bottom: ([^;]+);/)?.[1];
  expect(foot).toBeDefined();
  const button = declared(`${area} .text-block-button[data-whole="true"]`);
  expect(button).toContain(`bottom: ${foot};`);
});

test('Show less leads back to the label above the block too', () => {
  expect(declared('.text-block-top')).toContain(
    'scroll-margin-top: calc(1.5rem + var(--space-12));',
  );
});

test('Loading does not look like it takes a press', () => {
  const loading = declared('.text-block-button[aria-disabled="true"]');
  expect(loading).toContain('background: transparent;');
  expect(loading).toContain('color: var(--color-text-muted);');
  expect(loading).toContain('cursor: default;');
});
