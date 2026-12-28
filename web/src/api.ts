import { allowReloadForLogin } from './login-ended.ts';
import type { Answer, Api, Credit, Failure, WholeToolCall } from './types.ts';

const LONGEST_WAIT_MILLISECONDS = 20_000;
// A small model writes the explanation, and the server makes one at a time.
const LONGEST_EXPLANATION_WAIT_MILLISECONDS = 60_000;
const NO_SUCH_CHAT = 'This chat does not exist'; // the server's own sentence

export function createApi(): Api {
  return {
    checkLogin: () => ask('GET', '/healthz', expectOk),
    listChats: () => ask('GET', '/api/chats', (text) => promised(text, 'chats')),
    readChat: (chatId) => ask('GET', `/api/chats/${chatId}`, (text) => promised(text, 'messages')),
    createChat: () => ask('POST', '/api/chats', (text) => promised(text, 'id')),
    archiveChat: (chatId) => ask('POST', `/api/chats/${chatId}/archive`, expectNoBody),
    unarchiveChat: (chatId) => ask('POST', `/api/chats/${chatId}/unarchive`, expectNoBody),
    deleteChat: (chatId) => ask('DELETE', `/api/chats/${chatId}`, expectNoBody),
    clearChat: (chatId) => ask('POST', `/api/chats/${chatId}/clear`, expectNoBody),
    compactChat: (chatId) =>
      ask('POST', `/api/chats/${chatId}/compact`, (text) => promised(text, 'replyId')),
    readCredit: () => ask('GET', '/api/credit', creditFrom),
    sendMessage: (chatId, text, sendId, { model, effort }) =>
      ask('POST', `/api/chats/${chatId}/messages`, (answer) => promised(answer, 'replyId'), {
        text,
        sendId,
        model,
        effort,
      }),
    stopReply: (replyId) => ask('POST', `/api/replies/${replyId}/stop`, () => undefined),
    decideCommand: (commandId, decision) =>
      ask(
        'POST',
        `/api/commands/${commandId}/decision`,
        (answer) => (decision === 'deny' ? undefined : promised(answer, 'replyId')),
        decision === 'always-allow' ? { decision: 'allow', alwaysAllow: true } : { decision },
      ),
    explainCommand: (commandId) => askExplanation(`/api/commands/${commandId}/explanation`),
    listAlwaysAllowedCommands: () =>
      ask('GET', '/api/always-allowed-commands', (text) => promised(text, 'alwaysAllowedCommands')),
    removeAlwaysAllowedCommand: (id) =>
      ask('DELETE', `/api/always-allowed-commands/${id}`, expectNoBody),
    readToolCall: (id) => ask('GET', `/api/tool-calls/${id}`, wholeToolCall),
    explainToolCall: (id) => askExplanation(`/api/tool-calls/${id}/explanation`),
  };
}

/** A 404 with any other sentence comes from something in front of the server and proves nothing. */
export function isChatGone(failure: Failure): boolean {
  if (failure.kind !== 'refused') return false;
  return failure.status === 404 && failure.sentence === NO_SUCH_CHAT;
}

/** Another page than the server's own, such as a proxy's, does not prove the login. */
function expectOk(text: string): undefined {
  if (JSON.parse(text).ok !== true) throw new Error('The answer is not ok');
}

/** `ask` takes any 2xx for success, and these routes say done with an empty one. */
function expectNoBody(text: string): undefined {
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

function isDate(value: unknown): boolean {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function askExplanation(address: string): Promise<Answer<string>> {
  return ask(
    'POST',
    address,
    (text) => promised(text, 'explanation'),
    undefined,
    LONGEST_EXPLANATION_WAIT_MILLISECONDS,
  );
}

async function ask<Value>(
  method: 'GET' | 'POST' | 'DELETE',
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
    return { ok: false, failure: { kind: 'no-connection' } };
  } finally {
    clearTimeout(timer);
  }

  if (response.status === 401 || response.type === 'opaqueredirect') {
    return { ok: false, failure: { kind: 'login-ended' } };
  }
  if (!response.ok) return refused(response.status, sentenceFrom(text));

  let value: Value;
  try {
    value = valueFrom(text);
  } catch {
    // The body is not the JSON this route answers with.
    return refused(response.status);
  }
  allowReloadForLogin();
  return { ok: true, value };
}

function refused(status: number, sentence = `The server answered ${status}`): Answer<never> {
  return { ok: false, failure: { kind: 'refused', status, sentence } };
}

/** The server's own `error` sentence. A proxy in front of it may answer with anything else. */
function sentenceFrom(text: string): string | undefined {
  try {
    const sentence = JSON.parse(text).error;
    return typeof sentence === 'string' && sentence !== '' ? sentence : undefined;
  } catch {
    // Not a JSON object, so not a refusal of the server's own.
    return undefined;
  }
}
