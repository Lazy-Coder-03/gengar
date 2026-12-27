const formatters = new Map<string, Intl.DateTimeFormat>();

/**
 * Writes a date in the device's language and time zone. A formatter takes much memory that the browser
 * is slow to free, and a long chat list is drawn again with every piece of a reply, so each form has
 * one for all dates.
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
