import { useLayoutEffect, useRef, useState } from 'react';

const QUICK_MILLISECONDS = 50;

/**
 * Gives an arriving text no faster than it can be drawn. After a slow drawing the next one waits
 * twice as long as that took, so the page can answer to a press in between.
 */
export function usePacedText(text: string): string {
  const [shown, setShown] = useState(text);
  const drawing = useRef<{ startedAt?: number; nextAt: number }>({ nextAt: 0 });

  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs when a new text was drawn.
  useLayoutEffect(() => {
    const now = performance.now();
    const milliseconds = now - (drawing.current.startedAt ?? now);
    drawing.current.nextAt = milliseconds < QUICK_MILLISECONDS ? 0 : now + 2 * milliseconds;
  }, [shown]);

  useLayoutEffect(() => {
    if (text === shown) return;
    const show = () => {
      drawing.current.startedAt = performance.now();
      setShown(text);
    };
    const wait = drawing.current.nextAt - performance.now();
    if (wait <= 0) return show();
    const timer = setTimeout(show, wait);
    return () => clearTimeout(timer);
  }, [text, shown]);

  return shown;
}
