import { type RefObject, useLayoutEffect, useState } from 'react';
import type { RowPress } from './reminder-row-presses.ts';

/**
 * While a press waits, the list keeps its scroll position, so that the next row comes to the place of
 * the one that was pressed. Where that was the first in sight, the browser would hold the next one
 * where it stood, and move the list instead. It does so again once the owner scrolls on, since the
 * pressed one can then be out of sight. A newer press starts this anew.
 */
export function useHoldWhileWaiting(
  regionRef: RefObject<HTMLElement | null>, // what scrolls
  waiting: RowPress[],
) {
  // The highest number so far. It stays where the later of two presses is answered first.
  const [newest, setNewest] = useState(0);
  const highest = Math.max(newest, ...waiting.map(({ number }) => number));
  if (highest !== newest) setNewest(highest);
  const isAnyWaiting = waiting.length > 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each newer press holds the list anew
  useLayoutEffect(() => {
    const region = regionRef.current;
    if (!region || !isAnyWaiting) return;
    const letItMove = () => region.style.removeProperty('overflow-anchor');
    region.style.setProperty('overflow-anchor', 'none');
    region.addEventListener('scroll', letItMove);
    return () => {
      region.removeEventListener('scroll', letItMove);
      // The list can have changed with the same drawing, and reading a size lays it out before this ends.
      region.getBoundingClientRect();
      letItMove();
    };
  }, [regionRef, isAnyWaiting, newest]);
}
