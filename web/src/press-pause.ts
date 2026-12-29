// For this long after a control has taken another's place, a press there does nothing: it would be
// the second tap of a double tap that was meant for the old one.
export const PAUSE_MILLISECONDS = 400;

export function isPressTooSoonAfter(changedAt: number): boolean {
  return performance.now() - changedAt < PAUSE_MILLISECONDS;
}
