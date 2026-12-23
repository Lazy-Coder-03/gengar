import { isChatId } from './chat-address.ts';
import type { Draft, Drafts } from './types.ts';

/** Keeps the text not sent yet on the device, one for each chat and one for the new chat. */
export function createDrafts(): Drafts {
  // Drafts the storage refused, because it is full or turned off. They last as long as the page.
  const refused = new Map<string, Draft>();

  return {
    read(chatKey) {
      return refused.get(chatKey) ?? readStored(storageKey(chatKey));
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
  };
}

function storageKey(chatKey: string) {
  return `gengar.draft.${chatKey}`;
}

function readStored(key: string): Draft {
  let stored: Record<keyof Draft, unknown> | null;
  try {
    stored = JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    // The storage is refused, or holds something that is not a draft.
    return { text: '' };
  }
  if (typeof stored?.text !== 'string') return { text: '' };

  const draft: Draft = { text: stored.text };
  // The server refuses any other id each time, so the text could never be sent with it.
  if (isSendId(stored.sendId)) draft.sendId = stored.sendId;
  if (isChatId(stored.chatId)) draft.chatId = stored.chatId;
  return draft;
}

function isSendId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(value);
}
