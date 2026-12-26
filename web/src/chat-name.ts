import { formattedDate } from './formatted-date.ts';
import type { ChatSummary } from './types.ts';

// The server cuts the first words of the chat list to this length.
const LONGEST_FIRST_WORDS = 80;

type NamedBy = Pick<ChatSummary, 'title' | 'firstWords' | 'beganWithFilesAlone' | 'createdAt'>;

/** The name the chat's own words give it, or nothing when it has neither title nor first words. */
export function ownName({ title, firstWords, beganWithFilesAlone }: NamedBy): string | undefined {
  if (title) return onOneLine(title);
  // The first words of a chat that began with files alone are blanks, if anything.
  if (beganWithFilesAlone || !firstWords) return undefined;
  // The server counts characters, of which an emoji is one with a length of two.
  const isCut = [...firstWords].length >= LONGEST_FIRST_WORDS;
  return onOneLine(isCut ? `${firstWords}…` : firstWords);
}

/**
 * The name the page makes from the start of a chat that began with files alone: `short` stands as a
 * name, `long` within a sentence.
 */
export function madeName(chat: NamedBy, form: 'short' | 'long'): string | undefined {
  if (!chat.beganWithFilesAlone) return undefined;
  const created = new Date(chat.createdAt);
  const dayOptions: Intl.DateTimeFormatOptions = { day: 'numeric', month: form };
  if (created.getFullYear() !== new Date().getFullYear()) dayOptions.year = 'numeric';
  const day = formattedDate(created, dayOptions);
  // No line ends between the digits and AM or PM.
  const time = formattedDate(created, { timeStyle: 'short' }).replace(/\s/g, '\u00a0');
  const what = form === 'short' ? 'Chat' : 'the chat';
  return `${what} from ${day}, ${time}`;
}

export function chatName(chat: NamedBy): string {
  return ownName(chat) ?? madeName(chat, 'short') ?? 'Chat';
}

/** A chat with neither words nor files to be named by is not listed. */
export function isListed(chat: NamedBy): boolean {
  return ownName(chat) !== undefined || chat.beganWithFilesAlone;
}

/**
 * For comparing only, never shown: two names with one key look the same, or nearly so. Blanks that
 * the page draws as one, characters it does not draw and letter case make no difference.
 */
export function nameKey(name: string | undefined): string | undefined {
  const drawn = name?.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '');
  return drawn?.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** A first message as the list cuts it, so that the name does not change when the list has it. */
export function firstWordsOf(text: string): string {
  // Twice as many code units hold every one of the characters, however long the text is.
  const characters = [...text.slice(0, 2 * LONGEST_FIRST_WORDS)];
  return characters.slice(0, LONGEST_FIRST_WORDS).join('');
}

function onOneLine(name: string): string {
  return name.replace(/\r\n|\r|\n/g, ' ');
}
