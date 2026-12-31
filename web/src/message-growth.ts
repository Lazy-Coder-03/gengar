import { Component, type RefObject } from 'react';
import type { ReadMemories } from './reply-parts.ts';

/** Told when parts of messages change their height by themselves, with `HeightChange[]` as `detail`. */
export const HEIGHT_CHANGED = 'gengar-height-changed';

/** The bottom is that of what changed, in the window, as it was before. */
export type HeightChange = { bottomBefore: number; grewBy: number };

/** The list then keeps the place of what is read. The changes go from top to bottom. */
export function tellHeightChanges(startsFrom: HTMLElement, changes: HeightChange[]) {
  startsFrom.dispatchEvent(new CustomEvent(HEIGHT_CHANGED, { bubbles: true, detail: changes }));
}

// What changes its height with the saves: a step line can give way to a remembered line and back. An
// explanation in a step line tells its own growth, and never comes in one draw with new saves.
const LINES = '.reply-steps, .remembered-line';
// The parts of a pixel do not add up exactly.
const NO_CHANGE_PIXELS = 0.01;

type LineGrowthProps = {
  contentsRef: RefObject<HTMLElement | null>;
  memories: ReadMemories | undefined;
};

type Place = { element: Element; top: number; bottom: number };

/**
 * Tells by how much the lines of the chat change their height with its saves. A class, since only
 * that is called right before a change is drawn, when all still stands at its old place.
 */
export class LineGrowth extends Component<LineGrowthProps> {
  override getSnapshotBeforeUpdate(last: LineGrowthProps): Place[] | null {
    const contents = this.props.contentsRef.current;
    if (!contents || last.memories === this.props.memories) return null;
    return placesIn(contents);
  }

  override componentDidUpdate(_props: unknown, _state: unknown, placesBefore: Place[] | null) {
    const contents = this.props.contentsRef.current;
    if (!contents || !placesBefore) return;
    const changes = heightChanges(placesBefore, placesIn(contents));
    if (changes.length > 0) tellHeightChanges(contents, changes);
  }

  override render() {
    return null;
  }
}

/** The places of the parts of each message, between its start and the end of its room. */
function placesIn(contents: HTMLElement): Place[] {
  const places: Place[] = [];
  for (const message of contents.querySelectorAll('article')) {
    const { top } = message.getBoundingClientRect();
    places.push({ element: message, top, bottom: top });
    for (const element of message.children) {
      const box = element.getBoundingClientRect();
      places.push({ element, top: box.top, bottom: box.bottom });
    }
    // The margin of the last part is in the room, and not in the message.
    const room = message.parentElement;
    if (!room) continue;
    const { bottom } = room.getBoundingClientRect();
    places.push({ element: room, top: bottom, bottom });
  }
  return places;
}

/**
 * Looks at the parts that were there before too: at the lines among them, and at the gap above each,
 * where lines may have come or gone.
 */
function heightChanges(before: Place[], now: Place[]): HeightChange[] {
  const changes: HeightChange[] = [];
  function note(bottomBefore: number, grewBy: number) {
    if (Math.abs(grewBy) >= NO_CHANGE_PIXELS) changes.push({ bottomBefore, grewBy });
  }

  const indexBefore = new Map(before.map(({ element }, index) => [element, index]));
  let above: { was: Place; is: Place } | undefined;
  for (const is of now) {
    const index = indexBefore.get(is.element) ?? -1;
    const was = before[index];
    if (!was) continue;
    // Between two messages stand no lines, but a point list can come or go there.
    if (above && !is.element.matches('article')) {
      const gapBefore = was.top - above.was.bottom;
      // The last line that went ends the gap, and without one the part above.
      const { bottom } = before[index - 1] ?? above.was;
      note(bottom, is.top - above.is.bottom - gapBefore);
    }
    if (is.element.matches(LINES)) note(was.bottom, is.bottom - is.top - (was.bottom - was.top));
    above = { was, is };
  }
  return changes;
}
