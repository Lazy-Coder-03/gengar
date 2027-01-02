import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { App, tellUploadLoginEnded } from './app.tsx';
import { createDrafts } from './drafts.ts';
import { createLoopsApiFake } from './loops-api-fake.ts';
import { createMeetingApiFake } from './meeting-api-fake.ts';
import { createMemoriesApiFake } from './memories-api-fake.ts';
import { type Prepared, preparedFile } from './picture.ts';
import { createPushApiFake } from './push-api-fake.ts';
import { createRemindersApiFake } from './reminders-api-fake.ts';
import type {
  Answer,
  Api,
  ChatMessage,
  ChatSummary,
  ReplyStreamListener,
  SentFile,
} from './types.ts';
import { createUploads } from './uploads.ts';

const loginEnded: Answer<never> = { ok: false, failure: { kind: 'login-ended' } };
const noConnection: Answer<never> = { ok: false, failure: { kind: 'no-connection' } };
const missing = refused(404, 'This chat does not exist');

const createdAt = '2026-01-05T09:30:00.000Z';
const FIVE = ['1.txt', '2.txt', '3.txt', '4.txt', '5.txt'];
const FULL = 'Remove a file first. A message takes 5.';
const TEXT_GOES = 'The text you have not sent goes too.';
const ALL_GOES = 'What you have not sent goes too.';

type Upload = {
  bytes: Blob;
  onProgress(percent: number): void;
  answer(given: Answer<Omit<SentFile, 'name'>>): Promise<void>;
  end: ReturnType<typeof vi.fn>;
};

const reload = vi.fn();
const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
const close = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
let api: ReturnType<typeof fakeApi>;
let streams: Record<string, ReplyStreamListener>;
// Every upload that was begun, in that order.
let uploads: Upload[];
// What the server holds, by chat id.
let messages: Record<string, ChatMessage[]>;
// The latest time that the clock of a test has shown.
let latestTime = 0;

beforeEach(() => {
  vi.useFakeTimers();
  // It starts at zero, and would come once more to the time after a dialog of an earlier test closed,
  // in which no press counts. A press has a time of the real clock, which says nothing here.
  vi.advanceTimersByTime(latestTime + 1000);
  vi.spyOn(Event.prototype, 'timeStamp', 'get').mockReturnValue(Number.POSITIVE_INFINITY);
  uploads = [];
  streams = {};
  messages = { '1': [message('Question 1')], '2': [message('Question 2')] };
  api = fakeApi();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  // jsdom has none of these.
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  HTMLElement.prototype.scrollIntoView = () => {};
  HTMLDialogElement.prototype.showModal = function show() {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function hide() {
    this.open = false;
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage() {},
  } as unknown as null);
  vi.stubGlobal('location', {
    reload,
    get pathname() {
      return document.location.pathname;
    },
  });
});

