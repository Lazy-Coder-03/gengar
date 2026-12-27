import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so this reads the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'chat-dialog.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the rule written with exactly this selector declares.
function declared(selector: string): string {
  return new RegExp(`(?:^|\\}) *${selector} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('the dialog has an edge and the scrim behind it', () => {
  expect(declared('\\.chat-dialog')).toContain('border: 1px solid var(--color-edge);');
  expect(declared('\\.chat-dialog')).toContain('background: var(--color-surface);');
  expect(declared('\\.chat-dialog')).toContain('color: var(--color-text);');
  expect(declared('\\.chat-dialog::backdrop')).toContain('background: var(--color-scrim);');
});
