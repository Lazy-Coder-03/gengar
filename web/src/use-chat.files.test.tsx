import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createDrafts } from './drafts.ts';
import type { Answer, ChatMessage, Choice, Draft, ReplyStatus, SentFile } from './types.ts';
import { createUploads } from './uploads.ts';
import { useChat } from './use-chat.ts';

const PART_ARRIVED =
  'Not sent: a part of this message had already arrived. Only the rest is still here. Press Send to send it.';
const HAD_ARRIVED = 'Not sent again: this message had already arrived.';
const UP_AGAIN =
  'Not sent: the server no longer had these files as they were. They are on their way again.';
const HELD_ELSEWHERE =
  'Not sent: a file here was already sent in another chat. To send it here as well, remove the files and choose them again.';
const DID_NOT_ARRIVE = 'Did not arrive. Choose it again.';
const SONNET: Choice = { model: 'sonnet', effort: 'medium' };

const noConnection: Answer<never> = { ok: false, failure: { kind: 'no-connection' } };
const gone = refused(404, 'This chat does not exist');
const fileGone = refused(404, 'This file does not exist');
const filesNotFree = refused(
  409,
  'A file of this message does not exist or already belongs to a message',
);

type Uploaded = Omit<SentFile, 'name'>;

let server: ReturnType<typeof fakeServer>;
// The files that the server no longer has.
let goneIds = new Set<string>();
let progress: (percent: number) => void;
let unmountAll: (() => void)[] = [];
let sendIdsMade = 0;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  server = fakeServer();
  goneIds = new Set();
  unmountAll = [];
  sendIdsMade = 0;
});

afterEach(() => {
  for (const unmount of unmountAll) unmount();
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
    sendMessage: fakeRoute<string>(),
    uploadFile: fakeRoute<Uploaded>(),
    readFile: vi.fn(async (id: string): Promise<Answer<Blob>> => {
      return goneIds.has(id) ? fileGone : ok(new Blob(['the same bytes']));
    }),
  };
}

function ok<Value>(value: Value): Answer<Value> {
  return { ok: true, value };
}

function refused(status: number, sentence: string): Answer<never> {
  return { ok: false, failure: { kind: 'refused', status, sentence } };
}

function notAsked(): Promise<never> {
  return Promise.reject(new Error('No test here asks for this'));
}

/** A page of its own over the browser's storage, with its uploads. */
function openPage() {
  const drafts = createDrafts();
  const api = {
    checkLogin: notAsked,
    listChats: notAsked,
    archiveChat: notAsked,
    unarchiveChat: notAsked,
    deleteChat: notAsked,
    clearChat: server.clearChat.ask,
    compactChat: notAsked,
    readCredit: notAsked,
    readLastBackup: notAsked,
    readChat: server.readChat.ask,
    createChat: server.createChat.ask,
    sendMessage: server.sendMessage.ask,
    uploadFile(bytes: Blob, onProgress: (percent: number) => void) {
      progress = onProgress;
      return { answer: server.uploadFile.ask(bytes), end: () => {} };
    },
    readFile: server.readFile,
    stopReply: notAsked,
    decideCommand: notAsked,
    explainCommand: notAsked,
    listAlwaysAllowedCommands: notAsked,
    removeAlwaysAllowedCommand: notAsked,
    readToolCall: notAsked,
    explainToolCall: notAsked,
    readChatMemories: notAsked,
    readMemorySaves: async () => ok([]),
    undoMemorySave: notAsked,
    setMemoryPinned: notAsked,
  };
  const uploads = createUploads({
    api,
    drafts,
    prepare: async (file) => ({
      ok: true,
      bytes: file,
      name: file.name,
      drawing: document.createElement('canvas'),
    }),
    onLoginEnded: () => {},
  });

  function openChat(chatId?: string) {
    const onChatCreated = vi.fn();
    const onLoginEnded = vi.fn();
    const onChatListChanged = vi.fn();
    const view = renderHook(
      (props: { chatId: string | undefined }) =>
        useChat(props.chatId, {
          api,
          drafts,
          uploads,
          openReplyStream: () => () => {},
          newSendId() {
            sendIdsMade += 1;
            return `send-${sendIdsMade}`;
          },
          onChatCreated,
          onChatListChanged,
          onLoginEnded,
        }),
      { initialProps: { chatId } },
    );
    unmountAll.push(view.unmount);
    return {
      get now() {
        return view.result.current;
      },
      onChatCreated,
      onChatListChanged,
      onLoginEnded,
      unmount: view.unmount,
      goTo: (next?: string) => view.rerender({ chatId: next }),
      type: (text: string) => act(() => view.result.current.setText(text)),
      send: () => press(() => view.result.current.send(SONNET)),
      add: (...names: string[]) => press(() => view.result.current.addFiles(names.map(textFile))),
      remove: (name: string) =>
        press(() => view.result.current.removeFile(rowNamed(view.result.current, name).key)),
      tryAgain: (name: string) =>
        press(() => view.result.current.tryFileAgain(rowNamed(view.result.current, name).key)),
      tellWhy: () => press(() => view.result.current.tellWhyNotSent()),
    };
  }

  return { uploads, drafts, openChat };
}

type Chat = ReturnType<ReturnType<typeof openPage>['openChat']>;

function rowNamed({ files }: Chat['now'], name: string) {
  const row = files.find((each) => each.name === name);
  if (!row) throw new Error(`No row for ${name}`);
  return row;
}

/** Does not wait for the answer that the press asks for. */
function press(button: () => void) {
  return act(async () => {
    button();
  });
}

/** Chat 7 with this draft, on a page of its own. */
async function openWithDraft(draft: Draft, messages: ChatMessage[] = []) {
  createDrafts().write('7', draft);
  const page = openPage();
  const chat = page.openChat('7');
  await server.readChat.answer(ok(messages));
  return { ...page, chat };
}

function textFile(name: string) {
  return new File([`the words of ${name}`], name);
}

/** The answer to the upload that is on its way. */
function getsThere(id: string) {
  return server.uploadFile.answer(ok({ id, mediaType: 'text/plain', sizeBytes: 5 }));
}

function file(id: string): SentFile {
  return { id, name: `list-${id}.txt`, mediaType: 'text/plain', sizeBytes: 5 };
}

const five = file('5');
const six = file('6');

function sent(id: string, text: string, sendId: string, files: SentFile[] = []): ChatMessage {
  return {
    id,
    role: 'user',
    text,
    status: null,
    error: null,
    lastEventNumber: null,
    sendId,
    createdAt: '2026-01-05T09:30:00.000Z',
    files,
    toolCalls: [],
    commands: [],
    model: null,
    effort: null,
    costUsd: null,
    usage: null,
    contextUse: null,
  };
}

function names(chat: Chat) {
  return chat.now.files.map(({ name, state }) => `${name} ${state}`);
}

/** The text, the sendId and the files' ids of each request, in the order they were sent. */
function messagesAsked() {
  return server.sendMessage.ask.mock.calls.map(([, text, sendId, , files]) => {
    const ids = (files as SentFile[]).map(({ id }) => id);
    return [text, sendId, ids];
  });
}

function storedIds(chatKey = '7') {
  return createDrafts()
    .read(chatKey)
    .files?.map(({ id }) => id);
}

/** Another tab writes this draft, and the browser tells of it with what it replaced. */
function changeElsewhere(
  chatKey: string,
  now: Draft,
  before: Draft = createDrafts().read(chatKey),
) {
  createDrafts().write(chatKey, now);
  const [oldValue, newValue] = [before, now].map((draft) => JSON.stringify(draft));
  act(() => {
    window.dispatchEvent(
      new StorageEvent('storage', { key: `gengar.draft.${chatKey}`, oldValue, newValue }),
    );
  });
}

// The rows of the box

test('the chat gives its files', async () => {
  const { chat, uploads } = await openWithDraft({ text: 'Leeks?', files: [five] });
  await chat.add('a.txt', 'b.txt');
  expect(chat.now.files).toMatchObject([
    { key: '5', name: 'list-5.txt', state: 'there', canTryAgain: false, file: five },
    { name: 'a.txt', state: 'on-its-way' },
    { name: 'b.txt', state: 'getting-ready' },
  ]);
  const { key } = rowNamed(chat.now, 'a.txt');
  await getsThere('8');
  const row = rowNamed(chat.now, 'a.txt');
  expect(row).toMatchObject({ key, state: 'there', file: { id: '8', name: 'a.txt' } });
  expect(row.drawing).toBeInstanceOf(HTMLCanvasElement);
  expect(row.drawing).toBe(uploads.drawingOf('8'));
});

test('a file that gets there late keeps its place, also when the chat is opened again', async () => {
  const { chat } = await openWithDraft({ text: '' });
  await chat.add('a.txt', 'b.txt');
  await server.uploadFile.answer(noConnection);
  await getsThere('6');
  expect(names(chat)).toEqual(['a.txt failed', 'b.txt there']);
  await chat.tryAgain('a.txt');
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  expect(chat.now.files).toEqual([]);
  await getsThere('7');
  chat.goTo('7');
  await server.readChat.answer(ok([]));
  expect(storedIds()).toEqual(['6', '7']);
  expect(names(chat)).toEqual(['a.txt there', 'b.txt there']);
});

test('typing keeps the same files', async () => {
  const { chat } = await openWithDraft({ text: '', files: [five] });
  await chat.add('a.txt');
  const { files } = chat.now;
  chat.type('L');
  chat.type('Le');
  expect(chat.now.files).toBe(files);
  act(() => progress(40));
  expect(chat.now.files).not.toBe(files);
  expect(chat.now.files[0]).toBe(files[0]);
  expect(chat.now.files[1]?.percent).toBe(40);
});

test('the box has no rows while its message is on its way', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?', files: [five] });
  await chat.send();
  expect(chat.now).toMatchObject({ phase: 'sending', files: [], blocksSend: false });
  expect(chat.now.messages[0]?.files).toEqual([five]);
  await server.sendMessage.answer(refused(503, 'The server is shutting down'));
  expect(names(chat)).toEqual(['list-5.txt there']);
});

test('the sixth file is not added and a failed row counts', async () => {
  const { chat } = await openWithDraft({ text: '', files: [five, six] });
  await chat.add('a.txt');
  await server.uploadFile.answer(noConnection);
  let result: unknown;
  await press(() => {
    result = chat.now.addFiles(['b.txt', 'c.txt', 'd.txt', 'e.txt'].map(textFile));
  });
  expect(result).toEqual({ added: 2, notAdded: 2 });
  expect(chat.now.files).toHaveLength(5);
  await press(() => {
    result = chat.now.addFiles([textFile('f.txt')]);
  });
  expect(result).toEqual({ added: 0, notAdded: 1 });
});

test('removing a file that is there', async () => {
  const { chat, uploads } = await openWithDraft({ text: 'Leeks?', files: [five] });
  await chat.add('a.txt');
  await getsThere('8');
  const forget = vi.spyOn(uploads, 'forget');
  await chat.remove('a.txt');
  expect(forget).toHaveBeenCalledExactlyOnceWith('8');
  expect(names(chat)).toEqual(['list-5.txt there']);
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?', files: [five] });
});

test('removing a file that is not there lets the message go', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?' });
  await chat.add('a.txt');
  await chat.remove('a.txt');
  expect(chat.now).toMatchObject({ files: [], blocksSend: false, canSend: true });
  await getsThere('8');
  expect(chat.now.files).toEqual([]);
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?' });
});

test('an opened chat and a changed draft show what another tab has not got there', async () => {
  const other = openPage();
  other.uploads.add('7', [textFile('a.txt')], 5);
  const { chat, uploads } = await openWithDraft({ text: 'Leeks?' });
  expect(chat.now.files).toMatchObject([{ name: 'a.txt', sentence: DID_NOT_ARRIVE }]);
  expect(chat.now).toMatchObject({ blocksSend: true, canSend: false });
  const look = vi.spyOn(uploads, 'look');
  other.uploads.add('7', [textFile('b.txt')], 5);
  changeElsewhere('7', { text: 'Rice?' });
  expect(look).toHaveBeenCalledWith('7');
  expect(names(chat)).toEqual(['a.txt failed', 'b.txt failed']);

  // The other tab's upload ends, and the browser tells of the draft it wrote.
  const before = createDrafts().read('7');
  await getsThere('8');
  changeElsewhere('7', createDrafts().read('7'), before);
  expect(names(chat).sort()).toEqual(['a.txt there', 'b.txt failed']);
});

