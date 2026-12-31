import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so this reads the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'reminder-list.css'), 'utf8').replace(
  /\s+/g,
  ' ',
);

test('an open row shows its words whole', () => {
  expect(stylesheet).toMatch(
    /\.reminder-row-opener\[aria-expanded="true"\] \.memory-text \{[^}]*-webkit-line-clamp: none;/,
  );
});

test('the lines under them are muted, with tabular figures', () => {
  expect(stylesheet).toMatch(/\.reminder-list-line \{[^}]*color: var\(--color-text-muted\);/);
  expect(stylesheet).toMatch(/\.reminder-list-line \{[^}]*font-variant-numeric: tabular-nums;/);
});

test('a due row, which has no opener, has 12 px above and below its lines', () => {
  expect(stylesheet).toMatch(/> \.reminder-list-row \{[^}]*padding: 0;/);
  expect(stylesheet).toMatch(
    /\.reminder-list-row > \.reminder-row-words \{[^}]*margin-top: var\(--space-12\);/,
  );
});
