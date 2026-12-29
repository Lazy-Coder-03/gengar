import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type SyntheticEvent,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
} from 'react';
import './chat-dialog.css';

const IGNORE_PRESSES_MILLISECONDS = 400;
// Taps at one place that follow each other faster than this are a series. One that began before a
// question came does not answer it: the act may cost money or cannot be undone.
const SERIES_ENDS_AFTER_MILLISECONDS = 800;
// As far as a finger strays between two taps, the size of a target.
const SAME_PLACE_PIXELS = 44;

type PointerPress = { timeStamp: number; clientX: number; clientY: number; isOfSeries: boolean };

// When a dialog last opened or closed.
let changedAt = Number.NEGATIVE_INFINITY;
// Whether the key that is down went down after that.
let isKeyPressedSince = true;
// Whether the last press of a finger or mouse began early and its click is still to come.
let hasEarlyPointerPress = false;
let lastPointerPress: PointerPress | undefined;

function ignoreEarlyPresses() {
  changedAt = performance.now();
  isKeyPressedSince = false;
  // What was tapped last may go on in what comes now.
  if (lastPointerPress) lastPointerPress.isOfSeries = true;
}

function drop(event: Event) {
  event.preventDefault();
  event.stopPropagation();
}

// The second tap of a double tap falls on what the first one brought or uncovered. A busy page
// hears it late, so the time it was made counts too.
function isEarly(event: Event) {
  if (event.timeStamp - changedAt < IGNORE_PRESSES_MILLISECONDS) return true;
  const sinceChange = performance.now() - changedAt;
  // Below 0 only where a test has set the clock back.
  return sinceChange >= 0 && sinceChange < IGNORE_PRESSES_MILLISECONDS;
}

/** Whether a tap in a question goes on with taps at its place that began before the question came. */
function isOfSeries({ target, timeStamp, clientX, clientY }: PointerEvent) {
  const before = lastPointerPress;
  if (!before?.isOfSeries) return false;
  const isInQuestion = (target as Element).closest('[role="alertdialog"]') !== null;
  const isSoon = timeStamp - before.timeStamp < SERIES_ENDS_AFTER_MILLISECONDS;
  const distance = Math.hypot(clientX - before.clientX, clientY - before.clientY);
  return isInQuestion && isSoon && distance < SAME_PLACE_PIXELS;
}

function notePointerPress(event: PointerEvent) {
  const { timeStamp, clientX, clientY } = event;
  const isTapOfSeries = isOfSeries(event);
  lastPointerPress = { timeStamp, clientX, clientY, isOfSeries: isTapOfSeries };
  hasEarlyPointerPress = isTapOfSeries || isEarly(event);
}

// A press that counts nowhere leaves the focus where it is, too: in a field it would open a phone's
// keyboard. The browser gives the focus after `mousedown`, which a finger sends as it is lifted.
function dropEarlyMouseDown(event: globalThis.MouseEvent) {
  if (hasEarlyPointerPress || isEarly(event)) drop(event);
}

function endsEarlyPointerPress(click: globalThis.MouseEvent) {
  // A click without a pointer, such as a screen reader's, has the detail 0.
  if (click.detail === 0) return false;
  const isItsClick = hasEarlyPointerPress;
  hasEarlyPointerPress = false;
  return isItsClick;
}

function dropEarlyClick(event: globalThis.MouseEvent) {
  if (endsEarlyPointerPress(event) || isEarly(event)) drop(event);
}

// A key that is held presses again and again: in the dialog it opened, and behind the one it closed.
// The message box acts on the Enter key itself, so a new Enter is dropped as early as a click is.
function dropEarlyOrHeldKey(event: globalThis.KeyboardEvent) {
  if (!['Enter', ' ', 'Escape'].includes(event.key)) return;
  if (!event.repeat) {
    if (event.key === 'Enter' && isEarly(event)) {
      // Safari reports the Enter that confirms an input method word only by its key code.
      const isTyping = event.isComposing || event.keyCode === 229;
      if (!isTyping) drop(event);
      return;
    }
    isKeyPressedSince = true;
    return;
  }
  const isInDialog = (event.target as Element).closest('.chat-dialog') !== null;
  if (isInDialog || !isKeyPressedSince) drop(event);
}

