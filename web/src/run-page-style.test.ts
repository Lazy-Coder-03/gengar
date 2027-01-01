import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'run-page.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('the marker at the top of the list adds no room to that of the list', () => {
  expect(declared('.message-list-contents > .marker:first-child')).toBe(' margin-top: 0; ');
});

test('the task fades in at its full height', () => {
  expect(declared('.run-page-task-text')).toContain('run-page-fade var(--motion-feedback);');
  expect(stylesheet).toContain('@keyframes run-page-fade { from { opacity: 0; } }');
});

test('the cost stands in figures of one width', () => {
  expect(declared('.run-page-status')).toBe(' font-variant-numeric: tabular-nums; ');
});

test('Task and the line of a failed run stand apart from what is above them', () => {
  expect(declared('.run-page-task')).toBe(' margin-top: var(--space-4); ');
  expect(declared('.run-page-status > p.messages-failure')).toBe(' margin-top: var(--space-12); ');
});

test('the waiting strip stands above the edge of a phone where nothing is under it', () => {
  const strip = '.run-page > .message-list-area:last-child > .waiting-strip[data-shown="true"]';
  expect(declared(strip)).toContain('var(--safe-area-bottom, env(safe-area-inset-bottom))');
});

test('a card that the run opens at stands as far under the top as after Show waiting command', () => {
  expect(declared('.run-page .reply-card')).toBe(' scroll-margin-top: var(--space-16); ');
});
