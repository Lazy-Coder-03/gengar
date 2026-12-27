import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'marker.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

test('a marker is a line across the column with its sentence under it', () => {
  const [, marker] = /^ ?\.marker \{([^}]*)\}/.exec(stylesheet) ?? [];
  expect(marker).toContain('margin: var(--space-32) 0 var(--space-16);');
  expect(marker).toContain('padding-top: var(--space-8);');
  expect(marker).toContain('border-top: 1px solid var(--color-line);');
  expect(marker).toContain('color: var(--color-text-muted);');
  expect(stylesheet).not.toMatch(/danger|edge|background/);
});

test('between messages the next one brings the room under a marker', () => {
  // The marker of a clear, and one that ends a reply.
  expect(stylesheet).toContain(
    '.message-list-contents > .marker, .marker:last-child { margin-bottom: 0; }',
  );
});
