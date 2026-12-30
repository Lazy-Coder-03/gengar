import {
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AlertMark } from './alert-mark.tsx';
import { DELETED, DONE, failureSentence, NOT_DONE, UNDER_WAY } from './archived-notice.ts';
import type { ChatListProps } from './chat-list.tsx';
import { ChatMenuButton } from './chat-menu.tsx';
import { chatName, ownName } from './chat-name.ts';
import { formattedDate } from './formatted-date.ts';
import type { Act, Move } from './loaded-chats.ts';
import { isPressTooSoonAfter } from './press-pause.ts';
import type { ChatSummary } from './types.ts';
import { useNewDay } from './use-new-day.ts';

/** The time of today, else the day, with the year when it is another one. */
export function shownDate(createdAt: string): string {
  const created = new Date(createdAt);
  const now = new Date();
  let options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' };
  if (created.toDateString() === now.toDateString()) {
    options = { hour: 'numeric', minute: '2-digit' };
  } else if (created.getFullYear() === now.getFullYear()) {
    options = { day: 'numeric', month: 'short' };
  }
  return formattedDate(created, options);
}

// As long as the motion token `feedback`.
const ROW_CLOSES_MILLISECONDS = 180;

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

const OPPOSITE = { archive: 'put-back', 'put-back': 'archive' } as const;

// The button that a list keeps at its top: New chat, or Back in another view.
function topButtonOf(list: Element | null) {
  return list?.querySelector<HTMLElement>('.chat-list-new, .chat-list-back');
}

type Place = Pick<ChatSummary, 'id' | 'createdAt'>;

/** The order of the list: the newest chat first, and of two made at the same moment the later id. */
function byNewest(one: Place, other: Place) {
  const byTime = other.createdAt.localeCompare(one.createdAt);
  if (byTime !== 0 || one.id === other.id) return byTime;
  return BigInt(other.id) > BigInt(one.id) ? 1 : -1;
}

/**
 * Moves the focus on from the row of a deleted chat: to the menu of the next row, else of the one
 * before it, else to the top of the list. That row may be closing, or gone already.
 */
export function focusAfterDeletedRow(list: Element, deleted: ChatSummary, focusVisible: boolean) {
  const rows = Array.from(list.querySelectorAll<HTMLElement>('.chat-list-item:not([inert])'));
  const rowsWithMenu = rows.filter((row) => row.querySelector('.chat-menu-button'));
  const next = rowsWithMenu.find(({ dataset: { chatId = deleted.id, createdAt = '' } }) => {
    return byNewest(deleted, { id: chatId, createdAt }) < 0;
  });
  const row = next ?? rowsWithMenu.at(-1);
  const target = row?.querySelector<HTMLElement>('.chat-menu-button') ?? topButtonOf(list);
  target?.focus({ focusVisible });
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
    const target = successor ?? topButtonOf(row.closest('nav'));
    target?.focus({ focusVisible: lost.showedRing });
  });

  return { lineRef, rememberFocusOnRemoval };
}

type UndoButtonProps = {
  isAsked: boolean;
  busyWord: string;
  describedBy: string;
  onUndo(): void;
};

