import { useRef } from 'react';
import { flushSync } from 'react-dom';
import { AlertMark } from './alert-mark.tsx';
import { bringIntoView } from './use-counted-press.ts';
import './text-block.css';

const LINES_SHOWN = 12;
const CHARACTERS_SHOWN = 600;
// A browser lays out one long piece of some scripts for many seconds.
const LONGEST_PIECE = 1_000;

/** Where to cut a text at the latest, one earlier when that would split an emoji in two. */
function cutAt(text: string, at: number): number {
  const isInsideCharacter = (text.codePointAt(at - 1) ?? 0) > 0xffff;
  return isInsideCharacter ? at - 1 : at;
}

function beginningOf(text: string): string {
  const beginning = text.slice(0, cutAt(text, CHARACTERS_SHOWN));
  let end = 0;
  for (let lines = 0; lines < LINES_SHOWN; lines += 1) {
    const lineBreak = beginning.indexOf('\n', end);
    if (lineBreak === -1) return beginning;
    end = lineBreak + 1;
  }
  return beginning.slice(0, end);
}

/** A piece that ends with a line break adds no line, so lines look as in the uncut text. */
function piecesOf(text: string): string[] {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > LONGEST_PIECE) {
    const lineBreak = rest.lastIndexOf('\n', LONGEST_PIECE - 1);
    const end = lineBreak === -1 ? cutAt(rest, LONGEST_PIECE) : lineBreak + 1;
    pieces.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  if (rest !== '') pieces.push(rest);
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
  const shown = isWhole ? text : beginningOf(text);
  const hasButton = isWhole || isCut || shown.length < text.length;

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

  return (
    <div className="text-block">
      {/* Without a height, so that also a block higher than the view shows its top. */}
      <div ref={topRef} />
      {/* A browser that translates the page must not touch the text. */}
      <div className="text-block-text" dir="ltr" translate="no">
        {piecesOf(shown).map((piece, index) => (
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
