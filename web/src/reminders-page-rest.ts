import { useLayoutEffect, useRef } from 'react';
import { isPressTooSoonAfter } from './press-pause.ts';

/**
 * Whether a press comes too soon after `drawn` last changed, which can bring another button under a
 * finger. Such a press starts the rest anew: steady taps are all meant for what stood there before.
 */
export function useRestAfterChange(drawn: string) {
  const changedAtRef = useRef(Number.NEGATIVE_INFINITY);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change is noted once
  useLayoutEffect(() => {
    changedAtRef.current = performance.now();
  }, [drawn]);

  return function refusePressTooSoon(): boolean {
    if (!isPressTooSoonAfter(changedAtRef.current)) return false;
    changedAtRef.current = performance.now();
    return true;
  };
}
