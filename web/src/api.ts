import { allowReloadForLogin } from './login-ended.ts';
import type {
  Answer,
  Api,
  ChatMemory,
  ChatMemoryLists,
  Credit,
  Failure,
  LastBackup,
  MemoryKind,
  MemorySave,
  SentFile,
  WholeToolCall,
} from './types.ts';

const LONGEST_WAIT_MILLISECONDS = 20_000;
// A small model writes the explanation, and the server makes one at a time.
const LONGEST_EXPLANATION_WAIT_MILLISECONDS = 60_000;
// A file on a slow line may take many minutes, so only the time in which nothing moves counts.
const LONGEST_STILLNESS_MILLISECONDS = 60_000;
const NO_SUCH_CHAT = 'This chat does not exist'; // the server's own sentence
export const MEMORY_KINDS: unknown[] = [
  'person',
  'project',
  'preference',
  'plan',
  'decision',
] satisfies MemoryKind[];
const SAVE_STATES: unknown[] = [
  'current',
  'undone',
  'replaced',
  'gone',
] satisfies MemorySave['state'][];

const LOGIN_ENDED: Answer<never> = { ok: false, failure: { kind: 'login-ended' } };
const NO_CONNECTION: Answer<never> = { ok: false, failure: { kind: 'no-connection' } };

type UploadedFile = Omit<SentFile, 'name'>;
// Parsed JSON meant to be a `Value`. It may be null, so its first member is asked with `?.`.
export type Unchecked<Value> = { [Field in keyof Value]?: unknown };

export function createApi(): Api {
  return {
    checkLogin,
    listChats: () => ask('GET', '/api/chats', (text) => promised(text, 'chats')),
    readChat: (chatId) => ask('GET', `/api/chats/${chatId}`, (text) => promised(text, 'messages')),
    createChat: () => ask('POST', '/api/chats', (text) => promised(text, 'id')),
    archiveChat: (chatId) => ask('POST', `/api/chats/${chatId}/archive`, expectNoBody),
    unarchiveChat: (chatId) => ask('POST', `/api/chats/${chatId}/unarchive`, expectNoBody),
    deleteChat: (chatId, decision) => ask('DELETE', `/api/chats/${chatId}`, expectNoBody, decision),
    clearChat: (chatId, lastMessageId) =>
      ask('POST', `/api/chats/${chatId}/clear`, expectNoBody, { lastMessageId }),
    compactChat: (chatId, lastMessageId) =>
      ask('POST', `/api/chats/${chatId}/compact`, (text) => promised(text, 'replyId'), {
        lastMessageId,
      }),
    readCredit: () => ask('GET', '/api/credit', creditFrom),
    readLastBackup: () => ask('GET', '/api/last-backup', lastBackupFrom),
    sendMessage: (chatId, text, sendId, { model, effort }, files) =>
      ask('POST', `/api/chats/${chatId}/messages`, (answer) => promised(answer, 'replyId'), {
        text,
        sendId,
        model,
        effort,
        // JSON leaves out a property that is undefined. The server refuses any but these two.
        files: files.length > 0 ? files.map(({ id, name }) => ({ id, name })) : undefined,
      }),
    uploadFile,
    readFile,
    stopReply: (replyId) => ask('POST', `/api/replies/${replyId}/stop`, () => undefined),
    decideCommand: (commandId, decision) =>
      ask(
        'POST',
        `/api/commands/${commandId}/decision`,
        (answer) => (decision === 'deny' ? undefined : promised(answer, 'replyId')),
        decision === 'always-allow' ? { decision: 'allow', alwaysAllow: true } : { decision },
      ),
    explainCommand: (commandId, isAskedAgain) =>
      askExplanation(`/api/commands/${commandId}/explanation`, isAskedAgain),
    listAlwaysAllowedCommands: () =>
      ask('GET', '/api/always-allowed-commands', (text) => promised(text, 'alwaysAllowedCommands')),
    removeAlwaysAllowedCommand: (id) =>
      ask('DELETE', `/api/always-allowed-commands/${id}`, expectNoBody),
    readToolCall: (id) => ask('GET', `/api/tool-calls/${id}`, wholeToolCall),
    explainToolCall: (id, isAskedAgain) =>
      askExplanation(`/api/tool-calls/${id}/explanation`, isAskedAgain),
    readChatMemories: (chatId) => ask('GET', `/api/chats/${chatId}/memories`, chatMemoryLists),
    readMemorySaves: (chatId) => ask('GET', `/api/chats/${chatId}/memory-saves`, memorySaves),
    undoMemorySave: (memoryId, saveId) =>
      ask('POST', `/api/memories/${memoryId}/undo`, expectNoBody, { saveId }),
    setMemoryPinned: (memoryId, isPinned) =>
      ask('PUT', `/api/memories/${memoryId}/pin`, expectNoBody, { isPinned }),
  };
}

