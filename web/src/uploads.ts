import { isFileName, withFile, withFileAgain, withoutFile } from './drafts.ts';
import { cleanName } from './file-words.ts';
import { type Prepared, preparedFile } from './picture.ts';
import type { Api, ChosenFile, Drafts, Failure, SentFile } from './types.ts';

const NEW_CHAT = 'new';
// One entry for each file, so no tab writes over another's. The file's key follows.
const STORED_NAME = 'gengar.filesNotThere.';
const NO_SUCH_FILE = 'This file does not exist'; // the server's own sentence

const NO_ANSWER = 'No answer from the server.';
const DID_NOT_ARRIVE = 'Did not arrive. Choose it again.';
const NO_LONGER_THERE = 'No longer on the server. Choose it again.';
const UNREADABLE = 'This file cannot be read.';

type UploadsOptions = {
  api: Pick<Api, 'uploadFile' | 'readFile'>;
  drafts: Pick<Drafts, 'read' | 'write'>;
  prepare?: (file: File) => Promise<Prepared>;
  onLoginEnded(): void;
};

// The chat key is a chat id, or 'new'.
export type Uploads = {
  /** The files not there yet, in the order chosen. The same array until one of them changes. */
  rows(chatKey: string): ChosenFile[];
  /** Takes the first `room` files. */
  add(chatKey: string, files: File[], room: number): { added: number; notAdded: number };
  /** Uploads files the server had before. With `replaces` each takes its old place in the draft. */
  addAgain(chatKey: string, files: SentFile[], replaces: boolean): void;
  remove(chatKey: string, key: string): void;
  tryAgain(chatKey: string, key: string): void;
  /** Drops the bytes of a file that left the message box. Its drawing stays for the sent message. */
  forget(fileId: string): void;
  /** Reads which files another page has not got there, or had not when it was closed. */
  look(chatKey: string): void;
  follow(chatKey: string, listener: () => void): () => void; // returns the function that lets go
  moveNewTo(chatId: string): void;
  endFor(chatId: string): void;
  drawingOf(fileId: string): HTMLCanvasElement | undefined;
  /**
   * The key of a file that is there: the one its row had, else its id. The row of a file that is
   * uploaded again to replace it has the same key.
   */
  keyOf(fileId: string): string;
};

// A file not there yet.
type Upload = {
  chatKey: string;
  row: ChosenFile;
  chosen?: File; // until it is prepared
  sentBeforeId?: string; // of the file that is uploaded again
  replacedId?: string; // the same, when its place in the draft is taken
  bytes?: Blob; // what goes up, once it is known
  end?(): void; // while it is on its way
  isNameStored?: boolean;
  isFromAnotherPage?: boolean; // only its name is known
};

// What is kept of a file that is there, for as long as it stands in a message box.
type HeldFile = { chatKey: string; key: string; bytes: Blob };

type StoredName = { chatKey: string; key: string; name: string; chosenAt: number };

