import type { KeyboardEvent } from 'react';

// As far as a browser scrolls for one press of an arrow.
const ARROW_PIXELS = 40;

/** What is sticky covers this much of the view. */
export function coveredHeightOf(part: HTMLElement): number {
  return Number.parseFloat(getComputedStyle(part).scrollPaddingTop) || 0;
}

/** Where a scroll key leads in a part that scrolls, or nothing for any other key. */
function placeAfterKey(key: string, part: HTMLElement): number | undefined {
  const { scrollTop, scrollHeight, clientHeight } = part;
  const pageHeight = clientHeight - coveredHeightOf(part);
  if (key === 'Home') return 0;
  if (key === 'End') return scrollHeight;
  if (key === 'PageUp') return scrollTop - pageHeight;
  if (key === 'PageDown') return scrollTop + pageHeight;
  if (key === 'ArrowUp') return scrollTop - ARROW_PIXELS;
  if (key === 'ArrowDown') return scrollTop + ARROW_PIXELS;
  return undefined;
}

/**
 * Scrolls a part by a key that was pressed outside it. The focus of a question starts on a button, so
 * the browser would scroll nothing.
 */
export function scrollByKey(event: KeyboardEvent, part: HTMLElement | null) {
  if (!part || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  const place = placeAfterKey(event.key, part);
  if (place === undefined) return;
  const placeBefore = part.scrollTop;
  part.scrollTop = place;
  // Where it cannot scroll, the key is left to the question, which may scroll itself.
  if (part.scrollTop !== placeBefore) event.preventDefault();
}
