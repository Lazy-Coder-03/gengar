import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ChatDialog } from './chat-dialog.tsx';

const onClose = vi.fn();
const onPress = vi.fn();
const onPressBehind = vi.fn();
const onKeyBehind = vi.fn();

// The dialog remembers its last change from one test to the next. A browser's clock never goes back,
// so each test starts later than any one before it ended.
const LONGER_THAN_A_TEST = 60_000;
let testCount = 0;

// jsdom has no modal dialog: these do what the browser does that the dialog relies on.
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
  // Taking the dialog out of the page is a change too, so it belongs on the test's clock.
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

type PageProps = {
  canClose?: boolean;
  closesBeside?: boolean;
  hasOpener?: boolean;
  staysOpen?: boolean;
  isQuestion?: boolean;
};

// The dialog is taken away as it closes when `isTakenAway` is set, and else stays in the page.
function Page({
  canClose,
  closesBeside,
  hasOpener = true,
  staysOpen = false,
  isQuestion = true,
  isTakenAway = false,
}: PageProps & { isTakenAway?: boolean }) {
  const [open, setOpen] = useState(false);
  function close() {
    onClose();
    if (!staysOpen) setOpen(false);
  }
  return (
    <>
      {hasOpener && (
        <button type="button" onClick={() => setOpen(true)}>
          Open
        </button>
      )}
      <button type="button" onClick={onPressBehind} onKeyDown={onKeyBehind}>
        Behind
      </button>
      <a href="#elsewhere">The garden page</a>
      <textarea aria-label="Field" />
      {(open || !isTakenAway) && (
        <ChatDialog
          open={open}
          closesBeside={closesBeside}
          label="Kite plans"
          role={isQuestion ? 'alertdialog' : undefined}
          describedBy="what-goes"
          canClose={canClose}
          focusAfterClose={() => screen.queryByRole('textbox', { name: 'Field' })}
          className="chat-question"
          onClose={close}
        >
          <p id="what-goes">Its messages go.</p>
          <button type="button" onClick={onPress}>
            Inside
          </button>
          <button type="button" onClick={close}>
            Done
          </button>
        </ChatDialog>
      )}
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

function openDialog(props: PageProps & { isTakenAway?: boolean } = {}) {
  const view = render(<Page {...props} />, { wrapper: StrictMode });
  button('Open').focus();
  fireEvent.click(button('Open'));
  return view;
}

function openDialogAndWait(props?: PageProps & { isTakenAway?: boolean }) {
  const view = openDialog(props);
  pass(400);
  return view;
}

// What the browser does on Escape and on a phone's Back.
function askToClose() {
  const isAllowed = fireEvent(dialog(), new Event('cancel', { cancelable: true }));
  if (isAllowed) dialog().close();
  pass(0);
}

test('it is a modal dialog with its name and description', () => {
  const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
  render(<Page />);
  expect(showModal).not.toHaveBeenCalled();
  expect(screen.queryByRole('alertdialog')).toBeNull();

  fireEvent.click(button('Open'));
  expect(showModal).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('alertdialog', { name: 'Kite plans' })).toBe(dialog());
  expect(dialog().getAttribute('aria-describedby')).toBe('what-goes');
  expect([...dialog().classList]).toEqual(['chat-dialog', 'chat-question']);
});

test('the focus comes back to the button that opened it', () => {
  openDialogAndWait();
  expect(document.activeElement).toBe(button('Inside'));
  fireEvent.click(button('Done'));
  expect(dialog().open).toBe(false);
  expect(document.activeElement).toBe(button('Open'));
});

test('the caret is back in a field that gets the focus back', () => {
  render(<Page />, { wrapper: StrictMode });
  const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Field' });
  fireEvent.change(field, { target: { value: 'Leeks and beans' } });
  field.focus();
  field.setSelectionRange(2, 5);
  fireEvent.click(button('Open'));
  pass(400);
  // Chrome forgets where the caret stood in a field behind a dialog.
  field.setSelectionRange(0, 0);
  // Without this call it leaves the caret in the dialog, and the field takes no letters.
  const setSelectionRange = vi.spyOn(field, 'setSelectionRange');
  fireEvent.click(button('Done'));
  expect(document.activeElement).toBe(field);
  expect(setSelectionRange).toHaveBeenLastCalledWith(2, 5);
});

test('a text replaced behind the dialog gets the caret at its end', () => {
  render(<Page />, { wrapper: StrictMode });
  const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Field' });
  fireEvent.change(field, { target: { value: 'Peas' } });
  field.focus();
  field.setSelectionRange(1, 1);
  fireEvent.click(button('Open'));
  pass(400);
  // As by another tab's draft.
  field.value = 'Leeks and beans';
  field.setSelectionRange(0, 0);
  fireEvent.click(button('Done'));
  expect(document.activeElement).toBe(field);
  expect([field.selectionStart, field.selectionEnd]).toEqual([15, 15]);
});

test('the focus goes where it is told when the button is gone', () => {
  const { rerender } = openDialogAndWait();
  rerender(<Page hasOpener={false} />);
  fireEvent.click(button('Done'));
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Field' }));
});

test('the focus goes where it is told when the button takes none any more', () => {
  openDialogAndWait();
  button('Open').setAttribute('disabled', '');
  fireEvent.click(button('Done'));
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Field' }));
});

test('the focus goes where it is told when no button had it, as after a tap in Safari', () => {
  render(<Page isTakenAway />);
  fireEvent.click(button('Open'));
  pass(400);
  fireEvent.click(button('Done'));
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Field' }));
});

test('the focus comes back when the dialog is taken out of the page', () => {
  openDialogAndWait({ isTakenAway: true });
  fireEvent.click(button('Done'));
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(button('Open'));
});

test('Escape and the scrim close it', () => {
  openDialogAndWait();
  askToClose();
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(button('Open'));

  pass(400);
  fireEvent.click(button('Open'));
  pass(400);
  // The scrim is the dialog's own backdrop, so the press lands on the dialog itself.
  fireEvent.click(dialog());
  expect(dialog().open).toBe(false);
  pass(400);
  expect(onClose).toHaveBeenCalledTimes(2);
});

test('where a press beside it closes nothing, Escape still does', () => {
  openDialogAndWait({ closesBeside: false });
  fireEvent.click(dialog());
  expect(onClose).not.toHaveBeenCalled();
  askToClose();
  expect(onClose).toHaveBeenCalledTimes(1);
});

test.each([
  ['left of it', 99, 250, true],
  ['right of it', 300, 250, true],
  ['above it', 200, 199, true],
  ['below it', 200, 300, true],
  ['on its first corner', 100, 200, false],
  ['on its last corner', 299, 299, false],
])('a press %s is told from one on its own edge', (_, clientX, clientY, closes) => {
  openDialogAndWait();
  vi.spyOn(dialog(), 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 200, 200, 100));
  fireEvent.click(dialog(), { clientX, clientY });
  expect(dialog().open).toBe(!closes);
});