/** Uploads the chosen files of every chat, one at a time, for as long as the page is open. */
export function createUploads({
  api,
  drafts,
  prepare = preparedFile,
  onLoginEnded,
}: UploadsOptions): Uploads {
  let uploads: Upload[] = storedNames().map(fromAnotherPage);
  let queue: Upload[] = [];
  let isWorking = false;
  let lastChosenAt = 0;
  const heldFiles = new Map<string, HeldFile>(); // by file id
  const drawings = new Map<string, HTMLCanvasElement>(); // by file id
  const rowsGiven = new Map<string, ChosenFile[]>(); // by chat key, until a row changes
  const followers = new Map<string, Set<() => void>>(); // by chat key

  function tell(chatKey: string) {
    rowsGiven.delete(chatKey);
    for (const listener of [...(followers.get(chatKey) ?? [])]) listener();
  }

  function change(upload: Upload, changes: Partial<ChosenFile>) {
    // What was begun for it may end after it was removed.
    if (isDropped(upload)) return;
    upload.row = { ...upload.row, ...changes };
    tell(upload.chatKey);
  }

  function fail(upload: Upload, sentence: string, canTryAgain = false) {
    change(upload, { state: 'failed', percent: undefined, sentence, canTryAgain, isNews: true });
  }

  function find(chatKey: string, key: string) {
    return uploads.find((upload) => upload.chatKey === chatKey && upload.row.key === key);
  }

  function isDropped(upload: Upload) {
    return !uploads.includes(upload);
  }

  function drop(upload: Upload) {
    uploads = uploads.filter((other) => other !== upload);
    queue = queue.filter((other) => other !== upload);
    dropStoredName(upload.row.key);
    if (upload.replacedId !== undefined) heldFiles.delete(upload.replacedId);
    upload.end?.();
  }

  /** Its row, or its whole chat, may have been removed in another tab, which shares the draft. */
  function dropIfRemovedElsewhere(upload: Upload) {
    if (isDropped(upload) || !isRemovedElsewhere(upload)) return;
    drop(upload);
    tell(upload.chatKey);
  }

  function isRemovedElsewhere({ chatKey, row, replacedId, isNameStored }: Upload) {
    if (replacedId !== undefined) return !isInDraft(chatKey, replacedId);
    return isNameStored && !storedNames().some(({ key }) => key === row.key);
  }

  function isInDraft(chatKey: string, fileId: string) {
    return drafts.read(chatKey).files?.some(({ id }) => id === fileId) ?? false;
  }

  function start(chatKey: string, added: Upload[]) {
    if (added.length === 0) return;
    for (const each of added) {
      // A file that replaces another is not lost with the page: the draft still names the old one.
      if (each.replacedId !== undefined) continue;
      // Files chosen in the same moment keep their order too.
      lastChosenAt = Math.max(Date.now(), lastChosenAt + 1);
      const { key, name } = each.row;
      each.isNameStored = storeName({ chatKey, key, name, chosenAt: lastChosenAt });
    }
    uploads = [...uploads, ...added];
    queue = [...queue, ...added];
    tell(chatKey);
    workThroughQueue();
  }

  /** One file after another, so a phone never holds two large photos in memory. */
  async function workThroughQueue() {
    if (isWorking) return;
    isWorking = true;
    for (let next = queue.shift(); next; next = queue.shift()) {
      try {
        await upload(next);
      } catch {
        // Every known failure has its row by now. Any other must not hold back the files that wait.
        fail(next, UNREADABLE);
      }
    }
    isWorking = false;
  }

  async function upload(next: Upload) {
    next.bytes ??= await bytesFor(next);
    dropIfRemovedElsewhere(next);
    if (!next.bytes || isDropped(next)) return;

    change(next, { state: 'on-its-way' });
    const { answer, end } = api.uploadFile(next.bytes, (percent) => {
      if (percent < 100) change(next, { percent });
      else change(next, { state: 'being-checked', percent: undefined });
    });
    next.end = end;
    const result = await answer;
    next.end = undefined;
    dropIfRemovedElsewhere(next);
    if (!result.ok) handleFailure(next, result.failure);
    else if (!isDropped(next)) arrive(next, next.bytes, { ...result.value, name: next.row.name });
  }

  /** Nothing when there are none to upload, which the row then says. */
  async function bytesFor(next: Upload): Promise<Blob | undefined> {
    if (next.sentBeforeId !== undefined) return bytesSentBefore(next, next.sentBeforeId);
    if (!next.chosen) return undefined;
    const prepared = await prepare(next.chosen);
    if (!prepared.ok) {
      fail(next, prepared.sentence);
      return undefined;
    }
    next.chosen = undefined;
    change(next, { name: prepared.name, drawing: prepared.drawing });
    return prepared.bytes;
  }

  /** As they were sent. Drawing a photo once more would only make it worse. */
  async function bytesSentBefore(next: Upload, fileId: string): Promise<Blob | undefined> {
    const held = heldFiles.get(fileId);
    if (held) return held.bytes;
    const answer = await api.readFile(fileId);
    if (answer.ok) return answer.value;
    if (isFileGone(answer.failure)) fail(next, NO_LONGER_THERE);
    else handleFailure(next, answer.failure);
    return undefined;
  }

  function handleFailure(failed: Upload, failure: Failure) {
    if (failure.kind === 'no-connection') {
      fail(failed, NO_ANSWER, true);
      return;
    }
    if (failure.kind === 'refused') {
      fail(failed, `${failure.sentence}.`, failure.status >= 500);
      return;
    }
    // The files that wait would only meet the same end.
    const stopped = [failed, ...queue];
    queue = [];
    for (const each of stopped) fail(each, DID_NOT_ARRIVE);
    onLoginEnded();
  }

  function arrive(arrived: Upload, bytes: Blob, file: SentFile) {
    const { chatKey, row, replacedId } = arrived;
    // The name goes first: another page looks for it when it hears of the changed draft.
    drop(arrived);
    const draft = drafts.read(chatKey);
    const isReplacing = replacedId !== undefined;
    drafts.write(
      chatKey,
      isReplacing ? withFileAgain(draft, replacedId, file) : withFile(draft, file),
    );
    heldFiles.set(file.id, { chatKey, key: row.key, bytes });
    if (row.drawing) drawings.set(file.id, row.drawing);
    tell(chatKey);
  }

  function keyOf(fileId: string) {
    return heldFiles.get(fileId)?.key ?? fileId;
  }

  return {
    rows(chatKey) {
      const given = rowsGiven.get(chatKey);
      if (given) return given;
      const rows = uploads.filter((each) => each.chatKey === chatKey).map(({ row }) => row);
      rowsGiven.set(chatKey, rows);
      return rows;
    },

    add(chatKey, files, room) {
      const taken = files.slice(0, Math.max(0, room));
      const added = taken.map((file) => {
        const name = cleanName(file.name);
        const row = { ...waitingRow(crypto.randomUUID(), name), ...pictureMark(file.type) };
        return { chatKey, row, chosen: file };
      });
      start(chatKey, added);
      return { added: added.length, notAdded: files.length - added.length };
    },

    addAgain(chatKey, files, replaces) {
      const added: Upload[] = [];
      for (const { id, name, mediaType } of files) {
        // It has been replaced or removed already.
        if (replaces && !isInDraft(chatKey, id)) continue;
        const key = replaces ? keyOf(id) : crypto.randomUUID();
        // Two visits of a chat may both hear that the server no longer has the file.
        if (find(chatKey, key)) continue;
        const row = {
          ...waitingRow(key, name),
          ...pictureMark(mediaType),
          drawing: drawings.get(id),
        };
        added.push({ chatKey, row, sentBeforeId: id, replacedId: replaces ? id : undefined });
      }
      start(chatKey, added);
    },

    remove(chatKey, key) {
      const removed = find(chatKey, key);
      if (!removed) return;
      drop(removed);
      const { replacedId } = removed;
      if (replacedId !== undefined) {
        // The draft still names the old file, and the server would refuse the message each time.
        drafts.write(chatKey, withoutFile(drafts.read(chatKey), replacedId));
      }
      tell(chatKey);
    },

    tryAgain(chatKey, key) {
      const failed = find(chatKey, key);
      if (!failed?.row.canTryAgain) return;
      queue.push(failed);
      change(failed, { state: 'getting-ready', sentence: undefined, canTryAgain: false });
      workThroughQueue();
    },

    forget(fileId) {
      heldFiles.delete(fileId);
    },

    look(chatKey) {
      const stored = storedNames();
      const stale = uploads.filter((each) => isStale(each, stored));
      const kept = uploads.filter((each) => !stale.includes(each));
      const missing = stored.filter((name) => {
        return name.chatKey === chatKey && !kept.some(({ row }) => row.key === name.key);
      });
      const found = missing.map(fromAnotherPage);
      uploads = [...kept, ...found];
      const changedChats = new Set([...stale, ...found].map((each) => each.chatKey));
      for (const changed of changedChats) tell(changed);
    },

    follow(chatKey, listener) {
      const listeners = followers.get(chatKey) ?? new Set();
      listeners.add(listener);
      followers.set(chatKey, listeners);
      return () => listeners.delete(listener);
    },

    moveNewTo(chatId) {
      for (const held of heldFiles.values()) {
        if (held.chatKey === NEW_CHAT) held.chatKey = chatId;
      }
      // A file of another page belongs to the new chat there.
      const moved = uploads.filter((each) => {
        return each.chatKey === NEW_CHAT && !each.isFromAnotherPage;
      });
      if (moved.length === 0) return;
      const movedKeys = moved.map(({ row }) => row.key);
      for (const name of storedNames()) {
        if (movedKeys.includes(name.key)) storeName({ ...name, chatKey: chatId });
      }
      for (const each of moved) each.chatKey = chatId;
      tell(NEW_CHAT);
      tell(chatId);
    },

    endFor(chatId) {
      for (const [fileId, held] of heldFiles) {
        if (held.chatKey !== chatId) continue;
        heldFiles.delete(fileId);
        drawings.delete(fileId);
      }
      const ended = uploads.filter(({ chatKey }) => chatKey === chatId);
      for (const each of ended) drop(each);
      // Another tab may have stored more of them.
      for (const { chatKey, key } of storedNames()) {
        if (chatKey === chatId) dropStoredName(key);
      }
      if (ended.length > 0) tell(chatId);
    },

    drawingOf: (fileId) => drawings.get(fileId),
    keyOf,
  };
}

