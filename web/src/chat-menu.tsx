import { type MouseEvent, useEffect, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { ChatDialog } from './chat-dialog.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import './chat-menu.css';

type ChatMenuButtonProps = {
  label: string;
  isOpen: boolean;
  // Said and not `disabled`, which would take the focus from the button.
  isDisabled?: boolean;
  onOpen(): void;
};

export function ChatMenuButton({ label, isOpen, isDisabled, onOpen }: ChatMenuButtonProps) {
  function open(event: MouseEvent<HTMLButtonElement>) {
    // Safari gives a pressed button no focus, and the menu gives it back to what had it.
    event.currentTarget.focus();
    if (!isDisabled) onOpen();
  }

  return (
    <button
      type="button"
      className="chat-menu-button"
      aria-label={label}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      aria-disabled={isDisabled || undefined}
      onClick={open}
    >
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="currentColor">
        <circle cx="4" cy="10" r="1.75" />
        <circle cx="10" cy="10" r="1.75" />
        <circle cx="16" cy="10" r="1.75" />
      </svg>
    </button>
  );
}

// Behind an open drawer the message list takes no focus.
export function focusTargetWithoutButton() {
  const inDrawer = '.chat-list-drawer[open] :is(.chat-list-new, .chat-list-back)';
  return (
    document.querySelector<HTMLElement>(inDrawer) ??
    document.querySelector<HTMLElement>('.message-list')
  );
}

type ChatMenuProps = {
  // Kept apart from `chat`, so that the menu still shows it while it leaves.
  open: boolean;
  chat: { id: string; name: string; isArchived: boolean };
  onArchive(): void;
  onPutBack(): void;
  onDelete(): void;
  onClose(): void;
};

export function ChatMenu(props: ChatMenuProps) {
  const { open, chat, onArchive, onPutBack, onDelete, onClose } = props;
  const actRef = useRef<HTMLButtonElement>(null);

  // The browser starts at Close. This runs after the dialog was shown.
  useEffect(() => {
    if (open) actRef.current?.focus();
  }, [open]);

  // A name that comes while the menu is open can move the acts under it.
  const shownBefore = useRef({ open: false, name: '' });
  const nameCameAt = useRef(Number.NEGATIVE_INFINITY);
  useLayoutEffect(() => {
    const before = shownBefore.current;
    if (before.open && open && before.name !== chat.name) nameCameAt.current = performance.now();
    shownBefore.current = { open, name: chat.name };
  }, [open, chat.name]);

  function pressAct() {
    if (isPressTooSoonAfter(nameCameAt.current)) return;
    onClose();
    if (chat.isArchived) onPutBack();
    else onArchive();
  }

  function pressDelete() {
    if (isPressTooSoonAfter(nameCameAt.current)) return;
    // The focus is back on the menu's button before a question opens, which gives it back there.
    flushSync(onClose);
    onDelete();
  }

  return (
    <ChatDialog
      open={open}
      label={chat.name}
      className="chat-menu"
      focusAfterClose={focusTargetWithoutButton}
      onClose={onClose}
    >
      <div className="chat-menu-head">
        <p className="chat-menu-name">
          <bdi>{chat.name}</bdi>
        </p>
        <button type="button" className="chat-menu-close" onClick={onClose}>
          Close
        </button>
      </div>
      <button ref={actRef} type="button" className="chat-menu-act" onClick={pressAct}>
        {chat.isArchived ? 'Put back' : 'Archive'}
      </button>
      <hr className="chat-menu-line" />
      <button type="button" className="chat-menu-act" onClick={pressDelete}>
        Delete
      </button>
    </ChatDialog>
  );
}
