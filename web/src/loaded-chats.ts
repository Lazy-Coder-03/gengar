import { useCallback, useEffect, useRef, useState } from 'react';
import type { Api, ChatSummary } from './types.ts';

type LoadedChats = {
  status: 'loading' | 'loaded' | 'failed';
  chats: ChatSummary[];
  refreshFailed: boolean;
};

export function useLoadedChats(api: Api, onLoginEnded: () => void) {
  const [list, setList] = useState<LoadedChats>({
    status: 'loading',
    chats: [],
    refreshFailed: false,
  });
  const newestLoad = useRef(0);
  // Kept apart from reload, so that a new callback does not start a new load.
  const loginEndedRef = useRef(onLoginEnded);
  useEffect(() => {
    loginEndedRef.current = onLoginEnded;
  });

  const reload = useCallback(async () => {
    newestLoad.current += 1;
    const load = newestLoad.current;
    // The failure line goes while a try is under way, so that a second failure is told anew.
    setList((before) => {
      const status = before.status === 'failed' ? 'loading' : before.status;
      return { ...before, status, refreshFailed: false };
    });

    const answer = await api.listChats();
    // A later load has started, so this answer may be older than what is shown.
    if (load !== newestLoad.current) return;

    if (answer.ok) {
      // A chat without a message has nothing to be listed by.
      const chats = answer.value.filter((chat) => chat.firstWords !== '');
      setList({ status: 'loaded', chats, refreshFailed: false });
      return;
    }
    // The page reloads for a new login, so no failure is shown.
    if (answer.failure.kind === 'login-ended') {
      loginEndedRef.current();
      return;
    }
    setList((before) => {
      if (before.status === 'loaded') return { ...before, refreshFailed: true };
      return { ...before, status: 'failed' };
    });
  }, [api]);

  useEffect(() => {
    reload();
  }, [reload]);

  return { ...list, reload };
}
