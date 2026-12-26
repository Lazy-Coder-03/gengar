import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { type ComponentProps, StrictMode, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Question } from './question.tsx';

const onKeep = vi.fn();
const onAct = vi.fn();

// The dialog remembers its last change from one test to the next. A browser's clock never goes back,
// so each test starts later than any one before it ended.
const LONGER_THAN_A_TEST = 60_000;
let testCount = 0;

// jsdom has no modal dialog: these do what the browser does that the question relies on, but give
// no focus, so that the question has to say where it starts.
beforeEach(() => {
  vi.useFakeTimers();
  testCount += 1;
  vi.advanceTimersByTime(testCount * LONGER_THAN_A_TEST);
  HTMLDialogElement.prototype.showModal = function show() {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function hide() {
    if (!this.open) return;
    this.open = false;
    setTimeout(() => this.dispatchEvent(new Event('close')));
  };
});

afterEach(() => {
  // Taking the question out of the page is a change too, so it belongs on the test's clock.
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

type PageProps = Partial<ComponentProps<typeof Question>> & { staysOpen?: boolean };

// The question opens by a press and closes when it is answered, unless `staysOpen` is set.
function Page({ staysOpen = false, ...props }: PageProps) {
  const [open, setOpen] = useState(false);
  function close(answer: () => void) {
    answer();
    if (!staysOpen) setOpen(false);
  }
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <Question
        open={open}
        heading="Clear this chat?"
        sentences={['Gengar will no longer know what was said here.', 'This cannot be undone.']}
        keepLabel="Cancel"
        actLabel="Clear"
        onKeep={() => close(onKeep)}
        onAct={() => close(onAct)}
        {...props}
      />
    </>
  );
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

function dialog() {
  return document.querySelector('dialog') as HTMLDialogElement;
}

function pass(milliseconds: number) {
  act(() => vi.advanceTimersByTime(milliseconds));
}

function openQuestion(props: PageProps = {}) {
  const view = render(<Page {...props} />, { wrapper: StrictMode });
  button('Open').focus();
  fireEvent.click(button('Open'));
  return view;
}

function description() {
  const id = dialog().getAttribute('aria-describedby') as string;
  return document.getElementById(id)?.textContent;
}

test('named by its heading', () => {
  openQuestion({ aside: 'The messages stay on this page.' });
  expect(screen.getByRole('alertdialog', { name: 'Clear this chat?' })).toBe(dialog());
  expect(screen.getByRole('heading', { name: 'Clear this chat?' })).toBeDefined();
  expect(description()).toBe(
    'Gengar will no longer know what was said here.This cannot be undone.The messages stay on this page.',
  );
  expect(screen.getByText('The messages stay on this page.').className).toBe('question-aside');
});

test('the focus starts on the safe button', () => {
  openQuestion();
  expect(document.activeElement).toBe(button('Cancel'));
});

test.each([
  ['the safe button', () => fireEvent.click(button('Cancel'))],
  ['the scrim', () => fireEvent.click(dialog())],
  [
    'Escape',
    () => {
      fireEvent(dialog(), new Event('cancel', { cancelable: true }));
      act(() => dialog().close());
      pass(0);
    },
  ],
])('closing keeps: %s', (_, close) => {
  // jsdom has no layout, so a press on the scrim is one outside this place.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(100, 100, 200, 200),
  );
  openQuestion();
  pass(400);

  close();

  expect(onKeep).toHaveBeenCalledTimes(1);
  expect(onAct).not.toHaveBeenCalled();
  expect(dialog().open).toBe(false);
});

test('the act answers, and not as keeping', () => {
  openQuestion();
  pass(400);
  fireEvent.click(button('Clear'));
  pass(400);
  expect(onAct).toHaveBeenCalledTimes(1);
  expect(onKeep).not.toHaveBeenCalled();
  expect(dialog().open).toBe(false);
  expect(document.activeElement).toBe(button('Open'));
});

test('a second press on the act does nothing', () => {
  openQuestion({ staysOpen: true });
  pass(400);
  fireEvent.click(button('Clear'));
  pass(400);
  fireEvent.click(button('Clear'));
  expect(onAct).toHaveBeenCalledTimes(1);
});

test('the act answers again once the question is opened anew', () => {
  const view = openQuestion({ open: true });
  pass(400);
  fireEvent.click(button('Clear'));
  view.rerender(<Page open={false} />);
  view.rerender(<Page open />);
  pass(400);
  fireEvent.click(button('Clear'));
  expect(onAct).toHaveBeenCalledTimes(2);
});
