const formatters = new Map<string, Intl.DateTimeFormat>();

/**
 * Writes a date in the device's language and time zone. A formatter takes much memory that the browser
 * is slow to free, and each change of a long chat list writes many dates, so each form has one for all
 * dates.
 */
export function formattedDate(date: Date, options: Intl.DateTimeFormatOptions): string {
  // A formatter keeps the time zone it was made in, and the device may since have moved to another.
  const key = `${new Date().getTimezoneOffset()} ${JSON.stringify(options)}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(undefined, options);
    formatters.set(key, formatter);
  }
  return formatter.format(date);
}

/** The day of a stored time, with its month in full and its year. */
export function wholeDay(date: string): string {
  return formattedDate(new Date(date), { day: 'numeric', month: 'long', year: 'numeric' });
}

/** The day of a stored time, with its month in short, and with its year when it is another one. */
export function shortDay(date: string): string {
  const day = new Date(date);
  if (day.getFullYear() === new Date().getFullYear()) {
    return formattedDate(day, { day: 'numeric', month: 'short' });
  }
  return formattedDate(day, { day: 'numeric', month: 'short', year: 'numeric' });
}
