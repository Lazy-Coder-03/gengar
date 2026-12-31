import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { AlertMark } from './alert-mark.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import { isCompaction } from './reply-parts.ts';
import { stepSubject } from './step-words.ts';
import type { ShownMessage } from './types.ts';
import { WorkingLine } from './working-line.tsx';
import './messages.css';

const SKELETON_WAIT_MILLISECONDS = 300;

type MessageProps = {
  role: ShownMessage['role'];
  // It was sent just now, or is the reply to that, and rises into place.
  isArriving?: boolean;
  // It was not sent, and fades out while its words are in the message box again.
  isLeaving?: boolean;
  children: ReactNode;
};

export function Message(props: MessageProps) {
  const { role, isArriving = false, isLeaving = false, children } = props;
  return (
    // The room it takes in the list, which it gives back while it leaves.
    <div className="messages-room">
      <article
        className="messages-message"
        data-role={role}
        data-arrived={isArriving || undefined}
        data-leaving={isLeaving || undefined}
        inert={isLeaving}
      >
        <h2 className="visually-hidden">{role === 'user' ? 'You' : 'Gengar'}</h2>
        {children}
      </article>
    </div>
  );
}

// A button that leaves the page on its press would take the focus with it. These buttons are shown
// inside MessageList, whose focusable box is `.message-list`.
export function keepFocusInList(event: MouseEvent) {
  event.currentTarget.closest<HTMLElement>('.message-list')?.focus();
}

export function FailureLine({ sentence }: { sentence: string }) {
  return (
    <p className="messages-failure" role="alert">
      <AlertMark />
      <span className="messages-failure-sentence">{sentence}</span>
    </p>
  );
}

function NewChatButton({ onNewChat }: { onNewChat(): void }) {
  function press(event: MouseEvent) {
    keepFocusInList(event);
    onNewChat();
  }

  return (
    <button type="button" className="quiet-button messages-button" onClick={press}>
      New chat
    </button>
  );
}

function EditAgainButton({ onEditAgain }: { onEditAgain(): void }) {
  const pressedAt = useRef(Number.NEGATIVE_INFINITY);

  // It stays after a press, so the second tap of a double tap would find the box full.
  function press() {
    if (isPressTooSoonAfter(pressedAt.current)) return;
    pressedAt.current = performance.now();
    onEditAgain();
  }

  // Else that second tap would take the focus out of the message box.
  function leaveFocus(event: MouseEvent) {
    if (isPressTooSoonAfter(pressedAt.current)) event.preventDefault();
  }

  return (
    <button
      ref={passFocusToList}
      type="button"
      className="quiet-button messages-button"
      onMouseDown={leaveFocus}
      onClick={press}
    >
      Edit and send again
    </button>
  );
}

/** For a button that goes without a press, as when another tab has sent the next message. */
function passFocusToList(button: HTMLButtonElement) {
  // React runs what this returns while the button is still in the page.
  return () => {
    if (document.activeElement !== button) return;
    button.closest<HTMLElement>('.message-list')?.focus({ preventScroll: true });
  };
}

// The server's sentences come without a full stop.
function failureSentence(message: ShownMessage) {
  const whatHappened = message.text === '' ? 'No reply.' : 'The reply broke off.';
  if (!message.error) return whatHappened;
  return `${whatHappened} ${message.error}.`;
}

/** Whether nothing but steps came after the text, such as the one whose card stands there. */
function endsWithStep({ text, toolCalls }: ShownMessage) {
  return toolCalls.some(({ textPosition }) => text.slice(textPosition).trim() === '');
}

type ReplyStatusProps = {
  message: ShownMessage;
  // Its first word is not on screen yet, which can be a moment after it came or the reply ended.
  awaitsFirstWord: boolean;
  // The lines of its steps are the last thing in it.
  endsWithStepLine: boolean;
  // Whether the details of a step are on screen.
  isStepOpen?(stepId: string): boolean;
  // Whether a remembered line tells of a step.
  hasRememberedLine?(stepId: string): boolean;
  connectionLost: boolean;
  onNewChat(): void;
  // Puts the message above a failed reply in the box again. Without it there is no button.
  onEditAgain?(): void;
};

