import {
  type MouseEvent,
  memo,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
} from 'react';
import { flushSync } from 'react-dom';
import { AlertMark } from './alert-mark.tsx';
import { AlwaysAllowedCommands } from './always-allowed-commands.tsx';
import {
  focusAfterDeletedRow,
  ignoreHeldEnter,
  LoadFailure,
  Rows,
  type RowsProps,
  SkeletonRows,
} from './chat-list-rows.tsx';
import { useListStatusLine } from './chat-list-voice.ts';
import type { Act, ChatListView, Move } from './loaded-chats.ts';
import type { ChatSummary } from './types.ts';
import type { AlwaysAllowedList } from './use-always-allowed-commands.ts';
import './chat-list.css';

// From this width the list is a column of the page.
const WIDE = '(min-width: 56.25em)';
// A press on one of these shows something else beside the list.
const LEAVES_LIST = '.chat-list-row, .chat-list-new, .chat-list-page-link';

// What the list that a menu was opened in does for it.
export type RowMenuActs = {
  moveChat(chatId: string, act: Act): void;
  // Says the words about the deleted chat of the row, and moves the focus on from the row.
  tellDeleted(words: string, showedRing: boolean): void;
};

export type ChatListProps = {
  status: 'loading' | 'loaded' | 'failed';
  chats: ChatSummary[];
  archivedChats: ChatSummary[];
  view: ChatListView;
  onViewChange(view: ChatListView): void;
  alwaysAllowedCommands: AlwaysAllowedList;
  refreshFailed: boolean;
  // Why the owner should look after the backups.
  lateBackup?: string;
  openChatId?: string;
  // The page shows all memories or one of them.
  isAtMemories: boolean;
  // The same for the reminders, all loops, one loop or one of its runs.
  isAtRemindersOrLoops: boolean;
  // What a press on the row of the first meeting does. Missing until the server has said it.
  meetingWords?: string;
  isMeetingStarting: boolean;
  hasMeetingFailed: boolean;
  onOpenMeeting(): void;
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
  onOpenMemories(): void;
  onOpenReminders(): void;
  onNewChat(): void;
  onRetry(): void;
};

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

/** How far under the top of all that the panel scrolls its foot begins. */
function footPlaceIn(list: HTMLElement): number {
  const foot = list.querySelector('.chat-list-foot');
  return list.scrollTop + (foot?.getBoundingClientRect().top ?? 0);
}

/** Drawn only when what it is given changes: not with each piece of a reply or each letter typed. */
export const ChatList = memo(function ChatList(props: ChatListProps) {
  const newChatRef = useRef<HTMLButtonElement>(null);
  const archivedRef = useRef<HTMLButtonElement>(null);
  const alwaysAllowedRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLElement>(null);
  const footAtPress = useRef<number>(undefined);
  const isMeetingFailureShown = props.hasMeetingFailed && !props.isReloading;
  const listId = useId();
  const { said, say, moveChat } = useListStatusLine(props);

  function openMenu(chat: ChatSummary, opener: string) {
    // What was said before would be read out again as the menu closes.
    say('');
    props.onOpenMenu(chat, opener, {
      moveChat,
      tellDeleted(words, showedRing) {
        say(words);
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
  function showView(view: ChatListView) {
    say('');
    flushSync(() => props.onViewChange(view));
    backRef.current?.focus();
  }

  function showChats() {
    const opener = props.view === 'archived' ? archivedRef : alwaysAllowedRef;
    say('');
    flushSync(() => props.onViewChange('chats'));
    opener.current?.focus();
  }

  function openHere(event: MouseEvent, onOpen: () => void) {
    // A press with a modifier key asks the browser for a new tab or window.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpen();
  }

  function openMeeting() {
    if (props.isMeetingStarting) return;
    if (listRef.current) footAtPress.current = footPlaceIn(listRef.current);
    props.onOpenMeeting();
  }

  // On a low page the sentence pushes the foot down, and the next try would press the row above.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || !isMeetingFailureShown || footAtPress.current === undefined) return;
    list.scrollTop += footPlaceIn(list) - footAtPress.current;
  }, [isMeetingFailureShown]);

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

  if (props.view === 'always-allowed') {
    return (
      <AlwaysAllowedCommands
        list={props.alwaysAllowedCommands}
        isReloading={props.isReloading}
        backRef={backRef}
        onBack={showChats}
      >
        {/* A move asked for in the main list can end while this view is open. */}
        {statusLine}
      </AlwaysAllowedCommands>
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
      {props.lateBackup && (
        <p className="chat-list-failure-line chat-list-late-backup">
          <AlertMark />
          <span>{props.lateBackup}</span>
        </p>
      )}
      {/* Unseen while the next try is on its way, it keeps its room, so that the foot stands still.
          The key makes a new one, as a screen reader reads out an alert when it comes. */}
      {isMeetingFailureShown && (
        <p
          key={props.isMeetingStarting ? 'waiting' : 'told'}
          className="chat-list-failure-line chat-list-meeting-failure"
          role={props.isMeetingStarting ? undefined : 'alert'}
          data-waiting={props.isMeetingStarting || undefined}
        >
          <AlertMark />
          <span>The meeting did not open. Try again.</span>
        </p>
      )}
      <div className="chat-list-foot">
        <a
          className="chat-list-foot-row chat-list-page-link"
          href="/reminders"
          aria-current={props.isAtRemindersOrLoops ? 'page' : undefined}
          onClick={(event) => openHere(event, props.onOpenReminders)}
        >
          Reminders and loops
        </a>
        <a
          className="chat-list-foot-row chat-list-page-link"
          href="/memories"
          aria-current={props.isAtMemories ? 'page' : undefined}
          onClick={(event) => openHere(event, props.onOpenMemories)}
        >
          Memories
        </a>
        {/* It keeps its room while it is empty, so that nothing in the foot moves. */}
        <div className="chat-list-meeting">
          {props.meetingWords && (
            <button
              type="button"
              className="chat-list-foot-row"
              aria-disabled={props.isMeetingStarting}
              onClick={openMeeting}
              onKeyDown={ignoreHeldEnter}
            >
              {props.meetingWords}
            </button>
          )}
        </div>
        <button
          ref={archivedRef}
          type="button"
          className="chat-list-foot-row"
          onClick={() => showView('archived')}
          onKeyDown={ignoreHeldEnter}
        >
          Archived
        </button>
        <button
          ref={alwaysAllowedRef}
          type="button"
          className="chat-list-foot-row"
          onClick={() => showView('always-allowed')}
          onKeyDown={ignoreHeldEnter}
        >
          Always allowed commands
        </button>
      </div>
    </nav>
  );
});

// New chat, or Back where the column shows another view.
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
    if (isScrim || pressed.closest(LEAVES_LIST)) onClose();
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
