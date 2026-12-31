import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so this reads the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'reminder-list.css'), 'utf8').replace(
  /\s+/g,
  ' ',
);

test('the words of a row take at most three lines', () => {
  expect(stylesheet).toMatch(/\.reminder-list-row > \.memory-text \{[^}]*-webkit-line-clamp: 3;/);
});

test('the lines under them are muted, with tabular figures', () => {
  expect(stylesheet).toMatch(/\.reminder-list-line \{[^}]*color: var\(--color-text-muted\);/);
  expect(stylesheet).toMatch(/\.reminder-list-line \{[^}]*font-variant-numeric: tabular-nums;/);
});

test('a row has 12 px above and below', () => {
  expect(stylesheet).toMatch(/> \.reminder-list-row \{[^}]*padding: var\(--space-12\) 0;/);
});
