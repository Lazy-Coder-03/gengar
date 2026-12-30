import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createApi, isChatGone } from './api.ts';
import { reloadOnceForLogin } from './login-ended.ts';
import type {
  AlwaysAllowedCommand,
  ChatMemoryLists,
  ChatMessage,
  ChatSummary,
  Choice,
  Credit,
  MemorySave,
  SentFile,
  WholeToolCall,
} from './types.ts';

const SONNET: Choice = { model: 'sonnet', effort: 'medium' };

const fetchFake = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchFake);
});

afterEach(() => {
  fetchFake.mockReset();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** An upload whose progress and answer the test gives. */
class RequestFake {
  static last: RequestFake;
  upload: { onprogress?: (event: { loaded: number; total: number }) => void } = {};
  onload?: () => void;
  onerror?: () => void;
  status = 0;
  responseText = '';
  headers = new Headers();
  open = vi.fn();
  send = vi.fn();
  abort = vi.fn();

  constructor() {
    RequestFake.last = this;
  }

  setRequestHeader(name: string, value: string) {
    this.headers.append(name, value);
  }

  progress(loaded: number, total = 1000) {
    this.upload.onprogress?.({ loaded, total });
  }

  answer(status: number, text: string) {
    this.status = status;
    this.responseText = text;
    this.onload?.();
  }
}

function startUpload() {
  vi.stubGlobal('XMLHttpRequest', RequestFake);
  const bytes = new Blob(['leeks']);
  const onProgress = vi.fn();
  const settled = vi.fn();
  const { answer, end } = createApi().uploadFile(bytes, onProgress);
  answer.then(settled);
  return { request: RequestFake.last, bytes, onProgress, settled, answer, end };
}

function answerWith(status: number, body?: unknown) {
  const text = body === undefined ? null : JSON.stringify(body);
  fetchFake.mockResolvedValueOnce(new Response(text, { status }));
}

function sentRequest() {
  expect(fetchFake).toHaveBeenCalledOnce();
  const [address, options] = fetchFake.mock.calls[0] ?? [];
  return { address, options, headers: new Headers(options?.headers) };
}

/** What a browser gives for a redirect it was told not to follow. */
function opaqueRedirect(): Response {
  const response = new Response(null);
  Object.defineProperties(response, {
    type: { value: 'opaqueredirect' },
    status: { value: 0 },
    ok: { value: false },
  });
  return response;
}

function rejectOnAbort(signal: AbortSignal | null | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason));
  });
}

const chat: ChatSummary = {
  id: '7',
  title: 'Leek supper',
  firstWords: 'What can I cook',
  beganWithFilesAlone: false,
  hasRunningReply: false,
  createdAt: '2026-01-05T09:30:00.000Z',
  archivedAt: null,
};
const message: ChatMessage = {
  id: '2',
  role: 'user',
  text: 'What can I cook with leeks?',
  status: null,
  error: null,
  lastEventNumber: null,
  sendId: 'send-1',
  createdAt: '2026-01-05T09:30:00.000Z',
  files: [],
  toolCalls: [],
  commands: [],
  model: null,
  effort: null,
  costUsd: null,
  usage: null,
  contextUse: null,
};

const routes = [
  {
    name: 'checkLogin',
    call: () => createApi().checkLogin(),
    method: 'GET',
    address: '/healthz',
    status: 200,
    body: { ok: true },
    value: undefined,
  },
  {
    name: 'listChats',
    call: () => createApi().listChats(),
    method: 'GET',
    address: '/api/chats',
    status: 200,
    body: { chats: [chat] },
    value: [chat],
  },
  {
    name: 'readChat',
    call: () => createApi().readChat('7'),
    method: 'GET',
    address: '/api/chats/7',
    status: 200,
    body: { messages: [message] },
    value: [message],
  },
  {
    name: 'createChat',
    call: () => createApi().createChat(),
    method: 'POST',
    address: '/api/chats',
    status: 201,
    body: { id: '8' },
    value: '8',
  },
  {
    name: 'stopReply',
    call: () => createApi().stopReply('3'),
    method: 'POST',
    address: '/api/replies/3/stop',
    status: 204,
    body: undefined,
    value: undefined,
  },
];

test.each(routes)('$name calls its route without a body', async (route) => {
  answerWith(route.status, route.body);
  expect(await route.call()).toEqual({ ok: true, value: route.value });

  const { address, options, headers } = sentRequest();
  expect(address).toBe(route.address);
  expect(options).toMatchObject({
    method: route.method,
    credentials: 'same-origin',
    redirect: 'manual',
  });
  expect(options?.body).toBeUndefined();
  expect(Object.fromEntries(headers)).toEqual({ 'x-requested-with': 'XMLHttpRequest' });
});

const moves = [
  { name: 'archiveChat', move: 'archive' },
  { name: 'unarchiveChat', move: 'unarchive' },
] as const;

test.each(moves)('archive and put back answer without a value: $name', async ({ name, move }) => {
  answerWith(204);
  expect(await createApi()[name]('7')).toEqual({ ok: true, value: undefined });

  const { address, options, headers } = sentRequest();
  expect(address).toBe(`/api/chats/7/${move}`);
  expect(options?.method).toBe('POST');
  expect(options?.body).toBeUndefined();
  expect(Object.fromEntries(headers)).toEqual({ 'x-requested-with': 'XMLHttpRequest' });
});