test('a chat shows on opening what another tab began since this page was loaded', async () => {
  const page = openPage();
  openPage().uploads.add('7', [textFile('a.txt')], 5);
  const chat = page.openChat('7');
  expect(chat.now.files).toMatchObject([{ name: 'a.txt', sentence: DID_NOT_ARRIVE }]);
  await server.readChat.answer(ok([]));
  await getsThere('8');
});

test('a file uploaded again stands in one row and takes its old place', async () => {
  const tried = { text: 'Leeks?', files: [five, six], sendId: 'send-0', choice: SONNET };
  const { chat, uploads } = await openWithDraft(tried);
  await press(() => uploads.addAgain('7', [five], true));
  expect(names(chat)).toEqual(['list-5.txt on-its-way', 'list-6.txt there']);
  expect(chat.now.blocksSend).toBe(true);
  await getsThere('9');
  expect(names(chat)).toEqual(['list-5.txt there', 'list-6.txt there']);
  await chat.send();
  expect(messagesAsked()).toEqual([['Leeks?', 'send-0', ['9', '6']]]);
  await server.sendMessage.answer(ok('2'));
});

test.each(['gets there', 'is removed'])(
  'words of its own keep up with a file uploaded again that %s',
  async (end) => {
    const { chat, uploads } = await openWithDraft({ text: 'Leeks?', files: [five, six] });
    await press(() => uploads.addAgain('7', [five], true));
    changeElsewhere('7', { text: 'Rice?', files: [five, six] }, { text: 'Le' });
    if (end === 'gets there') await getsThere('9');
    else await chat.remove('list-5.txt');
    expect(chat.now.text).toBe('Leeks?');
    await chat.send();
    const ids = end === 'gets there' ? ['9', '6'] : ['6'];
    expect(messagesAsked()).toEqual([['Leeks?', 'send-1', ids]]);
    await server.sendMessage.answer(ok('2'));
  },
);

// Files and the draft

test('a file that arrives makes a new message', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?' });
  await chat.add('a.txt');
  await getsThere('8');
  expect(createDrafts().read('7')).toMatchObject({ text: 'Leeks?', files: [{ id: '8' }] });

  // This tab keeps its words beside those of another one.
  changeElsewhere('7', { text: 'Rice?', files: [file('8')] }, { text: 'Ri' });
  await chat.add('b.txt');
  await getsThere('9');
  expect(names(chat)).toEqual(['a.txt there', 'b.txt there']);
  expect(chat.now.text).toBe('Leeks?');
  expect(createDrafts().read('7')).toMatchObject({ text: 'Rice?' });
  expect(storedIds()).toEqual(['8', '9']);
  await chat.remove('a.txt');
  expect(createDrafts().read('7')).toMatchObject({ text: 'Rice?', files: [{ id: '9' }] });
  await chat.send();
  expect(messagesAsked()).toEqual([['Leeks?', 'send-1', ['9']]]);
  await server.sendMessage.answer(ok('2'));
});

test('a file does not bring back a message that another tab sent without a word', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?' });
  await chat.add('a.txt');
  createDrafts().clear('7');
  await getsThere('8');
  expect(chat.now).toMatchObject({ text: '', files: [{ name: 'a.txt', state: 'there' }] });
});

test.each(['no-connection', 'refused', 'accepted'])(
  'a file that arrives during a send stays for the next message: %s',
  async (end) => {
    const { chat } = await openWithDraft({ text: 'Leeks?', files: [five] });
    await chat.send();
    await chat.add('a.txt');
    await getsThere('8');
    expect(names(chat)).toEqual(['a.txt there']);
    if (end === 'accepted') await server.sendMessage.answer(ok('2'));
    if (end === 'refused') await server.sendMessage.answer(refused(402, 'The credit is used up'));
    if (end === 'no-connection') await server.sendMessage.answer(noConnection);
    if (end !== 'accepted') {
      expect(chat.now.text).toBe('Leeks?');
      expect(names(chat)).toEqual(['list-5.txt there', 'a.txt there']);
      // It had arrived after all.
      if (end === 'refused') await chat.send();
      await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1', [five])]));
      if (end === 'refused') {
        await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1', [five])]));
        expect(chat.now.notice?.text).toBe(PART_ARRIVED);
      }
    }
    expect(chat.now.text).toBe('');
    expect(names(chat)).toEqual(['a.txt there']);
    expect(createDrafts().read('7')).toMatchObject({ text: '', files: [{ id: '8' }] });
    expect(messagesAsked()).toEqual([['Leeks?', 'send-1', ['5']]]);
  },
);

test('a file lands during a send although another tab changed the draft without a word', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?', files: [five] });
  await chat.send();
  createDrafts().write('7', { text: 'Rice?' });
  await chat.add('a.txt');
  await getsThere('8');
  await server.sendMessage.answer(refused(503, 'The server is shutting down'));
  expect(chat.now.text).toBe('Rice?\nLeeks?');
  expect(names(chat)).toEqual(['list-5.txt there', 'a.txt there']);
  await server.readChat.answer(ok([]));
});

test('a file lands during a send, then the page is made anew', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?', files: [five] });
  await chat.send();
  await chat.add('a.txt');
  await getsThere('8');
  chat.unmount();
  const reopened = openPage().openChat('7');
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1', [five])]));
  expect(reopened.now.text).toBe('');
  expect(names(reopened)).toEqual(['a.txt there']);
  await reopened.send();
  expect(messagesAsked()).toEqual([
    ['Leeks?', 'send-1', ['5']],
    ['', 'send-2', ['8']],
  ]);
});

test('a file lands during a send while the owner is at another chat', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?', files: [five] });
  await chat.send();
  await chat.add('a.txt');
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  await getsThere('8');
  chat.goTo('7');
  expect(names(chat)).toEqual(['a.txt there']);
  await server.sendMessage.answer(ok('2'));
  expect(chat.now).toMatchObject({ text: '', phase: 'running' });
  expect(names(chat)).toEqual(['a.txt there']);
});

test('a file that landed during a send can be removed before the answer', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?', files: [five] });
  await chat.send();
  await chat.add('a.txt');
  await getsThere('8');
  await chat.remove('a.txt');
  expect(chat.now).toMatchObject({ phase: 'sending', files: [] });
  await server.sendMessage.answer(refused(503, 'The server is shutting down'));
  await server.readChat.answer(ok([]));
  // It is the message that was tried.
  await chat.send();
  expect(messagesAsked()[1]).toEqual(['Leeks?', 'send-1', ['5']]);
  await server.sendMessage.answer(ok('2'));
});

test('files stand in the box while the chat is cleared', async () => {
  const { chat } = await openWithDraft({ text: '', files: [five] }, [sent('1', 'Rice?', 'other')]);
  await press(() => chat.now.clear());
  await chat.add('a.txt');
  await getsThere('8');
  expect(chat.now.phase).toBe('sending');
  expect(names(chat)).toEqual(['list-5.txt there', 'a.txt there']);
  await server.clearChat.answer(ok(undefined));
  expect(names(chat)).toEqual(['list-5.txt there', 'a.txt there']);
});

test('the page keeps no bytes of a file whose message arrived', async () => {
  const { chat, uploads } = await openWithDraft({ text: 'Leeks?' });
  await chat.add('a.txt');
  await getsThere('8');
  const forget = vi.spyOn(uploads, 'forget');
  await chat.send();
  expect(forget).not.toHaveBeenCalled();
  await server.sendMessage.answer(ok('2'));
  expect(forget).toHaveBeenCalledExactlyOnceWith('8');
});

test('the page keeps no bytes of a file that another tab removed', async () => {
  const { chat, uploads } = await openWithDraft({ text: 'Leeks?' });
  await chat.add('a.txt');
  await getsThere('8');
  const forget = vi.spyOn(uploads, 'forget');
  changeElsewhere('7', { text: 'Leeks?' });
  expect(chat.now.files).toEqual([]);
  expect(forget).toHaveBeenCalledExactlyOnceWith('8');
});

test('words of its own that a removed file leaves behind go as the message they were tried as', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?' });
  await chat.send();
  await server.sendMessage.answer(refused(402, 'The credit is used up'));
  chat.type('Pie?');
  await chat.add('a.txt');
  await getsThere('8');
  chat.type('Leeks?');
  changeElsewhere('7', { text: 'Rice?', files: [file('8')] }, { text: 'Ri' });
  await chat.remove('a.txt');
  await chat.send();
  expect(messagesAsked()[1]).toEqual(['Leeks?', 'send-1', []]);
  await server.sendMessage.answer(ok('2'));
});

// Send waits

test('Send waits for a file on its way', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?' });
  await chat.add('a.txt', 'b.txt');
  expect(chat.now).toMatchObject({ blocksSend: true, canSend: false });
  await chat.send();
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
  await chat.tellWhy();
  const two = { text: 'Not sent: 2 files are still on their way.', tone: 'plain' };
  expect(chat.now.notice).toEqual(two);
  await getsThere('8');
  await chat.tellWhy();
  expect(chat.now.notice?.text).toBe('Not sent: 1 file is still on its way.');
  await getsThere('9');
  expect(chat.now).toMatchObject({ blocksSend: false, canSend: true, notice: undefined });
  await chat.tellWhy();
  expect(chat.now.notice).toBeUndefined();
  await chat.send();
  expect(messagesAsked()).toEqual([['Leeks?', 'send-1', ['8', '9']]]);
  await server.sendMessage.answer(ok('2'));
});

test('a failed file is told first', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?' });
  await chat.add('a.txt', 'b.txt');
  await server.uploadFile.answer(refused(415, 'This kind cannot be sent'));
  await chat.tellWhy();
  expect(chat.now.notice).toEqual({
    text: 'Not sent: 1 file did not get there. Its row says why.',
    tone: 'plain',
  });
  await server.uploadFile.answer(noConnection);
  await chat.tellWhy();
  expect(chat.now.notice?.text).toBe('Not sent: 2 files did not get there. Their rows say why.');
  expect(chat.now).toMatchObject({ blocksSend: true, canSend: false });
  await chat.send();
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
});

test('seven files', async () => {
  const files = ['1', '2', '3', '4', '5', '6', '7'].map(file);
  const { chat } = await openWithDraft({ text: 'Leeks?', files });
  expect(chat.now).toMatchObject({ blocksSend: true, canSend: false });
  await chat.tellWhy();
  expect(chat.now.notice).toEqual({
    text: 'Not sent: a message takes 5 files, and here are 7. Remove 2.',
    tone: 'plain',
  });
  await chat.remove('list-1.txt');
  expect(chat.now).toMatchObject({ blocksSend: true, notice: undefined });
  await chat.remove('list-2.txt');
  expect(chat.now).toMatchObject({ blocksSend: false, canSend: true });
});

test('the notice goes with the next change', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?' });
  await chat.add('a.txt');
  await chat.tellWhy();
  act(() => progress(40));
  expect(chat.now.notice).toBeDefined();
  act(() => progress(100));
  expect(chat.now.files[0]?.state).toBe('being-checked');
  expect(chat.now.notice).toBeUndefined();
  await chat.tellWhy();
  chat.type('Leeks');
  expect(chat.now.notice).toBeUndefined();
  await chat.tellWhy();
  await chat.add('b.txt');
  expect(chat.now.notice).toBeUndefined();
});

test('a file that is added or removed takes the reason away why the message did not go', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?' });
  await chat.send();
  await server.sendMessage.answer(refused(402, 'The credit is used up'));
  await chat.add('a.txt');
  expect(chat.now.notice).toBeUndefined();
  await getsThere('8');
  await chat.send();
  await server.readChat.answer(ok([]));
  await server.sendMessage.answer(refused(402, 'The credit is used up'));
  expect(chat.now.notice).toBeDefined();
  await chat.remove('a.txt');
  expect(chat.now.notice).toBeUndefined();
});

