const MINUTE_MILLISECONDS = 60_000;
const DAY_MILLISECONDS = 24 * 60 * MINUTE_MILLISECONDS;

/** From any day on, each repeat has a day within a year, and a leap year has 366. */
const LONGEST_WAY_IN_DAYS = 366;

/** A zone that crosses the date line skips a whole day, and none skips more. */
const LONGEST_GAP_IN_MINUTES = 24 * 60;

/** When a reminder comes, as the owner's clock shows it. */
export interface ReminderRule {
  /** The first day, as `2027-01-31`. A month or a year repeats on its number. */
  day: string;
  /** As `09:00`. */
  timeOfDay: string;
  timeZone: string;
  repeat: 'none' | 'day' | 'week' | 'month' | 'year';
  /** From 1 for Monday to 7 for Sunday. Null unless `repeat` is `week`. */
  weekDays: number[] | null;
}

// Making one takes a tenth of a millisecond, which a list of reminders would pay for each of its times.
const clocksByZone = new Map<string, Intl.DateTimeFormat>();

function clockOf(zone: string): Intl.DateTimeFormat {
  const known = clocksByZone.get(zone);
  if (known !== undefined) return known;
  const clock = new Intl.DateTimeFormat('en', {
    timeZone: zone,
    hourCycle: 'h23',
    era: 'short',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  });
  clocksByZone.set(zone, clock);
  return clock;
}

/** What a clock in the zone shows, to the minute, as a date whose UTC fields hold it. */
export function clockAt(instant: Date, zone: string): Date {
  const parts = clockOf(zone).formatToParts(instant);
  const textOf = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value;
  const read = (type: Intl.DateTimeFormatPartTypes) => Number(textOf(type));
  // The year before the year 1 is 1 BC to the format, and 0 to a date.
  const year = textOf('era') === 'BC' ? 1 - read('year') : read('year');
  // Not `Date.UTC`, which takes the year 27 for 1927.
  const clock = new Date(0);
  clock.setUTCFullYear(year, read('month') - 1, read('day'));
  clock.setUTCHours(read('hour'), read('minute'));
  return clock;
}

/** How many milliseconds the zone's clock is ahead of UTC. The instant is one of a whole minute. */
function offsetAt(instant: number, zone: string): number {
  return clockAt(new Date(instant), zone).getTime() - instant;
}

/**
 * When a clock in the zone shows this day and time. A time that comes twice is the earlier one, and
 * one that the zone skips is the first instant after the gap.
 */
export function instantOf(day: string, timeOfDay: string, zone: string): Date {
  const shown = new Date(`${day}T${timeOfDay}:00Z`).getTime();
  // No zone changes its clocks twice within these two days.
  const offsetBefore = offsetAt(shown - DAY_MILLISECONDS, zone);
  const offsetAfter = offsetAt(shown + DAY_MILLISECONDS, zone);

  const beforeChange = shown - offsetBefore;
  if (offsetAt(beforeChange, zone) === offsetBefore) return new Date(beforeChange);
  // In a gap this is still before the change, so the clock is followed up to it.
  const beforeGapEnds = shown - offsetAfter;
  for (let minutes = 0; minutes <= LONGEST_GAP_IN_MINUTES; minutes++) {
    const instant = beforeGapEnds + minutes * MINUTE_MILLISECONDS;
    if (offsetAt(instant, zone) === offsetAfter) return new Date(instant);
  }
  throw new Error('No instant fits the day and time');
}

/** The first time of the rule that is later than the instant. Null when it has none any more. */
export function firstTimeAfter(rule: ReminderRule, instant: Date): Date | null {
  if (rule.repeat === 'none') {
    const onlyTime = instantOf(rule.day, rule.timeOfDay, rule.timeZone);
    return onlyTime > instant ? onlyTime : null;
  }

  const firstDay = startOfDay(rule.day);
  const dayOfInstant = clockAt(instant, rule.timeZone).setUTCHours(0, 0);
  const start = Math.max(firstDay.getTime(), dayOfInstant);
  for (let daysOn = 0; daysOn <= LONGEST_WAY_IN_DAYS; daysOn++) {
    const day = new Date(start + daysOn * DAY_MILLISECONDS);
    if (!fallsOn(rule, firstDay, day)) continue;
    const time = instantOf(dayTextOf(day), rule.timeOfDay, rule.timeZone);
    if (time > instant) return time;
  }
  throw new Error('No day fits the repeat');
}

function fallsOn(rule: ReminderRule, firstDay: Date, day: Date): boolean {
  if (rule.repeat === 'day') return true;
  if (rule.repeat === 'week') return rule.weekDays?.includes(weekDayOf(day)) ?? false;
  if (rule.repeat === 'year' && day.getUTCMonth() !== firstDay.getUTCMonth()) return false;
  // A shorter month has the day on its last one.
  const dayOfMonth = Math.min(firstDay.getUTCDate(), lastDayOfMonth(day));
  return day.getUTCDate() === dayOfMonth;
}

/** From 1 for Monday to 7 for Sunday. */
export function weekDayOf(day: Date): number {
  return day.getUTCDay() || 7;
}

function lastDayOfMonth(day: Date): number {
  const lastDay = new Date(day);
  // Day 0 of the next month.
  lastDay.setUTCMonth(day.getUTCMonth() + 1, 0);
  return lastDay.getUTCDate();
}

function startOfDay(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

function dayTextOf(day: Date): string {
  // Counted from the end, because a year after 9999 has more characters.
  return day.toISOString().slice(0, -'T00:00:00.000Z'.length);
}
