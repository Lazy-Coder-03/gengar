import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so this reads the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'setting-in-place.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

test('the fields fade in over feedback', () => {
  expect(stylesheet).toMatch(
    /\.setting-in-place-form \{[^}]*animation: setting-in-place-fade var\(--motion-feedback\);/,
  );
});

test('a second button drops under the first where the row has no room', () => {
  expect(stylesheet).toMatch(/\.setting-in-place-buttons \{[^}]*flex-wrap: wrap;/);
});

test('the setting has the spacing of the parts around it', () => {
  expect(stylesheet).toMatch(/\.setting-in-place-sentence \{ margin: 0 0 var\(--space-8\);/);
  expect(stylesheet).toMatch(/\.setting-in-place-buttons \{[^}]*gap: var\(--space-8\);/);
  expect(stylesheet).toMatch(/\.setting-in-place-form \{ margin-top: var\(--space-16\);/);
});
