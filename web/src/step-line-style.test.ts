import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheets themselves.
function readStylesheet(name: string): string {
  return readFileSync(join(import.meta.dirname, name), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ');
}

const stylesheet = readStylesheet('step-line.css');

// What the first rule written with exactly this selector declares.
function declared(selector: string, rules = stylesheet): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(rules)?.[1] ?? '';
}

test('a line is a quiet button at least 44 px high', () => {
  const line = declared('.step-line');
  expect(line).toContain('min-height: 44px;');
  expect(line).toContain('color: var(--color-text-muted);');
  expect(line).toContain('font: var(--font-body);');
  expect(line).toContain('background: transparent;');
  expect(declared('.step-line:active')).toContain('var(--color-line)');
  // After the hover, or a line under a mouse would not change when it is pressed.
  expect(stylesheet).toContain(
    '@media (hover: hover) { .step-line:hover { background: var(--color-selected); } } .step-line:active {',
  );
  expect(stylesheet).not.toMatch(/nowrap|--color-(?:text\)|danger|edge)/);
});

// On the button itself a clip would cut off the focus ring, and the wrapping would break Show.
test('a long name wraps, and marks stacked on a letter stay in the words', () => {
  const words = declared('.step-line-words');
  expect(words).toContain('overflow-wrap: anywhere;');
  expect(words).toContain('clip-path: inset(0);');
  // A clip path cuts what is drawn, and marks could still make the list scroll sideways.
  expect(words).toContain('overflow: clip;');
  // A subject has its own clip, or its marks would cover the words of the page above it.
  const subject = declared('.step-line-subject');
  expect(subject).toContain('display: block;');
  expect(subject).toContain('overflow: clip;');
  expect(subject).toContain('clip-path: inset(0);');
  expect(stylesheet.match(/clip-path|overflow/g)).toHaveLength(5);
});

test('the last row stands 12 px from what is not of its line', () => {
  expect(declared('.step-line-rows')).toContain('margin-bottom: var(--space-12);');
});

test('Show stands at the right in the colour of a link', () => {
  expect(declared('.step-line-words')).toContain('flex: 1;');
  const show = declared('.step-line-show');
  expect(show).toContain('color: var(--color-link);');
  expect(show).toContain('font-weight: 500;');
});

test('the subject of a row is in the code face, and its kind and state on rows of their own', () => {
  // As high as a line of the words, or it would stand above the Show beside it.
  expect(declared('.step-line-subject')).toMatch(/font: var\(--font-code\); line-height: 1\.5rem;/);
  expect(declared('.step-line-kind, .step-line-state')).toContain('display: block;');
});

test('the name of a tool is in the code face and keeps its writing direction to itself', () => {
  const tool = declared('.step-line-tool');
  expect(tool).toContain('font: var(--font-code);');
  expect(tool).toContain('unicode-bidi: isolate;');
});

test('lines stand 4 px from the text, 24 px below a card, and touch each other', () => {
  const reply = readStylesheet('reply.css');
  expect(declared('.reply-steps', reply)).toBe(' margin: var(--space-4) 0; ');
  expect(declared('.step-line')).toContain('margin: 0 calc(-1 * var(--space-8));');
  const afterCard =
    '.reply-card + :is(.reply-markdown, .reply-steps, .working-line, .messages-status, .messages-failure)';
  expect(declared(afterCard, reply)).toContain('margin-top: var(--space-24);');
});