test.each(moves)('an answer with a body is not taken for done: $name', async ({ name }) => {
  answerWith(200, { ok: true });
  expect(await createApi()[name]('7')).toEqual({
    ok: false,
    failure: { kind: 'refused', status: 200, sentence: 'The server answered 200' },
  });
});

test('delete answers without a value', async () => {
  answerWith(204);
  expect(await createApi().deleteChat('7')).toEqual({ ok: true, value: undefined });

  const { address, options, headers } = sentRequest();
  expect(address).toBe('/api/chats/7');
  expect(options).toMatchObject({
    method: 'DELETE',
    credentials: 'same-origin',
    redirect: 'manual',
  });
  expect(options?.body).toBeUndefined();
  expect(Object.fromEntries(headers)).toEqual({ 'x-requested-with': 'XMLHttpRequest' });
});

test('a delete answered with a body is not taken for done', async () => {
  answerWith(200, { ok: true });
  expect(await createApi().deleteChat('7')).toEqual({
    ok: false,
    failure: { kind: 'refused', status: 200, sentence: 'The server answered 200' },
  });
});

test('lists the always allowed commands', async () => {
  // Oldest first, as the server gives them.
  const commands: AlwaysAllowedCommand[] = [
    { id: '3', command: 'rm old.txt', createdAt: '2026-01-05T09:30:00.000Z' },
    { id: '4', command: 'npm publish', createdAt: '2026-01-06T09:30:00.000Z' },
  ];
  answerWith(200, { alwaysAllowedCommands: commands });
  expect(await createApi().listAlwaysAllowedCommands()).toEqual({ ok: true, value: commands });

  const { address, options, headers } = sentRequest();
  expect(address).toBe('/api/always-allowed-commands');
  expect(options).toMatchObject({ method: 'GET', credentials: 'same-origin', redirect: 'manual' });
  expect(options?.body).toBeUndefined();
  expect(Object.fromEntries(headers)).toEqual({ 'x-requested-with': 'XMLHttpRequest' });
});

test('a list without its commands is not taken for an empty one', async () => {
  answerWith(200, { ok: true });
  expect(await createApi().listAlwaysAllowedCommands()).toEqual({
    ok: false,
    failure: { kind: 'refused', status: 200, sentence: 'The server answered 200' },
  });
});

test('removes an always allowed command', async () => {
  answerWith(204);
  const answer = await createApi().removeAlwaysAllowedCommand('3');
  expect(answer).toEqual({ ok: true, value: undefined });

  const { address, options, headers } = sentRequest();
  expect(address).toBe('/api/always-allowed-commands/3');
  expect(options).toMatchObject({
    method: 'DELETE',
    credentials: 'same-origin',
    redirect: 'manual',
  });
  expect(options?.body).toBeUndefined();
  expect(Object.fromEntries(headers)).toEqual({ 'x-requested-with': 'XMLHttpRequest' });
});

test.each([
  [404, { error: 'This always allowed command does not exist' }],
  [500, { error: 'Something went wrong on the server' }],
  // Another page than the server's own proves no removal.
  [200, { ok: true }],
])('a removal that is refused: %i', async (status, body) => {
  answerWith(status, body);
  const sentence = 'error' in body ? body.error : 'The server answered 200';
  expect(await createApi().removeAlwaysAllowedCommand('3')).toEqual({
    ok: false,
    // A 200 is no refusal of the server's own, so its body is not kept.
    failure: { kind: 'refused', status, sentence, body: status === 200 ? undefined : body },
  });
});

test('only a 404 says that a chat is gone', () => {
  const sentence = 'This chat does not exist';
  expect(isChatGone({ kind: 'refused', status: 404, sentence })).toBe(true);
  expect(isChatGone({ kind: 'refused', status: 502, sentence })).toBe(false);
  expect(isChatGone({ kind: 'login-ended' })).toBe(false);
});

test.each<Choice>([SONNET, { model: 'opus', effort: 'xhigh' }])(
  'a message names its model and effort: %j',
  async (choice) => {
    answerWith(202, { replyId: '3' });
    await createApi().sendMessage('7', 'Leeks?', 'send-1', choice, []);
    expect(JSON.parse(String(sentRequest().options?.body))).toMatchObject(choice);
  },
);

test('sendMessage sends the text and its sendId as JSON', async () => {
  answerWith(202, { replyId: '3' });
  expect(await createApi().sendMessage('7', 'Leeks?', 'send-1', SONNET, [])).toEqual({
    ok: true,
    value: '3',
  });

  const { address, options, headers } = sentRequest();
  expect(address).toBe('/api/chats/7/messages');
  expect(options).toMatchObject({
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'manual',
  });
  expect(JSON.parse(String(options?.body))).toEqual({
    text: 'Leeks?',
    sendId: 'send-1',
    model: 'sonnet',
    effort: 'medium',
  });
  expect(Object.fromEntries(headers)).toEqual({
    'content-type': 'application/json',
    'x-requested-with': 'XMLHttpRequest',
  });
});

