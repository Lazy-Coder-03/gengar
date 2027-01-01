import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'run-foot.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('the foot is a surface row in the reading column, above the edge of a phone', () => {
  const foot = declared('.run-foot');
  expect(foot).toContain('background: var(--color-surface);');
  expect(foot).toContain('var(--safe-area-bottom, env(safe-area-inset-bottom))');
  const column = declared('.run-foot-column');
  expect(column).toContain('max-width: calc(600px + 2 * var(--space-16));');
  expect(column).toContain('padding: 0 var(--space-16);');
  expect(column).toContain('flex-wrap: wrap;');
});

test('Stop is 104 by 48 at the right end, with the look of Stop in a chat', () => {
  const stop = declared('.run-foot-stop');
  expect(stop).toContain('min-width: 6.5rem;');
  expect(stop).toContain('min-height: 3rem;');
  expect(stop).toContain('margin-left: auto;');
  expect(stop).toContain('background: var(--color-selected);');
  expect(stop).toContain('font-weight: 700;');
  // Seen where the colours of the device leave no fill.
  expect(stop).toContain('border: 1px solid transparent;');
});

test('the foot comes and goes at once', () => {
  expect(stylesheet).not.toMatch(/animation|@keyframes|opacity/);
});