/** A 404 with any other sentence comes from something in front of the server and proves nothing. */
export function isChatGone(failure: Failure): boolean {
  if (failure.kind !== 'refused') return false;
  return failure.status === 404 && failure.sentence === NO_SUCH_CHAT;
}

function checkLogin(): Promise<Answer<undefined>> {
  return ask('GET', '/healthz', expectOk);
}

/** Another page than the server's own, such as a proxy's, does not prove the login. */
function expectOk(text: string): undefined {
  if (JSON.parse(text).ok !== true) throw new Error('The answer is not ok');
}

/** `ask` takes any 2xx for success, and these routes say done with an empty one. */
export function expectNoBody(text: string): undefined {
  if (text !== '') throw new Error('The answer has a body');
}

function promised(text: string, field: string) {
  const value = JSON.parse(text)[field];
  if (value === undefined || value === null) throw new Error(`The answer has no ${field}`);
  return value;
}

/** The step is the whole answer, and its id tells that it is one. */
function wholeToolCall(text: string): WholeToolCall {
  promised(text, 'id');
  return JSON.parse(text);
}

function creditFrom(text: string): Credit {
  const credit = JSON.parse(text);
  const { usedUsd, sizeUsd, cycleStart, cycleEnd } = credit;
  if (!Number.isFinite(usedUsd) || !Number.isFinite(sizeUsd)) {
    throw new Error('The answer has no amounts');
  }
  if (!isDate(cycleStart) || !isDate(cycleEnd)) throw new Error('The answer has no dates');
  return credit;
}

function lastBackupFrom(text: string): LastBackup {
  const { isLate, lastGoodAt }: Unchecked<LastBackup> = JSON.parse(text);
  if (typeof isLate !== 'boolean') throw new Error('The answer does not tell of the backup');
  if (lastGoodAt === null) return { isLate, lastGoodAt };
  if (!isDate(lastGoodAt)) throw new Error('The answer has no date');
  return { isLate, lastGoodAt };
}

