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
const INDIA_AHEAD_MILLISECONDS = 5.5 * 60 * 60 * 1000;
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
  // Read first, so that a bad day is refused for every memory and not only where it counts.
  const end = memory.endsOn === null ? null : endOfDay(memory.endsOn);
  if (memory.isPinned) return 1;

  let halfLifeDays = HALF_LIFE_DAYS[memory.kind];
  let fadesFrom = Math.max(memory.createdAt.getTime(), memory.lastUsedAt?.getTime() ?? 0);
  const canEnd = memory.kind === 'plan' || memory.kind === 'project';
  if (canEnd && end !== null) {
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

/** When the owner's day began, so that what is worked out at it stays the same for the whole day. */
export function startOfDay(at: Date): Date {
  const sinceStart = (at.getTime() + INDIA_AHEAD_MILLISECONDS) % DAY_MILLISECONDS;
  return new Date(at.getTime() - sinceStart);
}

// A day ends at midnight in India, the owner's time and the server's, which has no summer time.
// The whole of the `endsOn` day still belongs to the plan.
function endOfDay(day: string): number {
  if (!isRealDay(day)) throw new Error(`endsOn is not a day of the form YYYY-MM-DD: "${day}"`);
  return new Date(`${day}T00:00:00+05:30`).getTime() + DAY_MILLISECONDS;
}

// `Date` rolls 30 February over into March, so a real day is one that comes back unchanged.
function isRealDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const start = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(start.getTime()) && start.toISOString().startsWith(day);
}
