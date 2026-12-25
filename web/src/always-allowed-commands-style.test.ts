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

test('the entries are 24 px apart, and a row of 44 px stands 8 px under each command', () => {
  expect(declared('.always-allowed-commands-list')).toContain('gap: var(--space-24);');
  expect(declared('.always-allowed-commands-entry')).toContain('gap: var(--space-8);');
  expect(declared('.always-allowed-commands-row')).toContain('min-height: 44px;');
});

test('Remove is at the right, also below the date, and wide enough for Removing', () => {
  expect(declared('.always-allowed-commands-row')).toContain('flex-wrap: wrap;');
  const remove = declared('.always-allowed-commands-remove');
  expect(remove).toContain('margin-left: auto;');
  expect(remove).toContain('min-width: 6.5rem;');
});

test('Removing looks as if it cannot be pressed, also under a mouse', () => {
  const removing = declared('.always-allowed-commands-remove[aria-disabled="true"]');
  expect(removing).toContain('color: var(--color-text-muted);');
  expect(removing).toContain('background: var(--color-selected);');
});

// The boxes that clip would cut a ring that lies outside the button.
test('the focus ring of Remove lies inside it', () => {
  expect(declared('.always-allowed-commands-remove:focus-visible')).toContain(
    'outline-offset: -2px;',
  );
});
