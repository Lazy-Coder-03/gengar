import { useEffect, useState } from 'react';
import type { LoopRow } from './loops-types.ts';

const MILLISECONDS_BETWEEN_READS = 60_000;
const MILLISECONDS_BETWEEN_READS_WHILE_ONE_CHANGES = 5_000;
// The server looks for loops that are due every 15 seconds. One that has not started after four such
// looks waits for something longer, such as the run of another loop.
const MILLISECONDS_UNTIL_ONE_IS_DUE_FOR_LONG = 60_000;

/**
 * How long a page of loops waits between two reads: less while one of the loops in sight runs, and in
 * the first minute that one is due, since its run can start from one moment to the next.
 */
export function useWaitBetweenReads(loopsInSight: Pick<LoopRow, 'id' | 'state'>[]): number {
  const isOneRunning = loopsInSight.some(({ state }) => state === 'running');
  const idsOfDue = loopsInSight.filter(({ state }) => state === 'due').map(({ id }) => id);
  const due = idsOfDue.sort().join();
  const [isDueForLong, setIsDueForLong] = useState(false);

  useEffect(() => {
    if (due === '') return;
    const timer = setTimeout(() => setIsDueForLong(true), MILLISECONDS_UNTIL_ONE_IS_DUE_FOR_LONG);
    return () => {
      clearTimeout(timer);
      setIsDueForLong(false);
    };
  }, [due]);

  const startsSoon = due !== '' && !isDueForLong;
  return isOneRunning || startsSoon
    ? MILLISECONDS_BETWEEN_READS_WHILE_ONE_CHANGES
    : MILLISECONDS_BETWEEN_READS;
}