export function isDate(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

/** One entry that is not as it should be fails the whole answer: a part of a list would mislead. */
export function isChatMemoryLists(value: object): value is ChatMemoryLists {
  const { deleted, staying, olderVersionsNote }: Unchecked<ChatMemoryLists> = value;
  return (
    isListOf(deleted, isChatMemory) &&
    isListOf(staying, isStayingMemory) &&
    isString(olderVersionsNote)
  );
}

function chatMemoryLists(text: string): ChatMemoryLists {
  const lists = JSON.parse(text);
  if (!isChatMemoryLists(lists)) throw new Error('The answer has no memory lists');
  return lists;
}

function memorySaves(text: string): MemorySave[] {
  const saves = JSON.parse(text).memorySaves;
  if (!isListOf(saves, isMemorySave)) throw new Error('The answer has no saves');
  return saves as MemorySave[];
}

export function isListOf<Entry>(value: unknown, isEntry: (entry: Entry) => boolean): boolean {
  return Array.isArray(value) && value.every(isEntry);
}

function isChatMemory(memory: Unchecked<ChatMemory>): boolean {
  return (
    isString(memory?.id) &&
    isString(memory.text) &&
    MEMORY_KINDS.includes(memory.kind) &&
    isBoolean(memory.isPinned) &&
    isBoolean(memory.isReplaced) &&
    isDate(memory.createdAt)
  );
}

function isStayingMemory(memory: Unchecked<ChatMemoryLists['staying'][number]>): boolean {
  return isChatMemory(memory) && isString(memory.reason);
}

function isMemorySave(save: Unchecked<MemorySave>): boolean {
  return (
    isString(save?.id) &&
    isString(save.replyId) &&
    isStringOrNull(save.toolCallId) &&
    isString(save.memoryId) &&
    isStringOrNull(save.text) &&
    isBoolean(save.isRepeat) &&
    isListOf(save.leftOut, isString) &&
    isListOf(save.replaced, isReplacedMemory) &&
    isBoolean(save.tookOverPin) &&
    SAVE_STATES.includes(save.state) &&
    isStringOrNull(save.replacedByText) &&
    isBoolean(save.canUndo) &&
    isBoolean(save.isPinned) &&
    isBoolean(save.isPinSuggested)
  );
}

function isReplacedMemory(memory: Unchecked<MemorySave['replaced'][number]>): boolean {
  return (
    isString(memory?.id) &&
    isStringOrNull(memory.text) &&
    isBoolean(memory.wasPinned) &&
    isBoolean(memory.isCurrent)
  );
}

export function isString(value: unknown): boolean {
  return typeof value === 'string';
}

export function isStringOrNull(value: unknown): boolean {
  return value === null || isString(value);
}

export function isBoolean(value: unknown): boolean {
  return typeof value === 'boolean';
}

function uploadedFile(text: string): UploadedFile {
  const { id, mediaType, sizeBytes } = JSON.parse(text);
  if (typeof id !== 'string' || !/^\d+$/.test(id)) throw new Error('The answer has no id');
  if (typeof mediaType !== 'string' || mediaType === '') {
    throw new Error('The answer has no type');
  }
  if (!Number.isFinite(sizeBytes)) throw new Error('The answer has no size');
  return { id, mediaType, sizeBytes };
}

function askExplanation(address: string, isAskedAgain = false): Promise<Answer<string>> {
  return ask(
    'POST',
    address,
    (text) => promised(text, 'explanation'),
    isAskedAgain ? undefined : { skipIfFailed: true },
    LONGEST_EXPLANATION_WAIT_MILLISECONDS,
  );
}

export async function ask<Value>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  address: string,
  valueFrom: (text: string) => Value,
  body?: object,
  longestWait = LONGEST_WAIT_MILLISECONDS,
): Promise<Answer<Value>> {
  const headers: Record<string, string> = { 'X-Requested-With': 'XMLHttpRequest' };
  if (body) headers['Content-Type'] = 'application/json';

  const waiting = new AbortController();
  const timer = setTimeout(() => waiting.abort(), longestWait);
  let response: Response;
  let text: string;
  try {
    response = await fetch(address, {
      method,
      headers,
      body: body && JSON.stringify(body),
      credentials: 'same-origin',
      // An expired login may redirect to another site, which the page's policy refuses to follow.
      redirect: 'manual',
      signal: waiting.signal,
    });
    text = await response.text();
  } catch {
    // Both calls reject only when the answer did not arrive, or not in time.
    return NO_CONNECTION;
  } finally {
    clearTimeout(timer);
  }

  if (response.type === 'opaqueredirect') return LOGIN_ENDED;
  return answerFrom(response.status, text, valueFrom);
}

