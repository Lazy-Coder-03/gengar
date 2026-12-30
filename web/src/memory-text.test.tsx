import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from '@testing-library/react';
import { expect, test } from 'vitest';
import { MemoryText } from './memory-text.tsx';

test.each([
  ['Drinks tea', 'Drinks tea'],
  ['يشرب الشاي at four', 'يشرب الشاي at four'],
  ['Pays \u202Eeht\u2066 rent', 'Pays [U+202E]eht[U+2066] rent'],
  ['\u200B', '[U+200B]'],
])('%j is shown set apart from the text around it, with codes for what turns it', (text, shown) => {
  const { container } = render(<MemoryText text={text} />);
  const element = container.querySelector('bdi');
  expect(element?.textContent).toBe(shown);
  expect(element?.translate).toBe(false);
});

// jsdom has no layout, so this reads the stylesheet itself.
test('marks stacked on a letter are cut at the box of the text', () => {
  const styles = readFileSync(join(import.meta.dirname, 'memory-text.css'), 'utf8');
  for (const rule of ['overflow: clip;', 'clip-path: inset(0);', 'overflow-wrap: anywhere;']) {
    expect(styles).toContain(rule);
  }
});
