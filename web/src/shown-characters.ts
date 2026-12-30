/** They turn the order of the letters after them, also against the stylesheet. */
export const TURNS_TEXT = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

// U+2800 is an empty Braille cell: a sign to Unicode, and a blank to the eye.
const SHOWS_NOTHING = /^[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]*$/u;

// Three in a row can hold words that only the agent reads. Emoji and the scripts need two at most,
// except the flag of a region, which is a black flag with letters that show nothing.
const HIDDEN_RUN =
  /(\u{1F3F4}[\u{E0030}-\u{E007A}]{1,6}\u{E007F})|\p{Default_Ignorable_Code_Point}{3,}/gu;

export function codeOf(character: string): string {
  const number = character.codePointAt(0) ?? 0;
  return `[U+${number.toString(16).toUpperCase().padStart(4, '0')}]`;
}

/**
 * The agent's text for a line of the page. A character that would reorder it is drawn as its code,
 * and so is a text in which there is nothing to see, or a run inside one that shows nothing. A
 * joiner inside a word stays.
 */
export function withCodes(text: string): string {
  if (SHOWS_NOTHING.test(text)) return codesOf(text);
  return text
    .replace(TURNS_TEXT, codeOf)
    .replace(HIDDEN_RUN, (run, flag?: string) => flag ?? codesOf(run));
}

function codesOf(text: string): string {
  return [...text].map(codeOf).join('');
}
