import { createContext } from 'react';
import { formattedDate } from './formatted-date.ts';
import type { Command, ShownMessage, ToolCall } from './types.ts';

/** Whether the cards stand in the run of a loop, and not in a chat of the owner. */
export const InLoopRun = createContext(false);

/** What stands in the reply for a command. Only one that is `waiting` may offer Allow and Deny. */
export function cardKind(command: Command): 'waiting' | 'cannot-run' | 'decided' | 'none' {
  if (command.status === 'always_allowed') return 'none';
  // A status this page does not know may never offer Allow, so it counts as decided.
  if (command.status !== 'waiting') return 'decided';
  return command.cannotRunMessage === null && !command.loopClosed ? 'waiting' : 'cannot-run';
}

/** Why a command that waits can never be allowed. A command with sudo never could be. */
export function whyItCannotRun({ cannotRunMessage, loopClosed }: Command): string {
  if (cannotRunMessage !== null) return cannotRunMessage;
  switch (loopClosed) {
    case 'ended':
      return 'The loop has ended';
    case 'deleted':
      return 'The loop was deleted';
    default:
      return 'This run has ended';
  }
}

/** The commands a person can decide about, in the order of the chat. */
export function waitingCommands(messages: ShownMessage[]): Command[] {
  const commands = messages.flatMap((message) => message.commands);
  return commands.filter((command) => cardKind(command) === 'waiting');
}

/** Whether there is anything to read in a text of the server, which can be missing or blank. */
export function hasWords(text: string | null | undefined): text is string {
  return Boolean(text?.trim());
}

type AllowInput = {
  isChatBusy: boolean;
  isOtherDecisionPending: boolean;
  hasExplanation: boolean;
  isCommandCut: boolean;
};

/** Why Allow cannot be pressed, or nothing when it can. */
export function allowBlockedSentence(input: AllowInput): string | undefined {
  if (input.isChatBusy) return 'You can allow it once the reply has ended.';
  if (input.isOtherDecisionPending) {
    return 'You can allow it once your other decision has arrived.';
  }
  if (!input.hasExplanation) return 'You can allow it once there is an explanation.';
  if (input.isCommandCut) return 'Show the whole command before you allow it.';
  return undefined;
}

type AlwaysAllowRowInput = Pick<Command, 'canAlwaysAllow' | 'isAlwaysAllowed' | 'waitsBecause'> & {
  // The decision about this command is on its way.
  isDecisionPending: boolean;
  blockedSentence: string | undefined;
  isInRun?: boolean; // of a loop, whose card names no chat
};

/** What the row under Deny and Allow holds: a sentence, the offer of Always allow, or nothing. */
export function alwaysAllowRow(input: AlwaysAllowRowInput): {
  sentence?: string;
  isOffered: boolean;
} {
  if (input.isDecisionPending) return { isOffered: false };
  if (input.blockedSentence !== undefined) {
    return { sentence: input.blockedSentence, isOffered: false };
  }
  if (!input.canAlwaysAllow) {
    return { sentence: whyNotOffered(input.waitsBecause, input.isInRun), isOffered: false };
  }
  if (input.isAlwaysAllowed) {
    return {
      sentence: 'You always allow this command now, but this one asked before that.',
      isOffered: false,
    };
  }
  return { isOffered: true };
}

// Sudo and protected services can never be always allowed. With any other reason only the chat or
// the run can be what stands in the way, also when the command began to wait before code was read.
function whyNotOffered(waitsBecause: string | null, isInRun = false): string {
  switch (waitsBecause) {
    case 'code_was_read':
    case 'delete':
    case 'send':
    case 'asked_by_agent':
      return `It cannot be always allowed in a ${isInRun ? 'run' : 'chat'} that has read code.`;
    default:
      return 'A command like this always asks.';
  }
}

/** Why a command waits. The warning of a protected service is on the card, unless it is missing. */
export function whyItWaits(
  waitsBecause: string | null,
  hasWarning = true,
  isInRun = false,
): string | undefined {
  switch (waitsBecause) {
    case 'delete':
      return 'It waits because it may delete files or lose work. It may do more than that.';
    case 'send':
      return 'It waits because it may send mail.';
    case 'sudo':
      return 'It waits because it asks for administrator rights. It may do more than that.';
    case 'code_was_read':
      if (isInRun) {
        return 'It waits because this run has read code from a repository. Every command in it asks first.';
      }
      return 'It waits because this chat has read code from a repository. Every command here asks first until the chat is cleared.';
    case 'asked_by_agent':
      return 'It waits because Gengar’s own check left the decision to you.';
    case 'protected_service':
      if (!hasWarning) return 'It waits for your decision.';
      return 'It waits because of the warning below. It may do more than that.';
    case null:
      return undefined;
    default:
      return 'It waits for your decision.';
  }
}

