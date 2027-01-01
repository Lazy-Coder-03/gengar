import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout and applies no media query, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'ledge.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly these selectors declares.
function declared(selectors: string): string {
  const escaped = selectors.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

// The box is too narrow for the words, Files and the button on one line.
const WITHOUT_ROOM =
  '@container (width < calc(15.25rem + 44px)) or ( (width >= 344px) and (width < calc(15.25rem + 84px)) )';

const focused = '.ledge-column:has(.ledge-field:focus-visible)';

test('the box has a radius of 14, and 6 px between its outside and what is in it', () => {
  const box = declared('.ledge-column');
  expect(box).toContain('background: var(--color-surface);');
  expect(box).toContain('border-radius: var(--radius-14);');
  expect(box).toContain('padding: 5px;');
  expect(declared('.ledge')).toContain('--ledge-box-width: 600px;');
  expect(box).toContain('max-width: var(--ledge-box-width);');
  expect(declared('.ledge')).toContain('background: var(--color-page);');
  expect(declared('.ledge')).toContain('padding: var(--space-8) ');
});

// The command list lies over the box and is placed against it.
test('the box is what a part over it is placed against', () => {
  expect(declared('.ledge-column')).toContain('position: relative;');
  expect(declared('.ledge-contents')).not.toContain('position:');
});

test('at rest, with a message ready or not, the edge is a thin line', () => {
  expect(declared('.ledge-column')).toContain('border: 1px solid var(--color-edge);');
  expect(stylesheet).not.toMatch(/data-state="(out|ready)"\] \.ledge-column/);
});

test('while a message is sent or a reply runs, the edge is violet', () => {
  const edge = declared(
    '.ledge[data-state="sending"] .ledge-column, .ledge[data-state="running"] .ledge-column',
  );
  expect(edge).toContain('border-color: var(--color-link);');
  expect(edge).toContain('outline-color: var(--color-link);');
  expect(edge).not.toContain('style');
});

test('with the connection lost, the edge is dashed and not violet', () => {
  const edge = declared('.ledge[data-state="lost"] .ledge-column');
  expect(edge).toContain('border-style: dashed;');
  expect(edge).toContain('border-color: var(--color-text-muted);');
});

test('the focus ring of the field is on the box, never on the field', () => {
  expect(declared('.ledge-field:focus-visible')).toBe(' outline: none; ');
  expect(declared(focused)).toContain('outline-style: solid;');
  expect(declared(focused)).toContain('outline-width: 2px;');
  expect(declared('.ledge-column')).toContain('outline-color: var(--color-text-muted);');
  expect(declared('.ledge-column')).toContain('outline-offset: -1px;');
});

test('with the connection lost, the focus ring is dashed too', () => {
  const ring = declared(`.ledge[data-state="lost"] ${focused}`);
  expect(ring).toContain('outline-style: dashed;');
  expect(ring).toContain('border-color: transparent;');
});

test('the edge and the glow change over the feedback motion, and no size does', () => {
  expect(declared('.ledge-column')).toContain('border-color var(--motion-feedback)');
  expect(declared('.ledge-button::before')).toContain(
    'transition: opacity var(--motion-feedback);',
  );
  const transitions = stylesheet.match(/transition:[^;]*;/g) ?? [];
  expect(transitions).toHaveLength(6);
  expect(transitions.join()).not.toMatch(/width|height|all/);
});

test('only a Send that is ready is violet and glows', () => {
  const button = declared('.ledge-button');
  expect(button).toContain('background: var(--color-selected);');
  expect(button).toContain('color: var(--color-text);');
  expect(declared('.ledge-button[aria-disabled="true"]')).toContain(
    'color: var(--color-text-muted);',
  );
  const ready = declared('.ledge[data-state="ready"] .ledge-button');
  expect(ready).toContain('background: var(--color-link);');
  expect(ready).toContain('color: var(--color-page);');
  expect(declared('.ledge-button::before')).toContain('opacity: 0;');
  expect(declared('.ledge[data-state="ready"] .ledge-button::before')).toContain('opacity: 1;');
  expect(stylesheet.match(/box-shadow/g)).toHaveLength(1);
});

