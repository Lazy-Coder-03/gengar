import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'decision-buttons.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('the buttons stand at the two ends of a row of at most 360 px', () => {
  const row = declared('.decision-buttons-row');
  expect(row).toContain('display: flex;');
  expect(row).toContain('justify-content: space-between;');
  expect(row).toContain('max-width: 360px;');
  expect(stylesheet).not.toMatch(/[ ;{]order:|reverse/);
});

test('with large text they stack 24 px apart', () => {
  const row = declared('.decision-buttons-row');
  expect(row).toContain('flex-wrap: wrap;');
  expect(row).toContain('gap: var(--space-24);');
});

test('a button is at least 104 wide and grows with its words', () => {
  const button = declared('.decision-buttons-button');
  expect(button).toContain('flex: none;');
  expect(button).toContain('min-width: 6.5rem;');
  expect(button).not.toMatch(/(?:^|[ ;])(?:max-)?width:/);
  expect(button).toContain('height: 3rem;');
  expect(button).toContain('font-weight: 700;');
});

// The words at rest are laid out unseen under the pending ones.
test('a button keeps its width when its word changes', () => {
  const atRest = declared('.decision-buttons-button::after');
  expect(atRest).toContain('content: attr(data-words);');
  expect(atRest).toContain('visibility: hidden;');
  expect(atRest).toContain('height: 0;');
});

test('Allow is filled, and Deny has a border', () => {
  const allow = declared('.decision-buttons-button[data-decision="allow"]');
  expect(allow).toContain('background: var(--color-link);');
  expect(allow).toContain('color: var(--color-page);');
  const deny = declared('.decision-buttons-button[data-decision="deny"]');
  expect(deny).toContain('border: 1px solid var(--color-edge);');
  expect(deny).toContain('background: transparent;');
  expect(deny).toContain('color: var(--color-text);');
});

test('a button that is not ready looks so at once, and one that becomes ready fades', () => {
  const notReady = declared('.decision-buttons-row .decision-buttons-button[aria-disabled="true"]');
  expect(notReady).toContain('background: var(--color-selected);');
  expect(notReady).toContain('color: var(--color-text-muted);');
  expect(notReady).toContain('transition: none;');
  expect(declared('.decision-buttons-button')).toContain(
    'transition: background-color var(--motion-feedback), color var(--motion-feedback);',
  );
});

test('only a button that is ready answers a hover or a press', () => {
  const selectors = stylesheet.match(/[^{}]*:(?:hover|active)/g) ?? [];
  expect(selectors).toHaveLength(4);
  for (const selector of selectors) expect(selector).toContain('[aria-disabled="false"]');
});

test('the row under the buttons has room for two lines, and never less than 44 px', () => {
  const sentence = declared('.decision-buttons-sentence');
  expect(sentence).toContain('min-height: max(44px, 3rem);');
  expect(sentence).toContain('color: var(--color-text-muted);');
});

test('Allow gets lighter and Deny goes one step up under a hover and a press', () => {
  const allow = '.decision-buttons-button[data-decision="allow"][aria-disabled="false"]';
  expect(declared(`${allow}:hover`)).toContain('var(--color-link) 85%, var(--color-text)');
  expect(declared(`${allow}:active`)).toContain('var(--color-link) 75%, var(--color-text)');
  const deny = '.decision-buttons-button[data-decision="deny"][aria-disabled="false"]';
  expect(declared(`${deny}:hover`)).toContain('background: var(--color-selected);');
  expect(declared(`${deny}:active`)).toContain('background: var(--color-line);');
});

// A button can become ready under a resting mouse, and its words must then fade with its fill.
test('a hover leaves the fade of the fill and the words as it is', () => {
  for (const decision of ['allow', 'deny']) {
    const ready = `.decision-buttons-button[data-decision="${decision}"][aria-disabled="false"]`;
    expect(declared(`${ready}:hover`)).toContain('background:');
    expect(declared(`${ready}:hover`)).not.toContain('transition');
    expect(declared(`${ready}:active`)).toContain(
      'transition: background-color var(--motion-instant);',
    );
  }
});
