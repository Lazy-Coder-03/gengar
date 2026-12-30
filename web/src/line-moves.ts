import { PAUSE_MILLISECONDS } from './press-pause.ts';

// Half the height of a button. Moved by this much, a line can have its button where another was.
export const MOVES_LINES_PIXELS = 22;

// Where a line stands on the screen, and where it stood when its moves were last counted from new.
type Place = { top: number; countedFrom: number; countedAt: number };

/** The places of the remembered lines of a chat. */
export type LinePlaces = Map<Element, Place>;

/** What the owner scrolls is no move of a line. */
export function leaveOutScroll(places: LinePlaces, scrolledBy: number) {
  for (const place of places.values()) {
    place.top -= scrolledBy;
    place.countedFrom -= scrolledBy;
  }
}

/**
 * Says whether a line in sight stands elsewhere than before, and remembers where they stand now.
 * Small moves add up for as long as a press is too soon.
 */
export function haveLinesMoved(places: LinePlaces, list: HTMLElement): boolean {
  const now = performance.now();
  const view = list.getBoundingClientRect();
  const before = new Map(places);
  places.clear();
  let haveMoved = false;
  for (const line of list.querySelectorAll('.remembered-line')) {
    const { top, bottom } = line.getBoundingClientRect();
    const place = before.get(line) ?? { top, countedFrom: top, countedAt: now };
    const goesOn = now - place.countedAt < PAUSE_MILLISECONDS;
    const countedFrom = goesOn ? place.countedFrom : place.top;
    const hasMoved = Math.abs(top - countedFrom) >= MOVES_LINES_PIXELS;
    if (hasMoved && bottom > view.top && top < view.bottom) haveMoved = true;
    const countedAt = goesOn && !hasMoved ? place.countedAt : now;
    places.set(line, { top, countedFrom: hasMoved ? top : countedFrom, countedAt });
  }
  return haveMoved;
}
