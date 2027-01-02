import { useEffect, useEffectEvent } from 'react';

let openTapped: ((address: string) => void) | undefined; // while the page can follow a tap
let waitingAddress: string | undefined; // of the last tap that nobody has followed yet

/**
 * From the start of the page on, since the worker finds it before its first drawing. The browser gives
 * such a message only once. A second call changes nothing.
 */
export function listenForTaps() {
  // A browser has none at an address that is not secure.
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', takeTap);
}

/**
 * Calls `onTap` with the address of the reminder, the loop or the run when the worker tells of a tap on
 * a notification.
 */
export function useTapOnNotification(onTap: (address: string) => void) {
  const tell = useEffectEvent(onTap);
  useEffect(() => {
    listenForTaps();
    const open = (address: string) => tell(address);
    openTapped = open;
    // Not within the drawing, which the step to the address draws anew.
    queueMicrotask(handOver);
    return () => {
      if (openTapped === open) openTapped = undefined;
    };
  }, []);
}

function takeTap({ data }: MessageEvent) {
  waitingAddress = tappedAddress(data) ?? waitingAddress;
  handOver();
}

function handOver() {
  if (!openTapped || waitingAddress === undefined) return;
  const address = waitingAddress;
  waitingAddress = undefined;
  openTapped(address);
}

/** A worker from another version of the page can send something else. */
function tappedAddress(data: unknown): string | undefined {
  const message = data as { type?: unknown; address?: unknown } | null | undefined;
  if (message?.type !== 'open-reminders') return undefined;
  return typeof message.address === 'string' ? message.address : undefined;
}
