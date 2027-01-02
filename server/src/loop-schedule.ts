import type { Pool } from 'pg';
import { inTransaction } from './database.ts';
import { lockMoney } from './loop-money.ts';
import { type LoopToTell, notificationForLoop, type TellKind } from './loop-notification.ts';
import type { LoopRuns } from './loop-runs.ts';
import type { LoopViews } from './loop-views.ts';
import { LIMIT_TOLD_FOR } from './loops.ts';
import type { PushDevices } from './push-devices.ts';
import { ANSWER_AFTER_STOP_MILLISECONDS, sendToDevices } from './push-round.ts';
import type { PushSender } from './push-sender.ts';
import { isQuiet } from './quiet-hours.ts';
import { TIME_ZONE } from './reminders.ts';
import { errorKind, type LeftoverReplies, type Replies } from './replies.ts';
import type { SessionFiles } from './session-files.ts';

const TICK_MILLISECONDS = 15_000;
const LONGEST_REPLY_MINUTES = 10;
// A loop can have thousands of runs, whose removal at one go would hold up every other loop.
const CHATS_REMOVED_PER_TICK = 50;
// On the clock of the database, by which the store lets go of the chats of a deleted loop.
const IS_GONE = "deleted_at <= now() - interval '7 days'";

export type LoopSchedule = {
  /**
   * Ends the loops whose last day is over and the replies and runs that are left open, starts the
   * next run that is due, tells the owner of the loops, and removes those that were deleted 7 days
   * ago. It never rejects. It resolves once every notification that is under way has its result, and
   * holds up no later tick until then. The run that it starts outlasts it.
   */
  tick(): Promise<void>;
  start(): void;
  /**
   * Starts nothing more and tries no notification again. Resolves once the tick that is under way has
   * ended and a request has its answer, or after 4 seconds without one.
   */
  stop(): Promise<void>;
};

/** What it takes to tell the owner of a loop. The devices and the sender are those of the reminders. */
export type LoopTelling = {
  devices: Pick<PushDevices, 'settings' | 'listOn' | 'stop'>;
  sender: PushSender;
  views: Pick<LoopViews, 'one'>;
  /** Where the page is opened, without a slash at its end. */
  publicAddress: string;
};

/** A loop that has something to tell, as it is noted. */
type NotedLoop = Omit<LoopToTell, 'stateLine'> & {
  kind: TellKind;
  version: number;
};

type OpenRun = { chatId: string; loopId: string; isLoopOver: boolean };
type RunningReply = { replyId: string; chatId: string; isTooLong: boolean };

