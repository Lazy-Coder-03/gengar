import type { Pool, PoolClient } from 'pg';
import { type CreditSettings, cycleAt } from './credit.ts';
import { inTransaction } from './database.ts';
import { LEAST_BUDGET_USD, lockMoney, WITH_PAID_CALLS } from './loop-money.ts';
import type { RunResult } from './loop-runs.ts';
import {
  costAfter,
  costInWords,
  type EndedRun,
  lastDayInWords,
  lastResultInWords,
  monthInWords,
  monthOfAllInWords,
  pausedInWords,
  resultInWords,
  type ShownState,
  stateInWords,
  statusInWords,
  sumInWords,
  whenInWords,
} from './loop-words.ts';
import { type Loop, type LoopWish, type StoredWhen, WHEN_COLUMNS, whenOf } from './loops.ts';
import { inOneRead } from './memory-reads.ts';
import { clockAt } from './reminder-calendar.ts';
import { timeInWords } from './reminder-words.ts';
import { TIME_ZONE } from './reminders.ts';

const RUNS_AT_ONCE = 100;
const KEPT_MILLISECONDS = 7 * 24 * 60 * 60_000;
// Four looks of the schedule. Later than that something else keeps the loop from starting.
const STARTS_SOON_MILLISECONDS = 60_000;
const LESS_THAN_A_CENT_USD = 0.001;
/** The parts of the list, in the order of the page. */
const PARTS = ['for_you', 'coming_up', 'paused', 'ended', 'deleted'] as const;

/** One row of the list. Every line is a text to show as it is. */
export type LoopRow = {
  id: string;
  name: string;
  part: (typeof PARTS)[number];
  state: ShownState['state'];
  pauseReason: Loop['pauseReason'];
  stateLine: string;
  /** Under the state of a paused loop whose run waits or goes on. */
  pausedLine: string | null;
  /** Null while the first run waits or goes on. */
  lastLine: string | null;
  costLine: string;
  waitingRunId: string | null;
  runningRunId: string | null;
  /** The last run with words for the owner, unless it was read. Older ones count as read with it. */
  unreadRunId: string | null;
  isLastLineUnread: boolean;
};

export type LoopsList = {
  loops: LoopRow[];
  all: { usedUsd: number; limitUsd: number; line: string };
  zoneLine: string;
};

export type OneLoop = LoopRow &
  LoopWish & {
    monthUsedUsd: number;
    version: number;
    madeBesideOtherText: boolean;
    whenLine: string;
    monthLine: string;
    totalLine: string;
    lastDayLine: string;
    saidLast: { runId: string; timeLine: string; words: string } | null;
  };

export type RunRow = {
  id: string;
  timeLine: string;
  state: 'running' | 'waiting' | 'ended';
  result: RunResult | null;
  resultLine: string;
  costLine: string | null;
};

export type RunsList = { runs: RunRow[]; hasMore: boolean };

export type OneRun = {
  chatId: string;
  markerLine: string;
  state: RunRow['state'];
  result: RunResult | null;
  /** Null while it goes on, and where the cost stands alone. */
  statusLine: string | null;
  costLine: string | null;
};

export type ViewRefusal = {
  refused: 'unknown_loop' | 'unknown_run' | 'not_possible';
  sentence: string;
};

/** What the page reads of the loops. One that was deleted 7 days ago is no longer there. */
export type LoopViews = {
  list(): Promise<LoopsList>;
  one(id: string): Promise<OneLoop | ViewRefusal>;
  /** The newest 100 runs, or the 100 before the run `before`. */
  runs(loopId: string, before?: string): Promise<RunsList | ViewRefusal>;
  run(loopId: string, runId: string): Promise<OneRun | ViewRefusal>;
  /** The reply of the run that is stored as running. */
  runningReply(loopId: string, runId: string): Promise<string | undefined>;
  /** Notes that the owner saw how the run ended, and that nobody needs to be told of it any more. */
  markRead(loopId: string, runId: string): Promise<ViewRefusal | undefined>;
};

