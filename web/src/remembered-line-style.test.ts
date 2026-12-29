import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
function readStylesheet(name: string): string {
  return readFileSync(join(import.meta.dirname, name), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ');
}

const stylesheet = readStylesheet('remembered-line.css');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

const ROOM = 'var(--remembered-line-room)';

test('it is at least 44 px high, and Undo drops under the words where both do not fit', () => {
  const line = declared('.remembered-line');
  expect(line).toContain('display: flex;');
  expect(line).toContain('flex-wrap: wrap;');
  expect(line).toContain('align-items: flex-start;');
  expect(line).toContain('column-gap: var(--space-12);');
  expect(line).toContain('min-height: 44px;');
  expect(line).toContain('--remembered-line-room: max(var(--space-8), (44px - 1.5rem) / 2);');
  expect(line).not.toMatch(/background|border/);
  const words = declared('.remembered-line-words');
  expect(words).toContain('flex: 1 1 12rem;');
  // Else a column narrower than that would scroll sideways.
  expect(words).toContain('min-width: 0;');
});

test('Undo is at least 44 by 44, at the right, level with the first line of the words', () => {
  expect(declared('.remembered-line-words')).toContain(`padding: ${ROOM} 0;`);
  const undo = declared('.remembered-line-text-button');
  expect(undo).toContain(`padding: ${ROOM} var(--space-8);`);
  expect(undo).toContain('min-width: 44px;');
  expect(undo).toContain('min-height: 44px;');
  // Its fill stands outside the column, so that its word ends where Show ends.
  expect(undo).toContain(`margin: 0 calc(-1 * var(--space-8)) calc(-1 * ${ROOM}) auto;`);
  expect(undo).toContain('color: var(--color-link);');
  expect(undo).toContain('font-weight: 500;');
  expect(undo).toContain('background: transparent;');
  expect(declared('.remembered-line-text-button:hover')).toBe(
    ' background: var(--color-selected); ',
  );
  expect(declared('.remembered-line-text-button:active')).toBe(' background: var(--color-line); ');
});

test('Undo is as wide as Undoing from the start, which is quiet and answers no press', () => {
  const longerWord = declared(
    '.remembered-line :is(.remembered-line-text-button, .quiet-button)::after',
  );
  expect(longerWord).toContain('content: attr(data-words);');
  expect(longerWord).toContain('white-space: pre;');
  expect(longerWord).toContain('height: 0;');
  expect(longerWord).toContain('visibility: hidden;');
  expect(declared('.remembered-line-text-button')).toContain('text-align: end;');
  const muted = ' color: var(--color-text-muted); ';
  expect(declared('.remembered-line button[data-busy]')).toBe(muted);
  const disabled = '.remembered-line-text-button[aria-disabled="true"]';
  expect(declared(disabled)).toBe(' background: transparent; cursor: default; ');
  // As specific as the rules for hover and press, so it has to come after them.
  expect(stylesheet.indexOf(disabled)).toBeGreaterThan(stylesheet.indexOf(':active'));
});

test('a suggested pin has a row of its own, with Pin at the right end', () => {
  const offer = declared('.remembered-line-offer');
  expect(offer).toContain('flex: 1 0 100%;');
  // 12 px stay free under the buttons, with the room under the line.
  expect(offer).toContain(`margin: ${ROOM} 0 calc(var(--space-12) - ${ROOM});`);
  // An answer too stands nearer to its own memory than to the next.
  expect(declared('.remembered-line-answer')).toContain(`margin: ${ROOM} 0 var(--space-12);`);
  const buttons = declared('.remembered-line-offer-buttons');
  expect(buttons).toContain('flex-wrap: wrap;');
  expect(buttons).toContain('margin-top: var(--space-8);');
  expect(declared('.remembered-line-offer-buttons > :last-child')).toBe(' margin-left: auto; ');
  const disabled = '.remembered-line .quiet-button[aria-disabled="true"]';
  expect(declared(disabled)).toBe(' background: var(--color-selected); cursor: default; ');
});

test('a notice has a row of its own under the words and Undo, in `danger`', () => {
  const notice = declared('.remembered-line-notice');
  expect(notice).toContain('flex: 1 0 100%;');
  expect(notice).toContain(`margin: ${ROOM} 0 0;`);
  expect(notice).toContain('color: var(--color-danger);');
  expect(stylesheet.match(/--color-danger/g)).toHaveLength(1);
});

// The room under the last row is the line's own. Undo reaches into it, and under the words into theirs.
test('an Undo under the words stands nearer to them than to the next line', () => {
  expect(declared('.remembered-line')).toContain(`padding-bottom: ${ROOM};`);
  expect(declared('.remembered-line-words')).toContain(`margin-bottom: calc(-1 * ${ROOM});`);
});

test('the ring of the words has round corners, as that of Undo', () => {
  expect(declared('.remembered-line-words')).toContain('border-radius: var(--radius-8);');
});

test('each sentence is clipped by itself, and nothing with a focus ring is', () => {
  const sentence = declared('.remembered-line-sentence');
  expect(sentence).toContain('overflow: clip;');
  expect(sentence).toContain('clip-path: inset(0);');
  expect(sentence).toContain('overflow-wrap: anywhere;');
  expect(stylesheet.match(/overflow: clip|clip-path/g)).toHaveLength(2);
});

test('a label lies over the marks of a memory in the row under it', () => {
  const label = declared('.remembered-line-label');
  expect(label).toContain('position: relative;');
  expect(label).toContain('background: var(--color-page);');
});

test('the words are quiet but for what counts now', () => {
  expect(declared('.remembered-line-words')).toContain('color: var(--color-text-muted);');
  expect(declared('.remembered-line-in-text-color')).toBe(' color: var(--color-text); ');
  expect(declared('.remembered-line-bold')).toBe(' font-weight: 700; ');
  expect(stylesheet).toContain(
    '.remembered-line-sentence + .remembered-line-sentence, .remembered-line-sentence + .remembered-line-list, .remembered-line-list + .remembered-line-sentence, .remembered-line-list > li + li { margin-top: var(--space-4); }',
  );
});

test('its distances: lines touch, 4 px to a text, 12 px to a heading, 24 px to a card', () => {
  expect(declared('.remembered-line')).toContain('margin: var(--space-4) 0;');
  expect(declared('.remembered-line:has(+ .remembered-line)')).toBe(' margin-bottom: 0; ');
  expect(declared('.remembered-line + .remembered-line')).toBe(' margin-top: 0; ');
  expect(declared('.reply-card + .remembered-line')).toBe(' margin-top: var(--space-24); ');
  const heading = '.remembered-line + .reply-markdown > :is(h3, h4, h5, h6):first-child';
  expect(declared(heading)).toBe(' margin-top: var(--space-12); ');
});

test('movement: it fades over `feedback`, which reduced motion makes none, and never slides', () => {
  const fade = 'animation: remembered-line-fade var(--motion-feedback);';
  expect(declared('.remembered-line-said')).toContain(fade);
  expect(declared('.remembered-line-text-button')).toContain(fade);
  expect(stylesheet).toContain('@keyframes remembered-line-fade { from { opacity: 0; } }');
  expect(stylesheet).not.toMatch(/transform|translate|line-through/);
  const [, reduced = ''] = readStylesheet('tokens.css').split('(prefers-reduced-motion: reduce)');
  expect(reduced).toContain('--motion-feedback: 0ms linear;');
});

// Tells a line without Undo from a sentence of the agent that reads like one.
test('its first words are muted, which a reply has only behind the rule of a quote', () => {
  expect(declared('.remembered-line-words')).toContain('color: var(--color-text-muted);');
  expect(declared('.remembered-line-label')).not.toMatch(/(?:^| )color:/);
  const rules = readStylesheet('reply-markdown.css').matchAll(/([^{}]+)\{([^{}]*)\}/g);
  const muted = [...rules].filter(([, , declares]) => declares?.includes('--color-text-muted'));
  expect(muted.map(([, selector]) => selector?.trim())).toEqual([
    '.reply-markdown-destination',
    '.reply-markdown-note',
    '.reply-markdown blockquote',
  ]);
  expect(muted[2]?.[2]).toContain('border-left: 2px solid');
});
