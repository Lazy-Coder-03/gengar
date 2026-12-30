import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout and applies no media query, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'picture-view.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('it lies over the whole page at every width, on the ground of the page and no scrim', () => {
  const view = declared('.picture-view');
  for (const rule of ['position: fixed;', 'inset: 0;', 'width: 100%;', 'height: 100%;']) {
    expect(view).toContain(rule);
  }
  for (const rule of ['max-width: none;', 'max-height: none;', 'margin: 0;', 'border: 0;']) {
    expect(view).toContain(rule);
  }
  expect(view).toContain('background: var(--color-page);');
  expect(declared('.picture-view::backdrop')).toBe(' background: transparent; ');
  expect(stylesheet).not.toContain('color-scrim');
  expect(stylesheet).not.toContain('min-width: 56.25em');
  // A closed dialog stays hidden.
  expect(view).not.toContain('display: flex');
  expect(declared('.picture-view[open]')).toContain('display: flex;');
});

test('the safe areas are kept', () => {
  expect(declared('.picture-view')).toContain(
    'padding: env(safe-area-inset-top) env(safe-area-inset-right) var(--safe-area-bottom, env(safe-area-inset-bottom)) env(safe-area-inset-left);',
  );
});

test('the picture is whole, 16 px from the edges and never larger than it is', () => {
  const picture = declared('.picture-view-picture');
  expect(picture).toContain('inset: var(--space-16);');
  expect(picture).toContain('max-width: calc(100% - var(--space-32));');
  expect(picture).toContain('max-height: calc(100% - var(--space-32));');
  expect(picture).not.toMatch(/(?:^| |;)(?:width|height):/);
  expect(stylesheet).not.toContain('object-fit');
});

test('a long name takes one line and is cut before its end', () => {
  const name = declared('.picture-view-name');
  for (const rule of ['display: flex;', 'overflow: hidden;', 'white-space: pre;']) {
    expect(name).toContain(rule);
  }
  expect(name).toContain('margin: 0 var(--space-16);');
  expect(declared('.picture-view-name-start')).toContain('text-overflow: ellipsis;');
  const end = declared('.picture-view-name-end');
  expect(end).toContain('flex: none;');
  expect(end).toContain('margin-right: auto;');
});

test('the word Save begins where the picture and the name do', () => {
  expect(declared('.picture-view-save')).toContain('padding: 0 var(--space-8);');
  expect(declared('.picture-view-save')).toContain('margin-left: calc(-1 * var(--space-8));');
});

test('the row is 44 px high', () => {
  const row = declared('.picture-view-row');
  expect(row).toContain('min-height: 44px;');
  expect(row).toContain('margin: var(--space-8) var(--space-16) var(--space-16);');
  expect(declared('.picture-view-save')).toContain('color: var(--color-link);');
  expect(declared('.picture-view-save')).toContain('min-height: 44px;');
  expect(declared('.picture-view-close')).toContain('margin-left: auto;');
});

test('the mark of a failure stays beside its sentence', () => {
  expect(declared('.picture-view-failure')).toContain('text-align: left;');
});

test('it fades in over feedback and out over exit', () => {
  expect(declared('.picture-view')).toContain('transition: opacity var(--motion-exit),');
  expect(declared('.picture-view')).toContain('display var(--motion-exit) allow-discrete;');
  expect(declared('.picture-view[open]')).toContain('transition: opacity var(--motion-feedback),');
  expect(stylesheet).toContain('@starting-style { .picture-view[open] { opacity: 0; } }');
  // The direction stays while it fades out.
  expect(declared('.picture-view')).toContain('flex-direction: column;');
  expect(stylesheet).not.toMatch(/transform|scale/);
});

test('with reduced motion it comes and goes at once', () => {
  expect(stylesheet).toContain(
    '@media (prefers-reduced-motion: reduce) { .picture-view, .picture-view[open] { transition: none; } }',
  );
});
