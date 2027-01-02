import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const styles = readFileSync(join(import.meta.dirname, 'page-views-row.css'), 'utf8');

/** The declarations of the first rule with this selector. */
function rule(selector: string) {
  const start = `\n${styles}`.indexOf(`\n${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return styles.slice(start, styles.indexOf('}', start));
}

test('the chosen view looks like a chosen option, and keeps an edge in forced colours', () => {
  const chosen = rule('.page-views > a[aria-current="page"]');
  expect(chosen).toContain('border-color: var(--color-edge);');
  expect(chosen).toContain('background: var(--color-selected);');
  expect(chosen).toContain('font-weight: 500;');
  const forced = styles.slice(styles.indexOf('@media (forced-colors: active)'));
  expect(forced).toContain('border: 2px solid Highlight;');
});

test('the row stands still while the part under it fades in', () => {
  expect(rule('.memories-page[data-is-switched="true"]')).toContain('animation: none;');
  const faded = styles.slice(styles.indexOf('> .all-memories'), styles.length);
  expect(faded).toContain(':not(.page-views-row, .all-memories-notice)');
  expect(faded).toContain('animation: memories-page-fade var(--motion-transition);');
});

test('a button that stays in sight does so without its row where that wraps', () => {
  // More exact than the rule of every row there, which is a flex box.
  expect(rule('.all-memories > .page-views-row[data-stays]')).toContain('display: contents;');
  expect(rule('.page-views-row[data-stays] > .page-views-new')).toContain('position: sticky;');
});
