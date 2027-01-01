import {
  type ClipboardEvent,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AlertMark } from './alert-mark.tsx';
import { hasCoarsePointer } from './coarse-pointer.ts';
import { useDroppedFiles } from './dropped-files.ts';
import { FilesControl } from './ledge-controls.tsx';
import type { ChosenFile, LedgePhase, Notice } from './types.ts';
import './ledge.css';

const IGNORE_PRESSES_MILLISECONDS = 400;
const SENDING_WORD_MILLISECONDS = 200;
// As long as the motion token `feedback`.
const NOTICE_CLOSES_MILLISECONDS = 180;
// Longer than a row takes to grow or close, which is the same token, because a busy page starts late.
const ROWS_MOVE_MILLISECONDS = 300;
const PLACEHOLDER = 'Write a message';
const TAKES_NOTHING = 'Nothing can be sent here';
const TAKES_FOCUS = '.ledge-controls button, button.ledge-files';
const NO_FILES: ChosenFile[] = [];

/**
 * One that stays stands until what it tells of is handled. It gives way to two lines of the messages,
 * and hands the focus of its button to the field when it goes.
 */
export type LedgeNotice = Notice & { stays?: true };

type LedgeProps = {
  chatKey: string;
  text: string;
  onTextChange(text: string): void;
  phase: LedgePhase;
  connectionLost: boolean;
  canSend: boolean;
  notice: LedgeNotice | undefined;
  // The chat is gone: nothing can be written or sent, and no notice is shown.
  takesNothing?: boolean;
  // In the row under the field, before the button.
  controls?: ReactNode;
  // Given while the list of commands shows.
  commandList?: CommandListParts;
  // Without it the box takes no files.
  files?: FilesParts;
  onSend(): void;
  onStop(): void;
};

type CommandListParts = {
  element: ReactNode;
  listId: string;
  markedId: string | undefined;
  // True when the list used the key, which then does nothing else.
  pressKey(event: KeyboardEvent<HTMLTextAreaElement>): boolean;
};

type FilesParts = {
  chosen: ChosenFile[];
  // The rows of `chosen`. Given also without files, so that the last row can close.
  rows: ReactNode;
  // False while the chat loads and when it did not load.
  isLoaded: boolean;
  // The message cannot go with these files. False for a command, which goes without them.
  blocksSend: boolean;
  // Asked before the chooser opens. Tells why where it answers no.
  mayAdd(): boolean;
  add(files: File[]): void;
  tellWhyNotSent(): void;
};