test('a press on what stands in it leaves it open', () => {
  openDialogAndWait();
  fireEvent.click(screen.getByText('Its messages go.'));
  expect(dialog().open).toBe(true);
});

test('nothing closes it while it may not close', () => {
  openDialogAndWait({ canClose: false });
  askToClose();
  fireEvent.click(dialog());
  expect(dialog().open).toBe(true);
  expect(onClose).not.toHaveBeenCalled();
  // Chrome closes on a second Escape without asking, unless the key itself is stopped.
  expect(fireEvent.keyDown(button('Inside'), { key: 'Escape' })).toBe(false);
  expect(fireEvent.keyDown(button('Inside'), { key: 'Tab' })).toBe(true);
});

test('Escape is left to the browser while it may close', () => {
  openDialogAndWait();
  expect(fireEvent.keyDown(button('Inside'), { key: 'Escape' })).toBe(true);
});

test('a close by the browser is reported', () => {
  openDialogAndWait({ canClose: false, staysOpen: true });
  dialog().close();
  pass(0);
  expect(onClose).toHaveBeenCalledTimes(1);
  // Whoever shows it may leave `open` set, and a tap still falls behind it.
  fireEvent.click(button('Behind'));
  expect(onPressBehind).not.toHaveBeenCalled();
});

test('a close that is reported after it opened again is ignored', () => {
  openDialogAndWait();
  fireEvent(dialog(), new Event('close'));
  expect(onClose).not.toHaveBeenCalled();
});

test('a second tap within 400 ms presses nothing in it', () => {
  openDialog();
  pass(399);
  fireEvent.click(button('Inside'));
  fireEvent.click(dialog());
  expect(onPress).not.toHaveBeenCalled();
  expect(dialog().open).toBe(true);
  pass(1);
  fireEvent.click(button('Inside'));
  expect(onPress).toHaveBeenCalledTimes(1);
});

test.each([
  ['stays in the page', false],
  ['is taken out of the page', true],
])('a tap within 400 ms of its close presses nothing behind it when it %s', (_, isTakenAway) => {
  openDialogAndWait({ isTakenAway });
  fireEvent.click(button('Done'));
  pass(399);
  fireEvent.click(button('Behind'));
  fireEvent.click(button('Open'));
  expect(onPressBehind).not.toHaveBeenCalled();
  expect(screen.queryByRole('alertdialog')).toBeNull();
  pass(1);
  fireEvent.click(button('Behind'));
  expect(onPressBehind).toHaveBeenCalledTimes(1);
});