test('a long notice wraps beside its mark', () => {
  const sentence = declared('.ledge-notice-sentence');
  expect(sentence).toContain('flex: 1;');
  expect(sentence).toContain('min-width: 60%;');
});

test('the notice mark shares the left edge of the text below it', () => {
  expect(declared('.ledge-notice')).not.toContain('margin');
  expect(declared('.ledge-notice-content')).toContain(
    'padding: var(--space-4) var(--space-8) var(--space-8);',
  );
  expect(declared('.ledge-notice')).toContain('color: var(--color-danger);');
});

test('a plain notice is told in the colour of text', () => {
  expect(declared('.ledge-notice[data-tone="plain"]')).toBe(' color: var(--color-text); ');
});

test('a notice that stands until its matter is handled leaves the messages two lines', () => {
  const room = declared(
    '.ledge-notice-place:has(.ledge-notice:is([data-tone="plain"], [data-stays]))',
  );
  expect(room).toContain('max-height: max(');
  expect(room).toContain('1.5rem + var(--space-4) );');
});

test('the busy word shows after 200 ms', () => {
  expect(declared('.ledge-notice-label')).toContain('opacity: 0;');
  expect(declared('.ledge-notice-label')).toContain(
    'animation: ledge-notice-label-goes var(--motion-instant) 200ms backwards;',
  );
  expect(declared('.ledge-notice-busy-word')).toContain(
    'animation: ledge-notice-busy-word-comes var(--motion-instant) 200ms backwards;',
  );
  expect(stylesheet).toContain('@keyframes ledge-notice-label-goes { from { opacity: 1; } }');
  expect(stylesheet).toContain('@keyframes ledge-notice-busy-word-comes { from { opacity: 0; } }');
});

test('the busy word changes no size', () => {
  expect(declared('.ledge-notice[data-tone="plain"] .quiet-button')).toBe(
    ' padding: 0 var(--space-4); ',
  );
  expect(declared('.ledge-notice .quiet-button')).toContain('min-width: 6.5rem;');
  expect(declared('.ledge-notice .quiet-button')).toContain('position: relative;');
  expect(declared('.ledge-notice-busy-word')).toContain('position: absolute;');
});

test('the button has one place in every notice, however many lines the sentence takes', () => {
  const button = declared('.ledge-notice .quiet-button');
  expect(button).toContain('margin-left: auto;');
  expect(button).toContain('align-self: flex-end;');
});

test('a busy button does not answer the pointer', () => {
  const busy = declared('.ledge-notice .quiet-button[aria-disabled="true"]');
  expect(busy).toContain('background: var(--color-selected);');
  expect(busy).toContain('color: var(--color-text-muted);');
  expect(busy).toContain('cursor: default;');
});

test('a notice grows and closes over its whole height', () => {
  // Room inside the clipped box would stay when the row is at nothing, and go in one jump.
  const clip = declared('.ledge-notice-clip');
  expect(clip).toContain('min-height: 0;');
  expect(clip).toContain('overflow: hidden auto;');
  expect(clip).not.toContain('; padding');
  expect(declared('.ledge-notice')).toContain(
    'animation: ledge-notice-grow var(--motion-feedback);',
  );
  const closing = declared('.ledge-notice[data-closing]');
  expect(closing).toContain('grid-template-rows: 0fr;');
  expect(closing).toContain('animation: ledge-notice-close var(--motion-feedback);');
  expect(stylesheet).toContain('@keyframes ledge-notice-close { from { grid-template-rows: 1fr; ');
});

test('the notice alone gives way on a low page, and scrolls', () => {
  expect(declared('.ledge-column')).toContain(
    'max-height: max( var(--app-height, 100dvh) - 3.25rem - ',
  );
  expect(declared('.ledge-contents')).toContain('flex: none;');
  const place = declared('.ledge-notice-place');
  expect(place).toContain('flex: 0 1 auto;');
  expect(place).toContain('min-height: 0;');
  expect(declared('.ledge-notice')).toContain('min-height: 0;');
  // The ring of its button, 2 px wide and 2 px away, stays clear of the edge.
  expect(declared('.ledge-notice-clip')).toContain('scroll-padding: var(--space-4);');
  expect(declared('.ledge-notice-clip')).toContain('scrollbar-width: none;');
});

