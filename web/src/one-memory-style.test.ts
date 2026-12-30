import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so this reads the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'one-memory.css'), 'utf8').replace(
  /\s+/g,
  ' ',
);

test('the page of a memory keeps to the reading column, with its text in heading', () => {
  expect(stylesheet).toContain('max-width: calc(600px + 2 * var(--space-16));');
  expect(stylesheet).toMatch(/\.one-memory-text \{[^}]*font: var\(--font-heading\);/);
});

test('its days stand under each other in tabular figures', () => {
  expect(stylesheet).toMatch(/\.one-memory \{[^}]*font-variant-numeric: tabular-nums;/);
});

test('its links and its text button can be hit, and facts wrap with large text', () => {
  expect(stylesheet).toMatch(/\.one-memory-chat \{[^}]*min-height: 44px;/);
  expect(stylesheet).toMatch(/\.one-memory-all \{[^}]*min-height: 44px;/);
  expect(stylesheet).toMatch(/\.one-memory-fact \{[^}]*flex-wrap: wrap;/);
});
