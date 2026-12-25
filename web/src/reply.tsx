import { type MouseEvent, useCallback, useEffect, useRef, useState } from 'react';
import { AlertMark } from './alert-mark.tsx';
import { CommandCard } from './command-card.tsx';
import { cardKind, waitingCommands } from './command-card-state.ts';
import { DecidedCommand } from './decided-command.tsx';
import { ReplyStatus } from './messages.tsx';
import { mostParsingWork, parsingWork, ReplyMarkdown } from './reply-markdown.tsx';
import { findToolCall, type ReplyPart, replyParts } from './reply-parts.ts';
import { StepLine } from './step-line.tsx';
import type { Command, Decision, ShownMessage, ToolCall } from './types.ts';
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
  const allowedStepIds = stepsOfAllowedCommands(chat.messages);
  const parts = replyParts(message, { allowedStepIds, runEnds: new Set() });
  const textParts = parts.filter((part) => part.kind === 'text');
  const readLength = useWholeLength(message, textParts.at(-1)?.start ?? 0);
  const plainKeys = slowPartsOverLimit(textParts);
  const stepsUnder = countStepsUnder(message.toolCalls);
  const endsWithStepLine = parts.at(-1)?.kind === 'steps';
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
        if (part.kind === 'steps') {
          return (
            <div key={part.key} className="reply-steps">
              {part.lines.map((line) => (
                <StepLine key={line.key} line={line} stepsUnder={stepsUnder} />
              ))}
            </div>
          );
        }
        const isPlain = plainKeys.has(part.key);
        // Text that something follows is whole at once, so no word comes above a card or a line.
        if (index < parts.length - 1) {
          return (
            <ReplyMarkdown
              key={part.key}
              text={part.text}
              isPlain={isPlain}
              endsAtOnce
              onShown={setHasWords}
            />
          );
        }
        return (
          <ReplyMarkdown
            key={part.key}
            text={part.text}
            isPlain={isPlain}
            readLength={Math.max(0, readLength - part.start)}
            isArriving={isRunning}
            endsAtOnce={endsAtOnce}
            onShown={setHasWords}
          />
        );
      })}
      <ReplyStatus
        message={message}
        awaitsFirstWord={!hasWords && !endsWithStepLine && (isRunning || isEnding)}
        endsWithStepLine={endsWithStepLine}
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
 * How much of the text does not flow: what was read from the server, and what was there before the
 * last text part got a new start. A step cuts the text, and words already on screen would flow a
 * second time after it.
 */
function useWholeLength({ text, readLength }: ShownMessage, lastTextStart: number) {
  const [last, setLast] = useState({ lastTextStart, textLength: text.length, wholeLength: 0 });
  const isCut = last.lastTextStart !== lastTextStart;
  if (isCut || last.textLength !== text.length) {
    const wholeLength = isCut ? last.textLength : last.wholeLength;
    setLast({ lastTextStart, textLength: text.length, wholeLength });
  }
  return Math.max(readLength, last.wholeLength);
}

function stepsOfAllowedCommands(messages: ShownMessage[]): Set<string> {
  const ids = new Set<string>();
  for (const { status, usedByToolCallId } of messages.flatMap(({ commands }) => commands)) {
    if (status === 'used' && usedByToolCallId !== null) ids.add(usedByToolCallId);
  }
  return ids;
}

function countStepsUnder(toolCalls: ToolCall[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { parentToolCallId } of toolCalls) {
    if (parentToolCallId === null) continue;
    counts.set(parentToolCallId, (counts.get(parentToolCallId) ?? 0) + 1);
  }
  return counts;
}

/**
 * The parts that take the reply over the limit of one text. Only slow parts are added up, so a
 * reply of many ordinary ones keeps its look.
 */
function slowPartsOverLimit(textParts: Extract<ReplyPart, { kind: 'text' }>[]): Set<string> {
  const keys = new Set<string>();
  let sum = 0;
  for (const [index, { key, text }] of textParts.entries()) {
    const isLast = index === textParts.length - 1;
    // Alone it checks itself, and it may do so with marks that are not closed yet.
    if (isLast && sum === 0) break;
    const work = parsingWork(text);
    if (work <= mostParsingWork / 4) continue;
    if (sum + work > mostParsingWork) keys.add(key);
    sum += work;
  }
  return keys;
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
