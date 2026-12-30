/** They turn the order of the letters after them, also against the stylesheet. */
export const TURNS_TEXT = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

// U+2800 is an empty Braille cell: a sign to Unicode, and a blank to the eye.
const SHOWS_NOTHING = /^[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]*$/u;

// Characters that show nothing can hold words that only the agent reads. Emoji and the scripts need
// two in a row at most. The tags from U+E0000 belong only in the flags of England, Scotland and
// Wales, and the selectors from U+E0100 only behind an ideograph.
const FLAG =
  /\u{1F3F4}\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F}/u;
const HIDDEN =
  /\p{Default_Ignorable_Code_Point}{3,}|[\u{E0000}-\u{E007F}]|(?<!\p{Ideographic})[\u{E0100}-\u{E01EF}]/u;
const FLAG_OR_HIDDEN = new RegExp(`(${FLAG.source})|${HIDDEN.source}`, 'gu');

export function codeOf(character: string): string {
  const number = character.codePointAt(0) ?? 0;
  return `[U+${number.toString(16).toUpperCase().padStart(4, '0')}]`;
}

/**
 * The agent's text for a line of the page. A character that would reorder it is drawn as its code,
 * and so is a text in which there is nothing to see, or what one hides. A joiner
 * inside a word stays.
 */
export function withCodes(text: string): string {
  if (SHOWS_NOTHING.test(text)) return codesOf(text);
  return text
    .replace(TURNS_TEXT, codeOf)
    .replace(FLAG_OR_HIDDEN, (run, flag?: string) => flag ?? codesOf(run));
}

function codesOf(text: string): string {
  return [...text].map(codeOf).join('');
}
