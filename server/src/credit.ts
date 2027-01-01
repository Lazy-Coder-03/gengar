import type { Store } from './store.ts';

export type CreditSettings = {
  sizeUsd: number;
  /** The day of the month a cycle starts, at midnight UTC. */
  cycleDay: number;
};

export type CreditUse = { usedUsd: number; sizeUsd: number; cycleStart: Date; cycleEnd: Date };

export type Credit = {
  read(): Promise<CreditUse>;
  /** Why no paid call can start, or undefined when one can. */
  whyUsedUp(): Promise<string | undefined>;
};

/** Counts the costs saved with the replies, not what the account was billed. */
export function createCredit(
  store: Pick<Store, 'readCostSince'>,
  { sizeUsd, cycleDay }: CreditSettings,
): Credit {
  async function read(): Promise<CreditUse> {
    const cycle = cycleAt(new Date(), cycleDay);
    return { usedUsd: await store.readCostSince(cycle.cycleStart), sizeUsd, ...cycle };
  }

  return {
    read,
    async whyUsedUp() {
      const { usedUsd, cycleEnd } = await read();
      if (usedUsd < sizeUsd) return undefined;
      const day = cycleEnd.toISOString().slice(0, 10);
      return `This cycle's credit of $${sizeUsd} is used up. The next cycle starts on ${day}`;
    },
  };
}

export function cycleAt(now: Date, day: number): { cycleStart: Date; cycleEnd: Date } {
  const year = now.getUTCFullYear();
  const startMonth = now.getUTCMonth() - (now.getUTCDate() < day ? 1 : 0);
  return {
    cycleStart: new Date(Date.UTC(year, startMonth, day)),
    cycleEnd: new Date(Date.UTC(year, startMonth + 1, day)),
  };
}
