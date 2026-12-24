import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { AlertMark } from './alert-mark.tsx';
import { endOfMove, failureSentence } from './archived-notice.ts';
import { ChatMenuButton } from './chat-menu.tsx';
import { chatName } from './chat-name.ts';
import type { Act, Move } from './loaded-chats.ts';
import type { ChatSummary, Failure } from './types.ts';
import './chat-list.css';

// From this width the list is a column of the page.
const WIDE = '(min-width: 900px)';

// For this long after Undo has appeared a press on it does nothing: it takes the place of the menu
// button, and a tap meant for that one must not take the archive back.
const IGNORE_UNDO_MILLISECONDS = 400;

const NOT_DONE = { archive: 'Not archived', 'put-back': 'Not put back' };
const DONE = { archive: 'Archived', 'put-back': 'Put back' };
const DELETED = 'This chat was already deleted.';

export type ChatListView = 'chats' | 'archived';

type ChatListProps = {
  status: 'loading' | 'loaded' | 'failed';
  chats: ChatSummary[];
  archivedChats: ChatSummary[];
  view: ChatListView;
  onViewChange(view: ChatListView): void;
  refreshFailed: boolean;
  openChatId?: string;
  moves: Record<string, Move>;
  // The chats whose latest press was outside the list.
  pressedOutside: ReadonlyMap<string, unknown>;
  // While the page loads anew for a login, no failure is told.
  isReloading: boolean;
  // Names the row button whose menu is open.
  menuOpener?: string;
  onMove(chatId: string, act: Act): void;
  onOpenMenu(chat: ChatSummary, opener: string, move: (chatId: string, act: Act) => void): void;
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

// A held Enter clicks again and again, and the focus lands on the button that leads back.
function ignoreHeldEnter(event: KeyboardEvent) {
  if (event.key === 'Enter' && event.repeat) event.preventDefault();
}

/**
 * A row swaps what it holds as its chat moves. Where the swapped part had the focus, what takes its
 * place gets it, with the ring only when the old one showed it.
 */
function useKeptFocus() {
  const rowRef = useRef<HTMLDivElement>(null);
  const lostRef = useRef<{ place: string; showedRing: boolean }>(null);

  // React runs what this returns while the part is still in the page.
  const notePart = useCallback((part: HTMLElement | null) => {
    if (!part) return;
    return () => {
      const focused = document.activeElement;
      if (!focused || !part.contains(focused)) return;
      const showedRing = focused.matches(':focus-visible');
      lostRef.current = { place: part.dataset.place ?? '', showedRing };
    };
  }, []);

  useLayoutEffect(() => {
    const lost = lostRef.current;
    const row = rowRef.current;
    lostRef.current = null;
    // A removed control leaves the focus on the body. React's development mode also runs the note
    // for a part that stays, and then the owner may have the focus elsewhere by now.
    if (!lost || !row || document.activeElement !== document.body) return;
    const successor = row.querySelector<HTMLElement>(
      `[data-place="${lost.place}"] :is(a, button, [tabindex])`,
    );
    // A chat that is gone leaves nothing in its row.
    const target = successor ?? row.closest('nav')?.querySelector<HTMLElement>('.chat-list-new');
    target?.focus({ focusVisible: lost.showedRing });
  });

  return { rowRef, notePart };
}

type UndoButtonProps = {
  isAsked: boolean;
  describedBy: string;
  onUndo(): void;
};

function UndoButton({ isAsked, describedBy, onUndo }: UndoButtonProps) {
  const [shownAt] = useState(() => performance.now());

  function undo() {
    if (isAsked || performance.now() - shownAt < IGNORE_UNDO_MILLISECONDS) return;
    onUndo();
  }

  return (
    <button
      type="button"
      className="quiet-button chat-list-undo"
      aria-disabled={isAsked || undefined}
      aria-describedby={describedBy}
      onClick={undo}
    >
      {isAsked ? (
        <span className="chat-list-swap">
          <span className="chat-list-before-wait" aria-hidden="true">
            Undo
          </span>
          <span className="chat-list-after-wait">Putting back</span>
        </span>
      ) : (
        'Undo'
      )}
    </button>
  );
}

type RowFailureProps = { sentence: string; onRetry?: (button: HTMLElement) => void };

// Not an alert: the line of the list that was pressed in says it, or else the open chat's notice.
function RowFailure({ sentence, onRetry }: RowFailureProps) {
  return (
    <div className="chat-list-failure chat-list-row-failure">
      <p className="chat-list-failure-line">
        <AlertMark />
        <span>{sentence}</span>
      </p>
      {onRetry && (
        <button
          type="button"
          className="quiet-button"
          onClick={(event) => onRetry(event.currentTarget)}
          onKeyDown={ignoreHeldEnter}
        >
          Try again
        </button>
      )}
    </div>
  );
}

type RowProps = {
  chat: ChatSummary;
  isOpen: boolean;
  move?: Move;
  isReloading: boolean;
  hasMenu: boolean;
  isMenuOpen: boolean;
  onOpenChat(chatId: string): void;
  onOpenMenu(): void;
  onMove(chatId: string, act: Act): void;
};

function Row(props: RowProps) {
  const { chat, move, isReloading, hasMenu } = props;
  const sentenceId = useId();
  const { rowRef, notePart } = useKeptFocus();

  const isGone = move?.step === 'gone';
  // A page about to load anew does not say that the move failed.
  const isAsked = move?.step === 'asking' || (move?.step === 'failed' && isReloading);
  // In the main list: archived from here, or on its way back.
  const isMoved = move?.act === 'put-back' || (move?.act === 'archive' && move.step === 'done');
  const failure = move?.step === 'failed' && !isReloading ? move.failure : undefined;

  // ChatMenuButton has no property for it, and `disabled` would take the focus from the button.
  useLayoutEffect(() => {
    const button = rowRef.current?.querySelector('.chat-menu-button');
    if (isAsked) button?.setAttribute('aria-disabled', 'true');
    else button?.removeAttribute('aria-disabled');
  });

  function openHere(event: MouseEvent) {
    // While the chat is being moved, a press opens nothing and leaves the drawer as it is.
    if (isAsked) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    // A press with a modifier key asks the browser for a new tab or window.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    props.onOpenChat(chat.id);
  }

  function openMenu() {
    if (!isAsked) props.onOpenMenu();
  }

  function retry(button: HTMLElement, act: Act) {
    // Try again leaves with the failure, and would take the focus with it.
    if (document.activeElement === button) {
      const successor = rowRef.current?.querySelector<HTMLElement>('[data-place="end"] button');
      successor?.focus({ focusVisible: button.matches(':focus-visible') });
    }
    props.onMove(chat.id, act);
  }

  function row() {
    if (isGone) return <p className="chat-list-gone">{DELETED}</p>;
    const part = isMoved ? 'moved' : 'listed';
    return (
      <>
        <div key={`start ${part}`} className="chat-list-start" data-place="start" ref={notePart}>
          {isMoved ? movedWords() : link()}
        </div>
        {hasMenu && (
          // biome-ignore lint/a11y/noStaticElementInteractions: it only stops a held Enter
          <div
            key={`end ${part}`}
            className={isMoved ? 'chat-list-end chat-list-end-undo' : 'chat-list-end'}
            data-place="end"
            ref={notePart}
            onKeyDown={ignoreHeldEnter}
          >
            {isMoved ? undoButton() : menuButton()}
          </div>
        )}
      </>
    );
  }

  function movedWords() {
    return (
      <span className="chat-list-moved" id={sentenceId} tabIndex={-1}>
        <span className="chat-list-moved-word">Archived:</span>
        <bdi>{chatName(chat)}</bdi>
      </span>
    );
  }

  function link() {
    return (
      <a
        className="chat-list-row"
        href={`/chats/${chat.id}`}
        aria-current={props.isOpen ? 'page' : undefined}
        aria-disabled={isAsked || undefined}
        onClick={openHere}
      >
        <span className="chat-list-row-text">
          <span className="chat-list-chat-name">
            <bdi>{chatName(chat)}</bdi>
          </span>
          {isAsked ? archivingInPlaceOfDate() : date()}
        </span>
      </a>
    );
  }

  function date() {
    return (
      <time className="chat-list-date" dateTime={chat.createdAt}>
        {shownDate(chat.createdAt)}
      </time>
    );
  }

  function archivingInPlaceOfDate() {
    return (
      <span className="chat-list-date chat-list-swap">
        <time className="chat-list-before-wait" dateTime={chat.createdAt} aria-hidden="true">
          {shownDate(chat.createdAt)}
        </time>
        <span className="chat-list-after-wait">Archiving</span>
      </span>
    );
  }

  function menuButton() {
    return (
      <ChatMenuButton
        label={`Menu for ${chatName(chat)}`}
        isOpen={props.isMenuOpen}
        onOpen={openMenu}
      />
    );
  }

  function undoButton() {
    return (
      <UndoButton
        isAsked={isAsked}
        describedBy={sentenceId}
        onUndo={() => props.onMove(chat.id, 'put-back')}
      />
    );
  }

  return (
    <li className="chat-list-item" data-open={(props.isOpen && !isMoved && !isGone) || undefined}>
      <div className="chat-list-line" ref={rowRef}>
        {row()}
      </div>
      {move && failure && (
        <RowFailure
          sentence={failureSentence(NOT_DONE[move.act], failure)}
          onRetry={failure.kind === 'login-ended' ? undefined : (button) => retry(button, move.act)}
        />
      )}
    </li>
  );
}

type RowsProps = Pick<
  ChatListProps,
  'chats' | 'openChatId' | 'onOpenChat' | 'isReloading' | 'menuOpener'
> & {
  // The rows of the Archived view have no menu, and so show no move.
  menus?: { listId: string; moves: Record<string, Move> } & Pick<
    ChatListProps,
    'onMove' | 'onOpenMenu'
  >;
};

function Rows({ chats, openChatId, menuOpener, menus, ...props }: RowsProps) {
  const newestFirst = chats.toSorted((one, other) => other.createdAt.localeCompare(one.createdAt));

  return (
    <ul className="chat-list-rows">
      {newestFirst.map((chat) => {
        const opener = `${menus?.listId} ${chat.id}`;
        return (
          <Row
            key={chat.id}
            chat={chat}
            isOpen={chat.id === openChatId}
            move={menus?.moves[chat.id]}
            isReloading={props.isReloading}
            hasMenu={menus !== undefined}
            isMenuOpen={menuOpener === opener}
            onOpenChat={props.onOpenChat}
            onOpenMenu={() => menus?.onOpenMenu(chat, opener, menus.onMove)}
            onMove={(chatId, act) => menus?.onMove(chatId, act)}
          />
        );
      })}
    </ul>
  );
}

type ListContentsProps = ChatListProps & Pick<RowsProps, 'menus'> & { emptySentence: string };

function ListContents(props: ListContentsProps) {
  if (props.status === 'loading') return <SkeletonRows />;
  if (props.status === 'failed') return <LoadFailure onRetry={props.onRetry} />;
  return (
    <>
      {props.refreshFailed && <LoadFailure onRetry={props.onRetry} />}
      {props.chats.length === 0 ? (
        <p className="chat-list-empty">{props.emptySentence}</p>
      ) : (
        <Rows
          chats={props.chats}
          openChatId={props.openChatId}
          onOpenChat={props.onOpenChat}
          isReloading={props.isReloading}
          menuOpener={props.menuOpener}
          menus={props.menus}
        />
      )}
    </>
  );
}

function mainEmptySentence(archivedChats: ChatSummary[]): string {
  if (archivedChats.length === 0) return 'No chats yet. Your first message starts one.';
  return 'No chats here. Your archived chats are under Archived, below.';
}

type OwnPress = { act: Act; saidFailure?: Failure };

/**
 * The status line of one list. It tells how the presses made in this list ended, and no other: the
 * column and the drawer are two lists on one page.
 */
function useSpokenEnds(props: ChatListProps) {
  const { chats, archivedChats, moves, pressedOutside, isReloading } = props;
  // By chat id.
  const pressedHereRef = useRef(new Map<string, OwnPress>());
  // A count, so that the same word said twice is heard twice.
  const [said, setSaid] = useState({ words: '', count: 0 });
  const say = useCallback((words: string) => {
    setSaid((before) => ({ words, count: before.count + 1 }));
  }, []);

  useEffect(() => {
    const everyChat = [...chats, ...archivedChats];
    for (const [chatId, pressed] of pressedHereRef.current) {
      const move = moves[chatId];
      if (pressedOutside.has(chatId)) {
        pressedHereRef.current.delete(chatId);
        continue;
      }
      if (move?.step === 'failed') {
        if (isReloading || pressed.saidFailure === move.failure || !move.failure) continue;
        pressed.saidFailure = move.failure;
        say(failureSentence(NOT_DONE[pressed.act], move.failure));
        continue;
      }
      const chat = everyChat.find(({ id }) => id === chatId);
      const end = endOfMove(pressed.act, chat, move, false);
      if (!end) continue;
      pressedHereRef.current.delete(chatId);
      if (end === 'done') say(DONE[pressed.act]);
      if (end === 'gone') say(DELETED);
    }
  }, [chats, archivedChats, moves, pressedOutside, isReloading, say]);

  function move(chatId: string, act: Act) {
    pressedHereRef.current.set(chatId, { act });
    say('');
    props.onMove(chatId, act);
  }

  return { said, say, move };
}

export function ChatList(props: ChatListProps) {
  const newChatRef = useRef<HTMLButtonElement>(null);
  const archivedRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const { said, say, move } = useSpokenEnds(props);

  function openMenu(chat: ChatSummary, opener: string) {
    // What was said before would be read out again as the menu closes.
    say('');
    props.onOpenMenu(chat, opener, move);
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
        menus={{ listId, moves: props.moves, onMove: move, onOpenMenu: openMenu }}
        emptySentence={mainEmptySentence(props.archivedChats)}
        onRetry={retry}
      />
      {/* A page behind an open menu is not heard, so the words wait until it has closed. */}
      <p className="visually-hidden" role="status">
        {props.menuOpener === undefined && <span key={said.count}>{said.words}</span>}
      </p>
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
