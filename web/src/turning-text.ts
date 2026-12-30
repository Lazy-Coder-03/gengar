import { createElement, type ReactNode } from 'react';
import { cutAt } from './cut-text.ts';
import './turning-text.css';

// In Chrome the layout of one text grows with the square of these.
const MOST_TURNS = 5000;
const LONGEST_PIECE = 2000;
// Characters written from right to left, and the unseen ones that set a direction.
const RIGHT_TO_LEFT =
  '\\u0590-\\u08FF\\uFB1D-\\uFDFF\\uFE70-\\uFEFE\\u{10800}-\\u{10FFF}\\u{1E800}-\\u{1EFFF}';
const SETS_DIRECTION = '\\u061C\\u200E\\u200F\\u202A-\\u202E\\u2066-\\u2069';
const TURNING = new RegExp(`[${RIGHT_TO_LEFT}${SETS_DIRECTION}]`, 'u');
// Marks on a letter, blanks and common signs. What is not listed counts, since a sign taken for one
// without a direction would let a slow text pass. The five taken out are marks written from left to
// right.
const NO_DIRECTION =
  /(?:(?![\u0CBF\u0CC6\u{11A07}\u{11A08}\u{11C3F}])[\p{Mn}\p{Me}\s\0-/:-@[-`{-\u00A9\u00AB-\u00B1\u00B4\u00B6-\u00B8\u00BB-\u00BF\u200B-\u200D\u2010-\u2027\u2030-\u2060])+/gu;
const TURN = new RegExp(`[${SETS_DIRECTION}]|[${RIGHT_TO_LEFT}][^${RIGHT_TO_LEFT}]`, 'gu');

/** Whether the writing direction changes so often that the layout would hold the page. */
export function turnsTooOften(text: string): boolean {
  if (text.length <= MOST_TURNS || !TURNING.test(text)) return false;
  let turns = 0;
  // Taken out first, so that a long run of marks or blanks is passed once.
  for (const _ of text.replace(NO_DIRECTION, '').matchAll(TURN)) {
    turns += 1;
    if (turns > MOST_TURNS / 2) return true;
  }
  return false;
}

/** The text as it is, or in pieces that are laid out each by itself. */
export function withBoundedLayout(text: string): ReactNode {
  if (!turnsTooOften(text)) return text;
  const pieces: ReactNode[] = [];
  for (let start = 0; start < text.length; ) {
    const end = endOfPiece(text, start);
    const piece = text.slice(start, end);
    pieces.push(createElement('span', { key: start, className: 'turning-text-piece' }, piece));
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
