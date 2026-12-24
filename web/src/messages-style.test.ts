import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'messages.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('a sent message keeps its line breaks, to the right and at most 85 % wide', () => {
  const sent = declared('.messages-message[data-role="user"]');
  expect(sent).toContain('white-space: pre-wrap;');
  expect(sent).toContain('margin-left: auto;');
  expect(sent).toContain('max-width: 85%;');
  expect(sent).toContain('overflow-wrap: anywhere;');
});

test('skeletons never move', () => {
  const skeletonRules = stylesheet.match(/[^{}]*messages-skeleton[^{}]*\{[^}]*\}/g) ?? [];
  expect(skeletonRules).toHaveLength(3);
  expect(skeletonRules.join()).not.toMatch(/animation|transition/);
});

test('a message that was just sent fades in and rises from 16 px below', () => {
  expect(declared('.messages-message[data-arrived="true"]')).toContain(
    'animation: messages-arrive var(--motion-feedback);',
  );
  expect(stylesheet).toContain(
    '@keyframes messages-arrive { from { opacity: 0; transform: translateY(var(--space-16)); } }',
  );
});

test('a failure is in the danger colour, and its sentence wraps beside the mark', () => {
  expect(declared('.messages-failure')).toContain('color: var(--color-danger);');
  const sentence = declared('.messages-failure-sentence');
  expect(sentence).toContain('flex: 1;');
  expect(sentence).toContain('min-width: 0;');
});

test('a failure with nothing above it starts where the other states do', () => {
  expect(declared('.messages-failure:first-child')).toContain('margin-top: 0;');
});
