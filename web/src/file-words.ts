import { codeOf } from './shown-characters.ts';

const LONGEST_NAME = 255;
const CHARACTERS_AT_THE_END = 8;

// An ending is what follows the last full stop, if it is short and has no blank. So "Mr. Leek at
// home" has none.
const NAME_WITH_ENDING = /^(.+)(\.[\p{L}\p{N}]{1,16})$/su;

// U+0640 draws out a joined letter and belongs to no single script.
const RIGHT_TO_LEFT_LETTERS =
  /[\u0640\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}\p{Script=Hanifi_Rohingya}]/u;

// One sign as it is read: a letter with its marks, or an emoji of several parts.
const SIGNS = new Intl.Segmenter();

// As `withCodes` writes a character it shows as its code. The brackets make `split` keep each one.
const CODE = /(\[U\+[0-9A-F]{4,6}\])/;

// A sign that is only blanks or characters without a shape. U+2800 is an empty Braille cell.
const CANNOT_BE_SEEN = /^[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]+$/u;

// Sizes are written in English, as the sentences around them are.
const BYTES = new Intl.NumberFormat('en-US', {
  style: 'unit',
  unit: 'byte',
  unitDisplay: 'long',
});
const KILOBYTES = new Intl.NumberFormat('en-US', {
  style: 'unit',
  unit: 'kilobyte',
  maximumFractionDigits: 0,
});
const MEGABYTES = new Intl.NumberFormat('en-US', {
  style: 'unit',
  unit: 'megabyte',
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

/** A name the server takes: no control character, and 1 to 255 characters as it counts them. */
export function cleanName(name: string): string {
  const characters = [...name].filter((character) => character >= ' ' && character !== '\u007F');
  if (characters.length === 0) return 'file';
  if (characters.length <= LONGEST_NAME) return characters.join('');

  const { base, ending } = splitName(characters.join(''));
  const room = LONGEST_NAME - [...ending].length;
  return [...base].slice(0, room).join('') + ending;
}

/**
 * For a line that cuts a long name in its middle: the end always shows. What cannot be seen after
 * the last sign that can is told by the code of its first character, or it would push the ending
 * out of sight.
 */
export function nameParts(name: string): { start: string; end: string } {
  const signs = signsOf(name);
  let seen = signs.length;
  while (seen > 0 && CANNOT_BE_SEEN.test(signs[seen - 1] ?? '')) seen -= 1;
  const hidden = signs[seen];
  const code = hidden === undefined ? '' : codeOf(hidden);

  const shown = signs.slice(0, seen);
  const cut = shown.length - signsAtTheEnd(shown);
  return {
    start: shown.slice(0, Math.max(0, cut)).join(''),
    end: shown.slice(Math.max(0, cut)).join('') + code,
  };
}

// A code counts as one sign, so a cut never falls inside it.
function signsOf(name: string): string[] {
  return name.split(CODE).flatMap((piece, place) => {
    // Every second piece is a code.
    if (place % 2 === 1) return [piece];
    return Array.from(SIGNS.segment(piece), ({ segment }) => segment);
  });
}

// Letters written from right to left are torn by a cut among them, so there only the ending, where
// the direction changes, stands apart. Without an ending, what follows the last of those letters
// does, or the true end of the name could be cut away.
function signsAtTheEnd(signs: string[]) {
  const name = signs.join('');
  if (!RIGHT_TO_LEFT_LETTERS.test(name)) return CHARACTERS_AT_THE_END;
  const { ending } = splitName(name);
  if (ending) return [...ending].length;
  const lastLetter = signs.findLastIndex((sign) => RIGHT_TO_LEFT_LETTERS.test(sign));
  return Math.min(CHARACTERS_AT_THE_END, signs.length - 1 - lastLetter);
}

export function withEnding(name: string, ending: string): string {
  return `${splitName(name).base}.${ending}`;
}

export function fileWords(mediaType: string, sizeBytes: number): string {
  return `${kindWord(mediaType)}, ${sizeWords(sizeBytes)}`;
}

function splitName(name: string): { base: string; ending: string } {
  const [, base, ending] = NAME_WITH_ENDING.exec(name) ?? [];
  return { base: base ?? name, ending: ending ?? '' };
}

/** The server takes pictures, PDF files and plain text only. */
function kindWord(mediaType: string): string {
  if (mediaType.startsWith('image/')) return 'Picture';
  if (mediaType === 'application/pdf') return 'PDF';
  return 'Text';
}

function sizeWords(sizeBytes: number): string {
  if (sizeBytes < 1000) return BYTES.format(sizeBytes);
  // From here the whole kilobytes would round to 1,000 kB.
  if (sizeBytes < 999_500) return KILOBYTES.format(sizeBytes / 1000);
  return MEGABYTES.format(sizeBytes / 1_000_000);
}