// They outlive each dialog, which may be out of the page as soon as it closes.
document.addEventListener('click', dropEarlyClick, { capture: true });
document.addEventListener('pointerdown', notePointerPress, { capture: true });
document.addEventListener('mousedown', dropEarlyMouseDown, { capture: true });
document.addEventListener('keydown', dropEarlyOrHeldKey, { capture: true });

/** The place belongs to the text that stood there. In another one, as another tab's, it is the end. */
function putCaretBack(
  field: HTMLTextAreaElement,
  before: { text: string; start: number; end: number },
) {
  const { length } = field.value;
  if (field.value === before.text) field.setSelectionRange(before.start, before.end);
  else field.setSelectionRange(length, length);
}

type ChatDialogProps = {
  open: boolean;
  label: string;
  role?: 'alertdialog';
  describedBy?: string;
  canClose?: boolean;
  // False where a press beside it would lose what was chosen in it.
  closesBeside?: boolean;
  // Where the focus goes when what had it before is gone.
  focusAfterClose?: () => HTMLElement | null;
  className: string;
  onClose(): void;
  children: ReactNode;
};

// A modal dialog about one chat. For a moment after it opens or closes no press counts, in it or
// behind it.
export function ChatDialog(props: ChatDialogProps) {
  const { open, canClose = true, closesBeside = true, onClose } = props;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const focusedBefore = useRef<Element>(null);
  // The text of a field that had the focus, and where the caret stood. Chrome forgets the place
  // behind a dialog.
  const fieldBefore = useRef<{ text: string; start: number; end: number }>(undefined);

  // Before the browser paints, so no press on what it brings or uncovers gets in first.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;

    const focused = document.activeElement;
    focusedBefore.current = focused;
    fieldBefore.current = undefined;
    if (focused instanceof HTMLTextAreaElement) {
      const { value, selectionStart, selectionEnd } = focused;
      fieldBefore.current = { text: value, start: selectionStart, end: selectionEnd };
    }
    dialog.showModal();
    ignoreEarlyPresses();
    return () => {
      dialog.close();
      ignoreEarlyPresses();
    };
  }, [open]);

  const giveFocusBack = useEffectEvent(() => {
    const before = focusedBefore.current;
    // Safari gives a pressed button no focus, and then the body had it.
    if (before instanceof HTMLElement && before !== document.body) {
      before.focus();
      // After a press in the dialog Chrome leaves the caret there, and typing would go nowhere.
      if (before instanceof HTMLTextAreaElement && fieldBefore.current)
        putCaretBack(before, fieldBefore.current);
      if (document.activeElement === before) return;
    }
    props.focusAfterClose?.()?.focus();
  });

  // Not in the layout effect: React puts the focus back into the dialog when that one has run.
  useEffect(() => {
    if (!open) return;
    return () => giveFocusBack();
  }, [open]);

  function closeByScrim(event: MouseEvent<HTMLDialogElement>) {
    const dialog = event.currentTarget;
    if (!canClose || !closesBeside || event.target !== dialog) return;
    // The scrim belongs to the dialog, and so do its border and padding, which close nothing.
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    const isBeside = event.clientX < left || event.clientX >= right;
    const isAboveOrBelow = event.clientY < top || event.clientY >= bottom;
    if (isBeside || isAboveOrBelow) onClose();
  }

  // Chrome asks with `cancel` only once and closes on the next Escape, so the key is stopped too.
  function keepOpenOnEscape(event: KeyboardEvent) {
    if (event.key === 'Escape' && !canClose) event.preventDefault();
  }

  function keepOpenOnCancel(event: SyntheticEvent) {
    if (!canClose) event.preventDefault();
  }

  // The event of an earlier close can arrive after the dialog was opened again, when it is open
  // and there is nothing to report.
  function reportClosedByBrowser() {
    if (!open || dialogRef.current?.open) return;
    ignoreEarlyPresses();
    onClose();
  }

  return (
    <dialog
      ref={dialogRef}
      className={`chat-dialog ${props.className}`}
      role={props.role}
      aria-label={props.label}
      aria-describedby={props.describedBy}
      onClick={closeByScrim}
      onKeyDown={keepOpenOnEscape}
      onCancel={keepOpenOnCancel}
      onClose={reportClosedByBrowser}
    >
      {props.children}
    </dialog>
  );
}