// The message box: its notice, the chosen files, the field, and a row with the controls, Files and
// the one main button. Its edge shows whether a reply runs.
export function Ledge(props: LedgeProps) {
  const { chatKey, text, phase, takesNothing = false, commandList } = props;
  const notice = takesNothing ? undefined : props.notice;
  const files = takesNothing ? undefined : props.files;
  const chosen = files?.chosen ?? NO_FILES;
  const placeholder = takesNothing ? TAKES_NOTHING : PLACEHOLDER;
  const fieldId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const firstFocus = useCaretAtEnd();
  const takesFiles = files !== undefined;
  const scroll = useSharedScroll({ chatKey, chosen, text, takesFiles, field });
  const shownChatKey = useRef(chatKey);
  useLayoutEffect(() => {
    shownChatKey.current = chatKey;
  }, [chatKey]);
  const holdsSomething = text.trim() !== '' || chosen.length > 0;
  const filesWait = phase === 'idle' && files?.blocksSend === true;
  const ready = phase === 'idle' && props.canSend && !takesNothing && !filesWait && holdsSomething;
  const canPress = phase === 'running' || ready;
  const isStopButton = phase === 'running' || phase === 'stopping';
  const ignoresPresses = useIgnoredAfterChange(isStopButton);
  const word = useButtonWord(phase);
  const { closingNotice, isInPlace, isDelayed } = useNoticeMotion(notice, chatKey);
  const noteButtonGoes = useFocusAfterNotice(field);
  const isAlert = notice !== undefined && notice.tone !== 'plain';

  function pressButton() {
    if (ignoresPresses.current) return;
    if (filesWait) files?.tellWhyNotSent();
    if (!canPress) return;
    if (phase === 'running') {
      props.onStop();
      return;
    }
    props.onSend();
    field.current?.focus();
  }

  function pressKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (commandList?.pressKey(event)) return;
    if (event.key !== 'Enter' || event.shiftKey) return;
    // Safari reports the Enter that confirms an input method word only by its key code.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (hasCoarsePointer()) return;
    event.preventDefault();
    if (filesWait) files?.tellWhyNotSent();
    if (ready) props.onSend();
  }

  function pasteFiles(event: ClipboardEvent<HTMLTextAreaElement>) {
    const { clipboardData } = event;
    // A spreadsheet copies its cells as a picture too, and the text is what is meant.
    if (!files || clipboardData.files.length === 0 || clipboardData.getData('text/plain')) return;
    event.preventDefault();
    files.add(Array.from(clipboardData.files));
  }

  function addChosen(chosenNow: File[]) {
    files?.add(chosenNow);
    if (shownChatKey.current !== chatKey) return;
    // So that Enter sends. On a phone the keyboard would open over the files.
    if (!hasCoarsePointer()) field.current?.focus({ preventScroll: true });
  }

  const isDropTarget = useDroppedFiles(files?.isLoaded ? addChosen : undefined);

  function pressLedge(event: MouseEvent) {
    const pressed = event.target as Element;
    // A control takes the focus, so a phone's keyboard closes and what it opens has the screen.
    if (pressed === field.current || pressed.closest(TAKES_FOCUS)) return;
    // Keeps the focus in the field, so a phone's keyboard does not close and open again.
    event.preventDefault();
    if (pressed.closest('button') || !pressed.closest('.ledge-column')) return;
    // A long text stays where the owner has scrolled it.
    field.current?.focus({ preventScroll: true });
  }

  return (
    <form
      className="ledge"
      data-state={ledgeState(phase, props.connectionLost, ready)}
      onMouseDown={pressLedge}
    >
      <div className="ledge-column">
        {/* Always there, because a status that comes together with its words is not always read out.
            An alert is, and would be read twice inside a status. */}
        <div className="ledge-notice-place" role={isAlert ? undefined : 'status'}>
          {notice && (
            // Keyed by the chat, or the same words for the next one would not be read out.
            <div
              key={chatKey}
              className="ledge-notice"
              data-tone={notice.tone}
              data-stays={notice.stays}
              data-in-place={isInPlace || undefined}
              data-delayed={isDelayed || undefined}
              aria-live={notice.isSaidByStatusLine ? 'off' : undefined}
              role={isAlert ? 'alert' : undefined}
            >
              <NoticeContents notice={notice} buttonRef={noteButtonGoes} />
            </div>
          )}
        </div>
        {closingNotice && (
          <div className="ledge-notice" data-tone={closingNotice.tone} data-closing="true" inert>
            <NoticeContents notice={closingNotice} />
          </div>
        )}
        <div className="ledge-contents" data-with-files={scroll.isShared || undefined}>
          <label className="visually-hidden" htmlFor={fieldId}>
            Message
          </label>
          <div ref={scroll.area} className="ledge-words" onScroll={scroll.noteView}>
            {files && (
              // biome-ignore lint/a11y/noStaticElementInteractions: it only follows the focus
              <div ref={scroll.rows} onFocus={scroll.showFocused}>
                {files.rows}
              </div>
            )}
            {/* Directly before the field, where a swipe back from the field finds it. */}
            {commandList?.element}
            {/* The copy of the text behind the field is what makes the field grow with it, and with
                the placeholder too, which wraps when the text size is large. */}
            <div className="ledge-grow" data-text={text || placeholder}>
              <textarea
                ref={field}
                id={fieldId}
                className="ledge-field"
                rows={1}
                placeholder={placeholder}
                value={text}
                readOnly={phase === 'sending' || takesNothing}
                onChange={(event) => props.onTextChange(event.target.value)}
                onKeyDown={pressKey}
                {...firstFocus}
                onPaste={pasteFiles}
                onScroll={scroll.noteView}
                aria-autocomplete={commandList && 'list'}
                aria-haspopup={commandList && 'listbox'}
                aria-controls={commandList?.listId}
                aria-activedescendant={commandList?.markedId}
              />
            </div>
          </div>
          <div className="ledge-row">
            {props.controls && <div className="ledge-controls">{props.controls}</div>}
            {props.files && (
              <FilesControl
                takesNothing={takesNothing}
                isLoaded={props.files.isLoaded}
                mayAdd={props.files.mayAdd}
                onChosen={addChosen}
              />
            )}
            <button
              type="button"
              className="ledge-button"
              aria-disabled={!canPress}
              onClick={pressButton}
            >
              {word}
            </button>
          </div>
        </div>
        {isDropTarget && (
          <div className="ledge-drop">Drop the files to add them to this message.</div>
        )}
      </div>
    </form>
  );
}