// As many as a waiting card shows before it cuts the command.
const LINES_SHOWN = 12;
// One line can be as long as the whole command, most of it blanks.
const CHARACTERS_UNMENTIONED = 500;

/**
 * Said beside the buttons of a long command: they can stand far below its first lines, and once it
 * is shown whole nothing else there tells its length. Characters are code points, so a blank counts
 * and an emoji made of several counts more than one. A line break is none.
 */
export function longCommandSentence(command: string): string | undefined {
  const lines = command.replace(/\n$/, '').split('\n').length;
  const characters = [...command.replaceAll('\n', '')].length;
  const format = new Intl.NumberFormat('en-US');
  const lengths: string[] = [];
  if (lines > LINES_SHOWN) lengths.push(`${format.format(lines)} lines`);
  if (characters > CHARACTERS_UNMENTIONED) lengths.push(`${format.format(characters)} characters`);
  if (lengths.length === 0) return undefined;
  return `The command has ${lengths.join(' and ')}.`;
}

export function timeLimit(timeout: number | null): string | undefined {
  if (typeof timeout !== 'number') return undefined;
  if (!Number.isInteger(timeout) || timeout < 1000) return timeLimitIn('millisecond', timeout);
  if (timeout >= 120_000 && timeout % 60_000 === 0) return timeLimitIn('minute', timeout / 60_000);
  return timeLimitIn('second', timeout / 1000);
}

function timeLimitIn(unit: 'minute' | 'second' | 'millisecond', value: number): string {
  // Written as the sentence around it is: elsewhere 1.234 is more than a thousand.
  const format = new Intl.NumberFormat('en-US', {
    style: 'unit',
    unit,
    unitDisplay: 'long',
    maximumFractionDigits: 20, // else a value is rounded
  });
  return `Time limit: ${format.format(value)}`;
}

const RUNS_WITHOUT_ASKING = 'You always allow it, so it runs without asking.';

type DecidedInput = { isReplyRunning: boolean; now: Date };

/** What was decided about a command, and what is known to have come of it. */
export function decidedLine(
  command: Command,
  usedBy: ToolCall | undefined,
  { isReplyRunning, now }: DecidedInput,
): { decision: string; outcome: string } {
  const when = decidedWhen(command.decidedAt, now);
  const allowed = `You allowed this command${when}.`;
  // How things stand now, whatever was decided then.
  const end = command.isAlwaysAllowed ? ` ${RUNS_WITHOUT_ASKING}` : '';

  switch (command.status) {
    case 'denied':
      return { decision: `You denied this command${when}.`, outcome: `It did not run.${end}` };
    case 'allowed': {
      const outcome = allowedOutcome(command.isAlwaysAllowed, isReplyRunning);
      return { decision: allowed, outcome: outcome + end };
    }
    case 'used':
      return { decision: allowed, outcome: usedOutcome(usedBy, isReplyRunning) + end };
    default:
      return {
        decision: 'This command no longer waits.',
        outcome: 'This page does not know what came of it.',
      };
  }
}

function allowedOutcome(isAlwaysAllowed: boolean, isReplyRunning: boolean): string {
  if (isReplyRunning) return 'It has not run yet.';
  // Within 5 minutes the next reply can still use this approval. After that a run is a command of
  // its own, and this one stays `allowed` for good.
  if (isAlwaysAllowed) return 'It has not run.';
  return 'It has not run, and it can run only within 5 minutes of that.';
}

function usedOutcome(usedBy: ToolCall | undefined, isReplyRunning: boolean): string {
  if (usedBy?.status === 'done') return 'It ran.';
  if (usedBy?.status === 'failed') return 'It failed. It may have run in part, or not at all.';
  // A step still running after its reply has ended was cut off.
  if (usedBy?.status === 'running' && isReplyRunning) return 'Gengar is working on it.';
  return 'It is not known whether it ran.';
}

// Begins with a space, so that a decision without a time leaves no gap.
function decidedWhen(decidedAt: string | null, now: Date): string {
  if (decidedAt === null) return '';
  const decided = new Date(decidedAt);
  // Intl throws on a time that cannot be read, which would take the whole page down.
  if (Number.isNaN(decided.getTime())) return '';

  const time = formattedDate(decided, { hour: 'numeric', minute: '2-digit' });
  if (decided.toDateString() === now.toDateString()) return ` at ${time}`;
  return ` on ${formattedDate(decided, { day: 'numeric', month: 'short' })} at ${time}`;
}