afterEach(() => {
  cleanup();
  latestTime = performance.now();
  reload.mockReset();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  restore('showModal', showModal);
  restore('close', close);
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

function restore(name: 'showModal' | 'close', original: PropertyDescriptor | undefined) {
  if (original) Object.defineProperty(HTMLDialogElement.prototype, name, original);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, name);
}

function ok<Value>(value: Value): Answer<Value> {
  return { ok: true, value };
}

function refused(status: number, sentence: string): Answer<never> {
  return { ok: false, failure: { kind: 'refused', status, sentence } };
}

function fakeApi() {
  const notAsked = async () => noConnection;
  return {
    checkLogin: vi.fn<Api['checkLogin']>(async () => ok(undefined)),
    listChats: vi.fn<Api['listChats']>(async () => ok([listed('1'), listed('2')])),
    readChat: vi.fn<Api['readChat']>(async (chatId) => {
      const held = messages[chatId];
      return held ? ok(held) : missing;
    }),
    createChat: vi.fn<Api['createChat']>(async () => {
      messages['3'] = [];
      return ok('3');
    }),
    sendMessage: vi.fn<Api['sendMessage']>(async (chatId, text, sendId, _choice, files) => {
      storeMessage(chatId, text, sendId, files);
      return ok('30');
    }),
    uploadFile: vi.fn<Api['uploadFile']>((bytes, onProgress) => {
      let settle = (_: Answer<Omit<SentFile, 'name'>>) => {};
      const answer = new Promise<Answer<Omit<SentFile, 'name'>>>((resolve) => {
        settle = resolve;
      });
      const end = vi.fn(() => settle(noConnection));
      uploads.push({
        bytes,
        onProgress: (percent) => act(() => onProgress(percent)),
        async answer(given) {
          settle(given);
          await settleAll();
        },
        end,
      });
      return { answer, end };
    }),
    deleteChat: vi.fn<Api['deleteChat']>(async (chatId) => {
      delete messages[chatId];
      return ok(undefined);
    }),
    readFile: vi.fn<Api['readFile']>(notAsked),
    archiveChat: vi.fn<Api['archiveChat']>(notAsked),
    unarchiveChat: vi.fn<Api['unarchiveChat']>(notAsked),
    clearChat: vi.fn<Api['clearChat']>(notAsked),
    compactChat: vi.fn<Api['compactChat']>(notAsked),
    readCredit: vi.fn<Api['readCredit']>(notAsked),
    readLastBackup: vi.fn<Api['readLastBackup']>(notAsked),
    stopReply: vi.fn<Api['stopReply']>(notAsked),
    decideCommand: vi.fn<Api['decideCommand']>(notAsked),
    explainCommand: vi.fn<Api['explainCommand']>(notAsked),
    listAlwaysAllowedCommands: vi.fn<Api['listAlwaysAllowedCommands']>(notAsked),
    removeAlwaysAllowedCommand: vi.fn<Api['removeAlwaysAllowedCommand']>(notAsked),
    readToolCall: vi.fn<Api['readToolCall']>(notAsked),
    explainToolCall: vi.fn<Api['explainToolCall']>(notAsked),
    readChatMemories: vi.fn<Api['readChatMemories']>(async () =>
      ok({ deleted: [], staying: [], olderVersionsNote: '' }),
    ),
    readMemorySaves: vi.fn<Api['readMemorySaves']>(notAsked),
    undoMemorySave: vi.fn<Api['undoMemorySave']>(notAsked),
    setMemoryPinned: vi.fn<Api['setMemoryPinned']>(notAsked),
  };
}

function listed(id: string): ChatSummary {
  const firstWords = `Question ${id}`;
  return {
    id,
    title: null,
    firstWords,
    beganWithFilesAlone: false,
    hasRunningReply: false,
    createdAt,
    archivedAt: null,
  };
}

function message(text: string, changes: Partial<ChatMessage> = {}): ChatMessage {
  const rest = { status: null, error: null, lastEventNumber: null, sendId: null, createdAt };
  const none = { files: [], toolCalls: [], commands: [] };
  const figures = { model: null, effort: null, costUsd: null, usage: null, contextUse: null };
  return { id: `of ${text}`, role: 'user', text, ...rest, ...none, ...figures, ...changes };
}

/** What the server keeps of a sent message, and the reply that it starts. */
function storeMessage(
  chatId: string,
  text: string,
  sendId: string,
  files: Pick<SentFile, 'id' | 'name'>[],
) {
  const stored = files.map(({ id, name }) => ({ ...answerFor(id), name }));
  const reply = message('', { id: '30', role: 'assistant', status: 'running', lastEventNumber: 0 });
  messages[chatId]?.push(message(text, { sendId, files: stored }), reply);
}

function answerFor(id: string): Omit<SentFile, 'name'> {
  return { id, mediaType: 'text/plain', sizeBytes: 21 };
}

function openStream(replyId: string, _after: number, listener: ReplyStreamListener) {
  streams[replyId] = listener;
  return () => {
    delete streams[replyId];
  };
}

/** Everything as the browser makes it anew: only what it stored is known. */
async function openPage(address: string, prepare?: (file: File) => Promise<Prepared>) {
  cleanup();
  history.replaceState(null, '', address);
  const drafts = createDrafts();
  const pageUploads = createUploads({
    api,
    drafts,
    prepare: prepare ?? (async (file) => ({ ok: true, bytes: file, name: file.name })),
    onLoginEnded: tellUploadLoginEnded,
  });
  render(
    <StrictMode>
      <App
        api={api}
        memoriesApi={createMemoriesApiFake()}
        remindersApi={createRemindersApiFake()}
        loopsApi={createLoopsApiFake()}
        pushApi={createPushApiFake()}
        meetingApi={createMeetingApiFake()}
        openReplyStream={openStream}
        drafts={drafts}
        uploads={pageUploads}
      />
    </StrictMode>,
  );
  await settleAll();
}

/** Lets every answer given so far arrive. */
async function settleAll() {
  await act(() => vi.advanceTimersByTimeAsync(0));
}

/** Longer than any pause in which the page takes no press, and than any row takes to close. */
async function waitForPresses() {
  await act(() => vi.advanceTimersByTimeAsync(900));
}

async function press(button: HTMLElement) {
  fireEvent.click(button);
  await settleAll();
}

async function goTo(address: string) {
  history.pushState(null, '', address);
  await act(async () => void window.dispatchEvent(new PopStateEvent('popstate')));
  await settleAll();
}

function filesNamed(names: string[]) {
  return names.map((name) => new File(['Two leeks, one onion.'], name));
}

function chooser() {
  return document.querySelector<HTMLInputElement>('input[type="file"]') as HTMLInputElement;
}

async function choose(...names: string[]) {
  fireEvent.change(chooser(), { target: { files: filesNamed(names) } });
  await settleAll();
}

/** Chooses them and lets the server take each, with the ids 10, 11 and so on. */
async function chooseAndGetThere(...names: string[]) {
  const begun = uploads.length;
  await choose(...names);
  for (const index of names.keys()) {
    await upload(begun + index).answer(ok(answerFor(`${10 + begun + index}`)));
  }
}

function upload(index: number): Upload {
  const begun = uploads[index];
  if (!begun) throw new Error(`Only ${uploads.length} uploads were begun`);
  return begun;
}

function filesButton() {
  return screen.getByRole('button', { name: 'Add files' });
}

function sendButton() {
  return screen.getByRole('button', { name: 'Send' });
}

function field() {
  return screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
}

function write(text: string) {
  fireEvent.change(field(), { target: { value: text } });
}

/** Each row of the box: the name, and how the file stands. */
function rows() {
  const items = document.querySelectorAll('.chosen-files-item:not([data-leaving])');
  return Array.from(items, (item) => {
    const name = item.querySelector('.chosen-files-name .visually-hidden')?.textContent;
    const state = item.querySelector(
      '.chosen-files-state, .chosen-files-failure > span:last-child',
    );
    return [name, state?.textContent?.replaceAll('\u00a0', ' ')];
  });
}

function notice() {
  return document.querySelector<HTMLElement>('.ledge-notice:not([data-closing])');
}

function noticeText() {
  return notice()?.querySelector('.ledge-notice-words')?.textContent;
}

function statusLine() {
  return document.querySelector('.frame > [role="status"]')?.textContent;
}

/** The names of the files each of the owner's messages shows. */
function sentNames() {
  return Array.from(document.querySelectorAll('article[data-role="user"]'), (article) =>
    within(article as HTMLElement)
      .queryAllByRole('link')
      .map((link) => link.getAttribute('download')),
  );
}

test('a chosen file is sent with the message', async () => {
  await openPage('/chats/1');
  write('What do I need?');
  await choose('leeks.txt');
  expect(rows()).toEqual([['leeks.txt', 'On its way']]);
  upload(0).onProgress(40);
  expect(rows()).toEqual([['leeks.txt', 'On its way, 40%']]);

  await press(sendButton());
  expect(api.sendMessage).not.toHaveBeenCalled();
  expect(noticeText()).toBe('Not sent: 1 file is still on its way.');
  expect(notice()?.dataset.tone).toBe('plain');

  await upload(0).answer(ok(answerFor('10')));
  expect(rows()).toEqual([['leeks.txt', 'Text, 21 bytes']]);
  expect(notice()).toBeNull();
  let answerSend = (_: Answer<string>) => {};
  api.sendMessage.mockImplementationOnce((chatId, text, sendId, _choice, files) => {
    storeMessage(chatId, text, sendId, files);
    return new Promise((resolve) => {
      answerSend = resolve;
    });
  });
  await press(sendButton());
  // From the press on, before any answer.
  expect(sentNames()).toEqual([[], ['leeks.txt']]);
  expect(rows()).toEqual([]);
  answerSend(ok('30'));
  await settleAll();
  const [sent] = api.sendMessage.mock.calls;
  expect([sent?.[0], sent?.[1], sent?.[4]]).toEqual([
    '1',
    'What do I need?',
    [{ ...answerFor('10'), name: 'leeks.txt' }],
  ]);

  await openPage('/chats/1');
  expect(sentNames()).toEqual([[], ['leeks.txt']]);
  expect(rows()).toEqual([]);
  expect(field().value).toBe('');
});

test('files alone are sent', async () => {
  await openPage('/');
  await chooseAndGetThere('leeks.txt', 'onions.txt');
  await press(sendButton());
  const [chatId, text, , , files] = api.sendMessage.mock.calls[0] ?? [];
  expect([chatId, text, files?.map(({ id }) => id)]).toEqual(['3', '', ['10', '11']]);
  expect(document.location.pathname).toBe('/chats/3');
  expect(sentNames()).toEqual([['leeks.txt', 'onions.txt']]);
  expect(document.querySelector('.messages-words')).toBeNull();
  expect(rows()).toEqual([]);

  await openPage('/chats/3');
  expect(sentNames()).toEqual([['leeks.txt', 'onions.txt']]);
});

test('a sent picture shows the drawing of the page, and after a reload the one of the server', async () => {
  const drawing = document.createElement('canvas');
  drawing.width = 48;
  await openPage('/chats/1', async () => ({
    ok: true,
    bytes: new Blob(['drawn again']),
    name: 'tree.jpg',
    drawing,
  }));
  await choose('tree.HEIC');
  await upload(0).answer(ok({ id: '10', mediaType: 'image/jpeg', sizeBytes: 2_100_000 }));
  // What was drawn again went up, not what was chosen.
  expect(await upload(0).bytes.text()).toBe('drawn again');
  await press(sendButton());
  const picture = screen.getByRole<HTMLCanvasElement>('img', { name: 'Picture tree.jpg' });
  expect([picture.tagName, picture.width]).toEqual(['CANVAS', 48]);
});

test('a press with five files', async () => {
  await openPage('/chats/1');
  const openChooser = vi.spyOn(chooser(), 'click');
  await chooseAndGetThere(...FIVE.slice(0, 4));
  await press(filesButton());
  expect(openChooser).toHaveBeenCalledOnce();
  expect(notice()).toBeNull();

  await choose('5.txt');
  await press(filesButton());
  expect(openChooser).toHaveBeenCalledOnce();
  expect(noticeText()).toBe(FULL);
  expect(notice()?.dataset.tone).toBe('plain');

  // It goes with the next letter, and with the next file taken out.
  write('W');
  expect(notice()).toBeNull();
  await press(filesButton());
  expect(noticeText()).toBe(FULL);
  // Why the message waits takes its place, and gives it back.
  await press(sendButton());
  expect(noticeText()).toBe('Not sent: 1 file is still on its way.');
  await press(filesButton());
  expect(noticeText()).toBe(FULL);
  await press(screen.getByRole('button', { name: 'Remove file 1, 1.txt' }));
  expect(notice()).toBeNull();
  await press(filesButton());
  expect(openChooser).toHaveBeenCalledTimes(2);
});

test('seven chosen, five added', async () => {
  await openPage('/chats/1');
  await choose(...FIVE, '6.txt', '7.txt');
  const twoLeft = '2 not added. A message takes 5 files.';
  expect(rows().map(([name]) => name)).toEqual(FIVE);
  expect(noticeText()).toBe(twoLeft);
  expect(notice()?.dataset.tone).toBe('plain');
  expect(statusLine()).toBe('5 files added');

  // What the files do by themselves is no change of the box.
  upload(0).onProgress(40);
  await upload(0).answer(ok(answerFor('10')));
  expect(noticeText()).toBe(twoLeft);

  // Files that failed count too.
  await upload(1).answer(noConnection);
  await choose('8.txt');
  expect(rows().map(([name]) => name)).toEqual(FIVE);
  expect(noticeText()).toBe('1 not added. A message takes 5 files.');
  expect(statusLine()).toBe('5 files added');
  write('W');
  expect(notice()).toBeNull();
});

test('a Stop that fails is told in place of the limit', async () => {
  await openPage('/chats/1');
  write('What do I need?');
  await press(sendButton());
  await choose(...FIVE, '6.txt', '7.txt');
  await waitForPresses();
  await press(screen.getByRole('button', { name: 'Stop' }));
  expect(api.stopReply).toHaveBeenCalledOnce();
  expect(noticeText()).toBe('Not stopped: no connection to the server. Press Stop to try again.');
});

test('a command goes without the files and leaves them', async () => {
  await openPage('/chats/1');
  await choose('leeks.txt');
  write('/context');
  await press(sendButton());
  expect(notice()).toBeNull();
  expect(screen.getByRole('dialog', { name: /context/i })).toBeDefined();
  expect(field().value).toBe('');
  expect(rows()).toEqual([['leeks.txt', 'On its way']]);
  expect(api.sendMessage).not.toHaveBeenCalled();
});

test('no file can be added before the chat has loaded', async () => {
  let answerRead = () => {};
  const isLetGo = new Promise<void>((resolve) => {
    answerRead = resolve;
  });
  api.readChat.mockImplementation(async () => {
    await isLetGo;
    return ok([message('Question 1')]);
  });
  await openPage('/chats/1');
  expect(screen.queryByRole('button', { name: 'Add files' })).toBeNull();
  answerRead();
  await settleAll();
  expect(filesButton()).toBeDefined();
});

test('files pasted into the field are added', async () => {
  await openPage('/chats/1');
  const clipboardData = { files: filesNamed(['shot.png']), getData: () => '' };
  fireEvent.paste(field(), { clipboardData });
  await settleAll();
  expect(rows()).toEqual([['shot.png', 'On its way']]);
  expect(statusLine()).toBe('1 file added');
});

function drag(
  type: 'dragover' | 'dragleave' | 'drop',
  names: string[],
  { folders = [] as string[], types = ['Files'], relatedTarget = null as Element | null } = {},
) {
  const items = names.map((name) => ({
    kind: 'file',
    getAsFile: () => new File([name], name),
    webkitGetAsEntry: () => ({ isDirectory: folders.includes(name) }),
  }));
  const dataTransfer = { types, items, dropEffect: 'uninitialized' };
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { dataTransfer, relatedTarget });
  act(() => void document.body.dispatchEvent(event));
  return { isTaken: event.defaultPrevented, effect: dataTransfer.dropEffect };
}