type StoredLoop = StoredWhen &
  Omit<LoopWish, 'when'> & {
    id: string;
    timeZone: string;
    nextRunAt: Date;
    pausedAt: Date | null;
    pauseReason: Loop['pauseReason'];
    endedAt: Date | null;
    deletedAt: Date | null;
    version: number;
    madeBesideOtherText: boolean;
    openRunId: string | null;
    openRunState: 'running' | 'waiting' | null;
    openRunSince: Date | null;
    lastRunId: string | null;
    saidRunId: string | null;
    unreadRunId: string | null;
    monthUsd: string;
    totalUsd: string;
    isAtOwnLimit: boolean;
  };

type StoredRun = Pick<OneRun, 'chatId' | 'state'> & {
  id: string;
  loopId: string;
  startedAt: Date;
  endedAt: Date | null;
  result: RunResult | null;
  words: string | null;
  /** Of its last reply. Null when it has none. */
  replyStatus: string | null;
  hasText: boolean | null;
  error: string | null;
  costUsd: string | null;
  isEstimate: boolean | null;
  /** The limit that it was cut off at. Null when that was raised since, or for another result. */
  limitUsd: number | null;
};

/** What all loops and the chats share. */
type SharedMonth = {
  usedUsd: number;
  limitUsd: number;
  /** The widest limit that is reached, since raising another one would help nothing. */
  reached: 'credit' | 'all' | null;
  /** A run is under way, or a reply of a chat holds all that is left of the credit. */
  isHeldUp: boolean;
  goesOnAt: Date;
};

const UNKNOWN_LOOP: ViewRefusal = {
  refused: 'unknown_loop',
  sentence: 'This loop does not exist.',
};
const UNKNOWN_RUN: ViewRefusal = { refused: 'unknown_run', sentence: 'This run does not exist.' };
const NOT_ENDED: ViewRefusal = { refused: 'not_possible', sentence: 'This run has not ended yet.' };