test('a file that gets there leaves the reason why the message did not go', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?' });
  await chat.send();
  await chat.add('a.txt');
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(ok([]));
  await getsThere('8');
  expect(chat.now.notice?.text).toMatch(/^Not sent: no connection to the server/);
});

// The new chat, and a chat that is gone

test("the new chat's uploads move to the made chat", async () => {
  const page = openPage();
  const moveNewTo = vi.spyOn(page.uploads, 'moveNewTo');
  const chat = page.openChat();
  chat.type('Leeks?');
  await chat.send();
  await chat.add('a.txt');
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(ok('2'));
  expect(moveNewTo).toHaveBeenCalledExactlyOnceWith('9');
  expect(names(chat)).toEqual(['a.txt on-its-way']);
  expect(chat.now.blocksSend).toBe(true);
  await getsThere('8');
  expect(names(chat)).toEqual(['a.txt there']);
  expect(storedIds('9')).toEqual(['8']);
  expect(storedIds('new')).toBeUndefined();
});

test("the first message's answer was lost and a look found it, with a file on its way", async () => {
  const page = openPage();
  const moveNewTo = vi.spyOn(page.uploads, 'moveNewTo');
  const chat = page.openChat();
  chat.type('Leeks?');
  await chat.send();
  await chat.add('a.txt');
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1')]));
  expect(moveNewTo).toHaveBeenCalledExactlyOnceWith('9');
  expect(chat.onChatCreated).toHaveBeenCalledWith('9');
  expect(chat.now.text).toBe('');
  expect(names(chat)).toEqual(['a.txt on-its-way']);
  await getsThere('8');
  expect(storedIds('9')).toEqual(['8']);
});

test('a file that lands while the owner is at another chat leaves the first message its chat', async () => {
  const chat = openPage().openChat();
  chat.type('Leeks?');
  await chat.send();
  await chat.add('a.txt');
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  await getsThere('8');
  await server.createChat.answer(ok('9'));
  expect(createDrafts().read('new')).toMatchObject({ text: 'Leeks?', chatId: '9' });
  await server.sendMessage.answer(noConnection);
  chat.goTo();
  await chat.send();
  // The chat of the first try tells that it had arrived, and no other chat is made.
  const found = [sent('1', 'Leeks?', 'send-1')];
  while (server.readChat.waiting.length > 0) await server.readChat.answer(ok(found));
  expect(server.createChat.ask).toHaveBeenCalledOnce();
  expect(server.sendMessage.ask).toHaveBeenCalledOnce();
  expect(names(chat)).toEqual(['a.txt there']);
});

test('a file that lands while the first message makes its chat does not go with it', async () => {
  const chat = openPage().openChat();
  chat.type('Leeks?');
  await chat.send();
  await chat.add('a.txt');
  await getsThere('8');
  await server.createChat.answer(ok('9'));
  expect(messagesAsked()).toEqual([['Leeks?', 'send-1', []]]);
  await server.sendMessage.answer(ok('2'));
  expect(chat.now.text).toBe('');
  expect(names(chat)).toEqual(['a.txt there']);
  expect(storedIds('9')).toEqual(['8']);
});

const there8 = { ...file('8'), name: 'a.txt' };

test.each([
  ['other words', { text: 'Rice?', files: [there8] }, { text: 'Rice?' }],
  ['a file of its own', { text: '', files: [six, there8] }, { text: '', files: [six] }],
  ['nothing else', { text: ' ', files: [there8] }, { text: ' ' }],
  ['less', { text: '', files: [five] }, { text: '' }],
])(
  'a file that moves to the made chat leaves the new chat, where another tab keeps %s',
  async (_what, other: Draft, left: Draft) => {
    // The owner had left a file in the made chat before.
    createDrafts().write('9', { text: 'Pie?', files: [five] });
    const chat = openPage().openChat();
    chat.type('Leeks?');
    await chat.send();
    await server.createChat.answer(ok('9'));
    await chat.add('a.txt');
    await getsThere('8');
    changeElsewhere('new', { ...other, chatId: '9' });
    await server.sendMessage.answer(ok('2'));
    expect(storedIds('9')).toEqual(['5', '8']);
    const chatId = left.text === '' && !left.files ? undefined : '9';
    expect(createDrafts().read('new')).toEqual({ ...left, chatId });
  },
);

test.each(['open', 'not open'])('a gone chat ends its uploads: %s', async (where) => {
  const { chat, uploads } = await openWithDraft({ text: 'Leeks?' });
  await chat.add('a.txt');
  if (where === 'not open') {
    chat.goTo('8');
    await server.readChat.answer(ok([]));
  }
  await press(() => chat.now.dropDeletedChat('7'));
  expect(uploads.rows('7')).toEqual([]);
  await getsThere('9');
  expect(storedIds()).toBeUndefined();
  expect(chat.now.files).toEqual([]);
  expect(chat.now.state).toBe(where === 'open' ? 'deleted' : 'loaded');
  // Nothing is asked of a chat that is gone.
  expect(server.readChat.waiting).toHaveLength(0);
  await press(() => {
    if (where === 'open') {
      expect(chat.now.addFiles([textFile('b.txt')])).toEqual({ added: 0, notAdded: 1 });
    }
  });
});

test.each([
  ['words', { text: 'Leeks?' }, 'What you had not sent is gone too.'],
  ['files', { text: '', files: [five] }, 'What you had not sent is gone too.'],
  ['words and files', { text: 'Leeks?', files: [five] }, 'What you had not sent is gone too.'],
])('what is gone with a gone chat: %s', async (_what, draft: Draft, sentence) => {
  const { chat } = await openWithDraft(draft);
  await press(() => chat.now.readAgain());
  await server.readChat.answer(gone);
  expect(chat.now).toMatchObject({ state: 'deleted', isTextGone: true, files: [] });
  expect(chat.now.announcement).toBe(`This chat was deleted. ${sentence}`);
});

test.each(['', 'Leeks?'])(
  'files are gone with a chat that another tab deleted: "%s"',
  async (text) => {
    const { chat } = await openWithDraft({ text, files: [five] });
    changeElsewhere('7', { text: '' });
    await server.readChat.answer(gone);
    expect(chat.now).toMatchObject({ state: 'deleted', isTextGone: true });
    expect(chat.now.announcement).toBe('This chat was deleted. What you had not sent is gone too.');
  },
);

test('a file on its way is gone with a gone chat too', async () => {
  const { chat } = await openWithDraft({ text: '' });
  await chat.add('a.txt');
  await press(() => chat.now.readAgain());
  await server.readChat.answer(gone);
  expect(chat.now.announcement).toBe('This chat was deleted. What you had not sent is gone too.');
  await getsThere('8');
  expect(storedIds()).toBeUndefined();
});

// A message that was tried

test('a reload before the answer keeps the message with its files', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?', files: [five] });
  await chat.send();
  chat.unmount();
  const reopened = openPage().openChat('7');
  await server.readChat.answer(ok([]));
  expect(reopened.now.text).toBe('Leeks?');
  expect(names(reopened)).toEqual(['list-5.txt there']);
  await reopened.send();
  const message = ['Leeks?', 'send-1', ['5']];
  expect(messagesAsked()).toEqual([message, message]);
});

test.each(['', 'Leeks?'])(
  'a message of files alone that had arrived leaves the box: "%s"',
  async (text) => {
    const { chat } = await openWithDraft({ text, files: [five] });
    await chat.send();
    chat.unmount();
    const reopened = openPage().openChat('7');
    await server.readChat.answer(ok([sent('1', text, 'send-1', [five])]));
    expect(reopened.now).toMatchObject({ text: '', files: [], canSend: false });
    expect(createDrafts().read('7')).toEqual({ text: '' });
  },
);

test.each([
  'The text files of one message may be at most 400,000 bytes together',
  'The PDF files of a chat may be at most 14 MiB together',
])('a refused message keeps its files: %s', async (sentence) => {
  const { chat } = await openWithDraft({ text: 'Leeks?', files: [five, six] });
  await chat.send();
  await server.sendMessage.answer(refused(413, sentence));
  expect(chat.now.notice).toEqual({ text: `Not sent. ${sentence}. Your message is still here.` });
  expect(chat.now.text).toBe('Leeks?');
  expect(names(chat)).toEqual(['list-5.txt there', 'list-6.txt there']);
  expect(storedIds()).toEqual(['5', '6']);
});

test.each([false, true])(
  'a refused message goes at once without the file that was too much, page made anew: %s',
  async (isMadeAnew) => {
    let { chat } = await openWithDraft({ text: 'Leeks?', files: [five, six] });
    await chat.send();
    await server.sendMessage.answer(refused(413, 'The files are too large'));
    await chat.remove('list-5.txt');
    if (isMadeAnew) {
      chat.unmount();
      chat = openPage().openChat('7');
      await server.readChat.answer(ok([]));
    }
    await chat.send();
    expect(messagesAsked()[1]).toEqual(['Leeks?', 'send-2', ['6']]);
    await server.sendMessage.answer(ok('2'));
    // No later read looks for the refused one.
    expect(server.readChat.waiting).toHaveLength(isMadeAnew ? 0 : 1);
  },
);

/** Leeks with files 5 and 6 was tried without an answer, and file 5 was removed since. */
async function removedAfterTry(madeAnew: 'never' | 'before the removal' | 'after the removal') {
  let { chat } = await openWithDraft({ text: 'Leeks?', files: [five, six] });
  await chat.send();
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(ok([]));
  async function makeAnew() {
    chat.unmount();
    chat = openPage().openChat('7');
    await server.readChat.answer(ok([]));
  }
  if (madeAnew === 'before the removal') await makeAnew();
  await chat.remove('list-5.txt');
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?', files: [six] });
  if (madeAnew === 'after the removal') await makeAnew();
  return chat;
}

const arrived = [sent('1', 'Leeks?', 'send-1', [five, six])];

async function expectNothingSent(chat: Chat) {
  await chat.send();
  await server.readChat.answer(ok(arrived));
  await server.readChat.answer(ok(arrived));
  expect(server.sendMessage.ask).toHaveBeenCalledOnce();
  expect(chat.now).toMatchObject({ phase: 'idle', text: '', files: [], canSend: false });
  expect(chat.now.notice).toEqual({ text: HAD_ARRIVED });
  expect(chat.now.messages.map(({ text }) => text)).toEqual(['Leeks?']);
  expect(chat.onChatListChanged).toHaveBeenCalled();
  expect(createDrafts().read('7')).toEqual({ text: '' });
}

async function expectSentAnew(chat: Chat) {
  await chat.send();
  expect(server.sendMessage.ask).toHaveBeenCalledOnce();
  await server.readChat.answer(ok([]));
  expect(messagesAsked()[1]).toEqual(['Leeks?', 'send-2', ['6']]);
  await server.sendMessage.answer(ok('2'));
  expect(chat.now).toMatchObject({ phase: 'running', text: '', files: [] });
}

test('a file removed from a tried message that had arrived sends nothing', async () => {
  await expectNothingSent(await removedAfterTry('never'));
});

test('a file removed from a tried message that had not arrived goes', async () => {
  await expectSentAnew(await removedAfterTry('never'));
});

test.each(['before the removal', 'after the removal'] as const)(
  'the same after the page was made anew %s',
  async (madeAnew) => {
    await expectNothingSent(await removedAfterTry(madeAnew));
  },
);

test('a message that had not arrived goes after the page was made anew', async () => {
  await expectSentAnew(await removedAfterTry('before the removal'));
});

test('a look that finds the tried message takes its words out before Send', async () => {
  const chat = await removedAfterTry('never');
  await press(() => chat.now.readAgain());
  await server.readChat.answer(ok(arrived));
  expect(chat.now).toMatchObject({ text: '', files: [], canSend: false });
  expect(chat.onChatListChanged).toHaveBeenCalledOnce();
  expect(createDrafts().read('7')).toEqual({ text: '' });
});

