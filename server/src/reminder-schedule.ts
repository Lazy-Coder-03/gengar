import type { Pool } from 'pg';
import { inTransaction } from './database.ts';
import type { PushDevices } from './push-devices.ts';
import type { PushDevice, PushSender } from './push-sender.ts';
import { firstTimeAfter, type ReminderRule } from './reminder-calendar.ts';
import { type DueReminder, notificationFor } from './reminder-notification.ts';
import { errorKind } from './replies.ts';

const TICK_MILLISECONDS = 15_000;
const BATCH_SIZE = 50;
// Many reminders can have the same time, and each is a request to every device at once.
const SENDS_PER_TICK = 20;
/** The waits before the second and the third try. */
const TRY_AGAIN_MILLISECONDS = [5_000, 30_000];
// Three tries of 15 s with their waits end before it.
const ROUND_LIMIT_MILLISECONDS = 90_000;
// The push service may have what was sent already, and its answer tells. It comes within a second as
// a rule.
const ANSWER_AFTER_STOP_MILLISECONDS = 4_000;

const DUE_COLUMNS = `id, words, time_zone as "timeZone", due_at as "dueAt",
  next_due_at as "nextDueAt", paused_at as "pausedAt", is_late as "isLate",
  send_started_at as "sendStartedAt"`;

export type ReminderSchedule = {
  /**
   * Makes each reminder due whose time has come, sends the notifications, and removes what ended
   * 7 days ago. Resolves once every notification that is under way has its result.
   */
  tick(): Promise<void>;
  start(): void;
  /**
   * Tries nothing again. Resolves once a request that is under way has its answer, or after 4
   * seconds without one, and what is known is written.
   */
  stop(): Promise<void>;
};

type ComingReminder = ReminderRule & { id: string; nextDueAt: Date };

