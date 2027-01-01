import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'one-loop.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('the button that leads to a waiting command is filled, and 104 by 48 at least', () => {
  const button = declared('.one-loop-show-command');
  expect(button).toContain('min-width: 6.5rem;');
  expect(button).toContain('min-height: 3rem;');
  expect(button).toContain('background: var(--color-link);');
  // Seen where the colours of the device leave no fill.
  expect(button).toContain('border: 1px solid transparent;');
});

test('the task keeps its line breaks and is cut after six lines', () => {
  expect(declared('.one-loop-task > .memory-text')).toContain('white-space: pre-wrap;');
  expect(declared('.one-loop-task[data-whole="false"] > .memory-text')).toContain(
    '-webkit-line-clamp: 6;',
  );
});

test('a state that needs the owner is amber', () => {
  expect(declared('.one-loop-danger')).toContain('color: var(--color-danger);');
});