export function createLoopViews({
  pool,
  credit,
  now,
}: {
  pool: Pool;
  credit: CreditSettings;
  now: () => Date;
}): LoopViews {
  /** The time zone of a loop that is there. */
  async function readTimeZone(
    client: PoolClient,
    loopId: string,
    at: Date,
  ): Promise<string | undefined> {
    const { rows } = await client.query<{ timeZone: string }>(
      `select time_zone as "timeZone" from loops
       where id = $1 and (deleted_at is null or deleted_at > $2)`,
      [loopId, keptSince(at)],
    );
    return rows[0]?.timeZone;
  }

  /**
   * All loops, or the one with this id. Costs and runs are read once for all loops together, since a
   * read for each would take seconds where many loops have thousands of runs.
   */
  async function readLoops(client: PoolClient, at: Date, loopId?: string): Promise<StoredLoop[]> {
    const { cycleStart, cycleEnd } = cycleAt(at, credit.cycleDay);
    const { rows } = await client.query<StoredLoop>(
      `with costs as (
         select loop_id, sum(cost_usd) as total_usd,
           sum(cost_usd) filter (where finished_at >= $1 and finished_at < $2) as month_usd
         from (
           select loop_id, messages.cost_usd, finished_at
           from messages join chats on chats.id = chat_id
           union all
           select loop_id, side_calls.cost_usd, finished_at
           from side_calls join chats on chats.id = chat_id
         ) as calls
         where loop_id is not null and ($5::bigint is null or loop_id = $5)
         group by loop_id
       ), newest as (
         select loop_id, max(id) filter (where state = 'ended') as ended_id,
           max(id) filter (where result = 'said') as said_id,
           max(id) filter (where result in ('said', 'no_result')) as with_words_id
         from loop_runs where $5::bigint is null or loop_id = $5
         group by loop_id
       )
       select loops.id, name, task, ${WHEN_COLUMNS}, time_zone as "timeZone", model,
         month_limit_usd as "monthLimitUsd", to_char(last_day, 'YYYY-MM-DD') as "lastDay",
         next_run_at as "nextRunAt", paused_at as "pausedAt", pause_reason as "pauseReason",
         loops.ended_at as "endedAt", deleted_at as "deletedAt", version,
         made_beside_other_text as "madeBesideOtherText",
         open_run.id as "openRunId", open_run.state as "openRunState",
         open_run.started_at as "openRunSince", newest.ended_id as "lastRunId",
         newest.said_id as "saidRunId", unread.id as "unreadRunId",
         coalesce(month_usd, 0) as "monthUsd", coalesce(total_usd, 0) as "totalUsd",
         month_limit_usd - coalesce(month_usd, 0) < $3 as "isAtOwnLimit"
       from loops
         left join costs on costs.loop_id = loops.id
         left join newest on newest.loop_id = loops.id
         left join loop_runs as unread on unread.id = with_words_id and unread.read_at is null
         left join loop_runs as open_run
           on open_run.loop_id = loops.id and open_run.state <> 'ended'
       where (deleted_at is null or deleted_at > $4) and ($5::bigint is null or loops.id = $5)`,
      [cycleStart, cycleEnd, LEAST_BUDGET_USD, keptSince(at), loopId],
    );
    return rows;
  }

  async function readSharedMonth(client: PoolClient, at: Date): Promise<SharedMonth> {
    const { cycleStart, cycleEnd } = cycleAt(at, credit.cycleDay);
    const { rows } = await client.query(
      `${WITH_PAID_CALLS}, month as (
         select least(all_limit_usd, $3::numeric) as limit_usd,
           (select coalesce(sum(cost_usd), 0) from paid_calls where is_of_a_run) as used_usd,
           $3::numeric - (select coalesce(sum(cost_usd), 0) from paid_calls) as of_credit,
           (
             select coalesce(sum(cost_so_far_usd), 0) from messages where status = 'running'
           ) as cost_so_far
         from loop_settings
       )
       select used_usd as "usedUsd", limit_usd as "limitUsd",
         case when of_credit < $4 then 'credit' when limit_usd - used_usd < $4 then 'all' end
           as "reached",
         of_credit - cost_so_far < $4
           or exists (select from loop_runs where state = 'running') as "isHeldUp"
       from month`,
      [cycleStart, cycleEnd, credit.sizeUsd, LEAST_BUDGET_USD],
    );
    const { usedUsd, limitUsd, reached, isHeldUp } = rows[0];
    const goesOnAt = cycleEnd;
    return { usedUsd: Number(usedUsd), limitUsd: Number(limitUsd), reached, isHeldUp, goesOnAt };
  }

  /** By run, the limit under which nothing was left as it was cut off, by the limits of now. */
  async function readLimitsReached(
    client: PoolClient,
    cutRuns: { id: string; loopId: string; endedAt: Date }[],
  ): Promise<Map<string, number | null>> {
    if (cutRuns.length === 0) return new Map();
    const starts = cutRuns.map(({ endedAt }) => cycleAt(endedAt, credit.cycleDay).cycleStart);
    // The cost of the run itself can have been stored in the same millisecond.
    const ends = cutRuns.map(({ endedAt }) => new Date(endedAt.getTime() + 1));
    const { rows } = await client.query<{ id: string; limitUsd: string | null }>(
      `${WITH_PAID_CALLS}, cuts as (
         select * from unnest($3::bigint[], $4::bigint[], $5::timestamptz[], $6::timestamptz[])
           as cut (run_id, loop_id, month_start, cut_at)
       ), months as (
         select month_start, max(cut_at) as last_cut_at from cuts group by month_start
       ), entries as (
         select month_start, finished_at as at, loop_id, is_of_a_run, cost_usd, null as run_id
         from paid_calls join months on finished_at >= month_start and finished_at < last_cut_at
         union all
         select month_start, cut_at, loop_id, true, 0, run_id from cuts
       ), spent as (
         -- What had been spent in the month by the time of each entry.
         select run_id, loop_id,
           sum(cost_usd) over (partition by month_start, loop_id order by at) as own,
           sum(cost_usd) filter (where is_of_a_run) over by_time as of_all,
           sum(cost_usd) over by_time as of_credit
         from entries window by_time as (partition by month_start order by at)
       )
       select run_id as id, case
           when month_limit_usd - own < $8 then month_limit_usd
           when all_limit_usd - of_all < $8 then all_limit_usd
           when $7::numeric - of_credit < $8 then $7::numeric
         end as "limitUsd"
       from spent join loops on loops.id = loop_id cross join loop_settings
       where run_id is not null`,
      [
        new Date(Math.min(...starts.map(Number))),
        new Date(Math.max(...ends.map(Number))),
        cutRuns.map(({ id }) => id),
        cutRuns.map(({ loopId }) => loopId),
        starts,
        ends,
        credit.sizeUsd,
        LEAST_BUDGET_USD,
      ],
    );
    return new Map(
      rows.map(({ id, limitUsd }) => [id, limitUsd === null ? null : Number(limitUsd)]),
    );
  }

  /** By their ids, the newest first. The cost is that of all replies and explanations. */
  async function readRunsById(client: PoolClient, ids: string[]): Promise<Map<string, StoredRun>> {
    const { rows: runs } = await client.query<
      Pick<
        StoredRun,
        'id' | 'loopId' | 'chatId' | 'startedAt' | 'endedAt' | 'state' | 'result' | 'words'
      >
    >(
      `select id, loop_id as "loopId", chat_id as "chatId", started_at as "startedAt",
         ended_at as "endedAt", state, result, words
       from loop_runs where id = any($1::bigint[]) order by id desc`,
      [ids],
    );
    // By the ids of the chats, so that only their replies are read.
    const { rows: replies } = await client.query<
      Pick<StoredRun, 'chatId' | 'replyStatus' | 'hasText' | 'error' | 'costUsd' | 'isEstimate'>
    >(
      `with replies as (
         select distinct on (chat_id) chat_id, status, text <> '' as has_text, error
         from messages where chat_id = any($1::bigint[]) and role = 'assistant'
         order by chat_id, id desc
       ), costs as (
         select chat_id, sum(cost_usd) as usd, bool_or(is_estimate) as is_estimate
         from (
           select chat_id, cost_usd, cost_is_estimate as is_estimate
           from messages where chat_id = any($1::bigint[])
           union all
           select chat_id, cost_usd, false from side_calls where chat_id = any($1::bigint[])
         ) as calls
         group by chat_id
       )
       select chat_id as "chatId", status as "replyStatus", has_text as "hasText", error,
         usd as "costUsd", is_estimate as "isEstimate"
       from unnest($1::bigint[]) as chat (chat_id)
         left join replies using (chat_id) left join costs using (chat_id)`,
      [runs.map(({ chatId }) => chatId)],
    );
    const byChat = new Map(replies.map((reply) => [reply.chatId, reply]));
    const cutRuns = runs.flatMap(({ id, loopId, result, endedAt }) =>
      result === 'limit' && endedAt !== null ? [{ id, loopId, endedAt }] : [],
    );
    const limits = await readLimitsReached(client, cutRuns);

    const whole = new Map<string, StoredRun>();
    for (const run of runs) {
      const reply = byChat.get(run.chatId);
      if (!reply) throw new Error(`The chat of run ${run.id} was not read`);
      whole.set(run.id, { ...run, ...reply, limitUsd: limits.get(run.id) ?? null });
    }
    return whole;
  }

  return {
    list() {
      const at = now();
      return inOneRead(pool, async (client) => {
        const month = await readSharedMonth(client, at);
        const loops = (await readLoops(client, at)).map((loop) => {
          const shown = shownStateOf(loop, month, at);
          return { loop, shown, place: placeOf(loop, shown.state) };
        });
        loops.sort((one, other) => comparePlaces(one.place, other.place));
        const lastRunIds = loops.flatMap(({ loop }) => loop.lastRunId ?? []);
        const runs = await readRunsById(client, lastRunIds);

        const { usedUsd, limitUsd, goesOnAt } = month;
        const line = monthOfAllInWords({ usedUsd, limitUsd, goesOnAt, timeZone: TIME_ZONE });
        return {
          loops: loops.map(({ loop, shown }) => rowOf(loop, shown, runs)),
          all: { usedUsd, limitUsd, line },
          zoneLine: 'Times are Kolkata time.',
        };
      });
    },

    one(id) {
      const at = now();
      return inOneRead(pool, async (client) => {
        const [loop] = await readLoops(client, at, id);
        if (!loop) return UNKNOWN_LOOP;
        const month = await readSharedMonth(client, at);
        const { lastRunId, saidRunId, timeZone } = loop;
        const runIds = [lastRunId, saidRunId].filter((runId) => runId !== null);
        const runs = await readRunsById(client, runIds);
        const said = saidRunId === null ? undefined : runs.get(saidRunId);
        const when = whenOf(loop);
        return {
          ...rowOf(loop, shownStateOf(loop, month, at), runs),
          task: loop.task,
          when,
          model: loop.model,
          monthLimitUsd: loop.monthLimitUsd,
          monthUsedUsd: Number(loop.monthUsd),
          lastDay: loop.lastDay,
          version: loop.version,
          madeBesideOtherText: loop.madeBesideOtherText,
          whenLine: whenInWords(when),
          monthLine: monthLineOf(loop),
          totalLine: sumInWords(Number(loop.totalUsd)),
          lastDayLine: lastDayInWords(loop.lastDay),
          saidLast:
            said && said.words !== null
              ? {
                  runId: said.id,
                  timeLine: timeInWords(said.startedAt, timeZone),
                  words: said.words,
                }
              : null,
        };
      });
    },

    runs(loopId, before) {
      const at = now();
      return inOneRead(pool, async (client) => {
        const timeZone = await readTimeZone(client, loopId, at);
        if (timeZone === undefined) return UNKNOWN_LOOP;
        const { rows } = await client.query<{ id: string }>(
          `select id from loop_runs where loop_id = $1 and ($2::bigint is null or id < $2)
           order by id desc limit ${RUNS_AT_ONCE + 1}`,
          [loopId, before],
        );
        const ids = rows.slice(0, RUNS_AT_ONCE).map(({ id }) => id);
        const runs: RunRow[] = [];
        for (const run of (await readRunsById(client, ids)).values()) {
          const end = endOf(run);
          runs.push({
            id: run.id,
            timeLine: timeInWords(run.startedAt, timeZone),
            state: run.state,
            result: run.result,
            resultLine: end ? resultInWords(end) : openRunInWords(run.state),
            costLine: end ? costInWords(costOf(run)) : null,
          });
        }
        return { runs, hasMore: rows.length > RUNS_AT_ONCE };
      });
    },

    run(loopId, runId) {
      const at = now();
      return inOneRead(pool, async (client) => {
        const timeZone = await readTimeZone(client, loopId, at);
        if (timeZone === undefined) return UNKNOWN_LOOP;
        const { rows } = await client.query<{ id: string }>(
          'select id from loop_runs where id = $1 and loop_id = $2',
          [runId, loopId],
        );
        const ids = rows.map(({ id }) => id);
        const [run] = (await readRunsById(client, ids)).values();
        if (!run) return UNKNOWN_RUN;
        const end = endOf(run);
        const statusLine = end ? statusInWords(end) : null;
        return {
          chatId: run.chatId,
          markerLine: `Run of ${timeInWords(run.startedAt, timeZone)}`,
          state: run.state,
          result: run.result,
          statusLine,
          costLine: end ? costAfter(statusLine, costOf(run)) : null,
        };
      });
    },

    async runningReply(loopId, runId) {
      const { rows } = await pool.query<{ id: string }>(
        `select messages.id from loop_runs join messages on messages.chat_id = loop_runs.chat_id
         where loop_runs.id = $1 and loop_id = $2 and status = 'running'`,
        [runId, loopId],
      );
      return rows[0]?.id;
    },

    markRead(loopId, runId) {
      const at = now();
      return inTransaction(pool, async (client) => {
        await lockMoney(client);
        await client.query('select from loops where id = $1 for update', [loopId]);
        if ((await readTimeZone(client, loopId, at)) === undefined) return UNKNOWN_LOOP;
        const { rows } = await client.query(
          'select state, result from loop_runs where id = $1 and loop_id = $2 for update',
          [runId, loopId],
        );
        if (!rows[0]) return UNKNOWN_RUN;
        // Its words are still to come, and would then count as read.
        if (rows[0].state !== 'ended') return NOT_ENDED;
        await client.query('update loop_runs set read_at = $2 where id = $1 and read_at is null', [
          runId,
          at,
        ]);
        // What is to be told of a newer run stays. So does a limit that was noted over the words of
        // this run, since they say nothing of it. The page of a run that was cut off names the limit,
        // so then only the words that it was noted over are left to be told.
        await client.query(
          `update loops set tell_kind = (
             select 'said' from loop_runs
             where id = tell_run_id and read_at is null and result in ('said', 'no_result')
           )
           where id = $1 and case when tell_kind = 'limit'
             then $3 = 'limit' and tell_run_id <= $2 else tell_run_id = $2 end`,
          [loopId, runId, rows[0].result],
        );
        return undefined;
      });
    },
  };
}

