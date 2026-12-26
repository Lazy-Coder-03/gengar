import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AlertMark } from './alert-mark.tsx';
import type { LedgePhase, Notice } from './types.ts';
import './ledge.css';

const IGNORE_PRESSES_MILLISECONDS = 400;
const SENDING_WORD_MILLISECONDS = 200;
// As long as the motion token `feedback`.
const NOTICE_CLOSES_MILLISECONDS = 180;
const PLACEHOLDER = 'Write a message';
const TAKES_NOTHING = 'Nothing can be sent here';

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

// The message box: its notice, the field, and a row with the controls and the one main button. Its
// edge shows whether a reply runs.
export function Ledge(props: LedgeProps) {
  const { text, phase, takesNothing = false, commandList } = props;
  const notice = takesNothing ? undefined : props.notice;
  const placeholder = takesNothing ? TAKES_NOTHING : PLACEHOLDER;
  const fieldId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const ready = phase === 'idle' && props.canSend && !takesNothing && text.trim() !== '';
  const canPress = phase === 'running' || ready;
  const isStopButton = phase === 'running' || phase === 'stopping';
  const ignoresPresses = useIgnoredAfterChange(isStopButton);
  const word = useButtonWord(phase);
  const { closingNotice, isInPlace, isDelayed } = useNoticeMotion(notice, props.chatKey);
  const isAlert = notice !== undefined && notice.tone !== 'plain';

  function pressButton() {
    if (ignoresPresses.current || !canPress) return;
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
    if (window.matchMedia('(pointer: coarse)').matches) return;
    event.preventDefault();
    if (ready) props.onSend();
  }

  function pressLedge(event: MouseEvent) {
    const pressed = event.target as Element;
    // A control takes the focus, so a phone's keyboard closes and what it opens has the screen.
    if (pressed === field.current || pressed.closest('.ledge-controls button')) return;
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
              aria-autocomplete={commandList && 'list'}
              aria-haspopup={commandList && 'listbox'}
              aria-controls={commandList?.listId}
              aria-activedescendant={commandList?.markedId}
            />
          </div>
          <div className="ledge-row">
            {props.controls && <div className="ledge-controls">{props.controls}</div>}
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
