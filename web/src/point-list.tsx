import { type MouseEvent, memo, type RefObject, useId, useLayoutEffect, useRef } from 'react';
import type { MeetingPoint } from './meeting-types.ts';
import { FailureLine, keepFocusInList } from './messages.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import { withCodes } from './shown-characters.ts';
import { cutAfter } from './step-words.ts';
import { useWholePress } from './use-whole-press.ts';
// The row and the switch are those of the memories in the delete question.
import './chat-memories.css';
import './point-list.css';

const HEADING = 'What Gengar understood';
const NAMED_CHARACTERS = 80;

/** For the status line. */
export function pointListWords(count: number): string {
  return `${HEADING}: ${count} ${count === 1 ? 'point' : 'points'}.`;
}

type LostFocus = { showedRing: boolean } | undefined;

type PointRowProps = {
  point: MeetingPoint;
  isLeftOut: boolean;
  lostFocusRef: RefObject<LostFocus>;
  linesChangedAt: RefObject<number>;
  onToggle(id: string): void;
};

function PointRow(props: PointRowProps) {
  const { point, isLeftOut, lostFocusRef, linesChangedAt, onToggle } = props;
  const text = withCodes(point.text);
  const word = isLeftOut ? 'Keep' : 'Kept';
  const { handlers } = useWholePress(true, () => {
    // It was meant for the switch that stood here before.
    if (!isPressTooSoonAfter(linesChangedAt.current)) onToggle(point.id);
  });
  const switchRef = useRef<HTMLButtonElement>(null);

  // React runs what this returns while the switch is still in the page.
  useLayoutEffect(() => {
    const button = switchRef.current;
    return () => {
      if (!button || document.activeElement !== button) return;
      lostFocusRef.current = { showedRing: button.matches(':focus-visible') };
    };
  }, [lostFocusRef]);

  return (
    <li className="chat-memories-row" data-left-out={isLeftOut || undefined}>
      <div className="chat-memories-words">
        <p className="chat-memories-text">
          <bdi translate="no">{text}</bdi>
        </p>
        {point.replaces.map((memory) => (
          <p key={memory.id} className="chat-memories-text point-list-replaced">
            In place of: “<bdi translate="no">{withCodes(memory.text)}</bdi>”
          </p>
        ))}
      </div>
      <button
        ref={switchRef}
        type="button"
        className="chat-memories-keep"
        aria-pressed={!isLeftOut}
        aria-disabled={false}
        aria-label={`${word}: ${cutAfter(text, NAMED_CHARACTERS)}`}
        {...handlers}
      >
        {word}
      </button>
    </li>
  );
}

type PointListProps = {
  points: MeetingPoint[];
  leftOutIds: ReadonlySet<string>;
  // When the page last moved what stands among the messages, or changed the points.
  linesChangedAt: RefObject<number>;
  onToggle(id: string): void;
};

/**
 * What Gengar proposes to remember, each point with a switch. With `memo`, since the messages around
 * it are drawn again for each new word of a reply.
 */
export const PointList = memo(function PointList(props: PointListProps) {
  const { points, leftOutIds, linesChangedAt, onToggle } = props;
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const lostFocusRef = useRef<LostFocus>(undefined);

  // The point whose switch had the focus is not in the new list. The list places itself.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a switch goes only with another list
  useLayoutEffect(() => {
    const lost = lostFocusRef.current;
    lostFocusRef.current = undefined;
    if (!lost) return;
    headingRef.current?.focus({ preventScroll: true, focusVisible: lost.showedRing });
  }, [points]);

  return (
    <section ref={passFocusToMessages} className="point-list" aria-labelledby={headingId}>
      <h2
        ref={headingRef}
        id={headingId}
        className="point-list-heading"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the keyboard reaches the list at its start
        tabIndex={0}
      >
        {HEADING}
      </h2>
      {points.length > 0 && (
        <>
          <p className="point-list-note">
            Leave out what is wrong. Nothing is saved until you press Save.
          </p>
          <p className="point-list-note">Something wrong? Say it below, and a new list comes.</p>
          <ul className="point-list-points">
            {points.map((point) => (
              <PointRow
                key={point.id}
                point={point}
                isLeftOut={leftOutIds.has(point.id)}
                lostFocusRef={lostFocusRef}
                linesChangedAt={linesChangedAt}
                onToggle={onToggle}
              />
            ))}
          </ul>
          <p className="point-list-note point-list-wishes">
            What you say about doing things alone is kept as a wish. Commands still ask as before.
          </p>
        </>
      )}
    </section>
  );
});

/** For a list that goes with the focus in it. */
function passFocusToMessages(list: HTMLElement) {
  // React runs what this returns while the list is still in the page.
  return () => {
    if (!list.contains(document.activeElement)) return;
    list.closest<HTMLElement>('.message-list')?.focus({ preventScroll: true });
  };
}

/** Stands in the place of the list. */
export function PointsNotLoaded({ onRetry }: { onRetry(): void }) {
  function retry(event: MouseEvent) {
    keepFocusInList(event);
    onRetry();
  }

  return (
    <div className="point-list-problem">
      <FailureLine sentence="The points did not load." />
      <button type="button" className="quiet-button messages-button" onClick={retry}>
        Try again
      </button>
    </div>
  );
}
