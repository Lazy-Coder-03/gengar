import { type MouseEvent, useEffect, useRef } from 'react';
import { ChatDialog } from './chat-dialog.tsx';
import './chat-menu.css';

type ChatMenuButtonProps = {
  label: string;
  isOpen: boolean;
  onOpen(): void;
};

export function ChatMenuButton({ label, isOpen, onOpen }: ChatMenuButtonProps) {
  function open(event: MouseEvent<HTMLButtonElement>) {
    // Safari gives a pressed button no focus, and the menu gives it back to what had it.
    event.currentTarget.focus();
    onOpen();
  }

  return (
    <button
      type="button"
      className="chat-menu-button"
      aria-label={label}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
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

type ChatMenuProps = {
  // Kept apart from `chat`, so that the menu still shows it while it leaves.
  open: boolean;
  chat: { id: string; name: string; isArchived: boolean };
  onArchive(): void;
  onPutBack(): void;
  onClose(): void;
};

export function ChatMenu({ open, chat, onArchive, onPutBack, onClose }: ChatMenuProps) {
  const actRef = useRef<HTMLButtonElement>(null);

  // The browser starts at Close. This runs after the dialog was shown.
  useEffect(() => {
    if (open) actRef.current?.focus();
  }, [open]);

  function pressAct() {
    onClose();
    if (chat.isArchived) onPutBack();
    else onArchive();
  }

  return (
    <ChatDialog
      open={open}
      label={chat.name}
      className="chat-menu"
      focusAfterClose={() => document.querySelector<HTMLElement>('.message-list')}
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
    </ChatDialog>
  );
}
