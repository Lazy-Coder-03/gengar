import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout and applies no media query, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'delete-question.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

const DELETE = '.delete-question-button[data-act="delete"]';

// Something stands under the sentences.
const WITH_CHILDREN = '.delete-question:has(.delete-question-top:not(:last-child))';

test('the question is measured against the visible page', () => {
  // What a browser's bars or a keyboard cover is not part of it.
  const box = declared('.delete-question');
  expect(box).toContain(
    'inset: var(--app-top, 0px) 0 calc(100% - var(--app-top, 0px) - var(--app-height, 100dvh));',
  );
  expect(box).toContain('max-height: calc(var(--app-height, 100dvh) - var(--space-32));');
  expect(box).toContain('margin: auto;');
});

test('with children the sentences scroll with them, over a foot that stands still', () => {
  // The parts stand below each other only while it is open: a closed dialog stays hidden.
  expect(declared('.delete-question')).not.toContain('display');
  expect(declared('.delete-question[open]')).toContain('display: flex;');
  expect(declared('.delete-question[open]')).toContain('flex-direction: column;');

  const middle = declared(`${WITH_CHILDREN} .delete-question-middle`);
  expect(middle).toContain('flex: 0 1 auto;');
  // Two rows of 44 px: on a lower screen the question scrolls, and its rows can still be read.
  expect(middle).toContain('min-height: 5.5rem;');
  expect(middle).toContain('overflow-y: auto;');
  const foot = declared(`${WITH_CHILDREN} .delete-question-bottom`);
  expect(foot).toContain('padding-top: var(--space-16);');
  expect(foot).toContain('border-top: 1px solid var(--color-line);');
  // The question itself scrolls only when its parts do not fit at their least height.
  expect(declared('.delete-question')).toContain('overflow-y: auto;');
  expect(declared('.delete-question-middle, .delete-question-bottom')).toContain('flex: none;');
});

test('with children the name scrolls away with the rest', () => {
  const head = declared(`${WITH_CHILDREN} .delete-question-head`);
  expect(head).toContain('position: static;');
  expect(head).toContain('max-height: none;');
});

test('with children no room is kept for a failure, which takes 30 % of the page at most', () => {
  const failure = declared(`${WITH_CHILDREN} .delete-question-failure`);
  expect(failure).toContain('min-height: 0;');
  expect(failure).toContain('max-height: calc(0.3 * var(--app-height, 100dvh));');
  expect(failure).toContain('overflow-y: auto;');
  expect(declared(`${WITH_CHILDREN} .delete-question-failure:empty`)).toContain('margin-top: 0;');
  // Words for a screen reader alone bring no scrollbar.
  expect(declared('.delete-question-failure > .visually-hidden')).toContain('top: 0;');
});

test('the name and the start stay in sight where the question scrolls, and take half the screen at most', () => {
  const head = declared('.delete-question-head');
  expect(head).toContain('position: sticky;');
  expect(head).toContain('top: 0;');
  // The sentences go by under it.
  expect(head).toContain('background: var(--color-surface);');
  // A higher one would cover them for as long as they are there. The rest of its name scrolls.
  expect(head).toContain('max-height: 50dvh;');
  expect(head).toContain('overflow-y: auto;');
});

test('the question fades in at its place', () => {
  const box = declared('.delete-question');
  expect(box).toContain('width: min(100% - var(--space-32), 400px);');
  expect(box).toContain('margin: auto;');
  // Its parts have the space, so that a line can go across the whole width.
  expect(box).toContain('padding: 0;');
  expect(declared('.delete-question-top')).toContain('padding: var(--space-16) var(--space-16) 0;');
  expect(declared('.delete-question-bottom')).toContain(
    'padding: var(--space-24) var(--space-16) var(--space-16);',
  );
  expect(box).toContain('border-radius: var(--radius-8);');
  expect(stylesheet).toContain(
    '.delete-question[open], .delete-question[open]::backdrop { transition: opacity var(--motion-feedback); }',
  );
  expect(stylesheet).toContain(
    '@starting-style { .delete-question[open], .delete-question[open]::backdrop { opacity: 0; } }',
  );
  expect(stylesheet).not.toMatch(/transform|translate/);
  expect(stylesheet).not.toContain('min-width: 56.25em');
});

