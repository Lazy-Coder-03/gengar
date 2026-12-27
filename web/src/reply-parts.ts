import { cardKind } from './command-card-state.ts';
import { type StepLine, stepLines } from './step-lines.ts';
import type { Command, ShownMessage, ToolCall } from './types.ts';

export type ReplyPart =
  // `start` is where the piece begins in the whole text.
  | { kind: 'text'; key: string; text: string; start: number }
  | { kind: 'command'; key: string; command: Command }
  | { kind: 'steps'; key: string; lines: StepLine[] }
  | { kind: 'marker'; key: string; step: ToolCall };

type PartsInput = {
  // The steps that ran a command the owner allowed.
  allowedStepIds: ReadonlySet<string>;
  // The steps after which a run of step lines ends.
  runEnds: ReadonlySet<string>;
};

/**
 * Cuts a reply where its steps began. A step has a line there, or the card of the command it asked
 * for, or the marker of a compaction. Text that only grows changes the last piece alone.
 */
export function replyParts(message: ShownMessage, input: PartsInput): ReplyPart[] {
  const { text, toolCalls, commands } = message;
  const { cardsAfterStep, withoutPlace } = placedCards(toolCalls, commands);
  const askingStepIds = stepsWithCard(commands);
  const isOutermost = (step: ToolCall) => step.parentToolCallId === null;
  const hasLine = (step: ToolCall) =>
    isOutermost(step) && !isCompaction(step) && !askingStepIds.has(step.id);
  const isMarker = (step: ToolCall) => isOutermost(step) && isCompaction(step);
  const steps = toolCalls.filter(
    (step) => hasLine(step) || isMarker(step) || cardsAfterStep.has(step.id),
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
    if (cardsHere.length > 0 || input.runEnds.has(step.id)) endRun();
    for (const command of cardsHere) cards.add(command);
  }
  addTextUpTo(text.length);
  endRun();
  endCards();
  for (const command of withoutPlace) addCard(command);
  return parts;
}

/**
 * The lines of the steps directly under each step, by the id of that step, and each of its runs
 * apart. A step with a card has none here, since a card never stands in something that closes.
 */
export function linesUnderSteps(message: ShownMessage, input: PartsInput) {
  const askingStepIds = stepsWithCard(message.commands);
  const runsUnder = new Map<string, ToolCall[][]>();
  for (const step of message.toolCalls) {
    if (step.parentToolCallId === null || isCompaction(step)) continue;
    const runs = runsUnder.get(step.parentToolCallId) ?? [[]];
    runsUnder.set(step.parentToolCallId, runs);
    if (!askingStepIds.has(step.id)) runs.at(-1)?.push(step);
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
