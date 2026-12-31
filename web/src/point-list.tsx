import { type MouseEvent, memo, type RefObject, useId, useLayoutEffect, useRef } from 'react';
import { AlertMark } from './alert-mark.tsx';
import type { MeetingPoint, RefusedPoint, SavedList } from './meeting-types.ts';
import { FailureLine, keepFocusInList } from './messages.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import { useTakesLong } from './remembered-line.tsx';
import { withCodes } from './shown-characters.ts';
import { cutAfter } from './step-words.ts';
import { bringIntoView } from './use-counted-press.ts';
import { NOT_KNOWN } from './use-meeting.ts';
import { useWholePress } from './use-whole-press.ts';
// The row and the switch are those of the memories in the delete question.
import './chat-memories.css';
import './point-list.css';

const HEADING = 'What Gengar understood';
const NAMED_CHARACTERS = 80;

/** For the status line. */
export function pointListWords(count: number): string {
  return `${HEADING}: ${pointsInWords(count)}.`;
}

function pointsInWords(count: number): string {
  return `${count} ${count === 1 ? 'point' : 'points'}`;
}

/** What came of a save. The count of a repeat is that of the first save, whatever is kept now. */
export function savedWords({ savedCount, isRepeat, keptCount }: SavedList): string {
  if (savedCount === 0 && keptCount === 0) return 'The meeting is finished.';
  if (isRepeat) return `This list was saved before, with ${pointsInWords(savedCount)}.`;
  return `${pointsInWords(savedCount)} saved.`;
}

type LostFocus = { showedRing: boolean } | undefined;

type PointRowProps = {
  point: MeetingPoint;
  isLeftOut: boolean;
  canPress: boolean;
  // Why the server did not take this point.
  refusal: string | undefined;
  lostFocusRef: RefObject<LostFocus>;
  linesChangedAt: RefObject<number>;
  onToggle(id: string): void;
};

