export type CommandName = 'clear' | 'compact' | 'context' | 'model' | 'effort';

export type Command = { name: CommandName; words: string };

// In the order the list shows them.
export const COMMANDS: Command[] = [
  { name: 'clear', words: 'Start anew, keep the messages' },
  { name: 'compact', words: 'Go on from a summary (paid)' },
  { name: 'context', words: 'Context, cost and credit' },
  { name: 'model', words: 'Choose the model' },
  { name: 'effort', words: 'Choose the effort' },
];

export const NO_SUCH_COMMAND = 'No such command. Send sends it as text.';

// Only what can still become a name, so that a path or a sentence is written in peace.
const TYPED_NAME = /^\/([\p{L}\p{N}_-]*)$/u;
const FIRST_WORD_AND_REST = /^\/(\S*)(.*)$/s;

/** The rows for the text in the box, none when nothing matches, or undefined when no list shows. */
export function listFor(text: string, offered: CommandName[]): Command[] | undefined {
  const typed = TYPED_NAME.exec(text)?.[1];
  if (typed === undefined) return undefined;

  const start = typed.toLowerCase();
  return COMMANDS.filter(({ name }) => offered.includes(name) && name.startsWith(start));
}

type SendDoes =
  | { kind: 'text' }
  | { kind: 'command'; name: CommandName }
  | { kind: 'words-after'; name: CommandName }
  | { kind: 'nothing' };

/** `isClosedByEscape` tells of the list for this text. Closed in any other way it still counts. */
export function whatSendDoes(
  text: string,
  isClosedByEscape: boolean,
  offered: CommandName[],
): SendDoes {
  const [, firstWord, rest = ''] = FIRST_WORD_AND_REST.exec(text) ?? [];
  const name = offered.find((offeredName) => offeredName === firstWord?.toLowerCase());
  if (name) {
    // Blanks alone are no words: a phone puts one after a word it completes.
    if (rest.trim() === '') return { kind: 'command', name };
    return { kind: 'words-after', name };
  }

  // A part of a name is not sent by a slip.
  const rows = listFor(text, offered) ?? [];
  if (!isClosedByEscape && rows.length > 0) return { kind: 'nothing' };
  return { kind: 'text' };
}
