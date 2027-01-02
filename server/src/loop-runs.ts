import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { type CreditSettings, cycleAt } from './credit.ts';
import { inTransaction } from './database.ts';
import { type LoopMoney, lockMoney, type Reserve } from './loop-money.ts';
import { LOOP_RUN_TOOL_NAMES } from './loop-run-instructions.ts';
import { nextRunAfter } from './loop-when.ts';
import { LIMIT_TOLD_FOR, type StoredWhen, WHEN_COLUMNS, whenOf } from './loops.ts';
import { type LoopRun, type ModelChoice, RUN_LIMIT_REACHED, type RunFinish } from './model.ts';
import { timeInWords } from './reminder-words.ts';
import { errorKind, type Replies, ShuttingDownError } from './replies.ts';
import { CommandDecidedError, type ReplyStatus, type Store } from './store.ts';

const EFFORT: ModelChoice['effort'] = 'medium';
const LONGEST_REPLY_MINUTES = 10;
const FAILURES_LIMIT = 3;
const MINUTE_MILLISECONDS = 60_000;

// The first two are those of a chat.
const NO_LONGER_WAITS = refusedForState('This command no longer waits for a decision');
const HAS_A_REPLY = refusedForState('This chat already has a reply running');
const LOOP_ENDED = refusedForState('The loop has ended, so this command cannot be allowed');
const LOOP_DELETED = refusedForState('The loop was deleted, so this command cannot be allowed');
const RUN_ENDED = refusedForState('This run has ended, so this command cannot be allowed');
const MONEY_HELD = {
  refused: 'busy' as const,
  sentence:
    'A run or a reply under way holds the money that is left. Press Allow again when it has ended',
};

/** `closed` is that of a run whose loop ended or was deleted while its command waited. */
export type RunResult =
  | 'said'
  | 'nothing'
  | 'no_result'
  | 'denied'
  | 'stopped'
  | 'limit'
  | 'failed'
  | 'server_stopped'
  | 'closed';

/** The run that the loop had before this one. */
export type RunBefore = {
  /** When it started. */
  at: Date;
  result: RunResult;
  /** What it said. Left out when it read code, whose text can have steered the words. */
  words?: string;
};

export type RunOfChat = {
  /** What the next reply of the run may spend. */
  budgetUsd: number;
  timeZone: string;
  runBefore?: RunBefore;
  onFinish: LoopRun['onFinish'];
};

export type StartOutcome =
  /** The id of the run. It may have failed at once, which its row then tells. */
  | { started: string }
  /**
   * `state`: no such loop, or it is paused, has ended, has an open run or is not due where that was
   * asked. `busy`: try again later.
   */
  | { refused: 'state' | 'own' | 'all' | 'credit' | 'busy' };

export type AllowOutcome =
  /** The reply in which the agent runs the command. */
  | { replyId: string }
  /**
   * Nothing is changed. `state`: this command cannot be allowed now, or never again. The others are
   * those of a start. The page puts the sentence between words of its own, so it has no full stop.
   */
  | { refused: 'state' | 'own' | 'all' | 'credit' | 'busy'; sentence: string };

export type LoopRuns = {
  /**
   * Claims a run of the loop and starts its reply. With `onlyWhenDue` a loop whose time has not come
   * is refused with `state`, so a stale list of due loops starts none twice. Rejects only when the
   * claim failed, which is logged, and then nothing is changed.
   */
  start(
    loopId: string,
    startReply: Replies['start'],
    asked?: { onlyWhenDue?: boolean },
  ): Promise<StartOutcome>;
  /** Undefined for a chat that is no run. Rejects for a run that has no money reserved. */
  ofChat(chatId: string): Promise<RunOfChat | undefined>;
  /**
   * Allows a waiting command of a run. `approve` starts the reply, with a budget from a new reserve.
   * When that fails, the run waits again and the error of `approve` comes through.
   */
  allow(approval: Approval, approve: Replies['approve']): Promise<AllowOutcome>;
  /**
   * Denies a waiting command of a run, which then ends unless another of its commands waits. Rejects
   * as `denyCommand` does.
   */
  deny(
    command: { commandId: string; chatId: string },
    denyCommand: Store['denyCommand'],
  ): Promise<void>;
  /**
   * Stops the reply of a run for the owner and ends the run. A command of it that waits is denied.
   * When the end of its reply could not be saved, the run ends at the next tick. False when the run is
   * not running, and then nothing is changed.
   */
  stop(chatId: string, denyCommand: Store['denyCommand']): Promise<boolean>;
  /**
   * For a loop that was deleted or has ended, after that is stored. A run that waits is closed. One
   * that runs is stopped after a delete, and else goes to its end. It can be called again.
   */
  endWithLoop(loopId: string): Promise<void>;
  /**
   * Ends the run of the chat, or makes it wait, once its reply has ended. It also ends a run that
   * waits for nothing any more. Otherwise it changes nothing, so it can be called at any time and
   * again.
   */
  settle(chatId: string): Promise<void>;
  /**
   * Settles the runs that the last stop of the server cut off. Only at the start of the server, after
   * `markRunningRepliesInterrupted` and before anything starts a run.
   */
  markCutOff(): Promise<void>;
};