test('a dropped click on a link loads nothing', () => {
  openDialogAndWait();
  fireEvent.click(button('Done'));
  const link = screen.getByRole('link', { name: 'The garden page' });
  expect(fireEvent.click(link)).toBe(false);
  pass(400);
  expect(fireEvent.click(link)).toBe(true);
});

// A browser clicks a button with each Enter that is not prevented, a held one again and again.
function pressEnter(target: HTMLElement, isHeld: boolean) {
  const enter = createEvent.keyDown(target, { key: 'Enter', repeat: isHeld });
  if (fireEvent(target, enter)) fireEvent.click(target);
}

test('a held Enter presses nothing', () => {
  openDialogAndWait();
  // Held since it pressed the opener.
  pressEnter(button('Inside'), true);
  expect(onPress).not.toHaveBeenCalled();

  pressEnter(button('Inside'), false);
  pressEnter(button('Inside'), true);
  expect(onPress).toHaveBeenCalledTimes(1);

  pressEnter(button('Done'), false);
  pass(400);
  pressEnter(button('Behind'), true);
  expect(onPressBehind).not.toHaveBeenCalled();
  // The message box sends with the key itself, not with a click.
  expect(onKeyBehind).not.toHaveBeenCalled();
});

test('a key that goes down after the close counts, also held', () => {
  openDialogAndWait();
  fireEvent.click(button('Done'));
  pass(400);
  pressEnter(button('Behind'), false);
  pressEnter(button('Behind'), true);
  expect(onPressBehind).toHaveBeenCalledTimes(2);
});

test('a held Escape or Space goes no further than the dialog, and other keys do', () => {
  openDialogAndWait();
  fireEvent.click(button('Done'));
  const field = screen.getByRole('textbox', { name: 'Field' });
  expect(fireEvent.keyDown(field, { key: 'Escape', repeat: true })).toBe(false);
  expect(fireEvent.keyDown(field, { key: ' ', repeat: true })).toBe(false);
  expect(fireEvent.keyDown(field, { key: 'Backspace', repeat: true })).toBe(true);
});

test('a tap made within 400 ms presses nothing when a busy page hears it later', () => {
  openDialog();
  const madeAt = performance.now() + 150;
  pass(700);
  const click = createEvent.click(button('Inside'));
  Object.defineProperty(click, 'timeStamp', { value: madeAt });
  fireEvent(button('Inside'), click);
  expect(onPress).not.toHaveBeenCalled();
});

test('a tap made before the dialog opened presses nothing in it', () => {
  pass(1000);
  const madeAt = performance.now() - 50;
  openDialogAndWait();
  const click = createEvent.click(button('Inside'));
  Object.defineProperty(click, 'timeStamp', { value: madeAt });
  fireEvent(button('Inside'), click);
  expect(onPress).not.toHaveBeenCalled();
});

test('a press begun within 400 ms presses nothing, however late it ends', () => {
  openDialog();
  pass(399);
  fireEvent.pointerDown(button('Inside'));
  pass(5000);
  fireEvent.click(button('Inside'), { detail: 1 });
  expect(onPress).not.toHaveBeenCalled();

  fireEvent.pointerDown(button('Inside'));
  fireEvent.click(button('Inside'), { detail: 1 });
  expect(onPress).toHaveBeenCalledTimes(1);
});

/** A browser gives the focus to what is pressed with a `mousedown` that is not prevented. */
function takesFocus(target: HTMLElement) {
  return fireEvent.mouseDown(target);
}

test('a dropped press takes no focus', () => {
  openDialogAndWait();
  fireEvent.click(button('Done'));
  const field = screen.getByRole('textbox', { name: 'Field' });
  pass(399);
  fireEvent.pointerDown(field);
  // A finger's `mousedown` comes when it is lifted.
  pass(300);
  expect(takesFocus(field)).toBe(false);
  fireEvent.click(field, { detail: 1 });

  fireEvent.pointerDown(field);
  expect(takesFocus(field)).toBe(true);
});

test('a press begun before the close and let go after it takes no focus', () => {
  openDialogAndWait();
  const field = screen.getByRole('textbox', { name: 'Field' });
  fireEvent.pointerDown(field);
  fireEvent.click(button('Done'));
  pass(399);
  expect(takesFocus(field)).toBe(false);
  pass(1);
  expect(takesFocus(field)).toBe(true);
});

