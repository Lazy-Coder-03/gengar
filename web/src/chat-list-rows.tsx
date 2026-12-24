import {
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AlertMark } from './alert-mark.tsx';
import { DELETED, failureSentence, NOT_DONE } from './archived-notice.ts';
import type { ChatListProps } from './chat-list.tsx';
import { ChatMenuButton } from './chat-menu.tsx';
import { chatName } from './chat-name.ts';
import type { Act, Move } from './loaded-chats.ts';
import { isPressTooSoonAfter } from './press-pause.ts';
import type { ChatSummary } from './types.ts';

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
  const lineRef = useRef<HTMLDivElement>(null);
  const lostRef = useRef<{ place: string; showedRing: boolean }>(null);

  // React runs what this returns while the part is still in the page.
  const rememberFocusOnRemoval = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    return () => {
      const focused = document.activeElement;
      if (!focused || !element.contains(focused)) return;
      const showedRing = focused.matches(':focus-visible');
      lostRef.current = { place: element.dataset.place ?? '', showedRing };
    };
  }, []);

  useLayoutEffect(() => {
    const lost = lostRef.current;
    const row = lineRef.current;
    lostRef.current = null;
    // A removed control leaves the focus on the body. React's development mode also runs this
    // for a part that stays, and then the owner may have the focus elsewhere by now.
    if (!lost || !row || document.activeElement !== document.body) return;
    const successor = row.querySelector<HTMLElement>(
      `[data-place="${lost.place}"] :is(a, button, [tabindex])`,
    );
    // A chat that is gone leaves nothing in its row.
    const target = successor ?? row.closest('nav')?.querySelector<HTMLElement>('.chat-list-new');
    target?.focus({ focusVisible: lost.showedRing });
  });

  return { lineRef, rememberFocusOnRemoval };
}

type UndoButtonProps = {
  isAsked: boolean;
  describedBy: string;
  onUndo(): void;
};

