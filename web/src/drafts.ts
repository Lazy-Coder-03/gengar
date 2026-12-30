import { isChatId } from './chat-address.ts';
import { knownChoice } from './model-choice.ts';
import type { Choice, Draft, DraftPart, Drafts, SentFile, TriedText } from './types.ts';

const FIRST_SENDS = 'gengar.firstSends';
const MOST_FIRST_SENDS = 20;

// A random value beside the drafts. Once the whole storage was emptied, it is missing or another.
const STORAGE_MARK = 'gengar.storage';

// A message tried in a chat made for it. Its text and files are dropped once it is known to have
// arrived.
type FirstSend = {
  sendId: string;
  chatId: string;
  text?: string;
  choice?: Choice;
  files?: SentFile[];
};

/** Keeps the drafts on the device, one for each chat and one for the new chat. */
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
        const kept = refused.get(chatKey);
        // The same message was kept here only because its ids could not be stored.
        if (kept && sameMessage(kept, before)) refused.delete(chatKey);
        onChanged(before, draftFrom(newValue));
      }
      window.addEventListener('storage', handleStorage);
      return () => window.removeEventListener('storage', handleStorage);
    },

    keepMadeChat(chatId, { text, sendId, choice, files }) {
      const others = readFirstSends().filter((send) => send.sendId !== sendId);
      const send = { sendId, chatId, text, choice, files };
      writeFirstSends([...others, send].slice(-MOST_FIRST_SENDS));
    },

    madeChat(sendId) {
      return readFirstSends().find((send) => send.sendId === sendId)?.chatId;
    },

    textsTriedIn(chatId) {
      const texts: TriedText[] = [];
      for (const send of readFirstSends()) {
        const { text, sendId, choice, files } = send;
        if (send.chatId !== chatId || text === undefined) continue;
        texts.push({ text, sendId, choice, files });
      }
      return texts;
    },

    forgetTriedText(sendId) {
      const sends = readFirstSends();
      const settled = sends.find((send) => send.sendId === sendId);
      if (settled?.text === undefined) return;
      delete settled.text;
      delete settled.choice;
      delete settled.files;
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

/** Two messages are the same when their words and their files are, in whatever order. */
export function sameMessage(a: DraftPart, b: DraftPart): boolean {
  return messageKey(a) === messageKey(b);
}

export function messageKey(part: DraftPart): string {
  const fileIds = new Set(filesOf(part).map(({ id }) => id));
  return JSON.stringify([part.text, ...[...fileIds].sort()]);
}

/**
 * Adds a file below the others. A message that was tried may still arrive, so it stays whole as a
 * part and the file is a part of its own.
 */
export function withFile(draft: Draft, file: SentFile): Draft {
  if (holdsFile(draft, file.id)) return draft;
  if (draft.sendId === undefined && !draft.parts) {
    return { ...draft, files: [...filesOf(draft), file] };
  }
  const parts = [...partsToJoin(draft), { text: '', files: [file] }];
  return { ...draftOfParts(parts), chatId: draft.chatId };
}

/** What held the file is another message without it. A part that never held it stays as it was. */
export function withoutFile(draft: Draft, fileId: string): Draft {
  if (!holdsFile(draft, fileId)) return draft;
  const { text, parts, chatId, putBackFrom } = draft;
  if (!parts) {
    const files = filesOf(draft).filter(({ id }) => id !== fileId);
    return { text, files: filesOnce(files), chatId, putBackFrom };
  }
  const left = parts.map((part) => withoutFile(part, fileId));
  return { ...draftOfParts(partsLeft(left)), chatId };
}

/** Puts a file that was uploaded again in its old place. The message stays the tried one. */
export function withFileAgain(draft: Draft, oldFileId: string, file: SentFile): Draft {
  return {
    ...draft,
    files: draft.files?.map((old) => (old.id === oldFileId ? file : old)),
    parts: draft.parts?.map((part) => withFileAgain(part, oldFileId, file)),
  };
}

/** Puts one draft below the other. What both hold stands there once. */
export function joinDrafts(above: Draft, below: Draft): DraftPart {
  let joined: DraftPart[] = [];
  for (const part of [...partsToJoin(above), ...partsToJoin(below)]) {
    if (joined.some((other) => holdsPart(other, part))) continue;
    joined = joined.filter((other) => !holdsPart(part, other));
    joined.push(part);
  }
  return draftOfParts(joined);
}

/** Takes out what has arrived, files too. The draft itself comes back when nothing of it has. */
export function withoutArrived(draft: Draft, arrivedSendIds: Set<string | null>): Draft {
  if (draft.sendId !== undefined && arrivedSendIds.has(draft.sendId)) return { text: '' };
  const parts = draft.parts ?? [];
  const left = parts.map((part) => withoutArrived(part, arrivedSendIds));
  if (left.every((part, index) => part === parts[index])) return draft;

  let rest: Draft = draftOfParts(partsLeft(left));
  // A file belongs to one message only, so another part could never be sent with it.
  for (const { id } of arrivedFiles(draft, arrivedSendIds)) rest = withoutFile(rest, id);
  if (isEmptyPart(rest) || draft.chatId === undefined) return rest;
  return { ...rest, chatId: draft.chatId };
}

function arrivedFiles(part: DraftPart, arrivedSendIds: Set<string | null>): SentFile[] {
  if (part.sendId !== undefined && arrivedSendIds.has(part.sendId)) return filesOf(part);
  return (part.parts ?? []).flatMap((inner) => arrivedFiles(inner, arrivedSendIds));
}

/** For a message that was refused. The draft may be the message itself, or hold it as a part. */
export function withoutChoice(draft: Draft, sendId: string): Draft {
  if (draft.sendId === sendId) return { ...draft, choice: undefined };
  if (!draft.parts) return draft;
  return { ...draft, parts: draft.parts.map((part) => withoutChoice(part, sendId)) };
}

/** A joined draft that was tried is a message of its own, so it stays one part. */
function partsToJoin({ text, sendId, choice, files, parts, putBackFrom }: Draft): DraftPart[] {
  if (sendId === undefined && parts) return parts;
  return [{ text, sendId, choice, files, parts, putBackFrom }];
}

function partsLeft(parts: DraftPart[]) {
  return parts.filter((part) => !isEmptyPart(part)).flatMap(partsToJoin);
}

function isEmptyPart(part: DraftPart) {
  return part.text === '' && filesOf(part).length === 0;
}

function draftOfParts(parts: DraftPart[]): DraftPart {
  const [first, ...others] = parts;
  if (!first) return { text: '' };
  if (others.length === 0) return first;
  return { text: textOf(parts), files: filesOnce(parts.flatMap(filesOf)), parts };
}

/** A part of files alone adds no line. */
function textOf(parts: DraftPart[]) {
  const texts = parts.map(({ text }) => text);
  return texts.filter((text) => text !== '').join('\n');
}

function filesOf(part: DraftPart): SentFile[] {
  return part.files ?? [];
}

function holdsFile(part: DraftPart, fileId: string) {
  return filesOf(part).some(({ id }) => id === fileId);
}

/** Each file at its first place, and nothing for no files. */
function filesOnce(files: SentFile[]): SentFile[] | undefined {
  const once = files.filter(({ id }, index) => files.findIndex((file) => file.id === id) === index);
  return once.length > 0 ? once : undefined;
}

function holdsPart(part: DraftPart, other: DraftPart) {
  if (!filesOf(other).every(({ id }) => holdsFile(part, id))) return false;
  // Of the same words, the ones that were tried are kept, because their id may have arrived. So are
  // files alone that were tried: they add no words.
  if (other.text === '' || part.text === other.text) {
    return part.sendId !== undefined || other.sendId === undefined;
  }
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

  const { chatId, notSentUntold } = value as Record<string, unknown>;
  if (isChatId(chatId)) draft.chatId = chatId;
  if (notSentUntold === true) draft.notSentUntold = true;
  return draft;
}

function draftPartFrom(value: unknown): DraftPart | undefined {
  const stored = (value ?? {}) as Record<string, unknown>;
  const { text, sendId, choice, files, parts, putBackFrom } = stored;
  if (typeof text !== 'string') return undefined;

  const draft: DraftPart = { text, files: filesFrom(files) };
  // The server refuses any other id each time, so the text could never be sent with it.
  if (isSendId(sendId)) {
    draft.sendId = sendId;
    draft.choice = choiceFrom(choice);
  }
  if (isSendId(putBackFrom)) draft.putBackFrom = putBackFrom;
  const usable = Array.isArray(parts) ? parts.map(draftPartFrom).filter((part) => !!part) : [];
  // One part is no joined draft, and other parts say nothing about this one.
  if (usable.length > 1 && sameMessage(draftOfParts(usable), draft)) draft.parts = usable;
  return draft;
}

function choiceFrom(value: unknown): Choice | undefined {
  const { model, effort } = (value ?? {}) as Record<string, unknown>;
  return knownChoice(model, effort);
}

function filesFrom(value: unknown): SentFile[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const usable: SentFile[] = [];
  for (const file of value) {
    if (!isSentFile(file)) continue;
    const { id, name, mediaType, sizeBytes } = file;
    usable.push({ id, name, mediaType, sizeBytes });
  }
  return filesOnce(usable);
}

/** The server refuses a message with any other id or name each time. */
function isSentFile(value: unknown): value is SentFile {
  const { id, name, mediaType, sizeBytes } = (value ?? {}) as Record<string, unknown>;
  if (typeof id !== 'string' || !/^[0-9]{1,18}$/.test(id)) return false;
  if (typeof name !== 'string' || !isFileName(name)) return false;
  return typeof mediaType === 'string' && Number.isFinite(sizeBytes);
}

export function isFileName(name: string) {
  const characters = [...name];
  if (characters.length === 0 || characters.length > 255) return false;
  return characters.every((character) => character > '\u001f' && character !== '\u007f');
}

function firstSendsFrom(stored: string | null): FirstSend[] {
  const sends = parsed(stored);
  if (!Array.isArray(sends)) return [];
  const usable: FirstSend[] = [];
  for (const send of sends) {
    if (!isSendId(send?.sendId) || !isChatId(send.chatId)) continue;
    const { sendId, chatId, text } = send;
    const choice = choiceFrom(send.choice);
    const files = filesFrom(send.files);
    const isKept = typeof text === 'string';
    usable.push(isKept ? { sendId, chatId, text, choice, files } : { sendId, chatId });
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
