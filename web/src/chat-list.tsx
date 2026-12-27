import { type MouseEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { AlertMark } from './alert-mark.tsx';
import { DELETED_HERE } from './archived-notice.ts';
import { focusAfterDeletedRow, ignoreHeldEnter, Rows, type RowsProps } from './chat-list-rows.tsx';
import { useListStatusLine } from './chat-list-voice.ts';
import type { Act, ChatListView, Move } from './loaded-chats.ts';
import type { ChatSummary } from './types.ts';
import './chat-list.css';

// From this width the list is a column of the page.
const WIDE = '(min-width: 900px)';

// What the list that a menu was opened in does for it.
export type RowMenuActs = {
  moveChat(chatId: string, act: Act): void;
  // Says that the row's chat was deleted, and moves the focus on from the row.
  tellDeleted(showedRing: boolean): void;
};

export type ChatListProps = {
  status: 'loading' | 'loaded' | 'failed';
  chats: ChatSummary[];
  archivedChats: ChatSummary[];
  view: ChatListView;
  onViewChange(view: ChatListView): void;
  refreshFailed: boolean;
  openChatId?: string;
  moves: Record<string, Move>;
  // The chats whose move the page tells the end of, so this list stays silent for them.
  spokenByPage: ReadonlyMap<string, unknown>;
  // While the page loads anew for a login, no failure is told.
  isReloading: boolean;
  // Names the row button whose menu is open.
  menuOpener?: string;
  onMove(chatId: string, act: Act): void;
  onOpenMenu(chat: ChatSummary, opener: string, acts: RowMenuActs): void;
  onOpenChat(chatId: string): void;
  onNewChat(): void;
  onRetry(): void;
};

// A quick load passes without a flash of grey blocks.
export function SkeletonRows() {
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

type LoadFailureProps = { sentence: string; onRetry(): void };

export function LoadFailure({ sentence, onRetry }: LoadFailureProps) {
  return (
    <div className="chat-list-failure">
      <p className="chat-list-failure-line" role="alert">
        <AlertMark />
        <span>{sentence}</span>
      </p>
      <button type="button" className="quiet-button" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

type ListContentsProps = ChatListProps & Pick<RowsProps, 'rowMenus' | 'emptySentence'>;

function ListContents(props: ListContentsProps) {
  const loadFailure = (
    <LoadFailure sentence="The chat list did not load." onRetry={props.onRetry} />
  );
  if (props.status === 'loading') return <SkeletonRows />;
  if (props.status === 'failed') return loadFailure;
  return (
    <>
      {props.refreshFailed && loadFailure}
      <Rows
        chats={props.chats}
        openChatId={props.openChatId}
        onOpenChat={props.onOpenChat}
        isReloading={props.isReloading}
        menuOpener={props.menuOpener}
        rowMenus={props.rowMenus}
        emptySentence={props.emptySentence}
      />
    </>
  );
}

function mainEmptySentence(archivedChats: ChatSummary[]): string {
  if (archivedChats.length === 0) return 'No chats yet. Your first message starts one.';
  return 'No chats here. Your archived chats are under Archived, below.';
}

export function ChatList(props: ChatListProps) {
  const newChatRef = useRef<HTMLButtonElement>(null);
  const archivedRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLElement>(null);
  const listId = useId();
  const { said, say, moveChat } = useListStatusLine(props);

  function openMenu(chat: ChatSummary, opener: string) {
    // What was said before would be read out again as the menu closes.
    say('');
    props.onOpenMenu(chat, opener, {
      moveChat,
      tellDeleted(showedRing) {
        say(DELETED_HERE);
        if (listRef.current) focusAfterDeletedRow(listRef.current, chat, showedRing);
      },
    });
  }

  function retry() {
    // "Try again" leaves the page while the list loads, and would take the focus with it.
    const stays = props.view === 'archived' ? backRef : newChatRef;
    stays.current?.focus();
    props.onRetry();
  }

  // The pressed button leaves with its view, so the other view is drawn first and takes the focus.
  function showArchived() {
    say('');
    flushSync(() => props.onViewChange('archived'));
    backRef.current?.focus();
  }

  function showChats() {
    say('');
    flushSync(() => props.onViewChange('chats'));
    archivedRef.current?.focus();
  }

  const sharedRowMenus = { listId, moves: props.moves, onMove: moveChat, onOpenMenu: openMenu };
  // A page behind an open menu is not heard, so the words wait until it has closed.
  const statusLine = (
    <p className="visually-hidden" role="status">
      {props.menuOpener === undefined && <span key={said.count}>{said.words}</span>}
    </p>
  );

  if (props.view === 'archived') {
    return (
      <nav ref={listRef} className="chat-list" aria-label="Chats">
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
          rowMenus={{ ...sharedRowMenus, menuAct: 'put-back' }}
          emptySentence="No archived chats. Archive one from its menu to take it out of the list."
          onRetry={retry}
        />
        {statusLine}
      </nav>
    );
  }

  return (
    <nav ref={listRef} className="chat-list" aria-label="Chats">
      <p className="chat-list-name">Gengar</p>
      <button ref={newChatRef} type="button" className="chat-list-new" onClick={props.onNewChat}>
        New chat
      </button>
      <ListContents
        key="chats"
        {...props}
        rowMenus={{ ...sharedRowMenus, menuAct: 'archive' }}
        emptySentence={mainEmptySentence(props.archivedChats)}
        onRetry={retry}
      />
      {statusLine}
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
