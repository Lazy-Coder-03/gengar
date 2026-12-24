import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { AlertMark } from './alert-mark.tsx';
import { chatName } from './chat-name.ts';
import type { ChatSummary } from './types.ts';
import './chat-list.css';

// From this width the list is a column of the page.
const WIDE = '(min-width: 900px)';

export type ChatListView = 'chats' | 'archived';

type ChatListProps = {
  status: 'loading' | 'loaded' | 'failed';
  chats: ChatSummary[];
  archivedChats: ChatSummary[];
  view: ChatListView;
  onViewChange(view: ChatListView): void;
  refreshFailed: boolean;
  openChatId?: string;
  onOpenChat(chatId: string): void;
  onNewChat(): void;
  onRetry(): void;
};

function shownDate(createdAt: string): string {
  const created = new Date(createdAt);
  const now = new Date();
  let options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' };
  if (created.toDateString() === now.toDateString()) {
    options = { hour: 'numeric', minute: '2-digit' };
  } else if (created.getFullYear() === now.getFullYear()) {
    options = { day: 'numeric', month: 'short' };
  }
  return new Intl.DateTimeFormat(undefined, options).format(created);
}

// A quick load passes without a flash of grey blocks.
function SkeletonRows() {
  const [isSlow, setIsSlow] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setIsSlow(true), 300);
    return () => clearTimeout(timer);
  }, []);

  if (!isSlow) return null;
  return (
    <ul className="chat-list-rows" aria-hidden="true">
      {[1, 2, 3, 4, 5].map((row) => (
        <li key={row} className="chat-list-skeleton-row">
          <span className="skeleton chat-list-skeleton" />
        </li>
      ))}
    </ul>
  );
}

