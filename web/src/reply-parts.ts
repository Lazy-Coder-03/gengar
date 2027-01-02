import { cardKind } from './command-card-state.ts';
import { type LoopOfStep, loopOfStep } from './loop-line-answer.ts';
import { type ReminderOfStep, reminderOfStep } from './reminder-line-answer.ts';
import { type StepLine, stepLines } from './step-lines.ts';
import type { Command, MemorySave, ShownMessage, ToolCall } from './types.ts';

/** The name of a step that saves a memory. */
export const REMEMBER = 'mcp__memory__remember';

export type ReplyPart =
  // `start` is where the piece begins in the whole text.
  | { kind: 'text'; key: string; text: string; start: number }
  | { kind: 'command'; key: string; command: Command }
  | { kind: 'steps'; key: string; lines: StepLine[] }
  | { kind: 'marker'; key: string; step: ToolCall }
  // Without a step when the reply has none for the save, and without a save while that is not known.
  | {
      kind: 'memory';
      key: string;
      stepId: string | undefined;
      save: MemorySave | undefined;
    }
  | { kind: 'reminder'; key: string; reminder: ReminderOfStep }
  | { kind: 'loop'; key: string; loop: LoopOfStep };

type MemoryPart = Extract<ReplyPart, { kind: 'memory' }>;
/** What stands for a step that is in no line of steps. */
type OwnLine = Extract<ReplyPart, { kind: 'memory' | 'reminder' | 'loop' }>;

export type ReadMemories = {
  // Of the whole chat, oldest first.
  saves: MemorySave[];
  // The finished steps whose saves are still to be read.
  unreadStepIds: ReadonlySet<string>;
  // The replies that had ended when the chat was opened. Without them none had.
  endedAtOpening?: ReadonlySet<string>;
  // What the presses on Undo have come to, by the ids of their saves. Without it none was pressed.
  undoPresses?: ReadonlyMap<string, UndoPress>;
  // What the answers on a suggested pin have come to, by the ids of their memories.
  pinPresses?: ReadonlyMap<string, PinPress>;
  // What the lines say of the pins of their memories, by the ids of the saves.
  pins?: ReadonlyMap<string, PinOfLine>;
};

export type UndoPress =
  // The answer is still to come. Once it is lost, the next read tells whether the save was undone.
  | { step: 'sent' | 'lost' }
  // The read that the refusal started is still to come, so that the line changes once.
  | { step: 'refused'; sentence: string; isUndone: boolean }
  // That read failed. The notice stays through the next one that is answered.
  | { step: 'refused-unread' | 'lost-unread'; notice: string }
  // The notice goes with the next read.
  | { step: 'told'; notice: string };

export type PinPress =
  // As with Undo. `isPinned` is the answer that was sent.
  | { step: 'sent' | 'lost'; isPinned: boolean }
  | { step: 'refused'; isPinned: boolean; sentence: string }
  | { step: 'lost-unread'; isPinned: boolean; notice: string }
  | { step: 'refused-unread'; notice: string }
  // The answer can be changed until the owner leaves the chat. A notice goes with the next read.
  | { step: 'answered'; notice?: string };

export type PinOfLine = {
  // The two buttons, or what is so now with the button for the other answer, or what is so alone.
  // Nothing while the read that a refusal started has failed.
  shows: 'offer' | 'answer' | 'pinned' | 'nothing';
  // The answer on its way.
  saving?: 'pinned' | 'not pinned';
  notice?: string;
};

type PartsInput = {
  // The steps that ran a command the owner allowed.
  allowedStepIds: ReadonlySet<string>;
  // The steps after which a run of step lines ends.
  runEnds: ReadonlySet<string>;
  // Without them a step that saved a memory is a step like any other.
  memories?: ReadMemories;
};

/**
 * Cuts a reply where its steps began. A step has a line there, or the card of the command it asked
 * for, or the marker of a compaction, or the memory it saved, or the reminder or the loop it set,
 * changed or deleted. Text that only grows changes the last text alone.
 */
