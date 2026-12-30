import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { codeOf, TURNS_TEXT } from './shown-characters.ts';
import './command-box.css';

// `view` is as high as the box shows, `lines` as high as the whole command. The heights are
// fractions of a pixel, so rows that fit can differ by less than one; a hidden row is many.
function hidesLines(view: HTMLElement, lines: HTMLElement) {
  const linesHeight = lines.getBoundingClientRect().height;
  // Without a layout nothing has a height, and nobody can say that the command was seen.
  if (linesHeight === 0) return true;
  return linesHeight >= view.getBoundingClientRect().height + 1;
}

// ASCII without a mark on it: every option and operator, and most names.
const PLAIN_TEXT = /((?:[\x20-\x7e](?!\p{M}))+)/u;

// How far marks reach over the rows around them depends on the font, so the plain text lies on top.
function LineText({ line }: { line: string }) {
  // Split by a group, so every second piece is plain.
  return line.split(PLAIN_TEXT).map((piece, index) =>
    index % 2 === 1 ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: a piece has no name but its number
      <span key={index} className="command-box-plain">
        {piece}
      </span>
    ) : (
      piece
    ),
  );
}

// The server refuses a command that holds a character that turns the text, so a code in its place
// shows why, and no command that can run is changed.
function CommandLines({ command }: { command: string }) {
  const drawn = command.replace(TURNS_TEXT, codeOf);
  return drawn.split('\n').map((line, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: a line has no name but its number
    <div key={index} className="command-box-line">
      {/* An empty block has no height, and a copy of the command would lose its line. */}
      {line === '' ? <br /> : <LineText line={line} />}
    </div>
  ));
}

type CommandBoxProps = {
  command: string;
  // Those the stylesheet has a height for: 12 and 3. With any other number the whole command shows.
  mostLines: number;
  isWhole: boolean;
  onShowWhole(): void;
  onCutChange(isCut: boolean): void;
};

// The exact text of a command that can run. It never hides a part of it without saying so.
export function CommandBox({
  command,
  mostLines,
  isWhole,
  onShowWhole,
  onCutChange,
}: CommandBoxProps) {
  const commandRef = useRef<HTMLDivElement>(null);
  const linesRef = useRef<HTMLDivElement>(null);
  const showWholeRef = useRef<HTMLButtonElement>(null);
  // Not known until the box is measured, which is before the first paint.
  const [isCut, setIsCut] = useState<boolean>();
  const tellCut = useEffectEvent(onCutChange);

  // biome-ignore lint/correctness/useExhaustiveDependencies: another command or limit is measured anew
  useLayoutEffect(() => {
    const view = commandRef.current;
    const lines = linesRef.current;
    if (!view || !lines) return;
    const measure = () => {
      const isCutNow = !isWhole && hidesLines(view, lines);
      // The button is about to leave and would take the focus with it. When a tap on an iPhone left
      // the focus in the message box, it stays there and keeps the keyboard open.
      if (!isCutNow && showWholeRef.current?.contains(document.activeElement)) {
        view.focus({ preventScroll: true });
      }
      setIsCut(isCutNow);
    };
    measure();
    // A new width or size of text wraps the lines anew. Without `flushSync` the browser would paint
    // them once with the foot of the old size.
    const observer = new ResizeObserver(() => flushSync(measure));
    observer.observe(lines);
    return () => observer.disconnect();
  }, [command, mostLines, isWhole]);

  useLayoutEffect(() => {
    if (isCut !== undefined) tellCut(isCut);
  }, [isCut]);

  return (
    <div className="command-box">
      {/* A browser that translates the page must not touch a command. */}
      <div
        ref={commandRef}
        className="command-box-command"
        dir="ltr"
        translate="no"
        tabIndex={-1}
        data-most-lines={isWhole ? undefined : mostLines}
      >
        <div ref={linesRef}>
          <CommandLines command={command} />
        </div>
      </div>
      {isCut && (
        <div className="command-box-foot">
          <span>More follows below.</span>
          <button
            ref={showWholeRef}
            type="button"
            className="command-box-show-whole"
            onClick={() => onShowWhole()}
          >
            Show the whole command
          </button>
        </div>
      )}
    </div>
  );
}