/**
 * A field that is drawn with words in it has its caret before them, and the next words would land
 * there. The first focus puts it after them, in sight, unless a press put it somewhere. Not as the
 * field is drawn: in Safari the focus goes where a selection is set.
 */
function useCaretAtEnd() {
  const isCaretPut = useRef(false);
  return {
    onPointerDown() {
      isCaretPut.current = true;
    },
    // A finger that scrolls the words puts no caret.
    onPointerCancel({ target }: PointerEvent<HTMLTextAreaElement>) {
      if (document.activeElement !== target) isCaretPut.current = false;
    },
    onFocus({ target }: FocusEvent<HTMLTextAreaElement>) {
      if (isCaretPut.current) return;
      isCaretPut.current = true;
      target.setSelectionRange(target.value.length, target.value.length);
      target.scrollTop = target.scrollHeight;
    },
  };
}

type SharedScrollParts = {
  chatKey: string;
  chosen: ChosenFile[];
  text: string;
  takesFiles: boolean;
  field: RefObject<HTMLTextAreaElement | null>;
};

/**
 * With files, their rows and the words scroll as one area; without, the field scrolls by itself.
 *
 * - After files were added the area stands at its end, or at the newest row where a long text leaves
 *   that no room. The next letter brings the browser back to the caret.
 * - An owner who goes to a row by keyboard while others still grow stays at it.
 * - An owner in the middle of a long text stays there when rows grow or go.
 * - The row of a file that failed comes into view, but not while the owner writes, unless the file
 *   was refused at once.
 */
function useSharedScroll({ chatKey, chosen, text, takesFiles, field }: SharedScrollParts) {
  const isShared = useStaysAfter(chosen.length > 0);
  const area = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  // Noted as it changes, because the browser has moved it by the time rows have come or gone.
  const view = useRef({ wordsAbove: 0, isAtEnd: true });
  const chatBefore = useRef<string>(undefined);
  const textBefore = useRef(text);
  const keysBefore = useRef<string[]>([]);
  const alertsBefore = useRef<Element[]>([]);
  // What is shown again at every height while rows grow.
  const show = useRef<() => void>(undefined);
  const showTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const noteView = useCallback(() => {
    if (!area.current || !field.current) return;
    const rowsHeight = rows.current?.offsetHeight ?? 0;
    view.current = {
      // Less than nothing while a part of the rows is in view.
      wordsAbove: area.current.scrollTop + field.current.scrollTop - rowsHeight,
      isAtEnd: isAtEnd(area.current) && isAtEnd(field.current),
    };
  }, [field]);

  const showWhileRowsGrow = useCallback(
    (showIt: () => void) => {
      clearTimeout(showTimer.current);
      show.current = showIt;
      showIt();
      noteView();
      showTimer.current = setTimeout(() => {
        show.current = undefined;
      }, ROWS_MOVE_MILLISECONDS);
    },
    [noteView],
  );

  const showFocused = useCallback(
    ({ target }: FocusEvent) => {
      const [scrolled, row] = [area.current, target.closest('li')];
      if (show.current && scrolled && row) showWhileRowsGrow(() => scrollToRow(scrolled, row));
    },
    [showWhileRowsGrow],
  );

  useLayoutEffect(() => {
    if (!takesFiles || !area.current || !rows.current) return;
    const [scrolled, shownRows] = [area.current, rows.current];
    const sizes = new ResizeObserver(() => {
      if (show.current) show.current();
      else keepView(scrolled, shownRows, view.current);
      noteView();
    });
    sizes.observe(shownRows);
    // A phone's keyboard makes it lower.
    sizes.observe(scrolled);
    return () => sizes.disconnect();
  }, [takesFiles, noteView]);

  useLayoutEffect(() => {
    if (!isShared && field.current) field.current.scrollTop = view.current.wordsAbove;
  }, [isShared, field]);

  useLayoutEffect(() => {
    const isOtherChat = chatBefore.current !== chatKey;
    chatBefore.current = chatKey;
    if (textBefore.current !== text) show.current = undefined;
    textBefore.current = text;
    const isAdded = chosen.some(({ key }) => !keysBefore.current.includes(key));
    keysBefore.current = chosen.map(({ key }) => key);
    // Only a failure that is news is an alert, and each has an element of its own.
    const alerts = Array.from(rows.current?.querySelectorAll('[role="alert"]') ?? []);
    const newAlert = alerts.find((alert) => !alertsBefore.current.includes(alert));
    alertsBefore.current = alerts;

    const [scrolled, shownRows] = [area.current, rows.current];
    if (!scrolled || !shownRows) return;
    const failedRow = newAlert?.closest('li');
    const newestRow = isOtherChat ? null : shownRows.querySelector('li:last-child');
    const rowToSee = failedRow ?? newestRow;
    const isRefusedAtOnce = failedRow && show.current !== undefined;
    if (isAdded || isRefusedAtOnce) {
      showWhileRowsGrow(() => {
        scrollToEnd(scrolled);
        if (rowToSee) scrollToRow(scrolled, rowToSee);
      });
    } else if (failedRow && document.activeElement !== field.current) {
      showWhileRowsGrow(() => scrollToRow(scrolled, failedRow));
    } else {
      noteView();
    }
  }, [chatKey, chosen, text, field, noteView, showWhileRowsGrow]);

  return { isShared, area, rows, noteView, showFocused };
}

