import { useCallback, useLayoutEffect, useRef } from 'react';
import type { StatusLineWords } from './one-memory.tsx';

/**
 * For a page that is kept out of sight for its form: what a press there brought is told at that page
 * alone, also where its answer comes later.
 */
export function useSayInSight(isInSight: boolean, { say, takeBack }: StatusLineWords) {
  const isInSightRef = useRef(isInSight);
  const saidRef = useRef('');
  useLayoutEffect(() => {
    isInSightRef.current = isInSight;
    if (!isInSight) takeBack(saidRef.current);
  }, [isInSight, takeBack]);

  return useCallback(
    (words: string) => {
      if (!isInSightRef.current) return;
      saidRef.current = words;
      say(words);
    },
    [say],
  );
}