function UndoButton({ isAsked, describedBy, onUndo }: UndoButtonProps) {
  function undo() {
    if (!isAsked) onUndo();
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

function rowState(move: Move | undefined, isReloading: boolean) {
  const isGone = move?.step === 'gone';
  // A page about to load anew does not say that the move failed.
  const isAsked = move?.step === 'asking' || (move?.step === 'failed' && isReloading);
  // In the main list: archived from here, or on its way back.
  const isUndoRow = move?.act === 'put-back' || (move?.act === 'archive' && move.step === 'done');
  const failure = move?.step === 'failed' && !isReloading ? move.failure : undefined;
  return { isGone, isAsked, isUndoRow, failure };
}

type ElementRef = (element: HTMLElement | null) => (() => void) | undefined;

type ListedRowProps = {
  chat: ChatSummary;
  isOpen: boolean;
  isAsked: boolean;
  hasMenu: boolean;
  isMenuOpen: boolean;
  onOpen(event: MouseEvent): void;
  onOpenMenu(): void;
  rememberFocusOnRemoval: ElementRef;
};

function ListedRow(props: ListedRowProps) {
  const { chat, isAsked, rememberFocusOnRemoval } = props;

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

  return (
    <>
      <div className="chat-list-start" data-place="start" ref={rememberFocusOnRemoval}>
        <a
          className="chat-list-row"
          href={`/chats/${chat.id}`}
          aria-current={props.isOpen ? 'page' : undefined}
          aria-disabled={isAsked || undefined}
          onClick={props.onOpen}
        >
          <span className="chat-list-row-text">
            <span className="chat-list-chat-name">
              <bdi>{chatName(chat)}</bdi>
            </span>
            {isAsked ? archivingInPlaceOfDate() : date()}
          </span>
        </a>
      </div>
      {props.hasMenu && (
        // biome-ignore lint/a11y/noStaticElementInteractions: it only stops a held Enter
        <div
          className="chat-list-end"
          data-place="end"
          ref={rememberFocusOnRemoval}
          onKeyDown={ignoreHeldEnter}
        >
          <ChatMenuButton
            label={`Menu for ${chatName(chat)}`}
            isOpen={props.isMenuOpen}
            isDisabled={isAsked}
            onOpen={props.onOpenMenu}
          />
        </div>
      )}
    </>
  );
}

type UndoRowProps = {
  chat: ChatSummary;
  isAsked: boolean;
  onUndo(): void;
  rememberFocusOnRemoval: ElementRef;
};

function UndoRow({ chat, isAsked, onUndo, rememberFocusOnRemoval }: UndoRowProps) {
  const sentenceId = useId();

  return (
    <>
      <div className="chat-list-start" data-place="start" ref={rememberFocusOnRemoval}>
        <span className="chat-list-moved" id={sentenceId} tabIndex={-1}>
          <span className="chat-list-moved-word">Archived:</span>
          <bdi>{chatName(chat)}</bdi>
        </span>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: it only stops a held Enter */}
      <div
        className="chat-list-end chat-list-end-undo"
        data-place="end"
        ref={rememberFocusOnRemoval}
        onKeyDown={ignoreHeldEnter}
      >
        <UndoButton isAsked={isAsked} describedBy={sentenceId} onUndo={onUndo} />
      </div>
    </>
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
  // When a press last took a failure away, and the rows below moved up.
  failureRemovedAtRef: RefObject<number>;
};

function Row(props: RowProps) {
  const { chat, move } = props;
  const { lineRef, rememberFocusOnRemoval } = useKeptFocus();

  const { isGone, isAsked, isUndoRow, failure } = rowState(move, props.isReloading);
  // When the row last swapped its controls.
  const [lastSwap, setLastSwap] = useState({ isUndoRow, at: Number.NEGATIVE_INFINITY });
  if (lastSwap.isUndoRow !== isUndoRow) setLastSwap({ isUndoRow, at: performance.now() });

  function isTooSoon() {
    return (
      isPressTooSoonAfter(lastSwap.at) || isPressTooSoonAfter(props.failureRemovedAtRef.current)
    );
  }

  function openHere(event: MouseEvent) {
    // While the chat is being moved, or just after what is here changed, a press opens nothing and
    // leaves the drawer as it is.
    if (isAsked || isTooSoon()) {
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
    if (!isTooSoon()) props.onOpenMenu();
  }

  function moveChat(act: Act) {
    if (failure) props.failureRemovedAtRef.current = performance.now();
    props.onMove(chat.id, act);
  }

  function retry(button: HTMLElement, act: Act) {
    if (isTooSoon()) return;
    // Try again leaves with the failure, and would take the focus with it.
    if (document.activeElement === button) {
      const successor = lineRef.current?.querySelector<HTMLElement>('[data-place="end"] button');
      successor?.focus({ focusVisible: button.matches(':focus-visible') });
    }
    moveChat(act);
  }

  function undo() {
    if (!isTooSoon()) moveChat('put-back');
  }

  function lineContents() {
    if (isGone) return <p className="chat-list-gone">{DELETED}</p>;
    if (isUndoRow) {
      return (
        <UndoRow
          chat={chat}
          isAsked={isAsked}
          onUndo={undo}
          rememberFocusOnRemoval={rememberFocusOnRemoval}
        />
      );
    }
    return (
      <ListedRow
        chat={chat}
        isOpen={props.isOpen}
        isAsked={isAsked}
        hasMenu={props.hasMenu}
        isMenuOpen={props.isMenuOpen}
        onOpen={openHere}
        onOpenMenu={openMenu}
        rememberFocusOnRemoval={rememberFocusOnRemoval}
      />
    );
  }

  return (
    <li className="chat-list-item" data-open={(props.isOpen && !isUndoRow && !isGone) || undefined}>
      <div className="chat-list-line" ref={lineRef}>
        {lineContents()}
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
  rowActions?: {
    listId: string;
    moves: Record<string, Move>;
    onOpenMenu(chat: ChatSummary, opener: string): void;
  } & Pick<ChatListProps, 'onMove'>;
};

export function Rows({ chats, openChatId, menuOpener, rowActions, ...props }: RowsProps) {
  const failureRemovedAtRef = useRef(Number.NEGATIVE_INFINITY);
  const newestFirst = chats.toSorted((one, other) => other.createdAt.localeCompare(one.createdAt));

  return (
    <ul className="chat-list-rows">
      {newestFirst.map((chat) => {
        const opener = `${rowActions?.listId} ${chat.id}`;
        return (
          <Row
            key={chat.id}
            chat={chat}
            isOpen={chat.id === openChatId}
            move={rowActions?.moves[chat.id]}
            isReloading={props.isReloading}
            hasMenu={rowActions !== undefined}
            isMenuOpen={menuOpener === opener}
            onOpenChat={props.onOpenChat}
            onOpenMenu={() => rowActions?.onOpenMenu(chat, opener)}
            onMove={(chatId, act) => rowActions?.onMove(chatId, act)}
            failureRemovedAtRef={failureRemovedAtRef}
          />
        );
      })}
    </ul>
  );
}