type Approval = Parameters<Replies['approve']>[0];

type StartableLoop = StoredWhen & {
  task: string;
  model: ModelChoice['model'];
  timeZone: string;
};

type ClaimedRun = { runId: string; chatId: string; task: string; model: ModelChoice['model'] };

/** A run whose row and loop are locked. */
type LockedRun = {
  id: string;
  loopId: string;
  state: 'running' | 'waiting' | 'ended';
  words: string | null;
  nextInMinutes: number | null;
  isStopAsked: boolean;
  pacesItself: boolean;
  isLoopOver: boolean;
  isLoopDeleted: boolean;
};

/** What is stored of the last reply of a run. */
type LastReply = {
  status: ReplyStatus;
  error: string | null;
  tookTooLong: boolean;
  calledFinish: boolean;
  /** Without those that use sudo: nobody can allow them, and the page shows no button for them. */
  hasWaitingCommand: boolean;
  /** Whether one that this reply asked for was denied. */
  hasDeniedCommand: boolean;
  /** The same for any reply of the run. */
  hasAnyDeniedCommand: boolean;
};

export function createLoopRuns({
  pool,
  money,
  store,
  credit,
  stopReply,
  now,
}: {
  pool: Pool;
  money: Pick<LoopMoney, 'reserveFor'>;
  store: Pick<Store, 'hasReadCode'>;
  credit: Pick<CreditSettings, 'cycleDay'>;
  stopReply: Replies['stop'];
  now: () => Date;
}): LoopRuns {
  /**
   * The runs between their claim, by a start or an Allow, and their stored reply. Until then the
   * database shows no reply of them that runs, as if it had ended, so a settle has to leave them
   * alone.
   */
  const startsUnderWay = new Set<string>();

  async function claim(
    loopId: string,
    onlyWhenDue: boolean,
  ): Promise<ClaimedRun | Extract<StartOutcome, { refused: string }>> {
    let runId: string | undefined;
    try {
      return await inTransaction(pool, async (client) => {
        await lockMoney(client);
        const at = now();
        const loop = await lockStartableLoop(client, loopId, onlyWhenDue ? at : null);
        if (loop === undefined) return { refused: 'state' };
        const reserve = await money.reserveFor(client, loopId);
        if ('busy' in reserve) return { refused: 'busy' };
        if ('stoppedBy' in reserve) {
          await noteLimit(client, loopId, null);
          return { refused: reserve.stoppedBy };
        }

        const chat = await client.query('insert into chats (loop_id) values ($1) returning id', [
          loopId,
        ]);
        const chatId: string = chat.rows[0].id;
        const run = await client.query(
          `insert into loop_runs (loop_id, chat_id, started_at, state, reserved_usd)
           values ($1, $2, $3, 'running', $4) returning id`,
          [loopId, chatId, at, reserve.budgetUsd],
        );
        const claimedId: string = run.rows[0].id;
        // Before the commit, after which a settle can find the run.
        runId = claimedId;
        startsUnderWay.add(claimedId);
        await setNextRun(client, loopId, nextRunAfter(whenOf(loop), at, loop.timeZone));
        return { runId: claimedId, chatId, task: loop.task, model: loop.model };
      });
    } catch (error) {
      if (runId !== undefined) startsUnderWay.delete(runId);
      console.error(`A run of a loop could not be claimed (${errorKind(error)})`);
      throw error;
    }
  }

  async function startClaimed(run: ClaimedRun, startReply: Replies['start']): Promise<void> {
    const { runId, chatId, task, model } = run;
    let replyId: string;
    try {
      const sendId = randomUUID();
      replyId = await startReply({ chatId, text: task, sendId, model, effort: EFFORT });
    } catch (error) {
      // It stays under way, so that the next start of the server finds it and lets it run again.
      if (error instanceof ShuttingDownError) return;
      console.error(`The reply of a run could not be started (${errorKind(error)})`);
      startsUnderWay.delete(runId);
      await orLeaveRun(onOpenRun(chatId, (client, claimed) => endRun(client, claimed, 'failed')));
      return;
    }
    await leaveToReply(run, replyId);
  }

  /** The end of a start or an Allow, once its reply is stored. */
  async function leaveToReply(
    { runId, chatId }: Pick<ClaimedRun, 'runId' | 'chatId'>,
    replyId: string,
  ): Promise<void> {
    try {
      // A stop or a delete that came before the reply was stored found none to stop.
      if (await isToStop(runId)) await stopReply(replyId);
    } finally {
      startsUnderWay.delete(runId);
    }
    // The reply may have ended meanwhile, and its settle then left the run alone.
    await orLeaveRun(settle(chatId));
  }

  /** True when it cannot be read, since nobody looks again. The settle reads the reason once more. */
  async function isToStop(runId: string): Promise<boolean> {
    try {
      const { rows } = await pool.query(
        `select stop_asked_at is not null or deleted_at is not null as "isToStop"
         from loop_runs join loops on loops.id = loop_id where loop_runs.id = $1`,
        [runId],
      );
      return rows[0]?.isToStop === true;
    } catch (error) {
      console.error(`Whether a run is to stop could not be read (${errorKind(error)})`);
      return true;
    }
  }

  /**
   * Gives the run of the chat, if it has one. The caller changes the row of the run once at most: at a
   * second change Postgres also locks its chat, and a delete of the chat then deadlocks with it.
   */
  async function lockRun(client: PoolClient, chatId: string): Promise<LockedRun | undefined> {
    await lockMoney(client);
    await client.query(
      'select from loops where id = (select loop_id from loop_runs where chat_id = $1) for update',
      [chatId],
    );
    const { rows } = await client.query<LockedRun>(
      `select loop_runs.id, loop_id as "loopId", state, words, next_in_minutes as "nextInMinutes",
         stop_asked_at is not null or deleted_at is not null as "isStopAsked",
         when_kind = 'self' as "pacesItself",
         loops.ended_at is not null or deleted_at is not null as "isLoopOver",
         deleted_at is not null as "isLoopDeleted"
       from loop_runs join loops on loops.id = loop_id
       where chat_id = $1 for update of loop_runs`,
      [chatId],
    );
    return rows[0];
  }

  /** Does nothing when the chat has no run, or one that has ended. */
  function onOpenRun(
    chatId: string,
    act: (client: PoolClient, run: LockedRun) => Promise<void>,
  ): Promise<void> {
    return inTransaction(pool, async (client) => {
      const run = await lockRun(client, chatId);
      if (run && run.state !== 'ended') await act(client, run);
    });
  }

  function settle(chatId: string): Promise<void> {
    return onOpenRun(chatId, (client, run) => settleRun(client, chatId, run));
  }

  async function settleRun(client: PoolClient, chatId: string, run: LockedRun): Promise<void> {
    if (startsUnderWay.has(run.id)) return;
    const reply = await readLastReply(client, chatId);
    // No reply was ever stored: its start failed, and so did the save of that.
    if (reply === undefined) return endRun(client, run, 'failed');
    if (run.state === 'waiting') return settleWaiting(client, run, reply);
    if (reply.status === 'running') return;
    if (!reply.hasWaitingCommand) return endRun(client, run, resultOf(reply, run));
    // The owner wanted no more of it, and a run that waits keeps its loop from the next one.
    if (run.isStopAsked) return endRun(client, run, 'stopped');
    // Nobody can allow the command of a loop that is over.
    if (run.isLoopOver) return endRun(client, run, 'closed');
    await makeWait(client, run);
    await tell(client, run.loopId, 'waits', run.id);
  }

  /** Of a run that waits, or whose Allow failed. */
  async function settleWaiting(
    client: PoolClient,
    run: LockedRun,
    { hasWaitingCommand }: LastReply,
  ): Promise<void> {
    if (run.isLoopOver) return endRun(client, run, 'closed');
    if (!hasWaitingCommand) {
      await forgetWaits(client, run);
      return endRun(client, run, 'denied');
    }
    if (run.state === 'running') await makeWait(client, run);
  }

  async function makeWait(client: PoolClient, run: LockedRun): Promise<void> {
    await client.query(
      `update loop_runs
       set state = 'waiting', reserved_usd = null, words = null, next_in_minutes = null
       where id = $1`,
      [run.id],
    );
  }

  /** Makes the run running with a reserve, which keeps every other start and settle away from it. */
  async function claimAllowed({
    chatId,
    commandId,
  }: Approval): Promise<{ runId: string } | Extract<AllowOutcome, { refused: string }>> {
    let runId: string | undefined;
    try {
      return await inTransaction(pool, async (client) => {
        const run = await lockRun(client, chatId);
        const command = await client.query('select status from commands where id = $1', [
          commandId,
        ]);
        if (command.rows[0]?.status !== 'waiting') return NO_LONGER_WAITS;
        if (run?.state === 'running') return HAS_A_REPLY;
        if (run?.isLoopDeleted) return LOOP_DELETED;
        if (run?.isLoopOver) return LOOP_ENDED;
        if (run?.state !== 'waiting') return RUN_ENDED;

        const reserve = await money.reserveFor(client, run.loopId);
        if ('busy' in reserve) return MONEY_HELD;
        if ('stoppedBy' in reserve) {
          const sentence = await limitSentence(client, run.loopId, reserve);
          return { refused: reserve.stoppedBy, sentence };
        }
        await client.query(
          "update loop_runs set state = 'running', reserved_usd = $2 where id = $1",
          [run.id, reserve.budgetUsd],
        );
        await forgetWaits(client, run);
        // Before the commit, after which a settle can find the run.
        runId = run.id;
        startsUnderWay.add(run.id);
        return { runId: run.id };
      });
    } catch (error) {
      if (runId !== undefined) startsUnderWay.delete(runId);
      throw error;
    }
  }

  async function waitAgain(chatId: string): Promise<void> {
    await onOpenRun(chatId, async (client, run) => {
      const reply = await readLastReply(client, chatId);
      if (reply === undefined) throw new Error(`The run of chat ${chatId} has no reply`);
      // It was stored, though its answer was lost. Who ends it then settles the run.
      if (reply.status === 'running') return;
      if (run.isStopAsked) return endRun(client, run, 'stopped');
      await settleWaiting(client, run, reply);
    });
  }

  function noteStop(chatId: string): Promise<boolean> {
    return inTransaction(pool, async (client) => {
      const run = await lockRun(client, chatId);
      if (run?.state !== 'running') return false;
      await client.query('update loop_runs set stop_asked_at = $2 where id = $1', [run.id, now()]);
      return true;
    });
  }

  /** False when no reply of the chat runs here. */
  async function stopRunningReply(chatId: string): Promise<boolean> {
    const { rows } = await pool.query(
      "select id from messages where chat_id = $1 and status = 'running'",
      [chatId],
    );
    return rows[0] !== undefined && (await stopReply(rows[0].id));
  }

  /** Not in a transaction on loops, since a delete of the chat locks its commands before its run. */
  async function denyWaitingCommands(
    chatId: string,
    denyCommand: Store['denyCommand'],
  ): Promise<void> {
    const { rows } = await pool.query(
      "select id from commands where chat_id = $1 and status = 'waiting' order by id",
      [chatId],
    );
    for (const { id } of rows) {
      try {
        await denyCommand(id, now());
      } catch (error) {
        // The owner decided it in the same moment.
        if (!(error instanceof CommandDecidedError)) throw error;
      }
    }
  }

  async function endRun(client: PoolClient, run: LockedRun, result: RunResult): Promise<void> {
    const at = now();
    const isFinished = result === 'said' || result === 'nothing' || result === 'denied';
    const nextInMinutes = isFinished && run.pacesItself ? run.nextInMinutes : null;
    await client.query(
      `update loop_runs
       set state = 'ended', reserved_usd = null, result = $2, ended_at = $3, words = $4, next_in_minutes = $5
       where id = $1`,
      [run.id, result, at, result === 'said' ? run.words : null, nextInMinutes],
    );
    if (nextInMinutes !== null) {
      const nextRunAt = new Date(at.getTime() + nextInMinutes * MINUTE_MILLISECONDS);
      await setNextRun(client, run.loopId, nextRunAt);
    }

    if (isFinished || result === 'no_result') {
      await client.query('update loops set failed_in_a_row = 0 where id = $1', [run.loopId]);
    }
    if (result === 'failed') await countFailure(client, run, at);
    if (result === 'limit') await noteLimit(client, run.loopId, run.id);
    // Without a result the owner has to read the run to know whether it says something.
    if (result === 'said' || result === 'no_result') await tell(client, run.loopId, 'said', run.id);
  }

  async function countFailure(client: PoolClient, run: LockedRun, at: Date): Promise<void> {
    await client.query('update loops set failed_in_a_row = failed_in_a_row + 1 where id = $1', [
      run.loopId,
    ]);
    const paused = await client.query(
      `update loops set paused_at = $2, pause_reason = 'failures'
       where id = $1 and failed_in_a_row >= $3 and paused_at is null`,
      [run.loopId, at, FAILURES_LIMIT],
    );
    if (paused.rowCount === 1) await tell(client, run.loopId, 'paused', run.id);
  }

  /**
   * Once in each month of the credit. `runId` is the run that was cut off, if there was one. The loop
   * keeps the run of words that were not told yet in its place, since the limit can be gone before it
   * is told. One that has ended goes on in no month, and its end stays what is told.
   */
  async function noteLimit(client: PoolClient, loopId: string, runId: string | null) {
    const { cycleStart } = cycleAt(now(), credit.cycleDay);
    await client.query(
      `update loops set limit_told_for = $2, tell_kind = 'limit', told_at = null,
         tell_run_id = coalesce(
           (
             select id from loop_runs
             where id = tell_run_id and tell_kind in ('said', 'limit') and told_at is null
               and read_at is null and result in ('said', 'no_result')
           ),
           $3
         )
       where id = $1 and limit_told_for is distinct from $2
         and ended_at is null and deleted_at is null`,
      [loopId, cycleStart.toISOString().slice(0, 10), runId],
    );
  }

  async function readRunBefore(loopId: string, runId: string): Promise<RunBefore | undefined> {
    const { rows } = await pool.query(
      `select chat_id as "chatId", started_at as at, result, words from loop_runs
       where loop_id = $1 and id < $2 and state = 'ended' order by id desc limit 1`,
      [loopId, runId],
    );
    if (!rows[0]) return undefined;
    const { chatId, at, result, words } = rows[0];
    if (words === null || (await mayHaveReadCode(chatId))) return { at, result };
    return { at, result, words };
  }

  async function mayHaveReadCode(chatId: string): Promise<boolean> {
    try {
      return await store.hasReadCode(chatId);
    } catch (error) {
      console.error(`Whether the run before read code could not be read (${errorKind(error)})`);
      return true;
    }
  }

  async function keepFinish(runId: string, { say, nextInMinutes }: RunFinish): Promise<void> {
    const kept = await pool.query(
      `update loop_runs set words = $2, next_in_minutes = $3 where id = $1 and state = 'running'`,
      [runId, say ?? null, nextInMinutes ?? null],
    );
    if (kept.rowCount !== 1) throw new Error(`Run ${runId} has ended`);
  }

  return {
    async start(loopId, startReply, { onlyWhenDue = false } = {}) {
      const claimed = await claim(loopId, onlyWhenDue);
      if ('refused' in claimed) return claimed;
      await startClaimed(claimed, startReply);
      return { started: claimed.runId };
    },

    async allow(approval, approve) {
      const { chatId } = approval;
      const claimed = await claimAllowed(approval);
      if ('refused' in claimed) return claimed;
      const { runId } = claimed;
      let replyId: string;
      try {
        replyId = await approve(approval);
      } catch (error) {
        startsUnderWay.delete(runId);
        await orLeaveRun(waitAgain(chatId));
        throw error;
      }
      await leaveToReply({ runId, chatId }, replyId);
      return { replyId };
    },

    async deny({ commandId, chatId }, denyCommand) {
      try {
        await denyCommand(commandId, now());
      } catch (error) {
        // The settle after an earlier denial can have failed. This command may be an old one, so what
        // is to be told of a newer one stays.
        await orLeaveRun(settle(chatId));
        throw error;
      }
      await onOpenRun(chatId, async (client, run) => {
        await forgetWaits(client, run);
        await settleRun(client, chatId, run);
      });
    },

    async stop(chatId, denyCommand) {
      // Stored before the reply is stopped, whose settle waits for the same locks.
      if (!(await noteStop(chatId))) return false;
      if (!(await stopRunningReply(chatId))) await orLeaveRun(settle(chatId));
      await denyWaitingCommands(chatId, denyCommand);
      return true;
    },

    async endWithLoop(loopId) {
      const { rows } = await pool.query(
        `select chat_id as "chatId", deleted_at is not null as "isLoopDeleted"
         from loop_runs join loops on loops.id = loop_id where loop_id = $1 and state <> 'ended'`,
        [loopId],
      );
      if (!rows[0]) return;
      const { chatId, isLoopDeleted } = rows[0];
      if (isLoopDeleted) await stopRunningReply(chatId);
      await settle(chatId);
    },

    async ofChat(chatId) {
      const { rows } = await pool.query(
        `select loops.id as "loopId", time_zone as "timeZone", loop_runs.id as "runId",
           reserved_usd as "reservedUsd"
         from chats join loops on loops.id = chats.loop_id
           left join loop_runs on loop_runs.chat_id = chats.id
         where chats.id = $1`,
        [chatId],
      );
      if (!rows[0]) return undefined;
      const { loopId, timeZone, runId, reservedUsd } = rows[0];
      if (reservedUsd === null) throw new Error(`The run of chat ${chatId} has no money reserved`);
      return {
        budgetUsd: Number(reservedUsd),
        timeZone,
        runBefore: await readRunBefore(loopId, runId),
        onFinish: (finish) => keepFinish(runId, finish),
      };
    },

    settle,

    async markCutOff() {
      const { rows } = await pool.query(
        `select chat_id as "chatId", not exists (
           select from messages where messages.chat_id = loop_runs.chat_id
         ) as "hasNoReply"
         from loop_runs where state <> 'ended' order by id`,
      );
      for (const { chatId, hasNoReply } of rows) {
        if (!hasNoReply) {
          await settle(chatId);
          continue;
        }
        await onOpenRun(chatId, async (client, run) => {
          if (run.isStopAsked) return endRun(client, run, 'stopped');
          await endRun(client, run, 'server_stopped');
          // It has done nothing yet, and its loop would else wait for the time after this one.
          await setNextRun(client, run.loopId, now());
        });
      }
    },
  };
}

