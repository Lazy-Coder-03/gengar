import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout and applies no media query, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'chat-list.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

const [usualRules = '', reducedMotionRules = ''] = stylesheet.split(
  '@media (prefers-reduced-motion: reduce)',
);

// What the first rule written with exactly this selector declares.
function declared(selector: string, rules = usualRules): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(rules)?.[1] ?? '';
}

// The properties that change over time, without the two that only keep the drawer drawn meanwhile.
function moving(rule: string): string[] {
  const transition = /transition: ([^;]*);/.exec(rule)?.[1] ?? '';
  return transition.split(', ').filter((part) => !part.endsWith('allow-discrete'));
}

test.each([
  ['opens', '.chat-list-drawer[open]', 'translateX(0)', '--motion-transition'],
  ['closes', '.chat-list-drawer', 'translateX(-100%)', '--motion-exit'],
])('the drawer %s by its place alone', (_, selector, place, motion) => {
  expect(declared(selector)).toContain(`transform: ${place};`);
  expect(moving(declared(selector))).toEqual([`transform var(${motion})`]);
});

test('the scrim fades with the drawer', () => {
  expect(declared('.chat-list-drawer[open]::backdrop')).toContain('opacity: 1;');
  expect(moving(declared('.chat-list-drawer[open]::backdrop'))).toEqual([
    'opacity var(--motion-transition)',
  ]);
  expect(declared('.chat-list-drawer::backdrop')).toContain('opacity: 0;');
  expect(moving(declared('.chat-list-drawer::backdrop'))).toEqual(['opacity var(--motion-exit)']);
});

test('the drawer starts from the left edge and the scrim from nothing', () => {
  expect(usualRules).toContain(
    '@starting-style { .chat-list-drawer[open] { transform: translateX(-100%); } .chat-list-drawer[open]::backdrop { opacity: 0; } }',
  );
});

test('with reduced motion the drawer stands still and fades', () => {
  const closed = declared('.chat-list-drawer', reducedMotionRules);
  const open = declared('.chat-list-drawer[open]', reducedMotionRules);
  expect(closed).toContain('transform: none;');
  expect(closed).toContain('opacity: 0;');
  expect(moving(closed)).toEqual(['opacity var(--motion-exit)']);
  expect(open).toContain('transform: none;');
  expect(open).toContain('opacity: 1;');
  expect(moving(open)).toEqual(['opacity var(--motion-transition)']);
  expect(reducedMotionRules).toContain(
    '@starting-style { .chat-list-drawer[open] { transform: none; opacity: 0; } }',
  );
  const tokens = readFileSync(join(import.meta.dirname, 'tokens.css'), 'utf8');
  const reducedTokens = tokens.split('@media (prefers-reduced-motion: reduce)')[1];
  expect(reducedTokens).toContain('--motion-transition: 100ms linear;');
  expect(reducedTokens).toContain('--motion-exit: 100ms linear;');
});

test("the foot's rows touch and wrap", () => {
  expect(declared('.chat-list-foot')).toContain('border-top: 1px solid var(--color-line);');
  expect(declared('.chat-list-foot')).not.toContain('gap');
  const row = declared('.chat-list-foot-row');
  expect(row).toContain('display: block;');
  expect(row).toContain('min-height: 44px;');
  // Close lines, since a name takes two of them under large text.
  expect(row).toContain('line-height: 1.25;');
  expect(row).not.toMatch(/margin|white-space|(?<!min-|line-)height/);
});

test('the row of the first meeting is as high as its longest words, also before it has any', () => {
  const longest = declared('.chat-list-meeting::after');
  expect(longest).toContain('content: "Run the first meeting again";');
  expect(longest).toContain('visibility: hidden;');
  expect(longest).toContain('min-height: 44px;');
  expect(longest).toContain('line-height: 1.25;');
  expect(declared('.chat-list-meeting > .chat-list-foot-row, .chat-list-meeting::after')).toContain(
    'grid-area: 1 / 1;',
  );
  const off = declared('.chat-list-foot-row[aria-disabled="true"]');
  expect(off).toContain('color: var(--color-text-muted);');
});

test('one chat stays in reach on a page that is too low for the panel, which scrolls', () => {
  expect(declared('.chat-list-rows')).toContain('min-height: max(44px, 1.5rem);');
  expect(declared('.chat-list')).toContain('overflow-y: auto;');
});

test('the late backup alone leaves the list two rows on a low page', () => {
  expect(declared('.chat-list:has(> .chat-list-late-backup) > .chat-list-rows')).toContain(
    'min-height: calc(2 * max(44px, 1.5rem));',
  );
});

test('the sentence of an empty list gives its room to that of a meeting that did not open', () => {
  const empty = declared('.chat-list:has(> .chat-list-meeting-failure) > .chat-list-empty');
  expect(empty).toContain('flex: 1;');
  expect(empty).toContain('min-height: 0;');
  expect(empty).toContain('overflow-y: auto;');
});

test('the sentence of a failed start is unseen in its room while the next one is on its way', () => {
  expect(declared('.chat-list-meeting-failure[data-waiting]')).toContain('visibility: hidden;');
});

