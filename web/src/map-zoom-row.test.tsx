import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { MapZoomRow } from './map-zoom-row.tsx';

const stylesheet = readFileSync(join(import.meta.dirname, 'map-zoom-row.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

/** Shows the row, presses each button and gives what each of them asked for. */
function pressAll(zoom: number, isWhole: boolean) {
  const asked: string[] = [];
  render(
    <MapZoomRow
      zoom={zoom}
      isWhole={isWhole}
      isLoading={false}
      isTextLarge={false}
      onZoom={(factor) => asked.push(`by ${factor}`)}
      onWhole={() => asked.push('whole')}
    />,
  );
  const buttons = screen.getAllByRole('button');
  expect(buttons.map(({ textContent }) => textContent)).toEqual([
    'Zoom in',
    'Zoom out',
    'Whole map',
  ]);
  for (const button of buttons) fireEvent.click(button);
  const disabled = buttons.filter((button) => button.getAttribute('aria-disabled') === 'true');
  return { asked, disabled: disabled.map(({ textContent }) => textContent) };
}

test.each([
  [1, true, ['by 2'], ['Zoom out', 'Whole map']],
  // Moved, or with a memory chosen.
  [1, false, ['by 2', 'whole'], ['Zoom out']],
  [2, false, ['by 2', 'by 0.5', 'whole'], []],
  [16, false, ['by 0.5', 'whole'], ['Zoom in']],
])('at zoom %s, whole %s', (zoom, isWhole, asked, disabled) => {
  expect(pressAll(zoom, isWhole)).toEqual({ asked, disabled });
});

test('it is hidden while the memories load, muted where it can do nothing, and keeps its focus ring inside', () => {
  const nothing = vi.fn();
  render(
    <MapZoomRow
      zoom={1}
      isWhole
      isLoading
      isTextLarge={false}
      onZoom={nothing}
      onWhole={nothing}
    />,
  );
  expect(document.querySelector('.map-zoom-row')?.hasAttribute('inert')).toBe(true);
  expect(stylesheet).toContain('.map-zoom-row[inert] > * { visibility: hidden; }');
  expect(stylesheet).toMatch(/\.map-zoom-row > button \{[^}]*min-height: 44px;/);
  // Muted where nothing can be done, and a focus ring that the strip does not cover.
  expect(stylesheet).toMatch(/\.map-zoom-row > button \{[^}]* color: var\(--color-text\);/);
  expect(stylesheet).toMatch(/\[aria-disabled="true"\] \{[^}]* color: var\(--color-text-muted\);/);
  expect(stylesheet).toContain('button:focus-visible { outline-offset: -2px; }');
});
