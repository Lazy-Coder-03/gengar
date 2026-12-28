import { isChatId } from './chat-address.ts';
import { knownChoice } from './model-choice.ts';
import type { Choice, Draft, DraftPart, Drafts, TriedText } from './types.ts';

const FIRST_SENDS = 'gengar.firstSends';
const MOST_FIRST_SENDS = 20;

// A random value beside the drafts. Once the whole storage was emptied, it is missing or another.
const STORAGE_MARK = 'gengar.storage';

// A message tried in a chat made for it. Its text is dropped once it is known to have arrived.
type FirstSend = { sendId: string; chatId: string; text?: string; choice?: Choice };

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

    keepMadeChat(chatId, { text, sendId, choice }) {
      const others = readFirstSends().filter((send) => send.sendId !== sendId);
      writeFirstSends([...others, { sendId, chatId, text, choice }].slice(-MOST_FIRST_SENDS));
    },

    madeChat(sendId) {
      return readFirstSends().find((send) => send.sendId === sendId)?.chatId;
    },

    textsTriedIn(chatId) {
      const texts: TriedText[] = [];
      for (const send of readFirstSends()) {
        if (send.chatId !== chatId || send.text === undefined) continue;
        texts.push({ text: send.text, sendId: send.sendId, choice: send.choice });
      }
      return texts;
    },

    forgetTriedText(sendId) {
      const sends = readFirstSends();
      const settled = sends.find((send) => send.sendId === sendId);
      if (settled?.text === undefined) return;
      delete settled.text;
      delete settled.choice;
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

/** Puts one text below the other. A text that both hold stands there once. */
export function joinDrafts(above: Draft, below: Draft): DraftPart {
  let joined: DraftPart[] = [];
  for (const part of [...partsToJoin(above), ...partsToJoin(below)]) {
    if (joined.some((other) => holdsPart(other, part))) continue;
    joined = joined.filter((other) => !holdsPart(part, other));
    joined.push(part);
  }
  return draftOfParts(joined);
}

/** Takes out what has arrived. The draft itself comes back when nothing of it has. */
export function withoutArrived(draft: Draft, arrivedSendIds: Set<string | null>): Draft {
  if (draft.sendId !== undefined && arrivedSendIds.has(draft.sendId)) return { text: '' };
  const parts = draft.parts ?? [];
  const left = parts.map((part) => withoutArrived(part, arrivedSendIds));
  if (left.every((part, index) => part === parts[index])) return draft;

  const rest = draftOfParts(left.filter(({ text }) => text !== '').flatMap(partsToJoin));
  if (rest.text === '' || draft.chatId === undefined) return rest;
  return { ...rest, chatId: draft.chatId };
}

/** For a message that was refused. The draft may be the message itself, or hold it as a part. */
export function withoutChoice(draft: Draft, sendId: string): Draft {
  if (draft.sendId === sendId) return { ...draft, choice: undefined };
  if (!draft.parts) return draft;
  return { ...draft, parts: draft.parts.map((part) => withoutChoice(part, sendId)) };
}

/** A joined text that was tried is a message of its own, so it stays one part. */
function partsToJoin({ text, sendId, choice, parts }: Draft): DraftPart[] {
  if (sendId === undefined && parts) return parts;
  return [{ text, sendId, choice, parts }];
}

function draftOfParts(parts: DraftPart[]): DraftPart {
  const [first, ...others] = parts;
  if (!first) return { text: '' };
  if (others.length === 0) return first;
  return { text: textOf(parts), parts };
}

function textOf(parts: DraftPart[]) {
  return parts.map(({ text }) => text).join('\n');
}

function holdsPart(part: DraftPart, other: DraftPart) {
  // Of the same words, the ones that were tried are kept, because their id may have arrived.
  if (part.text === other.text) return part.sendId !== undefined || other.sendId === undefined;
  return `\n${part.text}\n`.includes(`\n${other.text}\n`);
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
  const value = parsed(stored);
  const draft: Draft | undefined = draftPartFrom(value);
  if (!draft) return { text: '' };

  const { chatId } = value as Record<string, unknown>;
  if (isChatId(chatId)) draft.chatId = chatId;
  return draft;
}

function draftPartFrom(value: unknown): DraftPart | undefined {
  const { text, sendId, choice, parts } = (value ?? {}) as Record<string, unknown>;
  if (typeof text !== 'string') return undefined;

  const draft: DraftPart = { text };
  // The server refuses any other id each time, so the text could never be sent with it.
  if (isSendId(sendId)) {
    draft.sendId = sendId;
    draft.choice = choiceFrom(choice);
  }
  const usable = Array.isArray(parts) ? parts.map(draftPartFrom).filter((part) => !!part) : [];
  // One part is no joined text, and other parts say nothing about this text.
  if (usable.length > 1 && textOf(usable) === text) draft.parts = usable;
  return draft;
}

function choiceFrom(value: unknown): Choice | undefined {
  const { model, effort } = (value ?? {}) as Record<string, unknown>;
  return knownChoice(model, effort);
}

function firstSendsFrom(stored: string | null): FirstSend[] {
  const sends = parsed(stored);
  if (!Array.isArray(sends)) return [];
  const usable: FirstSend[] = [];
  for (const send of sends) {
    if (!isSendId(send?.sendId) || !isChatId(send.chatId)) continue;
    const { sendId, chatId, text } = send;
    const choice = choiceFrom(send.choice);
    usable.push(typeof text === 'string' ? { sendId, chatId, text, choice } : { sendId, chatId });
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
