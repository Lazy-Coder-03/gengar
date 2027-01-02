import type { Pool, PoolClient } from 'pg';
import { inTransaction } from './database.ts';
import { lockMoney } from './loop-money.ts';
import { firstRunAt, type LoopWhen, type SetTimes, whyWrongWhen } from './loop-when.ts';
import { MODEL_NAMES, type ModelChoice } from './model.ts';
import { clockAt } from './reminder-calendar.ts';
import { isRealDay, TIME_ZONE } from './reminders.ts';
import { storedLine, storedWords, whyWrongName, whyWrongTask } from './stored-words.ts';

const LOOPS_LIMIT = 50;
const LONGEST_WAY_IN_DAYS = 365;
const KEPT_DAYS = 7;
const DAY_MILLISECONDS = 24 * 60 * 60_000;

/** What the owner asks for, at a make, an edit and a set again. */
export type LoopWish = {
  name: string;
  task: string;
  when: LoopWhen;
  model: ModelChoice['model'];
  /** In whole dollars. */
  monthLimitUsd: number;
  /** As `2027-01-31`. The loop ends after this day. */
  lastDay: string;
};

export type Loop = LoopWish & {
  id: string;
  timeZone: string;
  nextRunAt: Date;
  pausedAt: Date | null;
  pauseReason: 'owner' | 'failures' | 'other_text' | null;
  endedAt: Date | null;
  deletedAt: Date | null;
  /** Goes up with each edit. */
  version: number;
  madeBesideOtherText: boolean;
};

export type LoopRefusal = {
  refused: 'unknown_loop' | 'wrong_field' | 'not_possible' | 'changed_meanwhile';
  sentence: string;
};

export type Loops = {
  /** With a `createId` that is known it gives the loop that was made with it. */
  make(
    wish: LoopWish & { createId?: string },
  ): Promise<{ loop: Loop; isNew: boolean } | LoopRefusal>;
  /**
   * `version` is that of the loop as the owner saw it. What changed holds from the next run on. Sent
   * again, a change or a set again that is stored already gives the loop as it is.
   */
  change(id: string, wish: LoopWish & { version: number }): Promise<Loop | LoopRefusal>;
  pause(id: string): Promise<Loop | LoopRefusal>;
  resume(id: string): Promise<Loop | LoopRefusal>;
  delete(id: string): Promise<Loop | LoopRefusal>;
  /** Brings back a loop that has ended or was deleted. One that stood paused stays so. */
  setAgain(id: string, wish: LoopWish): Promise<Loop | LoopRefusal>;
};

/** The columns of a loop that hold its `when`, as `WHEN_COLUMNS` reads them. */
export type StoredWhen = {
  whenKind: LoopWhen['kind'];
  intervalMinutes: number | null;
  timeOfDay: string | null;
  repeat: SetTimes['repeat'] | null;
  weekDays: number[] | null;
  monthDay: number | null;
};

type StoredLoop = Omit<Loop, 'when'> & StoredWhen;

export const WHEN_COLUMNS = `when_kind as "whenKind", interval_minutes as "intervalMinutes",
  to_char(time_of_day, 'HH24:MI') as "timeOfDay", repeat, week_days as "weekDays",
  month_day as "monthDay"`;

const COLUMNS = `id, name, task, ${WHEN_COLUMNS},
  time_zone as "timeZone", model, month_limit_usd as "monthLimitUsd",
  to_char(last_day, 'YYYY-MM-DD') as "lastDay", next_run_at as "nextRunAt",
  paused_at as "pausedAt", pause_reason as "pauseReason", ended_at as "endedAt",
  deleted_at as "deletedAt", version, made_beside_other_text as "madeBesideOtherText"`;

/**
 * For what is written in the place of `tell_kind`. A limit that gives way before it was told does not
 * count as told in its month, so that the next one reached is.
 */
export const LIMIT_TOLD_FOR =
  "case when tell_kind = 'limit' and told_at is null then null else limit_told_for end";