function saysDrop() {
  return screen.queryByText('Drop the files to add them to this message.') !== null;
}

test('files dropped beside the box are added', async () => {
  await openPage('/chats/1');
  expect(drag('dragover', [])).toEqual({ isTaken: true, effect: 'copy' });
  expect(saysDrop()).toBe(true);
  drag('dragleave', [], { relatedTarget: field() });
  expect(saysDrop()).toBe(true);
  drag('dragleave', []);
  expect(saysDrop()).toBe(false);
  drag('dragover', []);
  act(() => void document.body.dispatchEvent(new Event('pointermove', { bubbles: true })));
  expect(saysDrop()).toBe(false);

  drag('dragover', []);
  expect(drag('drop', ['1.txt', '2.txt']).isTaken).toBe(true);
  await settleAll();
  expect(saysDrop()).toBe(false);
  expect(rows()).toHaveLength(2);
  expect(document.activeElement).toBe(field());
});

test.each([
  ['New reminder', '/reminders', 'What'],
  ['New loop', '/loops', 'Name'],
])(
  'files dropped in a chat are added while the form of %s waits behind it',
  async (word, address, label) => {
    await openPage(address);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    fireEvent.click(screen.getByRole('button', { name: word }));
    fireEvent.change(screen.getByLabelText(label), { target: { value: 'Typed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back to chat' }));
    await settleAll();
    expect(document.querySelector('main [hidden]')).not.toBeNull();
    expect(drag('dragover', [])).toEqual({ isTaken: true, effect: 'copy' });
    drag('drop', ['1.txt']);
    await settleAll();
    expect(rows()).toHaveLength(1);
  },
);

