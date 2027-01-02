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

test('the task stands behind a line, so that it does not read as the words of the page', () => {
  const task = declared('.one-loop-task > .memory-text');
  expect(task).toContain('padding-left: var(--space-12);');
  expect(task).toContain('border-left: 1px solid var(--color-line);');
});

test('a state that needs the owner is amber', () => {
  expect(declared('.one-loop-danger')).toContain('color: var(--color-danger);');
});

test('Stop is 104 by 48 at least, in the colour of a chosen thing', () => {
  const button = declared('.one-loop-stop');
  expect(button).toContain('min-width: 6.5rem;');
  expect(button).toContain('min-height: 3rem;');
  expect(button).toContain('background: var(--color-selected);');
  expect(button).toContain('font-weight: 700;');
});

test('a button keeps its width while it says Saving', () => {
  expect(declared('.one-loop-act::before')).toContain('content: "Saving";');
  expect(declared('.one-loop-act::after')).toContain('content: attr(data-word);');
});

test('a waiting sentence keeps its room unseen, and a held act looks held', () => {
  expect(declared('.one-loop-failure[data-waiting]')).toContain('visibility: hidden;');
  const held = declared('.one-loop .one-loop-act[data-held], .one-loop .one-loop-stop[data-held]');
  expect(held).toContain('color: var(--color-text-muted);');
  expect(held).toContain('cursor: default;');
});
