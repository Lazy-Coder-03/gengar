import { useCallback, useEffect, useState } from 'react';

// Says only that it is so, since an address or a key of the device is no business of the storage.
const KEY = 'gengar.notifications-turned-on';

/**
 * Whether notifications were turned on in this browser, and neither turned off nor left off here
 * since. A browser that keeps nothing says no.
 */
export function useTurnedOnHere() {
  const [isTurnedOn, setIsTurnedOn] = useState(readMark);

  useEffect(() => {
    // The browser tells only of what other pages changed.
    function handleStorage() {
      setIsTurnedOn(readMark());
    }
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const noteTurnedOn = useCallback((isOn: boolean) => {
    try {
      if (isOn) localStorage.setItem(KEY, 'yes');
      else localStorage.removeItem(KEY);
    } catch {
      // The browser refuses its storage, and only the line over the list is lost.
    }
    setIsTurnedOn(readMark());
  }, []);

  return { isTurnedOn, noteTurnedOn };
}

function readMark(): boolean {
  try {
    return localStorage.getItem(KEY) !== null;
  } catch {
    return false;
  }
}
