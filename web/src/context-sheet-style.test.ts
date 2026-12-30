import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout and applies no media query, so these read the stylesheets themselves.
function read(name: string): string {
  return readFileSync(join(import.meta.dirname, name), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ');
}

const own = read('context-sheet.css');
const component = readFileSync(join(import.meta.dirname, 'context-sheet.tsx'), 'utf8');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(own)?.[1] ?? '';
}

// The sheet's own rules in `ledge-sheet.css` are read by the model sheet's test.
test('it opens as the model sheet does', () => {
  expect(component).toContain("import './ledge-sheet.css';");
  expect(component).toContain('className="ledge-sheet context-sheet"');
});

test('from 900 px it stands above the context control', () => {
  const fromDesktop = own.slice(own.indexOf('@media (min-width: 56.25em)'));
  expect(fromDesktop).toContain('@supports (anchor-name: --context-control)');
  expect(fromDesktop).toContain(
    '.ledge-controls-context[aria-expanded="true"] { anchor-name: --context-control; }',
  );
  expect(fromDesktop).toContain('.context-sheet { position-anchor: --context-control; }');
  // A panel that loses its anchor jumps away while it fades.
  expect(fromDesktop).toContain('anchor-name var(--motion-exit) allow-discrete;');
  expect(fromDesktop).toContain('transition-timing-function: linear, step-end;');
});

test('a value stands tabular at the right, and under its name where both do not fit', () => {
  const row = declared('.context-sheet-row');
  expect(row).toContain('display: flex;');
  expect(row).toContain('flex-wrap: wrap;');
  expect(row).toContain('justify-content: space-between;');
  expect(declared('.context-sheet-name')).toContain('color: var(--color-text-muted);');
  const value = declared('.context-sheet-value');
  expect(value).toContain('margin: 0 0 0 auto;');
  expect(value).toContain('text-align: right;');
  expect(value).toContain('font-variant-numeric: tabular-nums;');
  // The server names the parts of the context, and a long name wraps.
  expect(row).toContain('overflow-wrap: anywhere;');
});

test('the parts stand 16 px apart, their headings at 700 and their sentences muted', () => {
  expect(declared('.context-sheet-parts')).toContain('gap: var(--space-16);');
  expect(declared('.context-sheet-heading')).toContain('font-weight: 700;');
  expect(declared('.context-sheet-sentence')).toContain('color: var(--color-text-muted);');
});

test('the button that is asking does not light up as one to press', () => {
  const asking = declared('.context-sheet-try[aria-disabled="true"]');
  expect(asking).toContain('background: var(--color-selected);');
  expect(asking).toContain('color: var(--color-text-muted);');
});

test('no bar, ring or tile', () => {
  // A colour in a list of transitions is followed by no colon.
  const busy = /\.context-sheet-try\[aria-disabled="true"\] \{[^}]*\}/;
  expect(own.replace(busy, '')).not.toMatch(/(background|border|box-shadow|outline)[a-z-]*:/);
  expect(own).not.toContain('gradient');
  expect(component).not.toMatch(/<(progress|meter|svg|table)\b/);
});
