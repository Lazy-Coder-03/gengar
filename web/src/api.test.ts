import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createApi, isChatGone } from './api.ts';
import { reloadOnceForLogin } from './login-ended.ts';
import type {
  AlwaysAllowedCommand,
  ChatMessage,
  ChatSummary,
  Choice,
  Credit,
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
    failure: { kind: 'refused', status, sentence },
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
    await createApi().sendMessage('7', 'Leeks?', 'send-1', choice);
    expect(JSON.parse(String(sentRequest().options?.body))).toMatchObject(choice);
  },
);

test('sendMessage sends the text and its sendId as JSON', async () => {
  answerWith(202, { replyId: '3' });
  expect(await createApi().sendMessage('7', 'Leeks?', 'send-1', SONNET)).toEqual({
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
    failure: { kind: 'refused', status: 409, sentence },
  });
});

test('explaining gives the text', async () => {
  answerWith(200, { explanation: 'Deletes old.txt.' });
  expect(await createApi().explainCommand('5')).toEqual({ ok: true, value: 'Deletes old.txt.' });
  const { address, options, headers } = sentRequest();
  expect(address).toBe('/api/commands/5/explanation');
  expect(options).toMatchObject({ method: 'POST', credentials: 'same-origin' });
  expect(options?.body).toBeUndefined();
  expect(Object.fromEntries(headers)).toEqual({ 'x-requested-with': 'XMLHttpRequest' });
});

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
  expect(await createApi().explainToolCall('4')).toEqual({ ok: true, value: 'Deletes old.txt.' });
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
    failure: { kind: 'refused', status: 502, sentence },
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
  answerWith(409, { error: 'This chat already has a reply running' });
  expect(await createApi().sendMessage('7', 'Leeks?', 'send-1', SONNET)).toEqual({
    ok: false,
    failure: { kind: 'refused', status: 409, sentence: 'This chat already has a reply running' },
  });
});

test.each([
  ['is empty', ''],
  ['is not JSON', '<h1>Bad gateway</h1>'],
  ['is null', 'null'],
  ['has no error', '{}'],
  ['has an empty error', '{"error":""}'],
  ['has an error that is no sentence', '{"error":{"code":1}}'],
])('a refusal whose body %s names the status', async (_case, text) => {
  fetchFake.mockResolvedValueOnce(new Response(text, { status: 502 }));
  expect(await createApi().listChats()).toEqual({
    ok: false,
    failure: { kind: 'refused', status: 502, sentence: 'The server answered 502' },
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
    sendMessage: () => api.sendMessage('7', 'Leeks?', 'send-1', SONNET),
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
  expect(await createApi().clearChat('7')).toEqual({ ok: true, value: undefined });

  const { address, options } = sentRequest();
  expect(address).toBe('/api/chats/7/clear');
  expect(options?.method).toBe('POST');
  expect(options?.body).toBeUndefined();
});

test('a clear that is answered with a body is a refusal', async () => {
  answerWith(200, { ok: true });
  expect(await createApi().clearChat('7')).toEqual({
    ok: false,
    failure: { kind: 'refused', status: 200, sentence: 'The server answered 200' },
  });
});

test('starts a compaction', async () => {
  answerWith(202, { replyId: '31' });
  expect(await createApi().compactChat('7')).toEqual({ ok: true, value: '31' });

  const { address, options } = sentRequest();
  expect(address).toBe('/api/chats/7/compact');
  expect(options?.method).toBe('POST');
  expect(options?.body).toBeUndefined();
});

test('a compaction without a reply id is a refusal', async () => {
  answerWith(202, {});
  expect(await createApi().compactChat('7')).toMatchObject({ ok: false });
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

describe('a refused clear, compaction and credit', () => {
  const requests = {
    clearChat: () => createApi().clearChat('7'),
    compactChat: () => createApi().compactChat('7'),
    readCredit: () => createApi().readCredit(),
  };
  const names = ['clearChat', 'compactChat', 'readCredit'] as const;

  test.each(names)('%s: 401', async (name) => {
    answerWith(401, { error: 'Log in' });
    expect(await requests[name]()).toEqual({ ok: false, failure: { kind: 'login-ended' } });
  });

  test.each(names)('%s: 402 and 409', async (name) => {
    for (const status of [402, 409]) {
      answerWith(status, { error: 'This chat has nothing to compact' });
      expect(await requests[name]()).toEqual({
        ok: false,
        failure: { kind: 'refused', status, sentence: 'This chat has nothing to compact' },
      });
    }
  });

  test.each(names)('%s: no answer', async (name) => {
    fetchFake.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await requests[name]()).toEqual({ ok: false, failure: { kind: 'no-connection' } });
  });
});
