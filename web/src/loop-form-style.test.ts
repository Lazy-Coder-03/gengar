import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so this reads the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'loop-form.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

test('the task grows from 4 lines to 40 % of the page, and then scrolls', () => {
  expect(stylesheet).toMatch(
    /\.loop-form-task, \.loop-form-grow::after \{[^}]*min-height: calc\(6rem \+ 2 \* var\(--space-12\)\); max-height: max\(6rem \+ 2 \* var\(--space-12\), 40cqh\);/,
  );
  expect(stylesheet).toMatch(/\.loop-form-task \{[^}]*resize: none;/);
});

test('the stored task keeps its line breaks in the box that clips it', () => {
  expect(stylesheet).toMatch(
    /\.loop-form-stored-task > \.memory-text \{[^}]*white-space: pre-wrap;/,
  );
});

test('the form and the fields of When fade in', () => {
  expect(stylesheet).toMatch(
    /\.loop-form, \.loop-form-fade \{ animation: loop-form-fade var\(--motion-feedback\);/,
  );
});