test('words tried with another file leave the box, and the new file stays', async () => {
  const chat = await removedAfterTry('never');
  await chat.add('a.txt');
  await getsThere('8');
  await chat.send();
  await server.readChat.answer(ok(arrived));
  await server.readChat.answer(ok(arrived));
  expect(server.sendMessage.ask).toHaveBeenCalledOnce();
  expect(chat.now).toMatchObject({ text: '', canSend: true, notice: { text: PART_ARRIVED } });
  expect(names(chat)).toEqual(['a.txt there']);
});

test('a file of the message on its way stays out of the box between the two reads', async () => {
  const chat = await removedAfterTry('never');
  await chat.add('a.txt');
  await getsThere('8');
  await chat.send();
  await chat.add('b.txt');
  await server.readChat.answer(ok(arrived));
  act(() => progress(40));
  expect(names(chat)).toEqual(['b.txt on-its-way']);
  await server.readChat.answer(ok(arrived));
  expect(names(chat)).toEqual(['a.txt there', 'b.txt on-its-way']);
  expect(chat.now.notice).toEqual({ text: PART_ARRIVED });
});

test('the tried message is found after the owner left the chat', async () => {
  const chat = await removedAfterTry('never');
  await chat.send();
  chat.goTo('8');
  await server.readChat.answer(ok(arrived));
  await server.readChat.answer(ok([]));
  await server.readChat.answer(ok(arrived));
  expect(server.sendMessage.ask).toHaveBeenCalledOnce();
  expect(createDrafts().read('7')).toEqual({ text: '' });
});

test('no answer to the read before Send leaves the message in the box', async () => {
  const chat = await removedAfterTry('never');
  await chat.send();
  await server.readChat.answer(noConnection);
  expect(server.sendMessage.ask).toHaveBeenCalledOnce();
  expect(chat.now).toMatchObject({ phase: 'idle', text: 'Leeks?' });
  expect(names(chat)).toEqual(['list-6.txt there']);
  await server.readChat.answer(ok([]));
});

test('a file removed from a part that was tried keeps its words from going twice', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?', files: [five] });
  await chat.send();
  await chat.add('a.txt');
  await getsThere('8');
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(ok([]));
  await chat.remove('list-5.txt');
  await chat.send();
  const found = [sent('1', 'Leeks?', 'send-1', [five])];
  await server.readChat.answer(ok(found));
  await server.readChat.answer(ok(found));
  expect(server.sendMessage.ask).toHaveBeenCalledOnce();
  expect(chat.now.text).toBe('');
  expect(names(chat)).toEqual(['a.txt there']);
});

test('words of another tab above the tried ones stay when those had arrived', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?', files: [five] });
  await chat.send();
  createDrafts().write('7', { text: 'Rice?' });
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(ok([]));
  await chat.remove('list-5.txt');
  await chat.send();
  const found = [sent('1', 'Leeks?', 'send-1', [five])];
  await server.readChat.answer(ok(found));
  await server.readChat.answer(ok(found));
  expect(server.sendMessage.ask).toHaveBeenCalledOnce();
  expect(chat.now).toMatchObject({ text: 'Rice?', notice: { text: PART_ARRIVED } });
  expect(createDrafts().read('7')).toEqual({ text: 'Rice?' });
});

test.each([undefined, 'Rice?'])(
  'what is left of a first message stays with its chat when the owner left: %s',
  async (wordsElsewhere) => {
    createDrafts().write('new', { text: 'Leeks?', files: [five, six] });
    const chat = openPage().openChat();
    await chat.send();
    await server.createChat.answer(ok('9'));
    if (wordsElsewhere) createDrafts().write('new', { text: wordsElsewhere });
    await server.sendMessage.answer(noConnection);
    await server.readChat.answer(ok([]));
    await chat.remove('list-5.txt');
    await chat.add('a.txt');
    await getsThere('8');
    await chat.send();
    chat.goTo('8');
    const found = [sent('1', 'Leeks?', 'send-1', [five, six])];
    await server.readChat.answer(ok(found));
    await server.readChat.answer(ok([]));
    await server.readChat.answer(ok(found));
    expect(server.sendMessage.ask).toHaveBeenCalledOnce();
    const left = createDrafts().read('new');
    expect(left).toMatchObject({ text: wordsElsewhere ?? '', chatId: '9' });
    expect(storedIds('new')).toEqual(['8']);
  },
);

test('the words of a first message do not go again after the owner looked into its chat', async () => {
  createDrafts().write('new', { text: 'Leeks?', files: [five] });
  const chat = openPage().openChat();
  await chat.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(noConnection);
  await chat.remove('list-5.txt');
  await server.readChat.answer(noConnection);
  const found = [sent('1', 'Leeks?', 'send-1', [five])];
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  chat.goTo('9');
  await server.readChat.answer(ok(found));
  chat.goTo();
  await chat.send();
  while (server.readChat.waiting.length > 0) await server.readChat.answer(ok(found));
  expect(server.sendMessage.ask).toHaveBeenCalledOnce();
  expect(chat.now).toMatchObject({ text: '', notice: { text: HAD_ARRIVED } });
  // Settled, the first try is forgotten.
  expect(
    createDrafts()
      .textsTriedIn('9')
      .map(({ sendId }) => sendId),
  ).toEqual(['send-2']);
});

test('words do not go again after another tab settled the try they were left of', async () => {
  createDrafts().write('new', { text: 'Leeks?', files: [five, six] });
  const first = openPage().openChat();
  await first.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(noConnection);
  // The other tab stands at the new chat too, takes one file out and presses Send.
  const second = openPage().openChat();
  await server.readChat.answer(noConnection);
  await second.remove('list-6.txt');
  await second.send();
  // The first tab finds the message, while the read of the second gets no answer.
  const found = [sent('1', 'Leeks?', 'send-1', [five, six])];
  await press(() => first.now.readAgain());
  const [answerSecond] = server.readChat.waiting.splice(0, 1);
  await server.readChat.answer(ok(found));
  await act(async () => answerSecond?.(noConnection));
  await second.remove('list-5.txt');
  second.goTo('8');
  second.goTo();
  await second.send();
  while (server.readChat.waiting.length > 0) await server.readChat.answer(ok(found));
  expect(messagesAsked()).toEqual([['Leeks?', 'send-1', ['5', '6']]]);
  expect(second.now).toMatchObject({ text: '', files: [] });
});

test('a message goes again to its own chat after another tab made one for other words', async () => {
  createDrafts().write('new', { text: 'Leeks?', files: [five] });
  const chat = openPage().openChat();
  await chat.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(noConnection);
  const rice = { text: 'Rice?', files: [five], sendId: 'other', choice: SONNET, chatId: '10' };
  changeElsewhere('new', rice);
  while (server.readChat.waiting.length > 0) await server.readChat.answer(noConnection);
  await chat.send();
  while (server.readChat.waiting.length > 0) await server.readChat.answer(ok([]));
  // The other tab found its message in the chat, while the send from here gets no answer.
  createDrafts().clear('new');
  await server.sendMessage.answer(noConnection);
  while (server.readChat.waiting.length > 0) await server.readChat.answer(noConnection);
  chat.type('Leeks?');
  await chat.send();
  while (server.readChat.waiting.length > 0) await server.readChat.answer(ok([]));
  const asked = server.sendMessage.ask.mock.calls.map(([chatId, , sendId]) => [chatId, sendId]);
  expect(asked).toEqual([
    ['9', 'send-1'],
    ['10', 'other'],
    ['9', 'send-1'],
  ]);
});

test('a try is kept again when the storage was emptied while words are read for', async () => {
  createDrafts().write('new', { text: 'Leeks?', files: [five, six] });
  const chat = openPage().openChat();
  await chat.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(noConnection);
  await chat.remove('list-6.txt');
  await chat.send();
  localStorage.clear();
  while (server.readChat.waiting.length > 0) await server.readChat.answer(noConnection);
  expect(createDrafts().madeChat('send-1')).toBe('9');
});

test('a first message that another tab tried meanwhile is kept as the try from here', async () => {
  const chat = openPage().openChat();
  chat.type('Leeks?');
  await chat.send();
  createDrafts().write('new', { text: 'Leeks?', sendId: 'other' });
  await server.createChat.answer(ok('9'));
  expect(createDrafts().read('new')).toMatchObject({ sendId: 'send-1', chatId: '9' });
  await server.sendMessage.answer(ok('2'));
});

test('files alone that share none with a tried message go at once', async () => {
  const { chat } = await openWithDraft({ text: '', files: [five] });
  await chat.send();
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(ok([]));
  await chat.remove('list-5.txt');
  await chat.add('a.txt');
  await getsThere('8');
  await chat.send();
  expect(messagesAsked()).toEqual([
    ['', 'send-1', ['5']],
    ['', 'send-2', ['8']],
  ]);
  await server.sendMessage.answer(ok('2'));
});

// Files the server no longer has

/** Leeks with files 5 and 6, whose bytes the page still holds. */
async function openWithFiles() {
  const opened = await openWithDraft({ text: 'Leeks?' });
  await opened.chat.add('list-5.txt', 'list-6.txt');
  await getsThere('5');
  await getsThere('6');
  server.uploadFile.ask.mockClear();
  return { ...opened, addAgain: vi.spyOn(opened.uploads, 'addAgain') };
}

/** It was sent, and the server refused it. These of its files are gone, any other is held. */
async function refusedForItsFiles(...gone: string[]) {
  const opened = await openWithFiles();
  goneIds = new Set(gone);
  await opened.chat.send();
  await server.sendMessage.answer(filesNotFree);
  return opened;
}

/** The read after the refusal, and the one after the files were asked for. */
async function chatDoesNotHoldIt() {
  await server.readChat.answer(ok([]));
  await server.readChat.answer(ok([]));
}

test('files the server no longer had go up again', async () => {
  const { chat, addAgain } = await refusedForItsFiles('5', '6');
  // Only a read tells whether the message had arrived.
  expect(server.readFile).not.toHaveBeenCalled();
  expect(chat.now.phase).toBe('sending');
  await chatDoesNotHoldIt();
  expect(server.readFile.mock.calls).toEqual([['5'], ['6']]);
  expect(addAgain).toHaveBeenCalledExactlyOnceWith('7', [five, six], true);
  expect(chat.now).toMatchObject({ phase: 'idle', text: 'Leeks?', blocksSend: true });
  expect(chat.now.notice).toEqual({ text: UP_AGAIN });
  expect(names(chat)).toEqual(['list-5.txt on-its-way', 'list-6.txt getting-ready']);
  expect(storedIds()).toEqual(['5', '6']);
  await getsThere('8');
  expect(storedIds()).toEqual(['8', '6']);
  await getsThere('9');
  expect(storedIds()).toEqual(['8', '9']);
  expect(names(chat)).toEqual(['list-5.txt there', 'list-6.txt there']);
});

test.each(['gets there', 'fails'])(
  'the notice goes once no file is on its way again: the last one %s',
  async (end) => {
    const { chat } = await refusedForItsFiles('5', '6');
    await chatDoesNotHoldIt();
    await getsThere('8');
    act(() => progress(40));
    expect(chat.now.notice).toEqual({ text: UP_AGAIN });
    await server.uploadFile.answer(
      end === 'fails' ? noConnection : ok({ id: '9', mediaType: 'text/plain', sizeBytes: 5 }),
    );
    expect(chat.now.notice).toBeUndefined();
  },
);

test('a file chosen meanwhile does not hold the notice', async () => {
  const { chat, uploads } = await refusedForItsFiles('5');
  await chatDoesNotHoldIt();
  // Added without a press in this box, which would take the notice away by itself.
  await press(() => uploads.add('7', [textFile('a.txt')], 1));
  expect(chat.now.notice).toEqual({ text: UP_AGAIN });
  await getsThere('8');
  expect(names(chat)).toEqual(['list-5.txt there', 'list-6.txt there', 'a.txt on-its-way']);
  expect(chat.now.notice).toBeUndefined();
});

