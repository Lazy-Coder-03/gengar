import { type MouseEvent, type ReactNode, useEffect, useState } from 'react';
import { AlertMark } from './alert-mark.tsx';
import type { ShownMessage } from './types.ts';
import './messages.css';

const SKELETON_WAIT_MILLISECONDS = 300;

type MessageProps = { role: ShownMessage['role']; children: ReactNode };

export function Message({ role, children }: MessageProps) {
  return (
    <article className="messages-message" data-role={role}>
      <h2 className="visually-hidden">{role === 'user' ? 'You' : 'Gengar'}</h2>
      {children}
    </article>
  );
}

// A button that leaves the page on its press would take the focus with it. These buttons are shown
// inside MessageList, whose focusable box is `.message-list`.
function keepFocusInList(event: MouseEvent) {
  event.currentTarget.closest<HTMLElement>('.message-list')?.focus();
}

function FailureLine({ sentence }: { sentence: string }) {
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

// The server's sentences come without a full stop.
function failureSentence(message: ShownMessage) {
  const whatHappened = message.text === '' ? 'No reply.' : 'The reply broke off.';
  if (!message.error) return whatHappened;
  return `${whatHappened} ${message.error}.`;
}

type ReplyStatusProps = { message: ShownMessage; connectionLost: boolean; onNewChat(): void };

// The one line under a reply that says how it stands. A reply that is done has none.
export function ReplyStatus({ message, connectionLost, onNewChat }: ReplyStatusProps) {
  const { status } = message;

  if (status === 'running') {
    if (connectionLost) {
      return (
        <p className="messages-status">
          Connection lost. The reply carries on, and this page is reconnecting.
        </p>
      );
    }
    if (message.text !== '') return null;
    return <p className="messages-status">Working</p>;
  }
  if (status === 'stopped') return <p className="messages-status">Stopped</p>;
  if (status === 'interrupted') {
    return <p className="messages-status">Cut off when the server restarted.</p>;
  }
  if (status === 'failed') return <FailureLine sentence={failureSentence(message)} />;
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
  state: 'new' | 'loading' | 'not-loaded' | 'missing';
  onRetry(): void;
  onNewChat(): void;
};

// What the message list shows while it has no messages.
export function ChatState({ state, onRetry, onNewChat }: ChatStateProps) {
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
  return (
    <>
      <p className="messages-missing">This chat does not exist.</p>
      <NewChatButton onNewChat={onNewChat} />
    </>
  );
}