test('a dropped folder says that it cannot be sent', async () => {
  await openPage('/chats/1', preparedFile);
  drag('drop', ['Recipes'], { folders: ['Recipes'] });
  await settleAll();
  expect(screen.getByText('A folder cannot be sent.')).toBeDefined();
  expect(uploads).toHaveLength(0);
});

test('a drop on a page that takes none does nothing and keeps the page', async () => {
  api.readChat.mockResolvedValue(noConnection);
  await openPage('/chats/1');
  expect(drag('dragover', [])).toEqual({ isTaken: true, effect: 'none' });
  expect(saysDrop()).toBe(false);
  expect(drag('drop', ['1.txt']).isTaken).toBe(true);
  await settleAll();
  expect(rows()).toHaveLength(0);
});

test('a drop under an open dialog does nothing and keeps the page', async () => {
  await openPage('/chats/1');
  await openBarMenu();
  expect(document.querySelector('dialog[open]')).not.toBeNull();
  expect(drag('dragover', [])).toEqual({ isTaken: true, effect: 'none' });
  expect(saysDrop()).toBe(false);
  expect(drag('drop', ['1.txt']).isTaken).toBe(true);
  await settleAll();
  expect(rows()).toHaveLength(0);
});

test('dragged text and a picture of the page itself stay with the browser', async () => {
  await openPage('/chats/1');
  expect(drag('dragover', [], { types: ['text/plain'] }).isTaken).toBe(false);
  expect(saysDrop()).toBe(false);
  act(() => void field().dispatchEvent(new Event('dragstart', { bubbles: true })));
  expect(drag('dragover', []).isTaken).toBe(false);
  act(() => void field().dispatchEvent(new Event('dragend', { bubbles: true })));
  expect(drag('dragover', []).isTaken).toBe(true);
});