function UndoButton({ isAsked, busyWord, describedBy, onUndo }: UndoButtonProps) {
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
          <span className="chat-list-after-wait">{busyWord}</span>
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

// `menuAct` is what the menu of a row does: Archive in the main list, Put back in the Archived view.
function rowState(move: Move | undefined, menuAct: Act, isReloading: boolean) {
  const isGone = move?.step === 'gone';
  // A page about to load anew does not say that the move failed.
  const isAsked = move?.step === 'asking' || (move?.step === 'failed' && isReloading);
  // Moved out of this list from here, or on its way back.
  const isUndoRow = move !== undefined && (move.act !== menuAct || move.step === 'done');
  const failure = move?.step === 'failed' && !isReloading ? move.failure : undefined;
  return { isGone, isAsked, isUndoRow, failure };
}

type ElementRef = (element: HTMLElement | null) => (() => void) | undefined;

type ListedRowProps = {
  chat: ChatSummary;
  isOpen: boolean;
  isAsked: boolean;
  menuAct: Act;
  isMenuOpen: boolean;
  onOpen(event: MouseEvent): void;
  onOpenMenu(): void;
  rememberFocusOnRemoval: ElementRef;
};

function ListedRow(props: ListedRowProps) {
  const { chat, isAsked, rememberFocusOnRemoval } = props;
  // A name made from the start says the day and the time, and the date beside it would cut it off.
  const isNamedByStart = ownName(chat) === undefined;

  function date() {
    if (isNamedByStart) return null;
    return (
      <time className="chat-list-date" dateTime={chat.createdAt}>
        {shownDate(chat.createdAt)}
      </time>
    );
  }

  function underWayInPlaceOfDate() {
    return (
      <span className="chat-list-date chat-list-swap">
        {!isNamedByStart && (
          <time className="chat-list-before-wait" dateTime={chat.createdAt} aria-hidden="true">
            {shownDate(chat.createdAt)}
          </time>
        )}
        <span className="chat-list-after-wait">{UNDER_WAY[props.menuAct]}</span>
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
            {isAsked ? underWayInPlaceOfDate() : date()}
          </span>
        </a>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: it only stops a held Enter */}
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
    </>
  );
}

type UndoRowProps = {
  chat: ChatSummary;
  isAsked: boolean;
  menuAct: Act;
  onUndo(): void;
  rememberFocusOnRemoval: ElementRef;
};

function UndoRow({ chat, isAsked, menuAct, onUndo, rememberFocusOnRemoval }: UndoRowProps) {
  const sentenceId = useId();
  // Made names all begin alike, so one needs more room than a word before the chats tell apart.
  const nameClass = ownName(chat) === undefined ? 'chat-list-made-name' : undefined;

  return (
    <>
      <div className="chat-list-start" data-place="start" ref={rememberFocusOnRemoval}>
        <span className="chat-list-moved" id={sentenceId} tabIndex={-1}>
          <span className="chat-list-moved-word">{DONE[menuAct]}:</span>
          <bdi className={nameClass}>{chatName(chat)}</bdi>
        </span>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: it only stops a held Enter */}
      <div
        className="chat-list-end chat-list-end-undo"
        data-place="end"
        ref={rememberFocusOnRemoval}
        onKeyDown={ignoreHeldEnter}
      >
        <UndoButton
          isAsked={isAsked}
          busyWord={UNDER_WAY[OPPOSITE[menuAct]]}
          describedBy={sentenceId}
          onUndo={onUndo}
        />
      </div>
    </>
  );
}

type RowProps = {
  chat: ChatSummary;
  isOpen: boolean;
  move?: Move;
  menuAct: Act;
  // The list no longer holds the chat, and the row is closing.
  isLeaving: boolean;
  isReloading: boolean;
  isMenuOpen: boolean;
  onOpenChat(chatId: string): void;
  onOpenMenu(): void;
  onMove(chatId: string, act: Act): void;
  onClosed(chatId: string): void;
  // When rows last moved up: one began to close, or a press took a failure away.
  rowsMovedAtRef: RefObject<number>;
};

/**
 * A leaving row holds back presses in the list for a moment, hands its focus to the top of the list,
 * and is removed once it has closed.
 */
function useClosingRow({ chat, isLeaving, onClosed, rowsMovedAtRef }: RowProps) {
  const itemRef = useRef<HTMLLIElement>(null);

  useLayoutEffect(() => {
    const row = itemRef.current;
    if (!isLeaving || !row) return;
    rowsMovedAtRef.current = performance.now();
    const focused = document.activeElement;
    if (!focused || !row.contains(focused)) return;
    topButtonOf(row.closest('nav'))?.focus({ focusVisible: focused.matches(':focus-visible') });
  }, [isLeaving, rowsMovedAtRef]);

  useEffect(() => {
    if (!isLeaving) return;
    const timer = setTimeout(() => onClosed(chat.id), ROW_CLOSES_MILLISECONDS);
    return () => clearTimeout(timer);
  }, [isLeaving, chat.id, onClosed]);

  return itemRef;
}