function LoadFailure({ onRetry }: { onRetry(): void }) {
  return (
    <div className="chat-list-failure">
      <p className="chat-list-failure-line" role="alert">
        <AlertMark />
        <span>The chat list did not load.</span>
      </p>
      <button type="button" className="quiet-button" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

type RowsProps = Pick<ChatListProps, 'chats' | 'openChatId' | 'onOpenChat'>;

function Rows({ chats, openChatId, onOpenChat }: RowsProps) {
  const newestFirst = chats.toSorted((one, other) => other.createdAt.localeCompare(one.createdAt));

  function openHere(event: MouseEvent, chatId: string) {
    // A press with a modifier key asks the browser for a new tab or window.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpenChat(chatId);
  }

  return (
    <ul className="chat-list-rows">
      {newestFirst.map((chat) => (
        <li key={chat.id}>
          <a
            className="chat-list-row"
            href={`/chats/${chat.id}`}
            aria-current={chat.id === openChatId ? 'page' : undefined}
            onClick={(event) => openHere(event, chat.id)}
          >
            <span className="chat-list-chat-name">
              <bdi>{chatName(chat)}</bdi>
            </span>
            <time className="chat-list-date" dateTime={chat.createdAt}>
              {shownDate(chat.createdAt)}
            </time>
          </a>
        </li>
      ))}
    </ul>
  );
}

type ListContentsProps = ChatListProps & { emptySentence: string };

function ListContents(props: ListContentsProps) {
  if (props.status === 'loading') return <SkeletonRows />;
  if (props.status === 'failed') return <LoadFailure onRetry={props.onRetry} />;
  return (
    <>
      {props.refreshFailed && <LoadFailure onRetry={props.onRetry} />}
      {props.chats.length === 0 ? (
        <p className="chat-list-empty">{props.emptySentence}</p>
      ) : (
        <Rows chats={props.chats} openChatId={props.openChatId} onOpenChat={props.onOpenChat} />
      )}
    </>
  );
}

function mainEmptySentence(archivedChats: ChatSummary[]): string {
  if (archivedChats.length === 0) return 'No chats yet. Your first message starts one.';
  return 'No chats here. Your archived chats are under Archived, below.';
}

// A held Enter clicks again and again, and the focus lands on the button that leads back.
function ignoreHeldEnter(event: KeyboardEvent) {
  if (event.key === 'Enter' && event.repeat) event.preventDefault();
}

export function ChatList(props: ChatListProps) {
  const newChatRef = useRef<HTMLButtonElement>(null);
  const archivedRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);

  function retry() {
    // "Try again" leaves the page while the list loads, and would take the focus with it.
    const stays = props.view === 'archived' ? backRef : newChatRef;
    stays.current?.focus();
    props.onRetry();
  }

  // The pressed button leaves with its view, so the other view is drawn first and takes the focus.
  function showArchived() {
    flushSync(() => props.onViewChange('archived'));
    backRef.current?.focus();
  }

  function showChats() {
    flushSync(() => props.onViewChange('chats'));
    archivedRef.current?.focus();
  }

  if (props.view === 'archived') {
    return (
      <nav className="chat-list" aria-label="Chats">
        <button
          ref={backRef}
          type="button"
          className="chat-list-back"
          onClick={showChats}
          onKeyDown={ignoreHeldEnter}
        >
          Back
        </button>
        <h2 className="chat-list-heading">Archived</h2>
        {/* A key for each view, or the next one opens scrolled as this one was left. */}
        <ListContents
          key="archived"
          {...props}
          chats={props.archivedChats}
          emptySentence="No archived chats. Archive one from its menu to take it out of the list."
          onRetry={retry}
        />
      </nav>
    );
  }

  return (
    <nav className="chat-list" aria-label="Chats">
      <p className="chat-list-name">Gengar</p>
      <button ref={newChatRef} type="button" className="chat-list-new" onClick={props.onNewChat}>
        New chat
      </button>
      <ListContents
        key="chats"
        {...props}
        emptySentence={mainEmptySentence(props.archivedChats)}
        onRetry={retry}
      />
      <div className="chat-list-foot">
        <button
          ref={archivedRef}
          type="button"
          className="chat-list-archived"
          onClick={showArchived}
          onKeyDown={ignoreHeldEnter}
        >
          Archived
        </button>
      </div>
    </nav>
  );
}

// New chat, or Back where the column shows the Archived view.
function focusColumnTop() {
  const selector = '.chat-list-new, .chat-list-back';
  const buttons = Array.from(document.querySelectorAll<HTMLElement>(selector));
  buttons.find((button) => !button.closest('dialog'))?.focus();
}

type ChatListDrawerProps = {
  open: boolean;
  onClose(): void;
  children: ReactNode;
};

export function ChatListDrawer({ open, onClose, children }: ChatListDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;

    const before = document.activeElement;
    dialog.showModal();
    dialog.querySelector<HTMLElement>('.chat-list-new')?.focus();
    return () => {
      dialog.close();
      // A wide window hides the glyph that opened the drawer, and a hidden button takes no focus.
      if (window.matchMedia(WIDE).matches) {
        focusColumnTop();
        return;
      }
      if (before instanceof HTMLElement) before.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;

    // A dialog would block the page beside the column.
    const wide = window.matchMedia(WIDE);
    const closeWhenWide = (event: MediaQueryListEvent) => {
      if (event.matches) onClose();
    };
    wide.addEventListener('change', closeWhenWide);
    return () => wide.removeEventListener('change', closeWhenWide);
  }, [open, onClose]);

  function closeAfterPress(event: MouseEvent<HTMLDialogElement>) {
    const pressed = event.target as Element;
    // The contents fill the dialog, so a press on the dialog itself is a press on the scrim.
    const isScrim = pressed === event.currentTarget;
    if (isScrim || pressed.closest('.chat-list-row, .chat-list-new')) onClose();
  }

  // Escape closes the dialog without asking. The event of an earlier close can arrive after the
  // drawer was opened again, when the dialog is open and there is nothing to report.
  function reportClosedByBrowser() {
    if (open && !dialogRef.current?.open) onClose();
  }

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard closes the dialog with Escape
    <dialog
      ref={dialogRef}
      className="chat-list-drawer"
      aria-label="Chat list"
      onClick={closeAfterPress}
      onClose={reportClosedByBrowser}
    >
      <div className="chat-list-drawer-contents">{children}</div>
    </dialog>
  );
}