function PointRow(props: PointRowProps) {
  const { point, isLeftOut, canPress, refusal, lostFocusRef, linesChangedAt, onToggle } = props;
  const text = withCodes(point.text);
  const word = isLeftOut ? 'Keep' : 'Kept';
  const { handlers } = useWholePress(canPress, () => {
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
    <li
      className="chat-memories-row"
      data-left-out={isLeftOut || undefined}
      data-refused={refusal !== undefined || undefined}
    >
      <div className="chat-memories-words">
        <p className="chat-memories-text">
          <bdi translate="no">{text}</bdi>
        </p>
        {point.replaces.map((memory) => (
          <p key={memory.id} className="chat-memories-text point-list-replaced">
            In place of: “<bdi translate="no">{withCodes(memory.text)}</bdi>”
          </p>
        ))}
        {refusal !== undefined && <FailureLine sentence={refusal} />}
      </div>
      <button
        ref={switchRef}
        type="button"
        className="chat-memories-keep"
        aria-pressed={!isLeftOut}
        aria-disabled={!canPress}
        aria-label={`${word}: ${cutAfter(text, NAMED_CHARACTERS)}`}
        {...handlers}
      >
        {word}
      </button>
    </li>
  );
}

type SaveButtonProps = {
  keptCount: number;
  hasPoints: boolean;
  isSaving: boolean;
  isReplyUnderWay: boolean;
  notSaved?: string;
  linesChangedAt: RefObject<number>;
  latestGoneAt: RefObject<number>;
  onSave(): void;
};

/** The one button, under the sentence that says why it waits or why nothing was saved. */
function SaveButton(props: SaveButtonProps) {
  const { keptCount, isSaving, isReplyUnderWay, linesChangedAt, latestGoneAt, onSave } = props;
  const reasonId = useId();
  const canPress = !isSaving && !isReplyUnderWay;
  const takesLong = useTakesLong(isSaving);
  const cameOnAt = useRef(Number.NEGATIVE_INFINITY);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each time that it takes presses again
  useLayoutEffect(() => {
    cameOnAt.current = performance.now();
  }, [canPress]);
  const { handlers } = useWholePress(canPress, () => {
    const changedAt = Math.max(linesChangedAt.current, cameOnAt.current, latestGoneAt.current);
    if (!isPressTooSoonAfter(changedAt)) onSave();
  });
  const word = keptCount > 0 ? `Save ${pointsInWords(keptCount)}` : 'Finish the meeting';
  // While a reply runs a lost answer gives way to why the button waits. The server's reason stays.
  const isToldNow = canPress || (isReplyUnderWay && props.notSaved !== NOT_KNOWN);
  const notSaved = isToldNow ? props.notSaved : undefined;
  const reason = notSaved ?? whyItWaits(props);

  return (
    <>
      {/* It keeps the room of its longest sentence. */}
      <div className="point-list-reason" data-longest={NOT_KNOWN}>
        {reason !== undefined && (
          <p id={reasonId} data-not-saved={notSaved !== undefined}>
            {notSaved !== undefined && <AlertMark />}
            <span>{reason}</span>
          </p>
        )}
      </div>
      <button
        type="button"
        className="point-list-button"
        aria-disabled={!canPress}
        aria-describedby={reason === undefined ? undefined : reasonId}
        {...handlers}
      >
        {takesLong ? 'Saving' : word}
      </button>
    </>
  );
}

function whyItWaits({ keptCount, hasPoints, isSaving, isReplyUnderWay }: SaveButtonProps) {
  if (isSaving) return undefined;
  if (isReplyUnderWay) return 'Save waits until the reply has ended.';
  if (hasPoints && keptCount === 0) return 'No point is kept, so nothing is saved.';
  return undefined;
}

type PointListProps = {
  points: MeetingPoint[];
  leftOutIds: ReadonlySet<string>;
  isSaving: boolean;
  // Also while the owner's message is on its way.
  isReplyUnderWay: boolean;
  refused?: RefusedPoint;
  // Why the whole list was not saved.
  notSaved?: string;
  // When the page last moved what stands among the messages, or changed the points.
  linesChangedAt: RefObject<number>;
  // When "Go to latest" last went from where the button is.
  latestGoneAt: RefObject<number>;
  onToggle(id: string): void;
  onSave(): void;
};

/**
 * What Gengar proposes to remember, each point with a switch, and the button that saves them. With
 * `memo`, since the messages around it are drawn again for each new word of a reply.
 */
export const PointList = memo(function PointList(props: PointListProps) {
  const { points, leftOutIds, isSaving, refused, linesChangedAt, onToggle } = props;
  const keptCount = points.filter(({ id }) => !leftOutIds.has(id)).length;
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
      {points.length === 0 ? (
        <p className="point-list-note">
          There is nothing to save. Say more below, or finish the meeting.
        </p>
      ) : (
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
                canPress={!isSaving}
                refusal={refused?.pointId === point.id ? refused.sentence : undefined}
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
      <SaveButton
        keptCount={keptCount}
        hasPoints={points.length > 0}
        isSaving={isSaving}
        isReplyUnderWay={props.isReplyUnderWay}
        notSaved={props.notSaved}
        linesChangedAt={linesChangedAt}
        latestGoneAt={props.latestGoneAt}
        onSave={props.onSave}
      />
    </section>
  );
});

type SavedLineProps = { saved: SavedList; onOpenMemories(): void };

/** Stands in the place of a list that was saved. */
export function SavedLine({ saved, onOpenMemories }: SavedLineProps) {
  const cameAt = useRef(Number.NEGATIVE_INFINITY);
  useLayoutEffect(() => {
    cameAt.current = performance.now();
  }, []);

  function openMemories(event: MouseEvent) {
    // It would be the second tap of a double tap on Save.
    if (isPressTooSoonAfter(cameAt.current)) {
      event.preventDefault();
      return;
    }
    // A press with a modifier key asks the browser for a new tab or window.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpenMemories();
  }

  const hasMemories = saved.savedCount > 0 || saved.keptCount > 0;
  return (
    <p className="point-list-saved" tabIndex={-1}>
      {savedWords(saved)}
      {hasMemories && (
        <>
          {' '}
          <a href="/memories" onClick={openMemories}>
            Memories
          </a>
        </>
      )}
    </p>
  );
}

/**
 * Shows what came of a press, once, and moves the focus there. Used by the page and not by the parts,
 * which are drawn anew on the way back from the memories.
 */
export function useFocusAfterSave(refused: RefusedPoint | undefined, saved: SavedList | undefined) {
  useLayoutEffect(() => {
    if (saved) takeFocus('.point-list-saved', { focusVisible: false });
  }, [saved]);

  useLayoutEffect(() => {
    if (!refused) return;
    const point = document.querySelector<HTMLElement>('.point-list [data-refused]');
    bringIntoView(point);
    // Under very large text the point is higher than the view, with its switch at the top.
    bringIntoView(point?.querySelector('button') ?? null);
    takeFocus('.point-list [data-refused] button');
  }, [refused]);
}

/** Not from a place that the owner has gone to since the press, such as the message box. */
function takeFocus(selector: string, options?: FocusOptions) {
  const { activeElement, body } = document;
  const isAtList = activeElement?.matches('.message-list') || activeElement?.closest('.point-list');
  if (activeElement !== body && !isAtList) return;
  document.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true, ...options });
}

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
