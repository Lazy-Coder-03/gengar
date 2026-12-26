import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ContextPart } from './context-rows.ts';
import { ContextSheet } from './context-sheet.tsx';

const onTryAgain = vi.fn();

// The dialog remembers its last change from one test to the next. A browser's clock never goes back,
// so each test starts later than any one before it ended.
const LONGER_THAN_A_TEST = 60_000;
let testCount = 0;

// jsdom has no modal dialog: these do what the browser does that the sheet relies on.
beforeEach(() => {
  vi.useFakeTimers();
  testCount += 1;
  vi.advanceTimersByTime(testCount * LONGER_THAN_A_TEST);
  HTMLDialogElement.prototype.showModal = function show() {
    this.open = true;
    this.querySelector('button')?.focus();
  };
  HTMLDialogElement.prototype.close = function hide() {
    if (!this.open) return;
    this.open = false;
    setTimeout(() => this.dispatchEvent(new Event('close')));
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

const parts: ContextPart[] = [
  {
    heading: 'Context',
    rows: [
      { name: 'Held by the model', value: '84k of 200k tokens, 42%' },
      { name: 'Messages', value: '69k' },
    ],
    sentences: ['Compacts by itself at 167k tokens.'],
  },
  { heading: 'This chat', rows: [{ name: 'Cost of its replies', value: '$1.27' }], sentences: [] },
  {
    heading: 'Credit',
    rows: [{ name: 'Used this cycle', value: 'Not known' }],
    sentences: ['Gengar’s own count, not the bill.', 'No connection to the server.'],
  },
];

type PageProps = { canTryAgain?: boolean; isAsking?: boolean };

function Page({ canTryAgain = false, isAsking = false }: PageProps) {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Opener
      </button>
      <ContextSheet
        open={isOpen}
        parts={parts}
        canTryAgain={canTryAgain}
        isAsking={isAsking}
        onTryAgain={onTryAgain}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

function pass(milliseconds: number) {
  act(() => vi.advanceTimersByTime(milliseconds));
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

function press(element: HTMLElement) {
  act(() => element.focus());
  fireEvent.click(element);
  pass(400);
}

function openSheet(props: PageProps = {}) {
  const view = render(<Page {...props} />, { wrapper: StrictMode });
  press(button('Opener'));
  return view;
}

function dialog() {
  return document.querySelector('dialog') as HTMLDialogElement;
}

test('three headed parts of rows', () => {
  openSheet();
  expect(screen.getByRole('dialog', { name: 'Context and cost' })).toBe(dialog());
  expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Context and cost');
  const headings = screen.getAllByRole('heading', { level: 3 });
  expect(headings.map((heading) => heading.textContent)).toEqual([
    'Context',
    'This chat',
    'Credit',
  ]);
  const lists = dialog().querySelectorAll('dl');
  expect(lists).toHaveLength(3);
  const [context] = lists;
  if (!context) throw new Error('No list');
  const terms = within(context).getAllByRole('term');
  expect(terms.map((term) => term.textContent)).toEqual(['Held by the model', 'Messages']);
  const definitions = within(context).getAllByRole('definition');
  expect(definitions.map((value) => value.textContent)).toEqual(['84k of 200k tokens, 42%', '69k']);
  expect(screen.getByText('Compacts by itself at 167k tokens.')).toBeTruthy();
  expect(screen.getByText('No connection to the server.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

test('the focus starts on Close', () => {
  openSheet({ canTryAgain: true });
  expect(document.activeElement).toBe(button('Close'));
});

test('Close closes and the focus returns to what opened the sheet', () => {
  openSheet();
  fireEvent.click(button('Close'));
  expect(dialog().open).toBe(false);
  expect(document.activeElement).toBe(button('Opener'));
});

test('Try again asks once', () => {
  const view = openSheet({ canTryAgain: true });
  press(button('Try again'));
  expect(onTryAgain).toHaveBeenCalledTimes(1);

  view.rerender(<Page canTryAgain isAsking />);
  const asking = button('Loading');
  expect(document.activeElement).toBe(asking);
  expect(asking.getAttribute('aria-disabled')).toBe('true');
  press(asking);
  expect(onTryAgain).toHaveBeenCalledTimes(1);

  view.rerender(<Page canTryAgain />);
  expect(button('Try again').getAttribute('aria-disabled')).toBe('false');
});

test('the focus goes to Close when the button that had it leaves', () => {
  const view = openSheet({ canTryAgain: true });
  press(button('Try again'));
  view.rerender(<Page />);
  expect(document.activeElement).toBe(button('Close'));
});

test('the focus goes where the page says when what had it before is gone', () => {
  const field = document.body.appendChild(document.createElement('textarea'));
  const props = { parts, canTryAgain: false, isAsking: false, onTryAgain, onClose: vi.fn() };
  const { rerender } = render(<ContextSheet {...props} open focusAfterClose={() => field} />);
  rerender(<ContextSheet {...props} open={false} focusAfterClose={() => field} />);
  expect(document.activeElement).toBe(field);
  field.remove();
});
