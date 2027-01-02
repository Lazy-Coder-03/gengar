import type { RunResult } from './loop-runs.ts';
import { calendarRuleOf, type LoopWhen } from './loop-when.ts';
import type { Loop } from './loops.ts';
import { repeatInWords, timeInWords } from './reminder-words.ts';
import { TIME_ZONE } from './reminders.ts';

/** The state of a loop as the page shows it, with what its words need. */
export type ShownState =
  | { state: 'deleted'; goneAt: Date }
  | { state: 'ended'; lastDay: string }
  | { state: 'waiting' }
  | { state: 'running'; since: Date }
  | { state: 'paused'; pauseReason: NonNullable<Loop['pauseReason']> }
  | {
      state: 'at_limit';
      limit: 'own' | 'all' | 'credit';
      limitUsd: number;
      /** Null when it would go on only after its last day. */
      goesOnAt: Date | null;
      lastDay: string;
    }
  /**
   * `isHeldUp`: another run has its place, or what is under way holds the money that is left.
   * `startsSoon`: it has just become due, and the schedule has hardly had time to look.
   */
  | { state: 'due'; since: Date; isHeldUp: boolean; startsSoon: boolean }
  /** `nextRunAt` is null when its next run would come only after its last day. */
  | { state: 'coming_up'; nextRunAt: Date | null; lastDay: string };

export type EndedRun = {
  result: RunResult;
  /** What it said. */
  words: string | null;
  /** The limit that it was cut off at. Null when that is not known, or for another result. */
  limitUsd: number | null;
  /** Of its last reply, when that is one that failed. `hasText`: words had come before. */
  failure: { hasText: boolean; error: string | null } | null;
};

type Cost = {
  /** 0 only for a run that never called the model, and null when unknown. */
  costUsd: number | null;
  isEstimate: boolean;
};

const PAUSED_WORDS: Record<NonNullable<Loop['pauseReason']>, string> = {
  owner: 'Paused by you',
  failures: 'Paused: 3 runs in a row failed.',
  other_text: 'Paused until you press Resume. It was made in a chat with text that is not yours.',
};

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

export function stateInWords(shown: ShownState, timeZone: string): string {
  const inWords = (time: Date) => timeInWords(time, timeZone);
  switch (shown.state) {
    case 'deleted':
      return `Deleted. Gone with its runs on ${inWords(shown.goneAt)}`;
    case 'ended':
      return `Ended, its last day was ${lastDayInWords(shown.lastDay)}`;
    case 'waiting':
      return 'A command waits for your answer. No run starts before that.';
    case 'running':
      return `Running since ${inWords(shown.since)}`;
    case 'paused':
      return pausedInWords(shown.pauseReason);
    case 'at_limit':
      return shown.goesOnAt === null
        ? `${limitInWords(shown)} No more runs before its last day, ${lastDayInWords(shown.lastDay)}.`
        : `${limitInWords(shown)} Goes on ${dayInWords(shown.goesOnAt, timeZone)}.`;
    case 'due': {
      const since = `Due since ${inWords(shown.since)}`;
      if (shown.isHeldUp) return `${since}. It starts once what is under way has ended.`;
      return shown.startsSoon ? 'Starts in a moment' : since;
    }
    case 'coming_up':
      return shown.nextRunAt === null
        ? `No more runs. Its last day is ${lastDayInWords(shown.lastDay)}.`
        : `Next run ${inWords(shown.nextRunAt)}`;
  }
}

export function pausedInWords(reason: NonNullable<Loop['pauseReason']>): string {
  return PAUSED_WORDS[reason];
}

function limitInWords({ limit, limitUsd }: Extract<ShownState, { state: 'at_limit' }>): string {
  if (limit === 'credit') return 'The month’s credit is used up.';
  const dollars = `$${limitUsd.toFixed(2)}`;
  return limit === 'own'
    ? `At its limit of ${dollars}.`
    : `All loops are at their limit of ${dollars}.`;
}

