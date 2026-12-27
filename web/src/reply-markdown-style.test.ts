import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { FADE_MILLISECONDS } from './use-paced-text.ts';

// jsdom has no layout, so these read the stylesheets themselves.
function stylesheet(name: string): string {
  return readFileSync(join(import.meta.dirname, name), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ');
}

test('a new word only fades in, and stays in its place', () => {
  const styles = stylesheet('reply-markdown.css');
  expect(styles).toContain(
    '.reply-markdown-new { animation: reply-markdown-word var(--motion-word); }',
  );
  expect(styles).toContain('@keyframes reply-markdown-word { from { opacity: 0; } }');
});

test('its fade takes as long as the page waits to join it to the text', () => {
  expect(stylesheet('tokens.css')).toContain(`--motion-word: ${FADE_MILLISECONDS}ms `);
});
