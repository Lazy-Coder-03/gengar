import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'always-allow-step.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

// So the second press is never where the first one was.
test('the texts are as high as the buttons they replace', () => {
  const texts = declared('.always-allow-step-texts');
  expect(texts).toContain('min-height: calc(3rem + var(--space-8) + max(44px, 3rem));');
  expect(texts).toContain('gap: var(--space-12);');
  expect(declared('.always-allow-step .decision-buttons')).toContain(
    'margin-top: var(--space-16);',
  );
});

test('the step fades in at its full height', () => {
  const step = declared('.always-allow-step');
  expect(step).toContain('animation: always-allow-step-fade var(--motion-feedback);');
  expect(stylesheet).toContain('@keyframes always-allow-step-fade { from { opacity: 0; } }');
  expect(stylesheet).not.toMatch(/transform|translate|grid-template-rows|max-height/);
});

test('it comes into view with 12 px under it', () => {
  expect(declared('.always-allow-step')).toContain('scroll-margin-bottom: var(--space-12);');
});

test('Always allow has 16 px at the sides of its words, and Cancel none', () => {
  const allow = '.always-allow-step .decision-buttons-button[data-decision="allow"]';
  expect(declared(allow)).toContain('padding: 0 var(--space-16);');
  // Also where it stands below Cancel.
  expect(declared(allow)).toContain('margin-left: auto;');
  expect(stylesheet.match(/padding/g)).toHaveLength(1);
});

test('the way to undo it is quiet', () => {
  expect(declared('.always-allow-step-undo')).toContain('color: var(--color-text-muted);');
});
