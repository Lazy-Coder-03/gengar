import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so this reads the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'loop-line.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('a task is cut after six lines and keeps its line breaks', () => {
  const task = declared('.loop-line-task');
  expect(task).toContain('display: -webkit-box;');
  expect(task).toContain('-webkit-box-orient: vertical;');
  expect(task).toContain('-webkit-line-clamp: 6;');
  expect(task).toContain('overflow: clip;');
  expect(declared('.loop-line-task bdi')).toContain('white-space: pre-wrap;');
});

test('a task stands behind a line, so that it does not read as the words of the app', () => {
  const task = declared('.loop-line-task');
  expect(task).toContain('padding-left: var(--space-12);');
  expect(task).toContain('border-left: 1px solid var(--color-line);');
});
