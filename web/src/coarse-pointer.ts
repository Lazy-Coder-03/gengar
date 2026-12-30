/** Whether a finger works the page, and a field that gets the focus brings up a keyboard. */
export function hasCoarsePointer() {
  return window.matchMedia('(pointer: coarse)').matches;
}
