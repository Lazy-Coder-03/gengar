import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'loop-runs-list.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('the cost drops under the time where there is no room for both', () => {
  expect(declared('.loop-runs-list-first')).toContain('flex-wrap: wrap;');
  expect(declared('.loop-runs-list-first')).toContain('justify-content: space-between;');
});

test('the figures have one width, and a line stands between two rows', () => {
  expect(declared('.loop-runs-list')).toContain('font-variant-numeric: tabular-nums;');
  expect(declared('.loop-runs-list > li + li')).toContain('border-top: 1px solid');
});

test('a run that waits is amber, and its mark is level with the words', () => {
  expect(declared('.loop-runs-list-result[data-is-waiting]')).toContain(
    'color: var(--color-danger);',
  );
  expect(declared('.loop-runs-list-result > svg')).toContain('margin-top: 2px;');
  expect(declared('.loop-runs-list-failure > svg')).toContain('margin-top: 2px;');
});

test('what a run said is cut after three lines', () => {
  const words = declared('.loop-runs-list-result > .memory-text');
  expect(words).toContain('display: -webkit-box;');
  expect(words).toContain('-webkit-line-clamp: 3;');
});

test('the ring of a row stays inside it', () => {
  expect(declared('.loop-runs-list-link:focus-visible')).toBe(' outline-offset: -2px; ');
});