test.each(['stayed', 'left for another chat', 'made the page anew'])(
  'the same message after the files went up again: the owner %s',
  async (what) => {
    let { chat } = await refusedForItsFiles('5', '6');
    await chatDoesNotHoldIt();
    await getsThere('8');
    if (what === 'left for another chat') {
      chat.goTo('8');
      await server.readChat.answer(ok([]));
    }
    await getsThere('9');
    if (what === 'left for another chat') chat.goTo('7');
    if (what === 'made the page anew') {
      chat.unmount();
      chat = openPage().openChat('7');
    }
    if (what !== 'stayed') await server.readChat.answer(ok([]));
    await chat.send();
    await server.sendMessage.answer(noConnection);
    await server.readChat.answer(ok([]));
    await chat.send();
    expect(messagesAsked()).toEqual([
      ['Leeks?', 'send-1', ['5', '6']],
      ['Leeks?', 'send-1', ['8', '9']],
      ['Leeks?', 'send-1', ['8', '9']],
    ]);
    await server.sendMessage.answer(ok('2'));
    expect(chat.now).toMatchObject({ phase: 'running', text: '', files: [], notice: undefined });
    expect(createDrafts().read('7')).toEqual({ text: '' });
  },
);

test('a page made anew no longer has the bytes of a file that is gone', async () => {
  const { chat } = await refusedForItsFiles('5', '6');
  await chatDoesNotHoldIt();
  await getsThere('8');
  chat.unmount();
  const reopened = openPage().openChat('7');
  await server.readChat.answer(ok([]));
  expect(names(reopened)).toEqual(['list-5.txt there', 'list-6.txt there']);
  await reopened.send();
  await server.sendMessage.answer(filesNotFree);
  await chatDoesNotHoldIt();
  expect(names(reopened)).toEqual(['list-5.txt there', 'list-6.txt failed']);
  expect(rowNamed(reopened.now, 'list-6.txt').sentence).toMatch(/^No longer on the server/);
  expect(reopened.now.notice).toBeUndefined();
  await reopened.remove('list-6.txt');
  await reopened.send();
  expect(messagesAsked().at(-1)).toEqual(['Leeks?', 'send-2', ['8']]);
  await server.sendMessage.answer(ok('2'));
});

test('files that are all still there do not go up again', async () => {
  const { chat, addAgain } = await refusedForItsFiles();
  await chatDoesNotHoldIt();
  expect(addAgain).not.toHaveBeenCalled();
  expect(chat.now).toMatchObject({ phase: 'idle', text: 'Leeks?', canSend: true });
  expect(chat.now.notice).toEqual({ text: HELD_ELSEWHERE });
  expect(createDrafts().read('7')).toMatchObject({ sendId: 'send-1', files: [five, six] });
  // The notice says what makes the message go.
  await chat.remove('list-5.txt');
  await chat.remove('list-6.txt');
  await chat.add('list-5.txt', 'list-6.txt');
  await getsThere('8');
  await getsThere('9');
  await chat.send();
  expect(messagesAsked()[1]).toEqual(['Leeks?', 'send-2', ['8', '9']]);
  await server.sendMessage.answer(ok('2'));
  expect(chat.now).toMatchObject({ phase: 'running', text: '', files: [] });
});

test.each([
  ['5', '6'],
  ['6', '5'],
])('of a gone file %s and a held file %s only the gone one goes up', async (gone, held) => {
  const { chat, addAgain } = await refusedForItsFiles(gone);
  await chatDoesNotHoldIt();
  expect(addAgain).toHaveBeenCalledExactlyOnceWith('7', [file(gone)], true);
  expect(chat.now.notice).toEqual({ text: UP_AGAIN });
  expect(names(chat)).toContain(`list-${held}.txt there`);
  await getsThere('8');
  await chat.send();
  await server.sendMessage.answer(filesNotFree);
  await chatDoesNotHoldIt();
  expect(addAgain).toHaveBeenCalledOnce();
  expect(chat.now.notice).toEqual({ text: HELD_ELSEWHERE });
  expect(messagesAsked()[1]).toEqual(['Leeks?', 'send-1', gone === '5' ? ['8', '6'] : ['5', '8']]);
});

test('a gone file that the other tab has got there beside a held one says why', async () => {
  const { chat, addAgain } = await refusedForItsFiles('5');
  createDrafts().write('7', { ...createDrafts().read('7'), files: [file('8'), six] });
  await chatDoesNotHoldIt();
  expect(addAgain).not.toHaveBeenCalled();
  expect(createDrafts().read('7')).toMatchObject({ sendId: 'send-1', files: [file('8'), six] });
  expect(chat.now).toMatchObject({ text: 'Leeks?', canSend: true });
  expect(chat.now.notice?.text).toMatch(/^Not sent. A file of this message/);
});

test.each([
  ['no answer', noConnection],
  ['a failure of the server', refused(503, 'The server is shutting down')],
  ['a 404 of a gateway', refused(404, 'Not Found')],
])('%s to the question for a file uploads nothing, and Send asks again', async (_, answer) => {
  const { chat, addAgain } = await refusedForItsFiles('5', '6');
  server.readFile.mockResolvedValueOnce(fileGone).mockResolvedValueOnce(answer);
  await chatDoesNotHoldIt();
  expect(addAgain).not.toHaveBeenCalled();
  expect(chat.now).toMatchObject({ phase: 'idle', text: 'Leeks?', canSend: true });
  expect(chat.now.notice?.text).toMatch(/^Not sent. A file of this message/);
  await chat.send();
  await server.sendMessage.answer(filesNotFree);
  await chatDoesNotHoldIt();
  expect(addAgain).toHaveBeenCalledExactlyOnceWith('7', [five, six], true);
  expect(messagesAsked()[1]).toEqual(messagesAsked()[0]);
});

test('a login that ended before the question for a file is told', async () => {
  const { chat, addAgain } = await refusedForItsFiles('5', '6');
  server.readFile.mockResolvedValueOnce({ ok: false, failure: { kind: 'login-ended' } });
  await chatDoesNotHoldIt();
  expect(chat.onLoginEnded).toHaveBeenCalledOnce();
  expect(addAgain).not.toHaveBeenCalled();
  expect(storedIds()).toEqual(['5', '6']);
});

test('a message that arrived while its files were asked for leaves the box', async () => {
  const { chat } = await refusedForItsFiles('5', '6');
  await server.readChat.answer(ok([]));
  const elsewhere = [file('8'), file('9')];
  // Another tab uploaded the files before, and its message arrived in the meantime.
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'send-1', elsewhere)]));
  expect(chat.now.text).toBe('');
  // The upload under way is dropped at its end, and the next one does not begin.
  await getsThere('10');
  expect(server.uploadFile.ask).toHaveBeenCalledOnce();
  expect(chat.now).toMatchObject({ files: [], notice: undefined });
  expect(createDrafts().read('7')).toEqual({ text: '' });
});

test.each(['open', 'left before the refusal', 'left before the read'])(
  'a 409 for a message that had arrived: %s',
  async (where) => {
    const { chat, addAgain } = await openWithFiles();
    goneIds = new Set(['5', '6']);
    const leave = async () => {
      chat.goTo('8');
      await server.readChat.answer(ok([]));
    };
    await chat.send();
    if (where === 'left before the refusal') await leave();
    await server.sendMessage.answer(filesNotFree);
    if (where === 'left before the read') {
      chat.goTo('8');
      await server.readChat.answer(ok(arrived));
      await server.readChat.answer(ok([]));
    } else await server.readChat.answer(ok(arrived));
    expect(server.readFile).not.toHaveBeenCalled();
    expect(addAgain).not.toHaveBeenCalled();
    expect(createDrafts().read('7')).toEqual({ text: '' });
    expect(chat.now).toMatchObject({ text: '', files: [], notice: undefined });
    if (where === 'open') expect(chat.now.messages.map(({ text }) => text)).toEqual(['Leeks?']);
  },
);

/** The owner is at chat 8 when it is known what became of the files. */
async function leftAndRefused(when: string, ...gone: string[]) {
  const opened = await openWithFiles();
  const { chat } = opened;
  goneIds = new Set(gone);
  await chat.send();
  if (when === 'before the refusal') {
    chat.goTo('8');
    await server.readChat.answer(ok([]));
    await server.sendMessage.answer(filesNotFree);
    await server.readChat.answer(ok([]));
  }
  if (when === 'before the read') {
    await server.sendMessage.answer(filesNotFree);
    chat.goTo('8');
    await server.readChat.answer(ok([]));
    await server.readChat.answer(ok([]));
  }
  if (when === 'during the questions') {
    await server.sendMessage.answer(filesNotFree);
    let answerFile = (_: Answer<Blob>) => {};
    server.readFile.mockReturnValueOnce(
      new Promise((resolve) => {
        answerFile = resolve;
      }),
    );
    await server.readChat.answer(ok([]));
    chat.goTo('8');
    await server.readChat.answer(ok([]));
    await act(async () => answerFile(gone.includes('5') ? fileGone : ok(new Blob(['bytes']))));
  }
  expect(chat.now).toMatchObject({ files: [], notice: undefined });
  return opened;
}

const TIMES_LEFT = ['before the refusal', 'before the read', 'during the questions'];

test.each(TIMES_LEFT)('files go up again for a chat that was left %s', async (when) => {
  const { chat } = await leftAndRefused(when, '5', '6');
  await getsThere('8');
  await getsThere('9');
  chat.goTo('7');
  await server.readChat.answer(ok([]));
  await chat.send();
  expect(messagesAsked()[1]).toEqual(['Leeks?', 'send-1', ['8', '9']]);
  await server.sendMessage.answer(ok('2'));
});

test.each(TIMES_LEFT)('held files stay for a chat that was left %s', async (when) => {
  const { chat, addAgain } = await leftAndRefused(when);
  expect(addAgain).not.toHaveBeenCalled();
  chat.goTo('7');
  await server.readChat.answer(ok([]));
  expect(chat.now).toMatchObject({ text: 'Leeks?', canSend: true });
  expect(chat.now.notice?.text).toMatch(/^Not sent when you last tried/);
  expect(names(chat)).toEqual(['list-5.txt there', 'list-6.txt there']);
});

test('a chat deleted during the questions for its files gets no upload', async () => {
  const { chat, addAgain } = await refusedForItsFiles('5', '6');
  let answerFile = (_: Answer<Blob>) => {};
  server.readFile.mockReturnValueOnce(
    new Promise((resolve) => {
      answerFile = resolve;
    }),
  );
  await server.readChat.answer(ok([]));
  await press(() => chat.now.dropDeletedChat('7'));
  await act(async () => answerFile(fileGone));
  expect(addAgain).not.toHaveBeenCalled();
  expect(chat.now).toMatchObject({ isGone: true, text: '', files: [], notice: undefined });
  expect(createDrafts().read('7')).toEqual({ text: '' });
});

test.each(['open', 'left'])(
  'no answer to the read of the chat uploads nothing: %s',
  async (where) => {
    const { chat, addAgain } = await refusedForItsFiles('5', '6');
    if (where === 'left') chat.goTo('8');
    await server.readChat.answer(noConnection);
    if (where === 'left') await server.readChat.answer(ok([]));
    expect(server.readFile).not.toHaveBeenCalled();
    expect(addAgain).not.toHaveBeenCalled();
    expect(createDrafts().read('7')).toMatchObject({ text: 'Leeks?', sendId: 'send-1' });
    expect(storedIds()).toEqual(['5', '6']);
    if (where === 'left') return;
    expect(chat.now).toMatchObject({ text: 'Leeks?', canSend: true });
    expect(chat.now.notice?.text).toMatch(/^Not sent. A file of this message/);
    await chat.send();
    await server.sendMessage.answer(filesNotFree);
    await chatDoesNotHoldIt();
    expect(addAgain).toHaveBeenCalledOnce();
  },
);

test('a message refused for a reply that runs asks for no file', async () => {
  const { chat, addAgain } = await openWithFiles();
  await chat.send();
  await server.sendMessage.answer(refused(409, 'This chat already has a reply running'));
  await server.readChat.answer(ok([]));
  expect(server.readFile).not.toHaveBeenCalled();
  expect(addAgain).not.toHaveBeenCalled();
  expect(names(chat)).toEqual(['list-5.txt there', 'list-6.txt there']);
  expect(chat.now.notice?.text).toMatch(/already has a reply running/);
});

