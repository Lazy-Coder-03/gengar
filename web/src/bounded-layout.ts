import { createElement, type ReactNode } from 'react';
import { cutAt } from './cut-text.ts';
import './bounded-layout.css';

// About a tenth of a second on a desktop.
const MOST_WORK = 50_000_000;
const LONGEST_PIECE = 2000;
// Latin, Greek and Cyrillic, dashes and quotation marks: what the page's own font has. It lacks the
// control characters, such as those that colour the output of a terminal, and the Coptic letters
// among the Greek.
const IN_THE_FONT =
  /[\t\n\f\r -~\u00A0-\u024F\u0370-\u0377\u037A-\u037F\u0384-\u038A\u038C\u038E-\u03A1\u03A3-\u03E1\u03F0-\u052F\u2010-\u2026]+/g;
const NOT_OF_AN_ALPHABET = /[^0-9A-Za-z\u00C0-\u024F\u0370-\u052F]+/g;
const ONE_ALPHABET = /[0-9A-Za-z\u00C0-\u024F]+|[\u0370-\u03FF]+|[\u0400-\u052F]+/g;

/**
 * Whether the browser takes long to lay out this text as one. In Chrome that time grows with its
 * length times the characters that come from another font, as those of Bengali and Hebrew do, and
 * times the changes between two alphabets.
 */
export function isSlowToLayOut(text: string): boolean {
  if (text.length ** 2 <= MOST_WORK) return false;
  const foreign = text.replace(IN_THE_FONT, '').length;
  const runs = text.replace(NOT_OF_AN_ALPHABET, '').match(ONE_ALPHABET)?.length ?? 0;
  return (foreign + runs) * text.length > MOST_WORK;
}

/** The text as it is, or in pieces that are laid out each by itself. */
export function withBoundedLayout(text: string): ReactNode {
  if (!isSlowToLayOut(text)) return text;
  const pieces: ReactNode[] = [];
  for (let start = 0; start < text.length; ) {
    const end = endOfPiece(text, start);
    const piece = text.slice(start, end);
    pieces.push(createElement('span', { key: start, className: 'bounded-layout-piece' }, piece));
    start = end;
  }
  return pieces;
}

function endOfPiece(text: string, start: number): number {
  const longest = text.slice(start, start + LONGEST_PIECE + 1);
  if (longest.length <= LONGEST_PIECE) return text.length;
  // A piece begins a new line, so it best ends where one does, or between two words.
  const lineBreak = longest.lastIndexOf('\n', LONGEST_PIECE - 1);
  if (lineBreak !== -1) return start + lineBreak + 1;
  const blank = longest.lastIndexOf(' ', LONGEST_PIECE - 1);
  return start + (blank === -1 ? cutAt(longest, LONGEST_PIECE) : blank + 1);
}