test('a line at the lower edge of a notice tells that more follows', () => {
  // The line stays at the edge. The cover over it moves with the words, to stand there at their end.
  expect(declared('.ledge-notice-clip')).toContain(
    'background: linear-gradient(var(--color-surface) 0 0) bottom / 100% var(--space-12) no-repeat local, linear-gradient(var(--ledge-notice-more, var(--color-line)) 0 0) bottom / 100% 1px no-repeat scroll;',
  );
});

test('a notice that grows or closes shows no line of more to come', () => {
  for (const [motion, height] of [
    ['grow', '0fr'],
    ['close', '1fr'],
  ]) {
    expect(stylesheet).toContain(
      `@keyframes ledge-notice-${motion} { from { grid-template-rows: ${height}; --ledge-notice-more: transparent; } to { --ledge-notice-more: transparent; } }`,
    );
  }
});

test('the box on a low page counts a line of the button only where it has one', () => {
  const box = declared('.ledge-column');
  expect(box).toContain('1.5rem + var(--space-4) + max(3.875rem, ');
  expect(declared('.ledge-notice-place:has(.ledge-notice)')).toContain(
    'min-height: calc(1.5rem + var(--space-4));',
  );
  expect(box).toContain('3rem + var(--ledge-button-line) + 12px );');
  expect(box).toContain('--ledge-button-line: 0px;');
  // The width that is asked for is the box's, on a wide page too.
  expect(declared('.ledge')).toContain('container-type: inline-size;');
  expect(declared('.ledge')).toContain(
    '--ledge-beside-box: calc((100% - var(--ledge-box-width)) / 2);',
  );
  expect(stylesheet).toContain(
    `${WITHOUT_ROOM} { .ledge-column { --ledge-button-line: calc(2.75rem + var(--space-8)); }`,
  );
});

test('a notice in the room of a closing one does not grow from nothing', () => {
  expect(declared('.ledge-notice[data-in-place]')).toContain('animation: none;');
});

test('a notice stays for as long as the motion of its closing', () => {
  const component = readFileSync(join(import.meta.dirname, 'ledge.tsx'), 'utf8');
  const tokens = readFileSync(join(import.meta.dirname, 'tokens.css'), 'utf8');
  const milliseconds = /NOTICE_CLOSES_MILLISECONDS = (\d+);/.exec(component)?.[1];
  expect(tokens).toContain(`--motion-feedback: ${milliseconds}ms cubic-bezier`);
});

// A motion token holds a duration and an easing, so only the shorthand can take it.
test('no rule sets a duration alone', () => {
  expect(stylesheet).not.toMatch(/(transition|animation)-duration/);
});

test.each([
  ['Stop', '.ledge .ledge-button[aria-disabled="false"]:hover', 'var(--color-line)'],
  ['Stop', '.ledge .ledge-button[aria-disabled="false"]:active', 'var(--color-line)'],
  [
    'Send',
    '.ledge[data-state="ready"] .ledge-button:hover',
    'color-mix(in srgb, var(--color-link) 85%, var(--color-text))',
  ],
  [
    'Send',
    '.ledge[data-state="ready"] .ledge-button:active',
    'color-mix(in srgb, var(--color-link) 75%, var(--color-text))',
  ],
])('%s changes its colour with %s', (_word, selector, background) => {
  expect(declared(selector)).toContain(`background: ${background};`);
});

test.each(['hover', 'active'])('a colour of %s comes at once', (state) => {
  expect(declared(`.ledge .ledge-button[aria-disabled="false"]:${state}`)).toContain(
    'transition: background-color var(--motion-instant);',
  );
});

test('one line of the field is 38 high, and the button 44, and both grow with the text', () => {
  expect(declared('.ledge-button')).toContain('width: 6rem;');
  expect(declared('.ledge-button')).toContain('height: 2.75rem;');
  const field = declared('.ledge-field, .ledge-grow::after');
  expect(field).toContain('min-height: 2.375rem;');
  expect(field).toContain('padding: calc((2.75rem - 1.5rem) / 2) var(--space-8) 0.25rem;');
});