test('allowing gives the new reply', async () => {
  answerWith(202, { replyId: '3' });
  expect(await createApi().decideCommand('5', 'allow')).toEqual({ ok: true, value: '3' });

  const { address, options, headers } = sentRequest();
  expect(address).toBe('/api/commands/5/decision');
  expect(options).toMatchObject({
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'manual',
  });
  expect(options?.body).toBe('{"decision":"allow"}');
  expect(Object.fromEntries(headers)).toEqual({
    'content-type': 'application/json',
    'x-requested-with': 'XMLHttpRequest',
  });
});

test('denying has no body to read', async () => {
  answerWith(204);
  expect(await createApi().decideCommand('5', 'deny')).toEqual({ ok: true, value: undefined });
  const { address, options } = sentRequest();
  expect(address).toBe('/api/commands/5/decision');
  expect(options?.body).toBe('{"decision":"deny"}');
});

test('a decision for always carries alwaysAllow', async () => {
  answerWith(202, { replyId: '3' });
  const answer = await createApi().decideCommand('5', 'always-allow');
  expect(answer).toEqual({ ok: true, value: '3' });
  const { address, options } = sentRequest();
  expect(address).toBe('/api/commands/5/decision');
  expect(JSON.parse(String(options?.body))).toEqual({ decision: 'allow', alwaysAllow: true });
});

test.each([
  ['allow', 202, { replyId: '3' }],
  ['deny', 204, undefined],
] as const)('a plain decision carries no alwaysAllow: %s', async (decision, status, body) => {
  answerWith(status, body);
  await createApi().decideCommand('5', decision);
  expect(JSON.parse(String(sentRequest().options?.body))).toEqual({ decision });
});

test('a 202 to a decision for always without a replyId is a lost answer', async () => {
  answerWith(202, { ok: true });
  expect(await createApi().decideCommand('5', 'always-allow')).toEqual({
    ok: false,
    failure: { kind: 'refused', status: 202, sentence: 'The server answered 202' },
  });
});

test.each(['allow', 'deny'] as const)('a decision that is refused: %s', async (decision) => {
  const sentence = 'This command no longer waits for a decision';
  answerWith(409, { error: sentence });
  expect(await createApi().decideCommand('5', decision)).toEqual({
    ok: false,
    failure: { kind: 'refused', status: 409, sentence, body: { error: sentence } },
  });
});

test('explaining gives the text', async () => {
  answerWith(200, { explanation: 'Deletes old.txt.' });
  expect(await createApi().explainCommand('5', true)).toEqual({
    ok: true,
    value: 'Deletes old.txt.',
  });
  const { address, options, headers } = sentRequest();
  expect(address).toBe('/api/commands/5/explanation');
  expect(options).toMatchObject({ method: 'POST', credentials: 'same-origin' });
  expect(options?.body).toBeUndefined();
  expect(Object.fromEntries(headers)).toEqual({ 'x-requested-with': 'XMLHttpRequest' });
});

test.each(['explainCommand', 'explainToolCall'] as const)(
  '%s pays for no second try by itself',
  async (name) => {
    answerWith(200, { explanation: 'Deletes old.txt.' });
    await createApi()[name]('5');
    expect(sentRequest().options?.body).toBe('{"skipIfFailed":true}');
  },
);

test('one whole step is read', async () => {
  const step: WholeToolCall = {
    id: '4',
    replyId: '2',
    parentToolCallId: null,
    name: 'Read',
    status: 'done',
    input: { file_path: '/srv/notes/groceries.md' },
    result: 'Bread, apples and tea',
  };
  answerWith(200, step);
  expect(await createApi().readToolCall('4')).toEqual({ ok: true, value: step });
  const { address, options } = sentRequest();
  expect(address).toBe('/api/tool-calls/4');
  expect(options).toMatchObject({ method: 'GET', credentials: 'same-origin' });
});

test('the command of a step is explained', async () => {
  answerWith(200, { explanation: 'Deletes old.txt.' });
  expect(await createApi().explainToolCall('4', true)).toEqual({
    ok: true,
    value: 'Deletes old.txt.',
  });
  const { address, options, headers } = sentRequest();
  expect(address).toBe('/api/tool-calls/4/explanation');
  expect(options).toMatchObject({ method: 'POST', credentials: 'same-origin' });
  expect(options?.body).toBeUndefined();
  expect(Object.fromEntries(headers)).toEqual({ 'x-requested-with': 'XMLHttpRequest' });
});

test('a command that was not explained is a refusal', async () => {
  const sentence = 'This command was not explained';
  answerWith(502, { error: sentence });
  expect(await createApi().explainCommand('5')).toEqual({
    ok: false,
    failure: { kind: 'refused', status: 502, sentence, body: { error: sentence } },
  });
});

test('a 401 means the login ended', async () => {
  answerWith(401, { error: 'Login needed' });
  expect(await createApi().listChats()).toEqual({ ok: false, failure: { kind: 'login-ended' } });
});

