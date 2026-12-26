import { formattedDate } from './formatted-date.ts';

// Numbers are written as the English sentences around them are.
const CENTS = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const WHOLE = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const THOUSANDS = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const MILLIONS = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const TWO_DIGITS = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 2 });

export function dollars(usd: number): string {
  if (usd > 0 && usd < 0.01) return 'under $0.01';
  return `$${CENTS.format(usd)}`;
}

export function creditSize(usd: number): string {
  if (Number.isInteger(usd)) return `$${WHOLE.format(usd)}`;
  return dollars(usd);
}

/** A number of tokens that stands in a row of figures. */
export function tokensShort(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  if (tokens < 10_000) return `${THOUSANDS.format(tokens / 1000)}k`;
  // From here the whole thousands would round to 1,000k.
  if (tokens < 999_500) return `${WHOLE.format(tokens / 1000)}k`;
  return `${MILLIONS.format(tokens / 1_000_000)}M`;
}

/** A number of tokens that stands in a sentence, after "about". */
export function tokensAbout(tokens: number): string {
  return TWO_DIGITS.format(tokens);
}

/** Says neither none nor all where it is only nearly so. */
export function percent(part: number, whole: number): string {
  if (part <= 0) return '0%';
  if (part >= whole) return '100%';
  const rounded = Math.round((part / whole) * 100);
  return `${Math.min(99, Math.max(1, rounded))}%`;
}

/** The day in UTC, where the credit's cycle turns and the server's refusal names it. */
export function dayInUtc(isoDate: string): string {
  return formattedDate(new Date(isoDate), { day: 'numeric', month: 'long', timeZone: 'UTC' });
}
