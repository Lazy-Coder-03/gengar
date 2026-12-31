import type { Pool } from 'pg';
import { inTransaction } from './database.ts';
import { firstTimeAfter, type ReminderRule } from './reminder-calendar.ts';
import { errorKind } from './replies.ts';

const TICK_MILLISECONDS = 15_000;
const BATCH_SIZE = 50;

export type ReminderSchedule = {
  /** Makes each reminder due whose time has come, and removes those that ended 7 days ago. */
  tick(): Promise<void>;
  start(): void;
  /** Resolves once a running tick has ended. */
  stop(): Promise<void>;
};

type ComingReminder = ReminderRule & { id: string; nextDueAt: Date };

export function createReminderSchedule({
  pool,
  now,
}: {
  pool: Pool;
  now: () => Date;
}): ReminderSchedule {
  let timer: NodeJS.Timeout | undefined;
  let runningTick: Promise<void> | undefined;

  async function claimAndRemove(): Promise<void> {
    try {
      const at = now();
      await claimDueTimes(pool, at);
      await removeEnded(pool, at);
    } catch (error) {
      // What was not claimed or not removed is still there for the next tick.
      console.error(`Reminders could not be claimed or removed (${errorKind(error)})`);
    }
  }

  function tick(): Promise<void> {
    runningTick ??= claimAndRemove().finally(() => {
      runningTick = undefined;
    });
    return runningTick;
  }

  return {
    tick,
    start() {
      timer = setInterval(tick, TICK_MILLISECONDS);
      // The process ends without waiting for a next tick.
      timer.unref();
      tick();
    },
    async stop() {
      clearInterval(timer);
      await runningTick;
    },
  };
}

async function claimDueTimes(pool: Pool, now: Date): Promise<void> {
  let lastId: string | undefined = '0';
  while (lastId !== undefined) lastId = await claimBatch(pool, now, lastId);
}

/** Returns the last id of a full batch, after which the next one begins. */
function claimBatch(pool: Pool, now: Date, afterId: string): Promise<string | undefined> {
  return inTransaction(pool, async (client) => {
    // The id keeps a row that the update below leaves as it is from coming in every batch.
    // A row that an act or another server holds is left to the next tick.
    const { rows } = await client.query<ComingReminder>(
      `select id, to_char(day, 'YYYY-MM-DD') as day, to_char(time_of_day, 'HH24:MI') as "timeOfDay",
         time_zone as "timeZone", repeat, week_days as "weekDays", next_due_at as "nextDueAt"
       from reminders
       where next_due_at <= $1 and paused_at is null and ended_at is null and id > $2
       order by id limit ${BATCH_SIZE} for update skip locked`,
      [now, afterId],
    );
    for (const reminder of rows) {
      const { due, next } = timesAround(reminder, now);
      await client.query(
        `update reminders set due_at = $2, next_due_at = $3, is_due = true, is_late = false,
           notify_at = $2, done_at = null, send_started_at = null, send_result = null
         where id = $1 and (due_at is null or due_at < $2)`,
        [reminder.id, due, next],
      );
    }
    return rows.length === BATCH_SIZE ? rows.at(-1)?.id : undefined;
  });
}

/** The last time that has come, however many were missed, and the first that has not. */
function timesAround(reminder: ComingReminder, now: Date): { due: Date; next: Date | null } {
  let due = reminder.nextDueAt;
  let next = firstTimeAfter(reminder, due);
  while (next !== null && next <= now) {
    due = next;
    next = firstTimeAfter(reminder, due);
  }
  return { due, next };
}

async function removeEnded(pool: Pool, now: Date): Promise<void> {
  await pool.query("delete from reminders where ended_at < $1::timestamptz - interval '7 days'", [
    now,
  ]);
}