/**
 * Its run was claimed, so its start does not fail any more. What could not be stored now is left to
 * the next settle.
 */
async function orLeaveRun(settled: Promise<void>): Promise<void> {
  try {
    await settled;
  } catch (error) {
    console.error(`A run of a loop could not be settled (${errorKind(error)})`);
  }
}

/**
 * Undefined when no run of it can start now, also when another transaction holds its row. With
 * `dueAt` its time must have come by then.
 */
async function lockStartableLoop(
  client: PoolClient,
  loopId: string,
  dueAt: Date | null,
): Promise<StartableLoop | undefined> {
  const { rows } = await client.query<StartableLoop>(
    `select task, model, time_zone as "timeZone", ${WHEN_COLUMNS} from loops
     where id = $1 and paused_at is null and ended_at is null and deleted_at is null
       and ($2::timestamptz is null or next_run_at <= $2)
       and not exists (select from loop_runs where loop_id = loops.id and state <> 'ended')
     for update skip locked`,
    [loopId, dueAt],
  );
  return rows[0];
}

async function readLastReply(client: PoolClient, chatId: string): Promise<LastReply | undefined> {
  const { rows } = await client.query<LastReply>(
    `select status, error,
       coalesce(finished_at - created_at >= make_interval(mins => $2), false) as "tookTooLong",
       exists (
         select from tool_calls
         where reply_id = messages.id and name = any($3::text[]) and status = 'done'
       ) as "calledFinish",
       exists (
         select from commands where chat_id = $1 and status = 'waiting' and not is_sudo
       ) as "hasWaitingCommand",
       exists (
         select from commands where reply_id = messages.id and status = 'denied'
       ) as "hasDeniedCommand",
       exists (
         select from commands where chat_id = $1 and status = 'denied'
       ) as "hasAnyDeniedCommand"
     from messages where chat_id = $1 and role = 'assistant' order by id desc limit 1`,
    [chatId, LONGEST_REPLY_MINUTES, LOOP_RUN_TOOL_NAMES],
  );
  return rows[0];
}

