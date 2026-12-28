import type { MemoryKind } from './memory.ts';

/** What the strength of a memory depends on. A `Memory` has all of it. */
export type StrengthInput = {
  kind: MemoryKind;
  isPinned: boolean;
  /** A day such as `2027-03-31`. */
  endsOn: string | null;
  useCount: number;
  lastUsedAt: Date | null;
  createdAt: Date;
};

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;
// The days in which an unused memory loses half of what it had.
const HALF_LIFE_DAYS: Record<MemoryKind, number> = {
  plan: 14,
  project: 730,
  decision: 365,
  preference: 3650,
  person: 3650,
};
const FINISHED_PROJECT_HALF_LIFE_DAYS = 120;

/**
 * How much a memory counts at a time, from 0 to 1. It is computed on every read, so nothing has to
 * run for a memory to fade. A pinned one is always 1.
 */
export function strengthOf(memory: StrengthInput, now: Date): number {
  if (memory.isPinned) return 1;

  let halfLifeDays = HALF_LIFE_DAYS[memory.kind];
  let fadesFrom = Math.max(memory.createdAt.getTime(), memory.lastUsedAt?.getTime() ?? 0);
  const canEnd = memory.kind === 'plan' || memory.kind === 'project';
  if (canEnd && memory.endsOn !== null) {
    const end = endOfDay(memory.endsOn);
    fadesFrom = Math.max(fadesFrom, end);
    // A project with an end date fades only once it is finished, so this is the one rate it needs.
    if (memory.kind === 'project') halfLifeDays = FINISHED_PROJECT_HALF_LIFE_DAYS;
  }

  // Nothing has faded before the time it fades from, such as ahead of the day a plan is for.
  const ageDays = Math.max(0, now.getTime() - fadesFrom) / DAY_MILLISECONDS;
  const fade = 0.5 ** (ageDays / halfLifeDays);
  const use = 1 - 0.5 ** (1 + memory.useCount);
  return fade * use;
}

// A day ends at midnight in India, the owner's time and the server's, which has no summer time.
// The whole of the `endsOn` day still belongs to the plan.
function endOfDay(day: string): number {
  return new Date(`${day}T00:00:00+05:30`).getTime() + DAY_MILLISECONDS;
}
