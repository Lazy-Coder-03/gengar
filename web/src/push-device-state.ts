import { useCallback, useEffect, useRef } from 'react';
import { useReadAtEachLook } from './loaded-chats.ts';
import type { PushApi } from './push-api.ts';
import { keepPushDevice } from './push-device.ts';

/** Sends this device to the server again as the app starts and at each look. */
export function usePush(api: PushApi) {
  // A look can end a subscription and make a new one, so they go one after the other.
  const lastInTurn = useRef<Promise<unknown>>(Promise.resolve());
  const isLookWaiting = useRef(false);

  const look = useCallback(() => {
    // One that has not begun yet sees all that this one would.
    if (isLookWaiting.current) return;
    isLookWaiting.current = true;
    lastInTurn.current = lastInTurn.current.then(() => {
      isLookWaiting.current = false;
      return keepPushDevice(api);
    });
  }, [api]);

  useEffect(look, [look]);
  useReadAtEachLook(look);
}
