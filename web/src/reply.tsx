import { type MouseEvent, useCallback, useEffect, useRef, useState } from 'react';
import { AlertMark } from './alert-mark.tsx';
import { CommandCard } from './command-card.tsx';
import { cardKind, waitingCommands } from './command-card-state.ts';
import { DecidedCommand } from './decided-command.tsx';
import { ReplyStatus } from './messages.tsx';
import { ReplyMarkdown } from './reply-markdown.tsx';
import { findToolCall, replyParts } from './reply-parts.ts';
import type { Command, Decision, ShownMessage } from './types.ts';
import type { useChat } from './use-chat.ts';
import './reply.css';

// Within this time after a reply's end all its words are on screen.
const LAST_WORDS_MILLISECONDS = 500;

/** What a reply and its cards need of the chat they stand in. */
export type ReplyChat = Pick<
  ReturnType<typeof useChat>,
  | 'messages'
  | 'phase'
  | 'connectionLost'
  | 'commandRead'
  | 'retryCommandRead'
  | 'explanations'
  | 'askExplanation'
  | 'decisions'
  | 'commandNotices'
  | 'decide'
>;

type ReplyProps = {
  message: ShownMessage;
  chat: ReplyChat;
  onNewChat(): void;
};

export function Reply({ message, chat, onNewChat }: ReplyProps) {
  const { text, status } = message;
  const { connectionLost } = chat;
  const parts = replyParts(message);
  const cardCount = parts.filter(({ kind }) => kind === 'command').length;
  const readLength = useWholeLength(message, cardCount);
  const [hasWords, setHasWords] = useState(false);
  const isRunning = status === 'running';
  const isCutShort = isRunning && (connectionLost || chat.phase === 'stopping');
  // Only a reply that ends by itself lets its last words flow.
  const endsAtOnce = isCutShort || (!isRunning && status !== 'done');
  const isEnding = useIsEnding(status === 'done' && !hasWords && readLength < text.length);
  const isLastOfChat = chat.messages.at(-1)?.id === message.id;

  return (
    <>
      {parts.map((part, index) => {
        if (part.kind === 'command') {
          return <ReplyCommand key={part.key} command={part.command} chat={chat} />;
        }
        // Text that something follows is whole at once, so no word comes above a card.
        if (index < parts.length - 1) {
          return <ReplyMarkdown key={part.key} text={part.text} endsAtOnce onShown={setHasWords} />;
        }
        const partStart = text.length - part.text.length;
        return (
          <ReplyMarkdown
            key={part.key}
            text={part.text}
            readLength={Math.max(0, readLength - partStart)}
            isArriving={isRunning}
            endsAtOnce={endsAtOnce}
            onShown={setHasWords}
          />
        );
      })}
      <ReplyStatus
        message={message}
        awaitsFirstWord={!hasWords && (isRunning || isEnding)}
        connectionLost={connectionLost}
        onNewChat={onNewChat}
      />
      {isLastOfChat && chat.commandRead === 'failed' && (
        <CommandNotLoaded onRetry={chat.retryCommandRead} />
      )}
    </>
  );
}

/**
 * How much of the text does not flow: what was read from the server, and what was there when a card
 * came. A new card cuts the text, and words already on screen would flow a second time after it.
 */
function useWholeLength({ text, readLength }: ShownMessage, cardCount: number) {
  const [last, setLast] = useState({ cardCount, length: 0 });
  if (last.cardCount !== cardCount) setLast({ cardCount, length: text.length });
  return Math.max(readLength, last.length);
}

/** A short reply can end before its first word is on screen. One of marks alone never shows a word. */
function useIsEnding(hasEndedUnseen: boolean) {
  const [isOver, setIsOver] = useState(false);
  useEffect(() => {
    if (!hasEndedUnseen) return;
    const timer = setTimeout(() => setIsOver(true), LAST_WORDS_MILLISECONDS);
    return () => clearTimeout(timer);
  }, [hasEndedUnseen]);
  return hasEndedUnseen && !isOver;
}

/** One command where it was asked for. What was opened stays open once the command is decided. */
function ReplyCommand({ command, chat }: { command: Command; chat: ReplyChat }) {
  const { id } = command;
  const [isCommandWhole, setIsCommandWhole] = useState(false);
  const showWholeCommand = () => setIsCommandWhole(true);
  const keepFocusOnCard = useFocusKeptOnCard();
  const notice = chat.commandNotices[id];

  if (cardKind(command) === 'decided') {
    const isReplyRunning = chat.phase === 'running' || chat.phase === 'stopping';
    return (
      <div key="decided" ref={keepFocusOnCard} className="reply-card">
        <DecidedCommand
          command={command}
          usedBy={findToolCall(chat.messages, command.usedByToolCallId)}
          isReplyRunning={isReplyRunning}
          notice={notice}
          isCommandWhole={isCommandWhole}
          onShowWholeCommand={showWholeCommand}
        />
      </div>
    );
  }

  const waiting = waitingCommands(chat.messages);
  const index = waiting.findIndex((other) => other.id === id);
  const isOtherDecisionPending = Object.keys(chat.decisions).some((other) => other !== id);

  return (
    <div key="waiting" ref={keepFocusOnCard} className="reply-card">
      <CommandCard
        command={command}
        place={{ index, count: waiting.length }}
        isChatBusy={chat.phase !== 'idle'}
        isOtherDecisionPending={isOtherDecisionPending}
        explanation={chat.explanations[id]}
        onAskExplanation={() => chat.askExplanation(id)}
        pending={chat.decisions[id]}
        notice={notice}
        isCommandWhole={isCommandWhole}
        onShowWholeCommand={showWholeCommand}
        onDecide={(decision: Decision) => chat.decide(id, decision)}
      />
    </div>
  );
}

/** The decided card takes over the focus of the waiting one, whose buttons go with it. */
function useFocusKeptOnCard() {
  const hadFocus = useRef(false);
  // React runs what this returns while the card that goes is still in the page.
  return useCallback((place: HTMLDivElement) => {
    if (hadFocus.current) {
      place.querySelector<HTMLElement>('[role="group"]')?.focus({ preventScroll: true });
    }
    return () => {
      hadFocus.current = place.contains(document.activeElement);
    };
  }, []);
}

function CommandNotLoaded({ onRetry }: { onRetry(): void }) {
  function retry(event: MouseEvent) {
    // The button leaves on its press and would take the focus with it.
    event.currentTarget.closest<HTMLElement>('.message-list')?.focus();
    onRetry();
  }

  return (
    <div className="reply-notice">
      <p className="reply-notice-line" role="alert">
        <AlertMark />
        <span className="reply-notice-sentence">
          A command waits for your decision, but it did not load.
        </span>
      </p>
      <button type="button" className="quiet-button reply-notice-button" onClick={retry}>
        Try again
      </button>
    </div>
  );
}
