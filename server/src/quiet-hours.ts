import { clockAt } from './reminder-calendar.ts';

/** From `from` up to `to`, as `22:00` and `07:00`. They go over midnight when `to` is the earlier. */
export type QuietHours = { from: string; to: string };

/** Whether a clock in the zone stands within the quiet hours. Null is for none. */
export function isQuiet(now: Date, quietHours: QuietHours | null, zone: string): boolean {
  if (quietHours === null) return false;
  const { from, to } = quietHours;
  const timeOfDay = clockAt(now, zone).toISOString().slice(-13, -8);
  if (from < to) return timeOfDay >= from && timeOfDay < to;
  return timeOfDay >= from || timeOfDay < to;
}
