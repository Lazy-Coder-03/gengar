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

const IGNORE_CLICKS_MILLISECONDS = 400;

// When a dialog last opened or closed.
let changedAt = Number.NEGATIVE_INFINITY;
// Whether the key that is down went down after that.
let isKeyPressedSince = true;

function ignoreEarlyPresses() {
  changedAt = performance.now();
  isKeyPressedSince = false;
}

function drop(event: Event) {
  event.preventDefault();
  event.stopPropagation();
}

// The second tap of a double tap falls on what the first one brought or uncovered.
function dropEarlyClick(event: Event) {
  const sinceChange = performance.now() - changedAt;
  // Below 0 only where a test has set the clock back.
  if (sinceChange >= 0 && sinceChange < IGNORE_CLICKS_MILLISECONDS) drop(event);
}

// A key that is held presses again and again: in the dialog it opened, and behind the one it closed.
function dropHeldKey(event: globalThis.KeyboardEvent) {
  if (!['Enter', ' ', 'Escape'].includes(event.key)) return;
  if (!event.repeat) {
    isKeyPressedSince = true;
    return;
  }
  const isInDialog = (event.target as Element).closest('.chat-dialog') !== null;
  if (isInDialog || !isKeyPressedSince) drop(event);
}

// They outlive each dialog, which may be out of the page as soon as it closes.
document.addEventListener('click', dropEarlyClick, { capture: true });
document.addEventListener('keydown', dropHeldKey, { capture: true });

type ChatDialogProps = {
  open: boolean;
  label: string;
  role?: 'alertdialog';
  describedBy?: string;
  canClose?: boolean;
  // Where the focus goes when what had it before is gone.
  focusAfterClose?: () => HTMLElement | null;
  className: string;
  onClose(): void;
  children: ReactNode;
};

// A modal dialog about one chat. For a moment after it opens or closes no press counts, in it or
// behind it.
export function ChatDialog(props: ChatDialogProps) {
  const { open, canClose = true, onClose } = props;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const focusedBefore = useRef<Element>(null);

  // Before the browser paints, so no press on what it brings or uncovers gets in first.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;

    focusedBefore.current = document.activeElement;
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
    if (!canClose || event.target !== dialog) return;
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
