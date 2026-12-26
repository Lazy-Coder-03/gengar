import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheets themselves.
function readStylesheet(name: string): string {
  return readFileSync(join(import.meta.dirname, name), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ');
}

const waiting = readStylesheet('command-card.css');
const decided = readStylesheet('decided-command.css');

// What the first rule written with exactly this selector declares.
function declared(stylesheet: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

const CARDS = [
  ['command-card', waiting],
  ['decided-command', decided],
] as const;

test.each(CARDS)('%s takes its colours from the tokens', (_, stylesheet) => {
  const colours = [...stylesheet.matchAll(/[ ;{](?:color|background(?:-color)?): ([^;]*);/g)];
  expect(colours.length).toBeGreaterThan(0);
  for (const [, value] of colours)
    expect(value).toMatch(/^(?:var\(--color-[a-z-]+\)|transparent)$/);
  expect(stylesheet).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|oklch|color-mix)\(/i);
});

// The token is 0 ms with reduced motion. A slide would carry Allow under a finger.
test.each(CARDS)('%s fades in at its full height, and nothing slides', (name, stylesheet) => {
  expect(declared(stylesheet, `.${name}`)).toContain(
    `animation: ${name}-fade var(--motion-feedback);`,
  );
  expect(stylesheet).toContain(`@keyframes ${name}-fade { from { opacity: 0; } }`);
  expect(stylesheet.match(/@keyframes/g)).toHaveLength(1);
  expect(stylesheet).not.toMatch(/transform|translate|grid-template-rows|max-height/);
});

test.each(CARDS)('the parts of %s stand 12 px apart', (name, stylesheet) => {
  expect(declared(stylesheet, `.${name}`)).toContain('gap: var(--space-12);');
});

test('the buttons stand 16 px under what is above them', () => {
  expect(declared(waiting, '.command-card > .decision-buttons')).toContain(
    'margin-top: var(--space-4);',
  );
});

test('the warning and the notice are in danger', () => {
  const shared = declared(waiting, '.command-card-warning, .command-card-notice');
  expect(shared).toContain('color: var(--color-danger);');
  expect(declared(waiting, '.command-card-warning')).toContain('font-weight: 500;');
});

// Its height is there from the first frame, so nothing is uncovered.
test('a notice fades in on both cards', () => {
  expect(declared(waiting, '.command-card-notice')).toContain(
    'animation: command-card-fade var(--motion-feedback);',
  );
  expect(declared(decided, '.decided-command-notice')).toContain(
    'animation: decided-command-fade var(--motion-feedback);',
  );
});

test('what was decided comes into view with its notice', () => {
  expect(declared(decided, '.decided-command-notice')).toContain(
    'scroll-margin-top: calc(4.5rem + var(--space-12));',
  );
});

test('the length of the command is quiet', () => {
  expect(declared(waiting, '.command-card-length')).toContain('color: var(--color-text-muted);');
});

test('what was decided is heavier than what came of it, and its warning is quiet', () => {
  expect(declared(decided, '.decided-command-heading')).toContain('font: var(--font-body);');
  expect(declared(decided, '.decided-command-decision')).toContain('font-weight: 700;');
  expect(declared(decided, '.decided-command-warning')).toContain(
    'color: var(--color-text-muted);',
  );
  expect(decided).not.toContain('--color-danger');
});

test('the line of the explanation is 44 px high', () => {
  expect(declared(decided, '.decided-command-explanation-line')).toContain('min-height: 44px;');
});

// A ring inside the frame would be a second frame, close to the words.
test('the focus ring of a card is drawn on its own frame', () => {
  const card = '[role="group"]:focus-visible';
  expect(declared(waiting, `.reply-card > ${card}`)).toContain('outline: none;');
  const frame = declared(waiting, `.reply-card:has(> ${card})`);
  expect(frame).toContain('outline: 2px solid var(--color-link);');
  // The frame stands 4 px from the edge of a phone.
  expect(frame).toContain('outline-offset: -1px;');
});

test('Always allow this command is a text button in the row under Deny and Allow', () => {
  const opener = declared(waiting, '.command-card-always');
  expect(opener).toContain('min-height: 44px;');
  expect(opener).toContain('color: var(--color-link);');
  expect(opener).toContain('font-weight: 500;');
  expect(opener).toContain('background: transparent;');
  // Its words stand at the left edge of the column, and its fill reaches out from there.
  expect(opener).toContain('margin-left: calc(-1 * var(--space-8));');
  expect(opener).toContain('padding: 0 var(--space-8);');
  const hover =
    '@media (hover: hover) { .command-card-always:hover { background: var(--color-selected); }';
  expect(waiting).toContain(hover);
  // After the hover colour, which would win under a mouse otherwise.
  expect(waiting.split(hover)[1]).toMatch(
    /^ } \.command-card-always:active { background: var\(--color-line\); }/,
  );
  // The ring would run along the frame of the card.
  expect(declared(waiting, '.command-card-always:focus-visible')).toContain(
    'outline-offset: -2px;',
  );
  // Always allow does not come under it, but for large text, where both take the whole width.
  expect(opener).toContain('max-width: max(calc(100% - 8rem), 9rem);');
});

test('the step begins where the buttons began', () => {
  const place = declared(waiting, '.command-card > .always-allow-step');
  expect(place).toContain('margin-top: var(--space-4);');
});
