import { useCallback, useEffect, useRef, useState } from 'react';
import { ownName } from './chat-name.ts';
import type { Api, ChatSummary } from './types.ts';

type LoadedChats = {
  status: 'loading' | 'loaded' | 'failed';
  chats: ChatSummary[]; // without the archived ones
  archivedChats: ChatSummary[];
  refreshFailed: boolean;
};

export function useLoadedChats(api: Api, onLoginEnded: () => void) {
  const [list, setList] = useState<LoadedChats>({
    status: 'loading',
    chats: [],
    archivedChats: [],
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
      // A chat without a title or first words has nothing to be listed by.
      const listed = answer.value.filter((chat) => ownName(chat) !== undefined);
      const chats = listed.filter((chat) => chat.archivedAt === null);
      const archivedChats = listed.filter((chat) => chat.archivedAt !== null);
      setList({ status: 'loaded', chats, archivedChats, refreshFailed: false });
      return;
    }
    if (answer.failure.kind === 'login-ended') loginEndedRef.current();
    setList((before) => {
      if (before.status === 'loaded') return { ...before, refreshFailed: true };
      return { ...before, status: 'failed' };
    });
  }, [api]);

  useEffect(() => {
    reload();
  }, [reload]);

  // Another tab may have changed the chats while this one was not looked at.
  useEffect(() => {
    function handleVisibility() {
      if (document.visibilityState === 'visible') reload();
    }
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', reload);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', reload);
    };
  }, [reload]);

  return { ...list, reload };
}
