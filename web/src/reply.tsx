import { type MouseEvent, type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { AlertMark } from './alert-mark.tsx';
import { useAlwaysAllowStep } from './always-allow-step-state.ts';
import { CommandCard } from './command-card.tsx';
import { cardKind, waitingCommands } from './command-card-state.ts';
import { DecidedCommand } from './decided-command.tsx';
import { LoopLine } from './loop-line.tsx';
import { Marker } from './marker.tsx';
import { isUnderWay } from './memory-saves.ts';
import { ReplyStatus } from './messages.tsx';
import { RememberedLine } from './remembered-line.tsx';
import { ReminderLine } from './reminder-line.tsx';
import {
  type FormattingWork,
  formattingWork,
  mostParsingWork,
  ReplyMarkdown,
} from './reply-markdown.tsx';
import {
  findToolCall,
  linesUnderSteps,
  type ReadMemories,
  type ReplyPart,
  replyParts,
} from './reply-parts.ts';
import { type Explanations, hasExplanation } from './step-details.tsx';
import { StepLine } from './step-line.tsx';
import type { StepLine as StepLineOfRun } from './step-lines.ts';
import { compactionSentence } from './step-words.ts';
import type { Command, Decision, MemorySave, ShownMessage, ToolCall } from './types.ts';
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
  | 'readStep'
>;

/** The explanations of the steps the owner opens. */
export type StepExplaining = Explanations & Pick<ReturnType<typeof useChat>, 'openStepExplanation'>;

type ReplyProps = {
  message: ShownMessage;
  chat: ReplyChat;
  // Without them no step has an explanation.
  explanations?: StepExplaining;
  // Without them a memory that was saved is a step line. An unchanged save that stays the same
  // object is not drawn again, as long as `onUndo` and `onAnswerPin` stay the same too.
  memories?: ReadMemories & {
    onUndo?(save: MemorySave): void;
    onAnswerPin?(save: MemorySave, isPinned: boolean): void;
    // One for all replies of the page.
    linesChangedAt: RefObject<number>;
  };
  // Opens one reminder within the page, or all of them. Without it their links load the page anew.
  onOpenReminders?(reminderId?: string): void;
  // The same with loops.
  onOpenLoops?(loopId?: string): void;
  onNewChat(): void;
  // For a failed reply whose message can be put in the box again.
  onEditAgain?(): void;
};

export function Reply(props: ReplyProps) {
  const { message, chat, explanations, memories, onNewChat, onEditAgain } = props;
  const { text, status } = message;
  const { connectionLost } = chat;
  // The only place where the page asks for the explanation of a step by itself, which can be paid.
  const opened = useOpenedSteps((step) => {
    if (hasExplanation(step)) explanations?.openStepExplanation(step.id);
  });
  const allowedStepIds = stepsOfCommands(chat.messages, 'used');
  const alwaysAllowedStepIds = stepsOfCommands(chat.messages, 'always_allowed');
  const partsInput = { allowedStepIds, runEnds: opened.runEnds, memories };
  const parts = replyParts(message, partsInput);
  const linesUnder = linesUnderSteps(message, partsInput);
  const lines = parts.flatMap((part) => (part.kind === 'steps' ? part.lines : []));
  const textParts = parts.filter((part) => part.kind === 'text');
  const lastText = textParts.at(-1);
  const readLength = useWholeLength(message, lastText?.start ?? 0);
  const plainKeys = usePlainParts(textParts);
  const stepsUnder = stepsByParent(linesUnder);
  const endsWithStepLine = parts.at(-1)?.kind === 'steps';
  const endsWithMemory = parts.at(-1)?.kind === 'memory';
  const { hasWords, tellShown } = useHasWords(parts, lastText?.key);
  const isRunning = status === 'running';
  const isCutShort = isRunning && (connectionLost || chat.phase === 'stopping');
  // Only a reply that ends by itself lets its last words flow.
  const endsAtOnce = isCutShort || (!isRunning && status !== 'done');
  const isEnding = useIsEnding(status === 'done' && !hasWords && readLength < text.length);
  const awaitsFirstWord = !hasWords && !endsWithStepLine && (isRunning || isEnding);
  const isLastOfChat = chat.messages.at(-1)?.id === message.id;

  function drawRun(run: StepLineOfRun[]) {
    return run.map((line) => (
      <StepLine
        key={line.key}
        line={line}
        stepsUnder={stepsUnder}
        allowedStepIds={allowedStepIds}
        alwaysAllowedStepIds={alwaysAllowedStepIds}
        isOpen={opened.isLineOpen(line)}
        openRowIds={opened.stepIds}
        onPress={() => opened.pressLine(line, run)}
        onPressRow={opened.pressStep}
        readStep={chat.readStep}
        explanations={explanations}
        drawStepsUnder={(step) => linesUnder.get(step.id)?.flatMap(drawRun)}
      />
    ));
  }

  /** Whether the details of a step are in sight, in one of these lines or anywhere under them. */
  function isStepOpen(among: StepLineOfRun[], stepId: string): boolean {
    const openSteps = among.filter(opened.isLineOpen).flatMap(({ steps }) => steps);
    return openSteps.some(({ id }) => {
      if (!opened.stepIds.has(id)) return false;
      return id === stepId || isStepOpen(linesUnder.get(id)?.flat() ?? [], stepId);
    });
  }

  function hasRememberedLine(stepId: string) {
    return parts.some((part) => part.kind === 'memory' && part.stepId === stepId);
  }

  return (
    <>
      {parts.map((part, index) => {
        if (part.kind === 'command') {
          return <ReplyCommand key={part.key} command={part.command} chat={chat} />;
        }
        if (part.kind === 'steps') {
          return (
            // The list keeps the room of lines that fold while this says that the reply runs.
            <div
              key={part.key}
              ref={passFocusToList}
              className="reply-steps"
              data-running={isRunning || undefined}
            >
              {drawRun(part.lines)}
            </div>
          );
        }
        if (part.kind === 'marker') {
          return <Marker key={part.key} sentence={compactionSentence(part.step)} />;
        }
        if (part.kind === 'memory') {
          // Without the saves no part is a memory.
          if (!memories) return null;
          const press = part.save && memories.undoPresses?.get(part.save.id);
          const pin = part.save && memories.pins?.get(part.save.id);
          return (
            <RememberedLine
              key={part.key}
              ref={passFocusToList}
              save={part.save}
              isFromBefore={memories.endedAtOpening?.has(message.id)}
              onUndo={memories.onUndo}
              isUndoing={isUnderWay(press)}
              pin={pin?.shows}
              savingPin={pin?.saving}
              onAnswerPin={memories.onAnswerPin}
              notice={press && 'notice' in press ? press.notice : pin?.notice}
              linesChangedAt={memories.linesChangedAt}
            />
          );
        }
        if (part.kind === 'reminder') {
          return (
            <ReminderLine key={part.key} reminder={part.reminder} onOpen={props.onOpenReminders} />
          );
        }
        if (part.kind === 'loop') {
          return <LoopLine key={part.key} loop={part.loop} onOpen={props.onOpenLoops} />;
        }
        const isPlain = plainKeys.has(part.key);
        // Text that something follows is whole at once, so no word comes above a card or a line.
        if (index < parts.length - 1) {
          return <ReplyMarkdown key={part.key} text={part.text} isPlain={isPlain} endsAtOnce />;
        }
        return (
          <ReplyMarkdown
            key={part.key}
            text={part.text}
            isPlain={isPlain}
            readLength={Math.max(0, readLength - part.start)}
            isArriving={isRunning}
            endsAtOnce={endsAtOnce}
            onShown={tellShown}
          />
        );
      })}
      <ReplyStatus
        message={message}
        // Under a remembered line, as under a card, only the working line says that the reply runs.
        awaitsFirstWord={awaitsFirstWord || (isRunning && endsWithMemory)}
        endsWithStepLine={endsWithStepLine}
        isStepOpen={(stepId) => isStepOpen(lines, stepId)}
        hasRememberedLine={hasRememberedLine}
        connectionLost={connectionLost}
        onNewChat={onNewChat}
        onEditAgain={onEditAgain}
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

/**
 * What the owner opened in a reply, kept by the ids of steps, since lines come and go. `onOpenStep` is
 * told of each press that opens the details of a step.
 */
function useOpenedSteps(onOpenStep: (step: ToolCall) => void) {
  // The steps of the open lines of several, and the steps whose details are open.
  const [lineStepIds, setLineStepIds] = useState<ReadonlySet<string>>(new Set());
  const [stepIds, setStepIds] = useState<ReadonlySet<string>>(new Set());
  const [runEnds, setRunEnds] = useState<ReadonlySet<string>>(new Set());

  // The line of one step opens its details. When only one step of an open line is left, they open
  // only if its row was open: opening them can cost a paid request.
  function isLineOpen({ steps }: StepLineOfRun) {
    const openIds = steps.length === 1 ? stepIds : lineStepIds;
    return steps.some(({ id }) => openIds.has(id));
  }

  /** Later steps then form a run of their own, so no line on screen folds or grows. */
  function pressLine(line: StepLineOfRun, run: StepLineOfRun[]) {
    const last = run.at(-1)?.steps.at(-1);
    if (last) setRunEnds((ids) => new Set(ids).add(last.id));

    const [first, second] = line.steps;
    if (first && !second) {
      pressStep(first);
      return;
    }
    const isOpen = isLineOpen(line);
    setLineStepIds((ids) => {
      const changed = new Set(ids);
      for (const { id } of line.steps) {
        if (isOpen) changed.delete(id);
        else changed.add(id);
      }
      return changed;
    });
  }

  function pressStep(step: ToolCall) {
    if (!stepIds.has(step.id)) onOpenStep(step);
    setStepIds((ids) => {
      const changed = new Set(ids);
      if (!changed.delete(step.id)) changed.add(step.id);
      return changed;
    });
  }

  return { isLineOpen, stepIds, runEnds, pressLine, pressStep };
}

/** The steps that ran a command of this status. */
function stepsOfCommands(messages: ShownMessage[], commandStatus: string): Set<string> {
  const ids = new Set<string>();
  for (const { status, usedByToolCallId } of messages.flatMap(({ commands }) => commands)) {
    if (status === commandStatus && usedByToolCallId !== null) ids.add(usedByToolCallId);
  }
  return ids;
}

function stepsByParent(linesUnder: ReadonlyMap<string, StepLineOfRun[][]>) {
  const stepsUnder = new Map<string, ToolCall[]>();
  for (const [stepId, runs] of linesUnder) {
    stepsUnder.set(
      stepId,
      runs.flat().flatMap(({ steps }) => steps),
    );
  }
  return stepsUnder;
}

type KnownPart = { text: string; work: FormattingWork; isPlain: boolean };

/**
 * The text parts that take the reply over a limit, by their keys. A text counts only when it takes
 * a good part of the limit by itself, so a reply of many ordinary ones keeps its look. The sums go
 * from top to bottom, so a part turns no other plain above it.
 */
function usePlainParts(textParts: Extract<ReplyPart, { kind: 'text' }>[]): Set<string> {
  // One entry for each part, since working all of them out for each new word would take too long.
  const [knownParts] = useState(() => new Map<string, KnownPart>());
  const plainKeys = new Set<string>();
  // A text that has the reply to itself checks itself.
  if (textParts.length < 2) return plainKeys;

  let slowWork = 0;
  let countedWork = 0;
  for (const { key, text } of textParts) {
    const known = knownParts.get(key);
    const work = known?.text === text ? known.work : formattingWork(text);
    // What is plain stays so while it grows, or when a step cuts it.
    let isPlain = known?.isPlain === true && isBeginningOfOther(known.text, text);
    if (work.parsing > mostParsingWork / 4) {
      // The first one checks itself, and may do so with marks that are not closed yet.
      if (slowWork > 0 && slowWork + work.parsing > mostParsingWork) isPlain = true;
      slowWork += work.parsing;
    }
    if (work.withTables > mostParsingWork / 30) {
      if (countedWork + work.withTables > 2 * mostParsingWork) isPlain = true;
      countedWork += work.withTables;
    }
    knownParts.set(key, { text, work, isPlain });
    if (isPlain) plainKeys.add(key);
  }
  return plainKeys;
}

function isBeginningOfOther(one: string, other: string): boolean {
  return one.startsWith(other) || other.startsWith(one);
}

/**
 * Whether the text that flows has a word on screen. All of a text that something follows is there at
 * once. `tellShown` is for the last text alone.
 */
function useHasWords(parts: ReplyPart[], lastTextKey: string | undefined) {
  const [told, setTold] = useState<{ key: string | undefined; hasText: boolean }>();
  const tellShown = useCallback(
    (hasText: boolean) => setTold({ key: lastTextKey, hasText }),
    [lastTextKey],
  );
  const isFollowed = lastTextKey !== undefined && parts.at(-1)?.key !== lastTextKey;
  const hasWords = isFollowed || (told?.key === lastTextKey && told?.hasText === true);
  return { hasWords, tellShown };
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
  const pending = chat.decisions[id];
  const alwaysAllowStep = useAlwaysAllowStep(command, pending);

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
        pending={pending}
        notice={notice}
        isCommandWhole={isCommandWhole}
        onShowWholeCommand={showWholeCommand}
        alwaysAllowStep={alwaysAllowStep}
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

/** Lines that all go, as when a card takes the place of the only one, leave the focus in the list. */
function passFocusToList(lines: HTMLDivElement) {
  // React runs what this returns while the lines are still in the page, and before that of each.
  return () => {
    if (!lines.contains(document.activeElement)) return;
    lines.closest<HTMLElement>('.message-list')?.focus({ preventScroll: true });
  };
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
