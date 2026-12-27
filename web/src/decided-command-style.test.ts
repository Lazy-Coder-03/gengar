import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so this reads the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'decided-command.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

test("the focus ring of the explanation's line stays inside the frame of the card", () => {
  expect(stylesheet).toContain(
    '.decided-command-explanation-line:focus-visible { outline-offset: -2px; }',
  );
});
