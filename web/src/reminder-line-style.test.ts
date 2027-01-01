import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'reminder-line.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('the words have the whole width of the column, and the link a row of its own under them', () => {
  expect(declared('.reminder-line > .remembered-line-words')).toBe(' flex-basis: 100%; ');
  const link = declared('.reminder-line > .reminder-line-link');
  // Its word begins at the edge of the column, and its fill reaches outside.
  expect(link).toContain('margin-right: auto;');
  expect(link).toContain('margin-left: calc(-1 * var(--space-8));');
  expect(link).toContain('text-decoration: none;');
});

test('the time stands at 700, in figures of one width', () => {
  const time = declared('.reminder-line-time');
  expect(time).toContain('font-weight: 700;');
  expect(stylesheet.match(/font-weight/g)).toHaveLength(1);
  expect(declared('.reminder-line')).toContain('font-variant-numeric: tabular-nums;');
});

test('the link in a sentence is 44 px high and moves no line', () => {
  const link = declared('.reminder-line-cut-off > a');
  expect(link).toContain('display: inline-block;');
  expect(link).toContain('padding: var(--space-12) var(--space-4);');
  expect(link).toContain('margin: calc(-1 * var(--space-12)) calc(-1 * var(--space-4));');
  expect(link).toContain('color: var(--color-link);');
});