const MOST_OF_THE_PAGE = 'max-height: max(3.875rem, var(--app-height, 100dvh) * 0.4 - 44px);';

test('without files the field scrolls where the box is as high as it may be, and shows two lines', () => {
  expect(declared('.ledge-field, .ledge-grow::after')).toContain(MOST_OF_THE_PAGE);
  expect(declared('.ledge-field')).toContain('overflow-y: auto;');
  const area = declared('.ledge-words');
  expect(area).not.toContain('max-height');
  expect(area).not.toContain('overflow');
  // The command list is placed against the box, and would be cut off.
  expect(area).not.toContain('position:');
  expect(declared('.ledge-words > *')).toBe(' flex: none; ');
});

test('files and words scroll as one, in the room the words have alone', () => {
  const area = declared('.ledge-contents[data-with-files] .ledge-words');
  expect(area).toContain(MOST_OF_THE_PAGE);
  expect(area).toContain('overflow: hidden auto;');
  expect(area).toContain('scrollbar-width: none;');
  expect(
    declared(
      '.ledge-contents[data-with-files] .ledge-field, .ledge-contents[data-with-files] .ledge-grow::after',
    ),
  ).toBe(' max-height: none; overflow: hidden; ');
});

test('a line at either edge tells that more lies there, only with files', () => {
  expect(declared('.ledge-contents[data-with-files] .ledge-words')).toContain(
    'background: linear-gradient(var(--color-surface) 0 0) top / 100% var(--space-4) no-repeat local, linear-gradient(var(--color-surface) 0 0) bottom / 100% var(--space-12) no-repeat local, linear-gradient(var(--color-line) 0 0) top / 100% 1px no-repeat scroll, linear-gradient(var(--color-line) 0 0) bottom / 100% 1px no-repeat scroll;',
  );
  expect(declared('.ledge-words')).not.toContain('background');
});

test('with files, field and controls never share a line', () => {
  expect(declared('.ledge-contents[data-with-files]')).toBe(' --ledge-line: 100%; ');
});

test('field and row have a line each, and one together where the page is low and the box wide', () => {
  const contents = declared('.ledge-contents');
  expect(contents).toContain('flex-wrap: wrap;');
  expect(contents).toContain('gap: 0 var(--space-8);');
  // Nothing where the page is lower than 24rem and the box 34rem wide, else the whole width.
  expect(contents).toContain(
    '--ledge-line: clamp( 0px, max(var(--app-height, 100dvh) - 24rem + 1px, 34rem - 12px - 100%) * 999, 100% );',
  );
  expect(declared('.ledge-words')).toContain('min-width: var(--ledge-line);');
  expect(declared('.ledge-grow')).toContain('margin: auto 0;');
  expect(declared('.ledge-row')).toContain('min-width: var(--ledge-line);');
});

test('the button drops under the controls, to the right, when they have no room beside it', () => {
  expect(declared('.ledge-row')).toContain('flex-wrap: wrap;');
  expect(declared('.ledge-row')).toContain('gap: var(--space-8);');
  // They ask for the room of their longest words, so a wider font cuts nothing.
  expect(declared('.ledge-controls')).toContain('flex: 1 1 auto;');
  expect(declared('.ledge-controls')).toContain('width: min-content;');
  expect(declared('.ledge-controls')).toContain('max-width: max-content;');
  expect(declared('.ledge-button')).toContain('margin-left: auto;');
  // Files goes with it.
  expect(stylesheet).toContain(
    '.ledge-controls { flex-basis: 100%; flex-wrap: wrap; max-width: none; } }',
  );
});

test('a control is words without a fill, as high as a finger needs', () => {
  const control = declared('.ledge-controls > *, .ledge-files');
  expect(control).toContain('min-height: 2.75rem;');
  expect(control).toContain('padding: 0 var(--space-8);');
  expect(control).toContain('border-radius: var(--radius-8);');
  expect(control).toContain('background: transparent;');
  expect(control).toContain('color: var(--color-text-muted);');
  expect(control).toContain('font-weight: 500;');
  // Its longest word is never cut.
  expect(control).toContain('min-width: min-content;');
});

