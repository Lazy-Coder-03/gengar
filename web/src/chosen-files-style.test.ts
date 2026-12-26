import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'chosen-files.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('a row is at least 48 high, 4 under the one before, 8 from the edge of the box', () => {
  const row = declared('.chosen-files-row');
  expect(row).toContain('min-height: 3rem;');
  expect(row).toContain('padding-left: var(--space-8);');
  expect(declared('.chosen-files-item:not([data-first]) .chosen-files-row')).toContain(
    'margin-top: var(--space-4);',
  );
  // The gap of the row that becomes the first one goes over the time the row above closes.
  expect(row).toContain('transition: margin-top var(--motion-feedback);');
});

test('picture and buttons drop to a line under a name narrower than 7.5rem', () => {
  expect(declared('.chosen-files-row')).toContain('flex-wrap: wrap;');
  expect(declared('.chosen-files-words')).toContain('flex: 1 1 7.5rem;');
  expect(declared('.chosen-files-words')).toContain('min-width: 0;');
  expect(declared('.chosen-files-buttons')).toContain('margin-left: auto;');
  expect(declared('.chosen-files-buttons')).toContain('flex-wrap: wrap;');
});

test('a name is cut before its end, and nothing leaves the row', () => {
  expect(declared('.chosen-files-name-start')).toContain('text-overflow: ellipsis;');
  expect(declared('.chosen-files-name-start')).toContain('overflow: hidden;');
  expect(declared('.chosen-files-name-end')).toContain('flex: none;');
  expect(declared('.chosen-files-clip')).toContain('overflow: hidden;');
});

test('the texts that are only read stay in their rows, and scroll with them', () => {
  expect(declared('.chosen-files-clip')).toContain('position: relative;');
});

// An end wider than the row is cut at its left, so the ending stays and Remove stays clear.
test('an ending of very wide letters stays inside the words', () => {
  expect(declared('.chosen-files-name')).toContain('overflow: hidden;');
  expect(declared('.chosen-files-name')).toContain('justify-content: flex-end;');
  expect(declared('.chosen-files-name-end')).toContain('margin-right: auto;');
});

test('how a file stands is muted with tabular figures, a failure in danger', () => {
  const state = declared('.chosen-files-state');
  expect(state).toContain('color: var(--color-text-muted);');
  expect(state).toContain('font-variant-numeric: tabular-nums;');
  expect(declared('.chosen-files-failure')).toContain('color: var(--color-danger);');
  expect(declared('.chosen-files-size')).toContain('white-space: nowrap;');
});

test('in a box under 26rem, buttons with Try again take a line of their own', () => {
  expect(stylesheet).toContain(
    '@container (width < 26rem) { .chosen-files-buttons:has(.quiet-button) { flex-basis: 100%; } }',
  );
});

test('a picture fills a square of 40 with a radius of 4, selected until it is drawn', () => {
  const square = declared('.chosen-files-picture');
  expect(square).toContain('width: 40px;');
  expect(square).toContain('height: 40px;');
  expect(square).toContain('border-radius: var(--radius-4);');
  expect(square).toContain('background: var(--color-selected);');
  expect(declared('.chosen-files-picture :is(canvas, img)')).toContain('object-fit: cover;');
});

test('Remove is a quiet word, 44 high, that answers the pointer and a press', () => {
  const remove = declared('.chosen-files-remove');
  expect(remove).toContain('min-width: 44px;');
  expect(remove).toContain('min-height: 44px;');
  expect(remove).toContain('background: transparent;');
  expect(remove).toContain('color: var(--color-text-muted);');
  expect(remove).toContain('font-weight: 500;');
  expect(stylesheet).toContain(
    '@media (hover: hover) { .chosen-files-remove:hover { background: var(--color-selected);',
  );
  expect(declared('.chosen-files-remove:active')).toContain('background: var(--color-line);');
  expect(declared('.chosen-files-buttons button:focus-visible')).toContain('outline-offset: -2px;');
});

test('a row grows and closes by its height, pictures and failures fade, all over feedback', () => {
  expect(declared('.chosen-files-item[data-added]')).toContain(
    'animation: chosen-files-grows var(--motion-feedback);',
  );
  const leaving = declared('.chosen-files-item[data-leaving]');
  expect(leaving).toContain('grid-template-rows: minmax(0, 0fr);');
  expect(leaving).toContain('animation: chosen-files-closes var(--motion-feedback);');
  for (const fading of ['.chosen-files-failure', '.chosen-files-picture canvas']) {
    expect(declared(fading)).toContain('animation: chosen-files-appear var(--motion-feedback);');
  }
  expect(declared('.chosen-files-picture img')).toContain(
    'transition: opacity var(--motion-feedback);',
  );
});

// The motion tokens are 0 ms where less motion is asked for, so no other duration may stand here.
test('the reduced form comes with the tokens', () => {
  expect(stylesheet).not.toMatch(/\d+m?s\b/);
  expect(stylesheet).not.toContain('transform');
});

test('a closed row leaves the page when the motion of its closing has ended', () => {
  const component = readFileSync(join(import.meta.dirname, 'chosen-files.tsx'), 'utf8');
  const tokens = readFileSync(join(import.meta.dirname, 'tokens.css'), 'utf8');
  const milliseconds = /ROW_CLOSES_MILLISECONDS = (\d+);/.exec(component)?.[1];
  expect(tokens).toContain(`--motion-feedback: ${milliseconds}ms cubic-bezier`);
});