function keptSince(at: Date): Date {
  return new Date(at.getTime() - KEPT_MILLISECONDS);
}

function rowOf(loop: StoredLoop, shown: ShownState, runs: Map<string, StoredRun>): LoopRow {
  const { id, name, pauseReason, openRunId, unreadRunId, lastRunId, timeZone } = loop;
  const { state } = shown;
  const lastRun = lastRunId === null ? undefined : runs.get(lastRunId);
  const lastEnd = lastRun && endOf(lastRun);
  const isOver = state === 'deleted' || state === 'ended';
  const isUnderWay = state === 'waiting' || state === 'running';
  return {
    id,
    name,
    part: partOf(loop, state),
    state,
    pauseReason,
    stateLine: stateInWords(shown, timeZone),
    pausedLine: isUnderWay && pauseReason !== null ? pausedInWords(pauseReason) : null,
    lastLine: isUnderWay && !lastEnd ? null : lastResultInWords(lastEnd, timeZone),
    costLine: isOver
      ? `${sumInWords(Number(loop.totalUsd))} in all`
      : `${monthLineOf(loop)} this month`,
    waitingRunId: loop.openRunState === 'waiting' ? openRunId : null,
    runningRunId: loop.openRunState === 'running' ? openRunId : null,
    unreadRunId,
    isLastLineUnread: unreadRunId !== null && unreadRunId === lastRunId,
  };
}