type View = { wordsAbove: number; isAtEnd: boolean };

/** At its end the area stays there, else at the same words. With rows in view it is left alone. */
function keepView(area: HTMLElement, rows: HTMLElement, view: View) {
  if (view.isAtEnd) scrollToEnd(area);
  else if (view.wordsAbove >= 0) area.scrollTop = rows.offsetHeight + view.wordsAbove;
}

/** True as long as `isTrue`, and until rows that go have closed. */
function useStaysAfter(isTrue: boolean) {
  const [stays, setStays] = useState(isTrue);
  if (isTrue && !stays) setStays(true);
  const isEnding = stays && !isTrue;
  useEffect(() => {
    if (!isEnding) return;
    const timer = setTimeout(() => setStays(false), ROWS_MOVE_MILLISECONDS);
    return () => clearTimeout(timer);
  }, [isEnding]);
  return stays;
}

function isAtEnd({ scrollHeight, clientHeight, scrollTop }: HTMLElement) {
  // The browser shows the caret of the last line and leaves the padding under it out of sight.
  return scrollHeight - clientHeight - scrollTop <= 12;
}

function scrollToEnd(area: HTMLElement) {
  area.scrollTop = area.scrollHeight;
}

/** Only as far as it has to. Of a row that is higher than the area the top shows. */
function scrollToRow(area: HTMLElement, row: Element) {
  const view = area.getBoundingClientRect();
  const { top, bottom } = row.getBoundingClientRect();
  const above = top - view.top;
  const below = bottom - view.bottom;
  if (above < 0) area.scrollTop += above;
  else if (below > 0) area.scrollTop += Math.min(above, below);
}

/**
 * A notice that goes without a press takes the focus of its button with it, and the field gets that.
 * What it returns is the ref of the button, which notes that it had the focus: another notice can
 * have a button in the same place, which keeps it.
 */
function useFocusAfterNotice(field: RefObject<HTMLTextAreaElement | null>) {
  const hadFocus = useRef(false);
  useLayoutEffect(() => {
    if (!hadFocus.current) return;
    hadFocus.current = false;
    if (document.activeElement === document.body) field.current?.focus({ preventScroll: true });
  });
  return useCallback((button: HTMLButtonElement) => {
    // React runs what this returns while the button that goes is still in the page.
    return () => {
      hadFocus.current = document.activeElement === button;
    };
  }, []);
}

type NoticeContentsProps = { notice: LedgeNotice; buttonRef?: Ref<HTMLButtonElement> };