export function replyParts(message: ShownMessage, input: PartsInput): ReplyPart[] {
  const { text, toolCalls, commands } = message;
  const { cardsAfterStep, withoutPlace } = placedCards(toolCalls, commands);
  const { ownLinesAfterStep, memoriesAtEnd, ownLineStepIds } = placedOwnLines(message, input);
  const askingStepIds = stepsWithCard(commands);
  const isOutermost = (step: ToolCall) => step.parentToolCallId === null;
  const hasLine = (step: ToolCall) =>
    isOutermost(step) &&
    !isCompaction(step) &&
    !askingStepIds.has(step.id) &&
    !ownLineStepIds.has(step.id);
  const isMarker = (step: ToolCall) => isOutermost(step) && isCompaction(step);
  const steps = toolCalls.filter(
    (step) =>
      hasLine(step) ||
      isMarker(step) ||
      cardsAfterStep.has(step.id) ||
      ownLinesAfterStep.has(step.id),
  );
  steps.sort((one, other) => one.textPosition - other.textPosition);

  const parts: ReplyPart[] = [];
  let textCount = 0;
  let pieceStart = 0;
  let run: ToolCall[] = [];
  let cards = new Set<Command>();

  function endRun() {
    const [first] = run;
    if (!first) return;
    const lines = stepLines(run, input.allowedStepIds);
    parts.push({ kind: 'steps', key: `steps-${first.id}`, lines });
    run = [];
  }

  function addCard(command: Command) {
    parts.push({ kind: 'command', key: `command-${command.id}`, command });
  }

  // Cards at one place stand in the order of the commands.
  function endCards() {
    if (cards.size === 0) return;
    for (const command of commands) if (cards.has(command)) addCard(command);
    cards = new Set();
  }

  function addTextUpTo(end: number) {
    const piece = text.slice(pieceStart, end);
    if (piece !== '') endCards();
    if (piece.trim() !== '') {
      endRun();
      parts.push({
        kind: 'text',
        key: `text-${textCount}`,
        text: ownCopy(piece),
        start: pieceStart,
      });
      textCount += 1;
    }
    pieceStart = end;
  }

  for (const step of steps) {
    // Never before the last cut: slice would count a negative position from the end.
    addTextUpTo(wholeCharacterEnd(text, Math.max(step.textPosition, pieceStart)));
    if (hasLine(step)) {
      endCards();
      run.push(step);
    }
    if (isMarker(step)) {
      endCards();
      endRun();
      parts.push({ kind: 'marker', key: `marker-${step.id}`, step });
    }
    const cardsHere = cardsAfterStep.get(step.id) ?? [];
    const ownLinesHere = ownLinesAfterStep.get(step.id);
    if (cardsHere.length > 0 || ownLinesHere || input.runEnds.has(step.id)) endRun();
    if (!ownLinesHere) {
      for (const command of cardsHere) cards.add(command);
      continue;
    }
    // In the order of their own steps, so that one that comes later stands below and moves nothing.
    for (const { id } of toolCalls) {
      for (const command of cardsHere) if (command.askedByToolCallId === id) cards.add(command);
      const ownLine = ownLinesHere.get(id);
      if (ownLine) {
        endCards();
        parts.push(ownLine);
      }
    }
  }
  addTextUpTo(text.length);
  endRun();
  endCards();
  for (const command of withoutPlace) addCard(command);
  parts.push(...memoriesAtEnd);
  return parts;
}

/**
 * The lines of the steps directly under each step, by the id of that step, and each of its runs
 * apart. A step with a card has none here, since a card never stands in something that closes, and
 * neither does a memory, a reminder or a loop.
 */
export function linesUnderSteps(message: ShownMessage, input: PartsInput) {
  const askingStepIds = stepsWithCard(message.commands);
  const { ownLineStepIds } = placedOwnLines(message, input);
  const runsUnder = new Map<string, ToolCall[][]>();
  for (const step of message.toolCalls) {
    if (step.parentToolCallId === null || isCompaction(step)) continue;
    const runs = runsUnder.get(step.parentToolCallId) ?? [[]];
    runsUnder.set(step.parentToolCallId, runs);
    const hasLine = !askingStepIds.has(step.id) && !ownLineStepIds.has(step.id);
    if (hasLine) runs.at(-1)?.push(step);
    if (input.runEnds.has(step.id)) runs.push([]);
  }

  const linesUnder = new Map<string, StepLine[][]>();
  for (const [stepId, runs] of runsUnder) {
    const filled = runs.filter((run) => run.length > 0);
    if (filled.length === 0) continue;
    linesUnder.set(
      stepId,
      filled.map((run) => stepLines(run, input.allowedStepIds)),
    );
  }
  return linesUnder;
}

/** The steps that asked for a command with a card. The card stands for the step. */
function stepsWithCard(commands: Command[]): Set<string | null> {
  const withCard = commands.filter((command) => cardKind(command) !== 'none');
  return new Set(withCard.map((command) => command.askedByToolCallId));
}

/** A compaction of the chat is stored as a step, and is nothing the agent did for the owner. */
export function isCompaction(step: ToolCall): boolean {
  return step.name === 'compact';
}

