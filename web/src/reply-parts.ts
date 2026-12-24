import { cardKind } from './command-card-state.ts';
import type { Command, ShownMessage, ToolCall } from './types.ts';

export type ReplyPart =
  { kind: 'text'; key: string; text: string } | { kind: 'command'; key: string; command: Command };

type PlacedCard = { textPosition: number; command: Command };

/** Cuts a reply where its command cards stand. Text that only grows changes the last piece alone. */
export function replyParts({ text, toolCalls, commands }: ShownMessage): ReplyPart[] {
  const placed: PlacedCard[] = [];
  const withoutPlace: Command[] = [];
  for (const command of commands) {
    if (cardKind(command) === 'none') continue;
    const step = outermostStep(toolCalls, command.askedByToolCallId);
    if (step) placed.push({ textPosition: step.textPosition, command });
    else withoutPlace.push(command);
  }
  // Both sorts leave equal ones in the order of the commands.
  placed.sort((one, other) => one.textPosition - other.textPosition);
  withoutPlace.sort((one, other) => Date.parse(one.createdAt) - Date.parse(other.createdAt));

  const parts: ReplyPart[] = [];
  let textCount = 0;

  function addText(piece: string) {
    if (piece.trim() === '') return;
    parts.push({ kind: 'text', key: `text-${textCount}`, text: piece });
    textCount += 1;
  }

  function addCard(command: Command) {
    parts.push({ kind: 'command', key: `command-${command.id}`, command });
  }

  let pieceStart = 0;
  for (const { textPosition, command } of placed) {
    // Never before the last cut: slice would count a negative position from the end.
    const pieceEnd = wholeCharacterEnd(text, Math.max(textPosition, pieceStart));
    addText(text.slice(pieceStart, pieceEnd));
    addCard(command);
    pieceStart = pieceEnd;
  }
  addText(text.slice(pieceStart));
  for (const command of withoutPlace) addCard(command);
  return parts;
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

// An emoji can be two units long, and a cut between them would show neither half.
function wholeCharacterEnd(text: string, position: number): number {
  const isInsidePair = /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(
    text.slice(position - 1, position + 1),
  );
  return isInsidePair ? position + 1 : position;
}
