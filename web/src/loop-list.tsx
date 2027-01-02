import {
  Fragment,
  type MouseEvent,
  type Ref,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from 'react';
import { LoopRow } from './loop-row.tsx';
import type { LoopPart, LoopRow as Row } from './loops-types.ts';
import { isPressTooSoonAfter } from './press-pause.ts';
// The headings have the build of the memory list.
import './memory-list.css';
import './loop-list.css';

const PARTS: { part: LoopPart; heading: string }[] = [
  { part: 'for_you', heading: 'For you' },
  { part: 'coming_up', heading: 'Coming up' },
  { part: 'paused', heading: 'Paused' },
  { part: 'ended', heading: 'Ended' },
  { part: 'deleted', heading: 'Deleted in the last 7 days' },
];

/** Stops a press on a row that comes too soon after rows have moved. */
export type HoldRowPress = (event: MouseEvent) => void;

type LoopListProps = {
  loops: Row[];
  onOpen(loopId: string): void;
  // For a page that holds presses itself: this one comes first there, or it would not hear of a press
  // that the page has stopped.
  holdRef?: Ref<HoldRowPress>;
};

/** The loops in the parts of the page, each part with them in the order that they are given in. */
export function LoopList({ loops, onOpen, holdRef }: LoopListProps) {
  const parts = PARTS.map(({ part, heading }) => ({
    heading,
    rows: loops.filter((loop) => loop.part === part),
  }));
  const idsByPart = parts.map(({ rows }) => rows.map(({ id }) => id));
  const ids = idsByPart.flat();
  const focusHandlers = useKeptRowFocus(ids);
  const holdPressTooSoon = useRestAfterRowsMove(JSON.stringify(idsByPart));
  useImperativeHandle(holdRef, () => holdPressTooSoon);
  return parts.map(({ heading, rows }) => {
    if (rows.length === 0) return null;
    return (
      <Fragment key={heading}>
        <h2 className="memory-list-heading">{heading}</h2>
        <ul className="loop-list" {...focusHandlers} onClickCapture={holdPressTooSoon}>
          {rows.map((loop) => (
            <li key={loop.id}>
              <LoopRow loop={loop} onOpen={onOpen} />
            </li>
          ))}
        </ul>
      </Fragment>
    );
  });
}

/**
 * A row that a read moves to another part is drawn anew there and would drop the focus, and it gets it
 * back. A loop that is gone gives it to the row that then stands in its place: the next one, or else
 * the one before. `ids` are the rows from top to bottom.
 */
function useKeptRowFocus(ids: string[]) {
  const drawnIdsRef = useRef(ids);
  const focusedRef = useRef<{ id: string; showedRing: boolean }>(undefined);

  useLayoutEffect(() => {
    const before = drawnIdsRef.current;
    drawnIdsRef.current = ids;
    const focused = focusedRef.current;
    // A removed link leaves the focus on the body.
    if (!focused || document.activeElement !== document.body) return;
    const place = before.indexOf(focused.id);
    const nearest = [focused.id, ...before.slice(place + 1), ...before.slice(0, place).reverse()];
    const successor = nearest.find((id) => ids.includes(id));
    if (successor === undefined) return;
    const link = document.querySelector<HTMLElement>(`.loop-list a[href="/loops/${successor}"]`);
    link?.focus({ preventScroll: true, focusVisible: focused.showedRing });
  });

  function noteFocus({ target }: { target: Element }) {
    const id = target.getAttribute('href')?.split('/').pop();
    if (id !== undefined) focusedRef.current = { id, showedRing: target.matches(':focus-visible') };
  }

  // React calls it for no link that it removes, so here the owner has left the link. One in a window
  // that loses the focus stays the active one.
  function forgetFocus({ target }: { target: Element }) {
    if (document.activeElement !== target) focusedRef.current = undefined;
  }

  return { onFocus: noteFocus, onBlur: forgetFocus };
}

/**
 * No row glides, so a read can put another row under a finger that is on its way. For a moment after
 * `rowsByPart` changed no press counts, and such a press starts the moment anew: steady taps are all
 * meant for what stood there before. The list as it arrives takes a press at once.
 */
function useRestAfterRowsMove(rowsByPart: string) {
  const drawnRef = useRef(rowsByPart);
  const movedAtRef = useRef(Number.NEGATIVE_INFINITY);

  useLayoutEffect(() => {
    if (drawnRef.current === rowsByPart) return;
    drawnRef.current = rowsByPart;
    movedAtRef.current = performance.now();
  }, [rowsByPart]);

  return (event: MouseEvent) => {
    if (!isPressTooSoonAfter(movedAtRef.current)) return;
    movedAtRef.current = performance.now();
    event.preventDefault();
    event.stopPropagation();
  };
}
