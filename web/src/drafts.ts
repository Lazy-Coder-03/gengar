import { isChatId } from './chat-address.ts';
import type { Draft, Drafts } from './types.ts';

const MADE_CHAT = 'gengar.madeChat';

type MadeChat = { sendId: string; chatId: string };

/** Keeps the text not sent yet on the device, one for each chat and one for the new chat. */
export function createDrafts(): Drafts {
  // Drafts the storage refused, because it is full or turned off. They last as long as the page.
  const refused = new Map<string, Draft>();
  let refusedMadeChat: MadeChat | undefined;

  return {
    read(chatKey) {
      return refused.get(chatKey) ?? draftFrom(readStored(storageKey(chatKey)));
    },

    write(chatKey, draft) {
      try {
        localStorage.setItem(storageKey(chatKey), JSON.stringify(draft));
        refused.delete(chatKey);
      } catch {
        refused.set(chatKey, draft);
      }
    },

    clear(chatKey) {
      refused.delete(chatKey);
      try {
        localStorage.removeItem(storageKey(chatKey));
      } catch {
        // The browser refuses its storage altogether, so nothing was stored.
      }
    },

    follow(chatKey, { onChanged, onAllCleared }) {
      // The browser tells only of what other tabs changed.
      function handleStorage({ key, oldValue, newValue }: StorageEvent) {
        if (key === null) onAllCleared();
        if (key !== storageKey(chatKey)) return;
        const before = draftFrom(oldValue);
        // The same text was kept here only because its ids could not be stored.
        if (refused.get(chatKey)?.text === before.text) refused.delete(chatKey);
        onChanged(before, draftFrom(newValue));
      }
      window.addEventListener('storage', handleStorage);
      return () => window.removeEventListener('storage', handleStorage);
    },

    keepMadeChat(sendId, chatId) {
      const made: MadeChat = { sendId, chatId };
      try {
        localStorage.setItem(MADE_CHAT, JSON.stringify(made));
        refusedMadeChat = undefined;
      } catch {
        refusedMadeChat = made;
      }
    },

    madeChat(sendId) {
      const made = refusedMadeChat ?? fieldsFrom(readStored(MADE_CHAT));
      return made.sendId === sendId && isChatId(made.chatId) ? made.chatId : undefined;
    },
  };
}

function storageKey(chatKey: string) {
  return `gengar.draft.${chatKey}`;
}

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    // The browser refuses its storage altogether, so nothing was stored.
    return null;
  }
}

function draftFrom(stored: string | null): Draft {
  const { text, sendId, chatId } = fieldsFrom(stored);
  if (typeof text !== 'string') return { text: '' };

  const draft: Draft = { text };
  // The server refuses any other id each time, so the text could never be sent with it.
  if (isSendId(sendId)) draft.sendId = sendId;
  if (isChatId(chatId)) draft.chatId = chatId;
  return draft;
}

function fieldsFrom(stored: string | null): { [field in keyof Draft]?: unknown } {
  try {
    return JSON.parse(stored ?? '{}') ?? {};
  } catch {
    // Something else than this page wrote it.
    return {};
  }
}

function isSendId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(value);
}
