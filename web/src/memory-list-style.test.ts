import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so this reads the stylesheets themselves.
function read(name: string) {
  return readFileSync(join(import.meta.dirname, name), 'utf8').replace(/\s+/g, ' ');
}

const stylesheet = read('memory-list.css');

test('the list keeps to the reading column', () => {
  expect(read('memories-page.css')).toMatch(
    /\.all-memories \{[^}]*max-width: calc\(600px \+ 2 \* var\(--space-16\)\);/,
  );
});

test('a row is a link over its whole width that can be hit, with at most three lines', () => {
  expect(stylesheet).toMatch(/\.memory-list-link \{[^}]*min-height: 44px;/);
  expect(stylesheet).toMatch(/\.memory-list-link \.memory-text \{[^}]*-webkit-line-clamp: 3;/);
});

test('the headings are body at 700, and the lines between the rows are 1 px', () => {
  expect(stylesheet).toMatch(
    /\.memory-list-heading \{[^}]*font: var\(--font-body\); font-weight: 700;/,
  );
  expect(stylesheet).toContain('border-top: 1px solid var(--color-line);');
});

test('the days have tabular figures, and the strength no colour of its own', () => {
  expect(stylesheet).toMatch(/\.memory-list-facts \{[^}]*font-variant-numeric: tabular-nums;/);
  expect(stylesheet).toMatch(/\.memory-list-facts \{[^}]*color: var\(--color-text-muted\);/);
  expect(stylesheet).not.toContain('--color-memory');
});

test('a link is as large as its row, with its ring inside, and the line under the text lets a press through', () => {
  expect(stylesheet).toMatch(/\.memory-list-link \{[^}]*grid-row: 1 \/ 3;/);
  expect(stylesheet).toMatch(/\.memory-list-link:focus-visible \{ outline-offset: -2px;/);
  expect(stylesheet).toMatch(/\.memory-list-facts \{[^}]*pointer-events: none;/);
});

test('a day never breaks over two lines', () => {
  expect(stylesheet).toMatch(/\.memory-list-day \{[^}]*white-space: nowrap;/);
});