/** The result of a run whose last reply has ended and left no command waiting. */
function resultOf(reply: LastReply, run: LockedRun): RunResult {
  // Before the status, which is that of a failure.
  if (reply.error === RUN_LIMIT_REACHED) return 'limit';
  if (reply.status === 'done') {
    if (reply.calledFinish && run.words !== null) return 'said';
    // A stop denies what waits, also of an earlier reply, and can come before this settle.
    if (run.isStopAsked && reply.hasAnyDeniedCommand) return 'stopped';
    if (reply.hasDeniedCommand) return 'denied';
    return reply.calledFinish ? 'nothing' : 'no_result';
  }
  // Before a failure, which can be that of the save of a stopped reply.
  if (run.isStopAsked) return 'stopped';
  if (reply.status === 'failed') return 'failed';
  // The schedule stops a reply that takes too long, and a loop that hangs each time has to pause.
  return reply.status === 'stopped' && reply.tookTooLong ? 'failed' : 'server_stopped';
}

/** Nobody needs to be told any more that this run waits, once the owner answers it. */
async function forgetWaits(client: PoolClient, run: LockedRun): Promise<void> {
  await client.query(
    "update loops set tell_kind = null where id = $1 and tell_kind = 'waits' and tell_run_id = $2",
    [run.loopId, run.id],
  );
}

