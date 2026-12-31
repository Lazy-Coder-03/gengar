import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'message-list.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

const wideRules = /@media \(min-width: 950px\) \{(.*?\}) \}/.exec(stylesheet)?.[1] ?? '';

// What the first rule written with exactly this selector declares.
function declared(selector: string, rules = stylesheet): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(rules)?.[1] ?? '';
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
  // It starts with the first thing the list shows.
  expect(declared('.message-list-contents:empty')).toContain('animation: none;');
});

test('a link reached with the keyboard stops above "Go to latest"', () => {
  expect(declared('.message-list')).toContain(
    'scroll-padding-bottom: calc(2.75rem + 2 * var(--space-12));',
  );
  // With the strip that button floats over nothing.
  const withStrip = '.message-list-area:has(.waiting-strip[data-shown="true"]) .message-list';
  expect(declared(withStrip)).toContain('scroll-padding-bottom: var(--space-12);');
});

test('in a low view with a waiting command the last line stands above the floating button', () => {
  const withRoom = '.message-list-area[data-has-button-room="true"] .message-list-contents';
  expect(declared(withRoom)).toContain(
    'padding-bottom: calc(3rem + var(--space-4) + var(--space-12));',
  );
});

test('beside the chat list, a scrollbar leaves the column centred', () => {
  expect(declared('.message-list', wideRules)).toContain('scrollbar-gutter: stable both-edges;');
});

test('Skip this question ends 4 px above the end of the list', () => {
  expect(declared('.message-list-contents:has(> .skip-question)')).toContain(
    'padding-bottom: var(--space-4);',
  );
});
