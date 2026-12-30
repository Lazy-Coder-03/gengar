import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createEvent, fireEvent, render } from '@testing-library/react';
import { expect, test } from 'vitest';
import { MemoriesPage } from './memories-page.tsx';

// jsdom has no layout and runs no animation, so this reads the stylesheet itself.
test('the page fades in over the time in which a chat does', () => {
  const styles = readFileSync(join(import.meta.dirname, 'memories-page.css'), 'utf8');
  expect(styles).toContain('animation: memories-page-fade var(--motion-transition);');
  expect(styles).toMatch(/@keyframes memories-page-fade \{\s*from \{\s*opacity: 0;\s*\}\s*\}/);
});

test('a file dropped on the memories does not take their place in the browser', () => {
  render(<MemoriesPage />);
  const drop = createEvent.drop(window, { dataTransfer: { types: ['Files'], items: [] } });
  fireEvent(window, drop);
  expect(drop.defaultPrevented).toBe(true);
});