test('files can be dropped after a drag whose element left the page', async () => {
  await openPage('/chats/1');
  const dragged = document.body.appendChild(document.createElement('a'));
  act(() => void dragged.dispatchEvent(new Event('dragstart', { bubbles: true })));
  dragged.remove();
  act(() => void dragged.dispatchEvent(new Event('dragend', { bubbles: true })));
  act(() => void document.body.dispatchEvent(new Event('pointermove', { bubbles: true })));
  drag('drop', ['1.txt']);
  await settleAll();
  expect(rows()).toHaveLength(1);
});

test('what the status line says of files', async () => {
  await openPage('/chats/1');
  await choose('leeks.txt', 'IMG_4212.jpg');
  expect(statusLine()).toBe('2 files added');
  await upload(0).answer(ok(answerFor('10')));
  expect(statusLine()).toBe('2 files added');
  await upload(1).answer(ok(answerFor('11')));
  expect(statusLine()).toBe('All files are there');
  await press(screen.getByRole('button', { name: 'Remove file 2, IMG_4212.jpg' }));
  expect(statusLine()).toBe('IMG_4212.jpg removed');
  await waitForPresses();

  // With a failed one not all are there, until it has gone up again.
  await choose('onions.txt', 'beans.txt');
  await upload(2).answer(noConnection);
  await upload(3).answer(ok(answerFor('13')));
  expect(statusLine()).toBe('2 files added');
  await press(screen.getByRole('button', { name: 'Try file 2 again, onions.txt' }));
  await upload(4).answer(ok(answerFor('14')));
  expect(statusLine()).toBe('All files are there');

  // Taken out before it was there, it leaves the others there, which is no news.
  await waitForPresses();
  await choose('peas.txt');
  await press(screen.getByRole('button', { name: 'Remove file 4, peas.txt' }));
  expect(statusLine()).toBe('peas.txt removed');
  expect(upload(5).end).toHaveBeenCalled();
});

test('the same act twice in a row is said twice, unless something else was said since', async () => {
  const wait = (milliseconds: number) => act(() => vi.advanceTimersByTimeAsync(milliseconds));
  await openPage('/chats/1');
  await choose('image.png');
  await choose('image.png');
  // Empty first, for long enough that the same words are heard as new ones.
  expect(statusLine()).toBe('');
  await wait(100);
  expect(statusLine()).toBe('1 file added');
  await choose('image.png');
  // Said just as the empty time ends, before it is drawn.
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: 'Remove file 3, image.png' }));
    vi.advanceTimersByTime(100);
  });
  expect(statusLine()).toBe('image.png removed');

  await waitForPresses();
  write('/');
  await wait(450); // the number of commands is said 50 ms later
  await press(screen.getByRole('button', { name: 'Remove file 2, image.png' }));
  expect(statusLine()).toBe('');
  await wait(50);
  expect(statusLine()).toMatch(/commands$/);
  await wait(100);
  expect(statusLine()).toMatch(/commands$/);
});

test('a file that the server lost is said to be there again', async () => {
  await openPage('/chats/1');
  await chooseAndGetThere('leeks.txt');
  const notFree = 'A file of this message does not exist or already belongs to a message';
  api.sendMessage.mockResolvedValueOnce(refused(409, notFree));
  api.readFile.mockResolvedValue(refused(404, 'This file does not exist'));
  await press(sendButton());
  await upload(1).answer(ok(answerFor('11')));
  // Empty first, and then said anew.
  expect(statusLine()).toBe('');
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(statusLine()).toBe('All files are there');
});

test('the last file taken out gives the focus to Files, and its name is said with codes', async () => {
  await openPage('/chats/1');
  await chooseAndGetThere('a\u202egnp.exe');
  const remove = screen.getByRole('button', { name: 'Remove file 1, a[U+202E]gnp.exe' });
  remove.focus();
  await press(remove);
  expect(document.activeElement).toBe(filesButton());
  expect(statusLine()).toBe('a[U+202E]gnp.exe removed');
});

test.each(['/chats/1', '/'])(
  'files chosen after another chat was opened go to the chat of the press: %s',
  async (address) => {
    await openPage(address);
    await press(filesButton());
    await goTo('/chats/2');
    await choose(...FIVE, '6.txt');
    expect(rows()).toEqual([]);
    expect(statusLine()).toBe('');
    expect(notice()).toBeNull();

    await goTo(address);
    expect(rows()).toHaveLength(5);
    expect(noticeText()).toBe('1 not added. A message takes 5 files.');
    await goTo('/chats/2');
    await goTo(address);
    expect(notice()).toBeNull();
  },
);

