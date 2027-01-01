import { fireEvent, render, screen } from '@testing-library/react';
import { type ComponentProps, StrictMode } from 'react';
import { expect, test, vi } from 'vitest';
import { bulbs, createRemindersApiFake, electrician, remindersList } from './reminders-api-fake.ts';
import { RemindersPage } from './reminders-page.tsx';

const ZONE = 'Times are Kolkata time.';
const FAILED = 'The reminders did not load.';
const place = {};
const one = remindersList([electrician]).value;
const none = remindersList([]).value;

function page(props: Partial<ComponentProps<typeof RemindersPage>> = {}) {
  return (
    <StrictMode>
      <RemindersPage
        place={place}
        api={createRemindersApiFake()}
        isReloading={false}
        onRetry={() => {}}
        readAgain={async () => {}}
        readAfterChange={async () => {}}
        say={() => {}}
        takeBack={() => {}}
        noteForm={() => {}}
        formStep={{ add: () => {}, leave: () => {} }}
        {...props}
      />
    </StrictMode>
  );
}

function region() {
  return screen.getByRole('group', { name: 'Reminders' });
}

test('the page says once whose time its times are, over its parts', () => {
  render(page({ list: one }));
  const zone = screen.getByText(ZONE);
  const heading = screen.getByRole('heading', { level: 2, name: 'Due' });
  expect(zone.compareDocumentPosition(heading)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(screen.getByText('Call the electrician')).toBeDefined();
  expect(screen.queryByText('No reminders yet.')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

test('empty: one sentence, and under it the way to the first one', () => {
  render(page({ list: none }));
  expect(region().textContent).toBe('No reminders yet.New reminder');
  expect(screen.getAllByRole('button')).toHaveLength(1);
});

test('a list with only ended reminders is not empty', () => {
  render(page({ list: remindersList([bulbs]).value }));
  expect(screen.queryByText('No reminders yet.')).toBeNull();
  expect(screen.getByRole('listitem')).toBeDefined();
});

test('while the first read is under way the place of the list is empty', () => {
  render(page());
  expect(region().textContent).toBe('');
});

test('a failed read keeps the list, and Try again reads it anew', () => {
  const onRetry = vi.fn();
  render(page({ list: one, problem: 'failed', onRetry }));
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toBe(FAILED);
  const row = screen.getByRole('listitem');
  expect(alert.compareDocumentPosition(row)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(onRetry).toHaveBeenCalledOnce();
});

test('a first read that failed says so, and not that there is no reminder', () => {
  render(page({ problem: 'failed' }));
  expect(region().textContent).toBe(`${FAILED}Try again`);
});

test('login ended: the way back in, over the list', () => {
  render(page({ list: one, problem: 'login-ended' }));
  expect(screen.getByRole('alert').textContent).toBe('Your login has ended.');
  expect(screen.getByRole('button', { name: 'Log in again' })).toBeDefined();
  expect(screen.getByRole('listitem')).toBeDefined();
});

test.each(['failed', 'login-ended'] as const)(
  'while the page loads anew for a login, nothing is told: %s',
  (problem) => {
    render(page({ list: one, problem, isReloading: true }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: /again/ })).toBeNull();
    expect(screen.getByRole('listitem')).toBeDefined();
  },
);

test('Try again goes with its press, and what scrolls takes its focus', () => {
  const { rerender } = render(page({ list: one, problem: 'failed' }));
  screen.getByRole('button', { name: 'Try again' }).focus();
  rerender(page({ list: one }));
  expect(document.activeElement).toBe(region());
});

test('an answer leaves the focus where the owner has put it', () => {
  const props = { list: one, problem: 'failed' } as const;
  function withField(shown: typeof props | object) {
    return (
      <>
        <input aria-label="Elsewhere" />
        {page(shown)}
      </>
    );
  }
  const { rerender } = render(withField({}));
  const elsewhere = screen.getByRole('textbox');
  elsewhere.focus();
  rerender(withField(props));
  rerender(withField({ list: one }));
  expect(document.activeElement).toBe(elsewhere);
});

test('a file dropped on the page is not opened by the browser', () => {
  render(page());
  const drop = new Event('drop', { bubbles: true, cancelable: true });
  Object.assign(drop, { dataTransfer: { types: ['Files'], items: [] } });
  fireEvent(region(), drop);
  expect(drop.defaultPrevented).toBe(true);
});