/** What the words for the end of a run need. Undefined while it goes on. */
function endOf(run: StoredRun): (EndedRun & { startedAt: Date }) | undefined {
  const { startedAt, result, words, limitUsd, replyStatus, hasText, error } = run;
  if (result === null) return undefined;
  // One that took too long was stopped, and its chat has no sentence of a failure.
  const failure = replyStatus === 'failed' ? { hasText: hasText === true, error } : null;
  return { result, words, limitUsd, failure, startedAt };
}

/** The first that holds, in this order. */
function shownStateOf(loop: StoredLoop, month: SharedMonth, now: Date): ShownState {
  const { nextRunAt, pauseReason, deletedAt, lastDay, openRunState, openRunSince } = loop;
  // The last day is one by the clock of the loop.
  const isAfterLastDay = (time: Date) =>
    clockAt(time, loop.timeZone).toISOString().slice(0, 10) > lastDay;
  const hasNoMoreRuns = isAfterLastDay(nextRunAt);
  if (deletedAt !== null) {
    return { state: 'deleted', goneAt: new Date(deletedAt.getTime() + KEPT_MILLISECONDS) };
  }
  if (loop.endedAt !== null) return { state: 'ended', lastDay };
  if (openRunState === 'waiting') return { state: 'waiting' };
  if (openRunSince !== null) return { state: 'running', since: openRunSince };
  if (pauseReason !== null) return { state: 'paused', pauseReason };
  const limit = month.reached ?? (loop.isAtOwnLimit ? 'own' : null);
  if (limit !== null) {
    const limitUsd = limit === 'own' ? loop.monthLimitUsd : month.limitUsd;
    const goesOnAt = hasNoMoreRuns || isAfterLastDay(month.goesOnAt) ? null : month.goesOnAt;
    return { state: 'at_limit', limit, limitUsd, goesOnAt, lastDay };
  }
  if (nextRunAt <= now) {
    const startsSoon = now.getTime() - nextRunAt.getTime() < STARTS_SOON_MILLISECONDS;
    return { state: 'due', since: nextRunAt, isHeldUp: month.isHeldUp, startsSoon };
  }
  return { state: 'coming_up', nextRunAt: hasNoMoreRuns ? null : nextRunAt, lastDay };
}

