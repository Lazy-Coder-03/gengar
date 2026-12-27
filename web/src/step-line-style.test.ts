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

test('a line is at least 44 px high, muted and without a background', () => {
  const line = declared('.step-line');
  expect(line).toContain('min-height: 44px;');
  expect(line).toContain('color: var(--color-text-muted);');
  expect(line).toContain('font: var(--font-body);');
  expect(stylesheet).not.toMatch(/background|border|nowrap|--color-(?!text-muted)/);
});

test('a long name wraps, and marks stacked on a letter stay in the line', () => {
  const line = declared('.step-line');
  expect(line).toContain('overflow-wrap: anywhere;');
  expect(line).toContain('clip-path: inset(0);');
});

test('the name of a tool is in the code face and keeps its writing direction to itself', () => {
  const tool = declared('.step-line-tool');
  expect(tool).toContain('font: var(--font-code);');
  expect(tool).toContain('unicode-bidi: isolate;');
});

test('lines stand 4 px from the text, 24 px below a card, and touch each other', () => {
  const reply = readStylesheet('reply.css');
  expect(declared('.reply-steps', reply)).toBe(' margin: var(--space-4) 0; ');
  expect(declared('.step-line')).toContain('margin: 0;');
  const afterCard =
    '.reply-card + :is(.reply-markdown, .reply-steps, .working-line, .messages-status, .messages-failure)';
  expect(declared(afterCard, reply)).toContain('margin-top: var(--space-24);');
});
