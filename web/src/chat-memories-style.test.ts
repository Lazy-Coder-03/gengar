import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'chat-memories.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

const SCROLLER = '.delete-question-middle:has(> .chat-memories-number)';

test('the number stays in sight at the foot and at the top of the view', () => {
  const number = declared('.chat-memories-number');
  expect(number).toContain('position: sticky;');
  expect(number).toContain('top: 0;');
  expect(number).toContain('bottom: 0;');
  // The clip of a row that follows would else be drawn over it.
  expect(number).toContain('z-index: 1;');
  expect(number).toContain('background: var(--color-surface);');
  expect(number).toContain('border-block: 1px solid var(--color-line);');
  expect(number).toContain('font-weight: 700;');
  expect(number).toContain('font-variant-numeric: tabular-nums;');
});

test('a scroll moves nothing behind the list and hides no row under the number', () => {
  const scroller = declared(SCROLLER);
  expect(scroller).toContain('overscroll-behavior: contain;');
  // Its line, its padding and its borders.
  const number = declared('.chat-memories-number');
  expect(number).toContain('padding: var(--space-8) var(--space-16);');
  expect(number).toContain('font: var(--font-body);');
  expect(scroller).toContain('scroll-padding-top: calc(1.5rem + 2 * var(--space-8) + 2px);');
  // Large text breaks the number onto a second line.
  expect(stylesheet).toContain(
    `@container (width < 20rem) { ${SCROLLER} { scroll-padding-top: calc(2 * 1.5rem + 2 * var(--space-8) + 2px); } }`,
  );
});

test("a memory's text is clipped at its own box", () => {
  const text = declared('.chat-memories-text');
  expect(text).toContain('overflow: clip;');
  expect(text).toContain('clip-path: inset(0);');
  expect(text).toContain('overflow-wrap: anywhere;');
  // A clip on anything else would cut off the ring of Keep.
  expect(stylesheet.match(/overflow: |clip-path/g)).toHaveLength(2);
});

test('Keep stands at the right, also under the words, with room for either word', () => {
  const row = declared('.chat-memories-row');
  expect(row).toContain('flex-wrap: wrap;');
  expect(row).toContain('column-gap: var(--space-16);');
  expect(row).toContain('padding: var(--space-8) 0;');
  expect(declared('.chat-memories-words')).toContain('flex: 1 1 10rem;');
  const keep = declared('.chat-memories-keep');
  expect(keep).toContain('min-width: 4.5rem;');
  expect(keep).toContain('min-height: 44px;');
  expect(keep).toContain('margin-left: auto;');
  expect(keep).toContain('border: 1px solid var(--color-edge);');
  // Its ring is not cut off where a scroll stops at it.
  expect(keep).toContain('scroll-margin-block: var(--space-4);');
  const bothWords = declared('.chat-memories-keep::after');
  expect(bothWords).toContain('height: 0;');
  expect(bothWords).toContain('visibility: hidden;');
  expect(bothWords).toContain('content: "Keep\\a Kept";');
  expect(bothWords).toContain('white-space: pre;');
  // Kept is drawn in this weight, which is the wider one.
  expect(bothWords).toContain('font-weight: 500;');
});

test('a kept memory is told by fill and weight, at once', () => {
  const kept = declared('.chat-memories-keep[aria-pressed="true"]');
  expect(kept).toContain('background: var(--color-selected);');
  expect(kept).toContain('font-weight: 500;');
  expect(declared('.chat-memories-keep')).toContain(
    'transition: background-color var(--motion-instant);',
  );
});

test('Keep and Kept each go one step up under a mouse', () => {
  expect(declared('.chat-memories-keep[aria-disabled="false"]:hover')).toBe(
    ' background: var(--color-selected); ',
  );
  expect(declared('.chat-memories-keep[aria-pressed="true"][aria-disabled="false"]:hover')).toBe(
    ' background: var(--color-line); ',
  );
});

test('the list fades in at its full height', () => {
  expect(stylesheet).toContain('animation: chat-memories-fade var(--motion-feedback);');
  expect(stylesheet).toContain('@keyframes chat-memories-fade { from { opacity: 0; } }');
  expect(stylesheet).not.toMatch(/transform|translate/);
});