/** A 404 with any other sentence comes from something in front of the server and proves nothing. */
function isFileGone(failure: Failure): boolean {
  if (failure.kind !== 'refused') return false;
  return failure.status === 404 && failure.sentence === NO_SUCH_FILE;
}

function waitingRow(key: string, name: string): ChosenFile {
  return { key, name, state: 'getting-ready', canTryAgain: false, isNews: true };
}

/** Nothing for any other file. */
function pictureMark(mediaType: string): Pick<ChosenFile, 'isPicture'> {
  return mediaType.startsWith('image/') ? { isPicture: true } : {};
}

function fromAnotherPage({ chatKey, key, name }: StoredName): Upload {
  const row: ChosenFile = {
    key,
    name,
    state: 'failed',
    sentence: DID_NOT_ARRIVE,
    canTryAgain: false,
    isNews: false,
  };
  return { chatKey, row, isFromAnotherPage: true };
}

function isStale({ chatKey, row, isFromAnotherPage }: Upload, stored: StoredName[]): boolean {
  if (!isFromAnotherPage) return false;
  return !stored.some((name) => name.key === row.key && name.chatKey === chatKey);
}

/** In the order chosen. */
function storedNames(): StoredName[] {
  const names: StoredName[] = [];
  try {
    for (const entry of Object.keys(localStorage)) {
      if (!entry.startsWith(STORED_NAME)) continue;
      const name = storedNameFrom(entry.slice(STORED_NAME.length), localStorage.getItem(entry));
      if (name) names.push(name);
    }
  } catch {
    // The browser refuses its storage altogether, so nothing was stored.
  }
  return names.sort((a, b) => a.chosenAt - b.chosenAt);
}

function storedNameFrom(key: string, stored: string | null): StoredName | undefined {
  let value: unknown;
  try {
    value = JSON.parse(stored ?? 'null');
  } catch {
    // Something else than this page wrote it.
    return undefined;
  }
  const { chatKey, name, chosenAt } = (value ?? {}) as Record<string, unknown>;
  if (typeof chatKey !== 'string' || typeof chosenAt !== 'number') return undefined;
  if (typeof name !== 'string' || !isFileName(name)) return undefined;
  return { chatKey, key, name, chosenAt };
}

/** False when the storage refuses. */
function storeName({ key, ...rest }: StoredName): boolean {
  try {
    localStorage.setItem(STORED_NAME + key, JSON.stringify(rest));
    return true;
  } catch {
    // The storage is full or turned off. The row then lasts as long as the page, as a draft does.
    return false;
  }
}

function dropStoredName(key: string) {
  try {
    localStorage.removeItem(STORED_NAME + key);
  } catch {
    // The browser refuses its storage altogether, so nothing was stored.
  }
}