test('a file that landed during a send stays when another tab kept only the message', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?', files: [five] });
  await chat.send();
  const onlyTheMessage = createDrafts().read('7');
  await chat.add('a.txt');
  await getsThere('8');
  createDrafts().write('7', onlyTheMessage);
  await server.sendMessage.answer(refused(503, 'The server is shutting down'));
  await server.readChat.answer(ok([]));
  expect(chat.now.text).toBe('Leeks?');
  expect(names(chat)).toEqual(['list-5.txt there', 'a.txt there']);
  expect(storedIds()).toEqual(['5', '8']);
});

test.each(['open', 'left'])(
  'a file that another message of the chat holds leaves the box: %s',
  async (where) => {
    const { chat, addAgain } = await refusedForItsFiles();
    const read = [sent('1', 'Rice?', 'other', [five])];
    if (where === 'left') chat.goTo('8');
    await server.readChat.answer(ok(read));
    if (where === 'left') await server.readChat.answer(ok([]));
    expect(addAgain).not.toHaveBeenCalled();
    expect(createDrafts().read('7')).toEqual({ text: 'Leeks?', files: [six] });
    if (where === 'left') return;
    await server.readChat.answer(ok(read));
    expect(names(chat)).toEqual(['list-6.txt there']);
    expect(chat.now).toMatchObject({ text: 'Leeks?', canSend: true });
    expect(chat.now.notice?.text).toMatch(/already belongs to a message. Your message is still/);
  },
);

test('only the files of the message go up again, not those of words joined to it', async () => {
  const { chat, addAgain } = await openWithFiles();
  goneIds = new Set(['5', '6', '7']);
  await chat.send();
  createDrafts().write('7', { text: 'Rice?', files: [file('7')] });
  await server.sendMessage.answer(filesNotFree);
  await chatDoesNotHoldIt();
  expect(addAgain).toHaveBeenCalledExactlyOnceWith('7', [five, six], true);
  expect(chat.now.text).toBe('Rice?\nLeeks?');
  await getsThere('8');
  await getsThere('9');
  expect(createDrafts().read('7').parts).toMatchObject([
    { text: 'Rice?', files: [{ id: '7' }] },
    { text: 'Leeks?', sendId: 'send-1', files: [{ id: '8' }, { id: '9' }] },
  ]);
});

test("a first message's files go up again under the chat it made", async () => {
  const chat = openPage().openChat();
  chat.type('Leeks?');
  await chat.add('list-5.txt');
  await getsThere('5');
  goneIds = new Set(['5']);
  await chat.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(filesNotFree);
  await chatDoesNotHoldIt();
  expect(chat.now.notice).toEqual({ text: UP_AGAIN });
  await getsThere('8');
  await chat.send();
  expect(server.createChat.ask).toHaveBeenCalledOnce();
  expect(server.sendMessage.ask.mock.calls[1]?.[0]).toBe('9');
  expect(messagesAsked()[1]).toEqual(['Leeks?', 'send-1', ['8']]);
  await server.sendMessage.answer(ok('2'));
});

test('a file that cannot go up again can be removed, and the rest goes', async () => {
  const { chat } = await refusedForItsFiles('5', '6');
  await chatDoesNotHoldIt();
  await getsThere('8');
  await server.uploadFile.answer(noConnection);
  expect(names(chat)).toEqual(['list-5.txt there', 'list-6.txt failed']);
  await chat.remove('list-6.txt');
  await chat.send();
  expect(messagesAsked()[1]).toEqual(['Leeks?', 'send-2', ['8']]);
  await server.sendMessage.answer(ok('2'));
});

// A chat that is not open

test('a chat left during an upload', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?' });
  await chat.add('a.txt', 'b.txt');
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  expect(chat.now.files).toEqual([]);
  act(() => progress(40));
  chat.goTo('7');
  await server.readChat.answer(ok([]));
  expect(chat.now.files).toMatchObject([
    { name: 'a.txt', state: 'on-its-way', percent: 40 },
    { name: 'b.txt', state: 'getting-ready' },
  ]);
  expect(chat.now.blocksSend).toBe(true);
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  await getsThere('8');
  await server.uploadFile.answer(refused(415, 'Only pictures can be sent'));
  chat.goTo('7');
  await server.readChat.answer(ok([]));
  expect(names(chat)).toEqual(['a.txt there', 'b.txt failed']);
});

test('a failure in a chat that is not open', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?' });
  await chat.add('a.txt');
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  const before = chat.now;
  await server.uploadFile.answer(noConnection);
  expect(chat.now).toMatchObject({ notice: undefined, announcement: before.announcement });
  expect(chat.now).toMatchObject({ files: [], blocksSend: false });
  chat.goTo('7');
  await server.readChat.answer(ok([]));
  expect(chat.now.files).toMatchObject([
    { name: 'a.txt', state: 'failed', sentence: 'No answer from the server.', canTryAgain: true },
  ]);
  expect(chat.now.notice).toBeUndefined();
});

// A chat that is gone, known to this page only after it was left

/** The owner is at the new chat when it is known that chat 7 is gone. */
async function goneAfterLeaving(chat: Chat, how: string) {
  if (how === 'deleted in this page') {
    chat.goTo();
    await press(() => chat.now.dropDeletedChat('7'));
    return;
  }
  // Its first message was tried in chat 7, so the new chat reads that one.
  createDrafts().write('new', { text: '', chatId: '7' });
  chat.goTo();
  await server.readChat.answer(gone);
}

const WAYS_GONE = ['deleted in this page', 'found gone by a read'];

test.each(WAYS_GONE)('no act of a chat that was left goes on once it is %s', async (how) => {
  const { chat } = await openWithDraft({ text: 'Leeks?', files: [five] });
  const { addFiles, setText, send } = chat.now;
  await goneAfterLeaving(chat, how);
  let result: unknown;
  await press(() => {
    result = addFiles([textFile('a.txt'), textFile('b.txt')]);
  });
  expect(result).toEqual({ added: 0, notAdded: 2 });
  expect(server.uploadFile.ask).not.toHaveBeenCalled();
  act(() => setText('Rice?'));
  expect(localStorage.getItem('gengar.draft.7')).toBeNull();
  await press(() => send(SONNET));
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
  expect(localStorage.getItem('gengar.draft.7')).toBeNull();
  expect(chat.now).toMatchObject({ state: 'new', text: '', files: [], notice: undefined });
});

test.each([
  ['Send', (chat: Chat) => chat.now.send(SONNET)],
  ['typing', (chat: Chat) => chat.now.setText('Rice?')],
])('%s alone in a chat that was left writes nothing once it is gone', async (_, use) => {
  const { chat } = await openWithDraft({ text: 'Leeks?', files: [five] });
  const left = { ...chat, now: chat.now };
  await goneAfterLeaving(chat, 'deleted in this page');
  // The page then takes the words for lost with the storage, not for sent in another tab.
  localStorage.clear();
  await press(() => use(left));
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
  expect(localStorage.getItem('gengar.draft.7')).toBeNull();
});

test.each(WAYS_GONE)('a message whose answer is lost leaves no draft in a chat %s', async (how) => {
  const { chat } = await openWithDraft({ text: 'Leeks?', files: [five] });
  await chat.send();
  await goneAfterLeaving(chat, how);
  await server.sendMessage.answer(noConnection);
  expect(localStorage.getItem('gengar.draft.7')).toBeNull();
  chat.goTo('7');
  await server.readChat.answer(gone);
  expect(chat.now).toMatchObject({ isGone: true, phase: 'idle', text: '', files: [] });
});

test.each(WAYS_GONE)('a clear that failed leaves no words in a chat %s', async (how) => {
  const { chat } = await openWithDraft({ text: '' }, [sent('1', 'Leeks?', 'send-1')]);
  await press(() => chat.now.clear());
  await goneAfterLeaving(chat, how);
  await server.clearChat.answer(refused(429, 'Too many requests'));
  expect(localStorage.getItem('gengar.draft.7')).toBeNull();
});

test('files of a refused message do not go up for a chat found gone meanwhile', async () => {
  const { chat, addAgain } = await refusedForItsFiles('5', '6');
  createDrafts().write('new', { text: '', chatId: '7' });
  chat.goTo();
  // The read after the refusal is older than the one that finds the chat gone.
  const [answerFirst] = server.readChat.waiting.splice(0, 1);
  await server.readChat.answer(gone);
  await act(async () => answerFirst?.(ok([])));
  expect(server.readFile).not.toHaveBeenCalled();
  expect(addAgain).not.toHaveBeenCalled();
  expect(localStorage.getItem('gengar.draft.7')).toBeNull();
});

test('files still go to a chat that was left and is there', async () => {
  const { chat } = await openWithDraft({ text: 'Leeks?' });
  const { addFiles } = chat.now;
  chat.goTo();
  await press(() => chat.now.dropDeletedChat('8'));
  await press(() => addFiles([textFile('a.txt')]));
  await getsThere('8');
  expect(storedIds()).toEqual(['8']);
});

// A message is edited and sent again after a reply that failed

const IN_BOX_AGAIN = 'The message is in the box again.';
const BOX_NOT_EMPTY = {
  text: 'The message box is not empty. Send what is in it first, or empty it.',
  tone: 'plain',
};

function reply(id: string, status: ReplyStatus): ChatMessage {
  return { ...sent(id, '', ''), role: 'assistant', sendId: null, status };
}

/** Chat 7, whose reply to the last message failed. */
function afterFailure(files: SentFile[] = [five, six], text = 'Leeks?') {
  return openWithDraft({ text: '' }, [sent('1', text, 'first', files), reply('2', 'failed')]);
}

function editAgain(chat: Chat) {
  return press(() => chat.now.editAgain());
}

test.each([
  ['failed', true],
  ['interrupted', true],
  ['done', false],
  ['running', false],
] as const)('where a message can be edited again: %s %s', async (status, canEdit) => {
  const messages = [sent('1', 'Leeks?', 'first'), reply('2', status)];
  const { chat } = await openWithDraft({ text: '' }, messages);
  expect(chat.now.canEditAgain).toBe(canEdit);
  await editAgain(chat);
  expect(chat.now.text).toBe(canEdit ? 'Leeks?' : '');
});

test('no message can be edited again while one is on its way', async () => {
  const { chat } = await afterFailure([]);
  chat.type('Rice?');
  await chat.send();
  expect(chat.now.canEditAgain).toBe(false);
  await server.sendMessage.answer(refused(429, 'Too many requests'));
  expect(chat.now.canEditAgain).toBe(true);
});

test('no message can be edited again while it is not known whether the chat was cleared', async () => {
  const { chat } = await afterFailure();
  await press(() => chat.now.clear());
  expect(chat.now).toMatchObject({ phase: 'sending', canEditAgain: false });
  await server.clearChat.answer(noConnection);
  expect(chat.now).toMatchObject({ isActUnknown: true, canEditAgain: false });
  await server.readChat.answer(ok([sent('1', 'Leeks?', 'first'), reply('2', 'failed')]));
  expect(chat.now).toMatchObject({ isActUnknown: false, canEditAgain: true });
});

test('not after Stop', async () => {
  const messages = [sent('1', 'Leeks?', 'first'), reply('2', 'stopped')];
  const { chat } = await openWithDraft({ text: '' }, messages);
  expect(chat.now.canEditAgain).toBe(false);
});

test.each([
  ['a later message', [sent('3', 'Rice?', 'second'), reply('4', 'done')]],
  ['a message without a reply', [sent('3', 'Rice?', 'second')]],
  ['a clear', [{ ...sent('3', '', ''), role: 'clear' as const, sendId: null }]],
  ['a reply to a decision', [reply('3', 'failed')]],
])('not under an older reply: %s', async (_, later) => {
  const messages = [sent('1', 'Leeks?', 'first'), reply('2', 'failed'), ...later];
  const { chat } = await openWithDraft({ text: '' }, messages);
  expect(chat.now.canEditAgain).toBe(false);
});

