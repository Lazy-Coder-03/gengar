import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'command-box.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

// `unicode-bidi` is not inherited, so it has to stand on the blocks that hold the letters.
test('each line shows its letters in the order they are stored in', () => {
  expect(declared('.command-box-line')).toContain('unicode-bidi: bidi-override;');
});

test('every blank takes up room, and a long line wraps anywhere', () => {
  const line = declared('.command-box-line');
  expect(line).toContain('white-space: break-spaces;');
  expect(line).toContain('overflow-wrap: anywhere;');
});

// `overflow-y: clip` would cut the foot of Burmese and Tibetan vowel signs. Nothing is cut at the sides.
test('marks do not reach the line above', () => {
  expect(declared('.command-box-line')).toContain('clip-path: inset(0 -100vmax -4px);');
});

test('plain letters lie over the marks of their neighbours, on the colour of the box', () => {
  const plain = declared('.command-box-plain');
  expect(plain).toContain('position: relative;');
  expect(plain).toContain('background: var(--command-box-fill, var(--color-surface));');
});

// A place that sets the fill sets it for both, or each piece of plain text would show as a patch.
test('both fills come from one property', () => {
  const fills = stylesheet.match(/background: var\(--c[^;]*surface[^;]*;/g);
  const fill = 'background: var(--command-box-fill, var(--color-surface));';
  expect(fills).toEqual([fill, fill]);
  expect(declared('.command-box')).toContain(fill);
});

test('the wrapped rest of a line is set in by 2 characters', () => {
  const line = declared('.command-box-line');
  expect(line).toContain('padding-left: 2ch;');
  expect(line).toContain('text-indent: -2ch;');
});

test('a rule that adds no height stands between two lines of the command', () => {
  const next = declared('.command-box-line + .command-box-line');
  expect(next).toContain('margin-top: -1px;');
  expect(next).toContain('border-top: 1px solid var(--color-line);');
  expect(declared('.command-box-line')).not.toMatch(/border|margin|padding-(?:top|bottom)/);
});

test('the box is code on the surface colour, with a radius of 8 and a padding of 12', () => {
  const box = declared('.command-box');
  expect(box).toContain('background: var(--command-box-fill, var(--color-surface));');
  expect(box).toContain('border-radius: var(--radius-8);');
  expect(box).toContain('padding: var(--space-12);');
  expect(declared('.command-box-command')).toContain('font: var(--font-code);');
});

test('a waiting card shows 12 lines and a decided one 3', () => {
  expect(declared('.command-box-command[data-most-lines="12"]')).toContain('max-height: 12lh;');
  expect(declared('.command-box-command[data-most-lines="3"]')).toContain('max-height: 3lh;');
});

// `hidden` would let a selection or a search scroll the first lines out of sight.
test('nothing scrolls inside the box', () => {
  expect(declared('.command-box-command')).toContain('overflow-y: clip;');
  expect(stylesheet).not.toMatch(/overflow[-xy]*: (?:auto|scroll|hidden)/);
});

test('the foot is under a line, and its button is 44 px high', () => {
  expect(declared('.command-box-foot')).toContain('border-top: 1px solid var(--color-line);');
  const button = declared('.command-box-show-whole');
  expect(button).toContain('min-height: 44px;');
  expect(button).toContain('color: var(--color-link);');
  expect(declared('.command-box-show-whole:hover')).toContain('var(--color-selected)');
  expect(declared('.command-box-show-whole:active')).toContain('var(--color-line)');
});