async function limitSentence(
  client: PoolClient,
  loopId: string,
  { stoppedBy, goesOnAt }: Extract<Reserve, { stoppedBy: string }>,
): Promise<string> {
  const { rows } = await client.query(
    `select month_limit_usd as "ownUsd", all_limit_usd as "allUsd", time_zone as "timeZone"
     from loops cross join loop_settings where loops.id = $1`,
    [loopId],
  );
  const { ownUsd, allUsd, timeZone } = rows[0];
  if (stoppedBy === 'own') {
    return `This loop is at its limit of $${ownUsd.toFixed(2)}. Raise it under Edit, then press Allow again`;
  }
  if (stoppedBy === 'all') {
    return `All loops are at their limit of $${allUsd.toFixed(2)}. Raise it under Loops, then press Allow again`;
  }
  return `The credit of this month is used up. Press Allow again from ${timeInWords(goesOnAt, timeZone)}`;
}

/** Notes what the owner is to be told of a loop, in place of what was noted before. */
async function tell(
  client: PoolClient,
  loopId: string,
  kind: 'said' | 'waits' | 'paused',
  runId: string,
): Promise<void> {
  await client.query(
    `update loops set limit_told_for = ${LIMIT_TOLD_FOR}, tell_kind = $2, tell_run_id = $3,
       told_at = null
     where id = $1 and deleted_at is null`,
    [loopId, kind, runId],
  );
}

async function setNextRun(client: PoolClient, loopId: string, at: Date): Promise<void> {
  await client.query('update loops set next_run_at = $2 where id = $1', [loopId, at]);
}

function refusedForState(sentence: string) {
  return { refused: 'state' as const, sentence };
}
