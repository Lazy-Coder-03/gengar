import { isChatId } from './chat-address.ts';
import type { Draft, Drafts, TriedText } from './types.ts';

const FIRST_SENDS = 'gengar.firstSends';
const MOST_FIRST_SENDS = 20;

// A random value beside the drafts. Once the whole storage was emptied, it is missing or another.
const STORAGE_MARK = 'gengar.storage';

// A message tried in a chat made for it. Its text is dropped once it is known to have arrived.
type FirstSend = { sendId: string; chatId: string; text?: string };

/** Keeps the text not sent yet on the device, one for each chat and one for the new chat. */
export function createDrafts(): Drafts {
  // Drafts the storage refused, because it is full or turned off. They last as long as the page.
  const refused = new Map<string, Draft>();
  let refusedFirstSends: FirstSend[] | undefined;
  // The mark when this tab last wrote a draft, found one or was told of one.
  let knownMark: string | null = null;

  function readFirstSends() {
    return refusedFirstSends ?? firstSendsFrom(readStored(FIRST_SENDS));
  }

  function writeFirstSends(sends: FirstSend[]) {
    try {
      localStorage.setItem(FIRST_SENDS, JSON.stringify(sends));
      refusedFirstSends = undefined;
    } catch {
      refusedFirstSends = sends;
    }
  }

  return {
    read(chatKey) {
      const stored = readStored(storageKey(chatKey));
      // A draft that is gone may have gone with the mark this tab knows.
      if (stored !== null) knownMark = readStored(STORAGE_MARK);
      return refused.get(chatKey) ?? draftFrom(stored);
    },

    write(chatKey, draft) {
      try {
        knownMark = readStored(STORAGE_MARK) ?? `${Math.random()}`;
        localStorage.setItem(STORAGE_MARK, knownMark);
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
        knownMark = readStored(STORAGE_MARK);
        const before = draftFrom(oldValue);
        // The same text was kept here only because its ids could not be stored.
        if (refused.get(chatKey)?.text === before.text) refused.delete(chatKey);
        onChanged(before, draftFrom(newValue));
      }
      window.addEventListener('storage', handleStorage);
      return () => window.removeEventListener('storage', handleStorage);
    },

    keepMadeChat(chatId, { text, sendId }) {
      const others = readFirstSends().filter((send) => send.sendId !== sendId);
      writeFirstSends([...others, { sendId, chatId, text }].slice(-MOST_FIRST_SENDS));
    },

    madeChat(sendId) {
      return readFirstSends().find((send) => send.sendId === sendId)?.chatId;
    },

    textsTriedIn(chatId) {
      const texts: TriedText[] = [];
      for (const send of readFirstSends()) {
        if (send.chatId !== chatId || send.text === undefined) continue;
        texts.push({ text: send.text, sendId: send.sendId });
      }
      return texts;
    },

    forgetTriedText(sendId) {
      const sends = readFirstSends();
      const settled = sends.find((send) => send.sendId === sendId);
      if (settled?.text === undefined) return;
      delete settled.text;
      writeFirstSends(sends);
    },

    forgetMadeChat(chatId) {
      writeFirstSends(readFirstSends().filter((send) => send.chatId !== chatId));
    },

    isStorageLost() {
      const mark = readStored(STORAGE_MARK);
      return mark === null || mark !== knownMark;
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
  const { text, sendId, chatId } = (parsed(stored) ?? {}) as Record<string, unknown>;
  if (typeof text !== 'string') return { text: '' };

  const draft: Draft = { text };
  // The server refuses any other id each time, so the text could never be sent with it.
  if (isSendId(sendId)) draft.sendId = sendId;
  if (isChatId(chatId)) draft.chatId = chatId;
  return draft;
}

function firstSendsFrom(stored: string | null): FirstSend[] {
  const sends = parsed(stored);
  if (!Array.isArray(sends)) return [];
  const usable: FirstSend[] = [];
  for (const send of sends) {
    if (!isSendId(send?.sendId) || !isChatId(send.chatId)) continue;
    const { sendId, chatId, text } = send;
    usable.push(typeof text === 'string' ? { sendId, chatId, text } : { sendId, chatId });
  }
  return usable;
}

function parsed(stored: string | null): unknown {
  try {
    return JSON.parse(stored ?? 'null');
  } catch {
    // Something else than this page wrote it.
    return null;
  }
}

function isSendId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(value);
}
