import { type RefObject, useLayoutEffect, useRef } from 'react';
import type { LoopsPlace, RemindersPlace } from './chat-address.ts';
import { rowOf } from './reminder-list.tsx';
import type { RemindersList } from './reminders-types.ts';

type Arrival = {
  regionRef: RefObject<HTMLElement | null>; // what scrolls
  place: RemindersPlace; // a new object at each arrival
  markedId: string | undefined; // the row of the address, until the first press in the list
  list?: RemindersList;
  isAnswered: boolean; // the read that was asked for at this place, also where it failed
};

/**
 * Brings the row of the address to the top and gives it the focus. Once more with the list of the
 * arrival, which can be the first or have the row in another part. No later read moves the list under
 * the owner.
 */
export function useArrival({ regionRef, place, markedId, list, isAnswered }: Arrival) {
  const arrivalRef = useRef<{ place: RemindersPlace; isOver: boolean }>(undefined);
  useLayoutEffect(() => {
    const region = regionRef.current;
    const isFirst = arrivalRef.current?.place !== place;
    if (!isFirst && arrivalRef.current?.isOver) return;
    arrivalRef.current = { place, isOver: list !== undefined && isAnswered };
    const row = markedId === undefined ? null : rowOf(markedId);
    if (!region || !row) return;
    bringToTop(row, region);
    // By the time the newer list comes, the owner can have gone to a button.
    const { activeElement } = document;
    if (isFirst || activeElement === document.body || activeElement === region) {
      row.focus({ preventScroll: true, focusVisible: false });
    }
  }, [regionRef, list, place, isAnswered, markedId]);
}

/**
 * A list starts at its top where the owner comes to it from another place, and from a form that this
 * laid aside. Else the browser gives a page that was hidden the place at which it was left. A form that
 * is closed has the place of its list itself.
 */
export function useTopOfList(
  regionRef: RefObject<HTMLElement | null>, // what scrolls
  place: RemindersPlace | LoopsPlace, // a new object at each step
  isListInSight: boolean, // not the form in its place, nor another page
) {
  const leftAtRef = useRef<RemindersPlace | LoopsPlace>(undefined);
  useLayoutEffect(() => {
    if (!isListInSight) {
      leftAtRef.current = place;
      return;
    }
    const isBack = leftAtRef.current !== undefined && leftAtRef.current !== place;
    leftAtRef.current = undefined;
    if (isBack && regionRef.current) regionRef.current.scrollTop = 0;
  }, [regionRef, place, isListInSight]);
}

/** Right under the bar, or under what stays in sight there: a notice, and the way to a laid aside form. */
function bringToTop(row: HTMLElement, region: HTMLElement) {
  let roomOver = 0;
  const parts = '.all-memories-notice, .page-views-row, .page-views-new';
  for (const part of region.querySelectorAll(parts)) {
    if (getComputedStyle(part).position === 'sticky') {
      roomOver += part.getBoundingClientRect().height;
    }
  }
  // The page keys keep the room that the stylesheet gives them.
  region.style.scrollPaddingTop = `${roomOver}px`;
  row.scrollIntoView({ block: 'start' });
  region.style.scrollPaddingTop = '';
}
