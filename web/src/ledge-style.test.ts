import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout and applies no media query, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'ledge.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// A media query ends at the first brace that closes right after another.
const reducedMotionQuery = /@media \(prefers-reduced-motion: reduce\) \{(.*?\}) \}/;
const reducedMotionRules = reducedMotionQuery.exec(stylesheet)?.[1] ?? '';
const alwaysRules = stylesheet.replace(reducedMotionQuery, '');

// What the first rule written with exactly these selectors declares.
function declared(selectors: string, rules = alwaysRules): string {
  const escaped = selectors.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(rules)?.[1] ?? '';
}

const sendingAndRunning =
  '.ledge[data-lamp="sending"] .ledge-lamp, .ledge[data-lamp="running"] .ledge-lamp';
const lit = `${sendingAndRunning}, .ledge[data-lamp="lost"] .ledge-lamp`;

test('a long notice wraps beside its mark', () => {
  const sentence = declared('.ledge-notice-sentence');
  expect(sentence).toContain('flex: 1;');
  expect(sentence).toContain('min-width: 60%;');
});

test('the notice mark shares the left edge of the text below it', () => {
  expect(declared('.ledge-notice')).toContain('margin-inline: calc(-1 * var(--space-4));');
});

test('a notice grows and closes over its whole height', () => {
  // Room inside the clipped box would stay when the row is at nothing, and go in one jump.
  const clip = declared('.ledge-notice-clip');
  expect(clip).toContain('min-height: 0;');
  expect(clip).toContain('overflow: hidden;');
  expect(clip).not.toContain('padding');
  expect(declared('.ledge-notice')).toContain(
    'animation: ledge-notice-grow var(--motion-feedback);',
  );
  const closing = declared('.ledge-notice[data-closing]');
  expect(closing).toContain('grid-template-rows: 0fr;');
  expect(closing).toContain('animation: ledge-notice-close var(--motion-feedback);');
  expect(stylesheet).toContain(
    '@keyframes ledge-notice-close { from { grid-template-rows: 1fr; } }',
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

test('the focus ring stands clear of the text, which keeps the shared left edge', () => {
  expect(declared('.ledge-grow')).toContain('margin-left: calc(-1 * var(--space-8));');
  expect(declared('.ledge-field')).toContain('border-radius: var(--radius-8);');
  expect(declared('.ledge-field:focus-visible')).toContain('outline-offset: 0;');
});

test('the action of a notice has the colours of the ledge', () => {
  const action = declared('.ledge .quiet-button');
  expect(action).toContain('background: var(--color-ledge-quiet);');
  expect(action).toContain('color: var(--color-ledge-text);');
});

// A motion token holds a duration and an easing, so only the shorthand can take it.
test('no rule sets a duration alone', () => {
  expect(stylesheet).not.toMatch(/(transition|animation)-duration/);
});

test.each([
  '.ledge .ledge-button[aria-disabled="false"]:hover',
  '.ledge .ledge-button[aria-disabled="false"]:active',
])('%s changes the colour at once', (selectors) => {
  expect(declared(selectors)).toContain('background: color-mix(');
  expect(declared(selectors)).toContain('transition: background-color var(--motion-instant);');
});

test.each(['.ledge .quiet-button:hover', '.ledge .quiet-button:active'])(
  '%s changes the colour',
  (selectors) => {
    expect(declared(selectors)).toContain('background: color-mix(');
  },
);

test('the edge keeps its colour while it fades out', () => {
  expect(declared('.ledge-lamp')).toContain('background: color-mix(');
  expect(declared('.ledge-lamp-band')).toContain('display: none;');
  expect(declared('.ledge[data-lamp="lost"] .ledge-lamp')).toContain('background: transparent;');
  expect(declared('.ledge-lamp')).toContain('background-color 0s 180ms');
  expect(declared(lit)).toContain('transition: opacity var(--motion-feedback);');
});

test('the edge is lit from the right once, from sending on', () => {
  const rule = declared(lit);
  expect(rule).toContain('transform-origin: right;');
  expect(rule).toContain('animation: ledge-lamp-light var(--motion-feedback);');
  expect(stylesheet.match(/animation: ledge-lamp-light/g)).toHaveLength(1);
});

test('under reduced motion the edge is full and still while sending and running', () => {
  expect(declared(sendingAndRunning, reducedMotionRules)).toContain(
    'background: var(--color-lamp);',
  );
  expect(declared('.ledge[data-lamp="running"] .ledge-lamp-band', reducedMotionRules)).toContain(
    'display: none;',
  );
  expect(reducedMotionRules).not.toContain('"lost"');
});

test('the button and one line of the field grow with the size of the text', () => {
  expect(declared('.ledge-button')).toContain('width: 6rem;');
  expect(declared('.ledge-button')).toContain('height: 2.75rem;');
  const field = declared('.ledge-field, .ledge-grow::after');
  expect(field).toContain('min-height: 2.75rem;');
  expect(field).toContain('padding: calc((2.75rem - 1.5rem) / 2) var(--space-8);');
});

test('the page can drop the bottom safe area', () => {
  expect(declared('.ledge')).toContain('var(--safe-area-bottom, env(safe-area-inset-bottom))');
});

test('the sides of the screen stay clear, but for the side the chat list covers', () => {
  expect(declared('.ledge')).toContain('calc(var(--space-16) + env(safe-area-inset-right))');
  expect(declared('.ledge')).toContain('calc(var(--space-16) + env(safe-area-inset-left))');
  expect(stylesheet).toContain(
    '@media (min-width: 900px) { .ledge { padding-left: var(--space-16); } }',
  );
});