test('a message is put back with its files', async () => {
  const { chat, uploads } = await afterFailure();
  const addAgain = vi.spyOn(uploads, 'addAgain');
  await editAgain(chat);
  expect(addAgain.mock.calls).toEqual([['7', [five, six], false]]);
  expect(chat.now).toMatchObject({ text: 'Leeks?', announcement: IN_BOX_AGAIN });
  expect(names(chat)).toEqual(['list-5.txt on-its-way', 'list-6.txt getting-ready']);
  expect(chat.now.messages.map(({ id, status }) => [id, status])).toEqual([
    ['1', null],
    ['2', 'failed'],
  ]);
  expect(createDrafts().read('7').text).toBe('Leeks?');
  // Nothing goes by itself.
  await getsThere('8');
  await getsThere('9');
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
});

test.each(['Leeks?', ''])('it goes as a new message: %j', async (text) => {
  const { chat } = await afterFailure([five, six], text);
  await editAgain(chat);
  await chat.send();
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
  await getsThere('8');
  await getsThere('9');
  await chat.send();
  await chat.send();
  expect(messagesAsked()).toEqual([[text, 'send-1', ['8', '9']]]);
  await server.sendMessage.answer(ok('4'));
  expect(chat.now).toMatchObject({ text: '', files: [], canEditAgain: false });
  expect(chat.now.messages.map(({ key }) => key)).toEqual([
    'first',
    'reply-first',
    'send-1',
    'reply-send-1',
  ]);
});

test.each([
  ['words', { text: 'Rice?' }],
  ['a file', { text: '', files: [file('4')] }],
  ['more words than one message takes', { text: 'a'.repeat(100_001) }],
] satisfies [string, Draft][])('a box that is not empty: %s', async (_, draft) => {
  const messages = [sent('1', 'Leeks?', 'first', [five]), reply('2', 'failed')];
  const { chat } = await openWithDraft(draft, messages);
  const before = chat.now;
  await editAgain(chat);
  expect(chat.now.notice).toEqual(BOX_NOT_EMPTY);
  expect(chat.now).toMatchObject({ text: draft.text, announcement: before.announcement });
  expect(chat.now.files).toBe(before.files);
  expect(server.readFile).not.toHaveBeenCalled();
  chat.type('Beans?');
  expect(chat.now.notice).toBeUndefined();
});

test('a file that failed keeps the box from being empty', async () => {
  const { chat } = await afterFailure();
  await chat.add('a.txt');
  await server.uploadFile.answer(noConnection);
  await editAgain(chat);
  expect(chat.now).toMatchObject({ text: '', notice: BOX_NOT_EMPTY });
  expect(names(chat)).toEqual(['a.txt failed']);
});

test('blanks alone are an empty box', async () => {
  const { chat } = await afterFailure([]);
  chat.type(' \n');
  await editAgain(chat);
  expect(chat.now.text).toBe('Leeks?');
});

test('a second press adds nothing', async () => {
  const { chat } = await afterFailure();
  await press(() => {
    chat.now.editAgain();
    chat.now.editAgain();
  });
  expect(chat.now).toMatchObject({ text: 'Leeks?', notice: BOX_NOT_EMPTY });
  expect(chat.now.files).toHaveLength(2);
});

test('words that another tab wrote without a word stay', async () => {
  const { chat } = await afterFailure();
  createDrafts().write('7', { text: 'Rice?' });
  await editAgain(chat);
  expect(chat.now).toMatchObject({ text: 'Rice?', files: [], notice: BOX_NOT_EMPTY });
  expect(createDrafts().read('7').text).toBe('Rice?');
});

test('a press leaves the words of this tab when another tab wrote others', async () => {
  const { chat } = await afterFailure();
  chat.type('Beans?');
  createDrafts().write('7', { text: 'Rice?' });
  await editAgain(chat);
  expect(chat.now).toMatchObject({ text: 'Beans?', notice: BOX_NOT_EMPTY });
});

test('two tabs do not both put the files of one message in the box', async () => {
  const messages = [sent('1', '', 'first', [five]), reply('2', 'failed')];
  const { chat } = await openWithDraft({ text: '' }, messages);
  const other = openPage().openChat('7');
  await server.readChat.answer(ok(messages));
  await editAgain(chat);
  await editAgain(other);
  expect(other.now.notice).toEqual(BOX_NOT_EMPTY);
  expect(server.readFile).toHaveBeenCalledOnce();
  await getsThere('8');
  expect(storedIds()).toEqual(['8']);
});

test('five files go again', async () => {
  const { chat } = await afterFailure(['1', '2', '3', '4', '5'].map(file));
  await editAgain(chat);
  for (const id of ['11', '12', '13', '14', '15']) await getsThere(id);
  await chat.send();
  expect(messagesAsked()).toEqual([['Leeks?', 'send-1', ['11', '12', '13', '14', '15']]]);
  await server.sendMessage.answer(ok('4'));
});

test('the chat is left between the press and the answers to the uploads', async () => {
  const { chat } = await afterFailure();
  await editAgain(chat);
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  expect(chat.now).toMatchObject({ text: '', files: [], canEditAgain: false });
  await getsThere('8');
  await server.uploadFile.answer(noConnection);
  chat.goTo('7');
  await server.readChat.answer(
    ok([sent('1', 'Leeks?', 'first', [five, six]), reply('2', 'failed')]),
  );
  expect(chat.now.text).toBe('Leeks?');
  expect(names(chat)).toEqual(['list-5.txt there', 'list-6.txt failed']);
  expect(chat.now.blocksSend).toBe(true);
});

test('a reload before the files are there keeps the words and names the files', async () => {
  const { chat } = await afterFailure();
  await editAgain(chat);
  await getsThere('8');
  chat.unmount();
  const anew = openPage().openChat('7');
  await server.readChat.answer(
    ok([sent('1', 'Leeks?', 'first', [five, six]), reply('2', 'failed')]),
  );
  expect(anew.now.text).toBe('Leeks?');
  expect(anew.now.files).toMatchObject([
    { state: 'there', file: { id: '8' } },
    { name: 'list-6.txt', state: 'failed', sentence: DID_NOT_ARRIVE },
  ]);
  await anew.send();
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
});

test.each([
  ['is gone', fileGone, 'No longer on the server. Choose it again.', false],
  ['does not load', noConnection, 'No answer from the server.', true],
])('a file of the message %s', async (_, answer, sentence, canTryAgain) => {
  const { chat } = await afterFailure();
  server.readFile.mockResolvedValueOnce(answer);
  await editAgain(chat);
  await getsThere('9');
  expect(chat.now.files).toMatchObject([
    { state: 'failed', sentence, canTryAgain },
    { state: 'there' },
  ]);
  await chat.send();
  expect(server.sendMessage.ask).not.toHaveBeenCalled();
  await chat.remove('list-5.txt');
  await chat.send();
  expect(messagesAsked()).toEqual([['Leeks?', 'send-1', ['9']]]);
  await server.sendMessage.answer(ok('4'));
});

test('a press while the chat is read again, in which another tab has sent', async () => {
  const { chat } = await afterFailure();
  await press(() => chat.now.readAgain());
  await editAgain(chat);
  await server.readChat.answer(
    ok([
      sent('1', 'Leeks?', 'first', [five, six]),
      reply('2', 'failed'),
      sent('3', 'Rice?', 'second'),
      reply('4', 'done'),
    ]),
  );
  expect(chat.now).toMatchObject({ text: 'Leeks?', canEditAgain: false });
  await getsThere('8');
  await getsThere('9');
  expect(names(chat)).toEqual(['list-5.txt there', 'list-6.txt there']);
});

test('a message put back twice goes once when the answer to the first was lost', async () => {
  const { chat } = await afterFailure([]);
  await editAgain(chat);
  await chat.send();
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(noConnection);
  chat.type('');
  await editAgain(chat);
  await chat.send();
  // The server knows it by its id and gives the first reply again.
  expect(messagesAsked()).toEqual([
    ['Leeks?', 'send-1', []],
    ['Leeks?', 'send-1', []],
  ]);
  await server.sendMessage.answer(ok('4'));
  while (server.readChat.waiting.length > 0) await server.readChat.answer(noConnection);
});

test('a first message that the new chat still holds is put back and outlasts a reload', async () => {
  createDrafts().write('new', { text: 'Leeks?', files: [five] });
  const chat = openPage().openChat();
  await chat.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(noConnection);
  const found = [sent('1', 'Leeks?', 'send-1', [five]), reply('2', 'failed')];
  chat.goTo('8');
  await server.readChat.answer(ok([]));
  chat.goTo('9');
  await server.readChat.answer(ok(found));
  await editAgain(chat);
  chat.unmount();
  const anew = openPage().openChat('9');
  await server.readChat.answer(ok(found));
  expect(anew.now.text).toBe('Leeks?');
  expect(createDrafts().read('new')).toEqual({ text: '' });
});

test('a message put back leaves the same words of the new chat alone', async () => {
  createDrafts().write('new', { text: 'Leeks?' });
  const { chat } = await afterFailure();
  await editAgain(chat);
  expect(createDrafts().read('new').text).toBe('Leeks?');
});

test('a message put back takes an older notice away', async () => {
  const chat = await removedAfterTry('never');
  await chat.send();
  await server.readChat.answer(ok(arrived));
  await server.readChat.answer(ok([...arrived, reply('2', 'failed')]));
  expect(chat.now.notice).toEqual({ text: HAD_ARRIVED });
  await editAgain(chat);
  expect(chat.now).toMatchObject({ text: 'Leeks?', notice: undefined });
});

test('nothing is put in the box of a chat that is gone', async () => {
  const { chat } = await afterFailure();
  const { editAgain: editLate } = chat.now;
  await goneAfterLeaving(chat, 'deleted in this page');
  await press(() => editLate());
  expect(server.readFile).not.toHaveBeenCalled();
  expect(localStorage.getItem('gengar.draft.7')).toBeNull();
});

/** Chat 9 holds the first message, whose reply failed. */
function failedFirst(files: SentFile[] = [five]) {
  return [sent('1', 'Leeks?', 'send-1', files), reply('2', 'failed')];
}

async function answerEveryRead(messages: ChatMessage[]) {
  while (server.readChat.waiting.length > 0) await server.readChat.answer(ok(messages));
}

/** Another tab has written the draft of this chat, and the browser tells of it. */
function tellOfStored(chatKey: string, before: Draft) {
  changeElsewhere(chatKey, createDrafts().read(chatKey), before);
}

/**
 * The first message arrived in chat 9 without an answer. A tab still waits at the new chat, and the
 * other one has put the message back.
 */
async function putBackBesideWaitingTab(files: SentFile[] = [five]) {
  createDrafts().write('new', { text: 'Leeks?', files });
  const waitingTab = openPage().openChat();
  await waitingTab.send();
  await server.createChat.answer(ok('9'));
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(noConnection);
  const other = openPage().openChat('9');
  await server.readChat.answer(ok(failedFirst(files)));
  await editAgain(other);
  if (files.length > 0) await getsThere('8');
  return { waitingTab, other };
}

/** What one tab does here with the draft is told to the others. */
async function tellingAll(chatKey: string, change: () => Promise<void>) {
  const before = createDrafts().read(chatKey);
  await change();
  tellOfStored(chatKey, before);
}

/** A tab reads the chat again 3 s after a request that failed. */
async function readAfterThreeSeconds(messages: ChatMessage[]) {
  await act(async () => vi.advanceTimersByTime(3_000));
  await answerEveryRead(messages);
}

function findFirstMessage(chatKey: string) {
  return tellingAll(chatKey, () => readAfterThreeSeconds(failedFirst()));
}

test('words put back stay when a tab at the new chat finds the first message', async () => {
  const { waitingTab, other } = await putBackBesideWaitingTab();
  await findFirstMessage('9');
  for (const chat of [other, waitingTab]) {
    expect(chat.now).toMatchObject({ text: 'Leeks?', canSend: true, notice: undefined });
    expect(chat.now.files.map(({ file }) => file?.id)).toEqual(['8']);
  }
});

