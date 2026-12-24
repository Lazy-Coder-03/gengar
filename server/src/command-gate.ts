import { kindOfCommand } from './command-rules.ts';
import type { CommandGate } from './model.ts';
import { errorKind } from './replies.ts';
import type { Store } from './store.ts';

// The stored step of a call leaves out an input that is too long. A command or a description past
// these limits could run without being shown.
const COMMAND_CHARACTERS_LIMIT = 10_000;
const DESCRIPTION_CHARACTERS_LIMIT = 1_000;
// The model wrote the name, so it can be of any length.
const MEMBER_NAME_CHARACTERS_LIMIT = 50;

// The user decides on the text the page shows. These characters are not seen there, or change how
// the text around them looks. U+3164, for example, is a letter that shows nothing.
const UNSHOWN_CHARACTER =
  /(?![\n\t])\p{Cc}|\p{Cf}|\p{Default_Ignorable_Code_Point}|[\u2028\u2029]/u;

const ACCEPTED_MEMBERS = new Set(['command', 'description', 'timeout']);
const HOW_TO_CALL = 'Make the call again with `command`, `description` and `timeout` only.';

/** Decides on the commands of one reply. When in doubt, the command does not run. */
export function createCommandGate({
  store,
  chatId,
  replyId,
  now,
}: {
  store: Pick<Store, 'useApproval' | 'useAllowedCommand' | 'addWaitingCommand'>;
  chatId: string;
  replyId: string;
  now: () => Date;
}): CommandGate {
  return {
    async before({ callId, input }) {
      const accepted = readCommand(input);
      if ('refusal' in accepted) return { verdict: 'refuse', message: accepted.refusal };

      const { command } = accepted;
      const { isSudo, protectedService, waitsBecause } = kindOfCommand(command);
      try {
        // First, so an allowed command that waited runs once.
        if (await store.useApproval({ chatId, replyId, callId, input, now: now() })) {
          return { verdict: 'run' };
        }
        // These need a decision each time, also when the same text was always allowed.
        if (isSudo || protectedService !== null) return { verdict: 'wait' };
        if (await store.useAllowedCommand({ chatId, replyId, callId, input, command })) {
          return { verdict: 'run' };
        }
      } catch (error) {
        console.error(`A command could not be checked (${errorKind(error)})`);
        return {
          verdict: 'refuse',
          message: 'The command was not run, because the server could not check it.',
        };
      }
      return { verdict: waitsBecause === null ? 'check' : 'wait' };
    },

    async wait({ callId, input }) {
      const accepted = readCommand(input);
      if ('refusal' in accepted) return `${accepted.refusal} Nothing was stored for a decision.`;

      const { command } = accepted;
      const { isSudo, protectedService, waitsBecause } = kindOfCommand(command);
      try {
        const added = await store.addWaitingCommand({
          chatId,
          replyId,
          callId,
          input,
          command,
          isSudo,
          protectedService,
          waitsBecause: waitsBecause ?? 'asked_by_agent',
        });
        if ('refused' in added) {
          return 'The command has not run and was not stored for a decision, because too many commands wait already. Do not try it in another form.';
        }
      } catch (error) {
        console.error(`A waiting command was not stored (${errorKind(error)})`);
        return 'The command has not run and was not stored for a decision, because the server failed.';
      }
      const sentence =
        'The command has not run. It waits for a decision in the page. Do not try it in another form.';
      if (isSudo) return `${sentence} It uses sudo, so it cannot run until a sudo helper exists.`;
      return sentence;
    },
  };
}

/** The command of an input that the page can show whole, or the sentence that refuses it. */
function readCommand(input: unknown): { command: string } | { refusal: string } {
  if (input === null || typeof input !== 'object') return refusal('The input is not an object.');

  const otherMember = Object.keys(input).find((name) => !ACCEPTED_MEMBERS.has(name));
  if (otherMember !== undefined) {
    const shownName = otherMember.slice(0, MEMBER_NAME_CHARACTERS_LIMIT).replace(/[^\w-]/g, '?');
    return refusal(
      `The member \`${shownName}\` is not accepted, and the network is closed for commands.`,
    );
  }

  const { command, description, timeout } = input as Record<string, unknown>;
  if (typeof command !== 'string') return refusal('`command` is not a text.');
  if (command.trim() === '') return refusal('`command` is empty.');
  if (command.length > COMMAND_CHARACTERS_LIMIT) {
    return refusal(`\`command\` is longer than ${COMMAND_CHARACTERS_LIMIT} characters.`);
  }
  if (!command.isWellFormed() || UNSHOWN_CHARACTER.test(command)) {
    return refusal('`command` holds a character that the page cannot show.');
  }
  if (description !== undefined && typeof description !== 'string') {
    return refusal('`description` is not a text.');
  }
  if (description !== undefined && description.length > DESCRIPTION_CHARACTERS_LIMIT) {
    return refusal(`\`description\` is longer than ${DESCRIPTION_CHARACTERS_LIMIT} characters.`);
  }
  // Infinity becomes null in JSON, and so would equal another input that was approved.
  if (timeout !== undefined && !Number.isFinite(timeout)) {
    return refusal('`timeout` is not a finite number.');
  }
  return { command };
}

function refusal(reason: string): { refusal: string } {
  return { refusal: `The command was not run. ${reason} ${HOW_TO_CALL}` };
}
