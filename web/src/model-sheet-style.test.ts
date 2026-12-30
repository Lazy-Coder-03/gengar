import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout and applies no media query, so these read the stylesheets themselves.
function read(name: string): string {
  return readFileSync(join(import.meta.dirname, name), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ');
}

const shared = read('ledge-sheet.css');
const own = read('model-sheet.css');

// The blocks stand in this order: a phone's rules, the desktop's, reduced motion.
const [phoneRules = '', fromDesktop = ''] = shared.split('@media (min-width: 56.25em)');
const [desktopRules = '', reducedMotionRules = ''] = fromDesktop.split(
  '@media (prefers-reduced-motion: reduce)',
);

// What the first rule written with exactly this selector declares.
function declared(selector: string, rules: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(rules)?.[1] ?? '';
}

// The properties that change over time, without the two that only keep the sheet drawn meanwhile.
function moving(rule: string): string[] {
  const transition = /transition: ([^;]*);/.exec(rule)?.[1] ?? '';
  return transition.split(', ').filter((part) => !part.endsWith('allow-discrete'));
}

test('below 900 px the sheet rises from the bottom edge and leaves faster', () => {
  const closed = declared('.ledge-sheet', phoneRules);
  expect(closed).toContain('inset: auto 0 0;');
  expect(closed).toContain('width: 100%;');
  expect(closed).toContain('border-width: 1px 0 0;');
  expect(closed).toContain('border-radius: var(--radius-0);');
  expect(closed).toContain('max-height: calc(100% - var(--space-48));');
  expect(closed).toContain('overflow-y: auto;');
  expect(closed).toContain('transform: translateY(100%);');
  expect(moving(closed)).toEqual(['transform var(--motion-exit)']);
  const open = declared('.ledge-sheet[open]', phoneRules);
  expect(open).toContain('transform: translateY(0);');
  expect(moving(open)).toEqual(['transform var(--motion-transition)']);
  expect(moving(declared('.ledge-sheet::backdrop', phoneRules))).toEqual([
    'opacity var(--motion-exit)',
  ]);
  expect(moving(declared('.ledge-sheet[open]::backdrop', phoneRules))).toEqual([
    'opacity var(--motion-transition)',
  ]);
  expect(phoneRules).toContain(
    '@starting-style { .ledge-sheet[open] { transform: translateY(100%); } .ledge-sheet[open]::backdrop { opacity: 0; } }',
  );
});

test('the head stays while the rest scrolls', () => {
  const head = declared('.ledge-sheet-head', phoneRules);
  expect(head).toContain('position: sticky;');
  expect(head).toContain('top: 0;');
  expect(head).toContain('background: var(--color-surface);');
  expect(declared('.ledge-sheet-close', phoneRules)).toContain('min-height: 44px;');
  expect(declared('.ledge-sheet-close', phoneRules)).toContain('min-width: 44px;');
});

test('a focused option scrolls to below the head, whose heading takes two lines in large text', () => {
  expect(declared('.model-sheet-option', own)).toContain(
    'scroll-margin-top: calc(3rem + var(--space-16));',
  );
});

test('from 900 px it is a panel of 24rem above its control, which fades in as it rises', () => {
  const panel = declared('.ledge-sheet', desktopRules);
  expect(panel).toContain('width: 24rem;');
  expect(panel).toContain('border-width: 1px;');
  expect(panel).toContain('border-radius: var(--radius-8);');
  expect(panel).toContain('opacity: 0;');
  expect(panel).toContain('transform: none;');
  expect(moving(panel)).toEqual(['opacity var(--motion-exit)']);
  expect(moving(declared('.ledge-sheet[open]', desktopRules))).toEqual([
    'opacity var(--motion-feedback)',
    'transform var(--motion-feedback)',
  ]);
  expect(desktopRules).toContain(
    '@starting-style { .ledge-sheet[open] { opacity: 0; transform: translateY(var(--space-8)); } }',
  );
  // Unlike the chat menu it keeps the scrim.
  expect(desktopRules).not.toContain('background: transparent;');

  const anchored = desktopRules.slice(desktopRules.indexOf('@supports'));
  const placed = declared('.ledge-sheet', anchored);
  expect(placed).toContain('inset: auto auto anchor(top) anchor(left);');
  expect(placed).toContain('margin: var(--space-4) 0;');
  expect(placed).toContain('position-try-fallbacks:');
  expect(own).toContain(
    '.ledge-controls-model[aria-expanded="true"] { anchor-name: --model-control; }',
  );
  expect(own).toContain('.model-sheet { position-anchor: --model-control; }');
});

test('where large text leaves no place at its control, the panel stands in the middle', () => {
  expect(declared('.ledge-sheet', desktopRules.slice(desktopRules.indexOf('@supports')))).toContain(
    'flip-block flip-inline, --ledge-sheet-at-the-foot, --ledge-sheet-in-the-middle;',
  );
  expect(desktopRules).toContain(
    '@position-try --ledge-sheet-in-the-middle { inset: 0; margin: auto; }',
  );
});

test('with reduced motion both fade without moving', () => {
  const closed = declared('.ledge-sheet', reducedMotionRules);
  expect(closed).toContain('transform: none;');
  expect(closed).toContain('opacity: 0;');
  expect(moving(closed)).toEqual(['opacity var(--motion-exit)']);
  const open = declared('.ledge-sheet[open]', reducedMotionRules);
  expect(open).toContain('opacity: 1;');
  expect(moving(open)).toEqual(['opacity var(--motion-transition)']);
  expect(reducedMotionRules).toContain(
    '@starting-style { .ledge-sheet[open] { transform: none; opacity: 0; } }',
  );
});

test('the options share a row, wrap, and are at least 44 by 48', () => {
  const row = declared('.model-sheet-options', own);
  expect(row).toContain('display: flex;');
  expect(row).toContain('flex-wrap: wrap;');
  expect(row).toContain('gap: var(--space-4);');
  const option = declared('.model-sheet-option', own);
  expect(option).toContain('flex: 1 1 auto;');
  expect(option).toContain('min-width: 44px;');
  expect(option).toContain('min-height: 48px;');
});

test('only the chosen option has a border, an edge line with a fill and weight 500', () => {
  expect(declared('.model-sheet-option', own)).toContain('border: 0;');
  const chosen = declared('.model-sheet-option[aria-checked="true"]', own);
  expect(chosen).toContain('border: 1px solid var(--color-edge);');
  expect(chosen).toContain('background: var(--color-selected);');
  expect(chosen).toContain('font-weight: 500;');
  expect(own.match(/border: [^0]/g)).toHaveLength(1);
  expect(own).not.toContain('--color-link');
});

test('hover is only for a pointer that hovers, and a press goes one step up', () => {
  expect(own).toContain(
    '@media (hover: hover) { .model-sheet-option:hover { background: var(--color-selected); } }',
  );
  expect(declared('.model-sheet-option:active', own)).toContain('background: var(--color-line);');
  expect(own.indexOf('.model-sheet-option:active')).toBeGreaterThan(own.indexOf(':hover'));
});
