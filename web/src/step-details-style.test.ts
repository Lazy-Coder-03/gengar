import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'step-details.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('details fade in at their full height', () => {
  expect(declared('.step-details')).toContain(
    'animation: step-details-fade var(--motion-feedback);',
  );
  expect(stylesheet).toContain('@keyframes step-details-fade { from { opacity: 0; } }');
  expect(stylesheet.match(/@keyframes/g)).toHaveLength(1);
  expect(stylesheet).not.toMatch(/transform|transition|height/);
});

test('the parts stand 12 px apart and 24 px from what follows, with no box around them', () => {
  expect(declared('.step-details')).toContain('gap: var(--space-12);');
  expect(declared('.step-details')).toContain('margin: var(--space-4) 0 var(--space-24);');
  expect(stylesheet).not.toMatch(/border|background|outline/);
});

test('labels and sentences are muted', () => {
  const words = declared('.step-details-label, .step-details-sentence');
  expect(words).toContain('color: var(--color-text-muted);');
  expect(stylesheet.match(/--color-[a-z-]+/g)).toEqual(['--color-text-muted']);
});
