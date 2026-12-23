import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'message-list.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('the list alone scrolls, and passes no scroll on to the page', () => {
  const list = declared('.message-list');
  expect(list).toContain('overflow-y: auto;');
  expect(list).toContain('overscroll-behavior: contain;');
  expect(list).toContain('overflow-anchor: none;');
});

test('"Go to latest" is out of sight and of reach until it is shown, and fades', () => {
  const hidden = declared('.message-list-latest.quiet-button');
  expect(hidden).toContain('visibility: hidden;');
  expect(hidden).toContain('opacity: 0;');
  expect(hidden).toContain('opacity var(--motion-feedback)');
  expect(hidden).toContain('visibility var(--motion-feedback)');
  const shown = declared('.message-list-latest.quiet-button[data-shown="true"]');
  expect(shown).toContain('visibility: visible;');
  expect(shown).toContain('opacity: 1;');
});

test('a chat fades in', () => {
  expect(declared('.message-list-contents')).toContain(
    'animation: message-list-fade var(--motion-transition);',
  );
});
