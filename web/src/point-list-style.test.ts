import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'point-list.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('the list stands on the page 24 px under the last message, without a frame', () => {
  const list = declared('.point-list, .point-list-problem');
  expect(list).toContain('margin-top: var(--space-24);');
  expect(stylesheet).not.toMatch(/border|background|box-shadow/);
});

test('it fades in at its full height', () => {
  expect(declared('.point-list, .point-list-problem')).toContain(
    'animation: point-list-fade var(--motion-feedback);',
  );
  expect(stylesheet).toContain('@keyframes point-list-fade { from { opacity: 0; } }');
  expect(stylesheet).not.toMatch(/transform|translate/);
});

test('a switch never drops under its text', () => {
  expect(declared('.point-list-points > .chat-memories-row')).toContain('flex-wrap: nowrap;');
});

test('the own text of a left out point is struck through, not what it would replace', () => {
  const own = declared(
    '.point-list-points .chat-memories-row[data-left-out] .chat-memories-text:first-child > bdi',
  );
  expect(own).toBe(' text-decoration: line-through; ');
  expect(stylesheet.match(/line-through/g)).toHaveLength(1);
});

test('a left out text gets quiet at once where it stands', () => {
  const quiet = declared(
    '.point-list-points .chat-memories-row[data-left-out] .chat-memories-words, .point-list-replaced',
  );
  expect(quiet).toBe(' color: var(--color-text-muted); ');
  expect(declared('.point-list-points .chat-memories-words')).toContain(
    'transition: color var(--motion-instant);',
  );
});
