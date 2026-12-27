import {
  type ClipboardEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AlertMark } from './alert-mark.tsx';
import { FilesControl } from './ledge-controls.tsx';
import type { ChosenFile, LedgePhase, Notice } from './types.ts';
import './ledge.css';

const IGNORE_PRESSES_MILLISECONDS = 400;
const SENDING_WORD_MILLISECONDS = 200;
// As long as the motion token `feedback`.
const NOTICE_CLOSES_MILLISECONDS = 180;
// Longer than the rows take to grow, which is the same token, because a busy page starts late.
const KEEP_IN_VIEW_MILLISECONDS = 300;
const PLACEHOLDER = 'Write a message';
const TAKES_NOTHING = 'Nothing can be sent here';
const TAKES_FOCUS = '.ledge-controls button, .ledge-files';
const NO_FILES: ChosenFile[] = [];

type LedgeProps = {
  chatKey: string;
  text: string;
  onTextChange(text: string): void;
  phase: LedgePhase;
  connectionLost: boolean;
  canSend: boolean;
  notice: Notice | undefined;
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
  const { text, phase, takesNothing = false, commandList } = props;
  const notice = takesNothing ? undefined : props.notice;
  const files = takesNothing ? undefined : props.files;
  const chosen = files?.chosen ?? NO_FILES;
  const placeholder = takesNothing ? TAKES_NOTHING : PLACEHOLDER;
  const fieldId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const { area, rows } = useRowsInView(chosen, field);
  const holdsSomething = text.trim() !== '' || chosen.length > 0;
  const filesWait = phase === 'idle' && files?.blocksSend === true;
  const ready = phase === 'idle' && props.canSend && !takesNothing && !filesWait && holdsSomething;
  const canPress = phase === 'running' || ready;
  const isStopButton = phase === 'running' || phase === 'stopping';
  const ignoresPresses = useIgnoredAfterChange(isStopButton);
  const word = useButtonWord(phase);
  const { closingNotice, isInPlace, isDelayed } = useNoticeMotion(notice, props.chatKey);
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
    // So that Enter sends. On a phone the keyboard would open over the files.
    if (!hasCoarsePointer()) field.current?.focus();
  }

  function pressLedge(event: MouseEvent) {
    const pressed = event.target as Element;
    // A control takes the focus, so a phone's keyboard closes and what it opens has the screen.
    if (pressed === field.current || pressed.closest(TAKES_FOCUS)) return;
    // Keeps the focus in the field, so a phone's keyboard does not close and open again.
    event.preventDefault();
    if (pressed.closest('button') || !pressed.closest('.ledge-column')) return;
    field.current?.focus();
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
              key={props.chatKey}
              className="ledge-notice"
              data-tone={notice.tone}
              data-in-place={isInPlace || undefined}
              data-delayed={isDelayed || undefined}
              aria-live={notice.isSaidByStatusLine ? 'off' : undefined}
              role={isAlert ? 'alert' : undefined}
            >
              <NoticeContents notice={notice} />
            </div>
          )}
        </div>
        {closingNotice && (
          <div className="ledge-notice" data-tone={closingNotice.tone} data-closing="true" inert>
            <NoticeContents notice={closingNotice} />
          </div>
        )}
        <div className="ledge-contents">
          <label className="visually-hidden" htmlFor={fieldId}>
            Message
          </label>
          <div ref={area} className="ledge-words">
            {files && <div ref={rows}>{files.rows}</div>}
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
                onPaste={pasteFiles}
                aria-autocomplete={commandList && 'list'}
                aria-haspopup={commandList && 'listbox'}
                aria-controls={commandList?.listId}
                aria-activedescendant={commandList?.markedId}
              />
            </div>
          </div>
          <div className="ledge-row">
            {props.controls && <div className="ledge-controls">{props.controls}</div>}
            {files && (
              <FilesControl isLoaded={files.isLoaded} mayAdd={files.mayAdd} onChosen={addChosen} />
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
      </div>
    </form>
  );
}

function hasCoarsePointer() {
  return window.matchMedia('(pointer: coarse)').matches;
}

/**
 * Scrolls the area of the rows and the words. After files were added it stands at its end, with the
 * newest file and the words in view. The row of a file that failed comes into view, but not while
 * the owner writes.
 */
function useRowsInView(chosen: ChosenFile[], field: RefObject<HTMLTextAreaElement | null>) {
  const area = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const keysBefore = useRef<string[]>([]);
  const alertsBefore = useRef<Element[]>([]);
  const stopKeeping = useRef(() => {});

  /** Rows grow as they come, so what is to be seen is shown again at every height. */
  const keepInView = useCallback((row: Element | undefined) => {
    stopKeeping.current();
    if (!area.current || !rows.current) return;
    const scrolled = area.current;
    const show = () => (row ? scrollToRow(scrolled, row) : scrollToEnd(scrolled));
    show();
    const growing = new ResizeObserver(show);
    growing.observe(rows.current);
    const timer = setTimeout(() => {
      show();
      growing.disconnect();
    }, KEEP_IN_VIEW_MILLISECONDS);
    stopKeeping.current = () => {
      clearTimeout(timer);
      growing.disconnect();
    };
  }, []);

  useEffect(() => () => stopKeeping.current(), []);

  useLayoutEffect(() => {
    const isAdded = chosen.some(({ key }) => !keysBefore.current.includes(key));
    keysBefore.current = chosen.map(({ key }) => key);
    // Only a failure that is news is an alert, and each has an element of its own.
    const alerts = Array.from(rows.current?.querySelectorAll('[role="alert"]') ?? []);
    const newAlert = alerts.find((alert) => !alertsBefore.current.includes(alert));
    alertsBefore.current = alerts;

    const failedRow = newAlert?.closest('li') ?? undefined;
    if (failedRow && document.activeElement !== field.current) keepInView(failedRow);
    else if (isAdded) keepInView(undefined);
  }, [chosen, field, keepInView]);

  return { area, rows };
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

function NoticeContents({ notice }: { notice: Notice }) {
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
        {notice.action && <NoticeButton {...notice.action} />}
      </div>
    </div>
  );
}

function NoticeButton({ label, onPress, busyWord }: NonNullable<Notice['action']>) {
  if (busyWord === undefined) {
    return (
      <button type="button" className="quiet-button" aria-disabled={false} onClick={onPress}>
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
function useNoticeMotion(notice: Notice | undefined, chatKey: string) {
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