function Row(props: RowProps) {
  const { chat, move, menuAct } = props;
  const { lineRef, rememberFocusOnRemoval } = useKeptFocus();
  const itemRef = useClosingRow(props);

  const { isGone, isAsked, isUndoRow, failure } = rowState(move, menuAct, props.isReloading);
  // When the row last swapped its controls.
  const [lastSwap, setLastSwap] = useState({ isUndoRow, at: Number.NEGATIVE_INFINITY });
  if (lastSwap.isUndoRow !== isUndoRow) setLastSwap({ isUndoRow, at: performance.now() });

  function isTooSoon() {
    return isPressTooSoonAfter(lastSwap.at) || isPressTooSoonAfter(props.rowsMovedAtRef.current);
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
    if (failure) props.rowsMovedAtRef.current = performance.now();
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
    if (!isTooSoon()) moveChat(OPPOSITE[menuAct]);
  }

  function lineContents() {
    if (isGone) return <p className="chat-list-gone">{DELETED}</p>;
    if (isUndoRow) {
      return (
        <UndoRow
          chat={chat}
          isAsked={isAsked}
          menuAct={menuAct}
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
        menuAct={menuAct}
        isMenuOpen={props.isMenuOpen}
        onOpen={openHere}
        onOpenMenu={openMenu}
        rememberFocusOnRemoval={rememberFocusOnRemoval}
      />
    );
  }

  return (
    <li
      ref={itemRef}
      className="chat-list-item"
      data-chat-id={chat.id}
      data-created-at={chat.createdAt}
      data-open={(props.isOpen && !isUndoRow && !isGone) || undefined}
      data-leaving={props.isLeaving || undefined}
      inert={props.isLeaving}
    >
      <div className="chat-list-clip">
        <div className="chat-list-line" ref={lineRef}>
          {lineContents()}
        </div>
        {move && failure && (
          <RowFailure
            sentence={failureSentence(NOT_DONE[move.act], failure)}
            onRetry={
              failure.kind === 'login-ended' ? undefined : (button) => retry(button, move.act)
            }
          />
        )}
      </div>
    </li>
  );
}

type LeavingRow = { chat: ChatSummary; move?: Move };

/** A row whose chat the list no longer holds is kept, as it was last drawn, until it has closed. */
function useLeavingRows(chats: ChatSummary[], moves: Record<string, Move>) {
  const [drawn, setDrawn] = useState(() => ({
    chats,
    moves,
    leaving: new Map<string, LeavingRow>(),
  }));
  if (drawn.chats !== chats || drawn.moves !== moves) {
    // Leaving is every chat drawn last time or already leaving, less those the list holds now. It is
    // worked out while drawing, so that no frame is without the row.
    const leaving = new Map(drawn.leaving);
    for (const chat of drawn.chats) leaving.set(chat.id, { chat, move: drawn.moves[chat.id] });
    for (const chat of chats) leaving.delete(chat.id);
    setDrawn({ chats, moves, leaving });
  }

  const removeRow = useCallback((chatId: string) => {
    setDrawn((before) => {
      const leaving = new Map(before.leaving);
      leaving.delete(chatId);
      return { ...before, leaving };
    });
  }, []);

  return { leaving: drawn.leaving, removeRow };
}

export type RowsProps = Pick<
  ChatListProps,
  'chats' | 'openChatId' | 'onOpenChat' | 'isReloading' | 'menuOpener'
> & {
  emptySentence: string;
  rowMenus: {
    listId: string;
    menuAct: Act;
    moves: Record<string, Move>;
    onOpenMenu(chat: ChatSummary, opener: string): void;
  } & Pick<ChatListProps, 'onMove'>;
};

export function Rows({ chats, openChatId, menuOpener, rowMenus, ...props }: RowsProps) {
  useNewDay();
  const rowsMovedAtRef = useRef(Number.NEGATIVE_INFINITY);
  const { leaving, removeRow } = useLeavingRows(chats, rowMenus.moves);
  // The last row closes too before the sentence takes the place of the rows.
  if (chats.length === 0 && leaving.size === 0) {
    return <p className="chat-list-empty">{props.emptySentence}</p>;
  }

  const listed = chats.map((chat) => ({ chat, move: rowMenus.moves[chat.id] }));
  const newestFirst = [...listed, ...leaving.values()].toSorted((one, other) =>
    byNewest(one.chat, other.chat),
  );

  return (
    <ul className="chat-list-rows">
      {newestFirst.map(({ chat, move }) => {
        const opener = `${rowMenus.listId} ${chat.id}`;
        return (
          <Row
            key={chat.id}
            chat={chat}
            isOpen={chat.id === openChatId}
            move={move}
            menuAct={rowMenus.menuAct}
            isLeaving={leaving.has(chat.id)}
            isReloading={props.isReloading}
            isMenuOpen={menuOpener === opener}
            onOpenChat={props.onOpenChat}
            onOpenMenu={() => rowMenus.onOpenMenu(chat, opener)}
            onMove={rowMenus.onMove}
            onClosed={removeRow}
            rowsMovedAtRef={rowsMovedAtRef}
          />
        );
      })}
    </ul>
  );
}