test('a ready Delete is amber with dark words', () => {
  const ready = declared(DELETE);
  expect(ready).toContain('background: var(--color-danger);');
  expect(ready).toContain('color: var(--color-page);');
  expect(ready).toContain('font-weight: 700;');
  expect(declared(`${DELETE}[aria-disabled="false"]:hover`)).toContain(
    'background: color-mix(in srgb, var(--color-danger) 85%, var(--color-text));',
  );
  expect(declared(`${DELETE}[aria-disabled="false"]:active`)).toContain(
    'background: color-mix(in srgb, var(--color-danger) 75%, var(--color-text));',
  );
});

test('a ready Delete is amber with dark words: one that cannot be pressed is not', () => {
  // One class more than the rule of either button, so it wins wherever it stands.
  const notReady = declared(
    '.delete-question-buttons .delete-question-button[aria-disabled="true"]',
  );
  expect(notReady).toContain('background: var(--color-selected);');
  expect(notReady).toContain('color: var(--color-text-muted);');
  // It must not look ready for a moment longer than it is.
  expect(notReady).toContain('transition: none;');
});

test('the buttons keep their ends, and their size at the default text size', () => {
  const row = declared('.delete-question-buttons');
  expect(row).toContain('justify-content: space-between;');
  expect(row).toContain('gap: var(--space-12);');
  const button = declared('.delete-question-button');
  expect(button).toContain('flex: none;');
  // Large text leaves less room in a row, and needs more in a button.
  expect(button).toContain('min-width: min(6.5rem, 40%);');
  expect(button).toContain('min-height: max(48px, 1.5rem + var(--space-16));');
  // Forced colours take the fill away and draw this border.
  expect(button).toContain('border: 1px solid transparent;');
  // Below Keep, where large text leaves no room beside it, Delete is still at the right.
  expect(declared(DELETE)).toContain('margin-left: auto;');
});

test('Delete is as wide as Deleting from the start', () => {
  const widestWord = declared(`${DELETE}::after`);
  expect(widestWord).toContain('display: block;');
  expect(widestWord).toContain('height: 0;');
  expect(widestWord).toContain('visibility: hidden;');
  expect(widestWord).toContain('content: "Deleting";');
});

test('the line for a failure is as high without one', () => {
  expect(declared('.delete-question-failure')).toContain('min-height: max(44px, 3rem);');
});

test('a failure fades in, whose end tells Delete that a long one moved it', () => {
  expect(declared('.delete-question-failure > *')).toContain(
    'animation: delete-question-failure-fade var(--motion-feedback);',
  );
  // Chrome may tell no end of a fade of 0 ms, which `feedback` is with reduced motion.
  const reducedMotionRules = stylesheet.split('@media (prefers-reduced-motion: reduce)')[1];
  expect(reducedMotionRules).toContain('.delete-question-failure > * { animation-duration: 1ms; }');
});

test('a sentence that is over is neither seen nor read out', () => {
  expect(declared('.delete-question-extra[data-over="true"]')).toBe(' visibility: hidden; ');
});

test('the end of an unseen movement tells Delete that the list moved it', () => {
  expect(declared('.delete-question-buttons[data-memories="read"]')).toContain(
    'animation: delete-question-buttons-placed 1ms;',
  );
  expect(stylesheet).toContain('@keyframes delete-question-buttons-placed {');
});

test('the unseen words of a failure scroll with it, and not the whole question', () => {
  expect(declared('.delete-question-failure')).toContain('position: relative;');
});

test('while there is no list the foot stands still without its line', () => {
  const withoutList =
    '.delete-question:has(.delete-question-top + .delete-question-memories) .delete-question-bottom';
  expect(declared(withoutList)).toContain('border-top-color: transparent;');
});