/** `fetch` tells no progress of what it sends, so this is an `XMLHttpRequest`. */
function uploadFile(
  bytes: Blob,
  onProgress: (percent: number) => void,
): ReturnType<Api['uploadFile']> {
  const request = new XMLHttpRequest();
  const stillness = watchStillness(() => {
    request.abort();
    settleUnanswered();
  });
  let settle: (answer: Answer<UploadedFile>) => void;
  const answer = new Promise<Answer<UploadedFile>>((resolve) => {
    settle = resolve; // only its first call counts
  });

  /** The request follows a redirect to the login, which the page's policy then blocks. */
  async function settleUnanswered() {
    const login = await checkLogin();
    const hasLoginEnded = !login.ok && login.failure.kind === 'login-ended';
    settle(hasLoginEnded ? LOGIN_ENDED : NO_CONNECTION);
  }

  let percentTold = 0;
  request.upload.onprogress = ({ loaded, total }) => {
    stillness.restart();
    const percent = Math.floor((loaded / total) * 100);
    // A browser that sends the request again starts to count again.
    if (percent <= percentTold) return;
    percentTold = percent;
    onProgress(percent);
  };
  request.onload = () => {
    stillness.end();
    settle(answerFrom(request.status, request.responseText, uploadedFile));
  };
  request.onerror = () => {
    stillness.end();
    settleUnanswered();
  };

  request.open('POST', '/api/files');
  request.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
  request.setRequestHeader('Content-Type', 'application/octet-stream');
  request.send(bytes);
  stillness.restart();

  function end() {
    stillness.end();
    settle(NO_CONNECTION);
    request.abort();
  }
  return { answer, end };
}

async function readFile(fileId: string): Promise<Answer<Blob>> {
  const waiting = new AbortController();
  const stillness = watchStillness(() => waiting.abort());
  let response: Response;
  let bytes: Blob;
  stillness.restart();
  try {
    response = await fetch(`/api/files/${fileId}`, {
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
      credentials: 'same-origin',
      redirect: 'manual', // as in `ask`
      signal: waiting.signal,
    });
    bytes = await bytesOf(response, stillness.restart);
  } catch {
    // Both calls reject only when the answer did not arrive, or stood still.
    return NO_CONNECTION;
  } finally {
    stillness.end();
  }

  if (response.type === 'opaqueredirect') return LOGIN_ENDED;
  const refusalText = response.ok ? '' : await bytes.text();
  return answerFrom(response.status, refusalText, () => bytes);
}

/** Reads the body piece by piece, since only then each piece can be told. */
async function bytesOf(response: Response, onPiece: () => void): Promise<Blob> {
  const type = response.headers.get('Content-Type') ?? '';
  if (!response.body) return new Blob([], { type });
  const reader = response.body.getReader();
  const pieces: Uint8Array<ArrayBuffer>[] = [];
  while (true) {
    onPiece();
    const { done, value } = await reader.read();
    if (done) return new Blob(pieces, { type });
    pieces.push(value);
  }
}

/** Calls `onStill` when a minute goes by after the last `restart`. */
function watchStillness(onStill: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    restart() {
      clearTimeout(timer);
      timer = setTimeout(onStill, LONGEST_STILLNESS_MILLISECONDS);
    },
    end() {
      clearTimeout(timer);
    },
  };
}

function answerFrom<Value>(
  status: number,
  text: string,
  valueFrom: (text: string) => Value,
): Answer<Value> {
  if (status === 401) return LOGIN_ENDED;
  if (status < 200 || status > 299) {
    const body = jsonFrom(text);
    return refused(status, sentenceFrom(body), body);
  }

  let value: Value;
  try {
    value = valueFrom(text);
  } catch {
    // The body is not the JSON this route answers with.
    return refused(status);
  }
  allowReloadForLogin();
  return { ok: true, value };
}

function refused(
  status: number,
  sentence = `The server answered ${status}`,
  body?: unknown,
): Answer<never> {
  return { ok: false, failure: { kind: 'refused', status, sentence, body } };
}

function jsonFrom(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // A proxy in front of the server may answer with anything.
    return undefined;
  }
}

/** The server's own `error` sentence. A proxy in front of it may answer with anything else. */
function sentenceFrom(body: unknown): string | undefined {
  const sentence = (body as Unchecked<{ error: string }>)?.error;
  return typeof sentence === 'string' && sentence !== '' ? sentence : undefined;
}