export function createReminderSchedule({
  pool,
  now,
  devices,
  sender,
  publicAddress,
}: {
  pool: Pool;
  now: () => Date;
  devices: Pick<PushDevices, 'settings' | 'listOn' | 'stop'>;
  sender: PushSender;
  /** Where the page is opened, without a slash at its end. */
  publicAddress: string;
}): ReminderSchedule {
  let timer: NodeJS.Timeout | undefined;
  let runningTick: Promise<void> | undefined;
  const stopping = new AbortController();
  /** Ends the requests that are still without an answer some seconds after a stop. */
  const givingUp = new AbortController();
  /** One for each reminder whose notification is under way. They outlast their tick. */
  const rounds = new Set<Promise<void>>();

  async function runTick(): Promise<void> {
    try {
      const at = now();
      await claimDueTimes(pool, at);
      await startRounds(at);
      await markCutOffRounds(pool, at);
      await removeEnded(pool, at);
    } catch (error) {
      // What was not claimed, sent or removed is still there for the next tick.
      console.error(`The schedule of the reminders failed (${errorKind(error)})`);
    }
  }

  async function startRounds(at: Date): Promise<void> {
    // Read before the sends are noted, since a noted one is never sent again.
    const { hideWords } = await devices.settings();
    const devicesOn = await devices.listOn();
    // Asked last, because a stop can come during the reads. What it leaves unsent is sent after the
    // next start.
    if (stopping.signal.aborted) return;
    for (const reminder of await noteSends(pool, at)) {
      const round = runRound(reminder, devicesOn, hideWords).finally(() => rounds.delete(round));
      rounds.add(round);
    }
  }

  async function runRound(
    reminder: DueReminder,
    devicesOn: PushDevice[],
    hideWords: boolean,
  ): Promise<void> {
    try {
      const isSent = await sendToDevices(reminder, devicesOn, hideWords);
      const result = isSent ? 'sent' : 'not_delivered';
      await writeResult(pool, reminder, devicesOn.length === 0 ? 'no_device' : result);
    } catch (error) {
      // Without a result it is marked as not delivered after 3 minutes.
      console.error(`A notification was cut off (${errorKind(error)})`);
    }
  }

  /** Whether at least one device's push service took it. */
  async function sendToDevices(
    reminder: DueReminder,
    devicesOn: PushDevice[],
    hideWords: boolean,
  ): Promise<boolean> {
    const limit = AbortSignal.timeout(ROUND_LIMIT_MILLISECONDS);
    const noMoreTries = AbortSignal.any([stopping.signal, limit]);
    const noAnswer = AbortSignal.any([givingUp.signal, limit]);
    let isSent = false;

    /** Returns the devices whose push service does not have it. */
    async function sendOnce(
      current: DueReminder,
      waiting: PushDevice[],
      settings: { hideWords: boolean },
    ): Promise<PushDevice[]> {
      const { payload, ...options } = notificationFor(current, settings, publicAddress);
      const results = await Promise.all(
        waiting.map((device) => sender.send(device, payload, options, noAnswer)),
      );
      if (results.includes('taken')) isSent = true;
      for (const [index, device] of waiting.entries()) {
        if (results[index] === 'gone') await stopGone(device);
      }
      return waiting.filter((_device, index) => results[index] === 'not-taken');
    }

    let left = await sendOnce(reminder, devicesOn, { hideWords });
    for (const milliseconds of TRY_AGAIN_MILLISECONDS) {
      if (left.length === 0 || noMoreTries.aborted) break;
      await waitUnlessEnded(milliseconds, noMoreTries);
      if (noMoreTries.aborted) break;
      const next = await readForNextTry(reminder, left);
      if (next === undefined || noMoreTries.aborted) break;
      left = await sendOnce(next.current, next.stillOn, next.settings);
    }
    return isSent;
  }

  /** What holds after the wait. Undefined when the reminder is not due any more or a read failed. */
  async function readForNextTry(reminder: DueReminder, left: PushDevice[]) {
    try {
      const current = await readIfStillDue(pool, reminder);
      if (current === undefined) return undefined;
      // The owner may have hidden the words or turned a device off during the wait.
      const settings = await devices.settings();
      const endpoints = left.map(({ endpoint }) => endpoint);
      const devicesOn = await devices.listOn();
      const stillOn = devicesOn.filter(({ endpoint }) => endpoints.includes(endpoint));
      return { current, settings, stillOn };
    } catch (error) {
      // Not thrown, since another device may have been told, which the result has to say.
      console.error(`A notification was not tried again (${errorKind(error)})`);
      return undefined;
    }
  }

  async function stopGone({ endpoint }: PushDevice): Promise<void> {
    try {
      await devices.stop(endpoint);
    } catch (error) {
      // The others still get theirs, and this one is found gone again by the next notification.
      console.error(`A device that is gone could not be stopped (${errorKind(error)})`);
    }
  }

  async function tick(): Promise<void> {
    // The rounds are not part of it, so that a slow one holds up no other reminder.
    runningTick ??= runTick().finally(() => {
      runningTick = undefined;
    });
    await runningTick;
    await Promise.all(rounds);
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
      stopping.abort();
      const giveUp = setTimeout(() => givingUp.abort(), ANSWER_AFTER_STOP_MILLISECONDS);
      await runningTick;
      await Promise.all(rounds);
      clearTimeout(giveUp);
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

/**
 * Committed before any request. So a crash can lose a notification, which the page then tells, but
 * no time is ever told twice.
 */
async function noteSends(pool: Pool, now: Date): Promise<DueReminder[]> {
  const { rows } = await pool.query<DueReminder>(
    `update reminders set send_started_at = $1,
       is_late = is_late or notify_at < $1::timestamptz - interval '5 minutes'
     where id in (
       select id from reminders
       where is_due and ended_at is null and notify_at <= $1 and send_started_at is null
       order by id limit ${SENDS_PER_TICK} for update skip locked
     )
     returning ${DUE_COLUMNS}`,
    [now],
  );
  return rows;
}

/** As it stands now, or undefined when it was done, snoozed, ended or given another time. */
async function readIfStillDue(
  pool: Pool,
  { id, dueAt, sendStartedAt }: DueReminder,
): Promise<DueReminder | undefined> {
  const { rows } = await pool.query<DueReminder>(
    `select ${DUE_COLUMNS} from reminders
     where id = $1 and due_at = $2 and send_started_at = $3 and is_due`,
    [id, dueAt, sendStartedAt],
  );
  return rows[0];
}

/** Writes nothing when a newer time or a snooze has taken the place of this send. */
async function writeResult(
  pool: Pool,
  { id, dueAt, sendStartedAt }: DueReminder,
  result: 'sent' | 'no_device' | 'not_delivered',
): Promise<void> {
  await pool.query(
    `update reminders set send_result = $4
     where id = $1 and due_at = $2 and send_started_at = $3`,
    [id, dueAt, sendStartedAt, result],
  );
}

/** Marks the sends of a server that ended in the middle. A round of a running one is over by then. */
async function markCutOffRounds(pool: Pool, now: Date): Promise<void> {
  await pool.query(
    `update reminders set send_result = 'not_delivered'
     where send_started_at < $1::timestamptz - interval '3 minutes' and send_result is null
       and is_due`,
    [now],
  );
}

function waitUnlessEnded(milliseconds: number, signal: AbortSignal): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, milliseconds);
  const end = () => {
    clearTimeout(timer);
    resolve();
  };
  signal.addEventListener('abort', end, { once: true });
  return promise;
}

async function removeEnded(pool: Pool, now: Date): Promise<void> {
  await pool.query("delete from reminders where ended_at < $1::timestamptz - interval '7 days'", [
    now,
  ]);
}
