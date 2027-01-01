import { firstTimeAfter, type ReminderRule } from './reminder-calendar.ts';
import { TIME_OF_DAY } from './reminders.ts';

const MINUTE_MILLISECONDS = 60_000;
const INTERVALS_IN_MINUTES = [15, 30, 60, 120, 180, 360, 720];
/** For a loop that paces itself, when its run names no time. */
const OWN_PACE_IN_MINUTES = 24 * 60;
const LOOP_REPEATS = ['day', 'week', 'month'] as const satisfies ReminderRule['repeat'][];

export type SetTimes = {
  kind: 'times';
  /** As `09:00`. */
  timeOfDay: string;
  repeat: (typeof LOOP_REPEATS)[number];
  /** From 1 for Monday to 7 for Sunday, and only for a week. */
  weekDays?: number[];
  /** From 1 to 31, and only for a month. A shorter month has it on its last day. */
  monthDay?: number;
};

/** When a loop runs. With `self` each run sets the time of the next. */
export type LoopWhen = { kind: 'interval'; minutes: number } | SetTimes | { kind: 'self' };

/** The first time later than `after`, at which the loop runs again. */
export function nextRunAfter(when: LoopWhen, after: Date, zone: string): Date {
  switch (when.kind) {
    case 'interval':
      return minutesLater(after, when.minutes);
    case 'self':
      return minutesLater(after, OWN_PACE_IN_MINUTES);
    case 'times': {
      const time = firstTimeAfter(calendarRuleOf(when, zone), after);
      if (time === null) throw new Error('A loop has no next time');
      return time;
    }
  }
}

/** When a loop runs that was made or set going now: at once, or at its next set time. */
export function firstRunAt(when: LoopWhen, now: Date, zone: string): Date {
  return when.kind === 'times' ? nextRunAfter(when, now, zone) : now;
}

/** The set times as a reminder would have them. */
export function calendarRuleOf(when: SetTimes, timeZone: string): ReminderRule {
  const { timeOfDay, repeat, weekDays = null, monthDay = 1 } = when;
  // A month repeats on the number of its first day. This one is past, and January has all 31.
  const day = `2000-01-${String(monthDay).padStart(2, '0')}`;
  return { day, timeOfDay, timeZone, repeat, weekDays };
}

/** The sentence for the first thing that is wrong, or undefined. */
export function whyWrongWhen(when: LoopWhen): string | undefined {
  if (when.kind === 'self') return undefined;
  if (when.kind === 'interval') {
    if (INTERVALS_IN_MINUTES.includes(when.minutes)) return undefined;
    return 'The interval is 15 or 30 minutes, or 1, 2, 3, 6 or 12 hours.';
  }

  const { timeOfDay, repeat, weekDays, monthDay } = when;
  if (!TIME_OF_DAY.test(timeOfDay)) return 'This time does not exist. A time is written as 09:00.';
  if (!LOOP_REPEATS.includes(repeat)) return 'A loop repeats every day, week or month.';
  if (repeat === 'week' && !weekDays?.length) return 'Choose at least one weekday.';
  if (repeat !== 'week' && weekDays !== undefined) return 'Weekdays go only with every week.';
  if (weekDays?.some((weekDay) => !isWholeFrom1To(7, weekDay))) {
    return 'A weekday is a number from 1 for Monday to 7 for Sunday.';
  }
  if (repeat === 'month' && !isWholeFrom1To(31, monthDay)) {
    return 'The day of the month is a number from 1 to 31.';
  }
  if (repeat !== 'month' && monthDay !== undefined) {
    return 'A day of the month goes only with every month.';
  }
  return undefined;
}

function isWholeFrom1To(last: number, value: number | undefined): boolean {
  return value !== undefined && Number.isInteger(value) && value >= 1 && value <= last;
}

function minutesLater(instant: Date, minutes: number): Date {
  return new Date(instant.getTime() + minutes * MINUTE_MILLISECONDS);
}
