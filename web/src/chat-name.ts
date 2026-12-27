import type { ChatSummary } from './types.ts';

// The server cuts the first words of the chat list to this length.
const LONGEST_FIRST_WORDS = 80;

type NamedBy = Pick<ChatSummary, 'title' | 'firstWords'>;

/** The name the chat's own words give it, or nothing when it has neither title nor first words. */
export function ownName({ title, firstWords }: NamedBy): string | undefined {
  if (title) return onOneLine(title);
  if (!firstWords) return undefined;
  // The server counts characters, of which an emoji is one with a length of two.
  const isCut = [...firstWords].length >= LONGEST_FIRST_WORDS;
  return onOneLine(isCut ? `${firstWords}…` : firstWords);
}

export function chatName(chat: NamedBy): string {
  return ownName(chat) ?? 'Chat';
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