/** The cards by the outermost step they stand after, and those whose step is not in the reply. */
function placedCards(toolCalls: ToolCall[], commands: Command[]) {
  const cardsAfterStep = new Map<string, Command[]>();
  const withoutPlace: Command[] = [];
  for (const command of commands) {
    if (cardKind(command) === 'none') continue;
    const step = outermostStep(toolCalls, command.askedByToolCallId);
    if (step) cardsAfterStep.set(step.id, [...(cardsAfterStep.get(step.id) ?? []), command]);
    else withoutPlace.push(command);
  }
  // Equal ones stay in the order of the commands.
  withoutPlace.sort((one, other) => Date.parse(one.createdAt) - Date.parse(other.createdAt));
  return { cardsAfterStep, withoutPlace };
}

/**
 * The memories, the reminders and the loops of a reply by the outermost step they stand after and
 * then by their own, the memories at its end, and the steps they stand for.
 */
function placedOwnLines({ id: replyId, toolCalls }: ShownMessage, { memories }: PartsInput) {
  const ownLinesAfterStep = new Map<string, Map<string, OwnLine>>();
  const memoriesAtEnd: MemoryPart[] = [];
  const ownLineStepIds = new Set<string>();

  const saveOfStep = new Map<string, MemorySave>();
  for (const save of memories?.saves ?? []) {
    if (save.replyId !== replyId) continue;
    const step = toolCalls.find((toolCall) => toolCall.id === save.toolCallId);
    if (step && !saveOfStep.has(step.id)) saveOfStep.set(step.id, save);
    else {
      const key = `memory-save-${save.id}`;
      memoriesAtEnd.push({ kind: 'memory', key, stepId: undefined, save });
    }
  }

  for (const step of toolCalls) {
    const ownLine =
      memoryLine(step, saveOfStep.get(step.id), memories) ?? reminderLine(step) ?? loopLine(step);
    if (!ownLine) continue;
    ownLineStepIds.add(step.id);
    const place = outermostStep(toolCalls, step.id) ?? step;
    const ownLinesHere = ownLinesAfterStep.get(place.id) ?? new Map<string, OwnLine>();
    ownLinesAfterStep.set(place.id, ownLinesHere);
    ownLinesHere.set(step.id, ownLine);
  }
  return { ownLinesAfterStep, memoriesAtEnd, ownLineStepIds };
}

/** What the server stored decides, and not the status of the step. */
function memoryLine(
  step: ToolCall,
  save: MemorySave | undefined,
  memories: ReadMemories | undefined,
): MemoryPart | undefined {
  if (!memories) return undefined;
  const isUnread = step.status === 'running' || memories.unreadStepIds.has(step.id);
  if (!save && !(step.name === REMEMBER && isUnread)) return undefined;
  return { kind: 'memory', key: `memory-${step.id}`, stepId: step.id, save };
}

function reminderLine(step: ToolCall): OwnLine | undefined {
  const reminder = reminderOfStep(step);
  return reminder && { kind: 'reminder', key: `reminder-${step.id}`, reminder };
}

function loopLine(step: ToolCall): OwnLine | undefined {
  const loop = loopOfStep(step);
  return loop && { kind: 'loop', key: `loop-${step.id}`, loop };
}

/** Finds a step in any message, since the step that uses a command is in a later reply. */
export function findToolCall(messages: ShownMessage[], id: string | null): ToolCall | undefined {
  if (id === null) return undefined;
  for (const { toolCalls } of messages) {
    const found = toolCalls.find((toolCall) => toolCall.id === id);
    if (found) return found;
  }
  return undefined;
}

// A step under a subagent has the place of the subagent's own step.
function outermostStep(toolCalls: ToolCall[], id: string | null): ToolCall | undefined {
  let outermost: ToolCall | undefined;
  let nextId = id;
  const seen = new Set<string>();
  // Steps that name each other as parents would go round for ever.
  while (nextId !== null && !seen.has(nextId)) {
    seen.add(nextId);
    const step = toolCalls.find((toolCall) => toolCall.id === nextId);
    if (!step) break;
    outermost = step;
    nextId = step.parentToolCallId;
  }
  return outermost;
}

// A piece cut out by `slice` keeps the whole text it came from in memory. A drawn part would hold
// the text as it was at its end, so a long reply would be kept once for each of its steps.
function ownCopy(piece: string): string {
  return ` ${piece}`.slice(1);
}

// An emoji can be two units long, and a cut between them would show neither half.
function wholeCharacterEnd(text: string, position: number): number {
  const isInsidePair = /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(
    text.slice(position - 1, position + 1),
  );
  return isInsidePair ? position + 1 : position;
}
