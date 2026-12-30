import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout and applies no media query, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'question.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

const SAFE = '.question-button[data-act="keep"]';
const ACT = '.question-button[data-act="act"]';

test('it stands in the middle at every width, at most 400 wide', () => {
  const box = declared('.question');
  expect(box).toContain('width: min(100% - var(--space-32), 400px);');
  expect(box).toContain('margin: auto;');
  expect(box).toContain('padding: var(--space-16);');
  expect(box).toContain('border-radius: var(--radius-8);');
  // Large text on a low screen.
  expect(box).toContain('max-height: calc(100% - var(--space-32));');
  expect(box).toContain('overflow-y: auto;');
  // A closed dialog stays hidden.
  expect(box).not.toContain('display');
  expect(stylesheet).not.toContain('min-width: 56.25em');
});

test('the heading and the sentences', () => {
  expect(declared('.question-heading')).toContain('font: var(--font-heading);');
  expect(declared('.question p')).toContain('margin: var(--space-8) 0 0;');
  expect(declared('.question .question-aside')).toContain('color: var(--color-text-muted);');
});

test('the heading stays at the top where large text makes the question scroll', () => {
  const heading = declared('.question-heading');
  expect(heading).toContain('position: sticky;');
  // As far up as the padding goes, so that no sentence shows above it.
  expect(heading).toContain('top: calc(-1 * var(--space-16));');
  expect(heading).toContain('background: var(--color-surface);');
});

test('the buttons stand at both ends, and the act drops below at the right', () => {
  const row = declared('.question-buttons');
  expect(row).toContain('display: flex;');
  expect(row).toContain('flex-wrap: wrap;');
  expect(row).toContain('justify-content: space-between;');
  expect(row).toContain('margin-top: var(--space-24);');
  expect(declared(ACT)).toContain('margin-left: auto;');
});

test('the buttons are at least 104 by 48, and larger with their words', () => {
  const button = declared('.question-button');
  expect(button).toContain('min-width: 6.5rem;');
  expect(button).toContain('min-height: 3rem;');
  expect(button).toContain('padding: 0 var(--space-12);');
  expect(button).not.toMatch(/(?:^| )(?:width|height):/);
  // Forced colours take the fill away and draw this border.
  expect(button).toContain('border: 1px solid transparent;');
});

test('the safe button is quiet and the act is violet, never amber', () => {
  expect(declared(SAFE)).toContain('background: var(--color-selected);');
  expect(declared(SAFE)).toContain('color: var(--color-text);');
  const act = declared(ACT);
  expect(act).toContain('background: var(--color-link);');
  expect(act).toContain('color: var(--color-page);');
  expect(act).toContain('font-weight: 700;');
  expect(declared(`${SAFE}:active`)).toContain('background: var(--color-line);');
  expect(declared(`${ACT}:active`)).toContain(
    'background: color-mix(in srgb, var(--color-link) 75%, var(--color-text));',
  );
  expect(stylesheet).not.toContain('--color-danger');
});

test('a phone keeps no hover colour', () => {
  const hover = stylesheet.split('@media (hover: hover) {')[1];
  expect(hover).toContain(`${SAFE}:hover { background: var(--color-line); }`);
  expect(hover).toContain(
    `${ACT}:hover { background: color-mix(in srgb, var(--color-link) 85%, var(--color-text)); }`,
  );
});

test('it fades in where it stands, scrim with it, and closes at once', () => {
  expect(stylesheet).toContain(
    '.question[open], .question[open]::backdrop { transition: opacity var(--motion-feedback); }',
  );
  expect(stylesheet).toContain(
    '@starting-style { .question[open], .question[open]::backdrop { opacity: 0; } }',
  );
  expect(stylesheet).not.toMatch(/transform|translate|animation|allow-discrete/);
});
