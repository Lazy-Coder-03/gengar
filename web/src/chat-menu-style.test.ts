import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout and applies no media query, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'chat-menu.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// The blocks stand in this order: a phone's rules, the desktop's, reduced motion, forced colours.
const [phoneRules = '', fromDesktop = ''] = stylesheet.split('@media (min-width: 56.25em)');
const [desktopRules = '', fromReducedMotion = ''] = fromDesktop.split(
  '@media (prefers-reduced-motion: reduce)',
);
const [reducedMotionRules = '', forcedColorRules = ''] = fromReducedMotion.split(
  '@media (forced-colors: active)',
);

// What the first rule written with exactly this selector declares.
function declared(selector: string, rules = phoneRules): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(rules)?.[1] ?? '';
}

// The properties that change over time, without the two that only keep the menu drawn meanwhile.
function moving(rule: string): string[] {
  const transition = /transition: ([^;]*);/.exec(rule)?.[1] ?? '';
  return transition.split(', ').filter((part) => !part.endsWith('allow-discrete'));
}

test('the sheet rises from the bottom edge', () => {
  const closed = declared('.chat-menu');
  expect(closed).toContain('inset: auto 0 0;');
  expect(closed).toContain('width: 100%;');
  expect(closed).toContain('border-radius: var(--radius-0);');
  expect(closed).toContain('border-width: 1px 0 0;');
  expect(closed).toContain('transform: translateY(100%);');
  expect(moving(closed)).toEqual(['transform var(--motion-exit)']);
  const open = declared('.chat-menu[open]');
  expect(open).toContain('transform: translateY(0);');
  expect(moving(open)).toEqual(['transform var(--motion-transition)']);
  expect(moving(declared('.chat-menu::backdrop'))).toEqual(['opacity var(--motion-exit)']);
  expect(moving(declared('.chat-menu[open]::backdrop'))).toEqual([
    'opacity var(--motion-transition)',
  ]);
  expect(phoneRules).toContain(
    '@starting-style { .chat-menu[open] { transform: translateY(100%); } .chat-menu[open]::backdrop { opacity: 0; } }',
  );
});

test('the desktop menu is anchored to the open button and flips', () => {
  expect(desktopRules).toContain('@supports (anchor-name: --chat-menu)');
  expect(desktopRules).toContain(
    '.chat-menu-button[aria-expanded="true"] { anchor-name: --chat-menu; }',
  );
  const anchored = desktopRules.slice(desktopRules.indexOf('@supports'));
  const menu = declared('.chat-menu', anchored);
  expect(menu).toContain('position-anchor: --chat-menu;');
  expect(menu).toContain('inset: anchor(bottom) auto auto anchor(left);');
  expect(menu).toContain('margin: var(--space-4) 0;');
  expect(menu).toContain(
    'position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline, --chat-menu-at-the-foot, --chat-menu-at-the-foot-to-the-left;',
  );
  // A low window has no room for the menu above or below the button of a row in the middle.
  expect(stylesheet).toContain(
    '@position-try --chat-menu-at-the-foot { inset: auto auto 0 anchor(left); }',
  );
  // With large text it is wider than the room to the right of the button.
  expect(stylesheet).toContain(
    '@position-try --chat-menu-at-the-foot-to-the-left { inset: auto anchor(right) 0 auto; }',
  );
  const look = declared('.chat-menu', desktopRules);
  expect(look).toContain('width: 15rem;');
  expect(look).toContain('border-radius: var(--radius-8);');
  expect(look).toContain('border-width: 1px;');
  expect(look).toContain('opacity: 0;');
  expect(moving(declared('.chat-menu[open]', desktopRules))).toEqual([
    'opacity var(--motion-feedback)',
    'transform var(--motion-feedback)',
  ]);
  expect(declared('.chat-menu::backdrop, .chat-menu[open]::backdrop', desktopRules)).toContain(
    'background: transparent;',
  );
});

