import { useCallback, useEffect, useState } from 'react';

// Says only what was pressed, since an address or a key of the device is no business of the storage.
const KEY = 'gengar.notifications-turned-on';

/** `yes` after Turn on, and `left-off` after Leave off. A press on Turn off leaves nothing. */
type Mark = 'yes' | 'left-off';

/**
 * Whether notifications were turned on in this browser and not turned off here since, and whether the
 * owner has then left them off. A browser that keeps nothing has no mark.
 */
export function useDeviceMark() {
  const [mark, setMark] = useState(readMark);

  useEffect(() => {
    // The browser tells only of what other pages changed.
    function handleStorage() {
      setMark(readMark());
    }
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const keepMark = useCallback((pressed: Mark | undefined) => {
    try {
      if (pressed) localStorage.setItem(KEY, pressed);
      else localStorage.removeItem(KEY);
    } catch {
      // The browser refuses its storage, and only what the page says by the mark is lost.
    }
    setMark(readMark());
  }, []);

  return { mark, keepMark };
}

function readMark(): Mark | undefined {
  try {
    const kept = localStorage.getItem(KEY);
    return kept === 'yes' || kept === 'left-off' ? kept : undefined;
  } catch {
    return undefined;
  }
}
