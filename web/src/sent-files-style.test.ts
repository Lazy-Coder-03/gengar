import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'sent-files.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('one picture has a room of 240 by 180, several have squares of 116 in two columns', () => {
  const list = declared('.sent-files');
  expect(list).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));');
  expect(list).toContain('gap: var(--space-8);');
  expect(list).toContain('width: 240px;');
  expect(list).toContain('max-width: 100%;');
  expect(declared('.sent-files-room')).toContain('aspect-ratio: 1;');
  const alone = declared('.sent-files-room[data-alone]');
  expect(alone).toContain('grid-column: 1 / -1;');
  expect(alone).toContain('aspect-ratio: 4 / 3;');
});

test('a room is filled until its picture is there, and where it did not load', () => {
  const unfilled = declared('.sent-files-room') + declared('.sent-files-room[data-alone]');
  expect(unfilled).not.toContain('background');
  expect(declared('.sent-files-room:has([data-waiting], .sent-files-failed)')).toContain(
    'background: var(--color-selected);',
  );
  expect(declared('.sent-files-failed')).toContain('color: var(--color-text-muted);');
});

test('a picture stands whole at the upper left, and never gives its room a size', () => {
  const picture = declared('.sent-files-picture');
  expect(declared('.sent-files-room')).toContain('position: relative;');
  for (const rule of ['position: absolute;', 'top: 0;', 'left: 0;']) {
    expect(picture).toContain(rule);
  }
  expect(picture).toContain('max-width: 100%;');
  expect(picture).toContain('max-height: 100%;');
  expect(picture).toContain('border-radius: var(--radius-4);');
  expect(stylesheet).not.toContain('object-fit: cover');
});

test('a picture fades in once it is there', () => {
  expect(declared('.sent-files-picture')).toContain('transition: opacity var(--motion-feedback);');
  expect(declared('.sent-files-picture[data-waiting]')).toBe(' opacity: 0; ');
});

test('a press on a picture takes its whole room, and the button shows no frame of its own', () => {
  const button = declared('.sent-files-open');
  for (const rule of ['position: absolute;', 'inset: 0;', 'padding: 0;', 'border: 0;']) {
    expect(button).toContain(rule);
  }
  expect(button).toContain('background: transparent;');
});

// A picture can fill its room, so a colour behind the button alone would not show.
test('the hover and press colour of a picture reaches 4 px beyond its room', () => {
  const ground = declared('.sent-files-open::before');
  for (const rule of ['position: absolute;', 'inset: calc(-1 * var(--space-4));']) {
    expect(ground).toContain(rule);
  }
  expect(ground).toContain('border-radius: var(--radius-8);');
  expect(ground).toContain('transition: background-color var(--motion-instant);');
  expect(stylesheet).toContain(
    '@media (hover: hover) { .sent-files-open:hover::before { background: var(--color-selected); } }',
  );
  expect(declared('.sent-files-open:active::before')).toBe(' background: var(--color-selected); ');
});

test('a file is a row of at least 48 px at the default text size', () => {
  expect(declared('.sent-files-row')).toContain('grid-column: 1 / -1;');
  expect(declared('.sent-files-link')).toContain('min-height: 3rem;');
});

test('a long name is cut before its end', () => {
  expect(declared('.sent-files-name-start')).toContain('text-overflow: ellipsis;');
  const end = declared('.sent-files-name-end');
  expect(end).toContain('flex: none;');
  // The room left over is at the right, and what is too wide leaves at the left.
  expect(end).toContain('margin-right: auto;');
  expect(declared('.sent-files-name')).toContain('justify-content: flex-end;');
  expect(declared('.sent-files-name')).toContain('overflow: hidden;');
});

// The message is cut 12 px outside the words, and the link begins 8 px outside them.
test('the ring of a file ends 2 px inside the edge of its message', () => {
  expect(declared('.sent-files-link')).toContain('margin: 0 calc(-1 * var(--space-8));');
  expect(declared('.sent-files-link:focus-visible')).toBe(' outline-offset: 0; ');
  expect(declared('.sent-files-link')).not.toMatch(/clip|overflow/);
  expect(declared('.sent-files-words')).toContain('clip-path: inset(0);');
});

// `line` cannot be told from the ground of a message.
test('a row changes its colour under a mouse only, and at a press', () => {
  expect(stylesheet).toContain(
    '@media (hover: hover) { .sent-files-link:hover { background: var(--color-selected); } }',
  );
  expect(declared('.sent-files-link:active')).toBe(' background: var(--color-selected); ');
});
