import {
  type KeyboardEvent,
  type MouseEvent,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AlertMark } from './alert-mark.tsx';
import { failureSentence } from './archived-notice.ts';
import type { ChatListProps } from './chat-list.tsx';
import { DELETED, NOT_DONE } from './chat-list-voice.ts';
import { ChatMenuButton } from './chat-menu.tsx';
import { chatName } from './chat-name.ts';
import type { Act, Move } from './loaded-chats.ts';
import type { ChatSummary } from './types.ts';

// For this long after Undo has appeared a press on it does nothing: it takes the place of the menu
// button, and a tap meant for that one must not take the archive back.
const IGNORE_UNDO_MILLISECONDS = 400;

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

// A held Enter clicks again and again, and the focus lands on the button that leads back.
export function ignoreHeldEnter(event: KeyboardEvent) {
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

export type RowsProps = Pick<
  ChatListProps,
  'chats' | 'openChatId' | 'onOpenChat' | 'isReloading' | 'menuOpener'
> & {
  // The rows of the Archived view have no menu, and so show no move.
  menus?: { listId: string; moves: Record<string, Move> } & Pick<
    ChatListProps,
    'onMove' | 'onOpenMenu'
  >;
};

export function Rows({ chats, openChatId, menuOpener, menus, ...props }: RowsProps) {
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
