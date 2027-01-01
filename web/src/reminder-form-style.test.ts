import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so this reads the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'reminder-form.css'), 'utf8').replace(
  /\s+/g,
  ' ',
);

test('a field has an edge, radius 8 and room for a finger', () => {
  expect(stylesheet).toMatch(
    /\.reminder-form-field \{[^}]*min-height: max\(44px, [^}]*border: 1px solid var\(--color-edge\); border-radius: var\(--radius-8\);/,
  );
});

test('a chosen weekday has the look of a chosen option, and an edge without colours', () => {
  expect(stylesheet).toMatch(
    /\.reminder-form-week-day:has\(:checked\) \{ border-color: var\(--color-edge\); background: var\(--color-selected\);/,
  );
  expect(stylesheet).toMatch(
    /@media \(forced-colors: active\) \{ \.reminder-form-week-day:has\(:checked\) \{ border: 2px solid Highlight;/,
  );
});

test('the ring of an unseen checkbox stands around its weekday', () => {
  expect(stylesheet).toMatch(
    /\.reminder-form-week-day:has\(:focus-visible\) \{ outline: 2px solid var\(--color-link\);/,
  );
});

test('a sentence keeps its room unseen while the next press waits', () => {
  expect(stylesheet).toMatch(/\[data-waiting\] \{ visibility: hidden;/);
});

test('the signs that open the pickers show in forced colours on a light field too', () => {
  expect(stylesheet).toMatch(
    /@media \(forced-colors: active\) \{.*\.reminder-form-field \{ color-scheme: light dark; \}/,
  );
});