test('the links of the foot look like the rows beside them, with the fill of an open row at their page', () => {
  const link = declared('.chat-list-page-link');
  expect(link).toContain('text-decoration: none;');
  // A link does not put its words in the middle of its height by itself, as a button does.
  expect(link).toContain('align-items: center;');
  const current = declared('.chat-list-page-link[aria-current="page"]');
  expect(current).toContain('background: var(--color-selected);');
  expect(current).toContain('font-weight: 500;');
  expect(usualRules).toContain('.chat-list-page-link[aria-current="page"]:hover');
});

test('a name from right to left is cut at its end, on the element that sets its direction', () => {
  const name = declared('.chat-list-chat-name bdi');
  expect(name).toContain('display: block;');
  expect(name).toContain('overflow: hidden;');
  expect(name).toContain('text-overflow: ellipsis;');
  expect(name).toContain('white-space: nowrap;');
});

test("the open chat's background is on the whole row", () => {
  expect(declared('.chat-list-item[data-open] .chat-list-line')).toContain(
    'background: var(--color-selected);',
  );
  expect(declared('.chat-list-row[aria-current="page"]')).not.toContain('background');
});

test('the date gives way before the name', () => {
  // The date wraps under the name once the name has less than 8 rem, and the box cuts it off.
  const text = declared('.chat-list-row-text');
  expect(text).toContain('flex-wrap: wrap;');
  expect(text).toContain('height: 1.5rem;');
  expect(text).toContain('overflow: hidden;');
  expect(declared('.chat-list-chat-name')).toContain('flex: 1 1 8rem;');
});

test.each([
  ['.chat-list-before-wait', 'chat-list-goes'],
  ['.chat-list-after-wait', 'chat-list-comes'],
])('Archiving and Putting back show after 200 ms: %s', (selector, animation) => {
  expect(declared(selector)).toContain(
    `animation: ${animation} var(--motion-instant) 200ms backwards;`,
  );
});

test('the old word is gone once the new one shows', () => {
  expect(declared('.chat-list-before-wait')).toContain('opacity: 0;');
  expect(declared('.chat-list-swap > *')).toContain('grid-area: 1 / 1;');
});

test('both controls of a row draw their ring inside it and can be hit', () => {
  const ring = '.chat-list-row:focus-visible, .chat-list-line button:focus-visible';
  expect(declared(ring)).toContain('outline-offset: -2px;');
  expect(declared('.chat-list-row')).toContain('min-height: 44px;');
  expect(declared('.chat-list-line')).toContain('min-height: 44px;');
});

test("an Undo row's word gives way before the name, and Archiving before it too", () => {
  const moved = declared('.chat-list-moved');
  expect(moved).toContain('flex-wrap: wrap-reverse;');
  expect(moved).toContain('align-content: flex-end;');
  expect(moved).toContain('height: 1.5rem;');
  expect(declared('.chat-list-moved bdi')).toContain('flex: 1 1 3rem;');
});

test('a made name in an Undo row has more room, as each of them begins alike', () => {
  expect(declared('.chat-list-moved bdi.chat-list-made-name')).toContain('flex-basis: 8rem;');
});

test('the word for a move under way has room beside the name, also with large text', () => {
  // At 390 px with text of double size, "Putting back" wraps out of sight beside a wider name.
  expect(declared('.chat-list-row[aria-disabled="true"] .chat-list-chat-name')).toContain(
    'flex-basis: 2.5rem;',
  );
});

test('a failure has its room below, whatever the other failure rule says', () => {
  expect(usualRules.indexOf('.chat-list-row-failure {')).toBeGreaterThan(
    usualRules.indexOf('.chat-list-failure {'),
  );
  expect(declared('.chat-list-row-failure')).toContain('padding-bottom: var(--space-8);');
});

test('neighbouring Undo buttons stand apart, and have an edge in forced colours', () => {
  const undo = declared('.chat-list-line .chat-list-end .chat-list-undo');
  expect(undo).toContain('border: 1px solid transparent;');
  expect(undo).toContain('background-clip: padding-box;');
  expect(undo).toContain('padding: 0 3px;');
  expect(undo).toContain('line-height: calc(1.5rem - 2px);');
});

test('a row that leaves closes over feedback', () => {
  const leaving = declared('.chat-list-item[data-leaving]');
  expect(leaving).toContain('grid-template-rows: minmax(0, 0fr);');
  expect(leaving).toContain('animation: chat-list-row-closes var(--motion-feedback);');
  expect(usualRules).toContain(
    '@keyframes chat-list-row-closes { from { grid-template-rows: minmax(0, 1fr); } }',
  );
  // What the row holds keeps its size and is cut off from below.
  const clip = declared('.chat-list-item[data-leaving] > .chat-list-clip');
  expect(clip).toContain('min-height: 0;');
  expect(clip).toContain('overflow: hidden;');
});

test("the open chat's row does not light up a disabled menu button", () => {
  const lighter = '.chat-list-item[data-open] .chat-menu-button:not([aria-disabled="true"]):hover';
  expect(usualRules).toContain(`${lighter} { background: var(--color-line); }`);
  // Every other colour of the button is in chat-menu.css.
  expect(usualRules.split('.chat-menu-button')).toHaveLength(2);
});
