import { useCallback, useEffect, useState } from 'react';

// Says only what was pressed, since an address or a key of the device is no business of the storage.
const KEY = 'gengar.notifications-turned-on';
const DROPPED_KEY = 'gengar.notifications-dropped';

/** `yes` after Turn on, and `left-off` after Leave off. A press on Turn off leaves nothing. */
type Mark = 'yes' | 'left-off';

/**
 * Whether notifications were turned on in this browser and not turned off here since, and whether the
 * owner has then left them off. `isDropped` is whether the server has said since that it no longer has
 * this device. A browser that keeps nothing has no mark.
 */
export function useDeviceMark() {
  const [mark, setMark] = useState(readMark);
  const [isDropped, setIsDropped] = useState(readDropped);

  useEffect(() => {
    // The browser tells only of what other pages changed.
    function handleStorage() {
      setMark(readMark());
      setIsDropped(readDropped());
    }
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const keepMark = useCallback((pressed: Mark | undefined) => {
    keep(KEY, pressed);
    setMark(readMark());
  }, []);

  const keepDropped = useCallback((isNowDropped: boolean) => {
    keep(DROPPED_KEY, isNowDropped ? 'yes' : undefined);
    setIsDropped(readDropped());
  }, []);

  return { mark, keepMark, isDropped, keepDropped };
}

function keep(key: string, value: string | undefined) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // The browser refuses its storage, and only what the page says by it is lost.
  }
}

function readMark(): Mark | undefined {
  const kept = read(KEY);
  return kept === 'yes' || kept === 'left-off' ? kept : undefined;
}

function readDropped(): boolean {
  return read(DROPPED_KEY) === 'yes';
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