test('a redirect means the login ended', async () => {
  fetchFake.mockResolvedValueOnce(opaqueRedirect());
  expect(await createApi().checkLogin()).toEqual({ ok: false, failure: { kind: 'login-ended' } });
});

test('a failed fetch means no connection', async () => {
  fetchFake.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  expect(await createApi().listChats()).toEqual({ ok: false, failure: { kind: 'no-connection' } });
});

test('no answer within 20 seconds means no connection', async () => {
  fetchFake.mockImplementationOnce((_address, options) => rejectOnAbort(options?.signal));
  const settled = vi.fn();
  const answer = createApi().listChats();
  answer.then(settled);

  await vi.advanceTimersByTimeAsync(19_999);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(settled).toHaveBeenCalledWith({ ok: false, failure: { kind: 'no-connection' } });
});

test.each(['explainCommand', 'explainToolCall'] as const)(
  'an explanation may take a minute: %s',
  async (name) => {
    fetchFake.mockImplementationOnce((_address, options) => rejectOnAbort(options?.signal));
    const settled = vi.fn();
    createApi()[name]('5').then(settled);

    await vi.advanceTimersByTimeAsync(59_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledWith({ ok: false, failure: { kind: 'no-connection' } });
  },
);

test('an answer that stops partway counts against the same 20 seconds', async () => {
  fetchFake.mockImplementationOnce(async (_address, options) => {
    const response = new Response('');
    response.text = () => rejectOnAbort(options?.signal);
    return response;
  });
  const settled = vi.fn();
  createApi().listChats().then(settled);

  await vi.advanceTimersByTimeAsync(19_999);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(settled).toHaveBeenCalledWith({ ok: false, failure: { kind: 'no-connection' } });
});

test('an answered request leaves no timer behind', async () => {
  answerWith(200, { chats: [] });
  await createApi().listChats();
  expect(vi.getTimerCount()).toBe(0);
});

test('a refusal carries the status and the sentence of the server', async () => {
  const body = { error: 'This chat already has a reply running' };
  answerWith(409, body);
  expect(await createApi().sendMessage('7', 'Leeks?', 'send-1', SONNET, [])).toEqual({
    ok: false,
    failure: { kind: 'refused', status: 409, sentence: body.error, body },
  });
});

test.each([
  ['is empty', '', undefined],
  ['is not JSON', '<h1>Bad gateway</h1>', undefined],
  ['is null', 'null', null],
  ['has no error', '{}', {}],
  ['has an empty error', '{"error":""}', { error: '' }],
  ['has an error that is no sentence', '{"error":{"code":1}}', { error: { code: 1 } }],
])('a refusal whose body %s names the status', async (_case, text, body) => {
  fetchFake.mockResolvedValueOnce(new Response(text, { status: 502 }));
  expect(await createApi().listChats()).toEqual({
    ok: false,
    failure: { kind: 'refused', status: 502, sentence: 'The server answered 502', body },
  });
});

test.each([
  ['checkLogin', 200, {}],
  ['checkLogin', 200, { ok: false }],
  ['listChats', 200, {}],
  ['readChat', 200, { messages: null }],
  ['createChat', 201, {}],
  ['sendMessage', 202, {}],
  ['decideCommand', 202, {}],
  ['explainCommand', 200, {}],
  ['readToolCall', 200, {}],
  ['readToolCall', 200, null],
  ['explainToolCall', 200, {}],
] as const)('%s refuses a %i answer with the body %j', async (name, status, body) => {
  const api = createApi();
  const calls = {
    checkLogin: () => api.checkLogin(),
    listChats: () => api.listChats(),
    readChat: () => api.readChat('7'),
    createChat: () => api.createChat(),
    sendMessage: () => api.sendMessage('7', 'Leeks?', 'send-1', SONNET, []),
    decideCommand: () => api.decideCommand('5', 'allow'),
    explainCommand: () => api.explainCommand('5'),
    readToolCall: () => api.readToolCall('4'),
    explainToolCall: () => api.explainToolCall('4'),
  };
  vi.stubGlobal('location', { reload: () => {} });
  reloadOnceForLogin();
  answerWith(status, body);
  expect(await calls[name]()).toEqual({
    ok: false,
    failure: { kind: 'refused', status, sentence: `The server answered ${status}` },
  });
  expect(reloadOnceForLogin()).toBe(false);
});

test.each(['<h1>Hello</h1>', 'null'])(
  'a successful status with the body %s in place of the chats is a refusal',
  async (text) => {
    fetchFake.mockResolvedValueOnce(new Response(text, { status: 200 }));
    expect(await createApi().listChats()).toEqual({
      ok: false,
      failure: { kind: 'refused', status: 200, sentence: 'The server answered 200' },
    });
  },
);

const credit: Credit = {
  usedUsd: 41.2,
  sizeUsd: 200,
  cycleStart: '2026-12-01T00:00:00.000Z',
  cycleEnd: '2027-01-01T00:00:00.000Z',
};

test('clears a chat', async () => {
  answerWith(204);
  expect(await createApi().clearChat('7', '30')).toEqual({ ok: true, value: undefined });

  const { address, options } = sentRequest();
  expect(address).toBe('/api/chats/7/clear');
  expect(options?.method).toBe('POST');
  expect(options?.body).toBe('{"lastMessageId":"30"}');
});

test('a clear that is answered with a body is a refusal', async () => {
  answerWith(200, { ok: true });
  expect(await createApi().clearChat('7', '30')).toEqual({
    ok: false,
    failure: { kind: 'refused', status: 200, sentence: 'The server answered 200' },
  });
});

test('starts a compaction', async () => {
  answerWith(202, { replyId: '31' });
  expect(await createApi().compactChat('7', '30')).toEqual({ ok: true, value: '31' });

  const { address, options } = sentRequest();
  expect(address).toBe('/api/chats/7/compact');
  expect(options?.method).toBe('POST');
  expect(options?.body).toBe('{"lastMessageId":"30"}');
});

test('a compaction without a reply id is a refusal', async () => {
  answerWith(202, {});
  expect(await createApi().compactChat('7', '30')).toMatchObject({ ok: false });
});

test('reads the credit', async () => {
  answerWith(200, credit);
  expect(await createApi().readCredit()).toEqual({ ok: true, value: credit });

  const { address, options } = sentRequest();
  expect(address).toBe('/api/credit');
  expect(options?.method).toBe('GET');
});

test.each([
  ['the used amount is missing', { ...credit, usedUsd: undefined }],
  ['the used amount is a string', { ...credit, usedUsd: '41.2' }],
  ['the size is null', { ...credit, sizeUsd: null }],
  ['the start does not parse', { ...credit, cycleStart: 'soon' }],
  ['the end is missing', { ...credit, cycleEnd: undefined }],
  ['the end is a number', { ...credit, cycleEnd: 5 }],
])('a credit that is no number is refused: %s', async (_case, body) => {
  answerWith(200, body);
  expect(await createApi().readCredit()).toEqual({
    ok: false,
    failure: { kind: 'refused', status: 200, sentence: 'The server answered 200' },
  });
});

test('a credit that is no number is refused: an amount past the largest number', async () => {
  const text = JSON.stringify(credit).replace('41.2', '1e999');
  fetchFake.mockResolvedValueOnce(new Response(text, { status: 200 }));
  expect(await createApi().readCredit()).toMatchObject({ ok: false });
});

test.each([
  { isLate: true, lastGoodAt: '2026-12-26T02:41:00.000Z' },
  { isLate: true, lastGoodAt: null },
])('reads of the last backup %j', async (lastBackup) => {
  answerWith(200, lastBackup);
  expect(await createApi().readLastBackup()).toEqual({ ok: true, value: lastBackup });
  expect(sentRequest().address).toBe('/api/last-backup');
});

test.each([
  {},
  { isLate: 'no', lastGoodAt: null },
  { isLate: true },
  { isLate: true, lastGoodAt: 'soon' },
])('an answer that tells of no backup is refused: %j', async (body) => {
  answerWith(200, body);
  expect(await createApi().readLastBackup()).toMatchObject({ ok: false });
});

describe('a refused clear, compaction and credit', () => {
  const requests = {
    clearChat: () => createApi().clearChat('7', '30'),
    compactChat: () => createApi().compactChat('7', '30'),
    readCredit: () => createApi().readCredit(),
  };
  const names = ['clearChat', 'compactChat', 'readCredit'] as const;

  test.each(names)('%s: 401', async (name) => {
    answerWith(401, { error: 'Log in' });
    expect(await requests[name]()).toEqual({ ok: false, failure: { kind: 'login-ended' } });
  });

  test.each(names)('%s: 402 and 409', async (name) => {
    for (const status of [402, 409]) {
      const body = { error: 'This chat has nothing to compact' };
      answerWith(status, body);
      expect(await requests[name]()).toEqual({
        ok: false,
        failure: { kind: 'refused', status, sentence: body.error, body },
      });
    }
  });

  test.each(names)('%s: no answer', async (name) => {
    fetchFake.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await requests[name]()).toEqual({ ok: false, failure: { kind: 'no-connection' } });
  });
});

