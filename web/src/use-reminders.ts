import { useCallback, useEffect, useRef, useState } from 'react';
import type { RemindersPlace } from './chat-address.ts';
import { useReadAtEachLook } from './loaded-chats.ts';
import type { Reminder, RemindersApi, RemindersList } from './reminders-types.ts';

const MILLISECONDS_BETWEEN_READS = 60_000;

export type RemindersRead = {
  list?: RemindersList; // stays when a later read fails
  listedAt?: RemindersPlace; // the place of the page when this list was asked for
  failedAt?: RemindersPlace; // the same of the last read that failed
  problem?: 'failed' | 'login-ended'; // of the last read
};

/**
 * All reminders, read as the app starts, at each look at it, at each step to an address of theirs,
 * and once a minute while it is in front elsewhere, since one can come due there. `place` is a new
 * object at each such step.
 */
export function useReminders(
  api: RemindersApi,
  place: RemindersPlace | undefined,
  onLoginEnded: () => void,
) {
  const [reminders, setReminders] = useState<RemindersRead>({});
  const newestRead = useRef(0);
  const readsUnderWay = useRef(0);
  const newestListed = useRef(0); // the read that the list is from
  const placeRef = useRef(place);
  // Kept apart from read, so that a new callback does not start a new read.
  const loginEndedRef = useRef(onLoginEnded);
  useEffect(() => {
    loginEndedRef.current = onLoginEnded;
  });

  const readAndTell = useCallback(
    async (tellLoginEnded?: () => void) => {
      newestRead.current += 1;
      const thisRead = newestRead.current;
      const askedAt = placeRef.current;
      readsUnderWay.current += 1;
      const answer = await api.readReminders();
      readsUnderWay.current -= 1;
      // The app is gone, or a later read has started and this answer may be older than its own.
      if (thisRead !== newestRead.current) return;

      if (answer.ok) {
        newestListed.current = thisRead;
        setReminders({ list: answer.value, listedAt: askedAt });
        return;
      }
      const isLoginEnded = answer.failure.kind === 'login-ended';
      if (isLoginEnded) tellLoginEnded?.();
      setReminders((before) => ({
        ...before,
        failedAt: askedAt,
        problem: isLoginEnded ? 'login-ended' : 'failed',
      }));
    },
    [api],
  );
  const read = useCallback(() => readAndTell(() => loginEndedRef.current()), [readAndTell]);

  useEffect(() => {
    void read();
    return () => {
      newestRead.current += 1;
    };
  }, [read]);

  useReadAtEachLook(read);

  // One can have been set in a chat since the last look. A start at their page has its own read.
  useEffect(() => {
    const hasArrived = place !== undefined && place !== placeRef.current;
    placeRef.current = place;
    if (hasArrived) void read();
  }, [place, read]);

  const isAtReminders = place !== undefined;
  useEffect(() => {
    if (isAtReminders) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible' || readsUnderWay.current > 0) return;
      // The owner has asked for nothing, so an ended login waits for the next look.
      void readAndTell();
    }, MILLISECONDS_BETWEEN_READS);
    return () => clearInterval(timer);
  }, [isAtReminders, readAndTell]);

  /** For a change that the server has stored, which shows also when no read brings it. */
  async function readAfterChange(changed: Reminder) {
    const firstWithChange = newestRead.current + 1;
    await read();
    if (newestListed.current >= firstWithChange) return;
    setReminders(({ list, ...others }) => ({ ...others, list: list && withChange(list, changed) }));
  }

  /** The notice goes while a try is under way, so that a second failure is told anew. */
  function retry() {
    setReminders((before) => ({ ...before, problem: undefined }));
    void read();
  }

  return { ...reminders, retry, readAgain: read, readAfterChange };
}

/** A new one stands last in its part until the next read. */
function withChange(list: RemindersList, changed: Reminder): RemindersList {
  const { reminders } = list;
  if (!reminders.some(({ id }) => id === changed.id)) {
    return { ...list, reminders: [...reminders, changed] };
  }
  return { ...list, reminders: reminders.map((one) => (one.id === changed.id ? changed : one)) };
}
