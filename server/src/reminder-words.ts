import { clockAt, type ReminderRule, weekDayOf } from './reminder-calendar.ts';

// Own names, because those of `Intl` differ between versions of Node, such as Sep and Sept.
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** As `Fri 1 Jan 2027, 09:00`: always with weekday, date and year, so a wrong day is seen at once. */
export function timeInWords(instant: Date, zone: string): string {
  const clock = clockAt(instant, zone);
  const weekday = WEEKDAYS[weekDayOf(clock) - 1]?.slice(0, 3);
  const month = MONTHS[clock.getUTCMonth()]?.slice(0, 3);
  // Counted from the end, because a year after 9999 has more characters.
  const timeOfDay = clock.toISOString().slice(-13, -8);
  return `${weekday} ${clock.getUTCDate()} ${month} ${clock.getUTCFullYear()}, ${timeOfDay}`;
}

/** As `Every Monday at 09:00`. Null for one that does not repeat. */
export function repeatInWords(rule: ReminderRule): string | null {
  const firstDay = new Date(`${rule.day}T00:00:00Z`);
  switch (rule.repeat) {
    case 'none':
      return null;
    case 'day':
      return `Every day at ${rule.timeOfDay}`;
    case 'week':
      return `${weekDaysInWords(rule.weekDays)} at ${rule.timeOfDay}`;
    case 'month':
      return `Every month on the ${dayOfMonthInWords(firstDay.getUTCDate())} at ${rule.timeOfDay}`;
    case 'year':
      return `Every year on ${dayOfYearInWords(firstDay)} at ${rule.timeOfDay}`;
  }
}

function weekDaysInWords(weekDays: number[] | null): string {
  if (weekDays === null || weekDays.length === 0) throw new Error('A weekly repeat has no weekday');
  const inOrder = weekDays.toSorted((one, other) => one - other);
  if (inOrder.join() === '1,2,3,4,5') return 'Monday to Friday';
  const names = inOrder.map((weekDay) => WEEKDAYS[weekDay - 1]);
  const last = names.pop();
  return names.length === 0 ? `Every ${last}` : `Every ${names.join(', ')} and ${last}`;
}

function dayOfMonthInWords(dayOfMonth: number): string {
  const numbered = `${dayOfMonth}${numberEnding(dayOfMonth)}`;
  // Every month has the first 28 days, and not every one the days after them.
  return dayOfMonth < 29 ? numbered : `${numbered}, or the last day of a shorter month,`;
}

function numberEnding(dayOfMonth: number): string {
  if (dayOfMonth >= 11 && dayOfMonth <= 13) return 'th';
  return ['th', 'st', 'nd', 'rd'][dayOfMonth % 10] ?? 'th';
}

function dayOfYearInWords(day: Date): string {
  const words = `${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]}`;
  return words === '29 February' ? '29 February, or 28 February in other years,' : words;
}
