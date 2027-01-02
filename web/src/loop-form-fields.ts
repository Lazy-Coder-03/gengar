import type { Loop, LoopWhen, LoopWish } from './loops-types.ts';
import type { Model } from './types.ts';

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;
// All the year, and the server takes a day and a time for those of Kolkata on any device.
const KOLKATA_AHEAD_MILLISECONDS = 5.5 * 60 * 60 * 1000;
// What the server takes at most.
const LONGEST_WAY_IN_DAYS = 365;
const FIRST_LENGTH_IN_DAYS = 30;

// The server drops a joiner after a word, where nothing shows it. The same rule as in
// server/src/stored-words.ts, without the `v` flag, which stops the page in older browsers.
const JOINER_AFTER_WORD =
  /(?<=(?![\p{DI}\p{ExtPict}])[\p{L}\p{M}])[\u200c\u200d](?![\p{L}\p{M}])/gu;

type SetTimes = Extract<LoopWhen, { kind: 'times' }>;

/** What the form shows. Each kind of when keeps its values while another one is chosen. */
export type LoopFields = {
  name: string;
  task: string;
  whenKind: LoopWhen['kind'];
  minutes: number;
  timeOfDay: string;
  repeat: SetTimes['repeat'];
  weekDays: number[]; // from 1 for Monday, in their order
  monthDay: number;
  model: Model;
  monthLimit: string; // as it is typed
  lastDay: string;
};

/** Such a loop is set again, and not edited. */
export function hasEnded({ state }: Loop): boolean {
  return state === 'ended' || state === 'deleted';
}

/** What the form begins with: the values of a new loop, or those of the one that is changed. */
export function firstFields(loop: Loop | undefined, isSetAgain: boolean): LoopFields {
  const today = dayFromToday(0);
  const fields: LoopFields = {
    name: '',
    task: '',
    whenKind: 'interval',
    minutes: 180,
    timeOfDay: '09:00',
    repeat: 'day',
    weekDays: [weekDayOf(today)],
    monthDay: Number(today.slice(8)),
    model: 'haiku',
    monthLimit: '5',
    lastDay: dayFromToday(FIRST_LENGTH_IN_DAYS),
  };
  if (!loop) return fields;

  const { when } = loop;
  fields.name = loop.name;
  fields.task = loop.task;
  fields.whenKind = when.kind;
  fields.model = loop.model;
  fields.monthLimit = String(loop.monthLimitUsd);
  if (!isSetAgain) fields.lastDay = loop.lastDay;
  if (when.kind === 'interval') fields.minutes = when.minutes;
  if (when.kind === 'times') {
    fields.timeOfDay = when.timeOfDay;
    fields.repeat = when.repeat;
    fields.weekDays = when.weekDays ?? fields.weekDays;
    fields.monthDay = when.monthDay ?? fields.monthDay;
  }
  return fields;
}

/** The limit for one loop is never over that for all, or the form could not be saved as it opens. */
export function withinLimit(fields: LoopFields, limitForAll: number): LoopFields {
  if (Number(fields.monthLimit) <= limitForAll) return fields;
  return { ...fields, monthLimit: String(limitForAll) };
}

const LEAST_BUDGET_USD = 0.01; // as the server asks for a run

/**
 * Whether the server starts a run because of this change: another interval, or Gengar that decides,
 * is due at once. Never where something keeps the loop from running all the same, by `loopNow`, as it
 * was read last. `loop` is the one that the form began with.
 */
export function startsRunAtOnce(loop: Loop, loopNow: Loop, wish: LoopWish): boolean {
  const { when } = wishOf(firstFields(loop, false));
  if (wish.when.kind === 'times') return false;
  if (JSON.stringify(when) === JSON.stringify(wish.when)) return false;
  const { state, pauseReason, monthUsedUsd } = loopNow;
  if (pauseReason !== null || hasEnded(loopNow)) return false;
  if (state === 'waiting' || state === 'at_limit') return false;
  // The run under way then sets the time of the next one as it ends.
  if (state === 'running' && wish.when.kind === 'self') return false;
  return wish.monthLimitUsd - monthUsedUsd >= LEAST_BUDGET_USD;
}

export function wishOf(fields: LoopFields): LoopWish {
  const { name, task, model, monthLimit, lastDay } = fields;
  return { name, task, when: whenOf(fields), model, monthLimitUsd: Number(monthLimit), lastDay };
}

function whenOf({
  whenKind,
  minutes,
  timeOfDay,
  repeat,
  weekDays,
  monthDay,
}: LoopFields): LoopWhen {
  if (whenKind === 'self') return { kind: 'self' };
  if (whenKind === 'interval') return { kind: 'interval', minutes };
  if (repeat === 'week') return { kind: 'times', timeOfDay, repeat, weekDays };
  if (repeat === 'month') return { kind: 'times', timeOfDay, repeat, monthDay };
  return { kind: 'times', timeOfDay, repeat };
}

/** Whether the server has this loop with just these values, its words compared as it stores them. */
export function isStoredAs(stored: Loop, wish: LoopWish): boolean {
  if (hasEnded(stored)) return false;
  const kept = wishOf(firstFields(stored, false));
  return JSON.stringify(withStoredWords(kept)) === JSON.stringify(withStoredWords(wish));
}

function withStoredWords(wish: LoopWish): LoopWish {
  const name = storedWords(wish.name).replace(/ {2,}/g, ' ');
  return { ...wish, name, task: storedWords(wish.task) };
}

function storedWords(words: string): string {
  return words.replace(JOINER_AFTER_WORD, '').trim();
}

/** The first and the last day that the server takes for the last day of a loop. */
export function lastDayLimits(): { min: string; max: string } {
  return { min: dayFromToday(0), max: dayFromToday(LONGEST_WAY_IN_DAYS) };
}

function dayFromToday(days: number): string {
  const time = Date.now() + KOLKATA_AHEAD_MILLISECONDS + days * DAY_MILLISECONDS;
  return new Date(time).toISOString().slice(0, 10);
}

function weekDayOf(day: string): number {
  // A date counts from 0 for Sunday.
  return new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
}
