import { type RefObject, useEffect, useRef, useState } from 'react';
import type { RunsList } from './loops-types.ts';

/**
 * What is kept of one loop while the app is at it or at one of its runs, for the way back from the run
 * that is left to its row.
 */
export type LoopVisit = {
  loopId: string;
  runs?: RunsList; // also those that Show 100 more brought
  isTaskWhole: boolean;
  leftRunId?: string; // the run that was shown last
  // How the page stood at the press that opened a run.
  press?: {
    runId: string;
    rowTop: number | undefined; // how far the row stood under the top of what scrolls
    showsRing: boolean;
  };
};

type WayBack = {
  loopId: string;
  visit: RefObject<LoopVisit | undefined>;
  regionRef: RefObject<HTMLElement | null>;
};

/** For the app: notes which run is shown, and forgets all at any other place. */
export function useLoopVisit(loopId: string | undefined, runId: string | undefined) {
  const visit = useRef<LoopVisit>(undefined);
  useEffect(() => {
    if (visit.current?.loopId !== loopId) visit.current = undefined;
    if (loopId !== undefined && runId !== undefined) {
      visit.current = { ...visitOf(visit, loopId), leftRunId: runId };
    }
  }, [loopId, runId]);
  return visit;
}

/** What was kept of this loop before this page came into sight. */
export function useKeptVisit({ loopId, visit }: WayBack, isInSight: boolean) {
  const keptNow = () => (visit.current?.loopId === loopId ? visit.current : undefined);
  const [arrival, setArrival] = useState(() => ({ isInSight, leftVisit: keptNow() }));
  if (arrival.isInSight === isInSight) return arrival.leftVisit;
  const next = { isInSight, leftVisit: keptNow() };
  setArrival(next);
  return next.leftVisit;
}

/** Keeps what the page shows, whichever way it is left. */
export function useKeepPage(
  { loopId, visit }: WayBack,
  runs: RunsList | undefined,
  isTaskWhole: boolean,
) {
  useEffect(() => {
    if (runs) visit.current = { ...visitOf(visit, loopId), runs, isTaskWhole };
  }, [loopId, visit, runs, isTaskWhole]);
}

/** Keeps where the row stands as a run is opened by a press. */
export function notePress(wayBack: WayBack, runId: string) {
  const { loopId, visit } = wayBack;
  const row = rowOf(wayBack, runId);
  const rowTop = row ? topOf(wayBack, row) : undefined;
  const showsRing = document.activeElement?.matches(':focus-visible') === true;
  visit.current = { ...visitOf(visit, loopId), press: { runId, rowTop, showsRing } };
}

/** Puts the focus on the row of the run that was left, once the page is drawn. */
export function useBringBack(wayBack: WayBack, leftVisit: LoopVisit | undefined, isDrawn: boolean) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the page is drawn
  useEffect(() => {
    const runId = leftVisit?.leftRunId;
    if (runId === undefined || !isDrawn) return;
    // The place that was kept is of the run that was pressed, which can be another one.
    const press = leftVisit?.press?.runId === runId ? leftVisit.press : undefined;
    // After all that is measured and drawn anew as the page arrives, such as the cut of the task.
    const frame = requestAnimationFrame(() => {
      const region = wayBack.regionRef.current;
      const row = rowOf(wayBack, runId);
      if (!region || !row) return;
      const focused = document.activeElement;
      if (press?.rowTop !== undefined) region.scrollTop += topOf(wayBack, row) - press.rowTop;
      row.scrollIntoView({ block: 'nearest' });
      // Whoever went on to another part while the loop loaded keeps the focus there.
      if (focused !== region && focused !== document.body) return;
      row.focus({ preventScroll: true, focusVisible: press?.showsRing });
    });
    return () => cancelAnimationFrame(frame);
  }, [isDrawn]);
}

function visitOf(visit: WayBack['visit'], loopId: string): LoopVisit {
  if (visit.current?.loopId === loopId) return visit.current;
  return { loopId, isTaskWhole: false };
}

function rowOf({ loopId, regionRef }: WayBack, runId: string): HTMLElement | null | undefined {
  return regionRef.current?.querySelector<HTMLElement>(`a[href="/loops/${loopId}/${runId}"]`);
}

function topOf({ regionRef }: WayBack, row: HTMLElement): number {
  const regionTop = regionRef.current?.getBoundingClientRect().top ?? 0;
  return row.getBoundingClientRect().top - regionTop;
}
