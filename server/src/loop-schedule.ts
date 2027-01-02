import type { Pool } from 'pg';
import { inTransaction } from './database.ts';
import { lockMoney } from './loop-money.ts';
import type { LoopRuns } from './loop-runs.ts';
import { LIMIT_TOLD_FOR } from './loops.ts';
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
   * next run that is due, and removes the loops that were deleted 7 days ago. It never rejects. The
   * run that it starts outlasts it.
   */
  tick(): Promise<void>;
  start(): void;
  /** Starts nothing more, and resolves once the tick that is under way has ended. */
  stop(): Promise<void>;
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
}: {
  pool: Pool;
  loopRuns: Pick<LoopRuns, 'start' | 'settle' | 'endWithLoop'>;
  replies: Pick<Replies & LeftoverReplies, 'stop' | 'endLeftoverReply' | 'deleteChat'>;
  /** Starts the reply of a run. */
  startReply: Replies['start'];
  sessionFiles: SessionFiles;
  now: () => Date;
}): LoopSchedule {
  let timer: NodeJS.Timeout | undefined;
  let runningTick: Promise<void> | undefined;
  let isStopping = false;

  async function runTick(): Promise<void> {
    try {
      await endPastLastDay(pool, now());
      const runningReplies = await readRunningReplies(pool);
      await forEach(runningReplies, 'The reply of a run could not be stopped', stopIfTooLong);
      await forEach(runningReplies, 'The reply of a run could not be ended', endIfLeft);
      await forEach(await readOpenRuns(pool), 'A run of a loop could not be settled', settle);
      await startNextRun();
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
      if (isStopping) return;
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
      if (isStopping || (await isRunUnderWay(pool))) return;
      try {
        const outcome = await loopRuns.start(loopId, startReply, { onlyWhenDue: true });
        if ('started' in outcome) return;
      } catch {
        // The start has logged it, and the loop is still due.
      }
    }
  }

  async function removeDeletedLoops(): Promise<void> {
    await forEach(
      await readChatsToRemove(pool),
      'The chat of a run could not be removed',
      replies.deleteChat,
    );
    if (isStopping) return;
    const removedCount = await removeLoopsWithoutChats(pool);
    if (removedCount > 0) await sessionFiles.removeLeft();
  }

  async function tick(): Promise<void> {
    runningTick ??= runTick().finally(() => {
      runningTick = undefined;
    });
    await runningTick;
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
      isStopping = true;
      await runningTick;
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
