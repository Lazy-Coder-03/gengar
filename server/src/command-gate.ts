import { kindOfCommand } from './command-rules.ts';
import type { CommandGate } from './model.ts';
import { errorKind } from './replies.ts';
import { ReplyEndedError, type Store } from './store.ts';

// The stored step of a call leaves out an input that is too long. A command or a description past
// these limits could run without being shown.
export const COMMAND_CHARACTERS_LIMIT = 10_000;
const DESCRIPTION_CHARACTERS_LIMIT = 1_000;
// The model wrote the name, so it can be of any length.
const MEMBER_NAME_CHARACTERS_LIMIT = 50;

// The user decides on the text the page shows. These characters are not seen there, or change how
// the text around them looks. U+3164, for example, is a letter that shows nothing. A blank such as
// U+00A0 looks like a space, but the shell reads it as part of a word. How a private-use or an
// unassigned character looks depends on the fonts of the device.
export const UNSHOWN_CHARACTER =
  /(?![\n\t ])[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Z}\p{Default_Ignorable_Code_Point}\u2800\ufffc\u{1d159}]/u;

// Marks that stack on a letter are drawn over the lines above it. `\p{Mc}` is not counted, because
// those stand beside their letter, several of them in a Burmese word.
const STACKED_MARKS = /[\p{Mn}\p{Me}]{5}/u;
// On a quote, an operator or a blank a mark is easily overlooked, and the shell reads it as part of
// a name.
const MARK_WITHOUT_LETTER = /(?:^|[\0-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e])\p{M}/u;
// A browser takes very long to wrap thousands of marks in a row, also of those beside a letter.
const MARKS_IN_A_ROW = /\p{M}{17}/u;
// What is drawn as one letter never wraps, so the end of a long one is past the edge of the page.
// Hangul and Indic letters join in this way without a mark.
const JOINED_CHARACTERS_LIMIT = 16;
const letters = new Intl.Segmenter('en', { granularity: 'grapheme' });

const ACCEPTED_MEMBERS = new Set(['command', 'description', 'timeout']);
const MEMBERS_TEXT = '`command`, `description` and `timeout` only';

/** Decides on the commands of one reply. When in doubt, the command does not run. */
export function createCommandGate({
  store,
  chatId,
  replyId,
  now,
}: {
  store: Pick<
    Store,
    | 'useApproval'
    | 'useAllowedCommand'
    | 'addWaitingCommand'
    | 'noteCodeRead'
    | 'noteOtherText'
    | 'hasReadCode'
    | 'hasReadCodeWhileRunning'
  >;
  chatId: string;
  replyId: string;
  now: () => Date;
}): CommandGate {
  // Holds from the moment a code call begins, also while the store is slow or when it fails.
  let isCodeNoted = false;

  // What a command prints is not the owner's text, so its chat is marked before the command can run.
  async function noteOtherText(): Promise<void> {
    const isStored = await store.noteOtherText({ chatId, replyId });
    if (!isStored) throw new ReplyEndedError(`Reply ${replyId} is not running`);
  }

  return {
    async noteCodeRead() {
      isCodeNoted = true;
      const isStored = await store.noteCodeRead({ chatId, replyId });
      if (!isStored) throw new ReplyEndedError(`Reply ${replyId} is not running`);
    },

    async before({ callId, input }) {
      const read = readCommand(input);
      if ('refusal' in read) return { verdict: 'refuse', message: read.refusal };

      const { command } = read;
      const { isSudo, protectedService, waitsBecause } = kindOfCommand(command);
      try {
        // First, so an allowed command that waited runs once.
        if (await store.useApproval({ chatId, replyId, callId, input, now: now() })) {
          await noteOtherText();
          return { verdict: 'run' };
        }
        // These need a decision each time, also when the same text was always allowed.
        if (isSudo || protectedService !== null) return { verdict: 'wait' };
        // Text in the code can ask for a command, also for one that is always allowed.
        if (isCodeNoted || (await store.hasReadCodeWhileRunning({ chatId, replyId }))) {
          return { verdict: 'wait' };
        }
        const isAlwaysAllowed = await store.useAllowedCommand({
          chatId,
          replyId,
          callId,
          input,
          command,
        });
        if (!isAlwaysAllowed && waitsBecause !== null) return { verdict: 'wait' };
        await noteOtherText();
        // One message can hold a code call too, which may have begun during these checks.
        if (isCodeNoted) return { verdict: 'wait' };
        return { verdict: isAlwaysAllowed ? 'run' : 'check' };
      } catch (error) {
        console.error(`A command could not be checked (${errorKind(error)})`);
        return {
          verdict: 'refuse',
          message:
            'The command was not run, because the server could not check it. Do not try it in another form.',
        };
      }
    },

    async wait({ callId, input }) {
      const read = readCommand(input);
      if ('refusal' in read) return `${read.refusal} Nothing was stored for a decision.`;

      const { command } = read;
      const { isSudo, protectedService, waitsBecause } = kindOfCommand(command);
      const asksEachTime = isSudo || protectedService !== null;
      try {
        // A call can still ask while its reply is being stopped, so an ended reply is no failure here.
        const waitsForCode = !asksEachTime && (isCodeNoted || (await store.hasReadCode(chatId)));
        const added = await store.addWaitingCommand({
          chatId,
          replyId,
          callId,
          input,
          command,
          isSudo,
          protectedService,
          waitsBecause: waitsForCode ? 'code_was_read' : (waitsBecause ?? 'asked_by_agent'),
          isCodeNoted,
        });
        if ('refused' in added) {
          return 'The command has not run in this call and was not stored for a decision, because too many commands wait already. Do not try it in another form.';
        }
      } catch (error) {
        console.error(`A waiting command was not stored (${errorKind(error)})`);
        return 'The command has not run in this call and was not stored for a decision, because the server failed. Do not try it in another form.';
      }
      // The store allows no command while a reply of the chat runs.
      const whenItCanRun = isSudo
        ? 'It uses sudo, so it cannot run until a sudo helper exists.'
        : 'It can be allowed only after this reply ends, and an approval covers one run.';
      return `The command has not run in this call. It waits for a decision in the page. ${whenItCanRun} Do not make the call again now, and do not try it in another form. Say what waits and end the reply.`;
    },
  };
}

