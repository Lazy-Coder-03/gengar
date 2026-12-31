import { useCallback, useEffect, useRef, useState } from 'react';
import { useReadAtEachLook } from './loaded-chats.ts';
import type { RemindersApi, RemindersList } from './reminders-types.ts';

export type RemindersRead = {
  list?: RemindersList; // stays when a later read fails
  problem?: 'failed' | 'login-ended'; // of the last read
};

/** All reminders, read as the app starts, at each look at it and at each arrival at their page. */
export function useReminders(api: RemindersApi, isAtReminders: boolean, onLoginEnded: () => void) {
  const [reminders, setReminders] = useState<RemindersRead>({});
  const newestRead = useRef(0);
  // Kept apart from read, so that a new callback does not start a new read.
  const loginEndedRef = useRef(onLoginEnded);
  useEffect(() => {
    loginEndedRef.current = onLoginEnded;
  });

  const read = useCallback(async () => {
    newestRead.current += 1;
    const thisRead = newestRead.current;
    const answer = await api.readReminders();
    // The app is gone, or a later read has started and this answer may be older than its own.
    if (thisRead !== newestRead.current) return;

    if (answer.ok) {
      setReminders({ list: answer.value });
      return;
    }
    const isLoginEnded = answer.failure.kind === 'login-ended';
    if (isLoginEnded) loginEndedRef.current();
    setReminders(({ list }) => ({ list, problem: isLoginEnded ? 'login-ended' : 'failed' }));
  }, [api]);

  useEffect(() => {
    void read();
    return () => {
      newestRead.current += 1;
    };
  }, [read]);

  useReadAtEachLook(read);

  // One can have been set in a chat since the last look. A start at their page has its own read.
  const wasAtReminders = useRef(isAtReminders);
  useEffect(() => {
    const hasArrived = isAtReminders && !wasAtReminders.current;
    wasAtReminders.current = isAtReminders;
    if (hasArrived) void read();
  }, [isAtReminders, read]);

  /** The notice goes while a try is under way, so that a second failure is told anew. */
  function retry() {
    setReminders(({ list }) => ({ list }));
    void read();
  }

  return { ...reminders, retry };
}
