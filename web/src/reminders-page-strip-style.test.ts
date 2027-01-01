import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so this reads the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'reminders-page-strip.css'), 'utf8')
  .replace(/\/\*.*?\*\//gs, '')
  .replace(/\s+/g, ' ');

test('it takes its room under the list, clear of the lower edge of the screen', () => {
  expect(stylesheet).toMatch(/\.reminders-page-strip \{[^}]*flex: none;/);
  expect(stylesheet).toMatch(
    /\.reminders-page-strip \{[^}]*var\(--safe-area-bottom, env\(safe-area-inset-bottom\)\)/,
  );
});

test('without words it has no fill', () => {
  expect(stylesheet).toMatch(
    /\.reminders-page-strip:has\(\.reminders-page-strip-words\) \{ background: var\(--color-surface\);/,
  );
  expect(stylesheet.match(/background/g)).toHaveLength(1);
});

test('its words fade in, and forced colours draw a line over it', () => {
  expect(stylesheet).toMatch(
    /\.reminders-page-strip-words \{[^}]*animation: [a-z-]+ var\(--motion-feedback\);/,
  );
  expect(stylesheet).toMatch(
    /\(forced-colors: active\) \{ \.reminders-page-strip \{ border-top: 1px solid CanvasText;/,
  );
});
