import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { isChatGone } from './api.ts';
import { chatFiguresFrom } from './chat-figures.ts';
import { createDrafts } from './drafts.ts';
import { memorySave as save } from './memory-saves-test-answers.ts';
import type {
  Answer,
  Api,
  ChatMessage,
  Choice,
  Command,
  Decision,
  Draft,
  MemorySave,
  ReplyStreamListener,
  SentFile,
  ToolCall,
  WholeToolCall,
} from './types.ts';
import { useChat } from './use-chat.ts';

const NO_CONNECTION_NOTICE =
  'Not sent: no connection to the server. Your message is still here. Press Send to try again.';
const BUSY_NOTICE = 'Not sent: this chat has a reply running. Your message is still here.';
const STOP_NOTICE = 'Not stopped: no connection to the server. Press Stop to try again.';

const SONNET: Choice = { model: 'sonnet', effort: 'medium' };
const OPUS: Choice = { model: 'opus', effort: 'high' };

const noConnection: Answer<never> = { ok: false, failure: { kind: 'no-connection' } };
const loginEnded: Answer<never> = { ok: false, failure: { kind: 'login-ended' } };

type FakeStream = {
  replyId: string;
  after: number;
  listener: ReplyStreamListener;
  isClosed: boolean;
};

let server: ReturnType<typeof fakeServer>;
let streams: FakeStream[] = [];
let unmountAll: (() => void)[] = [];
let sendIdsMade = 0;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  server = fakeServer();
  streams = [];
  unmountAll = [];
  sendIdsMade = 0;
});

afterEach(() => {
  for (const unmount of unmountAll) unmount();
  expect(openStreams()).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** A route whose requests wait until the test answers them, the oldest first. */
function fakeRoute<Value>() {
  const waiting: ((answer: Answer<Value>) => void)[] = [];
  const ask = vi.fn<(...sent: unknown[]) => Promise<Answer<Value>>>(
    () => new Promise((resolve) => waiting.push(resolve)),
  );
  async function answer(given: Answer<Value>) {
    const resolve = waiting.shift();
    if (!resolve) throw new Error('No request is waiting for an answer');
    await act(async () => resolve(given));
  }
  return { ask, answer, waiting };
}

function fakeServer() {
  return {
    readChat: fakeRoute<ChatMessage[]>(),
    createChat: fakeRoute<string>(),
    clearChat: fakeRoute<undefined>(),
    compactChat: fakeRoute<string>(),
    sendMessage: fakeRoute<string>(),
    stopReply: fakeRoute<undefined>(),
    decideCommand: fakeRoute<string | undefined>(),
    explainCommand: fakeRoute<string>(),
    readToolCall: fakeRoute<WholeToolCall>(),
    explainToolCall: fakeRoute<string>(),
    // Answers at once, unless a test holds the answers back.
    readMemorySaves: vi.fn<Api['readMemorySaves']>(async () => ok([])),
  };
}

function ok<Value>(value: Value): Answer<Value> {
  return { ok: true, value };
}

function refused(status: number, sentence: string): Answer<never> {
  return { ok: false, failure: { kind: 'refused', status, sentence } };
}

function openStreams() {
  return streams.filter((stream) => !stream.isClosed);
}

/** The one open stream. */
function stream(): FakeStream {
  const [open, ...others] = openStreams();
  if (!open || others.length > 0) {
    throw new Error(`Expected one open stream, found ${openStreams().length}`);
  }
  return open;
}

function openChat(chatId?: string, { reactStrictMode = false } = {}) {
  const onChatCreated = vi.fn();
  const onChatListChanged = vi.fn();
  const onLostActDone = vi.fn();
  const onNewChatMade = vi.fn();
  const onMadeChatGone = vi.fn();
  const onLoginEnded = vi.fn();
  const onAlwaysAllowed = vi.fn();
  const onChoiceSpent = vi.fn();
  const drafts = createDrafts();
  const view = renderHook(
    (props: { chatId: string | undefined }) =>
      useChat(props.chatId, {
        api: {
          checkLogin: () => Promise.reject(new Error('Only the stream checks the login')),
          listChats: () => Promise.reject(new Error('Only the chat list reads the chats')),
          archiveChat: () => Promise.reject(new Error('Only the chat list moves chats')),
          unarchiveChat: () => Promise.reject(new Error('Only the chat list moves chats')),
          deleteChat: () => Promise.reject(new Error('Only the delete question deletes chats')),
          clearChat: server.clearChat.ask,
          compactChat: server.compactChat.ask,
          readCredit: () => Promise.reject(new Error('Only the context sheet reads the credit')),
          readLastBackup: () => Promise.reject(new Error('Only the page reads the last backup')),
          readChat: server.readChat.ask,
          createChat: server.createChat.ask,
          sendMessage: server.sendMessage.ask,
          uploadFile: () => {
            throw new Error('No test here has a file');
          },
          readFile: () => Promise.reject(new Error('No test here has a file')),
          stopReply: server.stopReply.ask,
          decideCommand: server.decideCommand.ask,
          explainCommand: server.explainCommand.ask,
          listAlwaysAllowedCommands: () =>
            Promise.reject(new Error('Only the chat list reads the always allowed commands')),
          removeAlwaysAllowedCommand: () =>
            Promise.reject(new Error('Only the chat list removes an always allowed command')),
          readToolCall: server.readToolCall.ask,
          explainToolCall: server.explainToolCall.ask,
          readChatMemories: () =>
            Promise.reject(new Error('Only the delete question reads the memories')),
          readMemorySaves: server.readMemorySaves,
          undoMemorySave: () => Promise.reject(new Error('No test here has a save')),
          setMemoryPinned: () => Promise.reject(new Error('No test here has a save')),
        },
        openReplyStream(replyId, after, listener) {
          const opened: FakeStream = { replyId, after, listener, isClosed: false };
          streams.push(opened);
          return () => {
            opened.isClosed = true;
          };
        },
        drafts,
        newSendId() {
          sendIdsMade += 1;
          return `send-${sendIdsMade}`;
        },
        onChatCreated,
        onChatListChanged,
        onLostActDone,
        onNewChatMade,
        onMadeChatGone,
        onLoginEnded,
        onAlwaysAllowed,
        onChoiceSpent,
      }),
    { initialProps: { chatId }, reactStrictMode },
  );
  unmountAll.push(view.unmount);
  return {
    get now() {
      return view.result.current;
    },
    onChatCreated,
    onChatListChanged,
    onLostActDone,
    onNewChatMade,
    onMadeChatGone,
    onLoginEnded,
    onAlwaysAllowed,
    onChoiceSpent,
    unmount: view.unmount,
    goTo: (next?: string) => view.rerender({ chatId: next }),
    type: (text: string) => act(() => view.result.current.setText(text)),
    send: (choice = SONNET) => press(() => view.result.current.send(choice)),
    stop: () => press(() => view.result.current.stop()),
    clear: () => press(() => view.result.current.clear()),
    compact: () => press(() => view.result.current.compact()),
    followReply: (id: string) => press(() => view.result.current.followReply(id)),
    retryLoad: () => press(() => view.result.current.retryLoad()),
    readAgain: (goneIsTold?: boolean) => press(() => view.result.current.readAgain(goneIsTold)),
    retryCommandRead: () => press(() => view.result.current.retryCommandRead()),
    decide: (id: string, decision: Decision) =>
      press(() => view.result.current.decide(id, decision)),
    askExplanation: (id: string) => press(() => view.result.current.askExplanation(id)),
    openStep: (id: string) => press(() => view.result.current.openStepExplanation(id)),
    askStep: (id: string) => press(() => view.result.current.askStepExplanation(id)),
    dropDeletedChat: (id: string) => press(() => view.result.current.dropDeletedChat(id)),
  };
}

/** A chat that has loaded with these messages. */
async function openLoaded(chatId: string, messages: ChatMessage[] = []) {
  const chat = openChat(chatId);
  await server.readChat.answer(ok(messages));
  return chat;
}

function sent(id: string, text: string, sendId: string | null = null): ChatMessage {
  return {
    id,
    role: 'user',
    text,
    status: null,
    error: null,
    lastEventNumber: null,
    sendId,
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
}

function reply(
  id: string,
  text: string,
  status: ChatMessage['status'],
  lastEventNumber = 0,
): ChatMessage {
  return { ...sent(id, text), role: 'assistant', status, lastEventNumber };
}

function emit(event: (listener: ReplyStreamListener) => void) {
  const { listener } = stream();
  act(() => event(listener));
}

/** Does not wait for the answer that the press asks for. */
function press(button: () => void) {
  return act(async () => {
    button();
  });
}

async function wait(milliseconds: number) {
  await act(async () => vi.advanceTimersByTime(milliseconds));
}

function shown(chat: ReturnType<typeof openChat>) {
  return chat.now.messages.map(({ text }) => text);
}

/** The owner's words are in the box or in the list, never in neither and never in both. */
function placeOf(chat: ReturnType<typeof openChat>, text: string) {
  const inBox = chat.now.text === text;
  const inList = shown(chat).filter((shownText) => shownText === text).length;
  if (inBox && inList === 0) return 'box';
  if (!inBox && inList === 1) return 'list';
  throw new Error(`in the box: ${inBox}, times in the list: ${inList}`);
}

// Loading

test('a chat loads its messages', async () => {
  const chat = openChat('7');
  expect(chat.now).toMatchObject({ state: 'loading', chatKey: '7', messages: [], phase: 'idle' });
  expect(server.readChat.ask).toHaveBeenCalledExactlyOnceWith('7');
  const failed = { ...reply('2', '', 'failed'), error: 'The model is busy' };
  const none = { error: null, files: [], toolCalls: [], commands: [] };
  const busy = { ...none, error: 'The model is busy' };
  const files = [{ id: '5', name: 'leeks.png', mediaType: 'image/png', sizeBytes: 2_100 }];
  await server.readChat.answer(ok([{ ...sent('1', 'Leeks?'), files }, failed]));
  expect(chat.now).toMatchObject({ state: 'loaded', phase: 'idle', announcement: '' });
  expect(chat.now.messages).toEqual([
    {
      id: '1',
      key: '1',
      role: 'user',
      text: 'Leeks?',
      readLength: 6,
      status: null,
      ...none,
      files,
    },
    { id: '2', key: '2', role: 'assistant', text: '', readLength: 0, status: 'failed', ...busy },
  ]);
  expect(openStreams()).toHaveLength(0);
  expect(chat.now.sentCount).toBe(0);
});

test('a running reply shows its saved text at once and goes on from its last event', async () => {
  const chat = await openLoaded('7', [sent('1', 'Leeks?'), reply('2', 'Make ', 'running', 4)]);
  expect(shown(chat)).toEqual(['Leeks?', 'Make ']);
  expect(chat.now).toMatchObject({ phase: 'running', announcement: 'Replying' });
  expect(stream()).toMatchObject({ replyId: '2', after: 4 });

  emit((listener) => listener.onText('a '));
  emit((listener) => listener.onText('soup.'));
  expect(shown(chat)).toEqual(['Leeks?', 'Make a soup.']);
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  expect(chat.now.messages[1]).toMatchObject({ text: 'Make a soup.', status: 'done' });
  expect(chat.now).toMatchObject({ phase: 'idle', announcement: 'Reply finished' });
  expect(openStreams()).toHaveLength(0);
});

test.each([
  ['stopped', undefined, 'Reply stopped'],
  ['failed', 'The model is busy', 'Reply stopped'],
  ['interrupted', undefined, 'Reply stopped'],
] as const)('a reply that ends as %s', async (status, error, announcement) => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
  emit((listener) => listener.onFinished({ status, error, saved: true }));
  expect(chat.now.messages[0]).toMatchObject({ text: 'Make ', status, error: error ?? null });
  expect(chat.now.announcement).toBe(announcement);
});

test('a reply whose end was not saved says so', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
  emit((listener) => listener.onFinished({ status: 'failed', error: 'Lost', saved: false }));
  expect(chat.now.messages[0]).toMatchObject({ status: 'end-not-saved', error: 'Lost' });
  expect(chat.now.phase).toBe('idle');
});

test('a chat that does not exist is missing', async () => {
  const chat = openChat('7');
  await server.readChat.answer(refused(404, 'This chat does not exist'));
  chat.type('Leeks?');
  expect(chat.now).toMatchObject({ state: 'missing', canSend: false, notice: undefined });
});

test.each([noConnection, refused(500, 'Something went wrong on the server')])(
  'a chat that did not load is loaded again when asked: %j',
  async (failure) => {
    const chat = openChat('7');
    await server.readChat.answer(failure);
    expect(chat.now.state).toBe('failed');
    await wait(60_000);
    expect(server.readChat.ask).toHaveBeenCalledTimes(1);

    await chat.retryLoad();
    expect(chat.now.state).toBe('loading');
    await chat.retryLoad();
    expect(server.readChat.ask).toHaveBeenCalledTimes(2);
    await server.readChat.answer(ok([sent('1', 'Leeks?')]));
    expect(chat.now.state).toBe('loaded');
    await chat.retryLoad();
    expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  },
);

test('the new chat asks the server nothing', () => {
  const chat = openChat();
  expect(chat.now).toMatchObject({ state: 'new', messages: [], text: '' });
  expect(server.readChat.ask).not.toHaveBeenCalled();
});

test('React running each effect twice leaves one load and one stream', async () => {
  const chat = openChat('7', { reactStrictMode: true });
  await server.readChat.answer(ok([sent('0', 'late')]));
  expect(chat.now.state).toBe('loading');
  await server.readChat.answer(ok([reply('2', 'Make ', 'running')]));
  expect(stream().replyId).toBe('2');
  expect(shown(chat)).toEqual(['Make ']);
});

// Drafts and sending

test('text is kept from the first letter and comes back with its chat', async () => {
  const chat = await openLoaded('7');
  chat.type('L');
  expect(createDrafts().read('7')).toEqual({ text: 'L' });
  chat.type('');
  expect(localStorage.getItem('gengar.draft.7')).toBeNull();
  chat.type('Leeks?');

  chat.goTo('8');
  expect(chat.now.text).toBe('');
  chat.type('Rice?');
  chat.goTo('7');
  expect(chat.now.text).toBe('Leeks?');
  expect(createDrafts().read('8')).toEqual({ text: 'Rice?' });
});

test('a message stands in the chat from the press, and once after the answer', async () => {
  const chat = await openLoaded('7', [sent('1', 'Hello'), reply('2', 'Hi.', 'done')]);
  chat.type('Leeks?');
  await chat.send();
  expect(server.sendMessage.ask).toHaveBeenCalledExactlyOnceWith(
    '7',
    'Leeks?',
    'send-1',
    SONNET,
    [],
  );
  expect(chat.now).toMatchObject({ phase: 'sending', canSend: false, sentCount: 1, text: '' });
  expect(placeOf(chat, 'Leeks?')).toBe('list');
  expect(shown(chat)).toEqual(['Hello', 'Hi.', 'Leeks?', '']);
  expect(chat.now.messages[3]).toMatchObject({ role: 'assistant', status: 'running' });
  expect(chat.now.arrivingKeys).toEqual(chat.now.messages.slice(2).map(({ key }) => key));
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?', sendId: 'send-1', choice: SONNET });

  await server.sendMessage.answer(ok('4'));
  expect(placeOf(chat, 'Leeks?')).toBe('list');
  expect(chat.now).toMatchObject({ phase: 'running', sentCount: 1, announcement: 'Replying' });
  expect(shown(chat)).toEqual(['Hello', 'Hi.', 'Leeks?', '']);
  expect(chat.now.messages[2]).toMatchObject({ role: 'user', status: null });
  expect(chat.now.messages[3]).toMatchObject({ id: '4', role: 'assistant', status: 'running' });
  expect(stream()).toMatchObject({ replyId: '4', after: 0 });
  expect(localStorage.getItem('gengar.draft.7')).toBeNull();
  expect(chat.onChatCreated).not.toHaveBeenCalled();
});

test('two presses in one moment send once', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await act(async () => {
    chat.now.send(SONNET);
    chat.now.send(SONNET);
  });
  expect(server.sendMessage.ask).toHaveBeenCalledTimes(1);
});

test('same sendId for the same text', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(refused(500, 'Something went wrong on the server'));
  await server.readChat.answer(ok([]));
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(refused(500, 'Something went wrong on the server'));
  await server.readChat.answer(ok([]));
  chat.unmount();

  const reopened = await openLoaded('7');
  await reopened.send();
  await server.sendMessage.answer(refused(500, 'Something went wrong on the server'));
  await server.readChat.answer(ok([]));
  reopened.type('Leeks and rice?');
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks and rice?' });
  await reopened.send();
  expect(server.sendMessage.ask.mock.calls).toEqual([
    ['7', 'Leeks?', 'send-1', SONNET, []],
    ['7', 'Leeks?', 'send-1', SONNET, []],
    ['7', 'Leeks?', 'send-1', SONNET, []],
    ['7', 'Leeks and rice?', 'send-2', SONNET, []],
  ]);
  await server.sendMessage.answer(ok('2'));
});

test('while a message is on its way, setText changes nothing', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  chat.type('Rice?');
  expect(chat.now.text).toBe('');
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?', sendId: 'send-1', choice: SONNET });
  await server.sendMessage.answer(ok('2'));
  expect(shown(chat)).toEqual(['Leeks?', '']);
  expect(chat.now.text).toBe('');
  expect(localStorage.getItem('gengar.draft.7')).toBeNull();
});

test('an accepted send leaves a newer text of another tab alone', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  createDrafts().write('7', { text: 'typed in another tab' });
  await server.sendMessage.answer(ok('2'));
  expect(placeOf(chat, 'Leeks?')).toBe('list');
  expect(createDrafts().read('7')).toEqual({ text: 'typed in another tab' });
});

// New chats

test('a new chat is made once', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  expect(server.createChat.ask).not.toHaveBeenCalled();
  await chat.send();
  expect(createDrafts().read('new')).toEqual({ text: 'Leeks?', sendId: 'send-1', choice: SONNET });
  expect(server.sendMessage.ask).not.toHaveBeenCalled();

  let draftWhenSent = {};
  server.sendMessage.ask.mockImplementationOnce(() => {
    draftWhenSent = createDrafts().read('new');
    return Promise.resolve(refused(503, 'The server is shutting down'));
  });
  await server.createChat.answer(ok('9'));
  expect(draftWhenSent).toEqual({
    text: 'Leeks?',
    sendId: 'send-1',
    choice: SONNET,
    chatId: '9',
  });
  expect(chat.now).toMatchObject({ state: 'new', text: 'Leeks?' });
  expect(chat.onChatCreated).not.toHaveBeenCalled();

  chat.type('');
  expect(createDrafts().read('new')).toEqual({ text: '', chatId: '9' });
  chat.type('Rice?');
  expect(createDrafts().read('new')).toEqual({ text: 'Rice?', chatId: '9' });
  await chat.send();
  expect(server.sendMessage.ask).toHaveBeenLastCalledWith('9', 'Rice?', 'send-2', SONNET, []);
  await server.sendMessage.answer(ok('2'));
  expect(server.createChat.ask).toHaveBeenCalledTimes(1);
  expect(chat.onChatCreated).toHaveBeenCalledExactlyOnceWith('9');
  expect(chat.now).toMatchObject({ state: 'loaded', sentCount: 2 });
  expect(localStorage.getItem('gengar.draft.new')).toBeNull();
});

test('an accepted first send leaves a newer text of another tab alone', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  await server.createChat.answer(ok('9'));
  createDrafts().write('new', { text: 'typed in another tab' });
  await server.sendMessage.answer(ok('2'));
  expect(placeOf(chat, 'Leeks?')).toBe('list');
  expect(createDrafts().read('new')).toEqual({ text: 'typed in another tab' });
});

test('a new chat that could not be made is tried again', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  await server.createChat.answer(noConnection);
  expect(chat.now).toMatchObject({ state: 'new', phase: 'idle', text: 'Leeks?' });
  expect(chat.now.notice).toEqual({ text: NO_CONNECTION_NOTICE });
  expect(server.readChat.ask).not.toHaveBeenCalled();
  await chat.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(ok('2'));
  expect(server.sendMessage.ask).toHaveBeenCalledExactlyOnceWith(
    '9',
    'Leeks?',
    'send-1',
    SONNET,
    [],
  );
  expect(server.readChat.ask).not.toHaveBeenCalled();
});

test('a lost first answer makes no second chat', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(noConnection);
  chat.unmount();

  const reopened = openChat();
  expect(reopened.now).toMatchObject({ state: 'new', text: 'Leeks?', canSend: true });
  expect(server.readChat.ask).toHaveBeenLastCalledWith('9');
  await server.readChat.answer(ok([]));
  expect(reopened.now).toMatchObject({ state: 'new', text: 'Leeks?' });
  await reopened.send();
  expect(server.sendMessage.ask).toHaveBeenLastCalledWith('9', 'Leeks?', 'send-1', SONNET, []);
  await server.sendMessage.answer(ok('2'));
  expect(server.createChat.ask).toHaveBeenCalledTimes(1);
  expect(reopened.onChatCreated).toHaveBeenCalledExactlyOnceWith('9');
});

test('a new chat opens as the chat its lost first send made', async () => {
  createDrafts().write('new', { text: 'Leeks?', sendId: 'send-0', chatId: '9' });
  const chat = openChat();
  await server.readChat.answer(
    ok([sent('1', 'Leeks?', 'send-0'), reply('2', 'Make ', 'running', 3)]),
  );
  expect(chat.now).toMatchObject({ state: 'loaded', phase: 'running', text: '' });
  expect(placeOf(chat, 'Leeks?')).toBe('list');
  expect(stream()).toMatchObject({ replyId: '2', after: 3 });
  expect(chat.onChatCreated).toHaveBeenCalledExactlyOnceWith('9');
  expect(localStorage.getItem('gengar.draft.new')).toBeNull();
  expect(localStorage.getItem('gengar.draft.9')).toBeNull();
});

test('text changed after a lost first send moves to the chat that send made', async () => {
  createDrafts().write('new', { text: 'Rice?', chatId: '9' });
  const chat = openChat();
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-0'), reply('2', 'Soup.', 'done')]));
  expect(chat.now).toMatchObject({ state: 'loaded', text: 'Rice?' });
  expect(shown(chat)).toEqual(['Leeks?', 'Soup.']);
  expect(createDrafts().read('9')).toEqual({ text: 'Rice?' });
  expect(localStorage.getItem('gengar.draft.new')).toBeNull();
});

test('a box emptied after a lost first send leaves the new chat free', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(noConnection);
  chat.type('');
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', 'Soup.', 'done')]));
  expect(chat.onChatCreated).toHaveBeenCalledExactlyOnceWith('9');
  expect(localStorage.getItem('gengar.draft.new')).toBeNull();

  chat.goTo('9');
  chat.goTo();
  expect(chat.now).toMatchObject({ state: 'new', text: '' });
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
});

test('a first send tried again while its chat is made makes one message', async () => {
  const left = openChat();
  left.type('Leeks?');
  await left.send();
  left.unmount();
  const chat = openChat();
  await chat.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(ok('2'));
  expect(localStorage.getItem('gengar.draft.new')).toBeNull();
  await server.createChat.answer(ok('10'));
  await server.sendMessage.answer(ok('2'));
  expect(server.sendMessage.ask.mock.calls).toEqual([
    ['9', 'Leeks?', 'send-1', SONNET, []],
    ['9', 'Leeks?', 'send-1', SONNET, []],
  ]);
  expect(chat.onChatCreated).toHaveBeenCalledExactlyOnceWith('9');
  expect(localStorage.getItem('gengar.draft.new')).toBeNull();
});

test('a made chat that is gone is not used again for the same words', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(refused(404, 'This chat does not exist'));
  chat.type('Leeks');
  chat.type('Leeks?');
  await chat.send();
  await server.createChat.answer(ok('10'));
  expect(server.sendMessage.ask).toHaveBeenLastCalledWith('10', 'Leeks?', 'send-2', SONNET, []);
  await server.sendMessage.answer(ok('2'));
});

test('text waiting in the made chat is shown when the new chat becomes it', async () => {
  createDrafts().write('new', { text: 'Leeks?', sendId: 'send-0', chatId: '9' });
  createDrafts().write('9', { text: 'And rice?' });
  const chat = openChat();
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-0'), reply('2', 'Soup.', 'done')]));
  expect(chat.now.text).toBe('And rice?');
  expect(createDrafts().read('9')).toEqual({ text: 'And rice?' });
});

test.each(['', 'Pie?'])(
  'a text that waits in the made chat but arrived is not shown again beside %j',
  async (text) => {
    createDrafts().write('new', { text, chatId: '9' });
    createDrafts().write('9', { text: 'Leeks?', sendId: 'send-0' });
    const chat = openChat();
    await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-0'), reply('2', 'Soup.', 'done')]));
    expect(shown(chat)).toEqual(['Leeks?', 'Soup.']);
    expect(chat.now.text).toBe(text);
    expect(createDrafts().read('9')).toEqual({ text });
  },
);

test('a text that waits in the made chat but arrived leaves the box after a send', async () => {
  createDrafts().write('new', { text: 'Pie?', chatId: '9' });
  createDrafts().write('9', { text: 'Leeks?', sendId: 'send-0' });
  const chat = openChat();
  await chat.send();
  await server.sendMessage.answer(ok('4'));
  await server.readChat.answer(noConnection);
  await server.readChat.answer(
    ok([
      sent('1', 'Leeks?', 'send-0'),
      reply('2', 'Soup.', 'done'),
      sent('3', 'Pie?', 'send-1'),
      reply('4', '', 'running'),
    ]),
  );
  expect(placeOf(chat, 'Leeks?')).toBe('list');
  expect(chat.now.text).toBe('');
  expect(localStorage.getItem('gengar.draft.9')).toBeNull();
});

test('a tried text that waits in the made chat keeps its sendId', async () => {
  createDrafts().write('new', { text: '', chatId: '9' });
  createDrafts().write('9', { text: 'Pie?', sendId: 'send-0' });
  const chat = openChat();
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'other'), reply('2', 'Soup.', 'done')]));
  chat.type('Pie? ');
  chat.type('Pie?');
  expect(createDrafts().read('9')).toEqual({ text: 'Pie?', sendId: 'send-0' });
});

test('two texts that meet in the made chat are both kept', async () => {
  createDrafts().write('new', { text: 'Pie?', chatId: '9' });
  createDrafts().write('9', { text: 'And rice?' });
  const chat = openChat();
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-0'), reply('2', 'Soup.', 'done')]));
  expect(chat.now.text).toBe('And rice?\nPie?');
  expect(createDrafts().read('9')).toEqual({
    text: 'And rice?\nPie?',
    parts: [{ text: 'And rice?' }, { text: 'Pie?' }],
  });
});

test('a text already tried in the made chat keeps its sendId when it moves there', async () => {
  createDrafts().write('new', { text: 'Pie?', sendId: 'send-0', chatId: '9' });
  const chat = openChat();
  await server.readChat.answer(ok([sent('1', 'Leeks?'), reply('2', 'Soup.', 'done')]));
  await chat.send();
  expect(server.sendMessage.ask).toHaveBeenCalledExactlyOnceWith('9', 'Pie?', 'send-0', SONNET, []);
  await server.sendMessage.answer(ok('4'));
});

test('a new chat whose made chat is gone starts over', async () => {
  createDrafts().write('new', { text: 'Leeks?', sendId: 'send-0', chatId: '9' });
  const chat = openChat();
  await server.readChat.answer(refused(404, 'This chat does not exist'));
  expect(chat.now).toMatchObject({ state: 'new', text: 'Leeks?', canSend: true });
  expect(createDrafts().read('new')).toEqual({ text: 'Leeks?' });
  await chat.send();
  await server.createChat.answer(ok('10'));
  await server.sendMessage.answer(refused(404, 'This chat does not exist'));
  expect(chat.now.notice).toEqual({
    text: 'Not sent. This chat does not exist. Your message is still here.',
  });
  await chat.send();
  await server.createChat.answer(ok('11'));
  expect(server.sendMessage.ask.mock.calls.map(([chatId]) => chatId)).toEqual(['10', '11']);
  await server.sendMessage.answer(ok('2'));
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
});

test('the first reply of a new chat carries on', async () => {
  const chat = openChat();
  const { chatKey } = chat.now;
  chat.type('Leeks?');
  await chat.send();
  await server.createChat.answer(ok('9'));
  chat.onChatCreated.mockImplementation((id) => chat.goTo(id));
  await server.sendMessage.answer(ok('2'));
  const firstStream = stream();
  expect(chat.now).toMatchObject({ state: 'loaded', chatKey, phase: 'running' });
  expect(shown(chat)).toEqual(['Leeks?', '']);

  emit((listener) => listener.onText('Make '));
  chat.type('And rice?');
  expect(createDrafts().read('9')).toEqual({ text: 'And rice?' });
  expect(createDrafts().read('new')).toEqual({ text: '' });
  emit((listener) => listener.onText('soup.'));
  expect(stream()).toBe(firstStream);
  expect(shown(chat)).toEqual(['Leeks?', 'Make soup.']);
  expect(server.readChat.ask).not.toHaveBeenCalled();

  chat.goTo();
  expect(firstStream.isClosed).toBe(true);
  expect(chat.now).toMatchObject({ state: 'new', text: '', messages: [] });
  // The message list starts anew for another key.
  expect(chat.now.chatKey).not.toBe(chatKey);
  chat.goTo('9');
  expect(chat.now).toMatchObject({ state: 'loading', chatKey: '9', text: 'And rice?' });
});

test('text typed before the new address comes moves with the chat', async () => {
  const chat = openChat();
  const { chatKey } = chat.now;
  chat.type('Leeks?');
  await chat.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(ok('2'));
  chat.type('And rice?');
  expect(chat.now.text).toBe('And rice?');
  chat.goTo('9');
  expect(chat.now).toMatchObject({ chatKey, text: 'And rice?', phase: 'running' });
  expect(createDrafts().read('9')).toEqual({ text: 'And rice?' });
  expect(localStorage.getItem('gengar.draft.new')).toBeNull();
});

test('the address of a chat just made may come before its message is accepted', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  await server.createChat.answer(ok('9'));
  chat.goTo('9');
  expect(chat.now.phase).toBe('sending');
  expect(placeOf(chat, 'Leeks?')).toBe('list');
  await server.sendMessage.answer(ok('2'));
  expect(placeOf(chat, 'Leeks?')).toBe('list');
  expect(chat.now.phase).toBe('running');
  expect(server.readChat.ask).not.toHaveBeenCalled();
});

// A send without an answer

test('a lost answer', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(noConnection);
  expect(chat.now).toMatchObject({ phase: 'idle', canSend: true });
  expect(chat.now.notice).toEqual({ text: NO_CONNECTION_NOTICE });
  expect(placeOf(chat, 'Leeks?')).toBe('box');

  await server.readChat.answer(noConnection);
  expect(chat.now.state).toBe('loaded');
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  await wait(3_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
  await server.readChat.answer(refused(500, 'Something went wrong on the server'));
  expect(placeOf(chat, 'Leeks?')).toBe('box');
  await wait(3_000);
  await server.readChat.answer(
    ok([sent('1', 'Leeks?', 'send-1'), reply('2', 'Make ', 'running', 1)]),
  );
  expect(placeOf(chat, 'Leeks?')).toBe('list');
  expect(chat.now).toMatchObject({ phase: 'running', notice: undefined, sentCount: 2 });
  expect(stream()).toMatchObject({ replyId: '2', after: 1 });
  expect(localStorage.getItem('gengar.draft.7')).toBeNull();
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(4);
});

test('an earlier message with the same words does not empty the box', async () => {
  const earlier = [sent('1', 'Leeks?', 'send-of-before'), reply('2', 'Soup.', 'done')];
  const chat = await openLoaded('7', earlier);
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(ok([...earlier, sent('3', 'Leeks?'), reply('4', 'Pie.', 'done')]));
  expect(chat.now).toMatchObject({ text: 'Leeks?', sentCount: 1, canSend: true });
  expect(chat.now.notice).toEqual({ text: NO_CONNECTION_NOTICE });
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?', sendId: 'send-1', choice: SONNET });
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
});

test('text never tried is not emptied by messages without a sendId', async () => {
  createDrafts().write('7', { text: 'Leeks?' });
  const chat = await openLoaded('7', [sent('1', 'Leeks?')]);
  expect(chat.now.text).toBe('Leeks?');
});

test('reopening after an accepted send empties the box', async () => {
  createDrafts().write('7', { text: 'Leeks?', sendId: 'send-0' });
  const chat = openChat('7');
  expect(chat.now.text).toBe('Leeks?');
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-0'), reply('2', 'Soup.', 'done')]));
  expect(placeOf(chat, 'Leeks?')).toBe('list');
  expect(chat.now).toMatchObject({ phase: 'idle', sentCount: 0 });
  expect(localStorage.getItem('gengar.draft.7')).toBeNull();
});

test('sending again ends the look for the lost message', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(noConnection);
  await chat.send();
  expect(chat.now.notice).toBeUndefined();
  // The look that was on its way comes back while the second try runs.
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', 'So', 'running', 1)]));
  expect(chat.now.phase).toBe('sending');
  await server.sendMessage.answer(ok('2'));
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', 'So', 'running', 1)]));
  expect(placeOf(chat, 'Leeks?')).toBe('list');
  expect(stream()).toMatchObject({ replyId: '2', after: 0 });
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
});

test('a refusal after a lost answer does not end the look for the message', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(noConnection);
  await chat.send();
  await server.sendMessage.answer(refused(503, 'The server is shutting down'));
  expect(chat.now.notice?.text).toMatch(/^Not sent\. The server is shutting down\./);

  await server.readChat.answer(noConnection);
  await wait(3_000);
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', 'Soup.', 'done')]));
  expect(placeOf(chat, 'Leeks?')).toBe('list');
  expect(chat.now).toMatchObject({ phase: 'idle', notice: undefined, sentCount: 3 });

  // The look is over, so the next refusal asks for nothing more.
  chat.type('Rice?');
  await chat.send();
  await server.sendMessage.answer(refused(400, 'Refused'));
  expect(server.readChat.ask).toHaveBeenCalledTimes(4);
});

/** A chat whose first message was lost, and whose changed text was then accepted as reply 4. */
async function openWithLostMessage() {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(noConnection);
  chat.type('Rice?');
  await chat.send();
  await server.sendMessage.answer(ok('4'));
  expect(shown(chat)).toEqual(['Rice?', '']);
  return chat;
}

const lostMessage = [sent('1', 'Leeks?', 'send-1'), reply('2', 'Soup.', 'done')];

test('a lost message shows above the next accepted one', async () => {
  const chat = await openWithLostMessage();
  const { listener } = stream();
  act(() => listener.onText('Fry '));
  await server.readChat.answer(
    ok([...lostMessage, sent('3', 'Rice?', 'send-2'), reply('4', '', 'running')]),
  );
  act(() => listener.onText('it.'));
  expect(shown(chat)).toEqual(['Leeks?', 'Soup.', 'Rice?', 'Fry it.']);
  expect(chat.now).toMatchObject({ phase: 'running', text: '', sentCount: 2 });
  expect(streams).toHaveLength(1);
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
});

test('the look for a lost message outlasts the end of the next reply', async () => {
  const chat = await openWithLostMessage();
  emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
  await wait(3_000);
  await server.readChat.answer(noConnection);
  await server.readChat.answer(
    ok([...lostMessage, sent('3', 'Rice?', 'send-2'), reply('4', 'Fry', 'stopped')]),
  );
  expect(shown(chat)).toEqual(['Leeks?', 'Soup.', 'Rice?', 'Fry']);
  expect(chat.now).toMatchObject({ phase: 'idle', announcement: 'Reply stopped' });
});

test('the look for a lost message outlasts a short loss of the stream', async () => {
  const chat = await openWithLostMessage();
  emit((listener) => listener.onConnection(false));
  emit((listener) => listener.onConnection(true));
  await server.readChat.answer(noConnection);
  await server.readChat.answer(noConnection);
  await server.readChat.answer(
    ok([...lostMessage, sent('3', 'Rice?', 'send-2'), reply('4', '', 'running')]),
  );
  expect(shown(chat)).toEqual(['Leeks?', 'Soup.', 'Rice?', '']);
});

test('sending from a new chat before its made chat has loaded hides no message', async () => {
  createDrafts().write('new', { text: 'Rice?', chatId: '9' });
  const chat = openChat();
  await chat.send();
  await server.sendMessage.answer(ok('4'));
  await server.readChat.answer(ok([]));
  await server.readChat.answer(
    ok([...lostMessage, sent('3', 'Rice?', 'send-1'), reply('4', '', 'running')]),
  );
  expect(shown(chat)).toEqual(['Leeks?', 'Soup.', 'Rice?', '']);
});

test('a letter typed and taken back keeps the sendId', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(noConnection);
  chat.type('Leeks? ');
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks? ' });
  chat.type('Leeks?');
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?', sendId: 'send-1', choice: SONNET });
  await chat.send();
  await server.sendMessage.answer(noConnection);
  // Also with another text tried in between, and in a page opened again.
  chat.type('Rice?');
  await chat.send();
  await server.sendMessage.answer(refused(503, 'The server is shutting down'));
  chat.type('Leeks?');
  chat.unmount();
  const reopened = openChat('7');
  reopened.type('Leek');
  reopened.type('Leeks?');
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?', sendId: 'send-1', choice: SONNET });
});

test('the same words written again after they were accepted are a new message', async () => {
  const chat = await openLoaded('7');
  chat.type('Go on');
  await chat.send();
  await server.sendMessage.answer(ok('2'));
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  chat.type('Go on');
  await chat.send();
  expect(server.sendMessage.ask).toHaveBeenLastCalledWith('7', 'Go on', 'send-2', SONNET, []);
  await server.sendMessage.answer(ok('4'));
});

test('the same words written again after a load showed them are a new message', async () => {
  const chat = await openLoaded('7');
  chat.type('Go on');
  await chat.send();
  await server.sendMessage.answer(noConnection);
  chat.type('Go on!');
  await server.readChat.answer(ok([sent('1', 'Go on', 'send-1'), reply('2', 'Yes.', 'done')]));
  chat.type('Go on');
  await chat.send();
  expect(server.sendMessage.ask).toHaveBeenLastCalledWith('7', 'Go on', 'send-2', SONNET, []);
  await server.sendMessage.answer(ok('4'));
});

test('a tried text keeps its sendId when a load shows only other messages', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(noConnection);
  chat.type('Leeks? ');
  await server.readChat.answer(ok([sent('1', 'Rice?', 'other'), reply('2', 'Fried.', 'done')]));
  chat.type('Leeks?');
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?', sendId: 'send-1', choice: SONNET });
});

test.each([500, 502, 503, 504])(
  'a %d for a message that was stored shows it with its reply',
  async (status) => {
    const chat = await openLoaded('7');
    chat.type('Leeks?');
    await chat.send();
    await server.sendMessage.answer(refused(status, 'Bad gateway'));
    expect(chat.now.notice).toEqual({
      text: 'Not sent. Bad gateway. Your message is still here.',
    });
    expect(placeOf(chat, 'Leeks?')).toBe('box');
    await server.readChat.answer(noConnection);
    expect(chat.now.notice).toBeDefined();
    await wait(3_000);
    await server.readChat.answer(
      ok([sent('1', 'Leeks?', 'send-1'), reply('2', 'Make ', 'running', 1)]),
    );
    expect(placeOf(chat, 'Leeks?')).toBe('list');
    expect(chat.now).toMatchObject({ phase: 'running', notice: undefined, sentCount: 2 });
  },
);

test.each([400, 413])('a %d stored nothing, so nothing is looked for', async (status) => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(refused(status, 'Refused'));
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
});

test('a chat that could not be made leaves nothing to look for', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  await server.createChat.answer(refused(502, 'Bad gateway'));
  await chat.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(ok('2'));
  expect(server.readChat.ask).not.toHaveBeenCalled();
});

test('a tried text restored in the new chat after a reload keeps its sendId', async () => {
  const left = openChat();
  left.type('Leeks?');
  await left.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(noConnection);
  left.type('Rice?');
  await left.send();
  await server.sendMessage.answer(noConnection);
  left.type('Rice?!');
  left.unmount();
  for (let looks = 0; looks < 2; looks += 1) await server.readChat.answer(noConnection);

  const chat = openChat();
  chat.type('Rice?');
  expect(createDrafts().read('new')).toEqual({
    text: 'Rice?',
    sendId: 'send-2',
    choice: SONNET,
    chatId: '9',
  });
  chat.type('Leeks?');
  await chat.send();
  expect(server.sendMessage.ask).toHaveBeenLastCalledWith('9', 'Leeks?', 'send-1', SONNET, []);
  await server.sendMessage.answer(ok('2'));
  expect(createDrafts().textsTriedIn('9')).toEqual([
    { text: 'Rice?', sendId: 'send-2', choice: SONNET },
  ]);
});

test('a text found in the made chat is forgotten as a tried one', async () => {
  createDrafts().keepMadeChat('9', { text: 'Leeks?', sendId: 'send-0' });
  createDrafts().write('new', { text: 'Rice?', chatId: '9' });
  openChat();
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-0'), reply('2', 'Soup.', 'done')]));
  expect(createDrafts().textsTriedIn('9')).toEqual([]);
  expect(createDrafts().madeChat('send-0')).toBe('9');
});

test('a message that came after the look shows above the next accepted one', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(ok([]));
  chat.type('Rice?');
  await chat.send();
  await server.sendMessage.answer(ok('4'));
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  await server.readChat.answer(noConnection);
  await server.readChat.answer(
    ok([
      sent('1', 'Leeks?', 'send-1'),
      reply('2', 'Soup.', 'done'),
      sent('3', 'Rice?', 'send-2'),
      reply('4', 'Fried.', 'done'),
    ]),
  );
  expect(shown(chat)).toEqual(['Leeks?', 'Soup.', 'Rice?', 'Fried.']);
});

// Other tabs

test('a message sent in another tab without a word here is not sent again', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  createDrafts().clear('7');
  await chat.send();
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'other'), reply('2', 'Soup.', 'done')]));
  expect(placeOf(chat, 'Leeks?')).toBe('list');
});

test.each([
  ['the same text, tried', { text: 'Leeks?', sendId: 'other' }],
  ['a newer text', { text: 'Rice?', sendId: undefined }],
])('%s in another tab without a word here is taken over instead of sent', async (_, draft) => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  createDrafts().write('7', draft);
  await chat.send();
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
  expect(chat.now).toMatchObject({ text: draft.text, phase: 'idle' });
  await server.readChat.answer(ok([]));
  await chat.send();
  expect(server.sendMessage.ask).toHaveBeenCalledExactlyOnceWith(
    '7',
    draft.text,
    draft.sendId ?? 'send-1',
    SONNET,
    [],
  );
  await server.sendMessage.answer(ok('2'));
});

test('a tried text typed again after another tab wrote a newer one keeps its chat', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  await server.createChat.answer(ok('9'));
  changeElsewhere('new', { text: 'Rice?' });
  await server.sendMessage.answer(noConnection);
  expect(chat.now.text).toBe('Rice?\nLeeks?');
  chat.type('Leeks?');
  await chat.send();
  expect(server.createChat.ask).toHaveBeenCalledTimes(1);
  expect(server.sendMessage.ask).toHaveBeenLastCalledWith('9', 'Leeks?', 'send-1', SONNET, []);
  await server.sendMessage.answer(ok('2'));
});

test('a tried text goes to its own chat when another tab made one for a newer text', async () => {
  createDrafts().keepMadeChat('9', { text: 'Leeks?', sendId: 'send-0' });
  createDrafts().write('new', { text: 'Leeks?', sendId: 'send-0', chatId: '9' });
  const chat = openChat();
  changeElsewhere('new', { text: 'Rice?', sendId: 'other', chatId: '10' });
  chat.type('Leeks?');
  await chat.send();
  expect(server.sendMessage.ask).toHaveBeenLastCalledWith('9', 'Leeks?', 'send-0', SONNET, []);
  expect(createDrafts().read('new')).toEqual({
    text: 'Leeks?',
    sendId: 'send-0',
    choice: SONNET,
    chatId: '9',
  });
  await server.sendMessage.answer(ok('2'));
});

test('a made chat that is gone is forgotten for the other tabs too', async () => {
  createDrafts().keepMadeChat('9', { text: 'Leeks?', sendId: 'send-0' });
  createDrafts().write('new', { text: 'Leeks?', sendId: 'send-0', chatId: '9' });
  openChat();
  await server.readChat.answer(refused(404, 'This chat does not exist'));
  expect(createDrafts().madeChat('send-0')).toBeUndefined();
});

test('a text tried in a chat of the list is not kept as one of a made chat', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(noConnection);
  expect(createDrafts().textsTriedIn('7')).toEqual([]);
});

test('a tried text written again in another tab is sent as the same message', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(ok([]));
  changeElsewhere('7', { text: 'Rice?' });
  changeElsewhere('7', { text: 'Leeks?' });
  await chat.send();
  expect(server.sendMessage.ask).toHaveBeenLastCalledWith('7', 'Leeks?', 'send-1', SONNET, []);
  await server.sendMessage.answer(ok('2'));
});

test('a refusal does not end the look after a text was taken over', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  createDrafts().write('7', { text: 'Rice?' });
  await chat.send();
  await chat.send();
  await server.sendMessage.answer(refused(400, 'Refused'));
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
});

/** The browser tells late of a change that others have followed since. */
function tellLate(before: string, now: string) {
  const event = new StorageEvent('storage', {
    key: 'gengar.draft.7',
    oldValue: JSON.stringify({ text: before }),
    newValue: JSON.stringify({ text: now }),
  });
  act(() => {
    window.dispatchEvent(event);
  });
}

test.each<[string, (chat: ReturnType<typeof openChat>) => void]>([
  ['an old change was told late', () => tellLate('Pie?', 'Rice?')],
  [
    'its own text was typed on',
    (chat) => {
      createDrafts().write('7', { text: 'Rice?' });
      tellLate('Pie?', 'Rice?');
      chat.type('Leeks and rice?');
    },
  ],
  [
    'it took the text of the other tab over',
    () => {
      createDrafts().write('7', { text: 'Rice?' });
      tellLate('Pie?', 'Leeks?');
      tellLate('Leeks?', 'Rice?');
    },
  ],
])('a message sent in another tab is not sent again after %s', async (_, happen) => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  happen(chat);
  createDrafts().clear('7');
  await chat.send();
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
});

test('a text is still sent from a storage that was emptied without a word', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  localStorage.clear();
  await chat.send();
  expect(server.sendMessage.ask).toHaveBeenCalledExactlyOnceWith(
    '7',
    'Leeks?',
    'send-1',
    SONNET,
    [],
  );
  await server.sendMessage.answer(ok('2'));
});

test('a text is still sent when another tab wrote again after the storage was emptied', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  localStorage.clear();
  createDrafts().write('8', { text: 'Rice?' });
  await chat.send();
  expect(server.sendMessage.ask).toHaveBeenCalledExactlyOnceWith(
    '7',
    'Leeks?',
    'send-1',
    SONNET,
    [],
  );
  await server.sendMessage.answer(ok('2'));
});

test('a text found when the chat opened, then sent in another tab, is not sent again', async () => {
  createDrafts().write('7', { text: 'Leeks?' });
  const chat = await openLoaded('7');
  createDrafts().clear('7');
  await chat.send();
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
});

test('a text that came from another tab and was sent there is not sent again', async () => {
  const chat = await openLoaded('7');
  changeElsewhere('7', { text: 'Leeks?' });
  createDrafts().clear('7');
  await chat.send();
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
});

test('the new chat tells when its text went in another tab without a word here', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  createDrafts().clear('new');
  await chat.send();
  expect(server.createChat.ask).not.toHaveBeenCalled();
  expect(chat.now).toMatchObject({
    text: '',
    notice: { text: 'This text was sent or cleared in another tab.' },
  });
  chat.type('R');
  expect(chat.now.notice).toBeUndefined();
});

test('a chat that shows the message sent in another tab needs no notice', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  createDrafts().clear('7');
  await chat.send();
  expect(chat.now).toMatchObject({ text: '', notice: undefined });
});

test('a text is still sent when the browser refuses its storage', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  const storage = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('refused', 'SecurityError');
  });
  await chat.send();
  expect(server.sendMessage.ask).toHaveBeenCalledExactlyOnceWith(
    '7',
    'Leeks?',
    'send-1',
    SONNET,
    [],
  );
  await server.sendMessage.answer(ok('2'));
  expect(placeOf(chat, 'Leeks?')).toBe('list');
  storage.mockRestore();
});

test('a text of its own is sent although another tab keeps a newer one', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  createDrafts().write('7', { text: 'Rice?' });
  tellLate('Pie?', 'Rice?');
  expect(chat.now.text).toBe('Leeks?');
  await chat.send();
  expect(server.sendMessage.ask).toHaveBeenCalledExactlyOnceWith(
    '7',
    'Leeks?',
    'send-1',
    SONNET,
    [],
  );
  await server.sendMessage.answer(ok('2'));
});

/** Another tab wrote this draft, and the browser tells. */
function changeElsewhere(chatKey: string, draft: Draft) {
  const key = `gengar.draft.${chatKey}`;
  const oldValue = localStorage.getItem(key);
  createDrafts().write(chatKey, draft);
  const newValue = localStorage.getItem(key);
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue }));
  });
}

test('both texts are kept when another tab changed the draft without a word during a send', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  createDrafts().write('7', { text: 'Rice?' });
  await server.sendMessage.answer(refused(503, 'The server is shutting down'));
  expect(chat.now.text).toBe('Rice?\nLeeks?');
  expect(chat.now.notice?.text).toMatch(/^Not sent/);
  expect(shown(chat)).toEqual([]);
  expect(createDrafts().read('7')).toEqual({
    text: 'Rice?\nLeeks?',
    parts: [{ text: 'Rice?' }, { text: 'Leeks?', sendId: 'send-1', choice: SONNET }],
  });
});

test('a message put back into a joined text that holds its words keeps its sendId there', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  const parts = [{ text: 'Rice?' }, { text: 'Leeks?' }];
  createDrafts().write('7', { text: 'Rice?\nLeeks?', parts });
  await server.sendMessage.answer(noConnection);
  expect(createDrafts().read('7').parts).toEqual([
    { text: 'Rice?' },
    { text: 'Leeks?', sendId: 'send-1', choice: SONNET },
  ]);
});

test('a part that another tab sent does not make the message sent before rise again', async () => {
  const chat = await openLoaded('7');
  chat.type('Soup?');
  await chat.send();
  await server.sendMessage.answer(ok('2'));
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  await server.readChat.answer(ok([sent('1', 'Soup?', 'send-1'), reply('2', 'Hot.', 'done')]));
  chat.type('Rice?');
  const parts = [{ text: 'Rice?' }, { text: 'Leeks?', sendId: 'other' }];
  createDrafts().write('7', { text: 'Rice?\nLeeks?', parts });
  await chat.send();
  expect(chat.now.text).toBe('Rice?\nLeeks?');
  const { sentCount, arrivingKeys } = chat.now;
  await server.readChat.answer(
    ok([
      sent('1', 'Soup?', 'send-1'),
      reply('2', 'Hot.', 'done'),
      sent('3', 'Leeks?', 'other'),
      reply('4', 'Fried.', 'done'),
    ]),
  );
  expect(chat.now).toMatchObject({ text: 'Rice?', sentCount, arrivingKeys });
});

test('the word that a text is gone leaves when another tab writes a new one', async () => {
  createDrafts().write('new', { text: 'Leeks?' });
  const chat = openChat();
  createDrafts().clear('new');
  await chat.send();
  expect(chat.now.notice?.text).toMatch(/sent or cleared in another tab/);
  changeElsewhere('new', { text: 'Rice?' });
  expect(chat.now).toMatchObject({ text: 'Rice?', notice: undefined });
});

test('a message that was not sent is in the box again when another tab emptied it', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  createDrafts().clear('7');
  await server.sendMessage.answer(refused(400, 'Refused'));
  expect(placeOf(chat, 'Leeks?')).toBe('box');
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?', sendId: 'send-1' });
  // The other tab may have emptied it because this very message had arrived.
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', 'Soup.', 'done')]));
  expect(placeOf(chat, 'Leeks?')).toBe('list');
});

test('a change elsewhere that leaves nothing new asks for no load', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  changeElsewhere('7', { text: 'Leeks?', sendId: 'send-1' });
  await server.sendMessage.answer(ok('2'));
  expect(chat.now).toMatchObject({ text: '', phase: 'running' });
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
});

test('a storage emptied without a word during a send does not empty the box', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  localStorage.clear();
  await server.sendMessage.answer(refused(503, 'The server is shutting down'));
  expect(chat.now.text).toBe('Leeks?');
});

test('a made chat that another tab found gone is no longer waited for', async () => {
  createDrafts().write('new', { text: 'Leeks?', sendId: 'send-0', chatId: '9' });
  const chat = openChat();
  changeElsewhere('new', { text: 'Leeks?' });
  await server.readChat.answer(ok(lostMessage));
  expect(chat.now).toMatchObject({ state: 'new', text: 'Leeks?', messages: [] });
  expect(chat.onChatCreated).not.toHaveBeenCalled();
});

// A chat deleted in this page

test('a new chat loses its tie to a chat deleted here and keeps its text', async () => {
  createDrafts().write('new', { text: 'Leeks?', sendId: 'send-0', chatId: '9' });
  createDrafts().write('8', { text: 'Rice?' });
  createDrafts().write('9', { text: 'Beans?' });
  const chat = openChat();
  act(() => chat.now.dropDeletedChat('9'));
  expect(chat.onMadeChatGone.mock.calls).toEqual([['9']]);
  expect(chat.now).toMatchObject({ state: 'new', text: 'Leeks?', canSend: true });
  expect(createDrafts().read('new')).toEqual({ text: 'Leeks?' });
  expect(createDrafts().read('8')).toEqual({ text: 'Rice?' });
  expect(createDrafts().read('9')).toEqual({ text: '' });

  // The read was asked for before the delete.
  await server.readChat.answer(ok(lostMessage));
  expect(chat.now).toMatchObject({ state: 'new', text: 'Leeks?', messages: [] });
  expect(chat.onChatCreated).not.toHaveBeenCalled();
});

/** The new chat with its first message on its way to chat 9, made for it. */
async function sendFirstMessage() {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  await server.createChat.answer(ok('9'));
  expect(chat.now.phase).toBe('sending');
  return chat;
}

test('a first message on its way goes with its made chat deleted here', async () => {
  const chat = await sendFirstMessage();
  act(() => chat.now.dropDeletedChat('9'));
  expect(chat.now).toMatchObject({ state: 'new', phase: 'idle', text: '', messages: [] });
  expect(createDrafts().read('new')).toEqual({ text: '' });

  // The same words again are another message, in a chat of its own.
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(ok('2'));
  expect(chat.now).toMatchObject({ phase: 'sending' });
  expect(chat.onChatCreated).not.toHaveBeenCalled();
  await server.createChat.answer(ok('10'));
  await server.sendMessage.answer(ok('4'));
  expect(chat.onChatCreated.mock.calls).toEqual([['10']]);
  const [first, second] = server.sendMessage.ask.mock.calls;
  expect(second?.[0]).toBe('10');
  expect(second?.[2]).not.toBe(first?.[2]);
});

test('the same message can be sent again after its chat was deleted', async () => {
  const chat = await sendFirstMessage();
  const sendId = 'send-1';
  expect(server.sendMessage.ask.mock.lastCall?.[2]).toBe(sendId);
  act(() => chat.now.dropDeletedChat('9'));
  // Another tab had taken the message over, with its id.
  changeElsewhere('new', { text: 'Leeks?', sendId });
  await chat.send();
  await server.createChat.answer(ok('10'));
  expect(server.sendMessage.ask.mock.calls[1]).toEqual(['10', 'Leeks?', sendId, SONNET, []]);

  // The dropped one is answered first, and still counts no more.
  await server.sendMessage.answer(ok('2'));
  expect(chat.onChatCreated).not.toHaveBeenCalled();
  expect(chat.now.phase).toBe('sending');
  await server.sendMessage.answer(ok('4'));
  expect(chat.onChatCreated.mock.calls).toEqual([['10']]);
});

test('a joined text that is being checked is not sent to its made chat deleted here', async () => {
  const parts = [{ text: 'Leeks?', sendId: 'send-0' }, { text: 'Rice?' }];
  createDrafts().write('new', { text: 'Leeks?\nRice?', parts, chatId: '9' });
  const chat = openChat();
  await server.readChat.answer(ok([]));
  await chat.send();
  act(() => chat.now.dropDeletedChat('9'));
  await server.readChat.answer(ok([]));
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
  expect(chat.now).toMatchObject({ phase: 'idle', text: '', messages: [] });
});

test('a refused first message says nothing of its made chat deleted while it was read', async () => {
  const chat = await sendFirstMessage();
  await server.sendMessage.answer(refused(409, 'any sentence'));
  act(() => chat.now.dropDeletedChat('9'));
  await server.readChat.answer(ok(lostMessage));
  expect(chat.now).toMatchObject({ state: 'new', phase: 'idle', messages: [], notice: undefined });
  expect(chat.onChatCreated).not.toHaveBeenCalled();
});

test("another tab's newer text for the new chat comes in place of the deleted message", async () => {
  const chat = await sendFirstMessage();
  changeElsewhere('new', { text: 'Beans?', chatId: '9' });
  act(() => chat.now.dropDeletedChat('9'));
  expect(chat.now).toMatchObject({ phase: 'idle', text: 'Beans?' });
  expect(createDrafts().read('new')).toEqual({ text: 'Beans?' });
});

test('a first message on its way stays when another chat is deleted here', async () => {
  const chat = await sendFirstMessage();
  act(() => chat.now.dropDeletedChat('8'));
  expect(chat.now.phase).toBe('sending');
  await server.sendMessage.answer(ok('2'));
  expect(chat.onChatCreated.mock.calls).toEqual([['9']]);
});

test('a first message to a made chat deleted elsewhere comes back into the box', async () => {
  const chat = await sendFirstMessage();
  await server.sendMessage.answer(refused(404, 'This chat does not exist'));
  expect(chat.now).toMatchObject({ phase: 'idle', text: 'Leeks?' });
});

test('a made chat found gone after the owner left the new chat is not told', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  await server.createChat.answer(ok('9'));
  chat.goTo('8');
  await server.sendMessage.answer(refused(404, 'This chat does not exist'));
  expect(createDrafts().read('new')).toEqual({ text: 'Leeks?', notSentUntold: true });
  expect(chat.onMadeChatGone).not.toHaveBeenCalled();
});

const NOT_SENT_BEFORE =
  'Not sent when you last tried. Your message is still here. Press Send to try again.';

/** The send fails while the owner is at chat 8. */
async function leaveAndFail(failure: Answer<never>) {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  await server.sendMessage.answer(failure);
  expect(chat.now.notice).toBeUndefined();
  return chat;
}

test.each([
  ['no connection', noConnection],
  ['a refusal', refused(402, 'The credit is used up')],
  ['an ended login', loginEnded],
])('a send that failed at another chat is told on coming back: %s', async (_, failure) => {
  const chat = await leaveAndFail(failure);
  chat.goTo('7');
  await server.readChat.answer(ok([]));
  expect(chat.now).toMatchObject({ text: 'Leeks?', notice: { text: NOT_SENT_BEFORE } });

  chat.type('Leeks? Rice?');
  expect(chat.now.notice).toBeUndefined();
  chat.goTo('8');
  chat.goTo('7');
  expect(chat.now.notice).toBeUndefined();
});

test('a send that failed at another chat is told after a reload too, until it is sent', async () => {
  const chat = await leaveAndFail(noConnection);
  chat.unmount();
  const reopened = openChat('7');
  await server.readChat.answer(noConnection);
  expect(reopened.now.notice).toEqual({ text: NOT_SENT_BEFORE });

  await reopened.retryLoad();
  await server.readChat.answer(ok([]));
  await reopened.send();
  expect(reopened.now.notice).toBeUndefined();
  expect(createDrafts().read('7').notSentUntold).toBeUndefined();
});

test('a first message that failed at another chat is told at the new chat', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  chat.goTo('8');
  await server.createChat.answer(noConnection);
  chat.goTo();
  expect(chat.now).toMatchObject({ text: 'Leeks?', notice: { text: NOT_SENT_BEFORE } });
});

test('a message that arrived although its answer was lost is not told as not sent', async () => {
  const chat = await leaveAndFail(noConnection);
  chat.goTo('7');
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', 'Yes', 'done')]));
  expect(chat.now).toMatchObject({ text: '', notice: undefined });
});

test('another chat deleted here changes nothing in the open one', async () => {
  const chat = await openLoaded('7', [sent('1', 'Rice?')]);
  chat.type('Leeks?');
  const before = chat.now;
  act(() => chat.now.dropDeletedChat('9'));
  expect(chat.now).toMatchObject({ state: 'loaded', text: 'Leeks?', messages: before.messages });
  expect(createDrafts().read('7')).toMatchObject({ text: 'Leeks?' });
  expect(chat.onMadeChatGone).not.toHaveBeenCalled();
});

test('a message on its way to a chat deleted here brings no text back', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  chat.goTo('8');
  act(() => chat.now.dropDeletedChat('7'));
  await server.sendMessage.answer(noConnection);
  expect(createDrafts().read('7')).toEqual({ text: '' });
  expect(chat.now).toMatchObject({ text: '', notice: undefined });
});

// Refusals and notices

test('a chat with a reply running refuses the message and shows that reply', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(refused(409, 'any sentence'));
  expect(chat.now).toMatchObject({ phase: 'sending', notice: undefined });
  await server.readChat.answer(
    ok([sent('1', 'Rice?', 'other-device'), reply('2', 'Fry ', 'running', 2)]),
  );
  expect(chat.now.notice).toEqual({ text: BUSY_NOTICE });
  expect(chat.now).toMatchObject({ phase: 'running', text: 'Leeks?', canSend: false });
  expect(shown(chat)).toEqual(['Rice?', 'Fry ']);
  expect(stream()).toMatchObject({ replyId: '2', after: 2 });
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  expect(chat.now).toMatchObject({ phase: 'idle', text: 'Leeks?', canSend: true });
  expect(server.sendMessage.ask).toHaveBeenCalledTimes(1);
});

test('a 409 without a running reply gives the sentence of the server', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(refused(409, 'This chat already has a reply running'));
  await server.readChat.answer(ok([sent('1', 'Rice?'), reply('2', 'Fried.', 'done')]));
  expect(chat.now.notice).toEqual({
    text: 'Not sent. This chat already has a reply running. Your message is still here.',
  });
  expect(chat.now).toMatchObject({ phase: 'idle', canSend: true });
  expect(shown(chat)).toEqual(['Rice?', 'Fried.']);
});

test('a 409 for a message that did arrive empties the box without a notice', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(refused(409, 'any sentence'));
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', '', 'running')]));
  expect(placeOf(chat, 'Leeks?')).toBe('list');
  // It never left the chat, so it does not come from the box once more.
  expect(chat.now).toMatchObject({ phase: 'running', notice: undefined, sentCount: 1 });
});

test('a 409 whose chat cannot be loaded yet is looked at again', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(refused(409, 'This chat already has a reply running'));
  await server.readChat.answer(noConnection);
  expect(chat.now).toMatchObject({ phase: 'idle', text: 'Leeks?' });
  expect(chat.now.notice?.text).toMatch(/^Not sent\. This chat already/);
  await wait(3_000);
  await server.readChat.answer(ok([reply('2', 'Fry ', 'running', 2)]));
  expect(chat.now.phase).toBe('running');
});

test('any other refusal gives the sentence of the server', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(refused(503, 'The server is shutting down'));
  expect(chat.now.notice).toEqual({
    text: 'Not sent. The server is shutting down. Your message is still here.',
  });
  expect(placeOf(chat, 'Leeks?')).toBe('box');
  chat.type('Leeks?!');
  expect(chat.now.notice).toBeUndefined();
});

test('too long a text says by how much while typing', async () => {
  const chat = await openLoaded('7');
  chat.type('a'.repeat(100_000));
  expect(chat.now).toMatchObject({ notice: undefined, canSend: true });
  chat.type('a'.repeat(101_204));
  expect(chat.now.notice).toEqual({
    text: 'Too long by 1,204 characters. Shorten it to send.',
  });
  expect(chat.now.canSend).toBe(false);
  await chat.send();
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
  chat.type('a');
  expect(chat.now).toMatchObject({ notice: undefined, canSend: true });
});

test.each([60_000, 100_000])(
  '%d emoji count as so many characters, as on the server',
  async (count) => {
    const chat = await openLoaded('7');
    chat.type('🥬'.repeat(count));
    expect(chat.now).toMatchObject({ notice: undefined, canSend: true });
  },
);

test('a failed Stop can be pressed again', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
  await chat.stop();
  await server.stopReply.answer(noConnection);
  expect(chat.now.notice).toEqual({ text: STOP_NOTICE });
  expect(chat.now.phase).toBe('running');
  await chat.stop();
  expect(chat.now).toMatchObject({ phase: 'stopping', notice: undefined });
  await server.stopReply.answer(refused(500, 'Something went wrong on the server'));
  expect(chat.now.notice).toEqual({ text: STOP_NOTICE });
  expect(server.stopReply.ask.mock.calls).toEqual([['2'], ['2']]);
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  expect(chat.now).toMatchObject({ phase: 'idle', notice: undefined });
});

test('the notice of a message not sent outlasts Stop and the end of the reply', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(refused(409, 'any sentence'));
  await server.readChat.answer(ok([reply('2', 'Fry ', 'running', 2)]));
  await chat.stop();
  emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
  expect(chat.now.notice).toEqual({ text: BUSY_NOTICE });
  await server.stopReply.answer(ok(undefined));
});

test.each([refused(409, 'This reply is not running'), refused(404, 'This reply does not exist')])(
  'Stop on a reply that has ended is no failure: %j',
  async (answer) => {
    const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
    await chat.stop();
    await server.stopReply.answer(answer);
    expect(chat.now).toMatchObject({ phase: 'stopping', notice: undefined });
    emit((listener) => listener.onFinished({ status: 'done', saved: true }));
    expect(chat.now).toMatchObject({ phase: 'idle', announcement: 'Reply finished' });
    await server.readChat.answer(ok([reply('2', 'Make ', 'done')]));
    await wait(60_000);
    expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  },
);

test('a stopped reply whose stream says nothing is found by loading the chat', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
  await chat.stop();
  await server.stopReply.answer(ok(undefined));
  await wait(3_000);
  await server.readChat.answer(ok([reply('2', 'Make soup', 'stopped', 3)]));
  expect(chat.now).toMatchObject({ phase: 'idle', announcement: 'Reply stopped' });
  expect(chat.now.messages[0]).toMatchObject({ text: 'Make soup', status: 'stopped' });
  expect(openStreams()).toHaveLength(0);
});

test('a Stop answered after the reply ended changes nothing', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
  await chat.stop();
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  await server.stopReply.answer(noConnection);
  expect(chat.now).toMatchObject({ phase: 'idle', notice: undefined });
});

test('a reply stopped from elsewhere makes the page read the chat', async () => {
  const messages = [sent('1', 'Leeks?'), reply('2', 'Make ', 'running')];
  const chat = await openLoaded('7', messages);
  chat.type('And rice?');
  emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
  // A delete stops the reply first, so a read at once could still find the chat.
  await wait(2_999);
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
  await wait(1);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  expect(chat.now).toMatchObject({ state: 'loaded', text: 'And rice?', isGone: false });
  await server.readChat.answer(refused(404, 'This chat does not exist'));
  expect(chat.now).toMatchObject({ state: 'deleted', text: '', isTextGone: true });
  expect(chat.now.announcement).toBe('This chat was deleted. What you had not sent is gone too.');
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
});

test('a chat whose reply was only stopped elsewhere stays, and is read once', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
  chat.type('And rice?');
  emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
  await wait(3_000);
  await server.readChat.answer(ok([reply('2', 'Make ', 'stopped')]));
  expect(chat.now).toMatchObject({ state: 'loaded', text: 'And rice?', canSend: true });
  expect(chat.now.announcement).toBe('Reply stopped');
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
});

test('a look still due as a reply is stopped elsewhere is made with the later read', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
  await chat.readAgain();
  await server.readChat.answer(noConnection);
  emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
  await wait(2_999);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  await wait(1);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
  await server.readChat.answer(refused(404, 'This chat does not exist'));
  expect(chat.now.state).toBe('deleted');
});

test.each<[string, Answer<undefined>]>([
  ['answered', ok(undefined)],
  ['with a lost answer', noConnection],
])('a reply stopped here is read once, at its end: %s', async (_, answer) => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
  await chat.stop();
  await server.stopReply.answer(answer);
  emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
  await server.readChat.answer(ok([reply('2', 'Make ', 'stopped')]));
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
});

test.each([
  refused(503, 'The server is shutting down'),
  refused(409, 'This reply is not running'),
  loginEnded,
])('a Stop that was refused did not stop the reply: %j', async (failure) => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
  await chat.stop();
  await server.stopReply.answer(failure);
  emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
  await wait(3_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  await server.readChat.answer(refused(404, 'This chat does not exist'));
  expect(chat.now.state).toBe('deleted');
});

test('a Stop refused after the reply was stopped elsewhere reads the chat', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
  await chat.stop();
  emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
  await server.readChat.answer(ok([reply('2', 'Make ', 'stopped')]));
  await server.stopReply.answer(refused(409, 'This reply is not running'));
  await wait(2_999);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  await wait(1);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
});

test.each(['sending', 'left'])(
  'a Stop refused after the owner went on asks for no read of its own: %s',
  async (what) => {
    const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
    await chat.stop();
    emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
    await server.readChat.answer(ok([reply('2', 'Make ', 'stopped')]));
    chat.type('And rice?');
    if (what === 'sending') await chat.send();
    else chat.goTo();
    await server.stopReply.answer(refused(409, 'This reply is not running'));
    await wait(60_000);
    expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  },
);

test.each<['stopped' | 'done', Answer<undefined>]>([
  ['stopped', ok(undefined)],
  ['stopped', noConnection],
  ['done', refused(409, 'This reply is not running')],
])(
  'an answer to Stop after the reply ended as %s asks for no read of its own: %j',
  async (status, answer) => {
    const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
    await chat.stop();
    emit((listener) => listener.onFinished({ status, saved: true }));
    await server.readChat.answer(ok([reply('2', 'Make ', status)]));
    await server.stopReply.answer(answer);
    await wait(60_000);
    expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  },
);

test('a late refusal of one Stop leaves the Stop of the next reply as it is', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
  await chat.stop();
  emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
  await server.readChat.answer(ok([reply('2', 'Make ', 'stopped')]));
  chat.type('And rice?');
  await chat.send();
  await server.sendMessage.answer(ok('4'));
  await chat.stop();
  await server.stopReply.answer(refused(409, 'This reply is not running'));
  emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
  await server.readChat.answer(ok([reply('4', 'Fry', 'stopped')]));
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
});

test('a Stop pressed for one reply says nothing of the next', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
  await chat.stop();
  emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
  await server.readChat.answer(ok([reply('2', 'Make ', 'stopped')]));
  chat.type('And rice?');
  await chat.send();
  await server.sendMessage.answer(ok('4'));
  emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
  await wait(2_999);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  await wait(1);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
});

test('a chat left after its reply was stopped elsewhere is not read', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
  emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
  chat.goTo();
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
});

// Phases

test('phases', async () => {
  const chat = openChat('7');
  chat.type('Leeks?');
  expect(chat.now).toMatchObject({ phase: 'idle', canSend: false });
  await chat.send();
  await server.readChat.answer(noConnection);
  expect(chat.now).toMatchObject({ state: 'failed', canSend: false, text: 'Leeks?' });
  await chat.retryLoad();
  await server.readChat.answer(ok([]));
  expect(chat.now).toMatchObject({ phase: 'idle', canSend: true });
  chat.type(' \n ');
  expect(chat.now.canSend).toBe(false);
  await chat.send();
  await chat.stop();
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
  expect(server.stopReply.ask).not.toHaveBeenCalled();
  chat.type('Leeks?');
  await chat.send();
  expect(chat.now).toMatchObject({ phase: 'sending', canSend: false });
  await server.sendMessage.answer(ok('2'));
  expect(chat.now).toMatchObject({ phase: 'running', canSend: false });

  chat.type('And rice?');
  expect(chat.now.canSend).toBe(false);
  await chat.send();
  await chat.stop();
  expect(chat.now).toMatchObject({ phase: 'stopping', canSend: false });
  await chat.stop();
  await server.stopReply.answer(ok(undefined));
  expect(chat.now.phase).toBe('stopping');
  emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
  expect(chat.now).toMatchObject({ phase: 'idle', canSend: true, text: 'And rice?' });
  expect(chat.now.announcement).toBe('Reply stopped');
  expect(server.sendMessage.ask).toHaveBeenCalledTimes(1);
  expect(server.stopReply.ask).toHaveBeenCalledExactlyOnceWith('2');
});

test('an ended login keeps the text', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  await server.createChat.answer(loginEnded);
  expect(chat.onLoginEnded).toHaveBeenCalledTimes(1);
  expect(chat.now).toMatchObject({ phase: 'idle', text: 'Leeks?', notice: undefined });

  await chat.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(loginEnded);
  expect(chat.onLoginEnded).toHaveBeenCalledTimes(2);
  expect(createDrafts().read('new')).toEqual({
    text: 'Leeks?',
    sendId: 'send-1',
    chatId: '9',
  });
  expect(server.readChat.ask).not.toHaveBeenCalled();
});

test('an ended login found while loading, stopping or streaming', async () => {
  const chat = openChat('7');
  await server.readChat.answer(loginEnded);
  expect(chat.onLoginEnded).toHaveBeenCalledTimes(1);
  expect(chat.now.state).toBe('failed');

  await chat.retryLoad();
  await server.readChat.answer(ok([reply('2', 'Make ', 'running')]));
  chat.type('Leeks?');
  await chat.stop();
  await server.stopReply.answer(loginEnded);
  expect(chat.onLoginEnded).toHaveBeenCalledTimes(2);
  expect(chat.now).toMatchObject({ phase: 'running', notice: undefined });

  emit((listener) => listener.onConnection(false));
  emit((listener) => listener.onLoginEnded());
  expect(chat.onLoginEnded).toHaveBeenCalledTimes(3);
  expect(chat.now.text).toBe('Leeks?');
  // The page asks no more: each answer would only say again that the login ended.
  await server.readChat.answer(loginEnded);
  await wait(60_000);
  expect(chat.onLoginEnded).toHaveBeenCalledTimes(3);
});

test('what the page does at an ended login is taken from its last drawing', async () => {
  const before = vi.fn();
  const after = vi.fn();
  const drafts = createDrafts();
  const { rerender, unmount } = renderHook(
    ({ onLoginEnded }) =>
      useChat('7', {
        api: {
          checkLogin: vi.fn(),
          listChats: vi.fn(),
          archiveChat: vi.fn(),
          unarchiveChat: vi.fn(),
          deleteChat: vi.fn(),
          clearChat: vi.fn(),
          compactChat: vi.fn(),
          readCredit: vi.fn(),
          readLastBackup: vi.fn(),
          readChat: server.readChat.ask,
          createChat: server.createChat.ask,
          sendMessage: server.sendMessage.ask,
          uploadFile: () => {
            throw new Error('No test here has a file');
          },
          readFile: () => Promise.reject(new Error('No test here has a file')),
          stopReply: server.stopReply.ask,
          decideCommand: server.decideCommand.ask,
          explainCommand: server.explainCommand.ask,
          listAlwaysAllowedCommands: vi.fn(),
          removeAlwaysAllowedCommand: vi.fn(),
          readToolCall: server.readToolCall.ask,
          explainToolCall: server.explainToolCall.ask,
          readChatMemories: vi.fn(),
          readMemorySaves: server.readMemorySaves,
          undoMemorySave: vi.fn(),
          setMemoryPinned: vi.fn(),
        },
        openReplyStream: vi.fn(),
        drafts,
        newSendId: vi.fn(),
        onChatCreated: vi.fn(),
        onLoginEnded,
      }),
    { initialProps: { onLoginEnded: before } },
  );
  unmountAll.push(unmount);
  rerender({ onLoginEnded: after });
  await server.readChat.answer(loginEnded);
  expect(before).not.toHaveBeenCalled();
  expect(after).toHaveBeenCalledTimes(1);
});

test('an ended login found while looking for a message', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(loginEnded);
  expect(chat.onLoginEnded).toHaveBeenCalledTimes(1);
  expect(chat.now).toMatchObject({ state: 'loaded', text: 'Leeks?' });
  await chat.send();
  await server.sendMessage.answer(refused(409, 'any sentence'));
  await server.readChat.answer(loginEnded);
  expect(chat.onLoginEnded).toHaveBeenCalledTimes(2);
  expect(chat.now).toMatchObject({ phase: 'idle', text: 'Leeks?' });
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
});

// A lost connection

test('a lost connection is told, and the reply goes on when it is back', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running', 1)]);
  emit((listener) => listener.onConnection(false));
  expect(chat.now).toMatchObject({ connectionLost: true, phase: 'running' });
  expect(chat.now.announcement).toBe('Connection lost');
  await server.readChat.answer(ok([reply('2', 'Make soup', 'running', 2)]));
  expect(shown(chat)).toEqual(['Make ']);

  emit((listener) => listener.onConnection(true));
  expect(chat.now).toMatchObject({ connectionLost: false, announcement: 'Replying' });
  emit((listener) => listener.onText('soup'));
  expect(shown(chat)).toEqual(['Make soup']);
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  expect(streams).toHaveLength(1);
});

test('Stop and a lost connection together ask for one load at a time', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running', 1)]);
  await chat.stop();
  await server.stopReply.answer(ok(undefined));
  emit((listener) => listener.onConnection(false));
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  await wait(3_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  await server.readChat.answer(ok([reply('2', 'Make ', 'stopped', 2)]));
  expect(chat.now.phase).toBe('idle');
});

test('a stopped reply still running in the loaded chat is looked at again', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running', 1)]);
  await chat.stop();
  await server.stopReply.answer(ok(undefined));
  await wait(3_000);
  await server.readChat.answer(ok([reply('2', 'Make ', 'running', 1)]));
  await wait(3_000);
  await server.readChat.answer(ok([reply('2', 'Make ', 'stopped', 2)]));
  expect(chat.now).toMatchObject({ phase: 'idle', announcement: 'Reply stopped' });
});

test('a Stop answered while a load is due puts that load off', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running', 1)]);
  emit((listener) => listener.onConnection(false));
  await server.readChat.answer(ok([reply('2', 'Make ', 'running', 1)]));
  await wait(2_000);
  await chat.stop();
  await server.stopReply.answer(ok(undefined));
  await wait(2_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  await wait(1_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
});

test('a message just sent stays the same one when its chat is loaded again', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(ok('2'));
  const keysBefore = chat.now.messages.map(({ key }) => key);
  emit((listener) => listener.onConnection(false));
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', 'Soup.', 'done', 3)]));
  expect(chat.now.messages.map(({ key }) => key)).toEqual(keysBefore);
});

test('a chat loaded after the stream came back is not used', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running', 1)]);
  emit((listener) => listener.onConnection(false));
  emit((listener) => listener.onConnection(true));
  await server.readChat.answer(ok([reply('2', 'Make soup', 'done', 3)]));
  expect(chat.now.phase).toBe('running');
  emit((listener) => listener.onText('soup'));
  expect(shown(chat)).toEqual(['Make soup']);
});

test('a reply whose stream never comes back ends once the loaded chat says so', async () => {
  const chat = await openLoaded('7', [sent('1', 'Leeks?'), reply('2', 'Make ', 'running', 1)]);
  chat.type('And rice?');
  emit((listener) => listener.onConnection(false));
  await server.readChat.answer(noConnection);
  expect(chat.now).toMatchObject({ state: 'loaded', phase: 'running' });
  await wait(3_000);
  await server.readChat.answer(ok([sent('1', 'Leeks?'), reply('2', 'Make soup', 'running', 2)]));
  expect(chat.now.phase).toBe('running');
  await wait(3_000);
  await server.readChat.answer(ok([sent('1', 'Leeks?'), reply('2', 'Make soup.', 'done', 4)]));
  expect(shown(chat)).toEqual(['Leeks?', 'Make soup.']);
  expect(chat.now).toMatchObject({ phase: 'idle', connectionLost: false, canSend: true });
  expect(chat.now).toMatchObject({ announcement: 'Reply finished', text: 'And rice?' });
  expect(openStreams()).toHaveLength(0);
});

test('a reply that is gone from its chat no longer holds it', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running', 1)]);
  emit((listener) => listener.onConnection(false));
  await server.readChat.answer(ok([]));
  expect(chat.now).toMatchObject({ phase: 'idle', connectionLost: false, announcement: '' });
  expect(openStreams()).toHaveLength(0);
});

test('the end of a reply also ends a lost connection', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running', 1)]);
  emit((listener) => listener.onConnection(false));
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  expect(chat.now).toMatchObject({ phase: 'idle', connectionLost: false });
  await server.readChat.answer(ok([]));
  expect(shown(chat)).toEqual(['Make ']);
});

// Steps and commands

function step(id: string, status: string, changes: Partial<ToolCall> = {}): ToolCall {
  return {
    id,
    parentToolCallId: null,
    name: 'Bash',
    status,
    textPosition: 0,
    inputText: '{"command":"rm old.txt"}',
    isInputCut: false,
    result: null,
    isResultCut: false,
    ...changes,
  };
}

function command(id: string, status: string, replyId = '2'): Command {
  return {
    id,
    replyId,
    askedByToolCallId: null,
    command: 'rm old.txt',
    timeout: null,
    status,
    isSudo: false,
    protectedService: null,
    waitsBecause: 'delete',
    warning: null,
    cannotRunMessage: null,
    canAlwaysAllow: true,
    isAlwaysAllowed: false,
    explanation: null,
    usedByToolCallId: null,
    createdAt: '2026-01-05T09:30:00.000Z',
    decidedAt: null,
  };
}

function withCommands(message: ChatMessage, ...commands: Command[]): ChatMessage {
  return { ...message, commands };
}

/** Each command on the page as its id and status, in chat order. */
function shownCommands(chat: ReturnType<typeof openChat>) {
  return chat.now.messages.flatMap(({ commands }) =>
    commands.map(({ id, status }) => `${id} ${status}`),
  );
}

async function setVisibility(state: DocumentVisibilityState) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

async function hideAndShowPage() {
  await setVisibility('hidden');
  await setVisibility('visible');
}

test('a loaded reply shows its steps and commands', async () => {
  const toolCalls = [step('4', 'failed'), step('5', 'a status of a newer server')];
  const commands = [command('1', 'denied'), command('3', 'waiting')];
  const chat = await openLoaded('7', [
    sent('1', 'Leeks?'),
    { ...reply('2', 'Soup.', 'done'), toolCalls, commands },
  ]);
  expect(chat.now.messages[0]).toMatchObject({ toolCalls: [], commands: [] });
  expect(chat.now.messages[1]).toMatchObject({ toolCalls, commands });
  expect(chat.now.commandRead).toBe('none');
});

test('a later event replaces the step', async () => {
  const chat = await openLoaded('7', [
    { ...reply('2', 'Make ', 'running', 2), toolCalls: [step('4', 'running')] },
  ]);
  emit((listener) => listener.onToolCall(step('5', 'running', { parentToolCallId: '4' })));
  const ended = step('4', 'done', { result: 'removed' });
  emit((listener) => listener.onToolCall(ended));
  expect(chat.now.messages[0]).toMatchObject({
    text: 'Make ',
    toolCalls: [ended, step('5', 'running', { parentToolCallId: '4' })],
  });
});

test('a step goes only to the reply that is followed', async () => {
  const chat = await openLoaded('7', [
    { ...reply('2', 'Soup.', 'done'), toolCalls: [step('4', 'done')] },
  ]);
  chat.type('And rice?');
  await chat.send();
  await server.sendMessage.answer(ok('6'));
  expect(chat.now.messages.slice(1)).toMatchObject([
    { role: 'user', toolCalls: [], commands: [] },
    { role: 'assistant', toolCalls: [], commands: [] },
  ]);
  emit((listener) => listener.onToolCall(step('8', 'running')));
  const stepIds = chat.now.messages.map(({ toolCalls }) => toolCalls.map(({ id }) => id));
  expect(stepIds).toEqual([['4'], [], ['8']]);
});

test.each([true, false])(
  'a step still running at the end is cut off (end saved: %s)',
  async (saved) => {
    const chat = await openLoaded('7', [reply('2', '', 'running')]);
    for (const status of ['done', 'failed', 'taken_back', 'running'])
      emit((listener) => listener.onToolCall(step(status, status)));
    emit((listener) => listener.onFinished({ status: 'done', saved }));
    const statuses = chat.now.messages[0]?.toolCalls.map(({ status }) => status);
    expect(statuses).toEqual(['done', 'failed', 'taken_back', 'interrupted']);
  },
);

test('a cleared chat loads', async () => {
  const cleared: ChatMessage = { ...sent('3', ''), role: 'clear' };
  const chat = await openLoaded('7', [
    sent('1', 'Leeks?'),
    reply('2', 'Soup.', 'done'),
    cleared,
    sent('4', 'Rice?'),
    reply('5', 'Fry ', 'running'),
  ]);
  expect(chat.now.messages.map(({ role }) => role)).toEqual([
    'user',
    'assistant',
    'clear',
    'user',
    'assistant',
  ]);
  expect(stream().replyId).toBe('5');
});

test('a command that starts to wait while the reply runs is shown', async () => {
  const earlier = reply('2', 'Soup.', 'done');
  const chat = await openLoaded('7', [
    withCommands(earlier, command('1', 'waiting')),
    sent('3', 'Rice?'),
    reply('4', 'Fry ', 'running', 1),
  ]);
  emit((listener) => listener.onToolCall(step('6', 'running')));
  emit((listener) => listener.onCommandWaiting('2'));
  expect(chat.now.commandRead).toBe('reading');
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);

  // The stream goes on during the read, so the page is ahead of the answer.
  emit((listener) => listener.onText('it.'));
  emit((listener) => listener.onToolCall(step('6', 'failed')));
  await server.readChat.answer(
    ok([
      withCommands(earlier, command('1', 'denied')),
      sent('3', 'Rice?'),
      {
        ...withCommands(reply('4', 'Fry ', 'running', 3), command('2', 'waiting', '4')),
        toolCalls: [step('6', 'running')],
      },
    ]),
  );
  expect(chat.now).toMatchObject({ commandRead: 'none', phase: 'running' });
  expect(shownCommands(chat)).toEqual(['1 denied', '2 waiting']);
  expect(chat.now.messages[2]).toMatchObject({ text: 'Fry it.', toolCalls: [step('6', 'failed')] });
  expect(streams).toHaveLength(1);
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
});

test('a second command during the read is not missed', async () => {
  const running = reply('2', '', 'running');
  const chat = await openLoaded('7', [running]);
  emit((listener) => listener.onCommandWaiting('1'));
  emit((listener) => listener.onCommandWaiting('3'));
  await server.readChat.answer(ok([withCommands(running, command('1', 'waiting'))]));
  expect(chat.now.commandRead).toBe('reading');
  await server.readChat.answer(
    ok([withCommands(running, command('1', 'waiting'), command('3', 'waiting'))]),
  );
  expect(chat.now.commandRead).toBe('none');
  expect(shownCommands(chat)).toEqual(['1 waiting', '3 waiting']);

  // Each read gives all commands of the reply, also those already shown.
  emit((listener) => listener.onCommandWaiting('5'));
  await server.readChat.answer(
    ok([
      withCommands(
        running,
        command('1', 'denied'),
        command('3', 'waiting'),
        command('5', 'waiting'),
      ),
    ]),
  );
  expect(shownCommands(chat)).toEqual(['1 denied', '3 waiting', '5 waiting']);
});

test('a command read that fails is tried again', async () => {
  const running = reply('2', '', 'running');
  const chat = await openLoaded('7', [running]);
  emit((listener) => listener.onCommandWaiting('1'));
  await server.readChat.answer(noConnection);
  expect(chat.now).toMatchObject({ commandRead: 'failed', state: 'loaded', phase: 'running' });

  await wait(2_999);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  await wait(1);
  // A notice of the failure stays until a try works, or the owner asks for one.
  expect(chat.now.commandRead).toBe('failed');
  await server.readChat.answer(refused(500, 'Something went wrong on the server'));
  expect(chat.now.commandRead).toBe('failed');

  await chat.retryCommandRead();
  expect(chat.now.commandRead).toBe('reading');
  await chat.retryCommandRead();
  expect(server.readChat.ask).toHaveBeenCalledTimes(4);
  await server.readChat.answer(ok([withCommands(running, command('1', 'waiting'))]));
  expect(chat.now.commandRead).toBe('none');
  expect(shownCommands(chat)).toEqual(['1 waiting']);
  await chat.retryCommandRead();
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(4);
});

const endedWithCommand = withCommands(reply('2', 'Asked.', 'done', 4), command('1', 'waiting'));

test.each(['on its way', 'failed'])(
  'a reply that ends during the read still shows its command (read %s)',
  async (state) => {
    const chat = await openLoaded('7', [reply('2', '', 'running')]);
    emit((listener) => listener.onCommandWaiting('1'));
    if (state === 'failed') await server.readChat.answer(noConnection);
    emit((listener) => listener.onFinished({ status: 'done', saved: true }));
    expect(chat.now).toMatchObject({ phase: 'idle', announcement: 'Reply finished' });
    expect(chat.now.commandRead).toBe(state === 'failed' ? 'failed' : 'reading');
    // The first read may have seen the reply before its end.
    if (state === 'on its way') await server.readChat.answer(ok([reply('2', '', 'running')]));
    expect(shownCommands(chat)).toEqual([]);
    await server.readChat.answer(ok([endedWithCommand]));
    expect(shownCommands(chat)).toEqual(['1 waiting']);
    expect(chat.now).toMatchObject({ commandRead: 'none', phase: 'idle' });
    expect(chat.now.announcement).toBe('A command waits for your decision');
    await wait(60_000);
    expect(server.readChat.ask).toHaveBeenCalledTimes(3);
  },
);

test('a command read after an end that was not saved is followed to that end again', async () => {
  const running = reply('2', 'Asked.', 'running', 4);
  const chat = await openLoaded('7', [running]);
  emit((listener) => listener.onCommandWaiting('1'));
  emit((listener) => listener.onFinished({ status: 'failed', error: 'Lost', saved: false }));
  await server.readChat.answer(noConnection);
  await server.readChat.answer(ok([withCommands(running, command('1', 'waiting'))]));
  // The server still holds the reply as running, and its stream tells the lost end again.
  expect(stream()).toMatchObject({ replyId: '2', after: 4 });
  emit((listener) => listener.onFinished({ status: 'failed', error: 'Lost', saved: false }));
  expect(chat.now).toMatchObject({ phase: 'idle', commandRead: 'none' });
  expect(chat.now.messages[0]?.status).toBe('end-not-saved');
  expect(shownCommands(chat)).toEqual(['1 waiting']);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
});

test('a lost stream that comes back does not drop the command read', async () => {
  const running = reply('2', '', 'running');
  const chat = await openLoaded('7', [running]);
  emit((listener) => listener.onCommandWaiting('1'));
  emit((listener) => listener.onConnection(false));
  emit((listener) => listener.onConnection(true));
  await server.readChat.answer(noConnection);
  await server.readChat.answer(noConnection);
  expect(chat.now.commandRead).toBe('reading');
  await server.readChat.answer(ok([withCommands(running, command('1', 'waiting'))]));
  expect(shownCommands(chat)).toEqual(['1 waiting']);
});

test.each([
  ['accepted', ok('4')],
  ['refused', refused(503, 'The server is shutting down')],
] as const)(
  'a message sent during the command read, and %s, does not drop it',
  async (_, answer) => {
    const chat = await openLoaded('7', [reply('2', '', 'running')]);
    emit((listener) => listener.onCommandWaiting('1'));
    emit((listener) => listener.onFinished({ status: 'done', saved: true }));
    await server.readChat.answer(noConnection);
    await server.readChat.answer(noConnection);
    expect(chat.now.commandRead).toBe('failed');
    chat.type('Rice?');
    await chat.send();
    // A read now would end the sending on the page, so it waits for the answer.
    await chat.retryCommandRead();
    expect(chat.now).toMatchObject({ commandRead: 'reading', phase: 'sending' });
    expect(server.readChat.ask).toHaveBeenCalledTimes(3);
    await server.sendMessage.answer(answer);
    const isAccepted = answer.ok;
    const newer = isAccepted ? [sent('3', 'Rice?', 'send-1'), reply('4', '', 'running')] : [];
    await server.readChat.answer(ok([endedWithCommand, ...newer]));
    expect(shownCommands(chat)).toEqual(['1 waiting']);
    expect(chat.now).toMatchObject({
      commandRead: 'none',
      phase: isAccepted ? 'running' : 'idle',
    });
  },
);

test('an ended login fails the command read, which can be asked for again', async () => {
  const running = reply('2', '', 'running');
  const chat = await openLoaded('7', [running]);
  emit((listener) => listener.onCommandWaiting('1'));
  await server.readChat.answer(loginEnded);
  expect(chat.onLoginEnded).toHaveBeenCalledTimes(1);
  expect(chat.now.commandRead).toBe('failed');
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);

  await chat.retryCommandRead();
  emit((listener) => listener.onLoginEnded());
  expect(chat.onLoginEnded).toHaveBeenCalledTimes(2);
  expect(chat.now.commandRead).toBe('failed');
  await server.readChat.answer(noConnection);

  await chat.retryCommandRead();
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  chat.type('Rice?');
  await chat.send();
  await server.sendMessage.answer(loginEnded);
  expect(chat.now).toMatchObject({ commandRead: 'failed', phase: 'idle' });
});

test('a chat found gone by the command read was deleted', async () => {
  const chat = await openLoaded('7', [reply('2', '', 'running')]);
  emit((listener) => listener.onCommandWaiting('1'));
  await server.readChat.answer(refused(404, 'This chat does not exist'));
  expect(chat.now).toMatchObject({ state: 'deleted', messages: [], commandRead: 'none' });
});

test('coming back to the page reads a chat with a waiting command', async () => {
  const asked = reply('2', 'Asked.', 'done');
  const chat = await openLoaded('7', [withCommands(asked, command('1', 'waiting'))]);
  await setVisibility('hidden');
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
  await setVisibility('visible');
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  // The command did load, so nothing says that it did not.
  await server.readChat.answer(noConnection);
  expect(chat.now.commandRead).toBe('none');
  await wait(3_000);
  await server.readChat.answer(ok([withCommands(asked, command('1', 'denied'))]));
  expect(shownCommands(chat)).toEqual(['1 denied']);
});

test('a chat that was left does not read when the page comes back', async () => {
  const chat = await openLoaded('7', [
    withCommands(reply('2', 'Asked.', 'done'), command('1', 'waiting')),
  ]);
  chat.goTo();
  await hideAndShowPage();
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
});

test('a reply that ends while the page that came back reads is read again', async () => {
  const asked = withCommands(reply('2', 'Asked.', 'done'), command('1', 'waiting'));
  const chat = await openLoaded('7', [asked, reply('4', '', 'running')]);
  await hideAndShowPage();
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  await server.readChat.answer(noConnection);
  await server.readChat.answer(
    ok([withCommands(asked, command('1', 'denied')), reply('4', '', 'done')]),
  );
  expect(shownCommands(chat)).toEqual(['1 denied']);
});

test('coming back to the page during a send reads the chat after the answer', async () => {
  const asked = withCommands(reply('2', 'Asked.', 'done'), command('1', 'waiting'));
  const chat = await openLoaded('7', [asked]);
  chat.type('Rice?');
  await chat.send();
  await hideAndShowPage();
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
  expect(chat.now.phase).toBe('sending');
  await server.sendMessage.answer(ok('4'));
  await server.readChat.answer(
    ok([
      withCommands(asked, command('1', 'denied')),
      sent('3', 'Rice?', 'send-1'),
      reply('4', '', 'running'),
    ]),
  );
  expect(shownCommands(chat)).toEqual(['1 denied']);
  expect(chat.now.phase).toBe('running');
});

test('coming back to the page while a refusal is looked at reads the chat once more', async () => {
  const asked = withCommands(reply('2', 'Asked.', 'done'), command('1', 'waiting'));
  const chat = await openLoaded('7', [asked]);
  chat.type('Rice?');
  await chat.send();
  await server.sendMessage.answer(refused(409, 'any sentence'));
  await hideAndShowPage();
  // This answer may have left the server before the page was hidden.
  await server.readChat.answer(ok([asked]));
  expect(shownCommands(chat)).toEqual(['1 waiting']);
  await server.readChat.answer(ok([withCommands(asked, command('1', 'denied'))]));
  expect(shownCommands(chat)).toEqual(['1 denied']);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
});

test('with no command waiting, a send is followed by no read of its own', async () => {
  const chat = await openLoaded('7', [
    withCommands(reply('2', 'Asked.', 'done'), command('1', 'denied')),
  ]);
  chat.type('Rice?');
  await chat.send();
  await server.sendMessage.answer(refused(409, 'any sentence'));
  await server.readChat.answer(ok([reply('2', 'Asked.', 'done')]));
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);

  await chat.send();
  chat.goTo('8');
  chat.goTo('7');
  await server.sendMessage.answer(ok('4'));
  expect(server.readChat.ask.mock.calls).toEqual([['7'], ['7'], ['8']]);
});

test('coming back to a chat with a waiting command reads it, also after a send', async () => {
  const asked = withCommands(reply('2', 'Asked.', 'done'), command('1', 'waiting'));
  const denied = withCommands(asked, command('1', 'denied'));
  const chat = await openLoaded('7', [asked]);
  chat.type('Rice?');
  await chat.send();
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  chat.goTo('7');
  expect(chat.now.phase).toBe('sending');
  await server.sendMessage.answer(ok('4'));
  await server.readChat.answer(
    ok([denied, sent('3', 'Rice?', 'send-1'), reply('4', '', 'running')]),
  );
  expect(shownCommands(chat)).toEqual(['1 denied']);

  chat.goTo('8');
  await server.readChat.answer(ok([]));
  chat.goTo('7');
  await server.readChat.answer(ok([asked]));
  expect(shownCommands(chat)).toEqual(['1 waiting']);
});

// Its text can have left the list of always allowed ones meanwhile.
test('coming back during a send to a chat with a decided command reads it after the answer', async () => {
  const askedWith = (isAlwaysAllowed: boolean) =>
    withCommands(reply('2', 'Asked.', 'done'), { ...command('1', 'used'), isAlwaysAllowed });
  const chat = await openLoaded('7', [askedWith(true)]);
  chat.type('Rice?');
  await chat.send();
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  chat.goTo('7');
  await server.sendMessage.answer(ok('4'));
  await server.readChat.answer(
    ok([askedWith(false), sent('3', 'Rice?', 'send-1'), reply('4', '', 'running')]),
  );
  const shown = chat.now.messages.flatMap(({ commands }) => commands);
  expect(shown.map(({ isAlwaysAllowed }) => isAlwaysAllowed)).toEqual([false]);
});

// The figures of a chat

/** An ended reply that was asked of Opus. */
function opusReply(id: string, text: string, costUsd: number): ChatMessage {
  const usage = { inputTokens: 1_000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0 };
  return { ...reply(id, text, 'done'), model: 'opus', effort: 'high', costUsd, usage };
}

test('figures come with each read', async () => {
  const chat = openChat('7');
  expect(chat.now.figures).toBeUndefined();
  const first = [sent('1', 'Leeks?'), opusReply('2', 'Yes.', 0.25)];
  await server.readChat.answer(ok(first));
  expect(chat.now.figures).toEqual(chatFiguresFrom(first));
  expect(chat.now.figures).toMatchObject({ heldModel: 'opus', costUsd: 0.25 });

  await chat.readAgain();
  const later = [...first, sent('3', 'Rice?'), opusReply('4', 'No.', 0.5)];
  await server.readChat.answer(ok(later));
  expect(chat.now.figures).toEqual(chatFiguresFrom(later));

  chat.goTo('8');
  expect(chat.now.figures).toBeUndefined();
  chat.goTo();
  expect(chat.now.figures).toEqual(chatFiguresFrom([]));
});

test('a chat that did not load has no figures', async () => {
  const chat = openChat('7');
  await server.readChat.answer(noConnection);
  expect(chat.now.figures).toBeUndefined();
});

test('text that arrives keeps the same figures', async () => {
  const chat = await openLoaded('7', [sent('1', 'Leeks?'), opusReply('2', 'Yes.', 0.25)]);
  const { figures } = chat.now;
  expect(figures).toBeDefined();
  chat.type('Rice?');
  expect(chat.now.figures).toBe(figures);
  await chat.send();
  expect(chat.now.figures).toBe(figures);
  await server.sendMessage.answer(ok('4'));
  emit((listener) => listener.onText('No.'));
  expect(shown(chat)).toEqual(['Leeks?', 'Yes.', 'Rice?', 'No.']);
  expect(chat.now.figures).toBe(figures);
});

test('the figures of a running reply change once, with the read after its end', async () => {
  const running = [sent('1', 'Leeks?'), reply('2', '', 'running')];
  const chat = await openLoaded('7', running);
  const { figures } = chat.now;
  emit((listener) => listener.onText('Yes.'));
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  expect(chat.now.figures).toBe(figures);
  await server.readChat.answer(ok([sent('1', 'Leeks?'), opusReply('2', 'Yes.', 0.25)]));
  expect(chat.now.figures).toMatchObject({ costUsd: 0.25, hasEndedReply: true });
  expect(chat.now).toMatchObject({ phase: 'idle', announcement: 'Reply finished' });
});

test.each([
  ['done', true],
  ['failed', true],
  ['interrupted', true],
  ['stopped', true],
  ['failed', false],
] as const)("a reply's end reads the chat once: %s, saved %s", async (status, saved) => {
  await openLoaded('7', [reply('2', '', 'running')]);
  emit((listener) => listener.onFinished({ status, saved }));
  // One that was stopped elsewhere may have been stopped by a delete, which is not done at once.
  if (status === 'stopped') await wait(3_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  await server.readChat.answer(ok([reply('2', '', status)]));
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
});

test('each reply that is sent here is read at its end', async () => {
  const chat = await openLoaded('7');
  const messages: ChatMessage[] = [];
  for (const turn of [1, 2]) {
    chat.type(`Leeks ${turn}?`);
    await chat.send();
    await server.sendMessage.answer(ok(`${turn}1`));
    expect(server.readChat.ask).toHaveBeenCalledTimes(turn);
    emit((listener) => listener.onFinished({ status: 'done', saved: true }));
    messages.push(sent(`${turn}0`, `Leeks ${turn}?`, `send-${turn}`), opusReply(`${turn}1`, '', 1));
    await server.readChat.answer(ok(messages));
    expect(chat.now.figures?.costUsd).toBe(turn);
  }
});

test('a message sent during the read after an end reads the chat after its answer', async () => {
  const chat = await openLoaded('7', [reply('2', '', 'running')]);
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  chat.type('Rice?');
  await chat.send();
  const ended = opusReply('2', '', 0.25);
  await server.readChat.answer(ok([ended]));
  expect(chat.now).toMatchObject({ phase: 'sending', figures: { costUsd: 0 } });

  await server.sendMessage.answer(ok('4'));
  await server.readChat.answer(
    ok([ended, sent('3', 'Rice?', 'send-1'), reply('4', '', 'running')]),
  );
  expect(chat.now).toMatchObject({ phase: 'running', figures: { costUsd: 0.25 } });
});

test('a failed read after the end keeps the figures', async () => {
  const chat = await openLoaded('7', [opusReply('1', '', 0.25), reply('2', '', 'running')]);
  const { figures } = chat.now;
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  await server.readChat.answer(noConnection);
  expect(chat.now.figures).toBe(figures);
  expect(chat.now).toMatchObject({ state: 'loaded', notice: undefined });

  await wait(2_999);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  await wait(1);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
  await server.readChat.answer(ok([opusReply('1', '', 0.25), opusReply('2', '', 0.5)]));
  expect(chat.now.figures?.costUsd).toBe(0.75);
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
});

test('a look at the tab reads the chat', async () => {
  const chat = await openLoaded('7', [opusReply('1', '', 0.25)]);
  await setVisibility('hidden');
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
  await setVisibility('visible');
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  await server.readChat.answer(ok([opusReply('1', '', 0.25), opusReply('2', '', 0.5)]));
  expect(chat.now.figures?.costUsd).toBe(0.75);
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
});

test('a look soon after a reply was stopped elsewhere leaves the later read', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
  emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
  await wait(1_000);
  await hideAndShowPage();
  await wait(1_999);
  // The delete that stopped it may not be done, and the later read tells all that a look would.
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
  await wait(1);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  await server.readChat.answer(ok([reply('2', 'Make ', 'stopped')]));

  await hideAndShowPage();
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
  await server.readChat.answer(refused(404, 'This chat does not exist'));
  expect(chat.now.state).toBe('deleted');
});

test('a look after a refused Stop of a reply stopped elsewhere leaves the later read', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
  await chat.stop();
  emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
  await server.readChat.answer(ok([reply('2', 'Make ', 'stopped')]));
  await server.stopReply.answer(refused(409, 'This reply is not running'));
  await hideAndShowPage();
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  await wait(3_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
});

test('a refused Stop, a look, then a send within the 3 s reads the chat after the answer', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
  await chat.stop();
  emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
  await server.readChat.answer(ok([reply('2', 'Make ', 'stopped')]));
  await server.stopReply.answer(refused(409, 'This reply is not running'));
  await hideAndShowPage();
  await wait(2_000);
  chat.type('Rice?');
  await chat.send();
  await wait(3_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  await server.sendMessage.answer(ok('4'));
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
  const messages = [reply('2', 'Make ', 'stopped'), sent('3', 'Rice?', 'send-1')];
  await server.readChat.answer(ok([...messages, reply('4', '', 'running')]));
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
});

test('no read while a message is on its way', async () => {
  const chat = await openLoaded('7', [opusReply('1', '', 0.25)]);
  chat.type('Rice?');
  await chat.send();
  await hideAndShowPage();
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
  expect(chat.now.phase).toBe('sending');
  // What the look would have shown is read once the answer is there.
  await server.sendMessage.answer(ok('4'));
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
});

test('a look at the new chat asks the server nothing', async () => {
  openChat();
  await hideAndShowPage();
  expect(server.readChat.ask).not.toHaveBeenCalled();
});

// Decisions about commands

const ALLOW_LOST = 'Not allowed: your decision did not arrive. Press Allow to try again.';
const DENY_LOST = 'Not denied: your decision did not arrive. Press Deny to try again.';
const DECISION_UNKNOWN =
  'No connection to the server. It is not known whether your decision arrived. This page keeps checking.';
const serverFailed = refused(500, 'Something went wrong on the server');

/** A chat whose first reply asked for these commands. */
function chatWith(...commands: Command[]) {
  return [sent('1', 'Tidy up'), withCommands(reply('2', 'Asked.', 'done'), ...commands)];
}

/** A command the owner can allow. */
function explained(id: string, status = 'waiting'): Command {
  return { ...command(id, status), explanation: 'Deletes old.txt.' };
}

test('an allowed command starts a reply that is followed', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  expect(server.decideCommand.ask).toHaveBeenCalledExactlyOnceWith('5', 'allow');
  expect(chat.now).toMatchObject({ phase: 'idle', sentCount: 0 });
  expect(chat.now.decisions).toEqual({ 5: 'allow' });

  await server.decideCommand.answer(ok('6'));
  expect(chat.now.messages.at(-1)).toMatchObject({ id: '6', role: 'assistant', status: 'running' });
  expect(chat.now).toMatchObject({ phase: 'running', sentCount: 1 });
  expect(stream()).toMatchObject({ replyId: '6', after: 0 });
  // The answer alone shows nothing as decided.
  expect(shownCommands(chat)).toEqual(['5 waiting']);
  expect(chat.now.decisions).toEqual({ 5: 'allow' });

  emit((listener) => listener.onText('Removed.'));
  const stored = chatWith(explained('5', 'allowed'));
  await server.readChat.answer(ok([...stored, reply('6', '', 'running')]));
  expect(shownCommands(chat)).toEqual(['5 allowed']);
  expect(chat.now).toMatchObject({ phase: 'running' });
  expect(chat.now.decisions).toEqual({});
  expect(chat.now.commandNotices).toEqual({});
  expect(shown(chat)).toEqual(['Tidy up', 'Asked.', 'Removed.']);
  expect(streams).toHaveLength(1);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
});

test('a decision shows only once it is read', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'deny');
  expect(server.decideCommand.ask).toHaveBeenCalledExactlyOnceWith('5', 'deny');
  await server.decideCommand.answer(ok(undefined));
  expect(shownCommands(chat)).toEqual(['5 waiting']);
  expect(chat.now.decisions).toEqual({ 5: 'deny' });

  // It is known to have arrived, so a read that fails is only made again.
  await server.readChat.answer(noConnection);
  expect(chat.now.decisions).toEqual({ 5: 'deny' });
  expect(chat.now.commandNotices).toEqual({});
  await wait(3_000);
  await server.readChat.answer(ok(chatWith(explained('5', 'denied'))));
  expect(shownCommands(chat)).toEqual(['5 denied']);
  expect(chat.now).toMatchObject({ phase: 'idle', sentCount: 0 });
  expect(chat.now.decisions).toEqual({});
  expect(openStreams()).toHaveLength(0);
});

// When a press counts

test('allow is not sent while a reply runs', async () => {
  const chat = await openLoaded('7', [...chatWith(explained('5')), reply('6', '', 'running')]);
  await chat.decide('5', 'allow');
  await chat.stop();
  expect(chat.now.phase).toBe('stopping');
  await chat.decide('5', 'allow');
  expect(server.decideCommand.ask).not.toHaveBeenCalled();
  expect(chat.now.decisions).toEqual({});
});

test('allow is not sent while a message is on its way', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  chat.type('Rice?');
  await chat.send();
  await chat.decide('5', 'allow');
  expect(server.decideCommand.ask).not.toHaveBeenCalled();
});

test.each(['allow', 'deny'] as const)(
  'allow is not sent while another decision is on its way: %s',
  async (first) => {
    const chat = await openLoaded('7', chatWith(explained('5'), explained('8')));
    await chat.decide('5', first);
    await chat.decide('8', 'allow');
    await chat.decide('5', 'allow');
    await chat.decide('5', 'deny');
    expect(server.decideCommand.ask).toHaveBeenCalledExactlyOnceWith('5', first);

    // Also once it is answered, until a read shows it.
    await server.decideCommand.answer(noConnection);
    await chat.decide('8', 'allow');
    expect(server.decideCommand.ask).toHaveBeenCalledTimes(1);
  },
);

test('deny is sent while a reply runs', async () => {
  const running = reply('6', '', 'running');
  const chat = await openLoaded('7', [
    ...chatWith(explained('5'), command('8', 'waiting')),
    running,
  ]);
  // Neither another decision nor a missing explanation holds it back.
  await chat.decide('5', 'deny');
  await chat.decide('8', 'deny');
  expect(server.decideCommand.ask.mock.calls).toEqual([
    ['5', 'deny'],
    ['8', 'deny'],
  ]);
  await server.decideCommand.answer(ok(undefined));
  await server.decideCommand.answer(ok(undefined));
  await server.readChat.answer(noConnection);
  await server.readChat.answer(
    ok([...chatWith(explained('5', 'denied'), command('8', 'denied')), running]),
  );
  expect(shownCommands(chat)).toEqual(['5 denied', '8 denied']);
  expect(chat.now).toMatchObject({ phase: 'running' });
  expect(chat.now.decisions).toEqual({});
  expect(chat.now.announcement).toBe('Command denied');
});

test('allow is not sent before the command is explained', async () => {
  const chat = await openLoaded('7', chatWith(command('5', 'waiting')));
  await chat.decide('5', 'allow');
  expect(server.decideCommand.ask).not.toHaveBeenCalled();
});

test.each(['', ' \n'])('allow is not sent with an explanation without words: %j', async (text) => {
  const chat = await openLoaded('7', chatWith({ ...explained('5'), explanation: text }));
  await chat.decide('5', 'allow');
  expect(server.decideCommand.ask).not.toHaveBeenCalled();
});

test('allow is sent only for a command that waits and can run', async () => {
  const noHelper = { ...explained('8'), cannotRunMessage: 'Gengar has no sudo helper yet' };
  const others = ['allowed', 'denied', 'used', 'always_allowed', 'a status of a newer server'];
  const commands = others.map((status, at) => explained(`${at + 10}`, status));
  const chat = await openLoaded('7', chatWith(noHelper, ...commands));
  for (const { id } of [noHelper, ...commands]) await chat.decide(id, 'allow');
  await chat.decide('99', 'allow');
  expect(server.decideCommand.ask).not.toHaveBeenCalled();
});

// Refused, lost and unknown

test.each([
  ['allow', refused(402, 'The credit is used up'), 'Not allowed. The credit is used up.'],
  ['allow', refused(400, 'An id is wrong'), 'Not allowed. An id is wrong.'],
  ['deny', refused(403, 'Another account'), 'Not denied. Another account.'],
] as const)(
  'a refused decision says so and can be pressed again: %s, %j',
  async (decision, refusal, words) => {
    const chat = await openLoaded('7', chatWith(explained('5')));
    await chat.decide('5', decision);
    await server.decideCommand.answer(refusal);
    expect(chat.now).toMatchObject({ phase: 'idle', notice: undefined });
    expect(chat.now.decisions).toEqual({});
    expect(chat.now.commandNotices).toEqual({ 5: `${words} The command still waits.` });
    expect(server.readChat.ask).toHaveBeenCalledTimes(1);

    await chat.decide('5', decision);
    expect(chat.now.decisions).toEqual({ 5: decision });
    expect(chat.now.commandNotices).toEqual({});
    expect(server.decideCommand.ask).toHaveBeenCalledTimes(2);
  },
);

test('a decision that finds the login ended leaves no notice', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  await server.decideCommand.answer(loginEnded);
  expect(chat.onLoginEnded).toHaveBeenCalledTimes(1);
  expect(chat.now.decisions).toEqual({});
  expect(chat.now.commandNotices).toEqual({});
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
});

test.each([noConnection, serverFailed, refused(202, 'The server answered 202')])(
  'a lost answer reads the chat: %j',
  async (lost) => {
    const chat = await openLoaded('7', chatWith(explained('5')));
    await chat.decide('5', 'allow');
    await server.decideCommand.answer(lost);
    expect(server.readChat.ask).toHaveBeenCalledTimes(2);
    expect(chat.now.decisions).toEqual({ 5: 'allow' });
    expect(chat.now.commandNotices).toEqual({});
  },
);

test.each([noConnection, serverFailed])(
  'a lost answer that was stored shows as decided: %j',
  async (lost) => {
    const chat = await openLoaded('7', chatWith(explained('5')));
    await chat.decide('5', 'allow');
    await server.decideCommand.answer(lost);
    const stored = chatWith(explained('5', 'allowed'));
    await server.readChat.answer(ok([...stored, reply('6', 'Rem', 'running', 2)]));
    expect(shownCommands(chat)).toEqual(['5 allowed']);
    expect(chat.now).toMatchObject({ phase: 'running' });
    expect(chat.now.decisions).toEqual({});
    expect(chat.now.commandNotices).toEqual({});
    expect(chat.now.announcement).toBe('Command allowed');
    expect(stream()).toMatchObject({ replyId: '6', after: 2 });
    expect(server.decideCommand.ask).toHaveBeenCalledTimes(1);
  },
);

test.each([
  ['allow', noConnection, ALLOW_LOST],
  ['deny', noConnection, DENY_LOST],
  ['deny', ok(undefined), DENY_LOST],
  [
    'allow',
    serverFailed,
    'Not allowed. Something went wrong on the server. The command still waits.',
  ],
] as const)(
  'a lost answer that was not stored asks to try again: %s, %j',
  async (decision, lost, notice) => {
    const chat = await openLoaded('7', chatWith(explained('5')));
    await chat.decide('5', decision);
    await server.decideCommand.answer(lost);
    await server.readChat.answer(ok(chatWith(explained('5'))));
    expect(chat.now.decisions).toEqual({});
    expect(chat.now.commandNotices).toEqual({ 5: notice });
    expect(chat.now.announcement).toBe('');
    expect(server.decideCommand.ask).toHaveBeenCalledTimes(1);

    // Decided in another tab after that, so it no longer waits.
    await hideAndShowPage();
    await server.readChat.answer(ok(chatWith(explained('5', 'denied'))));
    expect(chat.now.commandNotices).toEqual({});
    // Another decision than the lost one is not announced as made here.
    if (decision === 'allow') expect(chat.now.announcement).toBe('');
  },
);

test('an unknown decision keeps checking', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  await server.decideCommand.answer(noConnection);
  for (const failure of [noConnection, serverFailed, loginEnded]) {
    await server.readChat.answer(failure);
    expect(chat.now.decisions).toEqual({ 5: 'allow' });
    expect(chat.now.commandNotices).toEqual({ 5: DECISION_UNKNOWN });
    await chat.decide('5', 'allow');
    await chat.decide('5', 'deny');
    await wait(2_999);
    expect(server.readChat.waiting).toHaveLength(0);
    await wait(1);
    expect(server.readChat.waiting).toHaveLength(1);
  }
  await server.readChat.answer(ok(chatWith(explained('5'))));
  expect(chat.now.decisions).toEqual({});
  expect(chat.now.commandNotices).toEqual({ 5: ALLOW_LOST });
  expect(server.readChat.ask).toHaveBeenCalledTimes(5);
  expect(server.decideCommand.ask).toHaveBeenCalledTimes(1);
});

test.each([noConnection, refused(504, 'The server answered 504')])(
  'a decision stored after the first read is found by a later one: %j',
  async (lost) => {
    const chat = await openLoaded('7', chatWith(explained('5')));
    await chat.decide('5', 'allow');
    await server.decideCommand.answer(lost);
    await server.readChat.answer(ok(chatWith(explained('5'))));
    const notices = chat.now.commandNotices;
    expect(Object.keys(notices)).toEqual(['5']);

    // Reads 3 and 10 seconds after the first, which change nothing.
    for (const [index, seconds] of [3, 7].entries()) {
      await wait(seconds * 1_000 - 1);
      expect(server.readChat.ask).toHaveBeenCalledTimes(index + 2);
      await wait(1);
      expect(server.readChat.ask).toHaveBeenCalledTimes(index + 3);
      await server.readChat.answer(ok(chatWith(explained('5'))));
      expect(chat.now.commandNotices).toEqual(notices);
      expect(chat.now.decisions).toEqual({});
    }
    await wait(20_000);
    const stored = chatWith(explained('5', 'allowed'));
    await server.readChat.answer(ok([...stored, reply('6', '', 'running')]));
    expect(shownCommands(chat)).toEqual(['5 allowed']);
    expect(chat.now.commandNotices).toEqual({});
    expect(chat.now.announcement).toBe('Command allowed');
    expect(stream().replyId).toBe('6');
    await wait(60_000);
    expect(server.readChat.ask).toHaveBeenCalledTimes(5);
    expect(server.decideCommand.ask).toHaveBeenCalledTimes(1);
  },
);

test.each(['a read that shows it decided', 'the chat gone'])(
  'the later reads for a lost decision end with %s',
  async (end) => {
    const chat = await openLoaded('7', chatWith(explained('5')));
    await chat.decide('5', 'deny');
    await server.decideCommand.answer(noConnection);
    await server.readChat.answer(ok(chatWith(explained('5'))));
    await wait(3_000);
    const decided = ok(chatWith(explained('5', 'denied')));
    const gone = refused(404, 'This chat does not exist');
    await server.readChat.answer(end === 'the chat gone' ? gone : decided);
    expect(vi.getTimerCount()).toBe(0);
    await wait(60_000);
    expect(server.readChat.ask).toHaveBeenCalledTimes(3);
  },
);

test('no later read for a lost decision is made while the owner is away', async () => {
  const chat = await openWithLostAllow();
  chat.goTo();
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
});

/** The answer to an Allow is lost, and the first read after it shows that the command waits. */
async function openWithLostAllow() {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  await server.decideCommand.answer(noConnection);
  await server.readChat.answer(ok(chatWith(explained('5'))));
  return chat;
}

test('the later reads go on after coming back', async () => {
  const chat = await openWithLostAllow();
  await wait(5_000);
  await server.readChat.answer(ok(chatWith(explained('5'))));
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  await wait(4_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(4);
  chat.goTo('7');
  await server.readChat.answer(ok(chatWith(explained('5'))));
  expect(server.readChat.ask).toHaveBeenCalledTimes(5);

  // 10 and 30 seconds after the read that showed the command as waiting.
  await wait(1_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(6);
  await server.readChat.answer(ok(chatWith(explained('5'))));
  await wait(20_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(7);
  const stored = chatWith(explained('5', 'allowed'));
  await server.readChat.answer(ok([...stored, reply('6', '', 'running')]));
  expect(chat.now.announcement).toBe('Command allowed');
  expect(stream().replyId).toBe('6');
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(7);
});

test.each(['before the answer was lost', 'before the first read'])(
  'a chat left %s has its later reads on coming back',
  async (moment) => {
    const chat = await openLoaded('7', chatWith(explained('5')));
    await chat.decide('5', 'allow');
    if (moment === 'before the answer was lost') chat.goTo();
    await server.decideCommand.answer(noConnection);
    if (moment === 'before the first read') {
      chat.goTo();
      await server.readChat.answer(ok([]));
    }
    chat.goTo('7');
    await server.readChat.answer(ok(chatWith(explained('5'))));
    const readsBefore = server.readChat.ask.mock.calls.length;
    await wait(3_000);
    expect(server.readChat.ask).toHaveBeenCalledTimes(readsBefore + 1);
  },
);

test('the later reads of one chat are not made at another', async () => {
  const chat = await openWithLostAllow();
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  await wait(60_000);
  expect(server.readChat.ask.mock.calls).toEqual([['7'], ['7'], ['8']]);
});

test.each([402, 403])('a refused second press does not end the later reads: %i', async (status) => {
  const chat = await openWithLostAllow();
  await chat.decide('5', 'deny');
  await server.decideCommand.answer(refused(status, 'any sentence'));
  const notice = 'Not denied. any sentence. The command still waits.';
  expect(chat.now.commandNotices).toEqual({ 5: notice });
  await wait(3_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
  await server.readChat.answer(ok([...chatWith(explained('5', 'allowed'))]));
  expect(chat.now.commandNotices).toEqual({});
  expect(chat.now.announcement).toBe('Command allowed');
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
});

test('the later reads count from the read that shows the command as waiting', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  await server.decideCommand.answer(noConnection);
  await wait(15_000);
  await server.readChat.answer(ok(chatWith(explained('5'))));
  await wait(2_999);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  await wait(1);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
});

test('a second lost answer begins the later reads anew', async () => {
  const chat = await openWithLostAllow();
  await wait(2_000);
  await chat.decide('5', 'deny');
  await server.decideCommand.answer(noConnection);
  await server.readChat.answer(ok(chatWith(explained('5'))));
  await wait(2_999);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
  await wait(1);
  expect(server.readChat.ask).toHaveBeenCalledTimes(4);
});

test('a refusal before the chat has loaded again keeps its notice', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  chat.goTo();
  chat.goTo('7');
  await server.decideCommand.answer(refused(402, 'The credit is used up'));
  const notices = { 5: 'Not allowed. The credit is used up. The command still waits.' };
  expect(chat.now).toMatchObject({ state: 'loading' });
  expect(chat.now.commandNotices).toEqual(notices);
  await server.readChat.answer(ok(chatWith(explained('5'))));
  expect(chat.now.commandNotices).toEqual(notices);
});

test('a refusal after the chat was found gone leaves no notice', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  await hideAndShowPage();
  await server.readChat.answer(refused(404, 'This chat does not exist'));
  await server.decideCommand.answer(refused(402, 'The credit is used up'));
  expect(chat.now).toMatchObject({ state: 'deleted', decisions: {} });
  expect(chat.now.commandNotices).toEqual({});
});

test('a refusal that was no lost answer is not looked at again', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  await server.decideCommand.answer(refused(409, 'It cannot run'));
  // The decision arrived, so a read that fails does not make that unknown.
  await server.readChat.answer(noConnection);
  expect(chat.now.decisions).toEqual({ 5: 'allow' });
  expect(chat.now.commandNotices).toEqual({});
  await wait(3_000);
  await server.readChat.answer(ok(chatWith(explained('5'))));
  expect(chat.now.commandNotices).toEqual({
    5: 'Not allowed. It cannot run. The command still waits.',
  });
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
});

test('a refusal that comes after the command was decided elsewhere leaves no notice', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  await hideAndShowPage();
  await server.readChat.answer(ok(chatWith(explained('5', 'denied'))));
  await server.decideCommand.answer(refused(403, 'Another account'));
  expect(shownCommands(chat)).toEqual(['5 denied']);
  expect(chat.now.decisions).toEqual({});
  expect(chat.now.commandNotices).toEqual({});
});

test('a chat found gone after a decision leaves nothing to wait for', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  await server.decideCommand.answer(noConnection);
  await server.readChat.answer(noConnection);
  expect(chat.now.commandNotices).toEqual({ 5: DECISION_UNKNOWN });
  await wait(3_000);
  await server.readChat.answer(refused(404, 'This chat does not exist'));
  expect(chat.now.state).toBe('deleted');
  expect(chat.now.decisions).toEqual({});
  expect(chat.now.commandNotices).toEqual({});
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
});

test.each([refused(404, 'This command does not exist'), refused(404, 'The server answered 404')])(
  'a decision on a command that is gone reads the chat: %j',
  async (notFound) => {
    const chat = await openLoaded('7', chatWith(explained('5')));
    chat.type('Leeks?');
    await chat.decide('5', 'allow');
    await server.decideCommand.answer(notFound);
    expect(server.readChat.ask).toHaveBeenCalledTimes(2);
    // Only the 404 of the chat itself ends it.
    expect(chat.now).toMatchObject({ state: 'loaded', text: 'Leeks?', decisions: {} });
    await server.readChat.answer(refused(404, 'This chat does not exist'));
    expect(chat.now).toMatchObject({ state: 'deleted', text: '', commandNotices: {} });
    expect(chat.now.announcement).toBe('This chat was deleted. What you had not sent is gone too.');
  },
);

test('a chat that is still there after a decision answered 404 stays as it is', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  chat.type('Leeks?');
  await chat.decide('5', 'allow');
  await server.decideCommand.answer(refused(404, 'The server answered 404'));
  await server.readChat.answer(ok(chatWith(explained('5'))));
  expect(chat.now).toMatchObject({ state: 'loaded', text: 'Leeks?', decisions: {} });
  expect(chat.now.commandNotices).toEqual({
    5: 'Not allowed. The server answered 404. The command still waits.',
  });
});

test('a decision answered 404 after the owner left reads nothing', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  chat.goTo();
  await server.decideCommand.answer(refused(404, 'This command does not exist'));
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
});

test('a refusal that is no 404 does not read the chat', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  await server.decideCommand.answer(refused(403, 'Another account'));
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
});

test('a login that ends elsewhere does not end the check of a decision', async () => {
  const running = reply('6', '', 'running');
  const chat = await openLoaded('7', [...chatWith(explained('5')), running]);
  await chat.decide('5', 'deny');
  await server.decideCommand.answer(noConnection);
  emit((listener) => listener.onLoginEnded());
  await server.readChat.answer(ok(chatWith(explained('5')))); // asked for before, so not used
  await wait(3_000);
  await server.readChat.answer(ok([...chatWith(explained('5')), reply('6', '', 'done')]));
  expect(chat.now.decisions).toEqual({});
  expect(chat.now.commandNotices).toEqual({ 5: DENY_LOST });

  chat.type('Rice?');
  await chat.decide('5', 'deny');
  await chat.send();
  await server.decideCommand.answer(noConnection);
  await server.sendMessage.answer(loginEnded);
  await wait(3_000);
  await server.readChat.answer(ok(chatWith(explained('5', 'denied'))));
  expect(chat.now).toMatchObject({ text: 'Rice?' });
  expect(chat.now.decisions).toEqual({});
  expect(chat.now.commandNotices).toEqual({});
});

test('a message sent while an allow is on its way finds the reply it started', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  chat.type('Rice?');
  await chat.decide('5', 'allow');
  await chat.send();
  await server.decideCommand.answer(ok('6'));
  // Following it now would end the sending on the page.
  expect(chat.now).toMatchObject({ phase: 'sending' });
  expect(chat.now.decisions).toEqual({ 5: 'allow' });
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);

  await server.sendMessage.answer(refused(409, 'This chat already has a reply running'));
  const stored = chatWith(explained('5', 'allowed'));
  await server.readChat.answer(ok([...stored, reply('6', '', 'running')]));
  expect(chat.now).toMatchObject({ phase: 'running', text: 'Rice?' });
  expect(chat.now.decisions).toEqual({});
  expect(chat.now.notice).toEqual({ text: BUSY_NOTICE });
  expect(shownCommands(chat)).toEqual(['5 allowed']);
  expect(stream().replyId).toBe('6');
});

test('a read asked for before the answer does not say that a decision was lost', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  chat.type('Rice?');
  await chat.decide('5', 'deny');
  await chat.send();
  await server.sendMessage.answer(refused(409, 'any sentence'));
  await server.decideCommand.answer(noConnection);
  await server.readChat.answer(ok(chatWith(explained('5'))));
  expect(chat.now.decisions).toEqual({ 5: 'deny' });
  expect(chat.now.commandNotices).toEqual({});
  await server.readChat.answer(ok(chatWith(explained('5', 'denied'))));
  expect(chat.now.decisions).toEqual({});
  expect(chat.now.commandNotices).toEqual({});
  expect(chat.now.announcement).toBe('Command denied');
});

test.each(['running', 'done'] as const)(
  'a read before the answer may show the decision and its reply, which is %s',
  async (status) => {
    const chat = await openLoaded('7', chatWith(explained('5')));
    await chat.decide('5', 'allow');
    await hideAndShowPage();
    const stored = [...chatWith(explained('5', 'allowed')), reply('6', 'Rem', status, 2)];
    await server.readChat.answer(ok(stored));
    expect(chat.now.decisions).toEqual({});

    await server.decideCommand.answer(ok('6'));
    expect(shown(chat)).toEqual(['Tidy up', 'Asked.', 'Rem']);
    expect(streams).toHaveLength(status === 'running' ? 1 : 0);
    await server.readChat.answer(ok(stored));
    expect(chat.now.announcement).toBe('Command allowed');
    expect(chat.now.commandNotices).toEqual({});
  },
);

test('a decision that was read before its answer got lost is not unknown', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'deny');
  await hideAndShowPage();
  await server.readChat.answer(ok(chatWith(explained('5', 'denied'))));
  await server.decideCommand.answer(noConnection);
  await server.readChat.answer(noConnection);
  expect(chat.now.decisions).toEqual({});
  expect(chat.now.commandNotices).toEqual({});
});

test('a second press is not ended by what became of the first', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  await server.decideCommand.answer(noConnection);
  await server.readChat.answer(ok(chatWith(explained('5'))));
  expect(chat.now.commandNotices).toEqual({ 5: ALLOW_LOST });

  await chat.decide('5', 'allow');
  await hideAndShowPage();
  await server.readChat.answer(ok(chatWith(explained('5'))));
  expect(chat.now.decisions).toEqual({ 5: 'allow' });
  expect(chat.now.commandNotices).toEqual({});
});

test('a failure of the server is told as it is, also while a reply runs', async () => {
  const messages = [...chatWith(explained('5')), reply('6', '', 'running')];
  const chat = await openLoaded('7', messages);
  await chat.decide('5', 'deny');
  await server.decideCommand.answer(serverFailed);
  await server.readChat.answer(ok(messages));
  expect(chat.now.commandNotices).toEqual({
    5: 'Not denied. Something went wrong on the server. The command still waits.',
  });
});

// Always allow

const ALWAYS_LOST =
  'Not allowed: your decision did not arrive. Press Always allow this command to try again.';
const PRESS_ALLOW_AGAIN = 'Not allowed: your decision did not arrive. Press Allow to try again.';
const NOT_ALWAYS = 'It is not always allowed. This decision covers one run.';
const ALREADY_DECIDED = 'This had already been decided.';
const conflict = refused(409, 'This command no longer waits for a decision');

/** The chat of command 5 as a read shows it, with the reply that its Allow started. */
function decidedChat(status: string, isAlwaysAllowed: boolean, replyStatus?: 'running' | 'done') {
  const messages = chatWith({ ...explained('5', status), isAlwaysAllowed });
  return replyStatus ? [...messages, reply('6', '', replyStatus)] : messages;
}

test('Always allow obeys the rules of Allow', async () => {
  const cannotRun = { ...explained('9'), cannotRunMessage: 'Gengar has no sudo helper yet' };
  const commands = [explained('5'), command('8', 'waiting'), cannotRun, explained('10', 'denied')];
  const chat = await openLoaded('7', [...chatWith(...commands), reply('6', '', 'running')]);
  await chat.decide('5', 'always-allow');
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  // Without an explanation, never allowed, and decided already.
  for (const id of ['8', '9', '10']) await chat.decide(id, 'always-allow');
  expect(server.decideCommand.ask).not.toHaveBeenCalled();

  await chat.decide('5', 'deny');
  await chat.decide('5', 'always-allow');
  expect(server.decideCommand.ask).toHaveBeenCalledExactlyOnceWith('5', 'deny');
});

test('Always allow is not sent for a command that can never be always allowed', async () => {
  const chat = await openLoaded('7', chatWith({ ...explained('5'), canAlwaysAllow: false }));
  await chat.decide('5', 'always-allow');
  expect(server.decideCommand.ask).not.toHaveBeenCalled();
  expect(chat.now.decisions).toEqual({});
  await chat.decide('5', 'allow');
  expect(server.decideCommand.ask).toHaveBeenCalledExactlyOnceWith('5', 'allow');
});

test('Always allow sends one request', async () => {
  const chat = await openLoaded('7', chatWith(explained('5'), explained('8')));
  await chat.decide('5', 'always-allow');
  await chat.decide('5', 'always-allow');
  await chat.decide('5', 'allow');
  await chat.decide('8', 'always-allow');
  expect(chat.now.decisions).toEqual({ 5: 'always-allow' });
  await server.decideCommand.answer(noConnection);
  await server.readChat.answer(ok(chatWith(explained('5'), explained('8'))));
  await wait(60_000);
  expect(server.decideCommand.ask).toHaveBeenCalledExactlyOnceWith('5', 'always-allow');
});

test('an always allowed command is announced', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'always-allow');
  await server.decideCommand.answer(ok('6'));
  expect(stream()).toMatchObject({ replyId: '6' });
  // The answer alone does not show that it is always allowed.
  expect(chat.now.announcement).toBe('Replying');
  expect(chat.now.decisions).toEqual({ 5: 'always-allow' });
  await server.readChat.answer(ok(decidedChat('allowed', true, 'running')));
  expect(chat.now.announcement).toBe('Command always allowed');
  expect(chat.now.decisions).toEqual({});
  expect(chat.now.commandNotices).toEqual({});
});

const lostAnswers = [noConnection, serverFailed, refused(202, 'The server answered 202')];

// What the first read after the answer shows, and the words for it.
test.each([
  ['a conflict that is always allowed is done as asked', [conflict], 'used', true, undefined],
  ['a lost Always allow that was stored', lostAnswers, 'allowed', true, undefined],
  [
    'allowed but not always allowed says so',
    [ok('6'), conflict, ...lostAnswers],
    'allowed',
    false,
    NOT_ALWAYS,
  ],
  ['used but not always allowed says so', [ok('6'), conflict], 'used', false, NOT_ALWAYS],
  ['a conflict with a Deny', [conflict], 'denied', false, ALREADY_DECIDED],
  ['a conflict with a Deny of a listed text', [conflict], 'denied', true, ALREADY_DECIDED],
  ['a lost Always allow against a Deny', lostAnswers, 'denied', true, undefined],
] as const)('%s', async (_name, answers, status, isAlwaysAllowed, notice) => {
  for (const answer of answers) {
    const chat = await openLoaded('7', chatWith(explained('5')));
    await chat.decide('5', 'always-allow');
    await server.decideCommand.answer(answer);
    await server.readChat.answer(ok(decidedChat(status, isAlwaysAllowed, 'done')));
    expect(chat.now.decisions).toEqual({});
    expect(chat.now.commandNotices).toEqual(notice === undefined ? {} : { 5: notice });
    const isDoneAsAsked = status !== 'denied' && isAlwaysAllowed;
    expect(chat.now.announcement.includes('Command always allowed')).toBe(isDoneAsAsked);
    expect(chat.now.announcement).not.toContain('Command allowed');
    chat.unmount();
  }
  expect(server.decideCommand.ask).toHaveBeenCalledTimes(answers.length);
});

test('a lost Always allow that still waits names its button', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'always-allow');
  await server.decideCommand.answer(noConnection);
  await server.readChat.answer(noConnection);
  expect(chat.now.commandNotices).toEqual({ 5: DECISION_UNKNOWN });
  expect(chat.now.decisions).toEqual({ 5: 'always-allow' });
  await wait(3_000);
  await server.readChat.answer(ok(chatWith(explained('5'))));
  expect(chat.now.commandNotices).toEqual({ 5: ALWAYS_LOST });
  expect(chat.now.decisions).toEqual({});
  expect(chat.now.announcement).toBe('');
});

test.each([
  [true, 'Command always allowed', {}],
  [false, '', { 5: NOT_ALWAYS }],
])(
  'a lost Always allow found by a later read, always allowed: %j',
  async (isAlwaysAllowed, announcement, notices) => {
    const chat = await openLoaded('7', chatWith(explained('5')));
    await chat.decide('5', 'always-allow');
    await server.decideCommand.answer(noConnection);
    await server.readChat.answer(ok(chatWith(explained('5'))));
    await wait(3_000);
    await server.readChat.answer(ok(decidedChat('used', isAlwaysAllowed, 'done')));
    expect(chat.now.announcement).toBe(announcement);
    expect(chat.now.commandNotices).toEqual(notices);
    await wait(60_000);
    expect(server.readChat.ask).toHaveBeenCalledTimes(3);
  },
);

test.each([
  [ok('6'), true],
  [ok('6'), false],
  [conflict, false],
  [noConnection, true],
  [noConnection, false],
])(
  'a chat opened again still knows the decision was for always: %j, %j',
  async (answer, isAlwaysAllowed) => {
    const chat = await openLoaded('7', chatWith(explained('5')));
    await chat.decide('5', 'always-allow');
    chat.goTo('8');
    await server.readChat.answer(ok([]));
    chat.goTo('7');
    expect(chat.now.decisions).toEqual({ 5: 'always-allow' });
    await server.decideCommand.answer(answer);
    // The first of these was asked for before the answer.
    await server.readChat.answer(noConnection);
    await server.readChat.answer(ok(decidedChat('used', isAlwaysAllowed, 'done')));
    expect(chat.now.commandNotices).toEqual(isAlwaysAllowed ? {} : { 5: NOT_ALWAYS });
    expect(chat.now.announcement).toBe(isAlwaysAllowed ? 'Command always allowed' : '');
    expect(server.decideCommand.ask).toHaveBeenCalledTimes(1);
  },
);

/** Always allow was answered, and the text was taken off the list before the read. */
async function openWithNotAlwaysNotice() {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'always-allow');
  await server.decideCommand.answer(ok('6'));
  await server.readChat.answer(ok(decidedChat('allowed', false, 'running')));
  expect(chat.now.commandNotices).toEqual({ 5: NOT_ALWAYS });
  return chat;
}

test("the notice outlives the read at the reply's end", async () => {
  const chat = await openWithNotAlwaysNotice();
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  await server.readChat.answer(ok(decidedChat('used', false, 'done')));
  expect(shownCommands(chat)).toEqual(['5 used']);
  expect(chat.now.commandNotices).toEqual({ 5: NOT_ALWAYS });
});

test('the notice goes when a read shows it always allowed', async () => {
  const chat = await openWithNotAlwaysNotice();
  await chat.readAgain();
  await server.readChat.answer(ok(decidedChat('allowed', true, 'running')));
  expect(chat.now.commandNotices).toEqual({});
  // Allowed for always elsewhere, so it is not told as done here.
  expect(chat.now.announcement).not.toContain('Command always allowed');
});

// What the second press gets, what the read shows, and the words for it.
test.each([
  ['allow', ok('6'), 'allowed', false, 'Command allowed', undefined],
  ['allow', ok('6'), 'allowed', true, 'Command allowed', undefined],
  ['allow', noConnection, 'allowed', false, 'Command allowed', undefined],
  ['allow', conflict, 'allowed', false, '', ALREADY_DECIDED],
  // The conflict shows that the lost one had arrived.
  ['allow', conflict, 'allowed', true, 'Command always allowed', ALREADY_DECIDED],
  ['deny', ok(undefined), 'denied', false, 'Command denied', undefined],
  ['deny', conflict, 'allowed', true, 'Command always allowed', ALREADY_DECIDED],
] as const)(
  'a lost Always allow and then a plain Allow or Deny: %s, %j, %s, %j',
  async (second, answer, status, isAlwaysAllowed, announcement, notice) => {
    const chat = await openLoaded('7', chatWith(explained('5')));
    await chat.decide('5', 'always-allow');
    await server.decideCommand.answer(noConnection);
    await server.readChat.answer(ok(chatWith(explained('5'))));
    await chat.decide('5', second);
    expect(chat.now.commandNotices).toEqual({});
    await server.decideCommand.answer(answer);
    await server.readChat.answer(ok(decidedChat(status, isAlwaysAllowed, 'done')));
    // The new reply was followed when the answer named it, and is over.
    const words = chat.now.announcement;
    expect(words).toBe(announcement);
    expect(chat.now.commandNotices).toEqual(notice === undefined ? {} : { 5: notice });

    await wait(60_000);
    expect(server.readChat.ask).toHaveBeenCalledTimes(3);
    expect(server.decideCommand.ask).toHaveBeenCalledTimes(2);
  },
);

test('a plain Allow on its way is not told in the words of a lost Always allow', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'always-allow');
  await server.decideCommand.answer(noConnection);
  await server.readChat.answer(ok(chatWith(explained('5'))));
  await chat.decide('5', 'allow');
  // The server has stored it, and its answer is still on its way.
  await hideAndShowPage();
  await server.readChat.answer(ok(decidedChat('used', false, 'done')));
  expect(chat.now.commandNotices).toEqual({});
  await server.decideCommand.answer(ok('6'));
  await server.readChat.answer(ok(decidedChat('used', false, 'done')));
  expect(chat.now.commandNotices).toEqual({});
  expect(chat.now.announcement).toBe('Command allowed');
});

test.each([
  [true, 'Command always allowed', {}],
  [false, '', { 5: NOT_ALWAYS }],
])(
  'a lost Allow and then an Always allow, always allowed: %j',
  async (isAlwaysAllowed, announcement, notices) => {
    const chat = await openWithLostAllow();
    await chat.decide('5', 'always-allow');
    await server.decideCommand.answer(conflict);
    await server.readChat.answer(ok(decidedChat('used', isAlwaysAllowed, 'done')));
    expect(chat.now.announcement).toBe(announcement);
    expect(chat.now.commandNotices).toEqual(notices);
  },
);

test.each([
  ['an always allowed command', true, false],
  ['a decided command that is not always allowed', false, true],
])('looking again reads a chat with %s', async (_name, before, after) => {
  const chat = await openLoaded('7', decidedChat('allowed', before));
  await hideAndShowPage();
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  // The list was changed elsewhere, and no event tells of that.
  await server.readChat.answer(ok(decidedChat('allowed', after)));
  expect(chat.now.messages[1]?.commands[0]?.isAlwaysAllowed).toBe(after);
});

test('looking again ends the notice once the text was listed elsewhere', async () => {
  const chat = await openWithNotAlwaysNotice();
  await hideAndShowPage();
  await server.readChat.answer(ok(decidedChat('used', true, 'running')));
  expect(chat.now.commandNotices).toEqual({});
});

const stillWaits = 'Not allowed. It cannot run. The command still waits.';

// What the answer is while the owner is away, and what the read on coming back shows.
test.each([
  ['allowed for one run by another tab', conflict, 'used', false, NOT_ALWAYS],
  ['taken off the list', ok('6'), 'used', false, NOT_ALWAYS],
  ['with an answer that cannot be read', lostAnswers[2], 'used', false, NOT_ALWAYS],
  ['denied by another tab', conflict, 'denied', false, ALREADY_DECIDED],
  ['refused', refused(409, 'It cannot run'), 'waiting', false, stillWaits],
  ['not arrived', noConnection, 'waiting', false, ALWAYS_LOST],
  ['done as asked', ok('6'), 'used', true, undefined],
] as const)(
  'an answer to Always allow heard at another chat is told on coming back: %s',
  async (_name, answer, status, isAlwaysAllowed, notice) => {
    const read = ok(decidedChat(status, isAlwaysAllowed, 'done'));
    const chat = await openLoaded('7', chatWith(explained('5')));
    await chat.decide('5', 'always-allow');
    chat.goTo('8');
    await server.decideCommand.answer(answer as Answer<string | undefined>);
    await server.readChat.answer(ok([]));

    // Left again before a read came, which decides nothing.
    await press(() => chat.goTo('7'));
    expect(chat.now.decisions).toEqual({ 5: 'always-allow' });
    await press(() => chat.goTo('8'));
    while (server.readChat.waiting.length > 0) await server.readChat.answer(noConnection);
    await press(() => chat.goTo('7'));
    while (server.readChat.waiting.length > 0) await server.readChat.answer(read);
    expect(chat.now.decisions).toEqual({});
    expect(chat.now.commandNotices).toEqual(notice === undefined ? {} : { 5: notice });
    expect(chat.now.announcement.includes('Command always allowed')).toBe(isAlwaysAllowed);
    expect(server.decideCommand.ask).toHaveBeenCalledTimes(1);

    // Told once, as any notice of a decided command.
    chat.goTo('8');
    while (server.readChat.waiting.length > 0) await server.readChat.answer(ok([]));
    await press(() => chat.goTo('7'));
    expect(chat.now.decisions).toEqual({});
  },
);

test('an Always allow that was refused is not told again on coming back', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'always-allow');
  await server.decideCommand.answer(refused(402, 'The credit is used up'));
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  await press(() => chat.goTo('7'));
  expect(chat.now.decisions).toEqual({});
  await server.readChat.answer(ok(chatWith(explained('5'))));
  expect(chat.now.commandNotices).toEqual({});
});

test('a plain Allow answered at another chat stays without words on coming back', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  chat.goTo('8');
  await server.decideCommand.answer(conflict);
  await server.readChat.answer(ok([]));
  await press(() => chat.goTo('7'));
  expect(chat.now.decisions).toEqual({});
  await server.readChat.answer(ok(decidedChat('used', false, 'done')));
  expect(chat.now.commandNotices).toEqual({});
  expect(chat.now.announcement).toBe('');
});

// In a chat that has read code the server calls no command always allowed, listed or not.
test.each([
  ['the answer came', ok('6')],
  ['the answer was lost', noConnection],
])(
  'a decided command that cannot be always allowed tells nothing of the list: %s',
  async (_name, answer) => {
    const chat = await openLoaded('7', chatWith(explained('5')));
    await chat.decide('5', 'always-allow');
    await server.decideCommand.answer(answer);
    const messages = chatWith({ ...explained('5', 'used'), canAlwaysAllow: false });
    await server.readChat.answer(ok([...messages, reply('6', '', 'done')]));
    expect(chat.now.decisions).toEqual({});
    expect(chat.now.commandNotices).toEqual({});
    expect(chat.now.announcement).toBe('Command allowed');
    // At the answer, and again after the read: the first may come before the server stored it.
    expect(chat.onAlwaysAllowed).toHaveBeenCalledTimes(2);
  },
);

test('a lost Always allow found by a later read in a chat that read code', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'always-allow');
  await server.decideCommand.answer(noConnection);
  await server.readChat.answer(ok(chatWith(explained('5'))));
  await wait(3_000);
  const messages = chatWith({ ...explained('5', 'used'), canAlwaysAllow: false });
  await server.readChat.answer(ok([...messages, reply('6', '', 'done')]));
  expect(chat.now.commandNotices).toEqual({});
  expect(chat.now.announcement).toBe('Command allowed');
  expect(chat.onAlwaysAllowed).toHaveBeenCalledTimes(2);
});

test('a lost Always allow names Allow when the chat has read code since', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'always-allow');
  await server.decideCommand.answer(noConnection);
  await server.readChat.answer(ok(chatWith({ ...explained('5'), canAlwaysAllow: false })));
  expect(chat.now.commandNotices).toEqual({ 5: PRESS_ALLOW_AGAIN });
});

test('a notice that names Always allow changes when the chat reads code', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'always-allow');
  await server.decideCommand.answer(noConnection);
  await server.readChat.answer(ok(chatWith(explained('5'))));
  const before = chat.now.commandNotices[5];
  expect(before).toContain('Press Always allow this command');
  await wait(3_000);
  await server.readChat.answer(ok(chatWith({ ...explained('5'), canAlwaysAllow: false })));
  expect(chat.now.commandNotices).toEqual({ 5: PRESS_ALLOW_AGAIN });
});

test('the notice goes once the chat has read code', async () => {
  const chat = await openWithNotAlwaysNotice();
  await chat.readAgain();
  const messages = chatWith({ ...explained('5', 'allowed'), canAlwaysAllow: false });
  await server.readChat.answer(ok([...messages, reply('6', '', 'running')]));
  expect(chat.now.commandNotices).toEqual({});
});

// The reply that uses the command

test('a pending Always allow may be used by a reply', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'always-allow');
  await server.decideCommand.answer(ok('6'));
  emit((listener) => listener.onToolCall(step('9', 'running')));
  // One read for the answer and one for the step, which may have used the command.
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
  await server.readChat.answer(noConnection);
  await server.readChat.answer(ok(decidedChat('used', true, 'running')));
  expect(shownCommands(chat)).toEqual(['5 used']);
});

test('the command that was allowed shows as used without a reload', async () => {
  const running = reply('6', '', 'running');
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  await server.decideCommand.answer(ok('6'));
  // The step begins during the read that shows the decision, which may be too old to show its use.
  emit((listener) => listener.onToolCall(step('9', 'running')));
  await server.readChat.answer(noConnection);
  await server.readChat.answer(ok([...chatWith(explained('5', 'allowed')), running]));
  expect(shownCommands(chat)).toEqual(['5 allowed']);

  emit((listener) => listener.onToolCall(step('10', 'running', { name: 'Read' })));
  emit((listener) => listener.onToolCall(step('9', 'done')));
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
  emit((listener) => listener.onToolCall(step('11', 'running')));
  expect(server.readChat.ask).toHaveBeenCalledTimes(4);
  await server.readChat.answer(ok([...chatWith(explained('5', 'allowed')), running]));

  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  const used = { ...explained('5', 'used'), usedByToolCallId: '9' };
  await server.readChat.answer(ok([...chatWith(used), reply('6', '', 'done')]));
  expect(chat.now.messages[1]?.commands).toEqual([used]);
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(5);
});

test('a step is followed by no read when no command was allowed', async () => {
  const running = reply('6', '', 'running');
  await openLoaded('7', [...chatWith(explained('5'), command('8', 'used')), running]);
  emit((listener) => listener.onToolCall(step('9', 'running')));
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
});

test('an end that was not saved is read once for an allowed command', async () => {
  const messages = [...chatWith(explained('5', 'allowed')), reply('6', '', 'running')];
  const chat = await openLoaded('7', messages);
  emit((listener) => listener.onFinished({ status: 'done', saved: false }));
  await server.readChat.answer(ok(messages));
  // The server still holds it as running, so it is followed to the same end.
  emit((listener) => listener.onFinished({ status: 'done', saved: false }));
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  expect(chat.now.messages.at(-1)?.status).toBe('end-not-saved');
});

// Announcements

test('a waiting command is announced once', async () => {
  const noHelper = { ...explained('4'), cannotRunMessage: 'Gengar has no sudo helper yet' };
  const chat = await openLoaded('7', [
    ...chatWith(noHelper, explained('5')),
    reply('6', '', 'running'),
  ]);
  expect(chat.now.announcement).toBe('A command waits for your decision');
  const second = withCommands(reply('6', '', 'running'), command('8', 'waiting', '6'));
  emit((listener) => listener.onCommandWaiting('8'));
  await server.readChat.answer(ok([...chatWith(noHelper, explained('5')), second]));
  expect(chat.now.announcement).toBe('2 commands wait for your decision');

  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  await hideAndShowPage();
  await server.readChat.answer(
    ok([...chatWith(noHelper, explained('5')), { ...second, status: 'done' }]),
  );
  expect(chat.now.announcement).toBe('Reply finished');
});

test('a command that cannot be allowed is not announced', async () => {
  const noHelper = { ...explained('4'), cannotRunMessage: 'Gengar has no sudo helper yet' };
  const chat = await openLoaded('7', chatWith(noHelper));
  expect(chat.now.announcement).toBe('');
});

test('a stored decision is announced', async () => {
  const chat = await openLoaded('7', chatWith(explained('5'), explained('8')));
  await chat.decide('5', 'deny');
  await server.decideCommand.answer(ok(undefined));
  expect(chat.now.announcement).toBe('');
  await server.readChat.answer(ok(chatWith(explained('5', 'denied'), explained('8'))));
  expect(chat.now.announcement).toBe('Command denied');

  // A screen reader says the same words again only when they were gone.
  await chat.decide('8', 'deny');
  expect(chat.now.announcement).toBe('');
  await server.decideCommand.answer(ok(undefined));
  await server.readChat.answer(
    ok(chatWith(explained('5', 'denied'), explained('8', 'denied'), explained('9'))),
  );
  expect(chat.now.announcement).toBe('Command denied. A command waits for your decision');

  await chat.decide('9', 'allow');
  await server.decideCommand.answer(ok('6'));
  await server.readChat.answer(
    ok([...chatWith(explained('9', 'used')), reply('6', '', 'running')]),
  );
  expect(chat.now.announcement).toBe('Command allowed');
});

test('the other decision found after a lost answer is not announced as made here', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  await server.decideCommand.answer(noConnection);
  await server.readChat.answer(ok(chatWith(explained('5', 'denied'))));
  expect(chat.now).toMatchObject({ announcement: '' });
  expect(chat.now.decisions).toEqual({});
});

// Explanations

const notExplained = refused(502, 'This command was not explained');
const onItsWay = { kind: 'on-its-way' };

/** The ids asked for so far, in the order of the requests. */
function explanationsAsked() {
  return server.explainCommand.ask.mock.calls.map(([id]) => id);
}

function cannotRun(id: string): Command {
  return { ...command(id, 'waiting'), cannotRunMessage: 'Gengar has no sudo helper yet' };
}

function shownExplanations(chat: ReturnType<typeof openChat>) {
  return chat.now.messages.flatMap(({ commands }) =>
    commands.map(({ explanation }) => explanation),
  );
}

test('a waiting command is asked for at once', async () => {
  const chat = await openLoaded('7', [reply('2', 'Asked.', 'running')]);
  expect(chat.now.explanations).toEqual({});
  emit((listener) => listener.onCommandWaiting('5'));
  expect(explanationsAsked()).toEqual([]);
  const asked = withCommands(reply('2', 'Asked.', 'running'), command('5', 'waiting'));
  await server.readChat.answer(ok([asked]));
  expect(chat.now.phase).toBe('running');
  expect(explanationsAsked()).toEqual(['5']);
  expect(chat.now.explanations).toEqual({ 5: onItsWay });
});

test('only a command that waits and has no explanation is asked for', async () => {
  const others = ['denied', 'allowed', 'used', 'always_allowed', 'postponed'];
  const decided = others.map((status, index) => command(`${index + 10}`, status));
  const chat = await openLoaded('7', chatWith(explained('5'), ...decided));
  expect(explanationsAsked()).toEqual([]);
  for (const id of ['5', '10', '99']) await chat.askExplanation(id);
  expect(explanationsAsked()).toEqual([]);
  expect(chat.now.explanations).toEqual({});
});

test('two cards are asked for one after the other', async () => {
  const commands = [cannotRun('4'), command('5', 'waiting'), command('6', 'waiting')];
  const chat = await openLoaded('7', chatWith(...commands));
  expect(explanationsAsked()).toEqual(['5']);
  expect(chat.now.explanations).toEqual({ 4: onItsWay, 5: onItsWay, 6: onItsWay });
  await server.explainCommand.answer(ok('Deletes old.txt.'));
  expect(explanationsAsked()).toEqual(['5', '6']);
  expect(chat.now.explanations).toEqual({ 4: onItsWay, 6: onItsWay });
  await server.explainCommand.answer(notExplained);
  expect(explanationsAsked()).toEqual(['5', '6', '4']);
  await server.explainCommand.answer(ok('Installs a package.'));
  expect(shownExplanations(chat)).toEqual(['Installs a package.', 'Deletes old.txt.', null]);
  expect(chat.now.explanations).toEqual({ 6: { kind: 'none' } });
  expect(explanationsAsked()).toHaveLength(3);
});

test('an explanation that came is shown', async () => {
  const chat = await openLoaded('7', chatWith(command('5', 'waiting')));
  await chat.decide('5', 'allow');
  expect(server.decideCommand.ask).not.toHaveBeenCalled();
  await hideAndShowPage();
  await server.explainCommand.answer(ok('Deletes old.txt.'));
  expect(shownExplanations(chat)).toEqual(['Deletes old.txt.']);
  expect(chat.now).toMatchObject({ explanations: {}, announcement: 'Explanation ready' });

  // This read was asked for before the text was stored.
  await server.readChat.answer(ok(chatWith(command('5', 'waiting'))));
  expect(shownExplanations(chat)).toEqual(['Deletes old.txt.']);
  expect(explanationsAsked()).toEqual(['5']);
  await chat.decide('5', 'allow');
  expect(server.decideCommand.ask).toHaveBeenCalledExactlyOnceWith('5', 'allow');
});

test('each explanation is announced, also with the same words', async () => {
  const chat = await openLoaded('7', chatWith(command('5', 'waiting'), command('6', 'waiting')));
  await server.explainCommand.answer(ok('Deletes old.txt.'));
  expect(chat.now.announcement).toBe('Explanation ready');
  // A screen reader says the same words again only when they were gone.
  await wait(1_000);
  expect(chat.now.announcement).toBe('');
  await server.explainCommand.answer(ok('Deletes new.txt.'));
  expect(chat.now.announcement).toBe('Explanation ready');

  await hideAndShowPage();
  const other = chatWith(command('5', 'denied'), command('6', 'waiting'), explained('8'));
  await server.readChat.answer(ok(other));
  await wait(1_000);
  expect(chat.now.announcement).toBe('2 commands wait for your decision');
});

test.each([
  [notExplained, { kind: 'none' }],
  [refused(409, 'Too long'), { kind: 'refused', sentence: 'Too long', canAskAgain: false }],
  [refused(402, 'Used up'), { kind: 'refused', sentence: 'Used up', canAskAgain: true }],
  [
    refused(503, 'Shutting down'),
    { kind: 'refused', sentence: 'Shutting down', canAskAgain: true },
  ],
  [noConnection, { kind: 'no-answer' }],
  [loginEnded, { kind: 'no-answer' }],
])('each failure has its state: %j', async (failure, state) => {
  const chat = await openLoaded('7', chatWith(command('5', 'waiting')));
  await server.explainCommand.answer(failure);
  expect(chat.now.explanations).toEqual({ 5: state });
  expect(chat.now.announcement).toBe('No explanation');
  expect(chat.onLoginEnded).toHaveBeenCalledTimes(failure === loginEnded ? 1 : 0);
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
  expect(shownCommands(chat)).toEqual(['5 waiting']);

  await chat.askExplanation('5');
  expect(chat.now).toMatchObject({ explanations: { 5: onItsWay }, announcement: '' });
  await server.explainCommand.answer(ok('Deletes old.txt.'));
  expect(chat.now).toMatchObject({ explanations: {}, announcement: 'Explanation ready' });
});

test('React running each effect twice asks for an explanation once', async () => {
  const chat = openChat('7', { reactStrictMode: true });
  const messages = ok(chatWith(command('5', 'waiting')));
  await server.readChat.answer(messages);
  await server.readChat.answer(messages);
  await server.explainCommand.answer(notExplained);
  expect(chat.now.explanations).toEqual({ 5: { kind: 'none' } });
  expect(explanationsAsked()).toEqual(['5']);
});

test.each(['', ' \n'])('an explanation without words is none: %j', async (text) => {
  const chat = await openLoaded('7', chatWith(command('5', 'waiting')));
  await server.explainCommand.answer(ok(text));
  expect(chat.now.explanations).toEqual({ 5: { kind: 'none' } });
  expect(chat.now.announcement).toBe('No explanation');
  expect(shownExplanations(chat)).toEqual([null]);

  await chat.askExplanation('5');
  await server.explainCommand.answer(ok('Deletes old.txt.'));
  expect(shownExplanations(chat)).toEqual(['Deletes old.txt.']);
  expect(explanationsAsked()).toEqual(['5', '5']);
});

test('an explanation that takes the place of one without words is announced', async () => {
  const chat = await openLoaded('7', chatWith({ ...command('5', 'waiting'), explanation: ' ' }));
  await server.explainCommand.answer(ok('Deletes old.txt.'));
  expect(shownExplanations(chat)).toEqual(['Deletes old.txt.']);
  expect(chat.now.announcement).toBe('Explanation ready');
});

test('a command that is gone reads the chat', async () => {
  const chat = await openLoaded('7', chatWith(command('5', 'waiting')));
  await server.explainCommand.answer(refused(404, 'This command does not exist'));
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  await server.readChat.answer(ok(chatWith()));
  expect(shownCommands(chat)).toEqual([]);
  expect(explanationsAsked()).toEqual(['5']);
});

test('nothing is asked again by itself', async () => {
  const commands = [command('5', 'waiting'), command('6', 'waiting')];
  const chat = await openLoaded('7', chatWith(...commands));
  await server.explainCommand.answer(notExplained);
  await hideAndShowPage();
  await server.readChat.answer(ok(chatWith(...commands)));
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  chat.goTo('7');
  await server.readChat.answer(ok(chatWith(...commands)));
  expect(chat.now.explanations).toEqual({ 5: { kind: 'none' }, 6: onItsWay });

  // The answer comes while the owner is at another chat.
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  await server.explainCommand.answer(noConnection);
  expect(chat.now.announcement).toBe('');
  chat.goTo('7');
  await server.readChat.answer(ok(chatWith(...commands)));
  expect(chat.now.explanations).toEqual({ 5: { kind: 'none' }, 6: { kind: 'no-answer' } });
  await wait(600_000);
  expect(explanationsAsked()).toEqual(['5', '6']);
});

test('an explanation that came while the owner was away is there on coming back', async () => {
  const chat = await openLoaded('7', chatWith(command('5', 'waiting')));
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  await server.explainCommand.answer(ok('Deletes old.txt.'));
  expect(chat.now.announcement).toBe('');
  chat.goTo('7');
  await server.readChat.answer(ok(chatWith(command('5', 'waiting'))));
  expect(shownExplanations(chat)).toEqual(['Deletes old.txt.']);
  expect(explanationsAsked()).toEqual(['5']);
});

test('an explanation that came while a message was on its way is there on coming back', async () => {
  const chat = await openLoaded('7', chatWith(command('5', 'waiting')));
  chat.type('Rice?');
  await chat.send();
  chat.goTo();
  await server.explainCommand.answer(ok('Deletes old.txt.'));
  chat.goTo('7');
  expect(chat.now.phase).toBe('sending');
  expect(shownExplanations(chat)).toEqual(['Deletes old.txt.']);
});

test('a login found ended at another chat is told', async () => {
  const chat = await openLoaded('7', chatWith(command('5', 'waiting')));
  chat.goTo();
  await server.explainCommand.answer(loginEnded);
  expect(chat.onLoginEnded).toHaveBeenCalledTimes(1);
  expect(chat.now.announcement).toBe('');
});

test('a command still in line when its chat is left waits for the next visit', async () => {
  const commands = [command('5', 'waiting'), command('6', 'waiting')];
  const chat = await openLoaded('7', chatWith(...commands));
  chat.goTo('8');
  await server.readChat.answer(ok(chatWith(command('9', 'waiting'))));
  expect(explanationsAsked()).toEqual(['5']);
  await server.explainCommand.answer(refused(404, 'The server answered 404'));
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  expect(explanationsAsked()).toEqual(['5', '9']);
  await server.explainCommand.answer(notExplained);
  await wait(60_000);
  expect(explanationsAsked()).toEqual(['5', '9']);
  chat.goTo('7');
  await server.readChat.answer(ok(chatWith(...commands)));
  expect(explanationsAsked()).toEqual(['5', '9', '6']);
});

test('Ask again asks once', async () => {
  const chat = await openLoaded('7', chatWith(command('5', 'waiting'), command('6', 'waiting')));
  await chat.askExplanation('5');
  await chat.askExplanation('6');
  await server.explainCommand.answer(notExplained);
  expect(explanationsAsked()).toEqual(['5', '6']);

  // In line behind the other one.
  await chat.askExplanation('5');
  await chat.askExplanation('5');
  expect(chat.now.explanations).toEqual({ 5: onItsWay, 6: onItsWay });
  expect(explanationsAsked()).toEqual(['5', '6']);
  await server.explainCommand.answer(notExplained);
  expect(explanationsAsked()).toEqual(['5', '6', '5']);
  await chat.askExplanation('5');
  await server.explainCommand.answer(notExplained);
  expect(chat.now.explanations).toEqual({ 5: { kind: 'none' }, 6: { kind: 'none' } });
  await wait(600_000);
  expect(explanationsAsked()).toEqual(['5', '6', '5']);

  const { askExplanation } = chat.now;
  chat.goTo('8');
  await press(() => askExplanation('5'));
  chat.goTo('7');
  await server.readChat.answer(ok([])); // of chat 8
  await server.readChat.answer(ok(chatWith(command('5', 'waiting'), command('6', 'waiting'))));
  expect(chat.now.explanations).toEqual({ 5: { kind: 'none' }, 6: { kind: 'none' } });
  expect(explanationsAsked()).toHaveLength(3);
});

test('a denied command is not asked for', async () => {
  const commands = [command('5', 'waiting'), command('6', 'waiting')];
  const chat = await openLoaded('7', chatWith(...commands));
  await hideAndShowPage();
  await server.readChat.answer(ok(chatWith(command('5', 'denied'), command('6', 'denied'))));
  expect(chat.now.explanations).toEqual({ 5: onItsWay });
  await server.explainCommand.answer(ok('Deletes old.txt.'));
  // The request that was out was paid for, and nobody waits for it any more.
  expect(shownExplanations(chat)).toEqual(['Deletes old.txt.', null]);
  expect(chat.now.announcement).toBe('2 commands wait for your decision');
  expect(explanationsAsked()).toEqual(['5']);
});

test.each(['deleted here', 'deleted from the list', 'found gone'])(
  'no explanation is asked for a deleted chat: %s',
  async (how) => {
    const commands = [command('5', 'waiting'), command('6', 'waiting')];
    const chat = await openLoaded('7', chatWith(...commands));
    if (how === 'deleted from the list') {
      chat.goTo('8');
      await server.readChat.answer(ok([]));
    }
    if (how === 'found gone') {
      await chat.readAgain();
      await server.readChat.answer(refused(404, 'This chat does not exist'));
    } else {
      await chat.dropDeletedChat('7');
    }
    const { announcement } = chat.now;
    expect(chat.now.explanations).toEqual({});
    await chat.askExplanation('6');
    await server.explainCommand.answer(loginEnded);
    expect(chat.now).toMatchObject({ announcement, explanations: {} });
    expect(chat.onLoginEnded).not.toHaveBeenCalled();
    await wait(600_000);
    expect(explanationsAsked()).toEqual(['5']);
  },
);

test('a chat with a message on its way asks for its explanations', async () => {
  const chat = await openLoaded('7', chatWith(command('5', 'waiting'), command('6', 'waiting')));
  chat.type('Rice?');
  await chat.send();
  chat.goTo();
  await server.explainCommand.answer(notExplained);
  expect(explanationsAsked()).toEqual(['5']);
  chat.goTo('7');
  expect(chat.now.phase).toBe('sending');
  expect(chat.now.explanations).toEqual({ 5: { kind: 'none' }, 6: onItsWay });
  await server.sendMessage.answer(loginEnded);
  expect(explanationsAsked()).toEqual(['5', '6']);
});

test('Ask again works while a message is on its way', async () => {
  const chat = await openLoaded('7', chatWith(command('5', 'waiting')));
  await server.explainCommand.answer(notExplained);
  chat.type('Rice?');
  await chat.send();
  chat.goTo();
  chat.goTo('7');
  expect(chat.now.phase).toBe('sending');
  await chat.askExplanation('5');
  expect(chat.now.explanations).toEqual({ 5: onItsWay });
  expect(explanationsAsked()).toEqual(['5', '5']);
});

test('a command just denied is not asked for', async () => {
  const commands = [command('5', 'waiting'), command('6', 'waiting'), command('8', 'waiting')];
  const chat = await openLoaded('7', chatWith(...commands));
  await chat.decide('6', 'deny');
  await chat.decide('8', 'deny');
  await server.decideCommand.answer(ok(undefined));
  await server.explainCommand.answer(notExplained);
  // One decision is answered and the other is on its way.
  expect(explanationsAsked()).toEqual(['5']);
  await server.decideCommand.answer(refused(403, 'Another account'));
  expect(explanationsAsked()).toEqual(['5', '8']);
  expect(chat.now.explanations).toEqual({ 5: { kind: 'none' }, 8: onItsWay });
  const read = [command('5', 'waiting'), command('6', 'denied'), command('8', 'waiting')];
  await server.readChat.answer(ok(chatWith(...read)));
  await server.explainCommand.answer(notExplained);
  expect(explanationsAsked()).toEqual(['5', '8']);
});

test('a command whose lost decision was not stored is asked for again', async () => {
  const commands = [command('5', 'waiting'), command('6', 'waiting')];
  const chat = await openLoaded('7', chatWith(...commands));
  await server.explainCommand.answer(notExplained);
  await server.explainCommand.answer(notExplained);
  await chat.decide('6', 'deny');
  await server.decideCommand.answer(noConnection);
  await server.readChat.answer(ok(chatWith(...commands)));
  await chat.askExplanation('6');
  expect(explanationsAsked()).toEqual(['5', '6', '6']);
});

test('a decision made before the chat was left keeps its command out of the line', async () => {
  const commands = [command('5', 'waiting'), command('6', 'waiting')];
  const chat = await openLoaded('7', chatWith(...commands));
  await chat.decide('6', 'deny');
  chat.goTo('8');
  await server.readChat.answer(ok(chatWith(command('9', 'waiting'))));
  chat.goTo('7');
  chat.goTo('8');
  await server.readChat.answer(noConnection); // of chat 7
  await server.readChat.answer(ok(chatWith(command('9', 'waiting'))));
  // The refusal is of a chat that is not open.
  await server.decideCommand.answer(refused(403, 'Another account'));
  await server.explainCommand.answer(notExplained);
  expect(explanationsAsked()).toEqual(['5', '9']);
});

test.each(['at another chat', 'while a first message is on its way'])(
  'a deleted chat leaves nothing behind: %s',
  async (place) => {
    const commands = [explained('4'), command('5', 'waiting'), command('6', 'waiting')];
    const chat = await openLoaded('7', chatWith(...commands));
    await chat.decide('4', 'allow');
    await server.decideCommand.answer(noConnection);
    await server.readChat.answer(ok(chatWith(...commands)));
    await server.explainCommand.answer(notExplained);
    expect(chat.now.explanations).toEqual({ 5: { kind: 'none' }, 6: onItsWay });
    await chat.decide('4', 'deny');
    chat.type('Rice?');

    chat.goTo(place === 'at another chat' ? '8' : undefined);
    if (place === 'at another chat') {
      await server.readChat.answer(ok([]));
    } else {
      chat.type('Leeks?');
      await chat.send();
      await server.createChat.answer(ok('9'));
    }
    await chat.dropDeletedChat('7');
    expect(chat.now.explanations).toEqual({});
    expect(createDrafts().read('7')).toEqual({ text: '' });
    await server.explainCommand.answer(loginEnded);
    await server.decideCommand.answer(noConnection);
    expect(chat.now.explanations).toEqual({});
    expect(chat.onLoginEnded).not.toHaveBeenCalled();

    if (place !== 'at another chat') {
      await server.sendMessage.answer(ok('2'));
      expect(chat.onChatCreated).toHaveBeenCalledExactlyOnceWith('9');
      expect(stream().replyId).toBe('2');
    }
    // A lost decision would have the chat read again later.
    chat.goTo('7');
    const readsBefore = server.readChat.ask.mock.calls.length;
    await wait(60_000);
    expect(server.readChat.ask).toHaveBeenCalledTimes(readsBefore);
  },
);

test.each(['on its way', 'lost'])(
  'another chat that is deleted leaves a decision as it is: %s',
  async (state) => {
    const chat = await openLoaded('7', chatWith(explained('5')));
    await chat.decide('5', 'deny');
    if (state === 'on its way') await chat.dropDeletedChat('8');
    await server.decideCommand.answer(noConnection);
    if (state === 'lost') await chat.dropDeletedChat('8');
    chat.goTo();
    chat.goTo('7');
    await server.readChat.answer(ok([])); // of the visit that ended
    await server.readChat.answer(ok(chatWith(explained('5'))));
    await wait(3_000);
    expect(server.readChat.ask).toHaveBeenCalledTimes(4);
  },
);

test('a first message that arrives keeps its own chat, also when a read did not find it', async () => {
  createDrafts().write('new', { text: 'Leeks?', sendId: 'send-0', chatId: '9' });
  const chat = openChat();
  await chat.send();
  await server.readChat.answer(refused(404, 'This chat does not exist'));
  await server.sendMessage.answer(ok('2'));
  emit((listener) => listener.onCommandWaiting('5'));
  while (server.readChat.waiting.length > 0) {
    await server.readChat.answer(ok(chatWith(command('5', 'waiting'))));
  }
  expect(explanationsAsked()).toEqual(['5']);
});

test.each([ok('Deletes old.txt.'), notExplained])(
  'an explanation is announced once: %j',
  async (answer) => {
    const chat = await openLoaded('7', chatWith(command('5', 'waiting')));
    chat.type('Rice?');
    await chat.send();
    await server.explainCommand.answer(answer);
    expect(chat.now.announcement).not.toBe('');
    chat.goTo();
    chat.goTo('7');
    expect(chat.now).toMatchObject({ phase: 'sending', announcement: '' });
  },
);

test('nothing more is asked for a chat that was left for the new chat', async () => {
  const chat = await openLoaded('7', chatWith(command('5', 'waiting'), command('6', 'waiting')));
  chat.goTo();
  await server.explainCommand.answer(refused(404, 'This command does not exist'));
  expect(explanationsAsked()).toEqual(['5']);
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
});

test('an answer after the page closed tells nothing', async () => {
  const chat = await openLoaded('7', chatWith(command('5', 'waiting')));
  chat.unmount();
  await server.explainCommand.answer(loginEnded);
  expect(chat.onLoginEnded).not.toHaveBeenCalled();
});

test('an explanation that a read showed before its answer is not announced', async () => {
  const chat = await openLoaded('7', chatWith(command('5', 'waiting')));
  await hideAndShowPage();
  await server.readChat.answer(ok(chatWith(explained('5'))));
  const { announcement } = chat.now;
  await server.explainCommand.answer(ok('Deletes old.txt.'));
  expect(chat.now.announcement).toBe(announcement);
});

test('a chat opened after a delete waits for the request that is out', async () => {
  const chat = await openLoaded('7', chatWith(command('5', 'waiting')));
  await chat.dropDeletedChat('7');
  chat.goTo('8');
  await server.readChat.answer(ok(chatWith(command('9', 'waiting'))));
  expect(explanationsAsked()).toEqual(['5']);
  await server.explainCommand.answer(ok('Deletes old.txt.'));
  expect(explanationsAsked()).toEqual(['5', '9']);
});

/** Each try takes its time, and the page gives a request up after a minute. */
type Try = { end: 'a 502' | 'no answer' | 'a text'; isLeft: boolean };

const tries: Try[] = [
  { end: 'a 502', isLeft: false },
  { end: 'a 502', isLeft: true },
  { end: 'no answer', isLeft: false },
  { end: 'no answer', isLeft: true },
  { end: 'a text', isLeft: true },
];

test.each(tries.flatMap((first) => tries.map((second) => ({ first, second }))))(
  'an explanation is never paid for twice by itself: $first, $second',
  async ({ first, second }) => {
    const messages = [
      ...chatWith(command('5', 'waiting'), command('6', 'waiting')),
      reply('3', '', 'running'),
    ];
    const pressesOfAskAgain: Record<string, number> = { 5: 0, 6: 0 };
    const chat = await openLoaded('7', messages);

    function check() {
      expect(server.explainCommand.waiting.length).toBeLessThanOrEqual(1);
      for (const [id, presses] of Object.entries(pressesOfAskAgain)) {
        const requests = explanationsAsked().filter((asked) => asked === id).length;
        expect(requests, id).toBeLessThanOrEqual(1 + presses);
      }
    }

    async function happen(step: () => unknown) {
      await step();
      check();
    }

    async function answerReads() {
      while (server.readChat.waiting.length > 0) {
        const [chatId] = server.readChat.ask.mock.calls.at(-server.readChat.waiting.length) ?? [];
        await server.readChat.answer(ok(chatId === '7' ? messages : []));
      }
    }

    /** All that may make the page ask again. */
    async function readInEveryWay() {
      await happen(hideAndShowPage);
      await happen(answerReads);
      if (openStreams().length === 0) return;
      await happen(() => emit((listener) => listener.onConnection(false)));
      await happen(answerReads);
      await happen(() => emit((listener) => listener.onConnection(true)));
      await happen(() => emit((listener) => listener.onCommandWaiting('5')));
      await happen(answerReads);
    }

    async function playOut({ end, isLeft }: Try) {
      await readInEveryWay();
      if (isLeft) await happen(() => chat.goTo('8'));
      if (isLeft) await happen(answerReads);
      await happen(() => wait(end === 'no answer' ? 60_000 : 5_000));
      const answers = { 'a 502': notExplained, 'no answer': noConnection, 'a text': ok('Text.') };
      if (server.explainCommand.waiting.length > 0) {
        await happen(() => server.explainCommand.answer(answers[end]));
      }
      await happen(() => chat.goTo('7'));
      await happen(answerReads);
      await readInEveryWay();
    }

    await playOut(first);
    await playOut(second);
    expect(explanationsAsked()).toEqual(['5', '6']);
    for (const id of ['5', '6', '5']) {
      const isAskedFor = chat.now.explanations[id] !== undefined;
      if (isAskedFor) pressesOfAskAgain[id] = (pressesOfAskAgain[id] ?? 0) + 1;
      await happen(() => chat.askExplanation(id));
    }
    await playOut(first);
    await playOut(second);
    await happen(() => wait(600_000));
  },
);

// Explanations of steps

/** The steps asked for so far, in the order of the requests. */
function stepsAsked() {
  return server.explainToolCall.ask.mock.calls.map(([id]) => id);
}

function chatWithSteps(...ids: string[]): ChatMessage[] {
  return [{ ...reply('2', 'Soup.', 'done'), toolCalls: ids.map((id) => step(id, 'done')) }];
}

test('an opened step is explained, and nothing is asked before', async () => {
  const chat = await openLoaded('7', chatWithSteps('4', '5'));
  expect(stepsAsked()).toEqual([]);
  expect(chat.now.stepExplanations).toEqual({});
  await chat.openStep('4');
  expect(chat.now.stepExplanations).toEqual({ 4: { text: null, state: onItsWay } });
  await server.explainToolCall.answer(ok('Deletes old.txt.'));
  const explained = { text: 'Deletes old.txt.', state: undefined };
  expect(chat.now).toMatchObject({ stepExplanations: { 4: explained }, announcement: '' });
  await chat.openStep('4');
  await chat.openStep('99');
  expect(stepsAsked()).toEqual(['4']);
  expect(explanationsAsked()).toEqual([]);
});

test.each([
  [notExplained, { kind: 'none' }],
  [refused(409, 'Too long'), { kind: 'refused', sentence: 'Too long', canAskAgain: false }],
  [refused(402, 'Used up'), { kind: 'refused', sentence: 'Used up', canAskAgain: true }],
  [refused(404, 'Gone'), { kind: 'refused', sentence: 'Gone', canAskAgain: true }],
  [noConnection, { kind: 'no-answer' }],
  [loginEnded, { kind: 'no-answer' }],
  [ok(' \n'), { kind: 'none' }],
])("each failure of a step's explanation has its state: %j", async (answer, state) => {
  const chat = await openLoaded('7', chatWithSteps('4'));
  await chat.openStep('4');
  await server.explainToolCall.answer(answer);
  expect(chat.now.stepExplanations).toEqual({ 4: { text: null, state } });
  expect(chat.now.announcement).toBe('');
  expect(chat.onLoginEnded).toHaveBeenCalledTimes(answer === loginEnded ? 1 : 0);
  const isNotFound = !answer.ok && 'status' in answer.failure && answer.failure.status === 404;
  expect(server.readChat.ask).toHaveBeenCalledTimes(isNotFound ? 2 : 1);

  await wait(600_000);
  await chat.openStep('4');
  expect(stepsAsked()).toEqual(['4']);
  await chat.askStep('4');
  await server.explainToolCall.answer(ok('Deletes old.txt.'));
  expect(stepsAsked()).toEqual(['4', '4']);
  expect(chat.now.stepExplanations).toEqual({
    4: { text: 'Deletes old.txt.', state: undefined },
  });
});

test('an answer after leaving is there on coming back', async () => {
  const chat = await openLoaded('7', chatWithSteps('4', '5'));
  await chat.openStep('4');
  await chat.openStep('5');
  const { openStepExplanation } = chat.now;
  chat.goTo('8');
  await server.readChat.answer(ok(chatWithSteps('9')));
  await server.explainToolCall.answer(ok('Deletes old.txt.'));
  // A press meant for the chat that was left.
  await press(() => openStepExplanation('5'));
  expect(stepsAsked()).toEqual(['4']);
  chat.goTo('7');
  await server.readChat.answer(ok(chatWithSteps('4', '5')));
  await chat.openStep('4');
  expect(chat.now.stepExplanations).toEqual({
    4: { text: 'Deletes old.txt.', state: undefined },
  });
  await chat.openStep('5');
  expect(stepsAsked()).toEqual(['4', '5']);
});

test("a step's answer that comes at another chat reads no chat, but tells an ended login", async () => {
  const chat = await openLoaded('7', chatWithSteps('4', '5'));
  await chat.openStep('4');
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  await server.explainToolCall.answer(refused(404, 'This step does not exist'));
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  chat.goTo('7');
  await server.readChat.answer(ok(chatWithSteps('4', '5')));
  await chat.openStep('5');
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  await server.explainToolCall.answer(loginEnded);
  expect(chat.onLoginEnded).toHaveBeenCalledTimes(1);
});

test('no step is explained for a chat that was deleted', async () => {
  const chat = await openLoaded('7', chatWithSteps('4', '5', '6'));
  await chat.openStep('4');
  await chat.openStep('5');
  await chat.dropDeletedChat('7');
  expect(chat.now.stepExplanations).toEqual({});
  await chat.openStep('6');
  await server.explainToolCall.answer(loginEnded);
  expect(chat.now.stepExplanations).toEqual({});
  expect(chat.onLoginEnded).not.toHaveBeenCalled();
  expect(stepsAsked()).toEqual(['4']);
});

test('Ask again counts only for a step of the open chat', async () => {
  const chat = await openLoaded('7', chatWithSteps('4'));
  await chat.openStep('4');
  await server.explainToolCall.answer(notExplained);
  const { askStepExplanation } = chat.now;
  chat.goTo('8');
  await server.readChat.answer(ok(chatWithSteps('9')));
  await press(() => askStepExplanation('4'));
  await chat.askStep('4');
  expect(stepsAsked()).toEqual(['4']);
  expect(chat.now.stepExplanations).toEqual({ 4: { text: null, state: { kind: 'none' } } });
});

test("a step's answer after the page closed tells nothing", async () => {
  const chat = await openLoaded('7', chatWithSteps('4'));
  await chat.openStep('4');
  chat.unmount();
  await server.explainToolCall.answer(loginEnded);
  expect(chat.onLoginEnded).not.toHaveBeenCalled();
});

test('a card and a step are asked for side by side', async () => {
  const asking = withCommands(
    { ...reply('2', 'Asked.', 'done'), toolCalls: [step('4', 'done')] },
    command('5', 'waiting'),
  );
  const chat = await openLoaded('7', [asking]);
  await chat.openStep('4');
  expect(explanationsAsked()).toEqual(['5']);
  expect(stepsAsked()).toEqual(['4']);
});

test('a whole step is read for whoever asks', async () => {
  const chat = await openLoaded('7', chatWithSteps('4'));
  const whole: WholeToolCall = {
    id: '4',
    replyId: '2',
    parentToolCallId: null,
    name: 'Bash',
    status: 'done',
    input: { command: 'rm old.txt' },
    result: '',
  };
  for (const answer of [ok(whole), noConnection, refused(500, 'Failed'), loginEnded]) {
    const read = chat.now.readStep('4');
    await server.readToolCall.answer(answer);
    expect(await read).toEqual(answer);
  }
  expect(server.readToolCall.ask.mock.calls).toEqual([['4'], ['4'], ['4'], ['4']]);
  expect(chat.onLoginEnded).toHaveBeenCalledTimes(1);
  expect(chat.now).toMatchObject({ notice: undefined, announcement: '' });
});

// Leaving during a decision

test('an answer for a chat that was left is dropped', async () => {
  const answers = [ok('6'), noConnection, loginEnded, refused(402, 'any sentence')];
  for (const answer of answers) {
    const chat = await openLoaded('7', chatWith(explained('5')));
    await chat.decide('5', 'allow');
    chat.goTo('8');
    await server.readChat.answer(ok([sent('9', 'of chat 8')]));
    const readsBefore = server.readChat.ask.mock.calls.length;
    await server.decideCommand.answer(answer);
    expect(shown(chat)).toEqual(['of chat 8']);
    expect(chat.now).toMatchObject({ sentCount: 0 });
    expect(chat.now.decisions).toEqual({});
    expect(chat.now.commandNotices).toEqual({});
    expect(chat.now.phase).toBe('idle');
    expect(chat.onLoginEnded).not.toHaveBeenCalled();
    expect(server.readChat.ask).toHaveBeenCalledTimes(readsBefore);
    expect(openStreams()).toHaveLength(0);
  }
});

test('a decision and a message answered after the chat was left are read on coming back', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  chat.type('Rice?');
  await chat.decide('5', 'deny');
  await chat.send();
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  await server.decideCommand.answer(ok(undefined));
  chat.goTo('7');
  expect(chat.now).toMatchObject({ phase: 'sending' });
  expect(chat.now.decisions).toEqual({ 5: 'deny' });
  await server.sendMessage.answer(refused(402, 'The credit is used up'));
  await server.readChat.answer(ok(chatWith(explained('5', 'denied'))));
  expect(chat.now).toMatchObject({ announcement: 'Command denied' });
  expect(chat.now.decisions).toEqual({});
});

test('a decision is not sent for a chat that was left', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  const { decide } = chat.now;
  chat.goTo('8');
  await press(() => decide('5', 'allow'));
  await press(() => decide('5', 'deny'));
  expect(server.decideCommand.ask).not.toHaveBeenCalled();
});

test('a decision is still checked when its chat failed to load again', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  chat.goTo();
  chat.goTo('7');
  await server.readChat.answer(noConnection);
  expect(chat.now.state).toBe('failed');
  await server.decideCommand.answer(ok('6'));
  await server.readChat.answer(noConnection);
  await wait(3_000);
  const stored = chatWith(explained('5', 'allowed'));
  await server.readChat.answer(ok([...stored, reply('6', '', 'running')]));
  expect(chat.now.state).toBe('loaded');
  expect(chat.now.decisions).toEqual({});
  expect(stream().replyId).toBe('6');
});

test('a command is not announced as waiting while its decision is on its way', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  chat.goTo();
  chat.goTo('7');
  await server.readChat.answer(ok(chatWith(explained('5'))));
  expect(chat.now.announcement).toBe('');
  await server.decideCommand.answer(noConnection);
  await server.readChat.answer(ok(chatWith(explained('5'))));
  expect(chat.now.announcement).toBe('A command waits for your decision');
});

test('an allow answered while its chat loads again starts a reply that is followed', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  chat.goTo('7');
  await server.decideCommand.answer(ok('6'));
  await server.readChat.answer(noConnection); // asked for before the answer
  const stored = chatWith(explained('5', 'allowed'));
  await server.readChat.answer(ok([...stored, reply('6', '', 'running')]));
  expect(chat.now).toMatchObject({ state: 'loaded', phase: 'running' });
  expect(chat.now.decisions).toEqual({});
  expect(shown(chat)).toEqual(['Tidy up', 'Asked.', '']);
  expect(stream().replyId).toBe('6');
});

test.each(['on its way', 'answered'])(
  'a decision stopped at any point is never taken as a yes (left while %s)',
  async (state) => {
    const before = chatWith(explained('5'));
    const stored = [...chatWith(explained('5', 'allowed')), reply('6', '', 'running')];
    const chat = await openLoaded('7', before);
    await chat.decide('5', 'allow');
    expect(shownCommands(chat)).toEqual(['5 waiting']);
    if (state === 'answered') {
      await server.decideCommand.answer(ok('6'));
      expect(shownCommands(chat)).toEqual(['5 waiting']);
    }

    chat.goTo('8');
    await wait(60_000);
    expect(openStreams()).toHaveLength(0);
    chat.goTo('7');
    expect(shownCommands(chat)).toEqual([]);
    if (state === 'answered') await server.readChat.answer(ok(stored)); // of the visit that ended
    await server.readChat.answer(ok([])); // of chat 8
    if (state === 'on its way') {
      // It left before the server had the decision, so nothing can be pressed on what it shows.
      await server.readChat.answer(ok(before));
      expect(shownCommands(chat)).toEqual(['5 waiting']);
      expect(chat.now.decisions).toEqual({ 5: 'allow' });
      await chat.decide('5', 'allow');
      await server.decideCommand.answer(noConnection);
      expect(shownCommands(chat)).toEqual(['5 waiting']);
    }
    await server.readChat.answer(ok(stored));
    expect(shownCommands(chat)).toEqual(['5 allowed']);
    expect(chat.now).toMatchObject({ phase: 'running' });
    expect(chat.now.decisions).toEqual({});
    expect(chat.now.commandNotices).toEqual({});
    expect(stream().replyId).toBe('6');
    await wait(60_000);
    expect(server.decideCommand.ask).toHaveBeenCalledExactlyOnceWith('5', 'allow');
  },
);

// Another chat

test('another chat closes the stream, and late answers change nothing', async () => {
  const chat = await openLoaded('7', [reply('2', 'Make ', 'running')]);
  const left = stream();
  await chat.stop();
  chat.goTo('8');
  expect(left.isClosed).toBe(true);
  expect(chat.now).toMatchObject({ state: 'loading', chatKey: '8', messages: [], phase: 'idle' });
  await server.stopReply.answer(noConnection);
  expect(chat.now.notice).toBeUndefined();

  chat.goTo('6');
  await server.readChat.answer(ok([sent('1', 'of chat 8')]));
  expect(chat.now).toMatchObject({ state: 'loading', messages: [] });
  await server.readChat.answer(ok([sent('1', 'of chat 6')]));
  expect(shown(chat)).toEqual(['of chat 6']);
  chat.unmount();
  expect(server.readChat.ask.mock.calls).toEqual([['7'], ['8'], ['6']]);
});

test('a late accepted send clears its own draft', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  chat.type('Rice?');
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?', sendId: 'send-1', choice: SONNET });

  await server.sendMessage.answer(ok('2'));
  expect(localStorage.getItem('gengar.draft.7')).toBeNull();
  expect(chat.now).toMatchObject({ text: 'Rice?', messages: [], phase: 'idle', sentCount: 1 });
  expect(createDrafts().read('8')).toEqual({ text: 'Rice?' });
  expect(openStreams()).toHaveLength(0);
  chat.goTo('7');
  expect(chat.now).toMatchObject({ state: 'loading', text: '', phase: 'idle' });
});

test('a late accepted first send clears the draft of the new chat', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  chat.goTo('8');
  await server.createChat.answer(ok('9'));
  expect(server.sendMessage.ask).toHaveBeenCalledExactlyOnceWith(
    '9',
    'Leeks?',
    'send-1',
    SONNET,
    [],
  );
  await server.sendMessage.answer(ok('2'));
  expect(localStorage.getItem('gengar.draft.new')).toBeNull();
  // Naming the made chat now would take the owner away from the chat on screen.
  expect(chat.onChatCreated).not.toHaveBeenCalled();
  expect(chat.now.state).toBe('loading');
});

test.each([
  noConnection,
  loginEnded,
  refused(500, 'Something went wrong on the server'),
  refused(409, 'any sentence'),
])('a late failed send keeps the text of its chat: %j', async (failure) => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  await server.sendMessage.answer(failure);
  expect(chat.now).toMatchObject({ notice: undefined, text: '' });
  expect(chat.onLoginEnded).not.toHaveBeenCalled();
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  chat.goTo('7');
  expect(chat.now).toMatchObject({ state: 'loading', text: 'Leeks?', phase: 'idle' });
});

test('coming back to a chat finds its send still on the way', async () => {
  const chat = await openLoaded('7', [sent('1', 'Hello'), reply('2', 'Hi.', 'done')]);
  chat.type('Leeks?');
  await chat.send();
  chat.goTo('8');
  chat.goTo('7');
  expect(chat.now).toMatchObject({ state: 'loaded', phase: 'sending', text: '' });
  expect(placeOf(chat, 'Leeks?')).toBe('list');
  // The chat fades in as a whole, and nothing in it slides.
  expect(chat.now.arrivingKeys).toEqual([]);
  expect(server.readChat.ask.mock.calls).toEqual([['7'], ['8']]);
  await server.sendMessage.answer(ok('4'));
  expect(placeOf(chat, 'Leeks?')).toBe('list');
  expect(chat.now).toMatchObject({ phase: 'running', sentCount: 1 });
  expect(stream().replyId).toBe('4');
});

test('coming back to the new chat while its chat is made makes no second one', async () => {
  const chat = openChat();
  const { chatKey } = chat.now;
  chat.type('Leeks?');
  await chat.send();
  chat.goTo('8');
  chat.goTo('6');
  chat.goTo();
  expect(chat.now).toMatchObject({ chatKey, phase: 'sending' });
  expect(placeOf(chat, 'Leeks?')).toBe('list');
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(ok('2'));
  expect(chat.onChatCreated).toHaveBeenCalledExactlyOnceWith('9');
  expect(chat.onChatListChanged).not.toHaveBeenCalled();
  expect(server.createChat.ask).toHaveBeenCalledTimes(1);
});

test('a first message accepted after the owner left tells that the chat list changed', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  chat.goTo('8');
  await server.createChat.answer(ok('9'));
  expect(chat.onChatListChanged).not.toHaveBeenCalled();
  await server.sendMessage.answer(ok('2'));
  expect(chat.onChatListChanged).toHaveBeenCalledTimes(1);
  expect(chat.onChatCreated).not.toHaveBeenCalled();
});

test('an accepted message tells that the list changed, also after leaving', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  // The server takes a chat out of the archive only once it has the message.
  expect(chat.onChatListChanged).not.toHaveBeenCalled();
  await server.sendMessage.answer(ok('2'));
  expect(chat.onChatListChanged).toHaveBeenCalledTimes(1);

  emit(({ onFinished }) => onFinished({ status: 'done', saved: true }));
  chat.type('And onions?');
  await chat.send();
  chat.goTo('8');
  await server.sendMessage.answer(ok('4'));
  expect(chat.onChatListChanged).toHaveBeenCalledTimes(2);
});

test.each([noConnection, loginEnded, refused(400, 'Refused'), refused(409, 'Refused')])(
  'a refused message tells nothing: %j',
  async (answer) => {
    const chat = await openLoaded('7');
    chat.type('Leeks?');
    await chat.send();
    await server.sendMessage.answer(answer);
    if (server.readChat.waiting.length > 0) await server.readChat.answer(ok([]));
    expect(chat.onChatListChanged).not.toHaveBeenCalled();
  },
);

test('a message that arrived without its answer tells that the list changed', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(noConnection);
  expect(chat.onChatListChanged).not.toHaveBeenCalled();
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', 'Soup.', 'done')]));
  expect(chat.onChatListChanged).toHaveBeenCalledTimes(1);
});

test.each(['here', 'at another chat'])(
  'a 409 for a message that did arrive tells that the list changed, with the owner %s',
  async (place) => {
    const chat = await openLoaded('7');
    chat.type('Leeks?');
    await chat.send();
    await server.sendMessage.answer(refused(409, 'any sentence'));
    if (place === 'at another chat') chat.goTo('8');
    await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', 'Soup.', 'done')]));
    expect(chat.onChatListChanged).toHaveBeenCalledTimes(1);
  },
);

test('a chat left while a refusal is looked at does not follow its reply', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(refused(409, 'any sentence'));
  chat.goTo('8');
  await server.readChat.answer(ok([reply('2', 'Fry ', 'running', 2)]));
  expect(openStreams()).toHaveLength(0);
  expect(chat.now).toMatchObject({ chatKey: '8', messages: [], notice: undefined });
  chat.goTo('7');
  expect(chat.now).toMatchObject({ state: 'loading', text: 'Leeks?' });
});

test('leaving a chat ends its look for a lost message', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(noConnection);
  chat.goTo();
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
});

test('the count of sent messages goes on over a change of chat', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(ok('2'));
  chat.goTo('8');
  expect(chat.now.sentCount).toBe(1);
});

// From the press to the answer and back

type Chat = ReturnType<typeof openChat>;

function keys(chat: Chat) {
  return chat.now.messages.map(({ key }) => key);
}

test('a message and its reply keep their keys from the press to the load after the end', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  const keysAtPress = keys(chat);
  expect(new Set(keysAtPress).size).toBe(2);
  await server.sendMessage.answer(ok('2'));
  expect(keys(chat)).toEqual(keysAtPress);
  // The id is apart from the key: it is the one the server gave.
  expect(chat.now.messages[1]?.id).toBe('2');
  emit((listener) => listener.onText('Soup.'));
  emit((listener) => listener.onCommandWaiting('5'));
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', 'So', 'running')]));
  expect(keys(chat)).toEqual(keysAtPress);
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  expect(keys(chat)).toEqual(keysAtPress);
  expect(shown(chat)).toEqual(['Leeks?', 'Soup.']);
});

test('the load after the end keeps the keys, and lets a text it only repeats flow on', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  const keysAtPress = keys(chat);
  await server.sendMessage.answer(ok('2'));
  emit((listener) => listener.onText('Soup.'));
  // A reply that asked for a command is read once more at its end.
  emit((listener) => listener.onCommandWaiting('5'));
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  await server.readChat.answer(noConnection);
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', 'Soup.', 'done', 1)]));
  expect(keys(chat)).toEqual(keysAtPress);
  expect(chat.now.messages.map(({ id }) => id)).toEqual(['1', '2']);
  expect(chat.now.messages[1]).toMatchObject({ text: 'Soup.', readLength: 0 });
});

test('the text of a reply that was read counts as read, and what streams in does not', async () => {
  const chat = await openLoaded('7', [sent('1', 'Leeks?', 'send-0'), reply('2', 'So', 'running')]);
  emit((listener) => listener.onText('up.'));
  expect(chat.now.messages[1]).toMatchObject({ text: 'Soup.', readLength: 2 });
  emit((listener) => listener.onConnection(false));
  await server.readChat.answer(
    ok([sent('1', 'Leeks?', 'send-0'), reply('2', 'Soup. Done.', 'done')]),
  );
  expect(chat.now.messages[1]).toMatchObject({ text: 'Soup. Done.', readLength: 11 });
});

test('a reply that was sent here has no text that was read', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(ok('2'));
  emit((listener) => listener.onText('Soup.'));
  expect(chat.now.messages[1]).toMatchObject({ text: 'Soup.', readLength: 0 });
});

const CONFLICT = refused(409, 'any sentence');

const waysNotSent: [string, (chat: Chat) => Promise<void>][] = [
  ['no connection', () => server.sendMessage.answer(noConnection)],
  ['a refusal', () => server.sendMessage.answer(refused(400, 'Refused'))],
  ['a login that ended', () => server.sendMessage.answer(loginEnded)],
  [
    'a conflict, and the chat was read',
    async () => {
      await server.sendMessage.answer(CONFLICT);
      await server.readChat.answer(ok([]));
    },
  ],
  [
    'a conflict, and the chat could not be read',
    async () => {
      await server.sendMessage.answer(CONFLICT);
      await server.readChat.answer(noConnection);
    },
  ],
  [
    'an answer after leaving',
    async (chat) => {
      chat.goTo('8');
      await server.readChat.answer(ok([]));
      await server.sendMessage.answer(refused(400, 'Refused'));
      chat.goTo('7');
      await server.readChat.answer(ok([]));
    },
  ],
];

test.each(waysNotSent)(
  'a message not sent for %s is in the box alone, also after a reload',
  async (_, answerSend) => {
    const chat = await openLoaded('7');
    chat.type('Leeks?');
    await chat.send();
    expect(placeOf(chat, 'Leeks?')).toBe('list');
    await answerSend(chat);
    expect(chat.now).toMatchObject({ phase: 'idle', messages: [], arrivingKeys: [] });
    expect(placeOf(chat, 'Leeks?')).toBe('box');
    chat.unmount();
    expect(placeOf(openChat('7'), 'Leeks?')).toBe('box');
  },
);

test.each(waysNotSent)(
  'a message not sent for %s is kept beside a text of another tab',
  async (_, answerSend) => {
    const chat = await openLoaded('7');
    chat.type('Leeks?');
    await chat.send();
    changeElsewhere('7', { text: 'Rice?' });
    await answerSend(chat);
    expect(chat.now).toMatchObject({ phase: 'idle', messages: [], text: 'Rice?\nLeeks?' });
    chat.unmount();
    expect(openChat('7').now.text).toBe('Rice?\nLeeks?');
  },
);

test.each([noConnection, loginEnded, refused(400, 'Refused')])(
  'a message whose chat could not be made is in the box alone, also after a reload: %j',
  async (failure) => {
    const chat = openChat();
    chat.type('Leeks?');
    await chat.send();
    expect(chat.now.state).toBe('new');
    expect(placeOf(chat, 'Leeks?')).toBe('list');
    await server.createChat.answer(failure);
    expect(chat.now).toMatchObject({ state: 'new', phase: 'idle', messages: [] });
    expect(placeOf(chat, 'Leeks?')).toBe('box');
    chat.unmount();
    expect(placeOf(openChat(), 'Leeks?')).toBe('box');
  },
);

test('a chat another tab made meanwhile is kept with both texts', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  createDrafts().write('new', { text: 'Rice?', sendId: 'other', chatId: '9' });
  await server.createChat.answer(noConnection);
  expect(createDrafts().read('new')).toEqual({
    text: 'Rice?\nLeeks?',
    parts: [
      { text: 'Rice?', sendId: 'other' },
      { text: 'Leeks?', sendId: 'send-1', choice: SONNET },
    ],
    chatId: '9',
  });
  expect(server.readChat.ask).toHaveBeenCalledExactlyOnceWith('9');
});

test('a message made elsewhere in a chat of its own is put back with that chat', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  createDrafts().write('new', { text: 'Leeks?', sendId: 'send-1', chatId: '9' });
  await server.createChat.answer(noConnection);
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', 'Soup.', 'done')]));
  expect(placeOf(chat, 'Leeks?')).toBe('list');
  expect(chat.onChatCreated).toHaveBeenCalledExactlyOnceWith('9');
});

test('two texts of which both arrived leave the box empty', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  createDrafts().write('7', { text: 'Rice?', sendId: 'other' });
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(
    ok([
      sent('1', 'Leeks?', 'send-1'),
      reply('2', 'Soup.', 'done'),
      sent('3', 'Rice?', 'other'),
      reply('4', 'Fried.', 'done'),
    ]),
  );
  expect(chat.now).toMatchObject({ text: '', notice: undefined });
  expect(localStorage.getItem('gengar.draft.7')).toBeNull();
});

test('a conflict over a message that arrived takes over what another tab wrote', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  const keysAtPress = keys(chat);
  changeElsewhere('7', { text: 'Rice?' });
  await server.sendMessage.answer(CONFLICT);
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', '', 'running')]));
  expect(shown(chat)).toEqual(['Leeks?', '']);
  expect(chat.now).toMatchObject({ text: 'Rice?', sentCount: 1, notice: undefined });
  expect(keys(chat)).toEqual(keysAtPress);
});

test('a message taken back fades out and is gone after 300 ms, and its reply with it', async () => {
  const chat = await openLoaded('7', [sent('1', 'Hello'), reply('2', 'Hi.', 'done')]);
  chat.type('Leeks?');
  await chat.send();
  const keysAtPress = keys(chat);
  await server.sendMessage.answer(refused(400, 'Refused'));
  expect(shown(chat)).toEqual(['Hello', 'Hi.']);
  expect(chat.now.takenBack.map(({ key }) => key)).toEqual(keysAtPress.slice(2));
  await wait(299);
  expect(chat.now.takenBack).toHaveLength(2);
  await wait(1);
  expect(chat.now.takenBack).toEqual([]);
});

test.each<[string, (chat: Chat) => Promise<void>]>([
  ['sent again', (chat) => chat.send()],
  [
    'found in the chat',
    () => server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', 'Soup.', 'done')])),
  ],
])('a message that is %s while it fades out is shown once', async (_, happen) => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(noConnection);
  expect(chat.now.takenBack).toHaveLength(2);
  await happen(chat);
  expect(placeOf(chat, 'Leeks?')).toBe('list');
  expect(chat.now.takenBack).toEqual([]);
  expect(chat.now.arrivingKeys).toContain('send-1');
  expect(chat.now.sentCount).toBe(2);
});

test('sentCount rises at the press and not at the answer', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  expect(chat.now.sentCount).toBe(1);
  await server.sendMessage.answer(ok('2'));
  emit((listener) => listener.onText('Soup.'));
  expect(chat.now.sentCount).toBe(1);
});

test('another chat opened during a send does not show the message', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  chat.goTo('8');
  await server.readChat.answer(ok([sent('9', 'of chat 8')]));
  expect(shown(chat)).toEqual(['of chat 8']);
  await server.sendMessage.answer(ok('2'));
  expect(shown(chat)).toEqual(['of chat 8']);
  expect(chat.now).toMatchObject({ text: '', takenBack: [] });
});

test('the reply of an allowed command keeps its key when the chat is read', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'allow');
  await server.decideCommand.answer(ok('6'));
  expect(keys(chat).at(-1)).toBe('6');
  emit((listener) => listener.onText('Removed.'));
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  await server.readChat.answer(noConnection);
  const stored = chatWith(explained('5', 'used'));
  await server.readChat.answer(ok([...stored, reply('6', 'Removed.', 'done')]));
  expect(keys(chat).at(-1)).toBe('6');
  expect(chat.now.arrivingKeys).toEqual([]);
});

// A chat that is gone

const gone = refused(404, 'This chat does not exist');
const DELETED = 'This chat was deleted.';
const TEXT_GONE = 'What you had not sent is gone too.';

// Each could pass for a deleted chat, or comes in its place, and proves nothing of this one.
const notGone: Answer<never>[] = [
  noConnection,
  loginEnded,
  refused(404, 'The server answered 404'),
  refused(404, 'This reply does not exist'),
  refused(410, 'This chat does not exist'),
  refused(500, 'Something went wrong on the server'),
];

const joined: Draft = {
  text: 'Rice?\nLeeks?',
  parts: [{ text: 'Rice?', sendId: 'send-0' }, { text: 'Leeks?' }],
};

function storedDraft(chatKey: string) {
  return localStorage.getItem(`gengar.draft.${chatKey}`);
}

test('the sentence that ends a chat is the one the server gives', () => {
  const routes = readFileSync(join(import.meta.dirname, '../../server/src/routes.ts'), 'utf8');
  const sentence = /const NO_SUCH_CHAT = '([^']+)';/.exec(routes)?.[1] ?? 'none in routes.ts';
  expect(isChatGone({ kind: 'refused', status: 404, sentence })).toBe(true);
});

test('a loaded chat that answers 404 was deleted', async () => {
  const chat = await openLoaded('7', [sent('1', 'Leeks?'), reply('2', 'Make ', 'running', 1)]);
  emit((listener) => listener.onConnection(false));
  await server.readChat.answer(gone);
  expect(chat.now).toMatchObject({ state: 'deleted', isGone: true, messages: [], phase: 'idle' });
  expect(chat.now.connectionLost).toBe(false);
  expect(chat.now).toMatchObject({ announcement: DELETED, notice: undefined, canSend: false });
  expect(openStreams()).toHaveLength(0);
  await chat.readAgain();
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
});

test('a chat that never loaded in this stay does not exist, and its text goes too', async () => {
  createDrafts().write('7', { text: 'Leeks?' });
  const chat = openChat('7');
  await server.readChat.answer(noConnection);
  expect(chat.now).toMatchObject({ state: 'failed', text: 'Leeks?', isGone: false });
  await chat.retryLoad();
  await server.readChat.answer(gone);
  expect(chat.now).toMatchObject({ state: 'missing', isGone: true, text: '', isTextGone: true });
  expect(chat.now.announcement).toBe(`This chat does not exist. ${TEXT_GONE}`);
  expect(storedDraft('7')).toBeNull();
});

test('Send to a deleted chat ends as deleted', async () => {
  const chat = await openLoaded('7', [sent('1', 'Hello'), reply('2', 'Hi.', 'done')]);
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(gone);
  expect(chat.now).toMatchObject({ state: 'deleted', phase: 'idle', text: '', messages: [] });
  expect(chat.now).toMatchObject({ takenBack: [], notice: undefined, isTextGone: true });
  expect(chat.now.announcement).toBe(`${DELETED} ${TEXT_GONE}`);
  expect(vi.getTimerCount()).toBe(0);
  expect(storedDraft('7')).toBeNull();
  await chat.send();
  expect(server.sendMessage.ask).toHaveBeenCalledTimes(1);
  expect(server.createChat.ask).not.toHaveBeenCalled();
});

test('what was said of a message not sent goes with the chat', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(refused(400, 'Refused'));
  await chat.readAgain();
  await server.readChat.answer(gone);
  expect(chat.now).toMatchObject({ state: 'deleted', notice: undefined, takenBack: [] });
});

test('a read answered before the delete does not bring the chat back', async () => {
  const chat = await openLoaded('7');
  await chat.readAgain();
  await chat.readAgain();
  await server.readChat.answer(gone);
  await server.readChat.answer(ok([sent('1', 'Leeks?'), reply('2', 'Make ', 'running', 1)]));
  expect(chat.now).toMatchObject({ state: 'deleted', messages: [], phase: 'idle' });
});

test("a deleted chat's text is dropped from field and storage", async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.readAgain();
  await server.readChat.answer(gone);
  expect(chat.now.text).toBe('');
  expect(storedDraft('7')).toBeNull();

  chat.type('Pie?');
  expect(chat.now.text).toBe('');
  expect(storedDraft('7')).toBeNull();
  act(() => window.dispatchEvent(new StorageEvent('storage', { key: null })));
  expect(storedDraft('7')).toBeNull();
  // A tab that does not know yet still writes there.
  changeElsewhere('7', { text: 'Rice?' });
  expect(chat.now.text).toBe('');
});

test.each(['a read', 'the look before Send', 'the look after a refusal'])(
  "a deleted chat's joined draft is gone with its parts: %s",
  async (answered) => {
    createDrafts().write('7', joined);
    createDrafts().keepMadeChat('7', { text: 'Rice?', sendId: 'send-0' });
    const chat = await openLoaded('7');
    expect(chat.now.text).toBe('Rice?\nLeeks?');
    if (answered === 'a read') {
      await chat.readAgain();
    } else {
      await chat.send();
    }
    if (answered === 'the look after a refusal') {
      await server.readChat.answer(ok([]));
      await server.sendMessage.answer(refused(409, 'This chat already has a reply running'));
    }
    await server.readChat.answer(gone);
    expect(chat.now).toMatchObject({ state: 'deleted', text: '', notice: undefined });
    expect(storedDraft('7')).toBeNull();
    expect(createDrafts().madeChat('send-0')).toBeUndefined();
    expect(createDrafts().textsTriedIn('7')).toEqual([]);
  },
);

test.each(['the message', 'the look before Send', 'the look after a refusal'])(
  'a message on its way to a deleted chat keeps no draft: %s',
  async (answered) => {
    if (answered === 'the look before Send') createDrafts().write('7', joined);
    const chat = await openLoaded('7');
    if (answered !== 'the look before Send') chat.type('Leeks?');
    await chat.send();
    if (answered === 'the look after a refusal') {
      await server.sendMessage.answer(refused(409, 'This chat already has a reply running'));
    }
    chat.goTo('8');
    if (answered === 'the message') await server.sendMessage.answer(gone);
    else await server.readChat.answer(gone);
    expect(storedDraft('7')).toBeNull();
    await server.readChat.answer(ok([]));
    expect(chat.now).toMatchObject({ state: 'loaded', announcement: '', notice: undefined });
    chat.goTo('7');
    expect(chat.now).toMatchObject({ state: 'loading', text: '', phase: 'idle' });
  },
);

test('a 404 after leaving drops the stored text and says nothing', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.readAgain();
  chat.goTo('8');
  chat.type('Pie?');
  await server.readChat.answer(gone);
  expect(storedDraft('7')).toBeNull();
  expect(chat.now).toMatchObject({ state: 'loading', chatKey: '8', text: 'Pie?' });
  expect(chat.now).toMatchObject({ announcement: '', isGone: false });
  expect(createDrafts().read('8')).toEqual({ text: 'Pie?' });
  await server.readChat.answer(ok([]));
  expect(chat.now).toMatchObject({ state: 'loaded', text: 'Pie?' });
});

// The text of the new chat, tied to a chat that is gone

const TIED: Draft = { ...joined, sendId: 'send-9', chatId: '9' };

test.each(['read', 'read after leaving', 'sent', 'sent and left'])(
  "the new chat's text stays and loses its tie: %s",
  async (way) => {
    createDrafts().write('new', TIED);
    createDrafts().write('9', { text: 'Pie?' });
    createDrafts().keepMadeChat('9', { text: joined.text, sendId: 'send-9' });
    const chat = openChat();
    const isSent = way.startsWith('sent');
    if (isSent) {
      await server.readChat.answer(ok([]));
      await chat.send();
    }
    if (way !== 'read' && way !== 'sent') chat.goTo('8');
    // Sent, the look for its parts comes first.
    await server.readChat.answer(gone);
    const isUntold = way === 'sent and left' || undefined;
    expect(createDrafts().read('new')).toEqual({ text: joined.text, notSentUntold: isUntold });
    expect(createDrafts().madeChat('send-9')).toBeUndefined();
    expect(storedDraft('9')).toBeNull();
    if (way === 'sent') {
      expect(chat.now.notice?.text).toBe(
        'Not sent. This chat does not exist. Your message is still here.',
      );
    }
    chat.goTo();
    expect(chat.now).toMatchObject({ state: 'new', isGone: false, text: joined.text });
    expect(chat.now).toMatchObject({ canSend: true, announcement: '' });
    // Sent again, it is a new message in a new chat, and no part of it is looked for.
    await chat.send();
    await server.createChat.answer(ok('10'));
    expect(server.sendMessage.ask).toHaveBeenLastCalledWith(
      '10',
      joined.text,
      'send-1',
      SONNET,
      [],
    );
    await server.sendMessage.answer(ok('2'));
  },
);

test('an emptied new chat leaves nothing in storage when its chat is gone', async () => {
  createDrafts().write('new', { text: '', chatId: '9' });
  openChat();
  await server.readChat.answer(gone);
  expect(storedDraft('new')).toBeNull();
});

test('a chat made for one text is gone while another text has its own', async () => {
  createDrafts().write('new', { text: 'Leeks?', sendId: 'send-0', chatId: '9' });
  const chat = openChat();
  changeElsewhere('new', { text: 'Rice?', sendId: 'other', chatId: '10' });
  await server.readChat.answer(gone);
  const rice = { text: 'Rice?', sendId: 'other', chatId: '10' };
  expect(createDrafts().read('new')).toEqual(rice);
  await chat.send();
  expect(server.sendMessage.ask).toHaveBeenCalledExactlyOnceWith(
    '10',
    'Rice?',
    'other',
    SONNET,
    [],
  );
  await server.sendMessage.answer(ok('2'));
});

test('a chat that is gone does not end the one the new chat became', async () => {
  createDrafts().write('new', { text: 'Leeks?', sendId: 'send-0', chatId: '9' });
  const chat = openChat();
  changeElsewhere('new', { text: 'Rice?', sendId: 'other', chatId: '10' });
  await chat.send();
  await server.sendMessage.answer(ok('2'));
  chat.type('Pie?');
  await server.readChat.answer(gone);
  expect(chat.now).toMatchObject({ state: 'loaded', phase: 'running', text: 'Pie?' });
  expect(createDrafts().read('10')).toEqual({ text: 'Pie?' });
});

test('a read answered during a first send leaves the send its chat', async () => {
  createDrafts().write('new', { ...TIED, sendId: undefined });
  const chat = openChat();
  await chat.send();
  await server.readChat.answer(gone); // the one asked for as the page opened
  expect(chat.now.phase).toBe('sending');
  await server.readChat.answer(ok([]));
  expect(server.sendMessage.ask).toHaveBeenCalledExactlyOnceWith(
    '9',
    joined.text,
    'send-1',
    SONNET,
    [],
  );
  await server.sendMessage.answer(gone);
  expect(createDrafts().read('new')).toEqual({ text: joined.text });
});

test('a newer text of another tab stays when a chat made here is gone', async () => {
  createDrafts().write('new', { text: 'Leeks?', sendId: 'send-0', chatId: '9' });
  const chat = openChat();
  createDrafts().write('new', { text: 'Rice?' });
  await server.readChat.answer(gone);
  expect(createDrafts().read('new')).toEqual({ text: 'Rice?' });
  expect(chat.now.text).toBe('Leeks?');
});

test('a 404 to making a chat is no chat that is gone', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  await server.createChat.answer(gone);
  expect(chat.now).toMatchObject({ state: 'new', text: 'Leeks?' });
  expect(createDrafts().read('new')).toEqual({ text: 'Leeks?', sendId: 'send-1', choice: SONNET });
});

// What is said of a text that went with its chat

test.each<[string, (chat: ReturnType<typeof openChat>) => void]>([
  ['none was written', () => {}],
  ['the owner cleared it', (chat) => ['Leeks?', ''].forEach(chat.type)],
  ['it was blank', (chat) => chat.type(' \n ')],
])('a deleted chat without a text says one sentence: %s', async (_, write) => {
  const chat = await openLoaded('7');
  write(chat);
  await chat.readAgain();
  await server.readChat.answer(gone);
  expect(chat.now).toMatchObject({ state: 'deleted', isTextGone: false, announcement: DELETED });
});

test('a chat that does not exist and had no text is not announced', async () => {
  const chat = openChat('7');
  await server.readChat.answer(gone);
  expect(chat.now).toMatchObject({ state: 'missing', isTextGone: false, announcement: '' });
});

test('a text that only the storage held is told of', async () => {
  const chat = await openLoaded('7');
  // Another tab wrote it, and the browser has not told yet.
  createDrafts().write('7', { text: 'Rice?' });
  await chat.readAgain();
  await server.readChat.answer(gone);
  expect(chat.now).toMatchObject({ isTextGone: true, announcement: `${DELETED} ${TEXT_GONE}` });
});

test('a text that only the box held is told of', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  // The storage was emptied, and the browser has not told yet.
  createDrafts().clear('7');
  await chat.readAgain();
  await server.readChat.answer(gone);
  expect(chat.now).toMatchObject({ isTextGone: true, announcement: `${DELETED} ${TEXT_GONE}` });
});

test.each([
  ['a blank was cleared', ' ', ''],
  ['a text was replaced by a blank', 'Leeks?', ' '],
])('no text is told of when in another tab %s', async (_, before, now) => {
  const chat = await openLoaded('7');
  chat.type(before);
  changeElsewhere('7', { text: now });
  await chat.readAgain();
  await server.readChat.answer(gone);
  expect(chat.now).toMatchObject({ isTextGone: false, announcement: DELETED });
});

test('a text that left the box because another tab found the chat gone is told of', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  changeElsewhere('7', { text: '' });
  expect(chat.now.text).toBe('');
  await server.readChat.answer(gone);
  expect(chat.now).toMatchObject({ isTextGone: true, announcement: `${DELETED} ${TEXT_GONE}` });
});

test.each<[string, (chat: ReturnType<typeof openChat>) => Promise<void>]>([
  [
    'the chat was still there after that',
    async (chat) => {
      await server.readChat.answer(ok([]));
      await chat.readAgain();
    },
  ],
  ['the owner wrote and cleared another', async (chat) => ['Rice?', ''].forEach(chat.type)],
])('a text cleared in another tab is not told of when %s', async (_, goOn) => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  changeElsewhere('7', { text: '' });
  await goOn(chat);
  await server.readChat.answer(gone);
  expect(chat.now).toMatchObject({ isTextGone: false, announcement: DELETED });
});

// Reading again

test('a read again that answers 404 says the chat was deleted', async () => {
  const chat = await openLoaded('7', [sent('1', 'Leeks?'), reply('2', 'Soup.', 'done')]);
  await chat.readAgain();
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  expect(chat.now.state).toBe('loaded');
  await server.readChat.answer(gone);
  expect(chat.now).toMatchObject({ state: 'deleted', announcement: DELETED });
});

test.each(['at once', 'by a read that took its place', 'by Send'])(
  'a gone chat that was told is not told again: %s',
  async (found) => {
    const chat = await openLoaded('7', [reply('2', 'Soup.', 'running')]);
    emit((listener) => listener.onFinished({ status: 'done', saved: true }));
    chat.type('Leeks?');
    await chat.readAgain(true);
    if (found === 'by a read that took its place') await chat.readAgain();
    if (found === 'by Send') {
      await chat.send();
      await server.sendMessage.answer(gone);
    }
    await server.readChat.answer(gone);
    if (found === 'by a read that took its place') await server.readChat.answer(gone);
    expect(chat.now).toMatchObject({ state: 'deleted', text: '', announcement: '' });
    expect(chat.now.isTextGone).toBe(true);
  },
);

test('a chat that a read still finds is news when it is gone later', async () => {
  const chat = await openLoaded('7', [reply('2', 'Soup.', 'done')]);
  await chat.readAgain(true);
  await server.readChat.answer(ok([reply('2', 'Soup.', 'done')]));
  await chat.readAgain();
  await server.readChat.answer(gone);
  expect(chat.now).toMatchObject({ state: 'deleted', announcement: DELETED });
});

test.each(notGone)('a read again that fails drops nothing: %j', async (failure) => {
  const chat = await openLoaded('7', [sent('1', 'Hello'), reply('2', 'Hi.', 'done')]);
  chat.type('Leeks?');
  await chat.readAgain();
  await server.readChat.answer(failure);
  expect(chat.now).toMatchObject({ state: 'loaded', text: 'Leeks?', announcement: '' });
  expect(chat.now).toMatchObject({ notice: undefined, canSend: true, isGone: false });
  expect(shown(chat)).toEqual(['Hello', 'Hi.']);
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?' });
});

test('a read again that finds the chat drops nothing', async () => {
  const messages = [sent('1', 'Hello'), reply('2', 'Hi.', 'done')];
  const chat = await openLoaded('7', messages);
  chat.type('Leeks?');
  await chat.readAgain();
  await server.readChat.answer(ok(messages));
  expect(chat.now).toMatchObject({ state: 'loaded', text: 'Leeks?', announcement: '' });
  expect(chat.now).toMatchObject({ notice: undefined, canSend: true, isGone: false });
  expect(shown(chat)).toEqual(['Hello', 'Hi.']);
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?' });
});

test('a chat that was left is not read again', async () => {
  const chat = await openLoaded('7');
  const { readAgain } = chat.now;
  chat.goTo('8');
  await press(() => readAgain());
  expect(server.readChat.ask.mock.calls).toEqual([['7'], ['8']]);
});

// Nothing weaker than the server's own 404 for this chat drops a text

test.each(notGone)('a chat that did not load keeps its text: %j', async (failure) => {
  createDrafts().write('7', joined);
  const chat = openChat('7');
  await server.readChat.answer(failure);
  expect(chat.now).toMatchObject({ state: 'failed', text: joined.text });
  expect(createDrafts().read('7')).toEqual(joined);
});

test.each(notGone)('a message that was not sent keeps its text: %j', async (failure) => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(failure);
  expect(chat.now).toMatchObject({ state: 'loaded', text: 'Leeks?', phase: 'idle' });
  expect(createDrafts().read('7')).toMatchObject({ text: 'Leeks?', sendId: 'send-1' });
});

test.each(notGone)('a message whose parts were not looked for stays: %j', async (failure) => {
  createDrafts().write('7', joined);
  const chat = await openLoaded('7');
  await chat.send();
  await server.readChat.answer(failure);
  expect(chat.now).toMatchObject({ state: 'loaded', text: joined.text });
  // It never left, so it goes with what is chosen at the next press.
  expect(createDrafts().read('7')).toEqual({ ...joined, sendId: 'send-1' });
});

test.each(notGone)('a refused message whose chat was not read stays: %j', async (failure) => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(refused(409, 'This chat does not exist'));
  await server.readChat.answer(failure);
  expect(chat.now).toMatchObject({ state: 'loaded', text: 'Leeks?' });
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?', sendId: 'send-1' });
});

test.each(notGone)('a chat that was left keeps its stored text: %j', async (failure) => {
  createDrafts().write('8', { text: 'Rice?' });
  const chat = await openLoaded('8');
  await chat.readAgain();
  chat.goTo('7');
  await server.readChat.answer(failure);
  await server.readChat.answer(ok([]));
  chat.type('Leeks?');
  await chat.send();
  chat.goTo();
  await server.sendMessage.answer(failure);
  expect(createDrafts().read('8')).toEqual({ text: 'Rice?' });
  expect(createDrafts().read('7')).toMatchObject({ text: 'Leeks?', sendId: 'send-1' });
});

test.each(notGone)("the new chat's text keeps its tie: %j", async (failure) => {
  createDrafts().write('new', TIED);
  createDrafts().keepMadeChat('9', { text: joined.text, sendId: 'send-9' });
  const chat = openChat();
  await server.readChat.answer(failure);
  await chat.send();
  await server.readChat.answer(ok([]));
  await server.sendMessage.answer(failure);
  expect(chat.now.text).toBe(joined.text);
  expect(createDrafts().read('new')).toMatchObject(TIED);
  expect(createDrafts().madeChat('send-9')).toBe('9');
});

test("a gateway's 404 to a message is a lost answer, and the message is looked for", async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(refused(404, 'The server answered 404'));
  expect(chat.now.notice?.text).toBe(
    'Not sent. The server answered 404. Your message is still here.',
  );
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', 'Soup.', 'done')]));
  expect(placeOf(chat, 'Leeks?')).toBe('list');
});

// A read tells that the chat is gone before the message has its answer

test.each<[string, () => Promise<void>]>([
  ['accepted', () => server.sendMessage.answer(ok('2'))],
  ['lost', () => server.sendMessage.answer(noConnection)],
  ['gone', () => server.sendMessage.answer(gone)],
  ['refused', () => server.sendMessage.answer(refused(409, 'any sentence'))],
])('a chat found gone during a send stays gone: %s', async (_, answerSend) => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.readAgain();
  await chat.send();
  await server.readChat.answer(gone);
  expect(chat.now).toMatchObject({ state: 'deleted', phase: 'idle', text: '', messages: [] });
  expect(chat.now.arrivingKeys).toEqual([]);
  await answerSend();
  expect(chat.now).toMatchObject({ state: 'deleted', phase: 'idle', text: '', messages: [] });
  expect(chat.now).toMatchObject({ notice: undefined, isTextGone: true });
  expect(chat.now.announcement).toBe(`${DELETED} ${TEXT_GONE}`);
  expect(storedDraft('7')).toBeNull();
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
});

test.each([ok([]), noConnection])(
  'a chat found gone during the look for its parts stays gone: %j',
  async (answer) => {
    createDrafts().write('7', joined);
    const chat = await openLoaded('7');
    await chat.readAgain();
    await chat.send();
    await server.readChat.answer(gone);
    await server.readChat.answer(answer);
    expect(chat.now).toMatchObject({ state: 'deleted', text: '', messages: [] });
    expect(storedDraft('7')).toBeNull();
    expect(server.sendMessage.ask).not.toHaveBeenCalled();
  },
);

test.each([ok([]), noConnection])(
  'a chat found gone during the look after a refusal stays gone: %j',
  async (answer) => {
    const chat = await openLoaded('7');
    chat.type('Leeks?');
    await chat.readAgain();
    await chat.send();
    await server.sendMessage.answer(refused(409, 'any sentence'));
    await server.readChat.answer(gone);
    await server.readChat.answer(answer);
    expect(chat.now).toMatchObject({ state: 'deleted', text: '', notice: undefined });
    expect(storedDraft('7')).toBeNull();
  },
);

const listNews: [string, Answer<string | undefined>, number][] = [
  ['stored', ok('6'), 1],
  ['decided before', conflict, 1],
  ['lost', noConnection, 1],
  ['refused', refused(402, 'The credit is used up'), 0],
  ['ended login', { ok: false, failure: { kind: 'login-ended' } }, 0],
];

test.each(listNews)(
  'an Always allow tells that the list may have grown: %s',
  async (_, answer, times) => {
    const chat = await openLoaded('7', chatWith(explained('5')));
    await chat.decide('5', 'always-allow');
    expect(chat.onAlwaysAllowed).not.toHaveBeenCalled();
    await server.decideCommand.answer(answer);
    expect(chat.onAlwaysAllowed).toHaveBeenCalledTimes(times);
  },
);

test.each<[string, Answer<string | undefined>, 'allowed' | 'denied', number]>([
  ['lost, and stored', noConnection, 'allowed', 2],
  ['lost, and denied elsewhere', noConnection, 'denied', 1],
  ['stored', ok('6'), 'allowed', 1],
])('the read after an Always allow tells it again: %s', async (_, answer, status, times) => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'always-allow');
  await server.decideCommand.answer(answer);
  await server.readChat.answer(ok(decidedChat(status, status === 'allowed')));
  expect(chat.onAlwaysAllowed).toHaveBeenCalledTimes(times);
});

test('a lost Always allow that was stored late tells it again, and a plain Allow never', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.decide('5', 'always-allow');
  await server.decideCommand.answer(noConnection);
  await server.readChat.answer(ok(chatWith(explained('5'))));
  expect(chat.onAlwaysAllowed).toHaveBeenCalledTimes(1);
  await wait(3_000);
  await server.readChat.answer(ok(decidedChat('allowed', true)));
  expect(chat.onAlwaysAllowed).toHaveBeenCalledTimes(2);

  const other = await openLoaded('8', chatWith(explained('5')));
  await other.decide('5', 'allow');
  await server.decideCommand.answer(ok('6'));
  await server.readChat.answer(ok(decidedChat('allowed', true, 'running')));
  expect(other.onAlwaysAllowed).not.toHaveBeenCalled();
});

// Model and effort

test('sends the given choice', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send(OPUS);
  expect(server.sendMessage.ask).toHaveBeenLastCalledWith('7', 'Leeks?', 'send-1', OPUS, []);
  await server.sendMessage.answer(ok('2'));
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', '', 'done')]));
  chat.type('Rice?');
  await chat.send(SONNET);
  expect(server.sendMessage.ask).toHaveBeenLastCalledWith('7', 'Rice?', 'send-2', SONNET, []);
  await server.sendMessage.answer(ok('4'));
});

/** Sends with Opus, high, and gets this failure. The look that may follow finds nothing. */
async function openWithFailedSend(failure: Answer<never>) {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send(OPUS);
  await server.sendMessage.answer(failure);
  if (server.readChat.waiting.length > 0) await server.readChat.answer(ok([]));
  return chat;
}

/** Sends with Sonnet, medium what is in the box, and gives what left with it. */
async function sendWithSonnet(chat: ReturnType<typeof openChat>) {
  await chat.send(SONNET);
  const [, text, sendId, choice] = server.sendMessage.ask.mock.lastCall ?? [];
  await server.sendMessage.answer(ok('2'));
  return { text, sendId, choice };
}

const firstTry = { text: 'Leeks?', sendId: 'send-1', choice: OPUS };

test('a message without an answer goes again with its first choice', async () => {
  const chat = await openWithFailedSend(noConnection);
  expect(createDrafts().read('7')).toEqual(firstTry);
  expect(await sendWithSonnet(chat)).toEqual(firstTry);
});

test.each([404, 500, 502, 503, 504])('after a %d too', async (status) => {
  const chat = await openWithFailedSend(refused(status, `The server answered ${status}`));
  expect(await sendWithSonnet(chat)).toEqual(firstTry);
});

test('after a reload too', async () => {
  const chat = await openWithFailedSend(noConnection);
  chat.unmount();
  expect(await sendWithSonnet(await openLoaded('7'))).toEqual(firstTry);
});

test('typed again it is the same message', async () => {
  const chat = await openWithFailedSend(noConnection);
  chat.type('Leeks and rice?');
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks and rice?' });
  chat.type('Leeks?');
  expect(createDrafts().read('7')).toEqual(firstTry);
  expect(await sendWithSonnet(chat)).toEqual(firstTry);
});

test.each(['at once', 'after a reload', 'typed again after a reload'])(
  'a first message whose chat was made goes again with its first choice: %s',
  async (when) => {
    let chat = openChat();
    chat.type('Leeks?');
    await chat.send(OPUS);
    expect(createDrafts().read('new')).toEqual(firstTry);
    await server.createChat.answer(ok('9'));
    await server.sendMessage.answer(noConnection);
    await server.readChat.answer(ok([]));
    if (when === 'typed again after a reload') chat.type('Rice?');
    if (when !== 'at once') {
      chat.unmount();
      chat = openChat();
      await server.readChat.answer(ok([]));
    }
    chat.type('Leeks?');
    expect(chat.now.retryChoice).toEqual(OPUS);
    expect(await sendWithSonnet(chat)).toEqual(firstTry);
  },
);

test.each([400, 402, 403, 413, 499])(
  'a refused message goes with the new choice: %d',
  async (status) => {
    const chat = await openWithFailedSend(refused(status, 'Refused'));
    expect(chat.now.retryChoice).toBeUndefined();
    expect(createDrafts().read('7')).toEqual({ text: 'Leeks?', sendId: 'send-1' });
    chat.type('Leeks');
    chat.type('Leeks?');
    expect(chat.now.retryChoice).toBeUndefined();
    expect(await sendWithSonnet(chat)).toEqual({ ...firstTry, choice: SONNET });
  },
);

test('a message refused while a reply runs goes with the new choice', async () => {
  const chat = await openWithFailedSend(refused(409, 'This chat already has a reply running'));
  expect(chat.now).toMatchObject({ text: 'Leeks?', retryChoice: undefined });
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?', sendId: 'send-1' });
  expect(await sendWithSonnet(chat)).toEqual({ ...firstTry, choice: SONNET });
});

// The login check, the limits and the form of a message are looked at before its sendId.
const refusedBeforeTheLook = [
  loginEnded,
  refused(400, 'Refused'),
  refused(403, 'Refused'),
  refused(413, 'Refused'),
];

test('an ended login at the first try, reloaded, goes with the new choice', async () => {
  const chat = await openWithFailedSend(loginEnded);
  expect(chat.now).toMatchObject({ text: 'Leeks?', retryChoice: undefined });
  chat.unmount();
  const reopened = await openLoaded('7');
  expect(await sendWithSonnet(reopened)).toEqual({ ...firstTry, choice: SONNET });
});

test.each(refusedBeforeTheLook)(
  'lost answer, then a refusal that says nothing of it: goes again with the first choice: %j',
  async (failure) => {
    const chat = await openWithFailedSend(noConnection);
    await chat.send(SONNET);
    await server.sendMessage.answer(failure);
    expect(createDrafts().read('7')).toEqual(firstTry);
    expect(chat.now.retryChoice).toEqual(OPUS);
    chat.unmount();
    expect(await sendWithSonnet(await openLoaded('7'))).toEqual(firstTry);
  },
);

test.each([402, 409])('lost answer, then a %d: the first try did not arrive', async (status) => {
  const chat = await openWithFailedSend(noConnection);
  await chat.send(SONNET);
  await server.sendMessage.answer(refused(status, 'Refused'));
  if (status === 409) await server.readChat.answer(ok([]));
  expect(chat.now.retryChoice).toBeUndefined();
  expect(await sendWithSonnet(chat)).toEqual({ ...firstTry, choice: SONNET });
});

test.each([
  ['at the first try', SONNET],
  ['after a try without an answer', OPUS],
])('an ended login while the chat is made, %s, sends %j', async (when, choice) => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send(OPUS);
  if (when !== 'at the first try') {
    await server.createChat.answer(noConnection);
    await chat.send(SONNET);
  }
  await server.createChat.answer(loginEnded);
  chat.unmount();
  const reopened = openChat();
  await reopened.send(SONNET);
  await server.createChat.answer(ok('9'));
  expect(server.sendMessage.ask).toHaveBeenCalledExactlyOnceWith(
    '9',
    'Leeks?',
    'send-1',
    choice,
    [],
  );
  await server.sendMessage.answer(ok('2'));
});

test('a first message another tab had refused keeps its choice here when typed again', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send(OPUS);
  await server.createChat.answer(ok('9'));
  // Another tab sent the same message and had it refused.
  createDrafts().write('new', { text: 'Leeks?', sendId: 'send-1', chatId: '9' });
  createDrafts().keepMadeChat('9', { text: 'Leeks?', sendId: 'send-1' });
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(ok([]));
  chat.unmount();
  const reopened = openChat();
  await server.readChat.answer(ok([]));
  reopened.type('Leeks');
  reopened.type('Leeks?');
  expect(reopened.now.retryChoice).toEqual(OPUS);
  expect(await sendWithSonnet(reopened)).toEqual(firstTry);
});

test("refused with 402, reloaded, goes with the control's choice", async () => {
  const chat = await openWithFailedSend(refused(402, 'The credit is used up'));
  chat.unmount();
  const reopened = await openLoaded('7');
  expect(reopened.now).toMatchObject({ text: 'Leeks?', retryChoice: undefined });
  expect(await sendWithSonnet(reopened)).toEqual({ ...firstTry, choice: SONNET });
});

test('a refusal that comes after the owner left drops the choice too', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send(OPUS);
  chat.goTo('8');
  await server.sendMessage.answer(refused(402, 'The credit is used up'));
  expect(createDrafts().read('7')).toEqual({
    text: 'Leeks?',
    sendId: 'send-1',
    notSentUntold: true,
  });
});

test('a refused first message, typed again after a reload, goes with the new choice', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send(OPUS);
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(refused(402, 'The credit is used up'));
  chat.type('Rice?');
  chat.unmount();
  const reopened = openChat();
  await server.readChat.answer(ok([]));
  reopened.type('Leeks?');
  expect(reopened.now.retryChoice).toBeUndefined();
  expect(await sendWithSonnet(reopened)).toEqual({ ...firstTry, choice: SONNET });
});

test.each<[number, Choice]>([
  [403, SONNET],
  [503, OPUS],
])('a first message whose chat was refused with %d is sent with %j', async (status, choice) => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send(OPUS);
  await server.createChat.answer(refused(status, 'Refused'));
  await chat.send(SONNET);
  await server.createChat.answer(ok('9'));
  expect(server.sendMessage.ask).toHaveBeenCalledExactlyOnceWith(
    '9',
    'Leeks?',
    'send-1',
    choice,
    [],
  );
  await server.sendMessage.answer(ok('2'));
});

test('a refused message below the text of another tab drops its choice, and that text keeps its own', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send(OPUS);
  const rice = { text: 'Rice?', sendId: 'other', choice: SONNET };
  createDrafts().write('7', rice);
  await server.sendMessage.answer(refused(402, 'The credit is used up'));
  const leeks = { text: 'Leeks?', sendId: 'send-1' };
  expect(createDrafts().read('7')).toEqual({ text: 'Rice?\nLeeks?', parts: [rice, leeks] });
});

test('a joined text keeps its choice when only the look for its parts was refused', async () => {
  createDrafts().write('7', { ...joined, sendId: 'send-9', choice: OPUS });
  const chat = await openLoaded('7');
  await chat.send(SONNET);
  await server.readChat.answer(refused(429, 'Too many requests'));
  await chat.send(SONNET);
  await server.readChat.answer(ok([]));
  expect(server.sendMessage.ask).toHaveBeenCalledExactlyOnceWith(
    '7',
    joined.text,
    'send-9',
    OPUS,
    [],
  );
  await server.sendMessage.answer(ok('2'));
});

test.each([loginEnded, refused(403, 'The page is not allowed')])(
  'a joined text refused at the look for its parts goes with the new choice: %j',
  async (failure) => {
    createDrafts().write('7', joined);
    const chat = await openLoaded('7');
    await chat.send(OPUS);
    await server.readChat.answer(failure);
    expect(chat.now).toMatchObject({ text: joined.text, retryChoice: undefined });
    chat.unmount();
    const reopened = await openLoaded('7');
    await reopened.send(SONNET);
    await server.readChat.answer(ok([]));
    expect(server.sendMessage.ask).toHaveBeenCalledExactlyOnceWith(
      '7',
      joined.text,
      'send-1',
      SONNET,
      [],
    );
    await server.sendMessage.answer(ok('2'));
  },
);

test('a try of another tab that nobody told of is not sent with another choice', async () => {
  const chat = await openWithFailedSend(refused(402, 'The credit is used up'));
  createDrafts().write('7', firstTry);
  await chat.send(SONNET);
  await server.readChat.answer(ok([]));
  expect(server.sendMessage.ask).toHaveBeenCalledTimes(1);
  expect(chat.now.retryChoice).toEqual(OPUS);
  expect(await sendWithSonnet(chat)).toEqual(firstTry);
});

test('a message without an answer here keeps its choice when another tab had it refused', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send(OPUS);
  createDrafts().write('7', { text: 'Leeks?', sendId: 'send-1' });
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(ok([]));
  expect(createDrafts().read('7')).toEqual(firstTry);
  chat.unmount();
  expect(await sendWithSonnet(await openLoaded('7'))).toEqual(firstTry);
});

test('a try that another tab tells of is followed with its choice', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  changeElsewhere('7', firstTry);
  expect(chat.now.retryChoice).toEqual(OPUS);
  // The same words typed there anew are still the message tried.
  changeElsewhere('7', { text: 'Leeks?' });
  expect(chat.now.retryChoice).toEqual(OPUS);
  expect(await sendWithSonnet(chat)).toEqual(firstTry);
});

test('retryChoice follows the words', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  expect(chat.now.retryChoice).toBeUndefined();
  await chat.send(OPUS);
  expect(chat.now.retryChoice).toBeUndefined();
  await server.sendMessage.answer(noConnection);
  const { retryChoice } = chat.now;
  expect(retryChoice).toEqual(OPUS);
  await server.readChat.answer(ok([]));
  expect(chat.now.retryChoice).toBe(retryChoice);
  chat.type('Leeks?!');
  expect(chat.now.retryChoice).toBeUndefined();
  chat.type('Leeks?');
  expect(chat.now.retryChoice).toBe(retryChoice);

  chat.goTo('8');
  expect(chat.now.retryChoice).toBeUndefined();
  await server.readChat.answer(ok([]));
  chat.goTo('7');
  expect(chat.now.retryChoice).toEqual(OPUS);
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', '', 'done')]));
  expect(chat.now).toMatchObject({ text: '', retryChoice: undefined });
});

test('retryChoice goes with the made chat', async () => {
  createDrafts().write('new', { ...firstTry, chatId: '9' });
  const chat = openChat();
  expect(chat.now.retryChoice).toEqual(OPUS);
  await server.readChat.answer(refused(404, 'This chat does not exist'));
  expect(chat.now).toMatchObject({ text: 'Leeks?', retryChoice: undefined });
});

test("replyChoice from the press to the reply's end", async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  expect(chat.now.replyChoice).toBeUndefined();
  await chat.send(OPUS);
  expect(chat.now.replyChoice).toBe(OPUS);
  chat.goTo('8');
  expect(chat.now.replyChoice).toBeUndefined();
  await server.readChat.answer(ok([]));
  chat.goTo('7');
  expect(chat.now.replyChoice).toBe(OPUS);
  await server.sendMessage.answer(ok('2'));
  expect(chat.now).toMatchObject({ phase: 'running', replyChoice: OPUS });
  emit((listener) => listener.onText('Soup.'));
  await chat.stop();
  expect(chat.now).toMatchObject({ phase: 'stopping', replyChoice: OPUS });
  await server.stopReply.answer(ok(undefined));
  emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
  expect(chat.now.replyChoice).toBeUndefined();
});

test('replyChoice is what the message went with, and ends when it was not sent', async () => {
  const chat = await openWithFailedSend(noConnection);
  expect(chat.now.replyChoice).toBeUndefined();
  await chat.send(SONNET);
  expect(chat.now.replyChoice).toEqual(OPUS);
  await server.sendMessage.answer(refused(402, 'The credit is used up'));
  expect(chat.now.replyChoice).toBeUndefined();
});

test('replyChoice of a running reply found after a lost answer', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send(OPUS);
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(ok([]));
  await chat.send(SONNET);
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', '', 'running')]));
  expect(chat.now).toMatchObject({ phase: 'running', replyChoice: OPUS });
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  expect(chat.now.replyChoice).toBeUndefined();
});

test('a reply that was not sent here has no replyChoice', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send(OPUS);
  await server.sendMessage.answer(ok('2'));
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  const own = [sent('1', 'Leeks?', 'send-1'), reply('2', '', 'done')];
  await server.readChat.answer(
    ok([...own, sent('3', 'Rice?', 'other'), reply('4', '', 'running')]),
  );
  expect(chat.now).toMatchObject({ phase: 'running', replyChoice: undefined });
});

test('one message, one choice, over a reload and a stay elsewhere', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send(OPUS);
  // The page closes before the chat is made, so the message has not left.
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
  expect(createDrafts().read('new')).toEqual(firstTry);
  chat.unmount();
  await server.createChat.answer(noConnection);
  expect(createDrafts().read('new')).toEqual({ ...firstTry, notSentUntold: true });

  const reopened = openChat();
  expect(reopened.now).toMatchObject({ text: 'Leeks?', retryChoice: OPUS });
  await reopened.send(SONNET);
  expect(createDrafts().read('new')).toEqual(firstTry);
  await server.createChat.answer(ok('9'));
  expect(createDrafts().read('new')).toEqual({ ...firstTry, chatId: '9' });
  await server.sendMessage.answer(noConnection);
  expect(createDrafts().read('new')).toEqual({ ...firstTry, chatId: '9' });
  await server.readChat.answer(noConnection);

  reopened.goTo('8');
  await server.readChat.answer(ok([]));
  await wait(60_000);
  expect(createDrafts().read('new')).toEqual({ ...firstTry, chatId: '9' });
  reopened.goTo();
  expect(reopened.now).toMatchObject({ text: 'Leeks?', retryChoice: OPUS });
  await server.readChat.answer(ok([]));
  await reopened.send(SONNET);
  expect(createDrafts().read('new')).toEqual({ ...firstTry, chatId: '9' });
  await server.sendMessage.answer(ok('2'));
  expect(localStorage.getItem('gengar.draft.new')).toBeNull();
  expect(server.sendMessage.ask.mock.calls).toEqual([
    ['9', 'Leeks?', 'send-1', OPUS, []],
    ['9', 'Leeks?', 'send-1', OPUS, []],
  ]);
});

test('the draft holds the choice when the request leaves', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  let draftWhenSent = {};
  server.sendMessage.ask.mockImplementationOnce(() => {
    draftWhenSent = createDrafts().read('7');
    return Promise.resolve(ok('2'));
  });
  await chat.send(OPUS);
  expect(draftWhenSent).toEqual(firstTry);
});

// The chat that a first message makes

test('a first message accepted here tells of the made chat once', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  await server.createChat.answer(ok('9'));
  expect(chat.onNewChatMade).not.toHaveBeenCalled();
  await server.sendMessage.answer(ok('2'));
  expect(chat.onNewChatMade).toHaveBeenCalledExactlyOnceWith('9');
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', '', 'done')]));
  chat.type('Rice?');
  await chat.send();
  await server.sendMessage.answer(ok('4'));
  expect(chat.onNewChatMade).toHaveBeenCalledTimes(1);
  expect(chat.onChatCreated).toHaveBeenCalledExactlyOnceWith('9');
});

test('accepted after the owner left, it tells of the made chat and shows nothing new', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  chat.goTo('8');
  await server.readChat.answer(ok([sent('1', 'Hello'), reply('2', 'Hi.', 'done')]));
  const { messages, figures } = chat.now;
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(ok('4'));
  expect(chat.onNewChatMade).toHaveBeenCalledExactlyOnceWith('9');
  expect(chat.onChatCreated).not.toHaveBeenCalled();
  expect(chat.now).toMatchObject({ chatKey: '8', phase: 'idle', text: '' });
  expect(chat.now.messages).toBe(messages);
  expect(chat.now.figures).toBe(figures);
  expect(openStreams()).toHaveLength(0);
});

test('a first message found arrived by a read tells of the made chat once', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(noConnection);
  expect(chat.onNewChatMade).not.toHaveBeenCalled();
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', '', 'done')]));
  expect(chat.onNewChatMade).toHaveBeenCalledExactlyOnceWith('9');
  // Its reply ended while the chat was open.
  expect(chat.now.memories.endedAtOpening).toBeUndefined();
});

test('a first message found arrived after the owner left tells of the made chat', async () => {
  createDrafts().write('new', { ...joined, chatId: '9' });
  const chat = openChat();
  await server.readChat.answer(ok([]));
  await chat.send();
  await server.readChat.answer(ok([]));
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(noConnection);
  await chat.send();
  chat.goTo('8');
  const arrived = [sent('1', joined.text, 'send-1'), reply('2', '', 'done')];
  // The look for the parts, the load of the other chat, and the look at what had arrived.
  await server.readChat.answer(ok(arrived));
  await server.readChat.answer(ok([]));
  await server.readChat.answer(ok(arrived));
  expect(chat.onNewChatMade).toHaveBeenCalledExactlyOnceWith('9');
  expect(chat.onChatCreated).not.toHaveBeenCalled();
  expect(chat.now).toMatchObject({ chatKey: '8', messages: [] });
});

test.each([
  ['a part of it arrived', undefined, 'send-0'],
  ['it arrived in a chat of the list', '7', 'send-9'],
])('no made chat is told of after the owner left when %s', async (_, chatId, arrivedId) => {
  createDrafts().write(chatId ?? 'new', { ...joined, sendId: 'send-9', chatId: '9' });
  const chat = openChat(chatId);
  await server.readChat.answer(ok([]));
  await chat.send();
  chat.goTo('8');
  const arrived = [sent('1', 'Rice?', arrivedId), reply('2', '', 'done')];
  // The look for the parts, the load of the other chat, and the look at what had arrived.
  await server.readChat.answer(ok(arrived));
  await server.readChat.answer(ok([]));
  await server.readChat.answer(ok(arrived));
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
  expect(chat.onNewChatMade).not.toHaveBeenCalled();
});

test('a message in a chat of the list tells of no made chat', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send();
  await server.sendMessage.answer(ok('2'));
  expect(chat.onNewChatMade).not.toHaveBeenCalled();
});

// The choice of a message that a model may have read

test('accepted after the chat was left, the choice is told as spent', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send(OPUS);
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  expect(chat.onChoiceSpent).not.toHaveBeenCalled();
  await server.sendMessage.answer(ok('2'));
  expect(chat.onChoiceSpent).toHaveBeenCalledExactlyOnceWith('7', OPUS);
});

test('an accepted message tells its choice as spent once', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send(OPUS);
  await server.sendMessage.answer(ok('2'));
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', '', 'done')]));
  expect(chat.onChoiceSpent).toHaveBeenCalledExactlyOnceWith('7', OPUS);
});

test.each(['here', 'at another chat'])(
  'the choice of an accepted first message is spent in the made chat, with the owner %s',
  async (place) => {
    const chat = openChat();
    chat.type('Leeks?');
    await chat.send(OPUS);
    await server.createChat.answer(ok('9'));
    if (place !== 'here') {
      chat.goTo('8');
      await server.readChat.answer(ok([]));
    }
    await server.sendMessage.answer(ok('2'));
    expect(chat.onChoiceSpent).toHaveBeenCalledExactlyOnceWith('9', OPUS);
    // The page moves the new chat's choice to the made chat first.
    const [madeAt = 0] = chat.onNewChatMade.mock.invocationCallOrder;
    expect(chat.onChoiceSpent.mock.invocationCallOrder[0]).toBeGreaterThan(madeAt);
  },
);

test.each([noConnection, refused(502, 'Bad gateway'), refused(404, 'Not found'), refused(202, '')])(
  'an answer that is lost tells the choice as spent: %j',
  async (failure) => {
    const chat = await openLoaded('7');
    chat.type('Leeks?');
    await chat.send(OPUS);
    await server.sendMessage.answer(failure);
    expect(chat.onChoiceSpent).toHaveBeenCalledExactlyOnceWith('7', OPUS);
    // A read that finds the message tells it no second time.
    await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', '', 'done')]));
    expect(chat.onChoiceSpent).toHaveBeenCalledTimes(1);
    expect(chat.now).toMatchObject({ text: '', notice: undefined });
    expect(server.sendMessage.ask).toHaveBeenCalledTimes(1);
  },
);

test('a message that goes again tells its choice at most once more', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send(OPUS);
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(ok([]));
  await chat.send(SONNET);
  await server.sendMessage.answer(ok('2'));
  expect(chat.onChoiceSpent.mock.calls).toEqual([
    ['new', OPUS],
    ['9', OPUS],
  ]);
});

test.each([loginEnded, refused(400, 'Refused'), refused(402, 'The credit is used up')])(
  'a refused message spends nothing: %j',
  async (failure) => {
    const chat = await openLoaded('7');
    chat.type('Leeks?');
    await chat.send(OPUS);
    await server.sendMessage.answer(failure);
    expect(chat.onChoiceSpent).not.toHaveBeenCalled();
  },
);

test.each(['here', 'at another chat'])(
  'a 409 spends nothing, unless the message had arrived, with the owner %s',
  async (place) => {
    const chat = await openLoaded('7');
    chat.type('Leeks?');
    await chat.send(OPUS);
    await server.sendMessage.answer(CONFLICT);
    await server.readChat.answer(ok([]));
    expect(chat.onChoiceSpent).not.toHaveBeenCalled();
    await chat.send(OPUS);
    await server.sendMessage.answer(CONFLICT);
    if (place !== 'here') chat.goTo('8');
    await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1'), reply('2', '', 'done')]));
    expect(chat.onChoiceSpent).toHaveBeenCalledExactlyOnceWith('7', OPUS);
  },
);

test('a message to a chat that is gone, or whose chat was not made, spends nothing', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send(OPUS);
  await server.createChat.answer(noConnection);
  await chat.send(OPUS);
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(refused(404, 'This chat does not exist'));
  expect(chat.onChoiceSpent).not.toHaveBeenCalled();
});

// Clearing and compacting

const CLEAR_UNKNOWN =
  'It is not known whether the chat was cleared: no connection to the server. This page keeps checking.';
const COMPACT_UNKNOWN =
  'It is not known whether compacting started: no connection to the server. This page keeps checking.';
const CLEAR_LOST = 'Not cleared: no connection to the server. Press Send to try again.';
const COMPACT_LOST = 'Not compacted: no connection to the server. Press Send to try again.';
const CREDIT_USED_UP =
  "This cycle's credit of $200 is used up. The next cycle starts on 2027-01-01";

const talk = [sent('1', 'Leeks?'), reply('2', 'Soup.', 'done')];
const marker: ChatMessage = { ...sent('3', ''), role: 'clear' };

function compaction(status: ChatMessage['status'], id = '3'): ChatMessage {
  const steps = status === 'done' ? [step('4', 'done', { name: 'compact' })] : [];
  return { ...reply(id, '', status), toolCalls: steps };
}

const ACTS = [
  { name: 'clear', unknown: CLEAR_UNKNOWN, refused: 'Not cleared', lost: CLEAR_LOST },
  { name: 'compact', unknown: COMPACT_UNKNOWN, refused: 'Not compacted', lost: COMPACT_LOST },
] as const;

function routeOf(name: 'clear' | 'compact') {
  return name === 'clear' ? server.clearChat : server.compactChat;
}

function failAct(name: 'clear' | 'compact', failure: Answer<never>) {
  return name === 'clear' ? server.clearChat.answer(failure) : server.compactChat.answer(failure);
}

/** A loaded chat whose act got no answer. The read that looks for it is on its way. */
async function openWithLostAct(name: 'clear' | 'compact', failure: Answer<never> = noConnection) {
  const chat = await openLoaded('7', talk);
  await chat[name]();
  await failAct(name, failure);
  return chat;
}

test('clears once', async () => {
  const chat = await openLoaded('7', talk);
  await chat.clear();
  expect(server.clearChat.ask).toHaveBeenCalledExactlyOnceWith('7', talk.at(-1)?.id);
  expect(chat.now).toMatchObject({ phase: 'sending', canSend: false, notice: undefined });
  expect(chat.now.isActUnknown).toBe(false);
  await server.clearChat.answer(ok(undefined));
  await server.readChat.answer(ok([...talk, marker]));
  await wait(60_000);
  expect(server.clearChat.ask).toHaveBeenCalledTimes(1);
  expect(server.compactChat.ask).not.toHaveBeenCalled();
});

test('compacts once', async () => {
  const chat = await openLoaded('7', talk);
  await chat.compact();
  expect(server.compactChat.ask).toHaveBeenCalledExactlyOnceWith('7', talk.at(-1)?.id);
  expect(chat.now).toMatchObject({ phase: 'sending', canSend: false, notice: undefined });
  await server.compactChat.answer(ok('3'));
  await wait(60_000);
  expect(server.compactChat.ask).toHaveBeenCalledTimes(1);
  expect(server.clearChat.ask).not.toHaveBeenCalled();
});

test.each(ACTS)('two presses, one request: $name', async ({ name }) => {
  const chat = await openLoaded('7', talk);
  await act(async () => {
    chat.now[name]();
    chat.now[name]();
  });
  await chat[name]();
  expect(routeOf(name).ask).toHaveBeenCalledTimes(1);
  expect(chat.now).toMatchObject({ phase: 'sending', notice: undefined });
});

test.each(ACTS)('no request while a reply runs: $name', async ({ name, refused: notDone }) => {
  const chat = await openLoaded('7', [...talk, sent('3', 'Rice?'), reply('4', '', 'running')]);
  await chat[name]();
  const text = `${notDone}. This chat already has a reply running.`;
  expect(chat.now).toMatchObject({ phase: 'running', notice: { text } });
  await chat.stop();
  await chat[name]();
  expect(chat.now).toMatchObject({ phase: 'stopping', notice: { text } });
  expect(routeOf(name).ask).not.toHaveBeenCalled();
});

test.each([
  ['clear', 'a new chat', 'Not cleared. This chat has nothing to clear.'],
  ['clear', 'an empty chat', 'Not cleared. This chat has nothing to clear.'],
  ['clear', 'a chat just cleared', 'Not cleared. This chat has nothing to clear.'],
  ['compact', 'a new chat', 'Not compacted. This chat has nothing to compact.'],
  ['compact', 'a chat just cleared', 'Not compacted. This chat has nothing to compact.'],
] as const)('nothing to clear: %s, %s', async (name, place, text) => {
  const messages = place === 'an empty chat' ? [] : [...talk, marker];
  const chat = place === 'a new chat' ? openChat() : await openLoaded('7', messages);
  await chat[name]();
  expect(chat.now).toMatchObject({ phase: 'idle', notice: { text }, isActUnknown: false });
  expect(routeOf(name).ask).not.toHaveBeenCalled();
});

test('a chat whose first reply has ended can be cleared before it is read again', async () => {
  const chat = openChat();
  chat.type('Leeks?');
  await chat.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(ok('2'));
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  await chat.clear();
  expect(server.clearChat.ask).toHaveBeenCalledExactlyOnceWith('9', '2');
});

test.each(ACTS)('a chat that has not loaded is asked for nothing: $name', async ({ name }) => {
  const chat = openChat('7');
  await chat[name]();
  await server.readChat.answer(noConnection);
  await chat[name]();
  expect(routeOf(name).ask).not.toHaveBeenCalled();
  expect(chat.now.notice).toBeUndefined();
});

test('an act waits for the answer to a message', async () => {
  const chat = await openLoaded('7', talk);
  chat.type('Rice?');
  await chat.send();
  await chat.clear();
  await chat.compact();
  expect(server.clearChat.ask).not.toHaveBeenCalled();
  expect(server.compactChat.ask).not.toHaveBeenCalled();
});

test('a cleared chat', async () => {
  const chat = await openLoaded('7', talk);
  await chat.clear();
  await server.clearChat.answer(ok(undefined));
  expect(chat.now).toMatchObject({ phase: 'idle', announcement: 'Chat cleared', sentCount: 1 });
  await server.readChat.answer(ok([...talk, marker]));
  expect(chat.now.messages.map(({ role }) => role)).toEqual(['user', 'assistant', 'clear']);
  expect(chat.now).toMatchObject({ announcement: 'Chat cleared', notice: undefined, text: '' });
  expect(chat.now.figures?.holdsNothing).toBe(true);
});

test('a look at the tab during a clear leaves the answer to it', async () => {
  const chat = await openLoaded('7', talk);
  await chat.clear();
  await hideAndShowPage();
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
  expect(chat.now.phase).toBe('sending');
  await server.clearChat.answer(ok(undefined));
  await server.readChat.answer(ok([...talk, marker]));
  expect(chat.now.messages).toHaveLength(3);
});

test('a read on its way at the press does not end the act', async () => {
  const chat = await openLoaded('7', talk);
  await chat.readAgain();
  await chat.compact();
  await server.readChat.answer(ok(talk));
  expect(chat.now.phase).toBe('sending');
  await server.compactChat.answer(ok('3'));
  // What that read would have shown is read once the compaction runs.
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
  await server.readChat.answer(ok([...talk, compaction('running')]));
  expect(chat.now.phase).toBe('running');
});

test('a clear done after the chat was left tells nothing at another chat', async () => {
  const chat = await openLoaded('7', talk);
  await chat.clear();
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  await server.clearChat.answer(ok(undefined));
  expect(chat.now).toMatchObject({ chatKey: '8', announcement: '', sentCount: 0 });
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
});

test('the same act twice is announced twice', async () => {
  const chat = await openLoaded('7', talk);
  await chat.clear();
  await server.clearChat.answer(ok(undefined));
  const later = [sent('4', 'Rice?'), reply('5', 'Fry it.', 'done')];
  await server.readChat.answer(ok([...talk, marker, ...later]));
  await chat.clear();
  expect(chat.now.announcement).toBe('');
  await server.clearChat.answer(ok(undefined));
  expect(chat.now.announcement).toBe('Chat cleared');
});

test('a compaction is followed to its end', async () => {
  const chat = await openLoaded('7', talk);
  await chat.compact();
  expect(chat.onChatListChanged).not.toHaveBeenCalled();
  await server.compactChat.answer(ok('3'));
  expect(chat.now).toMatchObject({ phase: 'running', announcement: 'Replying', sentCount: 1 });
  expect(chat.now.messages.at(-1)).toMatchObject({ id: '3', status: 'running' });
  expect(stream()).toMatchObject({ replyId: '3', after: 0 });
  expect(chat.onChatListChanged).toHaveBeenCalledTimes(1);
  emit((listener) => listener.onToolCall(step('4', 'done', { name: 'compact' })));
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  expect(chat.now).toMatchObject({ phase: 'idle', announcement: 'Chat compacted' });
  await server.readChat.answer(ok([...talk, compaction('done')]));
  expect(chat.now.announcement).toBe('Chat compacted');
});

test('a compaction whose end is found by a read says so', async () => {
  const chat = await openLoaded('7', talk);
  await chat.compact();
  await server.compactChat.answer(ok('3'));
  emit((listener) => listener.onConnection(false));
  await server.readChat.answer(ok([...talk, compaction('done')]));
  expect(chat.now).toMatchObject({ phase: 'idle', announcement: 'Chat compacted' });
});

test.each(['stopped', 'failed'] as const)('a compaction that ends as %s', async (status) => {
  const chat = await openLoaded('7', talk);
  await chat.compact();
  await server.compactChat.answer(ok('3'));
  emit((listener) => listener.onFinished({ status, saved: true }));
  expect(chat.now.announcement).toBe('Reply stopped');
});

test('a reply that compacts by itself is no compaction', async () => {
  const chat = await openLoaded('7', [...talk, sent('5', 'Rice?'), reply('6', '', 'running')]);
  emit((listener) => listener.onToolCall(step('7', 'done', { name: 'compact' })));
  emit((listener) => listener.onText('Fry it.'));
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  expect(chat.now.announcement).toBe('Reply finished');
});

test('a reply of steps alone is no compaction', async () => {
  const chat = await openLoaded('7', [sent('5', 'Tidy up'), reply('6', '', 'running')]);
  emit((listener) => listener.onToolCall(step('7', 'done')));
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  expect(chat.now.announcement).toBe('Reply finished');
});

test('a 202 after the chat was left', async () => {
  const chat = await openLoaded('7', talk);
  await chat.compact();
  chat.goTo('8');
  await server.readChat.answer(ok([sent('8', 'Hello'), reply('9', 'Hi.', 'done')]));
  const { messages } = chat.now;
  await server.compactChat.answer(ok('3'));
  expect(chat.now).toMatchObject({ chatKey: '8', phase: 'idle', announcement: '', sentCount: 0 });
  expect(chat.now.messages).toBe(messages);
  expect(openStreams()).toHaveLength(0);
  expect(chat.onChatListChanged).toHaveBeenCalledTimes(1);

  chat.goTo('7');
  await server.readChat.answer(ok([...talk, compaction('running')]));
  expect(stream().replyId).toBe('3');
  emit((listener) => listener.onToolCall(step('4', 'done', { name: 'compact' })));
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  expect(chat.now.announcement).toBe('Chat compacted');
});

test('coming back finds the act still on its way', async () => {
  const chat = await openLoaded('7', talk);
  await chat.compact();
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  chat.goTo('7');
  expect(chat.now.phase).toBe('sending');
  await chat.compact();
  await server.compactChat.answer(ok('3'));
  expect(stream().replyId).toBe('3');
  expect(server.compactChat.ask).toHaveBeenCalledTimes(1);
});

test('does not follow while another runs', async () => {
  const chat = await openLoaded('7', [sent('1', 'Leeks?'), reply('2', '', 'running')]);
  await chat.followReply('9');
  expect(chat.now.messages).toHaveLength(2);
  expect(stream().replyId).toBe('2');

  chat.goTo('8');
  await chat.followReply('9');
  expect(chat.now).toMatchObject({ state: 'loading', messages: [], phase: 'idle' });
  await server.readChat.answer(ok([]));
  chat.type('Rice?');
  await chat.send();
  await chat.followReply('9');
  expect(chat.now.phase).toBe('sending');
  expect(openStreams()).toHaveLength(0);
});

test('a chat that was left follows no reply', async () => {
  const chat = await openLoaded('7', talk);
  const { followReply } = chat.now;
  chat.goTo('8');
  await press(() => followReply('9'));
  expect(openStreams()).toHaveLength(0);
});

test('a reply is followed in a chat at rest', async () => {
  const chat = await openLoaded('7', talk);
  await chat.followReply('9');
  expect(chat.now.phase).toBe('running');
  expect(stream().replyId).toBe('9');
});

test('a refused clear puts the name back', async () => {
  const chat = await openLoaded('7', talk);
  await chat.clear();
  await server.clearChat.answer(refused(429, 'Too many requests'));
  expect(chat.now).toMatchObject({
    phase: 'idle',
    text: '/clear',
    canSend: true,
    isActUnknown: false,
    notice: { text: 'Not cleared. Too many requests.' },
  });
  expect(createDrafts().read('7')).toEqual({ text: '/clear' });
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
  expect(server.clearChat.ask).toHaveBeenCalledTimes(1);
});

test('refused for the credit', async () => {
  const chat = await openLoaded('7', talk);
  await chat.compact();
  await server.compactChat.answer(refused(402, CREDIT_USED_UP));
  expect(chat.now).toMatchObject({
    phase: 'idle',
    text: '/compact',
    notice: { text: `Not compacted. ${CREDIT_USED_UP}.` },
  });
  expect(chat.onChatListChanged).not.toHaveBeenCalled();
});

test('refused because a reply of another device runs, which is then shown', async () => {
  const chat = await openLoaded('7', talk);
  await chat.compact();
  await server.compactChat.answer(refused(409, 'This chat already has a reply running'));
  await server.readChat.answer(ok([...talk, sent('3', 'Rice?'), reply('4', 'Fry', 'running')]));
  expect(stream().replyId).toBe('4');
  expect(chat.now.notice).toEqual({
    text: 'Not compacted. This chat already has a reply running.',
  });
});

test('typed words stay after a refusal', async () => {
  const chat = await openLoaded('7', talk);
  chat.type('Rice?');
  await chat.clear();
  await server.clearChat.answer(refused(429, 'Too many requests'));
  expect(chat.now).toMatchObject({
    text: 'Rice?',
    notice: { text: 'Not cleared. Too many requests.' },
  });
});

test('words another tab wrote during the act stay', async () => {
  const chat = await openLoaded('7', talk);
  await chat.clear();
  changeElsewhere('7', { text: 'Rice?' });
  await server.clearChat.answer(refused(429, 'Too many requests'));
  expect(chat.now).toMatchObject({
    text: 'Rice?',
    notice: { text: 'Not cleared. Too many requests.' },
  });
  expect(createDrafts().read('7')).toEqual({ text: 'Rice?' });
});

test('words written while the owner was at another chat stay', async () => {
  const chat = await openLoaded('7', talk);
  await chat.clear();
  chat.goTo('8');
  createDrafts().write('7', { text: 'Rice?' });
  await server.clearChat.answer(refused(429, 'Too many requests'));
  expect(createDrafts().read('7')).toEqual({ text: 'Rice?' });
});

test('the login ends at a clear', async () => {
  const chat = await openLoaded('7', talk);
  await chat.clear();
  await server.clearChat.answer(loginEnded);
  expect(chat.onLoginEnded).toHaveBeenCalledTimes(1);
  expect(chat.now).toMatchObject({
    phase: 'idle',
    text: '/clear',
    notice: undefined,
    isActUnknown: false,
  });
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
});

test.each(['a refusal', 'an ended login'])(
  '%s that comes at another chat only puts the name back',
  async (what) => {
    const chat = await openLoaded('7', talk);
    await chat.compact();
    chat.goTo('8');
    await server.readChat.answer(ok([]));
    const failure = what === 'a refusal' ? refused(402, CREDIT_USED_UP) : loginEnded;
    await server.compactChat.answer(failure);
    expect(chat.onLoginEnded).not.toHaveBeenCalled();
    expect(chat.now).toMatchObject({ chatKey: '8', text: '', notice: undefined });
    chat.goTo('7');
    await server.readChat.answer(ok(talk));
    expect(chat.now).toMatchObject({ text: '/compact', notice: undefined });
  },
);

test.each(ACTS)('a chat found gone at its act was deleted: $name', async ({ name }) => {
  const chat = await openLoaded('7', talk);
  await chat[name]();
  await failAct(name, refused(404, 'This chat does not exist'));
  expect(chat.now).toMatchObject({
    state: 'deleted',
    text: '',
    notice: undefined,
    announcement: 'This chat was deleted.',
  });
  expect(localStorage.getItem('gengar.draft.7')).toBeNull();
});

test.each([ok(undefined), noConnection, refused(429, 'Too many requests')])(
  'an act answered after its chat was deleted here changes nothing: %j',
  async (answer) => {
    const chat = await openLoaded('7', talk);
    await chat.clear();
    await chat.dropDeletedChat('7');
    await server.clearChat.answer(answer);
    await wait(60_000);
    expect(chat.now).toMatchObject({ state: 'deleted', text: '', notice: undefined });
    expect(chat.now.isActUnknown).toBe(false);
    expect(localStorage.getItem('gengar.draft.7')).toBeNull();
    expect(server.readChat.ask).toHaveBeenCalledTimes(1);
  },
);

test.each(
  ACTS.flatMap((each) =>
    [refused(502, 'Bad gateway'), refused(200, 'The server answered 200')].map((failure) => ({
      ...each,
      failure,
    })),
  ),
)(
  'a 502 is looked up, not told as refused: $name, $failure',
  async ({ name, unknown, failure }) => {
    const chat = await openWithLostAct(name, failure);
    expect(chat.now).toMatchObject({
      phase: 'idle',
      text: '',
      isActUnknown: true,
      notice: { text: unknown },
    });
    expect(server.readChat.ask).toHaveBeenCalledTimes(2);
    chat.type('Rice?');
    expect(chat.now).toMatchObject({ text: 'Rice?', canSend: false, notice: { text: unknown } });
    await chat.send();
    await chat.clear();
    await chat.compact();
    expect(server.sendMessage.ask).not.toHaveBeenCalled();
    expect(server.clearChat.ask.mock.calls.length + server.compactChat.ask.mock.calls.length).toBe(
      1,
    );

    // Neither a read without an answer nor an ended login decides anything.
    await server.readChat.answer(noConnection);
    await wait(3_000);
    await server.readChat.answer(loginEnded);
    expect(chat.onLoginEnded).toHaveBeenCalledTimes(1);
    await wait(3_000);
    expect(chat.now).toMatchObject({ canSend: false, notice: { text: unknown } });
    await server.readChat.answer(ok(talk));
    expect(chat.now).toMatchObject({ canSend: true, isActUnknown: false });
  },
);

test('a lost clear, the tab hidden and shown', async () => {
  const chat = await openWithLostAct('clear');
  await server.readChat.answer(noConnection);
  await hideAndShowPage();
  expect(chat.now.notice).toEqual({ text: CLEAR_UNKNOWN });
  await server.readChat.answer(ok([...talk, marker]));
  expect(chat.now).toMatchObject({
    announcement: 'Chat cleared',
    notice: undefined,
    isActUnknown: false,
    text: '',
    sentCount: 1,
  });
  expect(chat.onChatListChanged).not.toHaveBeenCalled();
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
  expect(server.clearChat.ask).toHaveBeenCalledTimes(1);
});

test.each(['before the answer was lost', 'after it'])(
  'a lost clear, another chat and back: left %s',
  async (left) => {
    const chat = await openLoaded('7', talk);
    await chat.clear();
    if (left === 'after it') {
      await server.clearChat.answer(noConnection);
      await server.readChat.answer(noConnection);
    }
    chat.goTo('8');
    await server.readChat.answer(ok(talk));
    if (left !== 'after it') await server.clearChat.answer(noConnection);
    expect(chat.now).toMatchObject({ isActUnknown: false, notice: undefined });
    await wait(60_000);
    chat.goTo('7');
    expect(chat.now).toMatchObject({ isActUnknown: true, notice: { text: CLEAR_UNKNOWN } });
    // A chat that does not load is otherwise read only when asked.
    await server.readChat.answer(noConnection);
    expect(chat.now).toMatchObject({ state: 'failed', notice: { text: CLEAR_UNKNOWN } });
    await wait(3_000);
    await server.readChat.answer(ok([...talk, marker]));
    expect(chat.now).toMatchObject({
      state: 'loaded',
      announcement: 'Chat cleared',
      notice: undefined,
      isActUnknown: false,
    });
    expect(server.clearChat.ask).toHaveBeenCalledTimes(1);
  },
);

test('a chat found gone while its act is unknown leaves nothing to look for', async () => {
  const chat = await openWithLostAct('clear');
  await server.readChat.answer(refused(404, 'This chat does not exist'));
  expect(chat.now).toMatchObject({ state: 'deleted', notice: undefined, isActUnknown: false });
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(2);
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  chat.goTo('7');
  expect(chat.now).toMatchObject({ notice: undefined, isActUnknown: false });
});

test('a chat deleted before the later look is not looked at', async () => {
  const chat = await openWithLostAct('clear');
  await server.readChat.answer(ok(talk));
  await chat.dropDeletedChat('7');
  expect(vi.getTimerCount()).toBe(0);
});

test('found cleared under a later message from another device', async () => {
  const chat = await openWithLostAct('clear');
  const later = [sent('4', 'Rice?'), reply('5', 'Fry', 'running')];
  await server.readChat.answer(ok([...talk, marker, ...later]));
  expect(chat.now).toMatchObject({
    phase: 'running',
    announcement: 'Chat cleared',
    notice: undefined,
    text: '',
  });
});

test.each(ACTS)(
  'found after it was told as not done and the chat went on: $name',
  async ({ name, lost }) => {
    const done = name === 'clear' ? marker : compaction('done');
    const chat = await openWithLostAct(name);
    await server.readChat.answer(ok(talk));
    expect(chat.now.notice).toEqual({ text: lost });
    chat.type('Rice?');
    await chat.send();
    // The owner writes the command anew, for the messages that came since.
    await server.sendMessage.answer(ok('5'));
    chat.type(`/${name}`);
    chat.onLostActDone.mockClear();
    chat.onChatListChanged.mockClear();
    const later = [sent('4', 'Rice?'), reply('5', 'Fry it.', 'done')];
    await wait(3_000);
    await server.readChat.answer(ok([...talk, done, ...later]));
    expect(chat.now).toMatchObject({ text: `/${name}`, isActUnknown: false });
    expect(chat.now.announcement).not.toBe('Chat cleared');
    expect(chat.onLostActDone).not.toHaveBeenCalled();
    // A compaction takes the chat out of the archive, which only the list shows.
    expect(chat.onChatListChanged).toHaveBeenCalledTimes(name === 'compact' ? 1 : 0);
  },
);

test('a clear from before the press is not the one looked for', async () => {
  const chat = await openLoaded('7', [marker, ...talk]);
  await chat.clear();
  await server.clearChat.answer(noConnection);
  await server.readChat.answer(ok([marker, ...talk]));
  expect(chat.now.notice).toEqual({ text: CLEAR_LOST });
});

test("another device's reply is not the compaction", async () => {
  const chat = await openWithLostAct('compact');
  await server.readChat.answer(ok([...talk, sent('3', 'Rice?'), reply('4', '', 'running')]));
  expect(stream().replyId).toBe('4');
  expect(chat.now).toMatchObject({ phase: 'running', notice: { text: COMPACT_LOST } });
});

test.each(['here, and answered', 'here, without an answer yet', 'on another device'])(
  'a reply to a command allowed %s is not the compaction',
  async (where) => {
    const chat = await openLoaded('7', chatWith(explained('5')));
    await chat.compact();
    await server.compactChat.answer(noConnection);
    if (where !== 'on another device') await chat.decide('5', 'allow');
    if (where === 'here, and answered') {
      await server.decideCommand.answer(ok('6'));
      // The look for the act gave way to the read after the decision.
      await server.readChat.answer(noConnection);
    }
    const allowed = chatWith(explained('5', 'allowed'));
    await server.readChat.answer(ok([...allowed, reply('6', '', 'running')]));
    expect(chat.now).toMatchObject({
      phase: 'running',
      text: '/compact',
      notice: { text: COMPACT_LOST },
    });
  },
);

test('a command of a later reply, allowed, is not taken for the compaction', async () => {
  const chat = await openWithLostAct('compact');
  const later = (status: ChatMessage['status'], command: Command) => [
    ...talk,
    sent('3', 'Rice?'),
    { ...reply('4', 'I remove it.', status), commands: [command] },
  ];
  await server.readChat.answer(ok(later('running', explained('5'))));
  const notDone = { text: '/compact', notice: { text: COMPACT_LOST } };
  expect(chat.now).toMatchObject({ phase: 'running', ...notDone });

  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  // Before the read of that end has answered.
  await chat.decide('5', 'allow');
  await server.decideCommand.answer(ok('6'));
  const allowed = later('done', explained('5', 'allowed'));
  // The read of the end counts no more, as the one after the decision took its place.
  await server.readChat.answer(noConnection);
  await server.readChat.answer(ok([...allowed, reply('6', '', 'running')]));
  expect(chat.now).toMatchObject({ phase: 'running', ...notDone });
});

test('a compaction is found by its step also when a command was allowed since', async () => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.compact();
  await server.compactChat.answer(noConnection);
  const allowed = chatWith(explained('5', 'used'));
  await server.readChat.answer(ok([...allowed, compaction('done'), reply('6', '', 'running')]));
  expect(chat.now).toMatchObject({ notice: undefined, announcement: 'Chat compacted' });
});

test.each([
  ['/compact', ''],
  ['Rice?', 'Rice?'],
])('told as not compacted, a compaction that ends as done corrects it: %j', async (typed, left) => {
  const chat = await openLoaded('7', chatWith(explained('5')));
  await chat.compact();
  await server.compactChat.answer(noConnection);
  const allowed = [...chatWith(explained('5', 'used')), reply('6', 'Removed.', 'done')];
  await server.readChat.answer(ok([...allowed, compaction('running', '7')]));
  expect(chat.now).toMatchObject({ text: '/compact', notice: { text: COMPACT_LOST } });
  if (typed !== '/compact') chat.type(typed);
  await wait(3_000);
  await server.readChat.answer(ok([...allowed, compaction('running', '7')]));
  emit((listener) => listener.onFinished({ status: 'done', saved: true }));
  await server.readChat.answer(ok([...allowed, compaction('done', '7')]));
  expect(chat.now).toMatchObject({ text: left, notice: undefined, announcement: 'Chat compacted' });
});

test('a lost compaction found running is followed', async () => {
  // No command was allowed since the press, so the reply that runs is the compaction.
  const waiting = chatWith(explained('5', 'used'), explained('6'));
  const chat = await openLoaded('7', waiting);
  await chat.compact();
  await server.compactChat.answer(noConnection);
  await server.readChat.answer(ok([...waiting, compaction('running')]));
  expect(chat.now).toMatchObject({
    phase: 'running',
    announcement: 'Replying',
    notice: undefined,
    isActUnknown: false,
    text: '',
    sentCount: 1,
  });
  expect(stream().replyId).toBe('3');
  expect(chat.onChatListChanged).toHaveBeenCalledTimes(1);
});

test.each([
  ['done', 'Chat compacted'],
  ['failed', 'Reply stopped'],
  ['stopped', 'Reply stopped'],
] as const)('a lost compaction found ended as %s', async (status, announcement) => {
  const chat = await openWithLostAct('compact');
  const later = [sent('5', 'Rice?'), reply('6', 'Fry it.', 'done')];
  await server.readChat.answer(ok([...talk, compaction(status), ...later]));
  expect(chat.now).toMatchObject({ announcement, notice: undefined, text: '', phase: 'idle' });
  expect(chat.onChatListChanged).toHaveBeenCalledTimes(1);
});

test('an ended reply to a command allowed elsewhere is not the compaction', async () => {
  const chat = await openWithLostAct('compact');
  await server.readChat.answer(ok([...talk, reply('3', 'Removed.', 'done')]));
  expect(chat.now.notice).toEqual({ text: COMPACT_LOST });
});

test.each(
  ACTS.flatMap((each) => [
    { ...each, failure: noConnection, text: each.lost },
    { ...each, failure: refused(200, 'The server answered 200'), text: each.lost },
    {
      ...each,
      failure: refused(503, 'The server is shutting down'),
      text: `${each.refused}. The server is shutting down. Press Send to try again.`,
    },
  ]),
)('found not done: $name, $failure', async ({ name, failure, text }) => {
  const chat = await openWithLostAct(name, failure);
  await server.readChat.answer(ok(talk));
  expect(chat.now).toMatchObject({
    phase: 'idle',
    text: `/${name}`,
    canSend: true,
    isActUnknown: false,
    notice: { text },
  });
  await wait(3_000);
  await server.readChat.answer(ok(talk));
  expect(chat.now).toMatchObject({ text: `/${name}`, notice: { text } });
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
  expect(routeOf(name).ask).toHaveBeenCalledTimes(1);
});

test('found not done with other words in the box, which Send would send', async () => {
  const chat = await openWithLostAct('clear', refused(503, 'The server is shutting down'));
  chat.type('Rice?');
  await server.readChat.answer(ok(talk));
  expect(chat.now).toMatchObject({
    text: 'Rice?',
    notice: { text: 'Not cleared. The server is shutting down.' },
  });
});

test('a clear that lands after the first read', async () => {
  const chat = await openWithLostAct('clear');
  await server.readChat.answer(ok(talk));
  expect(chat.now).toMatchObject({ text: '/clear', notice: { text: CLEAR_LOST } });
  // A look meanwhile does not take the place of the later read.
  await wait(1_000);
  await hideAndShowPage();
  await server.readChat.answer(ok(talk));
  await wait(1_999);
  expect(server.readChat.ask).toHaveBeenCalledTimes(3);
  await wait(1);
  await server.readChat.answer(ok([...talk, marker]));
  expect(chat.now).toMatchObject({ text: '', notice: undefined, announcement: 'Chat cleared' });
  await wait(60_000);
  expect(server.readChat.ask).toHaveBeenCalledTimes(4);
});

test('a clear made elsewhere after the last look is not the one looked for', async () => {
  const chat = await openWithLostAct('clear');
  await server.readChat.answer(ok(talk));
  await wait(3_000);
  await server.readChat.answer(ok(talk));
  await hideAndShowPage();
  await server.readChat.answer(ok([...talk, marker]));
  expect(chat.now).toMatchObject({ announcement: '', text: '/clear' });
});

test('a compaction that lands after the first read', async () => {
  const chat = await openWithLostAct('compact');
  await server.readChat.answer(ok(talk));
  await wait(3_000);
  await server.readChat.answer(ok([...talk, compaction('running')]));
  expect(chat.now).toMatchObject({ text: '', notice: undefined, phase: 'running' });
});

test.each([
  ['/clear', ''],
  ['/clear the table', '/clear the table'],
  ['Rice?', 'Rice?'],
])(
  "found done later, the command's name goes from the box and other words stay: %j",
  async (typed, left) => {
    const chat = await openWithLostAct('clear');
    await server.readChat.answer(ok(talk));
    if (typed !== '/clear') chat.type(typed);
    await wait(3_000);
    await server.readChat.answer(ok([...talk, marker]));
    expect(chat.now).toMatchObject({ text: left, notice: undefined });
    expect(createDrafts().read('7')).toEqual({ text: left });
  },
);

test('found done later, what another tab wrote meanwhile stays', async () => {
  const chat = await openWithLostAct('clear');
  await server.readChat.answer(ok(talk));
  createDrafts().write('7', { text: 'Rice?' });
  await wait(3_000);
  await server.readChat.answer(ok([...talk, marker]));
  expect(chat.now).toMatchObject({ text: 'Rice?', notice: undefined });
  expect(createDrafts().read('7')).toEqual({ text: 'Rice?' });
});

test('found done later, the notice of something else stays', async () => {
  const chat = await openWithLostAct('clear');
  await server.readChat.answer(ok(talk));
  chat.type('Rice?');
  await chat.send();
  await server.sendMessage.answer(refused(402, 'The credit is used up'));
  await wait(3_000);
  await server.readChat.answer(ok([...talk, marker]));
  expect(chat.now).toMatchObject({
    text: 'Rice?',
    notice: { text: 'Not sent. The credit is used up. Your message is still here.' },
  });
});

test.each([1_000, 60_000])(
  'found not done, left and back after %d ms, a clear that landed takes the name along',
  async (away) => {
    const chat = await openWithLostAct('clear');
    await server.readChat.answer(ok(talk));
    chat.goTo('8');
    await server.readChat.answer(ok([]));
    await wait(away);
    expect(server.readChat.ask).toHaveBeenCalledTimes(3);
    chat.goTo('7');
    expect(chat.now.text).toBe('/clear');
    await server.readChat.answer(ok([...talk, marker]));
    expect(chat.now).toMatchObject({ text: '', notice: undefined });
    await wait(60_000);
    expect(server.readChat.ask).toHaveBeenCalledTimes(4);
  },
);

test('left before the later read, coming back makes it', async () => {
  const chat = await openWithLostAct('clear');
  await server.readChat.answer(ok(talk));
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  await wait(1_000);
  chat.goTo('7');
  await server.readChat.answer(ok(talk));
  await wait(2_000);
  await server.readChat.answer(ok([...talk, marker]));
  expect(chat.now).toMatchObject({ text: '', announcement: 'Chat cleared' });
});

test('pressed again while the first compaction runs, that one is found', async () => {
  const chat = await openWithLostAct('compact');
  await server.readChat.answer(ok(talk));
  chat.type('');
  await chat.compact();
  expect(server.compactChat.ask).toHaveBeenCalledTimes(2);
  await server.compactChat.answer(refused(409, 'This chat already has a reply running'));
  await server.readChat.answer(ok([...talk, compaction('running')]));
  expect(chat.now).toMatchObject({ phase: 'running', notice: undefined, text: '' });
});

test('a refused compaction is not ended by a clear lost before it', async () => {
  const chat = await openWithLostAct('clear');
  await server.readChat.answer(ok(talk));
  chat.type('');
  await chat.compact();
  await server.compactChat.answer(refused(409, 'This chat has nothing to compact'));
  await server.readChat.answer(ok([...talk, marker]));
  expect(chat.now).toMatchObject({
    text: '/compact',
    notice: { text: 'Not compacted. This chat has nothing to compact.' },
  });
});

// Over a longer time

/** Goes through the steps, and after each one counts what was asked for. */
async function atMostOneRequestForEachPress(
  chat: Chat,
  name: 'clear' | 'compact',
  steps: [string, () => unknown][],
) {
  let presses = 0;
  for (const [what, happen] of steps) {
    if (what === 'press') presses += 1;
    await happen();
    const { length } = routeOf(name).ask.mock.calls;
    expect(length, `at most one request for each press, and none by itself: ${what}`).toBe(presses);
  }
  expect(chat.now.isActUnknown).toBe(false);
}

test('a clear over lost reads and a stay elsewhere', async () => {
  const chat = await openLoaded('7', talk);
  const unknown = () =>
    expect(chat.now).toMatchObject({ isActUnknown: true, notice: { text: CLEAR_UNKNOWN } });
  await atMostOneRequestForEachPress(chat, 'clear', [
    ['press', () => chat.clear()],
    ['answer lost', () => server.clearChat.answer(noConnection)],
    ['first read lost', () => server.readChat.answer(noConnection)],
    ['wait', () => wait(3_000)],
    ['second read lost', () => server.readChat.answer(refused(502, 'Bad gateway'))],
    ['wait', () => wait(3_000)],
    ['third read lost', () => server.readChat.answer(noConnection)],
    ['still unknown', unknown],
    ['leave', () => chat.goTo('8')],
    ['the other chat', () => server.readChat.answer(ok([]))],
    ['a long stay', () => wait(600_000)],
    ['back', () => chat.goTo('7')],
    ['still unknown', unknown],
    ['read', () => server.readChat.answer(ok(talk))],
    [
      'told',
      () => expect(chat.now).toMatchObject({ text: '/clear', notice: { text: CLEAR_LOST } }),
    ],
    ['wait', () => wait(3_000)],
    ['later read', () => server.readChat.answer(ok(talk))],
    ['a long wait', () => wait(600_000)],
    ['press', () => chat.clear()],
    ['answer', () => server.clearChat.answer(ok(undefined))],
    ['read', () => server.readChat.answer(ok([...talk, marker]))],
  ]);
  expect(chat.now).toMatchObject({ announcement: 'Chat cleared', notice: undefined });
});

test.each(['running', 'done'] as const)(
  'a compaction over a lost answer: %s when it is found',
  async (status) => {
    const chat = await openLoaded('7', talk);
    await atMostOneRequestForEachPress(chat, 'compact', [
      ['press', () => chat.compact()],
      ['answer lost', () => server.compactChat.answer(noConnection)],
      ['first read lost', () => server.readChat.answer(noConnection)],
      ['wait', () => wait(3_000)],
      ['second read lost', () => server.readChat.answer(noConnection)],
      ['wait', () => wait(3_000)],
      ['third read lost', () => server.readChat.answer(noConnection)],
      ['leave', () => chat.goTo('8')],
      ['the other chat', () => server.readChat.answer(ok([]))],
      ['a long stay', () => wait(600_000)],
      ['back', () => chat.goTo('7')],
      ['read', () => server.readChat.answer(ok([...talk, compaction(status)]))],
      ['a long wait', () => wait(600_000)],
    ]);
    expect(chat.now).toMatchObject({ notice: undefined, text: '' });
    expect(chat.now.phase).toBe(status === 'running' ? 'running' : 'idle');
  },
);

// Messages with files

function file(id: string, name = `leeks-${id}.png`): SentFile {
  return { id, name, mediaType: 'image/png', sizeBytes: 2_100 };
}

const five = file('5');
const six = file('6');

/** The rows of the box for these files, which are there. */
function rows(...files: SentFile[]) {
  return files.map((each) => ({ key: each.id, name: each.name, state: 'there', file: each }));
}

/** Chat 7 with this message in its box, whose files are there. */
async function openWithDraft(draft: Draft, messages: ChatMessage[] = []) {
  createDrafts().write('7', draft);
  return openLoaded('7', messages);
}

/** The text, the sendId and the files' ids of each request, in the order they were sent. */
function messagesAsked() {
  return server.sendMessage.ask.mock.calls.map(([, text, sendId, , files]) => {
    const ids = (files as SentFile[]).map(({ id }) => id);
    return [text, sendId, ids];
  });
}

test('a message goes with its files', async () => {
  const chat = await openWithDraft({ text: 'Leeks?', files: [six, five] });
  expect(chat.now).toMatchObject({ canSend: true, files: rows(six, five) });
  await chat.send();
  expect(server.sendMessage.ask).toHaveBeenCalledExactlyOnceWith('7', 'Leeks?', 'send-1', SONNET, [
    expect.objectContaining({ id: '6', name: 'leeks-6.png' }),
    expect.objectContaining({ id: '5', name: 'leeks-5.png' }),
  ]);
  // The box is empty, and what may not have arrived is still kept.
  expect(chat.now).toMatchObject({ phase: 'sending', text: '', files: [] });
  const kept = { text: 'Leeks?', files: [six, five], sendId: 'send-1', choice: SONNET };
  expect(createDrafts().read('7')).toEqual(kept);

  await server.sendMessage.answer(ok('2'));
  expect(chat.now).toMatchObject({ phase: 'running', text: '', files: [] });
  expect(storedDraft('7')).toBeNull();
});

test.each(['', ' \n '])('files alone go with an empty text: "%s"', async (text) => {
  const chat = await openWithDraft({ text, files: [five] });
  expect(chat.now.canSend).toBe(true);
  await chat.send(OPUS);
  expect(messagesAsked()).toEqual([['', 'send-1', ['5']]]);
  expect(shown(chat)).toEqual(['', '']);
  expect(chat.now).toMatchObject({ files: [], retryChoice: undefined });
  await server.sendMessage.answer(noConnection);
  expect(chat.now).toMatchObject({ text, files: rows(five), retryChoice: OPUS });

  // The blanks change nothing of what goes.
  chat.type('  ');
  await chat.send();
  expect(messagesAsked()[1]).toEqual(['', 'send-1', ['5']]);
  await server.sendMessage.answer(ok('2'));
});

test('blanks without a file are not sent', async () => {
  const chat = await openWithDraft({ text: '  ' });
  expect(chat.now.canSend).toBe(false);
  await chat.send();
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
});

test('six files are not sent', async () => {
  const files = ['1', '2', '3', '4', '5', '6'].map((id) => file(id));
  const chat = await openWithDraft({ text: 'Leeks?', files });
  expect(chat.now.canSend).toBe(false);
  await chat.send();
  expect(server.sendMessage.ask).not.toHaveBeenCalled();

  changeElsewhere('7', { text: 'Leeks?', files: files.slice(1) });
  expect(chat.now.canSend).toBe(true);
});

test('a sent message shows its files by id', async () => {
  // The last two are the same as numbers of JavaScript.
  const inOrder = ['9', '10', '900000000000000001', '900000000000000002'].map((id) => file(id));
  const chat = await openWithDraft({ text: 'Leeks?', files: inOrder.toReversed() });
  await chat.send();
  expect(chat.now.messages[0]).toMatchObject({ role: 'user', files: inOrder });
  expect(chat.now.messages[1]?.files).toEqual([]);

  await server.sendMessage.answer(ok('2'));
  expect(chat.now.messages[0]?.files).toEqual(inOrder);
  await chat.readAgain();
  const stored = { ...sent('1', 'Leeks?', 'send-1'), files: inOrder };
  await server.readChat.answer(ok([stored, reply('2', 'Soup.', 'done')]));
  expect(chat.now.messages[0]).toMatchObject({ id: '1', files: inOrder });
});

test('a message that was not sent brings its files back', async () => {
  const chat = await openWithDraft({ text: 'Leeks?', files: [six, five] });
  await chat.send();
  await server.sendMessage.answer(refused(400, 'Refused'));
  expect(chat.now).toMatchObject({ messages: [], text: 'Leeks?', files: rows(six, five) });
  expect(chat.now).toMatchObject({ canSend: true, phase: 'idle' });
  expect(chat.now.takenBack[0]?.files).toEqual([five, six]);
  const kept = { text: 'Leeks?', files: [six, five], sendId: 'send-1' };
  expect(createDrafts().read('7')).toEqual(kept);
});

test('a second try carries the same ids', async () => {
  const chat = await openWithDraft({ text: 'Leeks?', files: [six, five] });
  await chat.send();
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(ok([]));
  await chat.send();
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(ok([]));
  chat.unmount();
  const reopened = await openLoaded('7');
  await reopened.send();
  const message = ['Leeks?', 'send-1', ['6', '5']];
  expect(messagesAsked()).toEqual([message, message, message]);
  await server.sendMessage.answer(ok('2'));
});

test('typing keeps the files', async () => {
  const chat = await openWithDraft({ text: 'Leeks?', files: [five] });
  await chat.send();
  await server.sendMessage.answer(noConnection);
  chat.type('Rice?');
  expect(chat.now).toMatchObject({ text: 'Rice?', files: rows(five) });
  expect(createDrafts().read('7')).toEqual({ text: 'Rice?', files: [five] });
  await chat.send();
  await server.sendMessage.answer(noConnection);
  chat.type('');
  expect(createDrafts().read('7')).toEqual({ text: '', files: [five] });

  chat.type('Leeks?');
  await chat.send();
  expect(messagesAsked()).toEqual([
    ['Leeks?', 'send-1', ['5']],
    ['Rice?', 'send-2', ['5']],
    ['Leeks?', 'send-1', ['5']],
  ]);
  await server.sendMessage.answer(ok('2'));
});

test('the same words with another file are a new message', async () => {
  const chat = await openWithDraft({ text: 'Leeks?', files: [five] });
  await chat.send();
  await server.sendMessage.answer(noConnection);
  changeElsewhere('7', { text: 'Leeks?', files: [six] });
  expect(chat.now).toMatchObject({ files: rows(six), notice: undefined });
  // The same words were tried with other files, so each send reads the chat first.
  async function sendAfterRead() {
    await server.readChat.answer(ok([]));
    await chat.send();
    await server.readChat.answer(ok([]));
  }
  await sendAfterRead();
  await server.sendMessage.answer(noConnection);
  changeElsewhere('7', { text: 'Leeks?' });
  await sendAfterRead();
  await server.sendMessage.answer(noConnection);
  changeElsewhere('7', { text: 'Leeks?', files: [five] });
  await sendAfterRead();
  expect(messagesAsked()).toEqual([
    ['Leeks?', 'send-1', ['5']],
    ['Leeks?', 'send-2', ['6']],
    ['Leeks?', 'send-3', []],
    ['Leeks?', 'send-1', ['5']],
  ]);
  await server.sendMessage.answer(ok('2'));
});

test('a file changed in another tab without a word is not sent before it is shown', async () => {
  const chat = await openWithDraft({ text: 'Leeks?', files: [five] });
  createDrafts().write('7', { text: 'Leeks?', files: [six] });
  await chat.send();
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
  expect(chat.now.files).toMatchObject(rows(six));
});

test('files of its own are sent although another tab keeps others for the same words', async () => {
  const chat = await openWithDraft({ text: 'Leeks?', files: [five] });
  const [oldValue, newValue] = [[], [six]].map((files) =>
    JSON.stringify({ text: 'Leeks?', files }),
  );
  createDrafts().write('7', { text: 'Leeks?', files: [six] });
  act(() => {
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'gengar.draft.7', oldValue, newValue }),
    );
  });
  expect(chat.now.files).toMatchObject(rows(five));
  await chat.send();
  expect(messagesAsked()).toEqual([['Leeks?', 'send-1', ['5']]]);
  await server.sendMessage.answer(ok('2'));
});

test('files alone that another tab changed during a send are kept with the message', async () => {
  const chat = await openWithDraft({ text: '', files: [five] });
  await chat.send();
  createDrafts().write('7', { text: '', files: [six] });
  await server.sendMessage.answer(refused(503, 'The server is shutting down'));
  // File 5 stood in this box first.
  expect(chat.now.files).toMatchObject(rows(five, six));
  expect(createDrafts().read('7').parts).toEqual([
    { text: '', files: [six] },
    { text: '', files: [five], sendId: 'send-1', choice: SONNET },
  ]);
});

test('files alone of another tab are taken over after an accepted message', async () => {
  const chat = await openWithDraft({ text: '', files: [five] });
  await chat.send();
  changeElsewhere('7', { text: '', files: [six] });
  await server.sendMessage.answer(ok('2'));
  expect(chat.now).toMatchObject({ phase: 'running', files: rows(six) });
});

test('the first message goes with its files and takes them out of the new chat', async () => {
  createDrafts().write('new', { text: '', files: [five] });
  const chat = openChat();
  await chat.send();
  await server.createChat.answer(ok('9'));
  expect(createDrafts().read('new')).toMatchObject({ files: [five], chatId: '9' });
  const tried = { text: '', sendId: 'send-1', choice: SONNET, files: [five] };
  expect(createDrafts().textsTriedIn('9')).toEqual([tried]);
  await server.sendMessage.answer(ok('2'));
  expect(storedDraft('new')).toBeNull();
  expect(storedDraft('9')).toBeNull();
  expect(chat.now).toMatchObject({ state: 'loaded', files: [] });
});

test('a first message refused keeps its files as the same message on a page made anew', async () => {
  createDrafts().write('new', { text: 'Leeks?', files: [five] });
  const chat = openChat();
  await chat.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(refused(402, 'The credit is used up'));
  chat.type('Rice?');
  chat.unmount();
  const reopened = openChat();
  reopened.type('Leeks?');
  await reopened.send(OPUS);
  expect(messagesAsked()[1]).toEqual(['Leeks?', 'send-1', ['5']]);
  expect(server.sendMessage.ask.mock.lastCall?.[3]).toEqual(OPUS);
  await server.sendMessage.answer(ok('2'));
});

test.each(['none', 'files alone', 'words and files'])(
  'files alone wait in the chat that a lost first message made, beside what it keeps: %s',
  async (keeps) => {
    createDrafts().write('new', { text: '', files: [five], chatId: '9' });
    if (keeps === 'files alone') createDrafts().write('9', { text: '', files: [six] });
    if (keeps === 'words and files') createDrafts().write('9', { text: 'Pie?', files: [six] });
    const chat = openChat();
    await server.readChat.answer(ok(lostMessage));
    const files = keeps === 'none' ? [five] : [six, five];
    const text = keeps === 'words and files' ? 'Pie?' : '';
    expect(chat.now).toMatchObject({ state: 'loaded', text });
    // File 5 stood in this box first.
    expect(chat.now.files).toMatchObject(keeps === 'none' ? rows(five) : rows(five, six));
    expect(createDrafts().read('9')).toMatchObject({ text, files });
    expect(storedDraft('new')).toBeNull();
  },
);

test.each(['Leeks?', ''])('a made chat that is gone leaves words and files: "%s"', async (text) => {
  createDrafts().write('new', { text, files: [five] });
  const chat = openChat();
  await chat.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(gone);
  expect(chat.now).toMatchObject({ state: 'new', text, files: rows(five), canSend: true });
  expect(createDrafts().read('new')).toEqual({ text, files: [five] });

  // In a new chat it is a new message.
  await chat.send();
  await server.createChat.answer(ok('10'));
  expect(messagesAsked()[1]).toEqual([text, 'send-2', ['5']]);
  await server.sendMessage.answer(ok('2'));
});

test.each(ACTS)('a command leaves the files in the draft: $name', async ({ name }) => {
  const chat = await openWithDraft({ text: '', files: [five] }, talk);
  await chat[name]();
  await failAct(name, noConnection);
  await server.readChat.answer(ok(talk));
  expect(chat.now).toMatchObject({ text: `/${name}`, files: rows(five) });
  expect(createDrafts().read('7')).toEqual({ text: `/${name}`, files: [five] });

  await chat.readAgain();
  const done = name === 'clear' ? marker : compaction('done');
  await server.readChat.answer(ok([...talk, done]));
  expect(chat.now).toMatchObject({ text: '', files: rows(five) });
  expect(createDrafts().read('7')).toEqual({ text: '', files: [five] });
});

test('a command put over files that were tried leaves them the same message', async () => {
  const chat = await openWithDraft({ text: '', files: [five], sendId: 'send-0' }, talk);
  await chat.clear();
  await failAct('clear', noConnection);
  await server.readChat.answer(ok(talk));
  expect(createDrafts().read('7')).toEqual({ text: '/clear', files: [five] });
  await chat.readAgain();
  await server.readChat.answer(ok([...talk, marker]));
  expect(createDrafts().read('7')).toEqual({ text: '', files: [five], sendId: 'send-0' });
});

test('a file that another tab adds beside a command stays when the command goes', async () => {
  const chat = await openWithDraft({ text: '', files: [five] }, talk);
  await chat.clear();
  await failAct('clear', noConnection);
  await server.readChat.answer(ok(talk));
  createDrafts().write('7', { text: '/clear', files: [five, six] });
  await chat.readAgain();
  await server.readChat.answer(ok([...talk, marker]));
  expect(chat.now).toMatchObject({ text: '', files: rows(five, six) });
});

test('a command stays out of the box when another tab has put a file there', async () => {
  const chat = await openLoaded('7', talk);
  await chat.clear();
  createDrafts().write('7', { text: '', files: [five] });
  await failAct('clear', refused(409, 'This chat already has a reply running'));
  expect(createDrafts().read('7')).toEqual({ text: '', files: [five] });
});

test('files alone refused with a 409 say why', async () => {
  const chat = await openWithDraft({ text: '', files: [five] });
  await chat.send();
  await server.sendMessage.answer(refused(409, 'The PDF files are too large'));
  await server.readChat.answer(ok([]));
  expect(chat.now).toMatchObject({ phase: 'idle', files: rows(five), messages: [] });
  expect(chat.now.notice?.text).toBe(
    'Not sent. The PDF files are too large. Your message is still here.',
  );
});

test('a notice stays with the files that are left when a part had arrived', async () => {
  const parts = [
    { text: 'Rice?', sendId: 'send-0' },
    { text: '', files: [five] },
  ];
  const chat = await openWithDraft({ text: 'Rice?', files: [five], parts });
  await chat.send();
  await server.readChat.answer(noConnection);
  expect(chat.now.notice?.text).toBe(NO_CONNECTION_NOTICE);
  await server.readChat.answer(ok([sent('1', 'Rice?', 'send-0'), reply('2', 'Hot.', 'done')]));
  expect(chat.now).toMatchObject({ text: '', files: rows(five) });
  expect(chat.now.notice?.text).toBe(NO_CONNECTION_NOTICE);
});

test('a chat that is gone takes files alone with it and says so', async () => {
  const chat = await openWithDraft({ text: '', files: [five] });
  await chat.readAgain();
  await server.readChat.answer(gone);
  expect(chat.now).toMatchObject({ state: 'deleted', isTextGone: true, files: [] });
  expect(storedDraft('7')).toBeNull();
});

test('files alone emptied in another tab are missed when the chat is gone', async () => {
  const chat = await openWithDraft({ text: '', files: [five] });
  changeElsewhere('7', { text: '' });
  expect(chat.now.files).toEqual([]);
  await server.readChat.answer(gone);
  expect(chat.now).toMatchObject({ state: 'deleted', isTextGone: true });
});

test('files stand in the box while an act is on its way', async () => {
  const chat = await openWithDraft({ text: 'Rice?', files: [five] }, talk);
  await chat.clear();
  expect(chat.now).toMatchObject({ phase: 'sending', text: 'Rice?', files: rows(five) });
  await server.clearChat.answer(ok(undefined));
  expect(chat.now).toMatchObject({ phase: 'idle', files: rows(five) });
});

test.each(['before its chat is made', 'after its chat was made'])(
  'an accepted first message leaves files alone that another tab chose: %s',
  async (when) => {
    createDrafts().write('new', { text: '', files: [five] });
    const chat = openChat();
    await chat.send();
    const other = { text: '', files: [six] };
    if (when === 'before its chat is made') createDrafts().write('new', other);
    await server.createChat.answer(ok('9'));
    if (when === 'after its chat was made') createDrafts().write('new', other);
    await server.sendMessage.answer(ok('2'));
    expect(chat.now).toMatchObject({ state: 'loaded', files: [] });
    expect(createDrafts().read('new')).toEqual(other);
  },
);

test('a first message refused in another tab keeps its files with the choice of the try here', async () => {
  createDrafts().write('new', { text: 'Leeks?', files: [five] });
  const chat = openChat();
  await chat.send();
  await server.createChat.answer(ok('9'));
  const refusedThere = { text: 'Leeks?', sendId: 'send-1', files: [five] };
  createDrafts().write('new', { ...refusedThere, chatId: '9' });
  createDrafts().keepMadeChat('9', refusedThere);
  await server.sendMessage.answer(noConnection);
  expect(createDrafts().textsTriedIn('9')).toEqual([{ ...refusedThere, choice: SONNET }]);
});

test('a first message put back below the same words without its file keeps file and chat', async () => {
  createDrafts().write('new', { text: 'Leeks?', files: [five] });
  const chat = openChat();
  await chat.send();
  await server.createChat.answer(ok('9'));
  const parts = [{ text: 'Rice?' }, { text: 'Leeks?' }];
  createDrafts().write('new', { text: 'Rice?\nLeeks?', parts });
  await server.sendMessage.answer(noConnection);
  expect(chat.now).toMatchObject({ text: 'Rice?\nLeeks?', files: rows(five) });
  expect(createDrafts().read('new')).toMatchObject({ files: [five], chatId: '9' });
});

/** What a look finds once the message of the first try has arrived with file 5. */
const arrivedWithFive = [
  { ...sent('3', 'Leeks?', 'send-1'), files: [five] },
  reply('4', 'Soup.', 'done'),
];

test('a command put over a file whose message arrived stands alone', async () => {
  const chat = await openWithDraft({ text: '', files: [five] }, talk);
  await chat.send();
  await server.sendMessage.answer(noConnection);
  await chat.clear();
  await server.clearChat.answer(refused(409, 'This chat already has a reply running'));
  expect(chat.now).toMatchObject({ text: '/clear', files: rows(five) });
  await server.readChat.answer(ok(talk));
  await server.readChat.answer(ok([...talk, ...arrivedWithFive]));
  expect(chat.now).toMatchObject({ text: '/clear', files: [] });
  expect(createDrafts().read('7')).toEqual({ text: '/clear' });
});

test('words changed after a try stay without the file once the message arrived', async () => {
  const chat = await openWithDraft({ text: 'Leeks?', files: [five, six, file('7')] });
  await chat.send();
  await server.sendMessage.answer(noConnection);
  chat.type('Rice?');
  // Another device sent file 7.
  const other = [{ ...sent('5', 'Pie?', 'other'), files: [file('7')] }, reply('6', 'No.', 'done')];
  await server.readChat.answer(ok([...arrivedWithFive, ...other]));
  expect(chat.now).toMatchObject({ text: 'Rice?', files: rows(six), canSend: true });
  expect(createDrafts().read('7')).toEqual({ text: 'Rice?', files: [six] });
  await chat.send();
  expect(messagesAsked()[1]).toEqual(['Rice?', 'send-2', ['6']]);
  await server.sendMessage.answer(ok('8'));
});

test('no notice is left when the file that arrived was all there was in the box', async () => {
  const chat = await openWithDraft({ text: 'Leeks?', files: [five] });
  await chat.send();
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(noConnection);
  chat.type('');
  await chat.send();
  await server.sendMessage.answer(noConnection);
  expect(chat.now).toMatchObject({ files: rows(five), notice: { text: NO_CONNECTION_NOTICE } });
  await server.readChat.answer(ok(arrivedWithFive));
  expect(chat.now).toMatchObject({ text: '', files: [], notice: undefined });
  expect(storedDraft('7')).toBeNull();
});

test.each(['tried', undefined])(
  'a part loses the file that arrived in another message, and other parts stay: %s',
  async (sendId) => {
    const rice = { text: 'Rice?', files: [six], sendId: 'send-0', choice: OPUS };
    const parts = [rice, { text: 'Pie?', files: [five], sendId }];
    const chat = await openWithDraft(
      { text: 'Rice?\nPie?', files: [six, five], parts },
      arrivedWithFive,
    );
    expect(chat.now).toMatchObject({ text: 'Rice?\nPie?', files: rows(six) });
    expect(createDrafts().read('7')).toEqual({
      text: 'Rice?\nPie?',
      files: [six],
      parts: [rice, { text: 'Pie?' }],
    });
    // None of the box's messages arrived.
    expect(chat.onChatListChanged).not.toHaveBeenCalled();
  },
);

test('the chat a first message made takes the file that arrived out of both drafts', async () => {
  createDrafts().write('new', { text: 'Rice?', files: [five], chatId: '9' });
  createDrafts().write('9', { text: 'Pie?', files: [five, six] });
  const chat = openChat();
  await server.readChat.answer(ok(arrivedWithFive));
  expect(chat.now).toMatchObject({ state: 'loaded', text: 'Pie?\nRice?', files: rows(six) });
  expect(createDrafts().read('9')).toMatchObject({ text: 'Pie?\nRice?', files: [six] });
  expect(storedDraft('new')).toBeNull();
});

test('a look that finds no file of the box writes nothing', async () => {
  createDrafts().write('7', { text: 'Rice?', files: [six], sendId: 'send-0' });
  const chat = openChat('7');
  const written = vi.spyOn(Storage.prototype, 'setItem');
  await server.readChat.answer(ok(arrivedWithFive));
  expect(chat.now).toMatchObject({ text: 'Rice?', files: rows(six) });
  expect(written).not.toHaveBeenCalled();
  expect(createDrafts().read('7').sendId).toBe('send-0');
});

test('a look answered during a send leaves the message on its way its file', async () => {
  const chat = await openWithDraft({ text: 'Leeks?', files: [five] });
  await chat.send();
  await server.sendMessage.answer(noConnection);
  chat.type('Rice?');
  await chat.send();
  await server.readChat.answer(ok(arrivedWithFive));
  expect(chat.now).toMatchObject({ phase: 'sending', messages: [{ files: [five] }, {}] });
  const onItsWay = { text: 'Rice?', files: [five], sendId: 'send-2', choice: SONNET };
  expect(createDrafts().read('7')).toEqual(onItsWay);

  // Refused for the file, which the chat now shows, the words come back alone.
  await server.sendMessage.answer(refused(409, 'A file of this message is gone'));
  await server.readChat.answer(ok(arrivedWithFive));
  expect(chat.now).toMatchObject({ text: 'Rice?', files: [], canSend: true });
  expect(chat.now.notice?.text).toMatch(/^Not sent. A file of this message is gone/);
});

test('a notice stays with a text that waited in the chat of the file that arrived', async () => {
  createDrafts().write('new', { text: '', files: [five], chatId: '9' });
  createDrafts().write('9', { text: 'Pie?' });
  const chat = openChat();
  await chat.send();
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(noConnection);
  const other = [{ ...sent('3', 'Leeks?', 'other'), files: [five] }, reply('4', 'Soup.', 'done')];
  await wait(3_000);
  await server.readChat.answer(ok(other));
  expect(chat.now).toMatchObject({ text: 'Pie?', notice: { text: NO_CONNECTION_NOTICE } });
});

test('what was said of an act stays when an empty new chat opens as its made chat', async () => {
  createDrafts().write('new', { text: '', chatId: '9' });
  const chat = openChat();
  await chat.clear();
  const notice = { text: 'Not cleared. This chat has nothing to clear.' };
  expect(chat.now.notice).toEqual(notice);
  await server.readChat.answer(ok(lostMessage));
  expect(chat.now).toMatchObject({ state: 'loaded', text: '', notice });
});

test('words that a file leaves behind go as the message they were tried as', async () => {
  const chat = await openLoaded('7');
  chat.type('Leeks?');
  await chat.send(OPUS);
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(ok([]));
  changeElsewhere('7', { text: 'Rice?', files: [five] });
  await chat.send();
  await server.sendMessage.answer(noConnection);
  chat.type('Leeks?');
  const rice = { ...sent('1', 'Rice?', 'send-2'), files: [five] };
  await server.readChat.answer(ok([rice, reply('2', 'Hot.', 'done')]));
  expect(chat.now).toMatchObject({ text: 'Leeks?', files: [], retryChoice: OPUS });
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?', sendId: 'send-1', choice: OPUS });
  await chat.send();
  expect(messagesAsked()).toEqual([
    ['Leeks?', 'send-1', []],
    ['Rice?', 'send-2', ['5']],
    ['Leeks?', 'send-1', []],
  ]);
  await server.sendMessage.answer(ok('4'));
});

test('a look keeps the sendId another tab gave the words that a file leaves behind', async () => {
  const chat = await openWithDraft({ text: 'Leeks?', sendId: 'send-0' });
  await chat.readAgain();
  const leeks = { text: 'Leeks?', sendId: 'other', choice: OPUS };
  const parts = [leeks, { text: '', files: [five] }];
  createDrafts().write('7', { text: 'Leeks?', files: [five], parts });
  await server.readChat.answer(ok(arrivedWithFive));
  expect(createDrafts().read('7')).toEqual(leeks);
});

test('a look leaves the draft of another tab alone that holds no file that arrived', async () => {
  const chat = await openWithDraft({ text: 'Leeks?', sendId: 'send-0' });
  await chat.readAgain();
  createDrafts().write('7', { text: 'Leeks?' });
  await server.readChat.answer(ok(arrivedWithFive));
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?' });
});

// Saves of memories

function rememberStep(id: string, status: string): ToolCall {
  return { ...step(id, status), name: 'mcp__memory__remember' };
}

/** From now on each read of the saves waits until the test answers it. */
function holdSaves() {
  const route = fakeRoute<MemorySave[]>();
  server.readMemorySaves.mockReset();
  server.readMemorySaves.mockImplementation(route.ask);
  return route;
}

function shownSaves(chat: ReturnType<typeof openChat>) {
  return chat.now.memories.saves.map(({ id, state }) => `${id} ${state}`);
}

function awaitedSteps(chat: ReturnType<typeof openChat>) {
  return [...chat.now.memories.unreadStepIds];
}

/** A loaded chat whose reply runs with these steps, and whose reads of the saves then wait. */
async function openRemembering(...toolCalls: ToolCall[]) {
  const chat = await openLoaded('7', [{ ...reply('2', 'Yes.', 'running'), toolCalls }]);
  return { chat, saves: holdSaves() };
}

test('a chat shows once both its messages and its saves are there', async () => {
  const saves = holdSaves();
  const chat = openChat('7');
  expect(saves.ask).toHaveBeenCalledExactlyOnceWith('7');
  await server.readChat.answer(ok([reply('2', 'Yes.', 'done')]));
  expect(chat.now).toMatchObject({ state: 'loading', messages: [] });
  await saves.answer(ok([save('31')]));
  expect(chat.now.state).toBe('loaded');
  expect(shown(chat)).toEqual(['Yes.']);
  expect(shownSaves(chat)).toEqual(['31 current']);
});

test('a chat whose saves did not load shows without them, and the next look reads them', async () => {
  server.readMemorySaves.mockResolvedValueOnce(noConnection);
  const toolCalls = [rememberStep('4', 'done')];
  const chat = await openLoaded('7', [{ ...reply('2', 'Yes.', 'done'), toolCalls }]);
  expect(chat.now).toMatchObject({ state: 'loaded', notice: undefined });
  expect(shownSaves(chat)).toEqual([]);
  expect(awaitedSteps(chat)).toEqual([]);

  server.readMemorySaves.mockResolvedValueOnce(ok([save('31')]));
  await hideAndShowPage();
  expect(shownSaves(chat)).toEqual(['31 current']);
  expect(server.readMemorySaves).toHaveBeenCalledTimes(2);
  await server.readChat.answer(ok([{ ...reply('2', 'Yes.', 'done'), toolCalls }]));
});

test('saves that take long keep a chat back for 1 second, and a second try brings them', async () => {
  const saves = holdSaves();
  const chat = openChat('7');
  // The opening has a read of its own.
  await press(() => window.dispatchEvent(new Event('focus')));
  const old = { ...reply('1', 'No.', 'done'), toolCalls: [rememberStep('3', 'done')] };
  const last = { ...reply('2', 'Yes.', 'done'), toolCalls: [rememberStep('4', 'done')] };
  await wait(5_000);
  await server.readChat.answer(ok([old, last]));
  await wait(999);
  expect(chat.now.state).toBe('loading');
  await wait(1);
  expect(shown(chat)).toEqual(['No.', 'Yes.']);
  expect(awaitedSteps(chat)).toEqual(['3', '4']);
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);

  // They have their step lines until the second try.
  await saves.answer(noConnection);
  expect(awaitedSteps(chat)).toEqual([]);
  expect(saves.ask).toHaveBeenCalledTimes(1);
  await wait(3_000);
  await saves.answer(ok([save('31')]));
  expect(shownSaves(chat)).toEqual(['31 current']);
});

test('a look during the wait for the saves reads the chat anew once it shows', async () => {
  holdSaves();
  const chat = openChat('7');
  await server.readChat.answer(ok([reply('2', 'Yes.', 'done')]));
  await wait(600);
  // It neither drops the messages nor starts the wait anew.
  await hideAndShowPage();
  await wait(399);
  expect(chat.now.state).toBe('loading');
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);
  await wait(1);
  expect(shown(chat)).toEqual(['Yes.']);
  await server.readChat.answer(ok([reply('2', 'Yes.', 'done'), reply('4', 'No.', 'done')]));
  expect(shown(chat)).toEqual(['Yes.', 'No.']);
  expect(server.readChat.waiting).toHaveLength(0);
});

test('an opening that fails says so without its saves', async () => {
  holdSaves();
  const chat = openChat('7');
  await server.readChat.answer(noConnection);
  expect(chat.now.state).toBe('failed');
});

test('a loaded chat shows new messages without waiting for its saves', async () => {
  const chat = await openLoaded('7', [reply('2', 'Yes.', 'done')]);
  holdSaves();
  await chat.readAgain();
  await server.readChat.answer(ok([reply('2', 'Yes.', 'done'), reply('4', 'No.', 'done')]));
  expect(shown(chat)).toEqual(['Yes.', 'No.']);
});

test('the focus of the window reads the saves alone, and once with a tab shown again', async () => {
  const chat = await openLoaded('7', [reply('2', 'Yes.', 'done')]);
  const focusWindow = () => press(() => window.dispatchEvent(new Event('focus')));
  server.readMemorySaves.mockResolvedValue(ok([save('31', { state: 'undone' })]));
  await focusWindow();
  expect(shownSaves(chat)).toEqual(['31 undone']);
  expect(server.readMemorySaves).toHaveBeenCalledTimes(2);
  expect(server.readChat.ask).toHaveBeenCalledTimes(1);

  await hideAndShowPage();
  await focusWindow();
  expect(server.readMemorySaves).toHaveBeenCalledTimes(3);
  await wait(1_000);
  await focusWindow();
  expect(server.readMemorySaves).toHaveBeenCalledTimes(4);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await focusWindow();
  visibility.mockRestore();
  chat.unmount();
  await focusWindow();
  expect(server.readMemorySaves).toHaveBeenCalledTimes(4);
});

test('each remember step that ends asks for the saves, answers in reverse order', async () => {
  const { chat, saves } = await openRemembering(rememberStep('4', 'running'));
  emit((listener) => listener.onToolCall(step('9', 'done')));
  emit((listener) => listener.onToolCall(rememberStep('5', 'running')));
  expect(saves.ask).not.toHaveBeenCalled();
  emit((listener) => listener.onToolCall(rememberStep('4', 'done')));
  emit((listener) => listener.onToolCall(rememberStep('5', 'failed')));
  expect(saves.ask.mock.calls).toEqual([['7'], ['7']]);
  expect(awaitedSteps(chat)).toEqual(['4', '5']);

  const [answerFirst, answerSecond] = saves.waiting.splice(0);
  await act(async () => answerSecond?.(ok([save('31'), save('32', { toolCallId: '5' })])));
  expect(shownSaves(chat)).toEqual(['31 current', '32 current']);
  expect(awaitedSteps(chat)).toEqual([]);
  await act(async () => answerFirst?.(ok([save('31')])));
  expect(shownSaves(chat)).toEqual(['31 current', '32 current']);
});

test('the saves are read with the read after the end, and a step cut off waits for them', async () => {
  const { chat, saves } = await openRemembering(rememberStep('4', 'running'));
  emit((listener) => listener.onFinished({ status: 'failed', saved: true }));
  expect(chat.now.messages[0]?.toolCalls[0]?.status).toBe('interrupted');
  expect(awaitedSteps(chat)).toEqual(['4']);
  expect(saves.ask).toHaveBeenCalledTimes(1);
  expect(server.readChat.waiting).toHaveLength(1);
  await saves.answer(ok([save('31')]));
  expect(shownSaves(chat)).toEqual(['31 current']);
  expect(awaitedSteps(chat)).toEqual([]);
  await server.readChat.answer(noConnection);
  expect(shownSaves(chat)).toEqual(['31 current']);
});

test('after a stop elsewhere the saves are read at once, before the chat is', async () => {
  const { chat, saves } = await openRemembering(rememberStep('4', 'running'));
  emit((listener) => listener.onFinished({ status: 'stopped', saved: true }));
  expect(server.readChat.waiting).toHaveLength(0);
  await saves.answer(ok([save('31')]));
  expect(shownSaves(chat)).toEqual(['31 current']);
  // A look before the read of the chat asks for the saves alone.
  await hideAndShowPage();
  expect(saves.ask).toHaveBeenCalledTimes(2);
  expect(server.readChat.waiting).toHaveLength(0);
});

test('a reply that ends a second time leaves no step waiting', async () => {
  const { chat, saves } = await openRemembering();
  emit((listener) => listener.onFinished({ status: 'failed', saved: false }));
  await saves.answer(ok([]));
  const toolCalls = [rememberStep('4', 'running')];
  await server.readChat.answer(ok([{ ...reply('2', 'Yes.', 'running'), toolCalls }]));
  emit((listener) => listener.onFinished({ status: 'failed', saved: true }));
  expect(awaitedSteps(chat)).toEqual(['4']);
  await saves.answer(ok([save('31')]));
  expect(shownSaves(chat)).toEqual(['31 current']);
  expect(awaitedSteps(chat)).toEqual([]);
});

test('a step that a read of the chat shows as ended waits for a read of its own', async () => {
  const { chat, saves } = await openRemembering(rememberStep('4', 'running'));
  await chat.readAgain();
  // Sent with the read of the chat, so it may tell of the time before the save.
  await saves.answer(ok([]));
  const toolCalls = [rememberStep('4', 'done')];
  await server.readChat.answer(ok([{ ...reply('2', 'Yes.', 'done'), toolCalls }]));
  expect(awaitedSteps(chat)).toEqual(['4']);
  await saves.answer(ok([save('31')]));
  expect(shownSaves(chat)).toEqual(['31 current']);
  expect(saves.ask).toHaveBeenCalledTimes(2);
});

test.each(['running', 'done'] as const)(
  'at the opening only the last reply, here %s, has steps to read once more',
  async (status) => {
    const saves = holdSaves();
    const chat = openChat('7');
    const last = { ...reply('2', '', status), toolCalls: [rememberStep('4', 'failed')] };
    const before = { ...reply('1', 'No.', 'done'), toolCalls: [rememberStep('3', 'failed')] };
    await saves.answer(ok([]));
    await server.readChat.answer(ok([before, last]));
    expect(chat.now.state).toBe('loaded');
    expect(awaitedSteps(chat)).toEqual(['4']);
    await saves.answer(ok([]));
    expect(awaitedSteps(chat)).toEqual([]);
    expect(saves.ask).toHaveBeenCalledTimes(2);
  },
);

test('a refused save is read once more only once while the stream is lost', async () => {
  const chat = await openLoaded('7', [
    { ...reply('2', 'Yes.', 'running'), toolCalls: [rememberStep('4', 'running')] },
  ]);
  emit((listener) => listener.onConnection(false));
  const now = [{ ...reply('2', 'Yes.', 'running'), toolCalls: [rememberStep('4', 'failed')] }];
  const readsBefore = server.readMemorySaves.mock.calls.length;
  await server.readChat.answer(ok(now));
  expect(server.readMemorySaves).toHaveBeenCalledTimes(readsBefore + 1);
  await wait(3_000);
  await server.readChat.answer(ok(now));
  await wait(3_000);
  await server.readChat.answer(ok(now));
  expect(server.readMemorySaves).toHaveBeenCalledTimes(readsBefore + 3);
  expect(awaitedSteps(chat)).toEqual([]);
});

test('a step whose save came with the opening is not read once more', async () => {
  server.readMemorySaves.mockResolvedValue(ok([save('31')]));
  const toolCalls = [rememberStep('4', 'done')];
  const chat = await openLoaded('7', [{ ...reply('2', 'Yes.', 'running'), toolCalls }]);
  expect(shownSaves(chat)).toEqual(['31 current']);
  expect(server.readMemorySaves).toHaveBeenCalledTimes(1);
});

test('a look reads the saves also while a message is on its way', async () => {
  const chat = await openLoaded('7', [reply('2', 'Yes.', 'done')]);
  chat.type('Leeks?');
  await chat.send();
  server.readMemorySaves.mockResolvedValue(ok([save('31', { state: 'undone' })]));
  await hideAndShowPage();
  expect(shownSaves(chat)).toEqual(['31 undone']);
  expect(server.readChat.waiting).toHaveLength(0);
  await server.sendMessage.answer(ok('9'));
  await server.readChat.answer(noConnection);
});

test('coming back to a chat whose message is on its way shows its saves and reads them', async () => {
  server.readMemorySaves.mockResolvedValue(ok([save('31')]));
  const chat = await openLoaded('7', [reply('2', 'Yes.', 'done')]);
  chat.type('Leeks?');
  await chat.send();
  const saves = holdSaves();
  await hideAndShowPage();
  chat.goTo('8');
  // For the chat that was left.
  await saves.answer(ok([save('32')]));
  await server.readChat.answer(ok([]));
  await saves.answer(ok([]));
  chat.goTo('7');
  expect(shownSaves(chat)).toEqual(['31 current']);
  await saves.answer(ok([save('31', { state: 'undone' })]));
  expect(shownSaves(chat)).toEqual(['31 undone']);
  await server.sendMessage.answer(ok('9'));
});

test('a chat that is gone takes no late answer', async () => {
  server.readMemorySaves.mockResolvedValue(ok([save('30')]));
  const { chat, saves } = await openRemembering();
  expect(shownSaves(chat)).toEqual(['30 current']);
  await chat.readAgain();
  await server.readChat.answer(refused(404, 'This chat does not exist'));
  expect(chat.now.state).toBe('deleted');
  expect(shownSaves(chat)).toEqual([]);
  await saves.answer(ok([save('31')]));
  expect(shownSaves(chat)).toEqual([]);
});
