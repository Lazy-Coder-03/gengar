import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so this reads the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'quiet-hours.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

test('the button that opens looks held with the others of the part', () => {
  expect(stylesheet).toMatch(
    /\.quiet-hours\[data-still\] \.setting-in-place-buttons > \.quiet-button:not\(\.reminder-row-act\) \{[^}]*color: var\(--color-text-muted\);/,
  );
});
