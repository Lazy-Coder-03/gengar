import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout and applies no media query, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'delete-question.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

const DELETE = '.delete-question-button[data-act="delete"]';

test('only the middle band scrolls', () => {
  // The bands stand below each other only while it is open: a closed dialog stays hidden.
  expect(declared('.delete-question')).not.toContain('display');
  expect(declared('.delete-question[open]')).toContain('display: flex;');
  expect(declared('.delete-question[open]')).toContain('flex-direction: column;');
  expect(declared('.delete-question')).toContain('max-height: calc(100% - var(--space-32));');

  const middle = declared('.delete-question-middle');
  expect(middle).toContain('flex: 0 1 auto;');
  expect(middle).toContain('min-height: 0;');
  expect(middle).toContain('overflow-y: auto;');
  expect(middle).toContain('border-block: 1px solid var(--color-line);');
  expect(declared('.delete-question-top, .delete-question-bottom')).toContain('flex: none;');
  // The question itself scrolls only when the first and the last band alone are too high.
  expect(stylesheet.match(/overflow-y: auto;/g)).toHaveLength(2);
  expect(declared('.delete-question')).toContain('overflow-y: auto;');
});

test('an empty middle band shows nothing', () => {
  expect(declared('.delete-question-middle:empty')).toContain('display: none;');
  // The gap goes with the band.
  expect(declared('.delete-question-middle')).toContain('margin-top: var(--space-16);');
  expect(declared('.delete-question[open]')).not.toContain('gap');
});

test('the question fades in at its place', () => {
  const box = declared('.delete-question');
  expect(box).toContain('width: min(100% - var(--space-32), 400px);');
  expect(box).toContain('margin: auto;');
  expect(box).toContain('padding: var(--space-16);');
  expect(box).toContain('border-radius: var(--radius-8);');
  expect(stylesheet).toContain(
    '.delete-question[open], .delete-question[open]::backdrop { transition: opacity var(--motion-feedback); }',
  );
  expect(stylesheet).toContain(
    '@starting-style { .delete-question[open], .delete-question[open]::backdrop { opacity: 0; } }',
  );
  expect(stylesheet).not.toMatch(/transform|translate/);
  expect(stylesheet).not.toContain('min-width: 900px');
});

test('a ready Delete is amber with dark words', () => {
  const ready = declared(DELETE);
  expect(ready).toContain('background: var(--color-danger);');
  expect(ready).toContain('color: var(--color-page);');
  expect(ready).toContain('font-weight: 700;');
  expect(declared(`${DELETE}[aria-disabled="false"]:hover`)).toContain(
    'background: color-mix(in srgb, var(--color-danger) 85%, var(--color-text));',
  );
  expect(declared(`${DELETE}[aria-disabled="false"]:active`)).toContain(
    'background: color-mix(in srgb, var(--color-danger) 75%, var(--color-text));',
  );
});

test('a ready Delete is amber with dark words: one that cannot be pressed is not', () => {
  // One class more than the rule of either button, so it wins wherever it stands.
  const notReady = declared(
    '.delete-question-buttons .delete-question-button[aria-disabled="true"]',
  );
  expect(notReady).toContain('background: var(--color-selected);');
  expect(notReady).toContain('color: var(--color-text-muted);');
  // It must not look ready for a moment longer than it is.
  expect(notReady).toContain('transition: none;');
});

test('the buttons keep their size and ends', () => {
  const row = declared('.delete-question-buttons');
  expect(row).toContain('justify-content: space-between;');
  expect(row).toContain('margin-top: var(--space-24);');
  const button = declared('.delete-question-button');
  expect(button).toContain('flex: none;');
  expect(button).toContain('width: 6.5rem;');
  expect(button).toContain('height: 3rem;');
  // Forced colours take the fill away and draw this border.
  expect(button).toContain('border: 1px solid transparent;');
  // Below Keep, where large text leaves no room beside it, Delete is still at the right.
  expect(declared(DELETE)).toContain('margin-left: auto;');
});

test('the line for a failure is as high without one', () => {
  expect(declared('.delete-question-failure')).toContain('min-height: max(44px, 3rem);');
});

test('a failure fades in, whose end tells Delete that a long one moved it', () => {
  expect(declared('.delete-question-failure > *')).toContain(
    'animation: delete-question-failure-fade var(--motion-feedback);',
  );
});