async function openQuestion(openMenu: () => Promise<void>) {
  await waitForPresses();
  await openMenu();
  await waitForPresses();
  const menu = document.querySelector<HTMLElement>('.chat-menu[open]') as HTMLElement;
  await press(within(menu).getByRole('button', { name: 'Delete' }));
  await waitForPresses();
  return within(document.querySelector<HTMLElement>('.delete-question[open]') as HTMLElement);
}

function openBarMenu() {
  return press(screen.getByRole('button', { name: 'Menu for this chat' }));
}

async function openMenuOfRow(name: string) {
  await press(screen.getByRole('button', { name: 'Open the chat list' }));
  const drawer = within(screen.getByRole('dialog', { name: 'Chat list' }));
  await waitForPresses();
  await press(drawer.getByRole('button', { name: `Menu for ${name}` }));
}

test.each([
  ['on its way', false, ''],
  ['there', true, 'And these?'],
])('the delete question with unsent files: %s', async (_, isThere, text) => {
  await openPage('/chats/1');
  if (isThere) await chooseAndGetThere('leeks.txt');
  else await choose('leeks.txt');
  write(text);
  const open = await openQuestion(openBarMenu);
  expect(open.getByText(ALL_GOES)).toBeDefined();
  expect(open.queryByText(TEXT_GOES)).toBeNull();
  await press(open.getByRole('button', { name: 'Keep' }));

  await waitForPresses();
  await goTo('/chats/2');
  const fromRow = await openQuestion(() => openMenuOfRow('Question 1'));
  expect(fromRow.getByText(ALL_GOES)).toBeDefined();
  expect(fromRow.queryByText(TEXT_GOES)).toBeNull();
  await press(fromRow.getByRole('button', { name: 'Delete' }));
  await waitForPresses();
  expect(api.deleteChat).toHaveBeenCalledWith('1', {
    deletedMemoryIds: [],
    keptMemoryIds: [],
    pinnedMemoryIds: [],
  });
  if (!isThere) expect(upload(0).end).toHaveBeenCalled();
  expect(Object.keys(localStorage).filter((key) => /draft\.1$|filesNotThere/.test(key))).toEqual(
    [],
  );
});

test('the delete question tells of a file that another tab uploads', async () => {
  await openPage('/chats/2');
  const name = { chatKey: '1', name: 'leeks.txt', chosenAt: 1 };
  localStorage.setItem('gengar.filesNotThere.other', JSON.stringify(name));
  const open = await openQuestion(() => openMenuOfRow('Question 1'));
  expect(open.getByText(ALL_GOES)).toBeDefined();
});

test('the login ends during an upload', async () => {
  await openPage('/chats/1');
  write('What do I need?');
  await choose('leeks.txt', 'onions.txt');
  await upload(0).answer(loginEnded);
  expect(reload).toHaveBeenCalledOnce();
  expect(uploads).toHaveLength(1);

  await openPage('/chats/1');
  const lost = 'Did not arrive. Choose it again.';
  expect(rows()).toEqual([
    ['leeks.txt', lost],
    ['onions.txt', lost],
  ]);
  expect(field().value).toBe('What do I need?');
  expect(document.querySelector('.chosen-files [role="alert"]')).toBeNull();
  await press(sendButton());
  expect(noticeText()).toBe('Not sent: 2 files did not get there. Their rows say why.');
  expect(api.sendMessage).not.toHaveBeenCalled();

  // Refused again after the reload, it is told and does not loop.
  await press(screen.getByRole('button', { name: 'Remove file 1, leeks.txt' }));
  await choose('leeks.txt');
  await upload(1).answer(loginEnded);
  expect(reload).toHaveBeenCalledOnce();
  expect(noticeText()).toBe('Your login has ended.');
});

test('what is pressed at the files takes the place of the ended login', async () => {
  const ended = 'Your login has ended.';
  await openPage('/chats/1');
  sessionStorage.setItem('gengar.loginReload', 'yes');
  await choose('1.txt', '2.txt');
  await upload(0).answer(noConnection);
  await upload(1).answer(loginEnded);
  expect(noticeText()).toBe(ended);
  await press(sendButton());
  expect(noticeText()).toBe('Not sent: 2 files did not get there. Their rows say why.');

  await choose('3.txt', '4.txt');
  await upload(2).answer(loginEnded);
  expect(noticeText()).toBe(ended);
  // Each of these asks the server again, or changes the box.
  await press(screen.getByRole('button', { name: 'Try file 1 again, 1.txt' }));
  expect(notice()).toBeNull();
  await upload(3).answer(loginEnded);
  expect(noticeText()).toBe(ended);
  await choose('5.txt');
  expect(notice()).toBeNull();
  await upload(4).answer(loginEnded);
  expect(noticeText()).toBe(ended);
  await press(screen.getByRole('button', { name: 'Remove file 5, 5.txt' }));
  expect(notice()).toBeNull();

  await choose('5.txt');
  await upload(5).answer(loginEnded);
  expect(noticeText()).toBe(ended);
  await press(filesButton());
  expect(noticeText()).toBe(FULL);
});

test('why a message waits comes before how it goes again', async () => {
  const choice = { model: 'opus', effort: 'high' };
  const tried = { text: 'What do I need?', sendId: 'tried', choice };
  localStorage.setItem('gengar.draft.1', JSON.stringify(tried));
  await openPage('/chats/1');
  await press(screen.getByRole('button', { name: /^Model and effort/ }));
  await waitForPresses();
  await press(screen.getByRole('radio', { name: 'Haiku' }));
  await waitForPresses();
  const goesAgain =
    'This message goes again with Opus, high. Haiku, high counts from the next one.';
  expect(noticeText()).toBe(goesAgain);
  await choose('leeks.txt');
  expect(noticeText()).toBe(goesAgain);
  await press(sendButton());
  expect(noticeText()).toBe('Not sent: 1 file is still on its way.');
});