export function createLoopSchedule({
  pool,
  loopRuns,
  replies,
  startReply,
  sessionFiles,
  now,
  telling,
}: {
  pool: Pool;
  loopRuns: Pick<LoopRuns, 'start' | 'settle' | 'endWithLoop'>;
  replies: Pick<Replies & LeftoverReplies, 'stop' | 'endLeftoverReply' | 'deleteChat'>;
  /** Starts the reply of a run. */
  startReply: Replies['start'];
  sessionFiles: SessionFiles;
  now: () => Date;
  telling: LoopTelling;
}): LoopSchedule {
  const { devices, sender, views, publicAddress } = telling;
  let timer: NodeJS.Timeout | undefined;
  let runningTick: Promise<void> | undefined;
  const stopping = new AbortController();
  /** Ends the requests that are still without an answer some seconds after a stop. */
  const givingUp = new AbortController();
  /** One for each loop whose notification is under way. They outlast their tick. */
  const rounds = new Set<Promise<void>>();

  async function runTick(): Promise<void> {
    try {
      await endPastLastDay(pool, now());
      const runningReplies = await readRunningReplies(pool);
      await forEach(runningReplies, 'The reply of a run could not be stopped', stopIfTooLong);
      await forEach(runningReplies, 'The reply of a run could not be ended', endIfLeft);
      await forEach(await readOpenRuns(pool), 'A run of a loop could not be settled', settle);
      await startNextRun();
      await tellOfLoops();
      await removeDeletedLoops();
    } catch (error) {
      // What was not done is still there for the next tick.
      console.error(`The schedule of the loops failed (${errorKind(error)})`);
    }
  }

  /** One that fails holds up no other, and the next tick finds it again. */
  async function forEach<Item>(
    items: Item[],
    failure: string,
    act: (item: Item) => Promise<unknown>,
  ): Promise<void> {
    for (const item of items) {
      if (stopping.signal.aborted) return;
      try {
        await act(item);
      } catch (error) {
        console.error(`${failure} (${errorKind(error)})`);
      }
    }
  }

  async function stopIfTooLong({ replyId, isTooLong }: RunningReply): Promise<void> {
    if (isTooLong) await replies.stop(replyId);
  }

  /** It leaves a reply that runs alone. */
  async function endIfLeft({ replyId, chatId }: RunningReply): Promise<void> {
    await replies.endLeftoverReply(chatId, replyId);
  }

  async function settle({ chatId, loopId, isLoopOver }: OpenRun): Promise<void> {
    if (isLoopOver) await loopRuns.endWithLoop(loopId);
    else await loopRuns.settle(chatId);
  }

  async function startNextRun(): Promise<void> {
    for (const loopId of await readDueLoops(pool, now())) {
      // Asked before each, since a start that was refused or threw can have let another one in.
      if (stopping.signal.aborted || (await isRunUnderWay(pool))) return;
      try {
        const outcome = await loopRuns.start(loopId, startReply, { onlyWhenDue: true });
        if ('started' in outcome) return;
      } catch {
        // The start has logged it, and the loop is still due.
      }
    }
  }

  async function tellOfLoops(): Promise<void> {
    const { quietHours } = await devices.settings();
    if (isQuiet(now(), quietHours, TIME_ZONE)) return;
    await forEach(await readUntold(pool), 'A loop could not be told of', tellOfLoop);
  }

  async function tellOfLoop(noted: NotedLoop): Promise<void> {
    const told = await readWhatToTell(views, noted);
    if (told === undefined) {
      await forgetLimit(pool, noted);
      // The words that the limit was noted over, if nobody has read them.
      const [left] = await readUntold(pool, noted.id);
      if (left !== undefined) await tellOfLoop(left);
      return;
    }
    const toldAt = now();
    if (!(await noteTold(pool, noted, toldAt))) return;
    const round = runRound(noted, told, toldAt).finally(() => rounds.delete(round));
    rounds.add(round);
  }

  async function runRound(noted: NotedLoop, told: ToTell, toldAt: Date): Promise<void> {
    /** Undefined when it was read or answered meanwhile, or when the quiet hours have begun. */
    async function readAgain(): Promise<ToTell | undefined> {
      const { quietHours } = await devices.settings();
      if (isQuiet(now(), quietHours, TIME_ZONE)) return undefined;
      const stillNoted = await readIfStillTold(pool, noted, toldAt);
      return stillNoted && readWhatToTell(views, stillNoted);
    }

    try {
      // Read last, since the owner can hide the words or turn a device off until then.
      const { hideWords } = await devices.settings();
      const devicesOn = await devices.listOn();
      await sendToDevices({
        told,
        devicesOn,
        hideWords,
        readAgain,
        notificationOf: ({ kind, loop }, settings) =>
          notificationForLoop(kind, loop, settings, publicAddress),
        devices,
        sender,
        stopping: stopping.signal,
        givingUp: givingUp.signal,
      });
    } catch (error) {
      // It is noted as told, and the page still shows it.
      console.error(`A notification of a loop was cut off (${errorKind(error)})`);
    }
  }

  async function removeDeletedLoops(): Promise<void> {
    await forEach(
      await readChatsToRemove(pool),
      'The chat of a run could not be removed',
      replies.deleteChat,
    );
    if (stopping.signal.aborted) return;
    const removedCount = await removeLoopsWithoutChats(pool);
    if (removedCount > 0) await sessionFiles.removeLeft();
  }

  async function tick(): Promise<void> {
    // The rounds are not part of it, so that a slow one holds up no run.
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

/** A run that is under way goes on. One that waits is closed by the settle after this. */
async function endPastLastDay(pool: Pool, now: Date): Promise<void> {
  await inTransaction(pool, async (client) => {
    await lockMoney(client);
    await client.query(
      `update loops set ended_at = $1, limit_told_for = ${LIMIT_TOLD_FOR}, tell_kind = 'ended',
         tell_run_id = null, told_at = null
       where id in (
         select id from loops
         where ended_at is null and deleted_at is null
           and last_day < ($1::timestamptz at time zone time_zone)::date
         order by id for update
       )`,
      [now],
    );
  });
}

/** Also of runs that have ended, where the answer to the start of a reply was lost. */
async function readRunningReplies(pool: Pool): Promise<RunningReply[]> {
  // By the clock of the database, which the settle also takes the length of a reply from.
  const { rows } = await pool.query<RunningReply>(
    `select messages.id as "replyId", chat_id as "chatId",
       messages.created_at <= now() - make_interval(mins => $1) as "isTooLong"
     from messages join chats on chats.id = chat_id
     where status = 'running' and loop_id is not null order by messages.id`,
    [LONGEST_REPLY_MINUTES],
  );
  return rows;
}

async function readOpenRuns(pool: Pool): Promise<OpenRun[]> {
  const { rows } = await pool.query<OpenRun>(
    `select chat_id as "chatId", loop_id as "loopId",
       loops.ended_at is not null or deleted_at is not null as "isLoopOver"
     from loop_runs join loops on loops.id = loop_id
     where state <> 'ended' order by loop_runs.id`,
  );
  return rows;
}

/** The one that has been due for the longest time first. */
async function readDueLoops(pool: Pool, now: Date): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `select id from loops
     where next_run_at <= $1 and paused_at is null and ended_at is null and deleted_at is null
       and not exists (select from loop_runs where loop_id = loops.id and state <> 'ended')
     order by next_run_at, id`,
    [now],
  );
  return rows.map(({ id }) => id);
}