function NoticeContents({ notice, buttonRef }: NoticeContentsProps) {
  return (
    <div className="ledge-notice-clip">
      <div className="ledge-notice-content">
        {notice.tone !== 'plain' && <AlertMark />}
        <span
          className="ledge-notice-sentence"
          data-asked={notice.textWhileAsked !== undefined || undefined}
        >
          <span className="ledge-notice-words">{notice.text}</span>
          {notice.textWhileAsked && (
            <span className="ledge-notice-while-asked">{notice.textWhileAsked}</span>
          )}
        </span>
        {notice.action && (
          <NoticeButton {...notice.action} ref={notice.stays ? buttonRef : undefined} />
        )}
      </div>
    </div>
  );
}

type NoticeButtonProps = NonNullable<Notice['action']> & { ref?: Ref<HTMLButtonElement> };

function NoticeButton({ label, onPress, busyWord, ref }: NoticeButtonProps) {
  if (busyWord === undefined) {
    return (
      <button
        ref={ref}
        type="button"
        className="quiet-button"
        aria-disabled={false}
        onClick={onPress}
      >
        {label}
      </button>
    );
  }
  // Not disabled, which would take the focus away. The stylesheet changes the words.
  return (
    <button type="button" className="quiet-button" aria-disabled={true}>
      <span className="ledge-notice-label" aria-hidden="true">
        {label}
      </span>
      <span className="ledge-notice-busy-word">{busyWord}</span>
    </button>
  );
}

// Keeps the notice that just went for as long as it takes to close. One that comes meanwhile takes
// its room and does not grow from nothing, or the ledge would drop and rise again. The notice of
// another chat takes the room of the one before in the same way.
function useNoticeMotion(notice: LedgeNotice | undefined, chatKey: string) {
  const [shown, setShown] = useState({
    chatKey,
    now: notice,
    last: notice,
    isInPlace: false,
    isDelayed: false,
  });
  if (notice !== shown.now || chatKey !== shown.chatKey) {
    const isNewElement = shown.now === undefined || chatKey !== shown.chatKey;
    const appears = notice !== undefined && isNewElement;
    setShown({
      chatKey,
      now: notice,
      last: notice ?? shown.last,
      isInPlace: appears ? shown.last !== undefined : shown.isInPlace,
      // Kept when the words change, or the growth would start again or be skipped.
      isDelayed: appears ? notice.textWhileAsked !== undefined : shown.isDelayed,
    });
  }

  const isClosing = notice === undefined && shown.last !== undefined;
  useEffect(() => {
    if (!isClosing) return;
    const timer = setTimeout(
      () => setShown((before) => ({ ...before, last: undefined })),
      NOTICE_CLOSES_MILLISECONDS,
    );
    return () => clearTimeout(timer);
  }, [isClosing]);

  return {
    closingNotice: isClosing ? shown.last : undefined,
    isInPlace: shown.isInPlace,
    isDelayed: shown.isDelayed,
  };
}

// A double tap on Send must not press Stop, and a late Stop must not send half a message.
function useIgnoredAfterChange(isStopButton: boolean) {
  const ignoresPresses = useRef(false);
  const wasStopButton = useRef(isStopButton);
  // Before the browser paints, so no press on the new button gets in first.
  useLayoutEffect(() => {
    if (wasStopButton.current === isStopButton) return;
    wasStopButton.current = isStopButton;
    ignoresPresses.current = true;
    const timer = setTimeout(() => {
      ignoresPresses.current = false;
    }, IGNORE_PRESSES_MILLISECONDS);
    return () => clearTimeout(timer);
  }, [isStopButton]);
  return ignoresPresses;
}

// "Sending" appears only when the send takes long enough to be read.
function useButtonWord(phase: LedgePhase) {
  const [sendingTakesLong, setSendingTakesLong] = useState(false);
  useEffect(() => {
    if (phase !== 'sending') return;
    const timer = setTimeout(() => setSendingTakesLong(true), SENDING_WORD_MILLISECONDS);
    return () => {
      clearTimeout(timer);
      setSendingTakesLong(false);
    };
  }, [phase]);

  if (phase === 'running') return 'Stop';
  if (phase === 'stopping') return 'Stopping';
  if (phase === 'sending' && sendingTakesLong) return 'Sending';
  return 'Send';
}

function ledgeState(phase: LedgePhase, connectionLost: boolean, ready: boolean) {
  if (phase === 'sending') return 'sending';
  if (phase === 'idle') return ready ? 'ready' : 'out';
  if (connectionLost) return 'lost';
  return 'running';
}