test('a refused file keeps the words', async () => {
  await openPage('/chats/1');
  write('What do I need?');
  await choose('leeks.bin');
  const sentence = 'Only pictures, PDF files and plain text can be sent';
  await upload(0).answer(refused(415, sentence));
  expect(rows()).toEqual([['leeks.bin', `${sentence}.`]]);
  expect(field().value).toBe('What do I need?');
  expect(screen.queryByRole('button', { name: /^Try file/ })).toBeNull();
  await press(sendButton());
  expect(noticeText()).toBe('Not sent: 1 file did not get there. Its row says why.');
  expect(api.sendMessage).not.toHaveBeenCalled();

  await press(screen.getByRole('button', { name: 'Remove file 1, leeks.bin' }));
  await press(sendButton());
  expect(api.sendMessage.mock.calls[0]?.[1]).toBe('What do I need?');
  expect(api.sendMessage.mock.calls[0]?.[4]).toEqual([]);
});

test("a chat left before the upload's answer", async () => {
  await openPage('/chats/1');
  write('What do I need?');
  await choose('leeks.txt', 'onions.txt');
  await goTo('/chats/2');
  await upload(0).answer(ok(answerFor('10')));
  await upload(1).answer(noConnection);
  // Neither the file nor its failure is told in the other chat.
  expect(rows()).toEqual([]);
  expect(statusLine()).toBe('');
  expect(notice()).toBeNull();
  write('A question of its own');
  await press(sendButton());
  expect(api.sendMessage.mock.calls[0]?.[0]).toBe('2');
  expect(api.sendMessage.mock.calls[0]?.[4]).toEqual([]);

  await goTo('/chats/1');
  expect(field().value).toBe('What do I need?');
  expect(rows()).toEqual([
    ['leeks.txt', 'Text, 21 bytes'],
    ['onions.txt', 'No answer from the server.'],
  ]);
  await press(sendButton());
  expect(api.sendMessage).toHaveBeenCalledOnce();
  await press(screen.getByRole('button', { name: 'Try file 2 again, onions.txt' }));
  await upload(2).answer(ok(answerFor('12')));
  await waitForPresses();
  await press(sendButton());
  const [chatId, text, , , files] = api.sendMessage.mock.calls[1] ?? [];
  expect([chatId, text, files?.map(({ id }) => id)]).toEqual([
    '1',
    'What do I need?',
    ['10', '12'],
  ]);
});

test.each([true, false])(
  "the page made anew before the send's answer: arrived %s",
  async (hasArrived) => {
    await openPage('/chats/1');
    await chooseAndGetThere('leeks.txt');
    write('What do I need?');
    api.sendMessage.mockImplementationOnce((chatId, text, sendId, _choice, files) => {
      if (hasArrived) storeMessage(chatId, text, sendId, files);
      return new Promise(() => {});
    });
    await press(sendButton());
    const firstTry = api.sendMessage.mock.calls[0];

    await openPage('/chats/1');
    if (hasArrived) {
      expect(sentNames()).toEqual([[], ['leeks.txt']]);
      expect(rows()).toEqual([]);
      expect(field().value).toBe('');
      return;
    }
    expect(sentNames()).toEqual([[]]);
    expect(rows()).toEqual([['leeks.txt', 'Text, 21 bytes']]);
    expect(field().value).toBe('What do I need?');
    await press(sendButton());
    const secondTry = api.sendMessage.mock.calls[1];
    // The server knows the message by both.
    expect([secondTry?.[2], secondTry?.[4]]).toEqual([firstTry?.[2], firstTry?.[4]]);
  },
);

test.each([
  ['Files', () => filesButton()],
  ['a row', () => screen.getByRole('button', { name: 'Remove file 1, leeks.txt' })],
])('the focus on %s goes to the messages when the chat is gone', async (_, focused) => {
  await openPage('/chats/1');
  await chooseAndGetThere('leeks.txt');
  focused().focus();
  delete messages['1'];
  api.listChats.mockResolvedValue(ok([listed('2')]));
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
  await settleAll();
  expect(screen.getByText('This chat was deleted.')).toBeDefined();
  expect(document.activeElement).toBe(document.querySelector('.message-list'));
});

// Sending again after a reply that failed

const NOT_EMPTY = 'The message box is not empty. Send what is in it first, or empty it.';

/** Chat 1, whose reply to a message with these files failed. */
async function openAfterFailure(...ids: string[]) {
  const files = ids.map((id) => ({ ...answerFor(id), name: `list-${id}.txt` }));
  const failed = { id: '9', role: 'assistant', status: 'failed', error: 'The model is busy' };
  messages['1'] = [
    message('What do I need?', { id: '8', sendId: 'first', files }),
    message('', failed as Partial<ChatMessage>),
  ];
  api.readFile.mockImplementation(async (id) => ok(new Blob([`the bytes of ${id}`])));
  await openPage('/chats/1');
}

function editAgainButton() {
  return screen.getByRole('button', { name: 'Edit and send again' });
}

