import { type ClipboardEvent, useMemo, useRef } from 'react';
import { flushSync } from 'react-dom';
import { AlertMark } from './alert-mark.tsx';
import { codeOf, TURNS_TEXT } from './shown-characters.ts';
import { bringIntoView } from './use-counted-press.ts';
import './text-block.css';

// Besides what turns the text: a blank without width, and a carriage return that ends no line. Both
// leave no trace, so the words on either side would look like one.
const SHOWN_AS_CODE = new RegExp(`${TURNS_TEXT.source}|\\u200B|\\r(?!\\n)`, 'g');
const LINES_SHOWN = 12;
const CHARACTERS_SHOWN = 600;
// A browser lays out one long piece of some scripts for many seconds.
const LONGEST_PIECE = 1_000;
// Where letters join, a stretch without a blank takes far longer than its length tells.
const LONGEST_STRETCH = 250;
const TOO_LONG_STRETCH = new RegExp(`(?<![^ \\t\\n])[^ \\t\\n]{${LONGEST_STRETCH + 1}}`);
// A mark belongs to the letter before it, and a line break to its line.
const BELONGS_TO_WHAT_IS_BEFORE = /^(?:\p{M}|\r?\n)/u;
// Marks can go on without end.
const MOST_STEPS_BACK = 30;
const PART_OF_CODE_AT_END = /\[(?:U(?:\+[0-9A-F]{0,4})?)?$/;

/** The place in the stored text of a place in the drawn one, where codes stand for characters. */
function storedPlace(text: string, drawnPlace: number): number {
  let place = drawnPlace;
  for (const { 0: character, index } of text.matchAll(SHOWN_AS_CODE)) {
    if (index >= place) break;
    place = Math.max(index + 1, place - codeOf(character).length + 1);
  }
  return place;
}

/** Where to cut a text at the latest. Never inside an emoji or another character of two halves. */
function cutAt(text: string, at: number): number {
  const isInsideCharacter = (place: number) => (text.codePointAt(place - 1) ?? 0) > 0xffff;
  const isBadPlace = (place: number) =>
    isInsideCharacter(place) || BELONGS_TO_WHAT_IS_BEFORE.test(text.slice(place, place + 2));
  let place = at;
  while (place > at - MOST_STEPS_BACK && isBadPlace(place)) place -= 1;
  return isInsideCharacter(place) ? place - 1 : place;
}

function beginningOf(text: string): string {
  let beginning = text;
  if (text.length > CHARACTERS_SHOWN) {
    beginning = text.slice(0, cutAt(text, CHARACTERS_SHOWN)).replace(PART_OF_CODE_AT_END, '');
  }
  let end = 0;
  for (let lines = 0; lines < LINES_SHOWN; lines += 1) {
    const lineBreak = beginning.indexOf('\n', end);
    if (lineBreak === -1) return beginning;
    end = lineBreak + 1;
  }
  return beginning.slice(0, end);
}

function endOfPiece(text: string): number {
  const longest = text.slice(0, LONGEST_PIECE);
  const stretch = longest.search(TOO_LONG_STRETCH);
  if (stretch !== -1) return cutAt(text, stretch + LONGEST_STRETCH);
  if (text.length <= LONGEST_PIECE) return text.length;
  const lineBreak = longest.lastIndexOf('\n');
  return lineBreak === -1 ? cutAt(text, LONGEST_PIECE) : lineBreak + 1;
}

/** A piece that ends with a line break adds no line, so lines look as in the uncut text. */
function piecesOf(text: string): string[] {
  const pieces: string[] = [];
  let rest = text;
  while (rest !== '') {
    const end = endOfPiece(rest);
    pieces.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  return pieces;
}

function buttonWord(isWhole: boolean, isLoading: boolean) {
  if (isLoading) return 'Loading';
  return isWhole ? 'Show less' : 'Show all';
}

type TextBlockProps = {
  text: string;
  // There is more of it on the server.
  isCut: boolean;
  isWhole: boolean;
  isLoading: boolean;
  notice: string | undefined;
  onShowAll(): void;
  onShowLess(): void;
};

// The input or result of a step, as text only. Closed, it shows the first lines.
export function TextBlock(props: TextBlockProps) {
  const { text, isCut, isWhole, isLoading, notice, onShowAll, onShowLess } = props;
  const topRef = useRef<HTMLDivElement>(null);
  // A reply that runs draws its blocks again for each word, and a long text takes time.
  const { pieces, isLong } = useMemo(() => {
    const drawn = text.replace(SHOWN_AS_CODE, codeOf);
    const beginning = beginningOf(drawn);
    const isLong = beginning.length < drawn.length;
    return { pieces: piecesOf(isWhole ? drawn : beginning), isLong };
  }, [text, isWhole]);
  const hasButton = isCut || isLong;

  function press() {
    if (isLoading) return;
    if (!isWhole) {
      onShowAll();
      return;
    }
    // The top is brought into view from where it stands once the text is short again.
    flushSync(() => onShowLess());
    bringIntoView(topRef.current);
  }

  /** The browser would put a line break between two pieces, which can end a command early. */
  function copy(event: ClipboardEvent<HTMLElement>) {
    const block = event.currentTarget;
    const selection = getSelection();
    if (!selection || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!block.contains(range.startContainer)) return;
    // A triple click on the last line selects up to the start of what follows the block.
    const after = range.cloneRange();
    after.setStart(block, block.childNodes.length);
    if (after.toString() !== '') return;
    const before = range.cloneRange();
    before.setStart(block, 0);
    before.setEnd(range.startContainer, range.startOffset);
    // Unlike a selection, a range gives the text of the pieces with nothing between them.
    const start = before.toString().length;
    const end = start + range.toString().length;
    const stored = text.slice(storedPlace(text, start), storedPlace(text, end));
    // Letters from inside one code are of no stored character.
    if (stored === '') return;
    event.clipboardData.setData('text/plain', stored);
    event.preventDefault();
  }

  return (
    <div className="text-block">
      {/* Without a height, so that also a block higher than the view shows its top. */}
      <div ref={topRef} className="text-block-top" />
      {/* A browser that translates the page must not touch the text. */}
      <div className="text-block-text" dir="ltr" translate="no" onCopy={copy}>
        {pieces.map((piece, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a piece has no name but its number
          <div key={index} className="text-block-piece">
            {piece}
          </div>
        ))}
      </div>
      {hasButton && (
        // Not `disabled` while it loads, which would take the focus from it.
        <button
          type="button"
          className="text-block-button"
          data-whole={isWhole}
          aria-disabled={isLoading || undefined}
          onClick={press}
        >
          {buttonWord(isWhole, isLoading)}
        </button>
      )}
      {notice !== undefined && (
        <p key={notice} ref={bringIntoView} className="text-block-notice" role="alert">
          <AlertMark />
          <span className="text-block-notice-sentence">{notice}</span>
        </p>
      )}
    </div>
  );
}
