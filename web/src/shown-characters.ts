/** They turn the order of the letters after them, also against the stylesheet. */
export const TURNS_TEXT = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

// The five named ones are drawn as nothing, though they count as symbols, letters or marks.
const UNSEEN = '\\p{Cc}\\p{Cf}\\p{DI}\\u2800\\u{1D159}\\u{13441}\\u{13442}\\u{16FE4}';
const SHOWS_NOTHING = new RegExp(`^[\\s${UNSEEN}]*$`, 'u');

// These hold characters that show nothing by themselves: the flags of England, Scotland and Wales, a
// key such as 1 in a box, and emoji with a skin tone, a form or others joined to them. The same
// rules as in server/src/code-texts.ts, without the `v` flag, which stops the page in older browsers.
const EMOJI =
  /\u{1F3F4}\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F}|[\d#*]\uFE0F?\u20E3|\p{ExtPict}[\uFE0E\uFE0F\p{EMod}]?(?:\u200D\p{ExtPict}[\uFE0E\uFE0F\p{EMod}]?)*/u;
// Their words need a joiner or a non-joiner between two letters.
const SCRIPTS_WITH_JOINERS = [
  'Arabic',
  'Bengali',
  'Devanagari',
  'Gujarati',
  'Gurmukhi',
  'Kannada',
  'Malayalam',
  'Oriya',
  'Sinhala',
  'Tamil',
  'Telugu',
];
const OF_THESE_SCRIPTS = SCRIPTS_WITH_JOINERS.map((name) => `\\p{scx=${name}}`).join('');
const LETTER_BESIDE_JOINER = `(?=[\\p{L}\\p{M}])(?!\\p{DI})[${OF_THESE_SCRIPTS}]`;
const JOINER_IN_WORD = `(?<=${LETTER_BESIDE_JOINER})[\\u200C\\u200D](?=${LETTER_BESIDE_JOINER})`;
const FORM_OF_IDEOGRAPH = /(?<=\p{Ideographic})[\uFE00-\uFE02\u{E0100}-\u{E01EF}]/u;
// Anywhere else such a character can hide words that only the agent reads. Tabs and line breaks stay.
const KEPT_OR_UNSEEN = new RegExp(
  `(${EMOJI.source}|${JOINER_IN_WORD}|${FORM_OF_IDEOGRAPH.source})|(?:(?![\\t\\n\\v\\f\\r\\u0085])[${UNSEEN}])+`,
  'gu',
);

export function codeOf(character: string): string {
  const number = character.codePointAt(0) ?? 0;
  return `[U+${number.toString(16).toUpperCase().padStart(4, '0')}]`;
}

/**
 * The agent's text for a line of the page. A character that would reorder it is drawn as its code,
 * and so is a text in which there is nothing to see, or what shows nothing inside one. What
 * an emoji or a word needs stays.
 */
export function withCodes(text: string): string {
  if (SHOWS_NOTHING.test(text)) return codesOf(text);
  return text
    .replace(TURNS_TEXT, codeOf)
    .replace(KEPT_OR_UNSEEN, (found, kept?: string) => kept ?? codesOf(found));
}

function codesOf(text: string): string {
  return [...text].map(codeOf).join('');
}