test('the button keeps the anchor until a closed menu has faded', () => {
  const anchored = desktopRules.slice(desktopRules.indexOf('@supports'));
  const closed = declared('.chat-menu-button[aria-expanded="false"]', anchored);
  expect(closed).toContain('anchor-name var(--motion-exit) allow-discrete;');
  expect(closed).toContain('transition-timing-function: linear, step-end;');
});

test('without anchor support the menu keeps the middle', () => {
  const outsideSupport = desktopRules.slice(0, desktopRules.indexOf('@supports'));
  const menu = declared('.chat-menu', outsideSupport);
  expect(menu).toContain('inset: 0;');
  expect(menu).toContain('margin: auto;');
  expect(phoneRules).not.toContain('anchor');
});

test('with reduced motion both fade without moving', () => {
  const closed = declared('.chat-menu', reducedMotionRules);
  expect(closed).toContain('transform: none;');
  expect(closed).toContain('opacity: 0;');
  expect(moving(closed)).toEqual(['opacity var(--motion-exit)']);
  const open = declared('.chat-menu[open]', reducedMotionRules);
  expect(open).toContain('opacity: 1;');
  expect(moving(open)).toEqual(['opacity var(--motion-transition)']);
  expect(reducedMotionRules).toContain(
    '@starting-style { .chat-menu[open] { transform: none; opacity: 0; } }',
  );
});

test('the dots are seen with forced colours, and every button is a target of 44 px', () => {
  expect(declared('.chat-menu-button svg', forcedColorRules)).toContain('fill: CanvasText;');
  expect(declared('.chat-menu-button')).toContain('width: 44px;');
  expect(declared('.chat-menu-button')).toContain('height: 44px;');
  expect(declared('.chat-menu-close')).toContain('min-height: 44px;');
  expect(declared('.chat-menu-act')).toContain('min-height: 48px;');
});

test('the desktop menu fades out over exit, in place', () => {
  const closed = declared('.chat-menu', desktopRules);
  expect(closed).toContain('transform: none;');
  expect(moving(closed)).toEqual(['opacity var(--motion-exit)']);
});

test("the act's focus ring stands clear of the name, and the mark of a cut name of its edge", () => {
  // Turned to the left, a name from right to left pushes the mark of its cut out of the box.
  const name = declared('.chat-menu-name bdi');
  expect(name).toContain('width: fit-content;');
  expect(name).not.toContain('text-align');
  expect(declared('.chat-menu-act')).toContain('margin-top: var(--space-4);');
});

test('the name in the menu has four lines, so that a made one stands whole with large text', () => {
  expect(declared('.chat-menu-name bdi')).toContain('-webkit-line-clamp: 4;');
});

test('Delete is 25 px from the act above it', () => {
  // The line's margins and the 4 px above an act fold into the larger one: 12, the line and 12.
  const line = declared('.chat-menu-line');
  expect(line).toContain('margin: var(--space-12) 0;');
  expect(line).toContain('border: 0;');
  expect(line).toContain('border-top: 1px solid var(--color-line);');
  expect(declared('.chat-menu-act')).toContain('display: block;');
  expect(declared('.chat-menu-act')).toContain('color: var(--color-text);');
});

test('a disabled menu button does not light up', () => {
  const [usual = '', hovered = ''] = phoneRules.split('@media (hover: hover)');
  expect(usual).not.toContain('aria-disabled');
  const disabledHover = declared('.chat-menu-button[aria-disabled="true"]:hover', hovered);
  expect(disabledHover).toContain('background: transparent;');
  expect(disabledHover).toContain('color: var(--color-text-muted);');
  // As strong as the pressed rule, so it has to come after it.
  const disabled = '.chat-menu-button[aria-disabled="true"] {';
  expect(declared(disabled.slice(0, -2))).toContain('background: transparent;');
  expect(declared(disabled.slice(0, -2))).toContain('cursor: default;');
  expect(phoneRules.indexOf(disabled)).toBeGreaterThan(
    phoneRules.indexOf('.chat-menu-button:active'),
  );
});