test('Edit and send again puts the message in the box', async () => {
  await openAfterFailure('4', '5');
  editAgainButton().focus();
  fireEvent.click(editAgainButton());
  // Within the press, or a phone opens no keyboard.
  expect(document.activeElement).toBe(field());
  expect(field().value).toBe('What do I need?');
  expect(rows()).toEqual([
    ['list-4.txt', 'Getting ready'],
    ['list-5.txt', 'Getting ready'],
  ]);
  expect(statusLine()).toBe('The message is in the box again.');
  await settleAll();
  expect(await upload(0).bytes.text()).toBe('the bytes of 4');
  await upload(0).answer(ok(answerFor('10')));
  await upload(1).answer(ok(answerFor('11')));
  expect(statusLine()).toBe('All files are there');
  expect(sentNames()).toEqual([['list-4.txt', 'list-5.txt']]);
  expect(api.sendMessage).not.toHaveBeenCalled();
});

test('it is sent as a new message', async () => {
  await openAfterFailure('4');
  await press(editAgainButton());
  await upload(0).answer(ok(answerFor('10')));
  await press(sendButton());
  expect(api.sendMessage).toHaveBeenCalledOnce();
  const [chatId, text, sendId, , files] = api.sendMessage.mock.calls[0] ?? [];
  expect([chatId, text, files]).toEqual([
    '1',
    'What do I need?',
    [{ ...answerFor('10'), name: 'list-4.txt' }],
  ]);
  expect(sendId).not.toBe('first');
  // The first one stays with its failure, and only the last message can be sent again.
  expect(sentNames()).toEqual([['list-4.txt'], ['list-4.txt']]);
  expect(screen.getByRole('alert').textContent).toBe('No reply. The model is busy.');
  expect(screen.queryByRole('button', { name: 'Edit and send again' })).toBeNull();
  expect(field().value).toBe('');
  act(() => streams['30']?.onFinished({ status: 'failed', error: 'Busy', saved: true }));
  expect(screen.getAllByRole('button', { name: 'Edit and send again' })).toHaveLength(1);
});

test('with something in the box the press only tells', async () => {
  await openAfterFailure('4');
  write('And for two?');
  editAgainButton().focus();
  await press(editAgainButton());
  expect(noticeText()).toBe(NOT_EMPTY);
  expect(notice()?.dataset.tone).toBe('plain');
  expect(field().value).toBe('And for two?');
  expect(rows()).toEqual([]);
  expect(statusLine()).toBe('');
  expect(document.activeElement).toBe(editAgainButton());
  expect(api.readFile).not.toHaveBeenCalled();
  write('');
  expect(notice()).toBeNull();
});

test('why the press only tells comes before every other notice', async () => {
  const choice = { model: 'opus', effort: 'high' };
  const tried = { text: 'And for two?', sendId: 'tried', choice };
  localStorage.setItem('gengar.draft.1', JSON.stringify(tried));
  await openAfterFailure();
  await press(screen.getByRole('button', { name: /^Model and effort/ }));
  await waitForPresses();
  await press(screen.getByRole('radio', { name: 'Haiku' }));
  await waitForPresses();
  expect(noticeText()).toMatch(/^This message goes again with Opus/);
  await press(editAgainButton());
  expect(noticeText()).toBe(NOT_EMPTY);
  await choose('1.txt', '2.txt', '3.txt', '4.txt', '5.txt', '6.txt');
  expect(noticeText()).toBe('1 not added. A message takes 5 files.');
  await waitForPresses();
  await press(editAgainButton());
  expect(noticeText()).toBe(NOT_EMPTY);
});

test('a message put back twice is told twice', async () => {
  await openAfterFailure();
  await press(editAgainButton());
  write('');
  await choose('1.txt');
  await press(screen.getByRole('button', { name: 'Remove file 1, 1.txt' }));
  expect(statusLine()).toBe('1.txt removed');
  await waitForPresses();
  await press(editAgainButton());
  expect(statusLine()).toBe('The message is in the box again.');
});

test('a failed reply that answers no message has no button', async () => {
  await openAfterFailure();
  const failed = { id: '11', role: 'assistant', status: 'failed' };
  messages['1']?.push(message('', failed as Partial<ChatMessage>));
  await openPage('/chats/1');
  expect(screen.getAllByRole('alert')).toHaveLength(2);
  expect(screen.queryByRole('button', { name: 'Edit and send again' })).toBeNull();
});

test('Edit and send again takes the place of the ended login', async () => {
  await openAfterFailure();
  sessionStorage.setItem('gengar.loginReload', 'yes');
  await choose('1.txt');
  await upload(0).answer(loginEnded);
  expect(noticeText()).toBe('Your login has ended.');
  await press(editAgainButton());
  expect(noticeText()).toBe(NOT_EMPTY);
});

test('chosen files and their uploads go on behind the memories', async () => {
  await openPage('/chats/1');
  await choose('leeks.txt', 'onions.txt');
  await goTo('/memories');
  expect(rows()).toEqual([]);
  expect(statusLine()).toBe('');
  await upload(0).answer(ok(answerFor('10')));
  await upload(1).answer(ok(answerFor('11')));
  expect(statusLine()).toBe('');

  await press(screen.getByRole('button', { name: 'Back to chat' }));
  expect(rows().map(([name]) => name)).toEqual(['leeks.txt', 'onions.txt']);
  expect(statusLine()).toBe('All files are there');
  expect(uploads).toHaveLength(2);
  await waitForPresses();
  await press(sendButton());
  expect(sentNames().at(-1)).toEqual(['leeks.txt', 'onions.txt']);
});