/** As `Fri 1 Jan 2027`. */
function dayInWords(instant: Date, timeZone: string): string {
  return timeInWords(instant, timeZone).replace(/, .*$/, '');
}

/** The words for a day such as `2027-01-31`. */
export function lastDayInWords(lastDay: string): string {
  return dayInWords(new Date(`${lastDay}T00:00:00Z`), 'UTC');
}

/** How a run ended, in the list of the runs. */
export function resultInWords({ result, words, limitUsd, failure }: EndedRun): string {
  switch (result) {
    case 'said':
      if (words === null) throw new Error('A run that said something has no words');
      return words;
    case 'nothing':
      return 'Nothing to say';
    case 'no_result':
      return 'Ended without a result. Read the run.';
    case 'denied':
      return 'Ended after you denied a command';
    case 'closed':
      return 'Ended with the loop. Its command did not run.';
    case 'stopped':
      return 'Stopped by you';
    case 'limit':
      return limitUsd === null
        ? 'Cut off at the limit'
        : `Cut off at the limit of $${limitUsd.toFixed(2)}`;
    case 'failed':
      return failure === null ? 'Failed' : `Failed. ${failureInWords(failure)}`;
    case 'server_stopped':
      return 'Cut off when the server stopped';
  }
}

/** In the words of a chat. The stored sentence has no full stop. */
function failureInWords({ hasText, error }: NonNullable<EndedRun['failure']>): string {
  const whatHappened = hasText ? 'The reply broke off.' : 'No reply.';
  return error === null ? whatHappened : `${whatHappened} ${error}.`;
}

/** How a run ended, as sentences under its reply. Null where its cost stands there alone. */
export function statusInWords(run: EndedRun): string | null {
  if (run.result === 'said' || run.result === 'denied') return null;
  if (run.result === 'no_result') return 'It did not say whether there is something to tell you.';
  const words = resultInWords(run);
  return words.endsWith('.') ? words : `${words}.`;
}

/** The last run that has ended, as one line in the list of the loops. */
export function lastResultInWords(
  run: (EndedRun & { startedAt: Date }) | undefined,
  timeZone: string,
): string {
  if (run === undefined) return 'No run yet';
  const result = resultInWords(run);
  // Behind the time it begins no sentence. What the run said stays as it is.
  const words = run.result === 'said' ? result : result.charAt(0).toLowerCase() + result.slice(1);
  return `${timeInWords(run.startedAt, timeZone)}: ${words}`;
}

/** What a run cost, as it stands alone or inside a sentence. */
export function costInWords({ costUsd, isEstimate }: Cost): string {
  if (costUsd === null) return 'Cost not known';
  if (costUsd > 0 && costUsd < 0.01) return 'under $0.01';
  const dollars = `$${costUsd.toFixed(2)}`;
  return isEstimate ? `about ${dollars}` : dollars;
}

/** The cost of a run under its status line, if it has one. */
export function costAfter(statusLine: string | null, cost: Cost): string {
  const words = costInWords(cost);
  return statusLine === null ? words : withCapital(words);
}

/** As `$0.42 of $5.00`. */
export function monthInWords(usedUsd: number, limitUsd: number): string {
  return `${sumInWords(usedUsd)} of $${limitUsd.toFixed(2)}`;
}

export function monthOfAllInWords({
  usedUsd,
  limitUsd,
  goesOnAt,
  timeZone,
}: {
  usedUsd: number;
  limitUsd: number;
  goesOnAt: Date;
  timeZone: string;
}): string {
  const used = withCapital(monthInWords(usedUsd, limitUsd));
  const nextMonth = `The next month starts on ${dayInWords(goesOnAt, timeZone)}.`;
  return `${used} used this month. ${nextMonth}`;
}

/** What several runs cost together. */
export function sumInWords(costUsd: number): string {
  return costInWords({ costUsd, isEstimate: false });
}

function withCapital(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}
