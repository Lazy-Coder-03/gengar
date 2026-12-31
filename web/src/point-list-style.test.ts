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
  expect(list).not.toMatch(/border|background|box-shadow/);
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

test('the button is at least 104 by 48 at the right end, as wide as its longest words', () => {
  const button = declared('.point-list-button');
  expect(button).toContain('min-width: 104px;');
  expect(button).toContain('min-height: max(48px, 1.5rem + var(--space-16));');
  expect(button).toMatch(/margin: \S+ 0 0 auto;/);
  expect(button).toContain('background: var(--color-link);');
  const longest = declared('.point-list-button::after');
  expect(longest).toContain('visibility: hidden;');
  expect(longest).toContain('content: "Finish the meeting";');
});

test('a button that is off is quiet', () => {
  const off = declared('.point-list-button[aria-disabled="true"]');
  expect(off).toContain('background: var(--color-selected);');
  expect(off).toContain('color: var(--color-text-muted);');
});

test('the room over the button is that of the longest sentence', () => {
  const longest = declared('.point-list-reason::after');
  expect(longest).toContain('visibility: hidden;');
  expect(longest).toContain('content: attr(data-longest);');
  expect(declared('.point-list-reason > p, .point-list-reason::after')).toContain(
    'grid-area: 1 / 1;',
  );
});
