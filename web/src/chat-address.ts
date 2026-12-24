import { useEffect, useEffectEvent, useState } from 'react';

const LAST_CHAT = 'gengar.lastChat';

/** Ids go into request paths, so one kept on the device or read from the address is checked first. */
export function isChatId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9]{1,18}$/.test(value);
}

/** One id for one chat, as the server reads it: 001 is chat 1, whose text and row go by 1. */
function plainChatId(value: unknown): string | undefined {
  return isChatId(value) ? BigInt(value).toString() : undefined;
}

/**
 * The chat the page's address names. Without one the page shows the new chat. `onBackOrForward` is
 * called while the chat that is left still stands.
 */
export function useChatAddress(onBackOrForward?: () => void) {
  const [chatId, setChatId] = useState(chatAtPageLoad);
  const tellOfBackOrForward = useEffectEvent(() => onBackOrForward?.());

  useEffect(() => {
    // The page has one listener for both. A browser lets React draw between two, and drawing puts a
    // new listener in the place of the second, which is then never called.
    function followAddress() {
      tellOfBackOrForward();
      setChatId(chatFromAddress());
    }
    window.addEventListener('popstate', followAddress);
    return () => window.removeEventListener('popstate', followAddress);
  }, []);

  // The new chat forgets the last one however it was reached, so that a reload there stays there.
  useEffect(() => {
    if (chatId === undefined) forgetLastChat();
    else rememberLastChat(chatId);
  }, [chatId]);

  function openChat(id: string) {
    if (chatFromAddress() === id) return;
    history.pushState(null, '', chatAddress(id));
    setChatId(id);
  }

  function openNewChat() {
    if (location.pathname === '/') return;
    history.pushState(null, '', '/');
    setChatId(undefined);
  }

  function replaceWithChat(id: string) {
    history.replaceState(null, '', chatAddress(id));
    setChatId(id);
  }

  function replaceWithNewChat() {
    history.replaceState(null, '', '/');
    setChatId(undefined);
  }

  const replacing = { replaceWithChat, replaceWithNewChat };
  return { chatId, openChat, openNewChat, ...replacing, forgetLastChat };
}

/** The bare address leads to the chat last open. A second call finds that chat's address there. */
function chatAtPageLoad(): string | undefined {
  const lastChat = readLastChat();
  if (location.pathname !== '/' || lastChat === undefined) return chatFromAddress();
  history.replaceState(null, '', chatAddress(lastChat));
  return lastChat;
}

function chatFromAddress(): string | undefined {
  const [, id] = location.pathname.match(/^\/chats\/([^/]*)$/) ?? [];
  return plainChatId(id);
}

function chatAddress(chatId: string) {
  return `/chats/${chatId}`;
}

function readLastChat(): string | undefined {
  try {
    return plainChatId(localStorage.getItem(LAST_CHAT));
  } catch {
    // The browser refuses its storage, so no chat was kept.
    return undefined;
  }
}

function rememberLastChat(chatId: string) {
  try {
    localStorage.setItem(LAST_CHAT, chatId);
  } catch {
    // The storage is full or refused. The page then starts at the new chat, or at an earlier one.
  }
}

function forgetLastChat() {
  try {
    localStorage.removeItem(LAST_CHAT);
  } catch {
    // The browser refuses its storage, so no chat was kept.
  }
}