test('a control answers the pointer, a press, and the sheet it has opened', () => {
  const lit = ' background: var(--color-selected); color: var(--color-text); ';
  const hovered = '.ledge-controls > button:hover, button.ledge-files:hover';
  expect(declared('.ledge-controls > [aria-expanded="true"]')).toBe(lit);
  expect(declared(hovered)).toBe(lit);
  expect(stylesheet).toContain(`@media (hover: hover) { ${hovered} {`);
  expect(declared('.ledge-controls > button:active, button.ledge-files:active')).toBe(
    ' background: var(--color-line); color: var(--color-text); ',
  );
});

test('a control without words keeps their room, out of sight', () => {
  const room = declared(
    '.ledge-controls-model[data-room]::before, .ledge-files[data-room]::before',
  );
  expect(room).toContain('content: attr(data-room);');
  expect(room).toContain('visibility: hidden;');
});

test('the context control has the width of its largest number in every state', () => {
  const control = declared('.ledge-controls-context');
  expect(control).toContain('font-variant-numeric: tabular-nums;');
  expect(control).toContain('flex-direction: column;');
  expect(declared('.ledge-controls-context::after')).toBe(
    ' content: "100% full"; height: 0; overflow: hidden; visibility: hidden; ',
  );
});

test('Files is as wide as a finger needs and as high as the controls', () => {
  const files = declared('.ledge-files');
  expect(files).toContain('min-width: 44px;');
  expect(files).toContain('align-self: stretch;');
  expect(files).toContain('flex: none;');
});

test('on a phone the model is on two lines whatever the choice', () => {
  expect(stylesheet).toContain(
    '@container (width < 26rem) { .ledge-controls-model { width: min-content; } }',
  );
});

test('on the narrowest phones both controls take two lines, and 4 px beside the words', () => {
  expect(stylesheet).toContain(
    '@container (width < 344px) { .ledge-controls { gap: 0; } .ledge-controls > *, .ledge-files { padding: 0 var(--space-4); } .ledge-controls > * { width: min-content; } .ledge-row { column-gap: var(--space-4); } }',
  );
});

test('typed text wraps anywhere, and the placeholder only between words', () => {
  expect(declared('.ledge-field, .ledge-grow::after')).toContain('overflow-wrap: anywhere;');
  // The copy sizes the field, so it has to break where the field does.
  expect(
    declared(
      '.ledge-field:placeholder-shown, .ledge-grow:has(.ledge-field:placeholder-shown)::after',
    ),
  ).toBe(' overflow-wrap: normal; ');
});

test('the page can drop the bottom safe area', () => {
  expect(declared('.ledge')).toContain('var(--safe-area-bottom, env(safe-area-inset-bottom))');
});

test('the sides of the screen stay clear, but for the side the chat list covers', () => {
  expect(declared('.ledge')).toContain('calc(var(--space-16) + env(safe-area-inset-right))');
  expect(declared('.ledge')).toContain('calc(var(--space-16) + env(safe-area-inset-left))');
  expect(stylesheet).toContain(
    '@media (min-width: 56.25em) { .ledge { padding-left: max(var(--space-16), var(--ledge-beside-box)); } }',
  );
});

test('a notice that is asked for waits 200 ms and keeps the room of what it will say', () => {
  expect(declared('.ledge-notice[data-delayed]')).toContain(
    'animation: ledge-notice-grow var(--motion-feedback) 200ms backwards;',
  );
  // The later rule wins: a notice that takes the room of another does not wait.
  expect(stylesheet.indexOf('.ledge-notice[data-delayed]')).toBeLessThan(
    stylesheet.indexOf('.ledge-notice[data-in-place]'),
  );
  const hidden = declared(
    '.ledge-notice-sentence[data-asked] .ledge-notice-words, .ledge-notice-sentence[data-asked] ~ .quiet-button',
  );
  expect(hidden).toBe(' visibility: hidden; ');
  expect(declared('.ledge-notice-while-asked')).toContain('position: absolute;');
  expect(declared('.ledge-notice-while-asked')).toContain('color: var(--color-text-muted);');
});
