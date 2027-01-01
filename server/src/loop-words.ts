import { calendarRuleOf, type LoopWhen } from './loop-when.ts';
import { repeatInWords } from './reminder-words.ts';
import { TIME_ZONE } from './reminders.ts';

/** As `Every 3 hours` or `Every Monday at 09:00`. */
export function whenInWords(when: LoopWhen): string {
  if (when.kind === 'self') return 'Gengar decides';
  if (when.kind === 'interval') return intervalInWords(when.minutes);
  // The words do not name the zone, so any one gives the same.
  const words = repeatInWords(calendarRuleOf(when, TIME_ZONE));
  if (words === null) throw new Error('A loop does not repeat');
  return words;
}

function intervalInWords(minutes: number): string {
  if (minutes < 60) return `Every ${minutes} minutes`;
  return minutes === 60 ? 'Every hour' : `Every ${minutes / 60} hours`;
}

/** What a run cost. `costUsd` is 0 only for one that never called the model, and null when unknown. */
export function costInWords({
  costUsd,
  isEstimate,
}: {
  costUsd: number | null;
  isEstimate: boolean;
}): string {
  if (costUsd === null) return 'Cost not known';
  if (costUsd > 0 && costUsd < 0.01) return 'under $0.01';
  const dollars = `$${costUsd.toFixed(2)}`;
  return isEstimate ? `about ${dollars}` : dollars;
}
