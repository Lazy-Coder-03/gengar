import { useEffect, useState } from 'react';

/** Draws a list of dates anew at midnight, when the time of a day becomes its date. */
export function useNewDay() {
  const [day, setDay] = useState(() => new Date().toDateString());

  // biome-ignore lint/correctness/useExhaustiveDependencies: each new day sets the next timer
  useEffect(() => {
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const timer = setTimeout(
      () => setDay(new Date().toDateString()),
      midnight.getTime() - now.getTime(),
    );
    return () => clearTimeout(timer);
  }, [day]);
}
