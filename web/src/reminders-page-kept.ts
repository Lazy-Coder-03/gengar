import { type ComponentType, memo } from 'react';

/**
 * A page that is kept out of sight for its form is not drawn again until it comes back: the app is
 * drawn for every piece of a reply and every letter typed in a chat.
 */
export function notDrawnWhileUnseen<Props extends { isInSight: boolean }>(
  Page: ComponentType<Props>,
) {
  return memo(Page, (before, after) => !before.isInSight && !after.isInSight);
}