/** The command of an input that the page can show whole, or the sentence that refuses it. */
function readCommand(input: unknown): { command: string } | { refusal: string } {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return memberRefusal('The input is not an object.');
  }

  const otherMember = Object.keys(input).find((name) => !ACCEPTED_MEMBERS.has(name));
  if (otherMember !== undefined) {
    const shownName = otherMember.slice(0, MEMBER_NAME_CHARACTERS_LIMIT).replace(/[^\w-]/g, '?');
    return memberRefusal(
      `The member \`${shownName}\` is not accepted, and the network is closed for commands.`,
    );
  }

  const { command, description, timeout } = input as Record<string, unknown>;
  if (typeof command !== 'string') return memberRefusal('`command` is not a text.');
  if (command.trim() === '') return memberRefusal('`command` is empty.');
  if (description !== undefined && typeof description !== 'string') {
    return memberRefusal('`description` is not a text.');
  }
  // Infinity becomes null in JSON, and so would equal another input that was approved.
  if (timeout !== undefined && !Number.isFinite(timeout)) {
    return memberRefusal('`timeout` is not a finite number.');
  }

  const problem =
    textProblem('command', command, COMMAND_CHARACTERS_LIMIT) ??
    textProblem('description', description ?? '', DESCRIPTION_CHARACTERS_LIMIT);
  if (problem !== undefined) {
    return { refusal: `The command was not run. ${problem} A call takes ${MEMBERS_TEXT}.` };
  }
  return { command };
}

function memberRefusal(reason: string): { refusal: string } {
  return {
    refusal: `The command was not run. ${reason} Make the call again with ${MEMBERS_TEXT}.`,
  };
}

/** Why the page cannot show the text whole, and what to change. */
function textProblem(member: string, text: string, charactersLimit: number): string | undefined {
  if (text.length > charactersLimit) {
    return `\`${member}\` is longer than ${charactersLimit} characters. Shorten or split it.`;
  }
  const codePoint = text.match(UNSHOWN_CHARACTER)?.[0].codePointAt(0);
  if (codePoint === undefined) {
    if (showsMarksClearly(text)) return undefined;
    return `\`${member}\` holds marks or joined letters that the page does not show clearly: a mark that stands on no letter, or too many in one place. Leave them out.`;
  }
  const codePointName = `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;
  return `\`${member}\` holds ${codePointName}, which the page does not show clearly. Leave it out, or write a plain space in its place.`;
}

function showsMarksClearly(text: string): boolean {
  const problems = [STACKED_MARKS, MARK_WITHOUT_LETTER, MARKS_IN_A_ROW];
  if (problems.some((problem) => problem.test(text))) return false;
  for (const { segment } of letters.segment(text)) {
    if ([...segment].length > JOINED_CHARACTERS_LIMIT) return false;
  }
  return true;
}