const UNKNOWN: LoopRefusal = { refused: 'unknown_loop', sentence: 'This loop does not exist.' };
const NEVER_RUNS: LoopRefusal = {
  refused: 'wrong_field',
  sentence: 'It would not run before its last day is over.',
};
const NEVER_RUNS_AGAIN: LoopRefusal = {
  refused: 'wrong_field',
  sentence: 'It would not run again before its last day is over. To end it now, delete it.',
};
const TOO_MANY = notPossible(`There are ${LOOPS_LIMIT} loops already. Delete one first.`);
const HAS_ENDED = notPossible('This loop has ended or was deleted. Set it again first.');
const CHANGED_MEANWHILE: LoopRefusal = {
  refused: 'changed_meanwhile',
  sentence: 'Not saved. This loop was changed meanwhile.',
};

export function createLoops({
  pool,
  now,
  creditSizeUsd,
}: {
  pool: Pool;
  now: () => Date;
  creditSizeUsd: number;
}): Loops {
  function underMoneyLock<Outcome>(
    act: (client: PoolClient) => Promise<Outcome>,
  ): Promise<Outcome> {
    return inTransaction(pool, async (client) => {
      await lockMoney(client);
      return act(client);
    });
  }

  /** Runs an act on one loop, whose row is locked. */
  function onLoop(
    id: string,
    act: (client: PoolClient, kept: Loop) => Promise<Loop | LoopRefusal>,
  ): Promise<Loop | LoopRefusal> {
    return underMoneyLock(async (client) => {
      const statement = `select ${COLUMNS} from loops where id = $1 for update`;
      const kept = await readOne(client, statement, [id]);
      // One that the schedule is about to remove is gone for the page already.
      return kept && !isGone(kept, now()) ? act(client, kept) : UNKNOWN;
    });
  }

  async function whyWrong(
    client: PoolClient,
    wish: LoopWish,
    timeZone: string,
  ): Promise<LoopRefusal | undefined> {
    const sentence =
      whyWrongName(wish.name) ??
      whyWrongTask(wish.task) ??
      whyWrongWhen(wish.when) ??
      whyWrongModel(wish.model) ??
      whyWrongLimit(wish.monthLimitUsd, await readLimitForAll(client, creditSizeUsd)) ??
      whyWrongLastDay(wish.lastDay, now(), timeZone);
    return sentence === undefined ? undefined : { refused: 'wrong_field', sentence };
  }

  return {
    make({ createId, ...wish }) {
      return underMoneyLock(async (client) => {
        // Asked first, because the last day can have passed since the first request.
        const statement = `select ${COLUMNS} from loops where create_id = $1`;
        const known = await readOne(client, statement, [createId]);
        if (known) return { loop: known, isNew: false };

        const wrong = await whyWrong(client, wish, TIME_ZONE);
        if (wrong) return wrong;
        const at = now();
        const nextRunAt = firstRunAt(wish.when, at, TIME_ZONE);
        if (isAfterLastDay(nextRunAt, wish.lastDay, TIME_ZONE)) return NEVER_RUNS;
        if (await isFull(client)) return TOO_MANY;
        const made = await writeOne(
          client,
          `insert into loops
             (name, task, model, month_limit_usd, last_day, when_kind, interval_minutes,
              time_of_day, repeat, week_days, month_day, next_run_at, time_zone, made_at, create_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
          [...fieldValues(wish), ...whenValues(wish.when), nextRunAt, TIME_ZONE, at, createId],
        );
        return { loop: made, isNew: true };
      });
    },

    change(id, { version, ...wish }) {
      return onLoop(id, async (client, kept) => {
        if (hasEnded(kept)) return HAS_ENDED;
        if (kept.version === version + 1 && isSavedAs(kept, wish)) return kept;
        if (kept.version !== version) return CHANGED_MEANWHILE;
        const wrong = await whyWrong(client, wish, kept.timeZone);
        if (wrong) return wrong;
        const keepsWhen = isSameWhen(kept.when, wish.when);
        const nextRunAt = keepsWhen ? kept.nextRunAt : firstRunAt(wish.when, now(), kept.timeZone);
        // After its last run, a loop can still be changed in all but these two.
        const isAsBefore = keepsWhen && kept.lastDay === wish.lastDay;
        if (!isAsBefore && isAfterLastDay(nextRunAt, wish.lastDay, kept.timeZone)) {
          return NEVER_RUNS_AGAIN;
        }
        return rewrite(client, id, wish, nextRunAt);
      });
    },

    pause(id) {
      return onLoop(id, async (client, kept) => {
        if (hasEnded(kept)) return HAS_ENDED;
        if (kept.pausedAt !== null) return kept;
        return writeOne(
          client,
          `update loops set paused_at = $2, pause_reason = 'owner' where id = $1`,
          [id, now()],
        );
      });
    },

    resume(id) {
      return onLoop(id, async (client, kept) => {
        if (hasEnded(kept)) return HAS_ENDED;
        // Another time would put off or repeat a run of a loop that goes on already.
        if (kept.pausedAt === null) return kept;
        // The page shows the whole task before this press, which confirms it as a save does.
        return writeOne(
          client,
          `update loops set paused_at = null, pause_reason = null, failed_in_a_row = 0,
             next_run_at = $2, tell_kind = nullif(tell_kind, 'paused'),
             made_beside_other_text = false
           where id = $1`,
          [id, firstRunAt(kept.when, now(), kept.timeZone)],
        );
      });
    },

    delete(id) {
      return onLoop(id, async (client, kept) => {
        // It keeps the time of the first delete, so it goes when the page said.
        if (kept.deletedAt !== null) return kept;
        return writeOne(
          client,
          `update loops set deleted_at = $2, limit_told_for = ${LIMIT_TOLD_FOR}, tell_kind = null
           where id = $1`,
          [id, now()],
        );
      });
    },

    setAgain(id, wish) {
      return onLoop(id, async (client, kept) => {
        if (!hasEnded(kept)) {
          return isSavedAs(kept, wish) ? kept : notPossible('This loop has not ended.');
        }
        const wrong = await whyWrong(client, wish, kept.timeZone);
        if (wrong) return wrong;
        const nextRunAt = firstRunAt(wish.when, now(), kept.timeZone);
        if (isAfterLastDay(nextRunAt, wish.lastDay, kept.timeZone)) return NEVER_RUNS;
        if (await isFull(client)) return TOO_MANY;
        return rewrite(client, id, wish, nextRunAt);
      });
    },
  };
}

/** Runs a statement on one loop. Undefined when it met none. */
async function readOne(
  client: PoolClient,
  statement: string,
  values: unknown[],
): Promise<Loop | undefined> {
  const { rows } = await client.query<StoredLoop>(statement, values);
  return rows[0] && loopOf(rows[0]);
}

/** Runs a statement that makes a loop, or that changes one whose row is locked. */
async function writeOne(client: PoolClient, statement: string, values: unknown[]): Promise<Loop> {
  const written = await readOne(client, `${statement} returning ${COLUMNS}`, values);
  if (!written) throw new Error('A locked loop is gone');
  return written;
}

/**
 * Writes a wish that is not wrong into a locked row, which then has neither ended nor been deleted.
 * Only for the page: its form shows name and task whole, so a save confirms them and takes the mark
 * of other text off. An act of the agent must not use it.
 */
function rewrite(client: PoolClient, id: string, wish: LoopWish, nextRunAt: Date): Promise<Loop> {
  return writeOne(
    client,
    `update loops set name = $2, task = $3, model = $4, month_limit_usd = $5, last_day = $6,
       when_kind = $7, interval_minutes = $8, time_of_day = $9, repeat = $10, week_days = $11,
       month_day = $12, next_run_at = $13, ended_at = null, deleted_at = null,
       version = version + 1, made_beside_other_text = false,
       tell_kind = case when ended_at is null or tell_kind in ('said', 'paused') then tell_kind end
     where id = $1`,
    [id, ...fieldValues(wish), ...whenValues(wish.when), nextRunAt],
  );
}

/** For `name`, `task`, `model`, `month_limit_usd` and `last_day`. */
function fieldValues({ name, task, model, monthLimitUsd, lastDay }: LoopWish): unknown[] {
  return [storedLine(name), storedWords(task), model, monthLimitUsd, lastDay];
}

/** For `when_kind`, `interval_minutes`, `time_of_day`, `repeat`, `week_days` and `month_day`. */
function whenValues(when: LoopWhen): unknown[] {
  if (when.kind === 'self') return ['self', null, null, null, null, null];
  if (when.kind === 'interval') return ['interval', when.minutes, null, null, null, null];
  const { timeOfDay, repeat, weekDays, monthDay } = when;
  const inOrder = weekDays && [...new Set(weekDays)].sort((one, other) => one - other);
  return ['times', null, timeOfDay, repeat, inOrder ?? null, monthDay ?? null];
}

/** True after a save of this wish, whose answer may have been lost. A save takes the mark off. */
function isSavedAs(kept: Loop, wish: LoopWish): boolean {
  const isSame = JSON.stringify(fieldValues(kept)) === JSON.stringify(fieldValues(wish));
  return isSame && isSameWhen(kept.when, wish.when) && !kept.madeBesideOtherText;
}

function isSameWhen(one: LoopWhen, other: LoopWhen): boolean {
  return JSON.stringify(whenValues(one)) === JSON.stringify(whenValues(other));
}

function loopOf(stored: StoredLoop): Loop {
  const { whenKind, intervalMinutes, timeOfDay, repeat, weekDays, monthDay, ...loop } = stored;
  return { ...loop, when: whenOf(stored) };
}

export function whenOf(stored: StoredWhen): LoopWhen {
  const { whenKind, intervalMinutes, timeOfDay, repeat, weekDays, monthDay } = stored;
  if (whenKind === 'self') return { kind: 'self' };
  if (whenKind === 'interval' && intervalMinutes !== null) {
    return { kind: 'interval', minutes: intervalMinutes };
  }
  if (timeOfDay === null || repeat === null) throw new Error('A stored loop has no when');
  const when: SetTimes = { kind: 'times', timeOfDay, repeat };
  if (weekDays !== null) when.weekDays = weekDays;
  if (monthDay !== null) when.monthDay = monthDay;
  return when;
}

function hasEnded(loop: Loop): boolean {
  return loop.endedAt !== null || loop.deletedAt !== null;
}

function isGone({ deletedAt }: Loop, now: Date): boolean {
  if (deletedAt === null) return false;
  return now.getTime() >= deletedAt.getTime() + KEPT_DAYS * DAY_MILLISECONDS;
}

function whyWrongModel(model: string): string | undefined {
  const isKnown = MODEL_NAMES.some((name) => name === model);
  return isKnown ? undefined : 'The model is Haiku, Sonnet, Opus or Fable.';
}

function whyWrongLimit(monthLimitUsd: number, limitForAll: number): string | undefined {
  if (!Number.isInteger(monthLimitUsd) || monthLimitUsd < 1) {
    return 'The limit of a month is in whole dollars, from $1.00.';
  }
  if (monthLimitUsd > limitForAll) {
    return `That is over the limit for all loops, $${limitForAll.toFixed(2)}.`;
  }
  return undefined;
}

function whyWrongLastDay(lastDay: string, now: Date, timeZone: string): string | undefined {
  if (!isRealDay(lastDay)) return 'This last day does not exist.';
  const today = clockAt(now, timeZone).setUTCHours(0, 0);
  const daysAhead = (new Date(`${lastDay}T00:00:00Z`).getTime() - today) / DAY_MILLISECONDS;
  if (daysAhead < 0) return 'The last day has passed.';
  return daysAhead > LONGEST_WAY_IN_DAYS ? 'The last day is more than a year ahead.' : undefined;
}

function isAfterLastDay(time: Date, lastDay: string, timeZone: string): boolean {
  return clockAt(time, timeZone).toISOString().slice(0, 10) > lastDay;
}

/** Never more than the credit, which the loops share with the chats. */
async function readLimitForAll(client: PoolClient, creditSizeUsd: number): Promise<number> {
  const { rows } = await client.query('select all_limit_usd as "limitUsd" from loop_settings');
  return Math.min(rows[0].limitUsd, creditSizeUsd);
}

async function isFull(client: PoolClient): Promise<boolean> {
  const { rows } = await client.query(
    `select count(*) >= ${LOOPS_LIMIT} as "isFull" from loops
     where ended_at is null and deleted_at is null`,
  );
  return rows[0].isFull;
}

function notPossible(sentence: string): LoopRefusal {
  return { refused: 'not_possible', sentence };
}