async function isRunUnderWay(pool: Pool): Promise<boolean> {
  const { rows } = await pool.query("select from loop_runs where state = 'running' limit 1");
  return rows.length > 0;
}

const NOTED_LOOPS = `select loops.id, name, to_char(last_day, 'YYYY-MM-DD') as "lastDay", version,
    made_beside_other_text as "madeBesideOtherText", tell_kind as kind, tell_run_id as "runId", words
  from loops left join loop_runs on loop_runs.id = tell_run_id`;

/** Of all loops, or of the one with this id. */
async function readUntold(pool: Pool, loopId?: string): Promise<NotedLoop[]> {
  const { rows } = await pool.query<NotedLoop>(
    `${NOTED_LOOPS}
     where tell_kind is not null and told_at is null and ($1::bigint is null or loops.id = $1)
     order by loops.id`,
    [loopId],
  );
  return rows;
}

/** Undefined when it was read, answered or deleted since the send, or has something newer to tell. */
async function readIfStillTold(
  pool: Pool,
  { id, kind }: NotedLoop,
  toldAt: Date,
): Promise<NotedLoop | undefined> {
  const { rows } = await pool.query<NotedLoop>(
    `${NOTED_LOOPS} where loops.id = $1 and tell_kind = $2 and told_at = $3`,
    [id, kind, toldAt],
  );
  return rows[0];
}

type ToTell = { kind: TellKind; loop: LoopToTell };

/** Undefined for a limit at which the page does not show the loop any more. */
async function readWhatToTell(
  views: Pick<LoopViews, 'one'>,
  noted: NotedLoop,
): Promise<ToTell | undefined> {
  const { kind } = noted;
  if (kind !== 'limit') return { kind, loop: { ...noted, stateLine: null } };
  const shown = await views.one(noted.id);
  if ('refused' in shown || shown.state !== 'at_limit') return undefined;
  return { kind, loop: { ...noted, stateLine: shown.stateLine } };
}

/**
 * Committed before any request. So a crash can lose a notification, which the page then tells, but
 * nothing is ever told twice. False when an act or a run came since the loop was read.
 */
function noteTold(
  pool: Pool,
  { id, kind, runId, version }: NotedLoop,
  toldAt: Date,
): Promise<boolean> {
  return changeLoop(
    pool,
    `update loops set told_at = $5
     where id = $1 and tell_kind = $2 and tell_run_id is not distinct from $3::bigint
       and version = $4 and told_at is null`,
    [id, kind, runId, version, toldAt],
  );
}

/**
 * Leaves the words that the limit was noted over to be told, unless they were read. The month counts
 * as one in which no limit was told, so that the next one reached is told.
 */
async function forgetLimit(pool: Pool, { id }: NotedLoop): Promise<void> {
  await changeLoop(
    pool,
    `update loops set limit_told_for = null, tell_kind = (
       select 'said' from loop_runs
       where id = tell_run_id and read_at is null and result in ('said', 'no_result')
     )
     where id = $1 and tell_kind = 'limit' and told_at is null`,
    [id],
  );
}

/** Returns whether the statement met the loop. */
function changeLoop(pool: Pool, statement: string, values: unknown[]): Promise<boolean> {
  return inTransaction(pool, async (client) => {
    await lockMoney(client);
    return (await client.query(statement, values)).rowCount === 1;
  });
}

async function readChatsToRemove(pool: Pool): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `select chats.id from chats join loops on loops.id = loop_id
     where ${IS_GONE} order by chats.id limit ${CHATS_REMOVED_PER_TICK}`,
  );
  return rows.map(({ id }) => id);
}

/** Returns how many. */
function removeLoopsWithoutChats(pool: Pool): Promise<number> {
  return inTransaction(pool, async (client) => {
    await lockMoney(client);
    const removed = await client.query(
      `delete from loops
       where ${IS_GONE} and not exists (select from chats where loop_id = loops.id)`,
    );
    return removed.rowCount ?? 0;
  });
}
