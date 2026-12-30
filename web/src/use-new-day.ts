import { useEffect, useState } from 'react';

/** Draws a list of dates anew at midnight, when the time of a day becomes its date. */
export function useNewDay() {
  const [day, setDay] = useState(() => new Date().toDateString());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function waitForMidnight() {
      const now = new Date();
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = setTimeout(() => {
        const today = new Date().toDateString();
        // The clock may have been set back meanwhile. Each new day sets its own timer.
        if (today === day) waitForMidnight();
        else setDay(today);
      }, midnight.getTime() - now.getTime());
    }
    waitForMidnight();
    return () => clearTimeout(timer);
  }, [day]);
}
