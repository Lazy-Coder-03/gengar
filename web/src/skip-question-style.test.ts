import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'skip-question.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

test('it keeps its room, and is out of reach and fades while it does not show', () => {
  const [hidden = '', shown = ''] = stylesheet.split(
    '.skip-question-button.quiet-button[data-shown="true"]',
  );
  expect(hidden).toContain('.skip-question { margin-top: auto; padding-top: var(--space-16); }');
  expect(hidden).not.toContain('display: none;');
  expect(hidden).toContain('visibility: hidden;');
  expect(hidden).toContain('opacity: 0;');
  expect(hidden).toContain('opacity var(--motion-feedback)');
  expect(hidden).toContain('visibility var(--motion-feedback)');
  expect(shown).toContain('visibility: visible;');
  expect(shown).toContain('opacity: 1;');
  expect(stylesheet).toMatch(/@starting-style \{[^}]*opacity: 0;/);
});