/** Says what the last step line is about right now. It is as high as the working line. */
function LiveRow(props: Pick<ReplyStatusProps, 'message' | 'isStepOpen' | 'hasRememberedLine'>) {
  const { message, isStepOpen, hasRememberedLine } = props;
  const step = message.toolCalls.findLast(
    (one) => one.status === 'running' && !isCompaction(one) && !hasRememberedLine?.(one.id),
  );
  // Under its own open details its subject would look like the first of its result.
  if (!step || isStepOpen?.(step.id)) return <WorkingLine isStill={false} />;
  const { text, isFromAgent } = stepSubject(step);
  if (!isFromAgent) return <p className="messages-live-row">{text}</p>;
  return (
    <p className="messages-live-row">
      <span className="messages-live-subject" dir="ltr" translate="no">
        {text}
      </span>
    </p>
  );
}

// What stands under a reply's words and says how it goes. A reply that is done has nothing.
export function ReplyStatus(props: ReplyStatusProps) {
  const { message, awaitsFirstWord, endsWithStepLine, connectionLost, onNewChat } = props;
  const { onEditAgain } = props;
  const { status } = message;

  if (status === 'running' && endsWithStepLine && !connectionLost) {
    const { isStepOpen, hasRememberedLine } = props;
    return (
      <LiveRow message={message} isStepOpen={isStepOpen} hasRememberedLine={hasRememberedLine} />
    );
  }
  if (status === 'running' || awaitsFirstWord) {
    if (!connectionLost && !awaitsFirstWord && !endsWithStep(message)) return null;
    return (
      <>
        <WorkingLine isStill={connectionLost} />
        {connectionLost && (
          <p className="messages-status">
            Connection lost. The reply carries on, and this page is reconnecting.
          </p>
        )}
      </>
    );
  }
  if (status === 'stopped') return <p className="messages-status">Stopped</p>;
  if (status === 'interrupted' || status === 'failed') {
    return (
      <>
        {status === 'interrupted' ? (
          <p className="messages-status">Cut off when the server restarted.</p>
        ) : (
          <FailureLine sentence={failureSentence(message)} />
        )}
        {onEditAgain && <EditAgainButton onEditAgain={onEditAgain} />}
      </>
    );
  }
  if (status === 'end-not-saved') {
    return (
      <>
        <FailureLine sentence="The reply could not be saved yet. The server tries again when you send the next message here. A new chat works too." />
        <NewChatButton onNewChat={onNewChat} />
      </>
    );
  }
  return null;
}

// A quick load passes without a flash of grey blocks.
function SkeletonMessages() {
  const [isSlow, setIsSlow] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setIsSlow(true), SKELETON_WAIT_MILLISECONDS);
    return () => clearTimeout(timer);
  }, []);

  if (!isSlow) return null;
  return (
    <div aria-hidden="true">
      <div className="skeleton messages-skeleton-sent" />
      <div className="skeleton messages-skeleton-line" />
      <div className="skeleton messages-skeleton-line" />
    </div>
  );
}

type ChatStateProps = {
  state: 'new' | 'loading' | 'not-loaded' | 'missing' | 'deleted';
  // A text or files not sent went with the chat that is gone.
  isTextGone?: boolean;
  onRetry(): void;
  onNewChat(): void;
};

// What the message list shows while it has no messages.
export function ChatState({ state, isTextGone, onRetry, onNewChat }: ChatStateProps) {
  function retry(event: MouseEvent) {
    keepFocusInList(event);
    onRetry();
  }

  if (state === 'new') {
    return <p className="messages-new-chat">The reply keeps going while you are away.</p>;
  }
  if (state === 'loading') return <SkeletonMessages />;
  if (state === 'not-loaded') {
    return (
      <>
        <FailureLine sentence="This chat did not load." />
        <button type="button" className="quiet-button messages-button" onClick={retry}>
          Try again
        </button>
      </>
    );
  }
  const sentence = state === 'deleted' ? 'This chat was deleted.' : 'This chat does not exist.';
  return (
    <>
      <p className="messages-missing">{sentence}</p>
      {isTextGone && <p className="messages-text-gone">What you had not sent is gone too.</p>}
      <NewChatButton onNewChat={onNewChat} />
    </>
  );
}
