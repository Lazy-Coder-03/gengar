import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so this reads the stylesheet itself.
function read(name: string) {
  return readFileSync(join(import.meta.dirname, name), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ');
}

test('the row over the list puts New loop at its right end', () => {
  expect(read('loops-page.css')).toMatch(
    /\.loops-page-row > \.loops-page-new \{ margin-left: auto;/,
  );
});

test('a name and the last result are cut after three lines', () => {
  const stylesheet = read('loop-row.css');
  expect(stylesheet).toMatch(
    /\.loop-row-name > \.memory-text, \.loop-row-last > \.memory-text \{[^}]*-webkit-line-clamp: 3;/,
  );
});

test('the lines under the name are muted, and words not read are not', () => {
  const stylesheet = read('loop-row.css');
  expect(stylesheet).toMatch(/\.loop-row-state, [^{]*\{[^}]*color: var\(--color-text-muted\);/);
  expect(stylesheet).toMatch(/\.loop-row-last\[data-unread\] \{[^}]*color: var\(--color-text\);/);
  expect(stylesheet).toMatch(
    /\.loop-row-state\[data-danger\] \{[^}]*color: var\(--color-danger\);/,
  );
});