const picture: SentFile = { id: '5', name: 'leeks.png', mediaType: 'image/png', sizeBytes: 2_100 };

test('a message with files', async () => {
  answerWith(202, { replyId: '3' });
  const notes = { ...picture, id: '4', name: 'notes.txt' };
  await createApi().sendMessage('7', '', 'send-1', SONNET, [picture, notes]);
  // The server refuses a file with any other property.
  expect(JSON.parse(String(sentRequest().options?.body))).toEqual({
    text: '',
    sendId: 'send-1',
    model: 'sonnet',
    effort: 'medium',
    files: [
      { id: '5', name: 'leeks.png' },
      { id: '4', name: 'notes.txt' },
    ],
  });
});

test('a message without files has no files property', async () => {
  answerWith(202, { replyId: '3' });
  await createApi().sendMessage('7', 'Leeks?', 'send-1', SONNET, []);
  expect(JSON.parse(String(sentRequest().options?.body))).not.toHaveProperty('files');
});

const { name: _name, ...uploaded } = picture;

test("an upload's answer", async () => {
  const { request, bytes, answer } = startUpload();
  expect(request.open).toHaveBeenCalledExactlyOnceWith('POST', '/api/files');
  expect(Object.fromEntries(request.headers)).toEqual({
    'content-type': 'application/octet-stream',
    'x-requested-with': 'XMLHttpRequest',
  });
  expect(request.send).toHaveBeenCalledExactlyOnceWith(bytes);

  request.answer(201, JSON.stringify({ ...uploaded, other: true }));
  expect(await answer).toEqual({ ok: true, value: uploaded });
  expect(fetchFake).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test.each([
  { status: 201, body: uploaded, mayReload: true },
  { status: 415, body: { error: 'This picture cannot be read' }, mayReload: false },
])(
  'an upload answered with $status lets the page reload for a login: $mayReload',
  async (given) => {
    vi.stubGlobal('location', { reload: () => {} });
    reloadOnceForLogin();
    const { request, answer } = startUpload();
    request.answer(given.status, JSON.stringify(given.body));
    await answer;
    expect(reloadOnceForLogin()).toBe(given.mayReload);
  },
);

test.each([
  ['has no id', { ...uploaded, id: undefined }],
  ['has a number for an id', { ...uploaded, id: 5 }],
  ['has an id with a letter', { ...uploaded, id: '5a' }],
  ['has an id after a letter', { ...uploaded, id: 'a5' }],
  ['has no type', { ...uploaded, mediaType: undefined }],
  ['has an empty type', { ...uploaded, mediaType: '' }],
  ['has no size', { ...uploaded, sizeBytes: undefined }],
  ['has a size in words', { ...uploaded, sizeBytes: '2100' }],
])("an upload's answer that %s is a failure", async (_case, body) => {
  const { request, answer } = startUpload();
  request.answer(201, JSON.stringify(body));
  expect(await answer).toEqual({
    ok: false,
    failure: { kind: 'refused', status: 201, sentence: 'The server answered 201' },
  });
});

test('an upload reports its percent', () => {
  const { request, onProgress } = startUpload();
  // The third counts from the start again, as after a lost connection.
  for (const loaded of [4, 129, 50, 125, 996, 1000]) request.progress(loaded);
  expect(onProgress.mock.calls).toEqual([[12], [99], [100]]);
});

test('a refused upload keeps the sentence', async () => {
  const { request, answer } = startUpload();
  const sentence = 'This picture cannot be read';
  request.answer(415, JSON.stringify({ error: sentence }));
  expect(await answer).toEqual({
    ok: false,
    failure: { kind: 'refused', status: 415, sentence, body: { error: sentence } },
  });
});

test('an ended upload', async () => {
  const { request, answer, end } = startUpload();
  request.progress(500);
  end();
  expect(await answer).toEqual({ ok: false, failure: { kind: 'no-connection' } });
  expect(request.abort).toHaveBeenCalledOnce();
  expect(fetchFake).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test('an upload ended while the login is checked', async () => {
  fetchFake.mockReturnValueOnce(new Promise(() => {}));
  const { request, answer, end } = startUpload();
  request.onerror?.();
  end();
  expect(await answer).toEqual({ ok: false, failure: { kind: 'no-connection' } });
});

test('an upload that moves is not ended at 60 seconds', async () => {
  const { request, answer, settled } = startUpload();
  for (const loaded of [100, 200, 300]) {
    await vi.advanceTimersByTimeAsync(59_999);
    request.progress(loaded);
  }
  await vi.advanceTimersByTimeAsync(59_999);
  expect(settled).not.toHaveBeenCalled();
  expect(request.abort).not.toHaveBeenCalled();
  request.answer(201, JSON.stringify(uploaded));
  expect(await answer).toEqual({ ok: true, value: uploaded });
});

test.each([0, 990])('an upload that stands still for 60 seconds: %i of 1000', async (loaded) => {
  answerWith(200, { ok: true });
  const { request, settled } = startUpload();
  if (loaded > 0) request.progress(loaded);
  await vi.advanceTimersByTimeAsync(59_999);
  expect(request.abort).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(request.abort).toHaveBeenCalledOnce();
  expect(settled).toHaveBeenCalledWith({ ok: false, failure: { kind: 'no-connection' } });
  expect(sentRequest().address).toBe('/healthz');
});

describe('the login ends during an upload', () => {
  const loginEnded = { ok: false, failure: { kind: 'login-ended' } };

  test('a 401', async () => {
    const { request, answer } = startUpload();
    request.answer(401, JSON.stringify({ error: 'Login needed' }));
    expect(await answer).toEqual(loginEnded);
    expect(fetchFake).not.toHaveBeenCalled();
  });

  test('an upload without an answer', async () => {
    fetchFake.mockResolvedValueOnce(opaqueRedirect());
    const { request, answer } = startUpload();
    request.onerror?.();
    expect(await answer).toEqual(loginEnded);
    expect(sentRequest().address).toBe('/healthz');
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a lost connection is not a login that ended', async () => {
    fetchFake.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const { request, answer } = startUpload();
    request.onerror?.();
    expect(await answer).toEqual({ ok: false, failure: { kind: 'no-connection' } });
    expect(fetchFake).toHaveBeenCalledOnce();
  });
});

/** A file whose pieces the test sends, and which breaks off as `fetch` does when it is ended. */
function answerInPieces() {
  let sendPiece = (_piece: Uint8Array) => {};
  let finish = () => {};
  fetchFake.mockImplementationOnce(async (_address, options) => {
    const body = new ReadableStream({
      start(controller) {
        sendPiece = (piece) => controller.enqueue(piece);
        finish = () => controller.close();
        rejectOnAbort(options?.signal).catch((reason) => controller.error(reason));
      },
    });
    return new Response(body, { headers: { 'Content-Type': 'image/png' } });
  });
  return { sendPiece: (piece: Uint8Array) => sendPiece(piece), finish: () => finish() };
}

test('a file read back', async () => {
  const file = answerInPieces();
  const settled = vi.fn();
  const answer = createApi().readFile('5');
  answer.then(settled);
  // Bytes that are no text, in pieces that come slower than a minute together.
  for (const piece of [
    [0, 255],
    [137, 80],
  ]) {
    await vi.advanceTimersByTimeAsync(59_999);
    file.sendPiece(new Uint8Array(piece));
  }
  await vi.advanceTimersByTimeAsync(59_999);
  expect(settled).not.toHaveBeenCalled();
  file.finish();

  const read = await answer;
  if (!read.ok) throw new Error(`The file was not read: ${read.failure.kind}`);
  expect(read.value.type).toBe('image/png');
  expect([...new Uint8Array(await read.value.arrayBuffer())]).toEqual([0, 255, 137, 80]);
  const { address, options, headers } = sentRequest();
  expect(address).toBe('/api/files/5');
  expect(options).toMatchObject({ credentials: 'same-origin', redirect: 'manual' });
  expect(Object.fromEntries(headers)).toEqual({ 'x-requested-with': 'XMLHttpRequest' });
  expect(vi.getTimerCount()).toBe(0);
});

test('a file the server no longer has', async () => {
  const sentence = 'This file does not exist';
  answerWith(404, { error: sentence });
  expect(await createApi().readFile('5')).toEqual({
    ok: false,
    failure: { kind: 'refused', status: 404, sentence, body: { error: sentence } },
  });
});

test('a file asked for after the login ended', async () => {
  const loginEnded = { ok: false, failure: { kind: 'login-ended' } };
  answerWith(401, { error: 'Login needed' });
  expect(await createApi().readFile('5')).toEqual(loginEnded);
  fetchFake.mockResolvedValueOnce(opaqueRedirect());
  expect(await createApi().readFile('5')).toEqual(loginEnded);
});

test('a file asked for without an answer', async () => {
  fetchFake.mockImplementationOnce((_address, options) => rejectOnAbort(options?.signal));
  const settled = vi.fn();
  createApi().readFile('5').then(settled);
  await vi.advanceTimersByTimeAsync(59_999);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(settled).toHaveBeenCalledWith({ ok: false, failure: { kind: 'no-connection' } });
});

test('a file that stops partway', async () => {
  const file = answerInPieces();
  const settled = vi.fn();
  createApi().readFile('5').then(settled);
  await vi.advanceTimersByTimeAsync(30_000);
  file.sendPiece(new Uint8Array([137]));
  await vi.advanceTimersByTimeAsync(59_999);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(settled).toHaveBeenCalledWith({ ok: false, failure: { kind: 'no-connection' } });
});

const memory = {
  id: '12',
  text: 'Leeks are bought on Fridays.',
  kind: 'plan',
  isPinned: false,
  isReplaced: false,
  createdAt: '2026-01-05T09:30:00.000Z',
} as const;
const lists: ChatMemoryLists = {
  deleted: [memory],
  staying: [{ ...memory, id: '13', reason: 'Another chat holds it too.' }],
  olderVersionsNote: 'Older versions go with them.',
};
const save: MemorySave = {
  id: '4',
  replyId: '3',
  toolCallId: null,
  memoryId: '12',
  text: 'Leeks are bought on Fridays.',
  isRepeat: false,
  leftOut: ['endsOn'],
  replaced: [{ id: '9', text: null, wasPinned: true, isCurrent: false }],
  tookOverPin: true,
  state: 'current',
  replacedByText: null,
  canUndo: true,
  isPinned: false,
  isPinSuggested: true,
};

test.each([
  {
    name: 'readChatMemories',
    call: () => createApi().readChatMemories('7'),
    address: '/api/chats/7/memories',
    body: lists,
    value: lists,
  },
  {
    name: 'readMemorySaves',
    call: () => createApi().readMemorySaves('7'),
    address: '/api/chats/7/memory-saves',
    body: { memorySaves: [save] },
    value: [save],
  },
])('$name reads its route', async ({ call, address, body, value }) => {
  answerWith(200, body);
  expect(await call()).toEqual({ ok: true, value });

  const sent = sentRequest();
  expect(sent.address).toBe(address);
  expect(sent.options?.method).toBe('GET');
  expect(sent.options?.body).toBeUndefined();
});

test.each([
  {
    name: 'undoMemorySave',
    call: () => createApi().undoMemorySave('12', '4'),
    method: 'POST',
    address: '/api/memories/12/undo',
    sentBody: { saveId: '4' },
  },
  {
    name: 'setMemoryPinned on',
    call: () => createApi().setMemoryPinned('12', true),
    method: 'PUT',
    address: '/api/memories/12/pin',
    sentBody: { isPinned: true },
  },
  {
    name: 'setMemoryPinned off',
    call: () => createApi().setMemoryPinned('12', false),
    method: 'PUT',
    address: '/api/memories/12/pin',
    sentBody: { isPinned: false },
  },
  {
    name: 'deleteChat with a decision',
    call: () =>
      createApi().deleteChat('7', {
        deletedMemoryIds: ['12'],
        keptMemoryIds: ['13'],
        pinnedMemoryIds: [],
      }),
    method: 'DELETE',
    address: '/api/chats/7',
    sentBody: { deletedMemoryIds: ['12'], keptMemoryIds: ['13'], pinnedMemoryIds: [] },
  },
])('$name sends ids and no text', async ({ call, method, address, sentBody }) => {
  answerWith(204);
  expect(await call()).toEqual({ ok: true, value: undefined });

  const sent = sentRequest();
  expect(sent.address).toBe(address);
  expect(sent.options?.method).toBe(method);
  expect(JSON.parse(String(sent.options?.body))).toEqual(sentBody);
  expect(sent.headers.get('content-type')).toBe('application/json');
});

test('a refusal keeps its body', async () => {
  const changed = { error: 'The memories of this chat have changed', ...lists };
  answerWith(409, changed);
  expect(await createApi().deleteChat('7')).toEqual({
    ok: false,
    failure: { kind: 'refused', status: 409, sentence: changed.error, body: changed },
  });

  const undone = { error: 'Already undone.', refused: 'already_undone' };
  answerWith(409, undone);
  expect(await createApi().undoMemorySave('12', '4')).toMatchObject({
    failure: { body: undone },
  });

  fetchFake.mockResolvedValueOnce(new Response('<h1>Bad gateway</h1>', { status: 502 }));
  const answer = await createApi().readChatMemories('7');
  expect(answer).toHaveProperty('failure.body', undefined);
});

test.each(['person', 'project', 'preference', 'plan', 'decision'] as const)(
  'a memory of the kind %s is read',
  async (kind) => {
    const body = { ...lists, deleted: [{ ...memory, kind }] };
    answerWith(200, body);
    expect(await createApi().readChatMemories('7')).toEqual({ ok: true, value: body });
  },
);

test.each(['current', 'undone', 'replaced', 'gone'] as const)(
  'a save in the state %s is read',
  async (state) => {
    answerWith(200, { memorySaves: [{ ...save, state }] });
    expect(await createApi().readMemorySaves('7')).toEqual({
      ok: true,
      value: [{ ...save, state }],
    });
  },
);

const lostLists: [string, unknown][] = [
  ['nothing', {}],
  ['null', null],
  ['no deleted list', { ...lists, deleted: undefined }],
  ['a staying list that is no list', { ...lists, staying: {} }],
  ['no note', { ...lists, olderVersionsNote: undefined }],
  ['an empty entry', { ...lists, deleted: [memory, null] }],
  ['a staying entry without a reason', { ...lists, staying: [memory] }],
  ...Object.keys(memory).map((field): [string, unknown] => [
    `an entry without ${field}`,
    { ...lists, deleted: [memory, { ...memory, [field]: undefined }] },
  ]),
  ['a kind that is none', { ...lists, deleted: [{ ...memory, kind: 'recipe' }] }],
  ['a date that is none', { ...lists, deleted: [{ ...memory, createdAt: 'soon' }] }],
];
const [replaced] = save.replaced;
const lostSaves: [string, unknown][] = [
  ['nothing', {}],
  ['null', null],
  ['an empty save', { memorySaves: [save, null] }],
  ...Object.keys(save).map((field): [string, unknown] => [
    `a save without ${field}`,
    { memorySaves: [save, { ...save, [field]: undefined }] },
  ]),
  ...Object.keys(replaced ?? {}).map((field): [string, unknown] => [
    `a replaced memory without ${field}`,
    { memorySaves: [{ ...save, replaced: [{ ...replaced, [field]: undefined }] }] },
  ]),
  ['an empty replaced memory', { memorySaves: [{ ...save, replaced: [null] }] }],
  ['a state that is none', { memorySaves: [{ ...save, state: 'kept' }] }],
  ['a left out member that is no word', { memorySaves: [{ ...save, leftOut: [1] }] }],
  ['a number for a step', { memorySaves: [{ ...save, toolCallId: 5 }] }],
];

describe('a list of another shape is no answer', () => {
  const lost = {
    ok: false,
    failure: { kind: 'refused', status: 200, sentence: 'The server answered 200' },
  };

  test.each(lostLists)('the lists of a chat with %s', async (_case, body) => {
    answerWith(200, body);
    expect(await createApi().readChatMemories('7')).toEqual(lost);
  });

  test.each(lostSaves)('the saves of a chat with %s', async (_case, body) => {
    answerWith(200, body);
    expect(await createApi().readMemorySaves('7')).toEqual(lost);
  });
});
