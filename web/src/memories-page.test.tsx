import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createEvent, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { createMemoriesApiFake } from './memories-api-fake.ts';
import { MemoriesPage } from './memories-page.tsx';

function page(place: ComponentProps<typeof MemoriesPage>['place']) {
  return (
    <MemoriesPage
      place={place}
      api={createMemoriesApiFake()}
      chats={[]}
      areChatsLoading={false}
      isReloading={false}
      say={() => {}}
      takeBack={() => {}}
      onLoginEnded={() => {}}
      onOpenAll={() => {}}
      onOpenMemory={() => {}}
      onOpenChat={() => {}}
    />
  );
}

// jsdom has no layout and runs no animation, so this reads the stylesheet itself.
test('the page fades in over the time in which a chat does', () => {
  const styles = readFileSync(join(import.meta.dirname, 'memories-page.css'), 'utf8');
  expect(styles).toContain('animation: memories-page-fade var(--motion-transition);');
  expect(styles).toMatch(/@keyframes memories-page-fade \{\s*from \{\s*opacity: 0;\s*\}\s*\}/);
});

test('the ring of the page is drawn inside it, where the page does not cut it off', () => {
  const styles = readFileSync(join(import.meta.dirname, 'memories-page.css'), 'utf8');
  expect(styles).toMatch(/\.memories-page:focus-visible \{\s*outline-offset: -2px;/);
});

test('a file dropped on the memories does not take their place in the browser', () => {
  render(page({ view: 'auto' }));
  const drop = createEvent.drop(window, { dataTransfer: { types: ['Files'], items: [] } });
  fireEvent(window, drop);
  expect(drop.defaultPrevented).toBe(true);
});

test('what scrolls takes the focus on arrival, without a ring, and later only a lost one', () => {
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  onTestFinished(() => focus.mockRestore());
  const { rerender } = render(page({ view: 'auto' }));
  const all = screen.getByRole('group', { name: 'Memories' });
  expect(document.activeElement).toBe(all);
  expect(all.tabIndex).toBe(-1);
  expect(focus).toHaveBeenLastCalledWith({ focusVisible: false });

  rerender(page({ memoryId: '7' }));
  expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Memory' }));

  const elsewhere = document.body.appendChild(document.createElement('button'));
  onTestFinished(() => elsewhere.remove());
  elsewhere.focus();
  rerender(page({ memoryId: '8' }));
  expect(document.activeElement).toBe(elsewhere);
});
