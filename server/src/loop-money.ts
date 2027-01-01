import type { Pool, PoolClient } from 'pg';
import { type CreditSettings, cycleAt } from './credit.ts';
import { inTransaction } from './database.ts';
import type { LoopRefusal } from './loops.ts';

const MONEY_LOCK = 4312;
const LEAST_BUDGET_USD = 0.01;

export type Reserve =
  /** All that is left, for the caller to store in `reserved_usd` of the run. */
  | { budgetUsd: number }
  /** No limit is reached. Another run or a running reply of a chat holds the money that is left. */
  | { busy: true }
  | { stoppedBy: 'own' | 'all' | 'credit'; goesOnAt: Date };

export type LoopMoney = {
  /** What the runs of the loop cost in this month, in dollars. */
  monthOf(loopId: string): Promise<number>;
  /** The same for all loops, with the runs that were removed. */
  monthOfAll(): Promise<number>;
  /**
   * What the next reply of the loop may spend. Only in a transaction that holds the money lock and
   * also stores the budget, or two runs get the same money.
   */
  reserveFor(client: PoolClient, loopId: string): Promise<Reserve>;
  /** Only once the cost of the reply is stored, or for a moment neither of them counts. */
  release(client: PoolClient, runId: string): Promise<void>;
  /** In whole dollars. It holds at once, also under what is used already. */
  setAllLimit(usd: number): Promise<{ limitUsd: number } | LoopRefusal>;
};

/**
 * The paid calls of the month from $1 up to $2. One query reads all its sums from this, since the
 * removal of a run moves its costs from `messages` to `side_calls`, where `loop_run` marks them.
 */
const WITH_PAID_CALLS = `with paid_calls as (
  select messages.cost_usd, loop_id, loop_id is not null as is_of_a_run
  from messages join chats on chats.id = chat_id
  where finished_at >= $1 and finished_at < $2
  union all
  select side_calls.cost_usd, loop_id, loop_id is not null or kind = 'loop_run'
  from side_calls left join chats on chats.id = chat_id
  where finished_at >= $1 and finished_at < $2
)`;

export function createLoopMoney({
  pool,
  credit,
  now,
}: {
  pool: Pool;
  credit: CreditSettings;
  now: () => Date;
}): LoopMoney {
  return {
    async monthOf(loopId) {
      const { cycleStart, cycleEnd } = cycleAt(now(), credit.cycleDay);
      const { rows } = await pool.query(
        `${WITH_PAID_CALLS}
         select coalesce(sum(cost_usd), 0) as cost from paid_calls where loop_id = $3`,
        [cycleStart, cycleEnd, loopId],
      );
      return Number(rows[0].cost);
    },

    async monthOfAll() {
      const { cycleStart, cycleEnd } = cycleAt(now(), credit.cycleDay);
      const { rows } = await pool.query(
        `${WITH_PAID_CALLS}
         select coalesce(sum(cost_usd), 0) as cost from paid_calls where is_of_a_run`,
        [cycleStart, cycleEnd],
      );
      return Number(rows[0].cost);
    },

    async reserveFor(client, loopId) {
      const { cycleStart, cycleEnd } = cycleAt(now(), credit.cycleDay);
      // Postgres subtracts, because in JavaScript 5 - 4.99 is less than 0.01.
      const { rows } = await client.query(
        `${WITH_PAID_CALLS}, unspent as (
           select
             month_limit_usd - (
               select coalesce(sum(cost_usd), 0) from paid_calls where loop_id = loops.id
             ) as own,
             all_limit_usd - (
               select coalesce(sum(cost_usd), 0) from paid_calls where is_of_a_run
             ) as of_all,
             $4::numeric - (select coalesce(sum(cost_usd), 0) from paid_calls) as of_credit,
             (select coalesce(sum(reserved_usd), 0) from loop_runs) as reserved,
             (
               select coalesce(sum(cost_so_far_usd), 0)
               from messages join chats on chats.id = chat_id
               where status = 'running' and loop_id is null
             ) as running_in_chats
           from loops cross join loop_settings where loops.id = $3
         )
         select least(own, of_all - reserved, of_credit - reserved - running_in_chats) as "leftUsd",
           own + of_all + of_credit + reserved + running_in_chats as "allFigures",
           case
             when of_credit < $5 then 'credit'
             when of_all < $5 then 'all'
             when own < $5 then 'own'
           end as "stoppedBy"
         from unspent`,
        [cycleStart, cycleEnd, loopId, credit.sizeUsd, LEAST_BUDGET_USD],
      );
      if (!rows[0]) throw new Error(`Loop ${loopId} does not exist`);
      // Postgres takes NaN for more than any number, so a limit with it would never be reached.
      if (!Number.isFinite(Number(rows[0].allFigures))) {
        throw new Error('A stored cost is no number');
      }
      const budgetUsd = Number(rows[0].leftUsd);
      if (budgetUsd >= LEAST_BUDGET_USD) return { budgetUsd };
      const { stoppedBy } = rows[0];
      return stoppedBy === null ? { busy: true } : { stoppedBy, goesOnAt: cycleEnd };
    },

    async release(client, runId) {
      await client.query('update loop_runs set reserved_usd = null where id = $1', [runId]);
    },

    async setAllLimit(usd) {
      if (!Number.isInteger(usd) || usd < 1 || usd > credit.sizeUsd) {
        const size = credit.sizeUsd.toFixed(2);
        return {
          refused: 'wrong_field',
          sentence: `The limit for all loops is in whole dollars, from $1.00 up to the credit, $${size}.`,
        };
      }
      return inTransaction(pool, async (client) => {
        await lockMoney(client);
        await client.query('update loop_settings set all_limit_usd = $1', [usd]);
        return { limitUsd: usd };
      });
    },
  };
}

/**
 * Every transaction on loops takes this lock before any row and holds it to its end, so that neither
 * the count of the loops nor the money that is left changes under it.
 */
export async function lockMoney(client: PoolClient): Promise<void> {
  await client.query("select pg_advisory_xact_lock($1, hashtext(coalesce(current_schema(), '')))", [
    MONEY_LOCK,
  ]);
}