test.each([
  'a file is taken out',
  'the words are changed and written again',
  'the page is made anew',
])('words put back stay when %s', async (what) => {
  let { other } = await putBackBesideWaitingTab();
  if (what === 'a file is taken out') await other.remove('list-5.txt');
  if (what === 'the words are changed and written again') {
    other.type('Leeks? And');
    other.type('Leeks?');
  }
  if (what === 'the page is made anew') {
    other.unmount();
    other = openPage().openChat('9');
    await server.readChat.answer(ok(failedFirst()));
  }
  await findFirstMessage('9');
  expect(other.now.text).toBe('Leeks?');
  expect(createDrafts().read('9').text).toBe('Leeks?');
});

test('words put back stay when they were sent and refused before', async () => {
  const { other } = await putBackBesideWaitingTab();
  await other.send();
  await server.sendMessage.answer(refused(429, 'Too many requests'));
  await other.remove('list-5.txt');
  await findFirstMessage('9');
  expect(other.now.text).toBe('Leeks?');
});

test('words put back stay when the tab that finds the first message brings another file', async () => {
  const { waitingTab, other } = await putBackBesideWaitingTab();
  await waitingTab.add('list-6.txt');
  await getsThere('6');
  await findFirstMessage('9');
  expect(waitingTab.now.text).toBe('Leeks?');
  expect(other.now.text).toBe('Leeks?');
  expect(storedIds('9')?.toSorted()).toEqual(['6', '8']);
});

test.each(['as they are', 'changed and written again'])(
  'words put back stay with a file added after a try, %s',
  async (words) => {
    const { other } = await putBackBesideWaitingTab();
    await other.send();
    await server.sendMessage.answer(refused(429, 'Too many requests'));
    await other.add('list-6.txt');
    await getsThere('6');
    expect(createDrafts().read('9').parts).toHaveLength(2);
    if (words === 'changed and written again') {
      other.type('Leeks? And');
      other.type('Leeks?');
    }
    await findFirstMessage('9');
    expect(other.now.text).toBe('Leeks?');
    expect(storedIds('9')).toEqual(['8', '6']);
  },
);

test('the same words written after the box was emptied are no words put back', async () => {
  const { other } = await putBackBesideWaitingTab();
  await other.remove('list-5.txt');
  other.type('');
  other.type('Leeks?');
  await findFirstMessage('9');
  expect(other.now.text).toBe('');
});

test('words put back go when they arrive themselves', async () => {
  const { chat } = await afterFailure([five]);
  await editAgain(chat);
  await getsThere('8');
  await chat.send();
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(noConnection);
  await chat.remove('list-5.txt');
  expect(chat.now.text).toBe('Leeks?');
  await press(() => chat.now.readAgain());
  const arrivedAgain = sent('3', 'Leeks?', 'send-1', [file('8')]);
  await answerEveryRead([sent('1', 'Leeks?', 'first', [five]), reply('2', 'failed'), arrivedAgain]);
  expect(chat.now.text).toBe('');
});

test.each([[[]], [[five]]])(
  'a message heard of again from another tab goes as a new one: files %j',
  async (files: SentFile[]) => {
    const { chat } = await openWithDraft({ text: '' }, failedFirst(files));
    // Another tab got no answer to it and puts it in the box, which is then emptied.
    changeElsewhere('7', { text: 'Leeks?', files, sendId: 'send-1', choice: SONNET });
    chat.type('');
    for (const { name } of chat.now.files) await chat.remove(name);
    await editAgain(chat);
    for (const _ of files) await getsThere('8');
    // Written once more, it is no longer known as put back, and still no old message.
    for (const { name } of chat.now.files) await chat.remove(name);
    chat.type('');
    chat.type('Leeks?');
    await press(() => chat.now.readAgain());
    await answerEveryRead(failedFirst(files));
    expect(chat.now.text).toBe('Leeks?');
    sendIdsMade = 1;
    await chat.send();
    expect(messagesAsked()).toEqual([['Leeks?', 'send-2', []]]);
    await server.sendMessage.answer(ok('4'));
  },
);

test('a tab that gets no answer leaves the message that another tab has put back', async () => {
  createDrafts().write('7', { text: 'Leeks?' });
  const waitingTab = openPage().openChat('7');
  await server.readChat.answer(ok([]));
  await waitingTab.send();
  const other = openPage().openChat('7');
  await server.readChat.answer(ok(failedFirst([])));
  await editAgain(other);
  await server.sendMessage.answer(noConnection);
  await answerEveryRead(failedFirst([]));
  expect(createDrafts().read('7')).toMatchObject({ text: 'Leeks?', putBackFrom: 'send-1' });
  expect(waitingTab.now.text).toBe('Leeks?');
  await waitingTab.send();
  expect(messagesAsked()[1]).toEqual(['Leeks?', 'send-2', []]);
  await server.sendMessage.answer(ok('4'));
  await answerEveryRead(failedFirst([]));
});

/** The message stands in chat 7 and its reply failed, while the tab that sent it still waits. */
async function putBackBesideSendingTab(files: SentFile[]) {
  createDrafts().write('7', { text: 'Leeks?', files });
  const sendingTab = openPage().openChat('7');
  await server.readChat.answer(ok([]));
  await sendingTab.send();
  const other = openPage().openChat('7');
  await server.readChat.answer(ok(failedFirst(files)));
  await editAgain(other);
  return { sendingTab, other };
}

test.each(['on its way', 'there', 'taken out'])(
  'words put back stay when the tab that sent them first gets no answer, file %s',
  async (file) => {
    const { sendingTab, other } = await putBackBesideSendingTab([five]);
    if (file === 'there') await getsThere('8');
    if (file === 'taken out') await other.remove('list-5.txt');
    await tellingAll('7', () => server.sendMessage.answer(noConnection));
    await tellingAll('7', () => readAfterThreeSeconds(failedFirst()));
    if (file === 'on its way') await getsThere('8');
    expect(createDrafts().read('7').text).toBe('Leeks?');
    expect(other.now.text).toBe('Leeks?');
    expect(names(other)).toEqual(file === 'taken out' ? [] : ['list-5.txt there']);
    expect(sendingTab.now.text).toBe('Leeks?');
  },
);

test('a message put back in another tab is not told as not sent by the one that left', async () => {
  const { sendingTab } = await putBackBesideSendingTab([]);
  sendingTab.goTo('8');
  await server.sendMessage.answer(noConnection);
  expect(createDrafts().read('7')).toMatchObject({ text: 'Leeks?', putBackFrom: 'send-1' });
  expect(createDrafts().read('7').notSentUntold).toBeUndefined();
});

/** The message was put back, sent, and put back once more after its second reply failed too. */
async function putBackTwice(other: Chat, chatKey: string, files: SentFile[]) {
  await other.send();
  await server.sendMessage.answer(ok('4'));
  const again = files.length > 0 ? [file('8')] : [];
  const bothFailed = [
    ...failedFirst(files),
    sent('3', 'Leeks?', 'send-2', again),
    reply('4', 'failed'),
  ];
  await press(() => other.now.readAgain());
  await answerEveryRead(bothFailed);
  await editAgain(other);
  if (files.length > 0) await getsThere('12');
  expect(createDrafts().read(chatKey)).toMatchObject({ text: 'Leeks?', putBackFrom: 'send-2' });
  return bothFailed;
}

test.each([[[]], [[five]]])(
  'words put back twice stay when a tab at the new chat finds the first message: files %j',
  async (files: SentFile[]) => {
    const { waitingTab, other } = await putBackBesideWaitingTab(files);
    const bothFailed = await putBackTwice(other, '9', files);
    await tellingAll('9', () => readAfterThreeSeconds(bothFailed));
    expect(other.now.text).toBe('Leeks?');
    expect(waitingTab.now.text).toBe('Leeks?');
  },
);

test('words put back twice stay when the tab that sent them first gets no answer', async () => {
  const { sendingTab, other } = await putBackBesideSendingTab([five]);
  await getsThere('8');
  const [first] = server.sendMessage.waiting.splice(0, 1);
  const bothFailed = await putBackTwice(other, '7', [five]);
  if (first) server.sendMessage.waiting.push(first);
  await tellingAll('7', () => server.sendMessage.answer(noConnection));
  await tellingAll('7', () => readAfterThreeSeconds(bothFailed));
  for (const chat of [other, sendingTab]) expect(chat.now.text).toBe('Leeks?');
});

test('a message sent after the one put back leaves the box when it is found', async () => {
  const { other } = await putBackBesideWaitingTab();
  await other.send();
  await server.sendMessage.answer(noConnection);
  await server.readChat.answer(noConnection);
  await other.remove('list-5.txt');
  expect(other.now.text).toBe('Leeks?');
  const second = sent('3', 'Leeks?', 'send-2', [file('8')]);
  await press(() => other.now.readAgain());
  await answerEveryRead([...failedFirst(), second]);
  expect(other.now.text).toBe('');
});

test.each([1, 2])(
  'words put back %d times stay beside a file when a try is found late',
  async (times) => {
    const { sendingTab, other } = await putBackBesideSendingTab([five]);
    await getsThere('8');
    const [first] = server.sendMessage.waiting.splice(0, 1);
    const messages = times === 1 ? failedFirst() : await putBackTwice(other, '7', [five]);
    await other.send();
    await server.sendMessage.answer(refused(429, 'Too many requests'));
    await other.add('list-6.txt');
    await getsThere('6');
    expect(createDrafts().read('7').parts).toHaveLength(2);
    if (first) server.sendMessage.waiting.push(first);
    await tellingAll('7', () => server.sendMessage.answer(noConnection));
    await tellingAll('7', () => readAfterThreeSeconds(messages));
    for (const chat of [other, sendingTab]) expect(chat.now.text).toBe('Leeks?');
    expect(storedIds('7')).toEqual([times === 1 ? '8' : '12', '6']);
  },
);

test('words put back without their file stay beside another when the first try is found late', async () => {
  const { sendingTab, other } = await putBackBesideSendingTab([five]);
  await getsThere('8');
  await other.remove('list-5.txt');
  const [first] = server.sendMessage.waiting.splice(0, 1);
  await other.send();
  await server.sendMessage.answer(refused(429, 'Too many requests'));
  await other.add('list-6.txt');
  await getsThere('6');
  if (first) server.sendMessage.waiting.push(first);
  await tellingAll('7', () => server.sendMessage.answer(noConnection));
  await tellingAll('7', () => readAfterThreeSeconds(failedFirst()));
  for (const chat of [other, sendingTab]) expect(chat.now.text).toBe('Leeks?');
  expect(storedIds('7')).toEqual(['6']);
});

test('a tab that hears of words put back twice before it finds the first message has no news', async () => {
  const { sendingTab, other } = await putBackBesideSendingTab([five]);
  await getsThere('8');
  await tellingAll('7', () => server.sendMessage.answer(noConnection));
  const [read] = server.readChat.waiting.splice(0);
  const before = createDrafts().read('7');
  const bothFailed = await putBackTwice(other, '7', [five]);
  tellOfStored('7', before);
  sendingTab.onChatListChanged.mockClear();
  if (read) server.readChat.waiting.push(read);
  await readAfterThreeSeconds(bothFailed);
  expect(sendingTab.now.text).toBe('Leeks?');
  expect(sendingTab.onChatListChanged).not.toHaveBeenCalled();
});

test('another message without an answer joins the words put back', async () => {
  const { chat: sendingTab } = await openWithDraft({ text: '' }, failedFirst([]));
  const other = openPage().openChat('7');
  await server.readChat.answer(ok(failedFirst([])));
  sendIdsMade = 1;
  sendingTab.type('Rice?');
  await sendingTab.send();
  tellOfStored('7', { text: '' });
  other.type('');
  await editAgain(other);
  await tellingAll('7', () => server.sendMessage.answer(noConnection));
  for (const chat of [other, sendingTab]) expect(chat.now.text).toBe('Leeks?\nRice?');
});
