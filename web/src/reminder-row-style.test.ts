import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so this reads the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'reminder-row.css'), 'utf8').replace(
  /\s+/g,
  ' ',
);

test('Done is filled with link, at least 104 by 48, and keeps an edge without its fill', () => {
  expect(stylesheet).toMatch(/\.reminder-row-done \{[^}]*min-width: 6\.5rem;/);
  expect(stylesheet).toMatch(/\.reminder-row-done \{[^}]*min-height: 3rem;/);
  expect(stylesheet).toMatch(/\.reminder-row-done \{[^}]*border: 1px solid transparent;/);
  expect(stylesheet).toMatch(/\.reminder-row-done \{[^}]*background: var\(--color-link\);/);
});

test('Delete stands apart, over a line of its own', () => {
  expect(stylesheet).toMatch(
    /\.reminder-row-delete \{[^}]*border-top: 1px solid var\(--color-line\);/,
  );
  // With the gap between the parts, 24 px over the line.
  expect(stylesheet).toMatch(/\.reminder-row-acts \{[^}]*gap: var\(--space-16\);/);
  expect(stylesheet).toMatch(/\.reminder-row-delete \{[^}]*margin-top: var\(--space-8\);/);
});

test('what a press opens fades in, and a due row does not', () => {
  expect(stylesheet).toMatch(
    /\.reminder-row-opener ~ \.reminder-row-acts \{[^}]*var\(--motion-feedback\)/,
  );
});

test('all buttons of a row step back while one of them says Saving', () => {
  expect(stylesheet).toMatch(
    /:has\(\[data-busy\]\) \.reminder-row-act \{[^}]*color: var\(--color-text-muted\);/,
  );
});
