import { isFileName, withFile, withFileAgain, withoutFile } from './drafts.ts';
import { cleanName } from './file-words.ts';
import { type Prepared, preparedFile } from './picture.ts';
import type { Api, ChosenFile, Drafts, Failure, SentFile } from './types.ts';

const NEW_CHAT = 'new';
const STORED_NAMES = 'gengar.filesNotThere';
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
  sentBefore?: SentFile; // the file that is uploaded again
  replaces?: boolean;
  bytes?: Blob; // what goes up, once it is known
  end?(): void; // while it is on its way
  isNameStored?: boolean;
  isFromAnotherPage?: boolean; // only its name is known
};

// What is kept of a file that is there, for as long as it stands in a message box.
type HeldFile = { chatKey: string; key: string; bytes: Blob };

type StoredName = { chatKey: string; key: string; name: string };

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
  const heldFiles = new Map<string, HeldFile>(); // by file id
  const drawings = new Map<string, HTMLCanvasElement>(); // by file id
  const rowsGiven = new Map<string, ChosenFile[]>(); // by chat key, until a row changes
  const followers = new Map<string, Set<() => void>>(); // by chat key

  function tell(chatKey: string) {
    rowsGiven.delete(chatKey);
    for (const listener of [...(followers.get(chatKey) ?? [])]) listener();
  }

  function tellEach(chatKeys: string[]) {
    for (const chatKey of new Set(chatKeys)) tell(chatKey);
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
    upload.end?.();
  }

  /** Its row, or its whole chat, may have been removed in another tab, which shares the draft. */
  function dropIfRemovedElsewhere(upload: Upload) {
    if (!upload.isNameStored || isDropped(upload)) return;
    if (storedNames().some(({ key }) => key === upload.row.key)) return;
    drop(upload);
    tell(upload.chatKey);
  }

  /**
   * Takes out the rows from other pages whose name is no longer stored under their chat, and
   * returns the keys of those chats.
   */
  function dropStaleRows(stored: StoredName[]): string[] {
    const stale = uploads.filter((upload) => isStale(upload, stored));
    uploads = uploads.filter((upload) => !stale.includes(upload));
    return stale.map(({ chatKey }) => chatKey);
  }

  function start(chatKey: string, added: Upload[]) {
    if (added.length === 0) return;
    // A file that replaces another is not lost with the page: the draft still names the old one.
    const named = added.filter(({ replaces }) => !replaces);
    const isNameStored = storeNames([...storedNames(), ...named.map(storedNameOf)]);
    for (const each of named) each.isNameStored = isNameStored;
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
    if (next.sentBefore) return bytesSentBefore(next, next.sentBefore.id);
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
    const { chatKey, row, sentBefore, replaces } = arrived;
    // The name goes first: another page looks for it when it hears of the changed draft.
    drop(arrived);
    let draft = drafts.read(chatKey);
    if (replaces && sentBefore) {
      draft = withFileAgain(draft, sentBefore.id, file);
      heldFiles.delete(sentBefore.id);
    }
    // Also for a file whose old place has gone meanwhile. One that stands there is not added again.
    drafts.write(chatKey, withFile(draft, file));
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
        const row = waitingRow(crypto.randomUUID(), cleanName(file.name));
        return { chatKey, row, chosen: file };
      });
      start(chatKey, added);
      return { added: added.length, notAdded: files.length - added.length };
    },

    addAgain(chatKey, files, replaces) {
      const added: Upload[] = [];
      const draftIds = drafts.read(chatKey).files?.map(({ id }) => id) ?? [];
      for (const file of files) {
        // It has been replaced or removed already.
        if (replaces && !draftIds.includes(file.id)) continue;
        const key = replaces ? keyOf(file.id) : crypto.randomUUID();
        // Two visits of a chat may both hear that the server no longer has the file.
        if (find(chatKey, key)) continue;
        const row = { ...waitingRow(key, file.name), drawing: drawings.get(file.id) };
        added.push({ chatKey, row, sentBefore: file, replaces });
      }
      start(chatKey, added);
    },

    remove(chatKey, key) {
      const removed = find(chatKey, key);
      if (!removed) return;
      drop(removed);
      const { sentBefore, replaces } = removed;
      if (replaces && sentBefore) {
        // The draft still names the old file, and the server would refuse the message each time.
        drafts.write(chatKey, withoutFile(drafts.read(chatKey), sentBefore.id));
        heldFiles.delete(sentBefore.id);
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
      const changedChats = dropStaleRows(stored);
      const found = stored.filter((name) => {
        return name.chatKey === chatKey && !uploads.some(({ row }) => row.key === name.key);
      });
      uploads = [...uploads, ...found.map(fromAnotherPage)];
      if (found.length > 0) changedChats.push(chatKey);
      tellEach(changedChats);
    },

    follow(chatKey, listener) {
      const listeners = followers.get(chatKey) ?? new Set();
      listeners.add(listener);
      followers.set(chatKey, listeners);
      return () => listeners.delete(listener);
    },

    moveNewTo(chatId) {
      // Another page may have moved its names to a chat made there.
      const changedChats = dropStaleRows(storedNames());
      const moved = uploads.filter(({ chatKey }) => chatKey === NEW_CHAT);
      for (const each of moved) each.chatKey = chatId;
      for (const held of heldFiles.values()) {
        if (held.chatKey === NEW_CHAT) held.chatKey = chatId;
      }
      // Names this page does not know belong to a new chat of another tab.
      const movedKeys = new Set(moved.map(({ row }) => row.key));
      storeNames(
        storedNames().map((name) =>
          movedKeys.has(name.key) ? { ...name, chatKey: chatId } : name,
        ),
      );
      if (moved.length > 0) changedChats.push(NEW_CHAT, chatId);
      tellEach(changedChats);
    },

    endFor(chatId) {
      const ended = uploads.filter(({ chatKey }) => chatKey === chatId);
      for (const each of ended) drop(each);
      // Another tab may have stored more of them.
      storeNames(storedNames().filter(({ chatKey }) => chatKey !== chatId));
      for (const [fileId, held] of heldFiles) {
        if (held.chatKey !== chatId) continue;
        heldFiles.delete(fileId);
        drawings.delete(fileId);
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

function storedNameOf({ chatKey, row }: Upload): StoredName {
  return { chatKey, key: row.key, name: row.name };
}

function storedNames(): StoredName[] {
  let stored: unknown;
  try {
    stored = JSON.parse(localStorage.getItem(STORED_NAMES) ?? '[]');
  } catch {
    // The browser refuses its storage altogether, or something else than this page wrote it.
    return [];
  }
  if (!Array.isArray(stored)) return [];
  const names = stored.filter(isStoredName);
  return names.filter(({ key }, index) => names.findIndex((name) => name.key === key) === index);
}

function isStoredName(value: unknown): value is StoredName {
  const { chatKey, key, name } = (value ?? {}) as Record<string, unknown>;
  if (typeof chatKey !== 'string' || typeof key !== 'string') return false;
  return typeof name === 'string' && isFileName(name);
}

function dropStoredName(key: string) {
  storeNames(storedNames().filter((name) => name.key !== key));
}

/** False when the storage refuses. */
function storeNames(names: StoredName[]): boolean {
  try {
    if (names.length === 0) localStorage.removeItem(STORED_NAMES);
    else localStorage.setItem(STORED_NAMES, JSON.stringify(names));
    return true;
  } catch {
    // The storage is full or turned off. The rows then last as long as the page, as a draft does.
    return false;
  }
}
