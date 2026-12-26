import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'command-list.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('the list lies 4 px over the box, as wide, and takes no room', () => {
  const list = declared('.command-list');
  expect(list).toContain('position: absolute;');
  // The percentage and the sides count from inside the box's line of 1 px.
  expect(list).toContain('bottom: calc(100% + 1px + var(--space-4));');
  expect(list).toContain('left: -1px;');
  expect(list).toContain('right: -1px;');
  expect(list).toContain('z-index: 1;');
});

test('the list is opaque, with an edge, a radius of 8 and 4 px inside it', () => {
  const list = declared('.command-list');
  expect(list).toContain('background: var(--color-surface);');
  expect(list).toContain('border: 1px solid var(--color-edge);');
  expect(list).toContain('border-radius: var(--radius-8);');
  expect(list).toContain('padding: var(--space-4);');
});

test('the list ends 8 px under the top of the visible page at the latest, and scrolls', () => {
  const list = declared('.command-list');
  expect(list).toContain(
    'max-height: calc( var(--command-list-room, var(--app-height, 100dvh)) - var(--space-8) - env(safe-area-inset-top) );',
  );
  expect(list).toContain('overflow-y: auto;');
  expect(list).toContain('overscroll-behavior: contain;');
});

test('a row is at least 44 high, and its words wrap or drop under the command', () => {
  const row = declared('.command-list-row');
  expect(row).toContain('min-height: 2.75rem;');
  expect(row).toContain('padding: var(--space-4) var(--space-8);');
  expect(row).toContain('border-radius: var(--radius-4);');
  expect(row).toContain('flex-wrap: wrap;');
  expect(declared('.command-list-name')).toContain('font: var(--font-code);');
  expect(declared('.command-list-name')).toContain('min-width: 4.5rem;');
  const words = declared('.command-list-words');
  expect(words).toContain('color: var(--color-text-muted);');
  expect(words).toContain('flex: 1;');
  expect(words).toContain('min-width: min-content;');
});

test('the marked row has the selected fill and a ring inside its edge', () => {
  const marked = declared('.command-list-row[aria-selected="true"]');
  expect(marked).toContain('background: var(--color-selected);');
  expect(marked).toContain('outline: 2px solid var(--color-link);');
  expect(marked).toContain('outline-offset: -2px;');
});

test('a row answers the pointer and a press', () => {
  expect(stylesheet).toContain(
    '@media (hover: hover) { .command-list-row:hover { background: var(--color-selected); } }',
  );
  expect(declared('.command-list-row:active')).toBe(' background: var(--color-line); ');
});

test('the list fades in over the feedback motion, and nothing else moves', () => {
  expect(declared('.command-list')).toContain(
    'animation: command-list-appear var(--motion-feedback);',
  );
  expect(stylesheet).toContain('@keyframes command-list-appear { from { opacity: 0; } }');
  expect(stylesheet.match(/@keyframes/g)).toHaveLength(1);
  expect(stylesheet).not.toMatch(/transform|transition/);
});