test('a press begun within 400 ms and let go elsewhere spoils no later one', () => {
  openDialog();
  fireEvent.pointerDown(button('Inside'));
  pass(400);
  fireEvent.pointerDown(button('Inside'));
  fireEvent.click(button('Inside'), { detail: 1 });
  expect(onPress).toHaveBeenCalledTimes(1);
});

/** A tap at this place, as a finger makes it. */
function tapAt(target: HTMLElement, clientX: number) {
  const place = { clientX, clientY: 500 };
  fireEvent.pointerDown(target, place);
  fireEvent.click(target, { ...place, detail: 1 });
}

test.each([200, 400, 600])('taps %d ms apart that began before it answer nothing', (gap) => {
  render(<Page />, { wrapper: StrictMode });
  tapAt(button('Open'), 300);
  for (let taps = 0; taps < 9; taps += 1) {
    pass(gap);
    tapAt(button('Inside'), 300 + (taps % 3) * 10);
  }
  expect(onPress).not.toHaveBeenCalled();
  pass(800);
  tapAt(button('Inside'), 300);
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('a tap at another place than the one that opened it counts after 400 ms', () => {
  render(<Page />, { wrapper: StrictMode });
  tapAt(button('Open'), 100);
  pass(400);
  tapAt(button('Inside'), 300);
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('in a sheet a tap at the place of the one that opened it counts after 400 ms', () => {
  render(<Page isQuestion={false} />, { wrapper: StrictMode });
  tapAt(button('Open'), 300);
  pass(400);
  tapAt(button('Inside'), 300);
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('an early press is noticed on a control that keeps it to itself', () => {
  openDialog();
  button('Inside').addEventListener('pointerdown', (event) => event.stopPropagation());
  fireEvent.pointerDown(button('Inside'));
  pass(400);
  fireEvent.click(button('Inside'), { detail: 1 });
  expect(onPress).not.toHaveBeenCalled();
});

test('a click that follows no pointer press is not judged by an older one', () => {
  openDialog();
  fireEvent.pointerDown(button('Inside'));
  pass(400);
  // A screen reader's click, a script's and a key's have the detail 0.
  fireEvent.click(button('Inside'), { detail: 0 });
  expect(onPress).toHaveBeenCalledTimes(1);

  // The older press ends here, and what comes after it stands for itself.
  fireEvent.click(button('Inside'), { detail: 1 });
  expect(onPress).toHaveBeenCalledTimes(1);
  fireEvent.click(button('Inside'), { detail: 1 });
  expect(onPress).toHaveBeenCalledTimes(2);
});

test('a new Enter within 400 ms reaches nothing, not even what acts on the key', () => {
  openDialogAndWait();
  pressEnter(button('Done'), false);
  pass(399);
  pressEnter(button('Behind'), false);
  expect(onKeyBehind).not.toHaveBeenCalled();
  pass(1);
  pressEnter(button('Behind'), false);
  expect(onKeyBehind).toHaveBeenCalledTimes(1);
  expect(onPressBehind).toHaveBeenCalledTimes(1);
});

test('an Enter that goes down within 400 ms and is held presses nothing later', () => {
  openDialogAndWait();
  fireEvent.click(button('Done'));
  pass(100);
  pressEnter(button('Behind'), false);
  pass(700);
  pressEnter(button('Behind'), true);
  expect(onKeyBehind).not.toHaveBeenCalled();
  expect(onPressBehind).not.toHaveBeenCalled();
});

test.each([
  ['isComposing', { isComposing: true }],
  // Safari tells it only by this key code.
  ['the key code 229', { keyCode: 229 }],
])('an Enter that ends a word of an input method is kept, told by %s', (_, composing) => {
  openDialogAndWait();
  fireEvent.click(button('Done'));
  const field = screen.getByRole('textbox', { name: 'Field' });
  expect(fireEvent.keyDown(field, { key: 'Enter', ...composing })).toBe(true);
  // Held on, it no longer belongs to the word.
  pass(700);
  expect(fireEvent.keyDown(field, { key: 'Enter', repeat: true })).toBe(false);
});

test('a new Space or Escape within 400 ms is left to the browser', () => {
  openDialogAndWait();
  fireEvent.click(button('Done'));
  const field = screen.getByRole('textbox', { name: 'Field' });
  expect(fireEvent.keyDown(field, { key: 'Escape' })).toBe(true);
  expect(fireEvent.keyDown(field, { key: ' ' })).toBe(true);
  expect(fireEvent.keyDown(field, { key: ' ', repeat: true })).toBe(true);
});