function partOf({ unreadRunId }: StoredLoop, state: ShownState['state']): LoopRow['part'] {
  if (state === 'deleted' || state === 'ended') return state;
  if (state === 'waiting' || unreadRunId !== null) return 'for_you';
  return state === 'paused' ? 'paused' : 'coming_up';
}

/** The numbers by which the list is sorted, the first that differs deciding. */
function placeOf(loop: StoredLoop, state: ShownState['state']): number[] {
  const part = partOf(loop, state);
  return [PARTS.indexOf(part), ...placeInPart(loop, part), -Number(loop.id)];
}

function placeInPart(loop: StoredLoop, part: LoopRow['part']): number[] {
  const { openRunState, openRunId, unreadRunId, nextRunAt, pausedAt, endedAt, deletedAt } = loop;
  const newestFirst = (time: Date | null) => [-Number(time)];
  switch (part) {
    case 'for_you':
      return openRunState === 'waiting' ? [0, -Number(openRunId)] : [1, -Number(unreadRunId)];
    case 'coming_up':
      return [openRunState === 'running' ? 0 : 1, nextRunAt.getTime()];
    case 'paused':
      return newestFirst(pausedAt);
    case 'ended':
      return newestFirst(endedAt);
    case 'deleted':
      return newestFirst(deletedAt);
  }
}

function comparePlaces(one: number[], other: number[]): number {
  const differences = one.map((number, index) => number - (other[index] ?? 0));
  return differences.find((difference) => difference !== 0) ?? 0;
}

function costOf({ replyStatus, costUsd, isEstimate }: StoredRun) {
  // Without a reply it never called the model.
  if (replyStatus === null) return { costUsd: Number(costUsd), isEstimate: false };
  if (costUsd === null) return { costUsd, isEstimate: false };
  // A run that called it is never shown as free.
  const shownUsd = Number(costUsd) === 0 ? LESS_THAN_A_CENT_USD : Number(costUsd);
  return { costUsd: shownUsd, isEstimate: isEstimate === true };
}

function openRunInWords(state: RunRow['state']): string {
  return state === 'waiting' ? 'A command waits for your answer' : 'Running';
}

function monthLineOf({ monthUsd, monthLimitUsd }: StoredLoop): string {
  return monthInWords(Number(monthUsd), monthLimitUsd);
}
