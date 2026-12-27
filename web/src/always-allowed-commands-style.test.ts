import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'always-allowed-commands.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('only the box under the heading scrolls', () => {
  const box = declared('.always-allowed-commands-box');
  expect(box).toContain('flex: 1;');
  expect(box).toContain('min-height: 0;');
  expect(box).toContain('overflow-y: auto;');
  expect(box).toContain('overscroll-behavior: contain;');
  expect(stylesheet.match(/overflow[-xy]*: (?:auto|scroll|hidden)/g)).toHaveLength(1);
});

test('the list draws its command boxes on page', () => {
  expect(declared('.always-allowed-commands-list')).toContain(
    '--command-box-fill: var(--color-page);',
  );
});

// Marks stacked on a letter would else cover the entry beside or below.
test('an entry clips at its own box', () => {
  expect(declared('.always-allowed-commands-entry')).toContain('overflow: clip;');
});

test('Remove is at the right, also below the date, and wide enough for Removing', () => {
  expect(declared('.always-allowed-commands-row')).toContain('flex-wrap: wrap;');
  const remove = declared('.always-allowed-commands-remove');
  expect(remove).toContain('margin-left: auto;');
  expect(remove).toContain('min-width: 6.5rem;');
});
