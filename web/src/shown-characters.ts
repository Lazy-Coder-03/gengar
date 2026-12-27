/** They turn the order of the letters after them, also against the stylesheet. */
export const TURNS_TEXT = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

// U+2800 is an empty Braille cell: a sign to Unicode, and a blank to the eye.
const SHOWS_NOTHING = /^[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]*$/u;

export function codeOf(character: string): string {
  const number = character.codePointAt(0) ?? 0;
  return `[U+${number.toString(16).toUpperCase().padStart(4, '0')}]`;
}

/**
 * The agent's text for a line of the page. A character that would reorder it is drawn as its code,
 * and so is a text in which there is nothing to see. A joiner inside a word stays.
 */
export function withCodes(text: string): string {
  if (SHOWS_NOTHING.test(text)) return [...text].map(codeOf).join('');
  return text.replace(TURNS_TEXT, codeOf);
}
