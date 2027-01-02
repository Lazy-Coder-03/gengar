import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { App, tellUploadLoginEnded } from './app.tsx';
import { createDrafts } from './drafts.ts';
import { loopStep, madeAnswer } from './loop-line-test-answers.ts';
import { createLoopsApiFake, loop, loopRow, loopsList, run, runRow } from './loops-api-fake.ts';
import {
  chatMeeting,
  createMeetingApiFake,
  meetingPoint,
  NEWER_LIST,
  pointRefused,
} from './meeting-api-fake.ts';
import {
  allMemories,
  changedMeanwhile,
  correctedGone,
  correctionRefused,
  createMemoriesApiFake,
  memoryMissing,
  memoryRow,
  oneMemory,
  pinRefused,
  replacedMeanwhile,
} from './memories-api-fake.ts';
import type { AllMemories, MemoryRow, OneMemory } from './memories-types.ts';
import { memorySave } from './memory-saves-test-answers.ts';
import { FIRST_CHOICE } from './model-choice.ts';
import { createPushApiFake, PUBLIC_KEY } from './push-api-fake.ts';
import { installPushBrowser, removePushBrowser } from './push-device-fake.ts';
import { reminderStep, setAnswer } from './reminder-line-test-answers.ts';
import {
  createRemindersApiFake,
  electrician,
  oven,
  plants,
  remindersList,
} from './reminders-api-fake.ts';
import type { Reminder, RemindersList } from './reminders-types.ts';
import type {
  Answer,
  Api,
  ChatMemory,
  ChatMemoryLists,
  ChatMessage,
  ChatSummary,
  Choice,
  Command,
  MemorySave,
  ReplyStreamListener,
  ShownMessage,
  ToolCall,
} from './types.ts';
import { createUploads } from './uploads.ts';

const markdown = vi.hoisted(() => ({ parsed: [] as string[] }));

// Counts what is parsed, and parses it all the same.
vi.mock('react-markdown', async (importOriginal) => {
  const original = await importOriginal<typeof import('react-markdown')>();
  function CountedMarkdown(props: Parameters<typeof original.default>[0]) {
    markdown.parsed.push(props.children ?? '');
    return original.default(props);
  }
  return { ...original, default: CountedMarkdown };
});

const modelControl = vi.hoisted(() => ({ timesDrawn: 0 }));

// Counts how often the control puts its words together, which it does at each drawing.
vi.mock('./model-choice.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./model-choice.ts')>();
  function choiceWords(choice: Choice) {
    modelControl.timesDrawn += 1;
    return original.choiceWords(choice);
  }
  return { ...original, choiceWords };
});

const contextControl = vi.hoisted(() => ({ timesDrawn: 0 }));

// The control words its share at each drawing, and so does the sheet of context and cost.
vi.mock('./figure-words.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./figure-words.ts')>();
  function percent(part: number, whole: number) {
    contextControl.timesDrawn += 1;
    return original.percent(part, whole);
  }
  return { ...original, percent };
});

const commandRows = vi.hoisted(() => ({ timesDrawn: 0 }));

// A row reads its words at each drawing, and nothing else does.
vi.mock('./commands.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./commands.ts')>();
  for (const row of original.COMMANDS) {
    const { words } = row;
    Object.defineProperty(row, 'words', {
      get() {
        commandRows.timesDrawn += 1;
        return words;
      },
    });
  }
  return original;
});

const drawnTexts = vi.hoisted(() => [] as string[]);

// Tells which texts of the agent and the owner are drawn, and draws them all the same.
vi.mock('./shown-characters.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./shown-characters.ts')>();
  function withCodes(text: string) {
    drawnTexts.push(text);
    return original.withCodes(text);
  }
  return { ...original, withCodes };
});

const loginEnded: Answer<never> = { ok: false, failure: { kind: 'login-ended' } };
const noConnection: Answer<never> = { ok: false, failure: { kind: 'no-connection' } };
const missing: Answer<never> = {
  ok: false,
  failure: { kind: 'refused', status: 404, sentence: 'This chat does not exist' },
};

const createdAt = '2026-01-05T09:30:00.000Z';
const chats: ChatSummary[] = [
  {
    id: '1',
    title: null,
    firstWords: 'Repot the fern',
    beganWithFilesAlone: false,
    hasRunningReply: false,
    createdAt,
    archivedAt: null,
  },
  {
    id: '2',
    title: null,
    firstWords: 'Build a kite',
    beganWithFilesAlone: false,
    hasRunningReply: false,
    createdAt,
    archivedAt: null,
  },
];

const reload = vi.fn();
const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
const close = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
let isDesktop = false;
let api: ReturnType<typeof fakeApi>;
let memoriesApi: ReturnType<typeof createMemoriesApiFake>;
let remindersApi: ReturnType<typeof createRemindersApiFake>;
let loopsApi: ReturnType<typeof createLoopsApiFake>;
let pushApi: ReturnType<typeof createPushApiFake>;
let meetingApi: ReturnType<typeof createMeetingApiFake>;
let streams: Record<string, ReplyStreamListener>;
// The latest time that the clock of a test has shown.
let latestTime = 0;
const realNow = performance.now.bind(performance);

/**
 * The page counts no press for a moment after a dialog, and remembers that moment across tests. A test
 * that holds the clock ends ahead of the real time, which would reach that moment in a later test.
 */
function startAfterEarlierTests() {
  const ahead = Math.max(0, latestTime + 1000 - realNow());
  vi.spyOn(performance, 'now').mockImplementation(() => realNow() + ahead);
}

beforeEach(() => {
  startAfterEarlierTests();
  isDesktop = false;
  api = fakeApi();
  memoriesApi = createMemoriesApiFake();
  remindersApi = createRemindersApiFake();
  loopsApi = createLoopsApiFake();
  pushApi = createPushApiFake();
  meetingApi = createMeetingApiFake();
  streams = {};
  markdown.parsed = [];
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  // jsdom has none of these.
  vi.stubGlobal('matchMedia', (query: string) =>
    Object.assign(new EventTarget(), { matches: query === '(min-width: 56.25em)' && isDesktop }),
  );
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
  // jsdom cannot reload. The address stays the real one.
  vi.stubGlobal('location', {
    reload,
    get pathname() {
      return document.location.pathname;
    },
  });
});

afterEach(() => {
  // The page closes its dialog as it goes, so it goes before what jsdom lacks.
  cleanup();
  latestTime = Math.max(latestTime, performance.now());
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

function fakeApi() {
  return {
    checkLogin: vi.fn<Api['checkLogin']>(async () => ok(undefined)),
    listChats: vi.fn<Api['listChats']>(async () => ok([...madeChats(), ...chats])),
    readChat: vi.fn<Api['readChat']>(async (chatId) =>
      ok([message('user', `Question ${chatId}`), message('assistant', `Answer ${chatId}`)]),
    ),
    createChat: vi.fn<Api['createChat']>(async () => ok('3')),
    archiveChat: vi.fn<Api['archiveChat']>(async () => ok(undefined)),
    unarchiveChat: vi.fn<Api['unarchiveChat']>(async () => ok(undefined)),
    deleteChat: vi.fn<Api['deleteChat']>(async () => ok(undefined)),
    clearChat: vi.fn<Api['clearChat']>(async () => ok(undefined)),
    compactChat: vi.fn<Api['compactChat']>(async () => ok('31')),
    readCredit: vi.fn<Api['readCredit']>(async () => noConnection),
    readLastBackup: vi.fn<Api['readLastBackup']>(async () => noConnection),
    sendMessage: vi.fn<Api['sendMessage']>(async () => ok('30')),
    uploadFile: vi.fn<Api['uploadFile']>(() => ({
      answer: Promise.resolve(noConnection),
      end() {},
    })),
    readFile: vi.fn<Api['readFile']>(async () => noConnection),
    stopReply: vi.fn<Api['stopReply']>(async () => ok(undefined)),
    decideCommand: vi.fn<Api['decideCommand']>(async () => ok(undefined)),
    explainCommand: vi.fn<Api['explainCommand']>(async () => ok('Deletes old.txt.')),
    listAlwaysAllowedCommands: vi.fn<Api['listAlwaysAllowedCommands']>(async () => ok([])),
    removeAlwaysAllowedCommand: vi.fn<Api['removeAlwaysAllowedCommand']>(async () => ok(undefined)),
    readToolCall: vi.fn<Api['readToolCall']>(async () => noConnection),
    explainToolCall: vi.fn<Api['explainToolCall']>(async () => ok('Deletes old.txt.')),
    readChatMemories: vi.fn<Api['readChatMemories']>(async () =>
      ok({ deleted: [], staying: [], olderVersionsNote: '' }),
    ),
    readMemorySaves: vi.fn<Api['readMemorySaves']>(async () => ok([])),
    undoMemorySave: vi.fn<Api['undoMemorySave']>(async () => ok(undefined)),
    setMemoryPinned: vi.fn<Api['setMemoryPinned']>(async () => ok(undefined)),
  };
}

/** As the server lists it, the chat made here once it has its first message. */
function madeChats(): ChatSummary[] {
  const first = api.sendMessage.mock.calls.find(([chatId]) => chatId === '3');
  if (!first) return [];
  const [id, firstWords] = first;
  return [
    {
      id,
      title: null,
      firstWords,
      beganWithFilesAlone: false,
      hasRunningReply: false,
      createdAt,
      archivedAt: null,
    },
  ];
}

function message(
  role: ShownMessage['role'],
  text: string,
  changes: Partial<ChatMessage> = {},
): ChatMessage {
  const status = role === 'assistant' ? 'done' : null;
  const rest = { status, error: null, lastEventNumber: null, sendId: null, createdAt } as const;
  const none = { files: [], toolCalls: [], commands: [] };
  const read = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  // The server gives a usage with each cost that is not an estimate.
  const usage = typeof changes.costUsd === 'number' ? read : null;
  const figures = { model: null, effort: null, costUsd: null, usage, contextUse: null };
  return { id: `${role} ${text}`, role, text, ...rest, ...none, ...figures, ...changes };
}

function openStream(replyId: string, _after: number, listener: ReplyStreamListener) {
  streams[replyId] = listener;
  return () => {
    delete streams[replyId];
  };
}

function stream(replyId: string): ReplyStreamListener {
  const listener = streams[replyId];
  if (!listener) throw new Error(`No stream of reply ${replyId} is open`);
  return listener;
}

async function openPage(address?: string) {
  if (address) history.replaceState(null, '', address);
  const drafts = createDrafts();
  const uploads = createUploads({ api, drafts, onLoginEnded: tellUploadLoginEnded });
  const view = render(
    <StrictMode>
      <App
        api={api}
        memoriesApi={memoriesApi}
        remindersApi={remindersApi}
        loopsApi={loopsApi}
        pushApi={pushApi}
        meetingApi={meetingApi}
        openReplyStream={openStream}
        drafts={drafts}
        uploads={uploads}
      />
    </StrictMode>,
  );
  await settle();
  return view;
}

/** Lets every answer given so far arrive. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve));
  });
}

/** The ledge's button ignores presses for a moment after its meaning changed. */
async function waitForButton() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 450));
  });
}

async function press(button: HTMLElement) {
  fireEvent.click(button);
  await settle();
}

async function sendText(text: string) {
  fireEvent.change(field(), { target: { value: text } });
  await press(screen.getByRole('button', { name: 'Send' }));
}

async function openDrawer() {
  await press(screen.getByRole('button', { name: 'Open the chat list' }));
  return within(screen.getByRole('dialog', { name: 'Chat list' }));
}

function drawerIsOpen() {
  return screen.queryByRole('dialog') !== null;
}

function field() {
  return screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
}

function title() {
  return screen.getByRole('heading', { level: 1 }).textContent;
}

/** A notice that is closing is no alert any more. */
function loginNotice() {
  const alerts = screen.queryAllByRole('alert');
  return alerts.find((alert) => alert.textContent?.includes('Your login has ended.')) ?? null;
}

function shownMessages() {
  return screen.queryAllByRole('article').map((article) => article.textContent);
}

test('a loaded message shows its files', async () => {
  const picture = { id: '7', name: 'tree.jpg', mediaType: 'image/jpeg', sizeBytes: 2_100_000 };
  const offer = { id: '8', name: 'offer.pdf', mediaType: 'application/pdf', sizeBytes: 1_200_000 };
  api.readChat.mockResolvedValue(
    ok([
      message('user', 'Is this too dear?', { files: [picture, offer] }),
      message('user', '', { files: [offer] }),
      message('user', ' \n', { files: [picture] }),
    ]),
  );
  await openPage('/chats/1');

  const [both, fileAlone, pictureAndBlanks] = screen.getAllByRole('article');
  if (!both || !fileAlone || !pictureAndBlanks) throw new Error('A message is missing');
  const parts = Array.from(both.children, ({ tagName, textContent }) => [tagName, textContent]);
  expect(parts).toEqual([
    ['H2', 'You'],
    ['UL', 'offer.pdfoffer.pdfPDF, 1.2\u00a0MBSave'],
    ['P', 'Is this too dear?'],
  ]);
  expect(within(both).getByRole('list', { name: 'Files' }).children).toHaveLength(2);
  expect(within(both).getByRole('img', { name: 'Picture tree.jpg' })).toBeTruthy();
  expect(Array.from(fileAlone.children, ({ tagName }) => tagName)).toEqual(['H2', 'UL']);
  expect(Array.from(pictureAndBlanks.children, ({ tagName }) => tagName)).toEqual(['H2', 'UL']);
});

test('a row of the drawer opens its chat and closes the drawer', async () => {
  await openPage('/chats/1');
  expect(title()).toBe('Repot the fern');
  expect(shownMessages()).toEqual(['YouQuestion 1', 'GengarAnswer 1']);

  const drawer = await openDrawer();
  await press(drawer.getByRole('link', { name: /Build a kite/ }));
  expect(drawerIsOpen()).toBe(false);
  expect(document.location.pathname).toBe('/chats/2');
  expect(title()).toBe('Build a kite');
  expect(shownMessages()).toEqual(['YouQuestion 2', 'GengarAnswer 2']);
});

const shelf: ChatSummary = {
  id: '4',
  title: 'Paint the shelf',
  firstWords: 'Paint the shelf',
  beganWithFilesAlone: false,
  hasRunningReply: false,
  createdAt,
  archivedAt: createdAt,
};

test('the drawer opens at the main list after the Archived view', async () => {
  api.listChats.mockResolvedValue(ok([...chats, shelf]));
  await openPage('/chats/1');
  let drawer = await openDrawer();
  await press(drawer.getByRole('button', { name: 'Archived' }));
  await press(drawer.getByRole('link', { name: /Paint the shelf/ }));
  expect(drawerIsOpen()).toBe(false);
  expect(title()).toBe('Paint the shelf');
  drawer = await openDrawer();
  expect(drawer.getByRole('button', { name: 'New chat' })).toBeDefined();
  expect(drawer.queryByRole('heading', { name: 'Archived' })).toBeNull();
});

test('the column keeps the Archived view when a chat opens', async () => {
  isDesktop = true;
  api.listChats.mockResolvedValue(ok([...chats, shelf]));
  await openPage('/chats/1');
  const column = within(screen.getByRole('navigation', { name: 'Chats' }));
  await press(column.getByRole('button', { name: 'Archived' }));
  await press(column.getByRole('link', { name: /Paint the shelf/ }));
  expect(title()).toBe('Paint the shelf');
  expect(column.getByRole('heading', { name: 'Archived' })).toBeDefined();
  expect(column.getByRole('link', { name: /Paint the shelf/ }).getAttribute('aria-current')).toBe(
    'page',
  );
});

test('the chat list tells of a late backup', async () => {
  api.readLastBackup.mockResolvedValue(ok({ isLate: true, lastGoodAt: null }));
  await openPage();
  expect(screen.getAllByText('No backup of your chats is known.')).not.toHaveLength(0);
});

test('Back closes the drawer', async () => {
  await openPage('/chats/1');
  await openDrawer();
  await act(async () => {
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  expect(drawerIsOpen()).toBe(false);
});

/**
 * A browser lets React draw after each listener, where jsdom calls them all first. So a listener
 * that the drawing takes away or adds is not called.
 */
function drawAfterEachPopstateListener() {
  const add = window.addEventListener.bind(window);
  const remove = window.removeEventListener.bind(window);
  const drawing = new Map<unknown, EventListener>();
  vi.spyOn(window, 'addEventListener').mockImplementation((type: string, listener, options) => {
    if (type !== 'popstate') return add(type, listener, options);
    const drawAfter = (event: Event) => act(() => (listener as EventListener)(event));
    drawing.set(listener, drawAfter);
    add(type, drawAfter, options);
  });
  vi.spyOn(window, 'removeEventListener').mockImplementation((type: string, listener, options) => {
    remove(type, drawing.get(listener) ?? listener, options);
  });
}

/** What the browser does for Back and Forward, without an `act` around all of it. */
async function goInHistory(address: string) {
  history.pushState(null, '', address);
  window.dispatchEvent(new PopStateEvent('popstate'));
  await settle();
}

test('Back closes the drawer when the page redraws between the listeners', async () => {
  drawAfterEachPopstateListener();
  await openPage('/chats/1');
  const drawer = await openDrawer();
  await archiveFromRow(drawer, 'Build a kite');
  expect(drawer.getByRole('button', { name: 'Undo' })).toBeDefined();
  await press(rowMenu(drawer, 'Repot the fern'));
  expect(document.querySelector('.chat-menu[open]')).not.toBeNull();

  await goInHistory('/chats/2');
  expect(title()).toBe('Build a kite');
  expect(document.querySelector('dialog[open]')).toBeNull();
  // The Undo of the row was settled, as the chat list tells.
  await wait(250);
  expect(column().queryByRole('button', { name: 'Undo' })).toBeNull();
});

test('Back takes the notice of an ended login away when the page redraws between', async () => {
  drawAfterEachPopstateListener();
  sessionStorage.setItem('gengar.loginReload', 'yes');
  await openPage('/chats/1');
  api.sendMessage.mockResolvedValue(loginEnded);
  await sendText('And in winter?');
  expect(loginNotice()).not.toBeNull();
  await goInHistory('/chats/2');
  expect(title()).toBe('Build a kite');
  expect(loginNotice()).toBeNull();
});

test('Back settles the chat that is left, not the one it leads to', async () => {
  drawAfterEachPopstateListener();
  api.archiveChat.mockResolvedValue(noConnection);
  await openPage('/chats/2');
  await archiveFromBar();
  await goInHistory('/chats/1');
  await archiveFromBar();
  expect(ledgeNotice()).toContain('Not archived');
  await goInHistory('/chats/3');
  await goInHistory('/chats/1');
  expect(ledgeNotice()).toBeNull();
});

test('New chat in the drawer closes it and focuses the message field', async () => {
  await openPage('/chats/1');
  screen.getByRole('button', { name: 'Open the chat list' }).focus();
  const drawer = await openDrawer();
  // Within the press itself, or an iPhone keeps its keyboard closed.
  fireEvent.click(drawer.getByRole('button', { name: 'New chat' }));
  expect(document.activeElement).toBe(field());
  expect(drawerIsOpen()).toBe(false);
  await settle();
  expect(document.location.pathname).toBe('/');
  expect(title()).toBe('New chat');
  expect(screen.getByText('The reply keeps going while you are away.')).toBeDefined();
  expect(document.activeElement).toBe(field());
});

test('the chat list loads with the page and each time the drawer opens', async () => {
  await openPage();
  const loadsWithPage = api.listChats.mock.calls.length;
  expect(loadsWithPage).toBeGreaterThan(0);
  await openDrawer();
  expect(api.listChats).toHaveBeenCalledTimes(loadsWithPage + 1);
});

test('the first message of a new chat gives it its address and loads the chat list', async () => {
  await openPage();
  const loadsBefore = api.listChats.mock.calls.length;
  await sendText('Plan a picnic');
  expect(document.location.pathname).toBe('/chats/3');
  expect(shownMessages()).toEqual(['YouPlan a picnic', 'GengarWorking']);
  expect(api.listChats).toHaveBeenCalledTimes(loadsBefore + 1);

  act(() => stream('30').onFinished({ status: 'done', saved: true }));
  await waitForButton();
  api.sendMessage.mockResolvedValue(ok('31'));
  await sendText('For six people');
  expect(api.sendMessage).toHaveBeenLastCalledWith(
    '3',
    'For six people',
    expect.any(String),
    FIRST_CHOICE,
    [],
  );
  // The chat may have been archived meanwhile, and each message takes it out of the archive.
  expect(api.listChats).toHaveBeenCalledTimes(loadsBefore + 2);
});

test('the messages stay in place when a new chat gets its address', async () => {
  await openPage();
  const contents = () => document.querySelector('.message-list-contents');
  const before = contents();
  await sendText('Plan a picnic');
  expect(document.location.pathname).toBe('/chats/3');
  expect(contents()).toBe(before);

  const drawer = await openDrawer();
  await press(drawer.getByRole('link', { name: /Build a kite/ }));
  expect(contents()).not.toBe(before);
});

test('New chat in a chat just made starts a message list of its own', async () => {
  await openPage();
  await sendText('Plan a picnic');
  act(() => stream('30').onFinished({ status: 'done', saved: true }));
  const before = document.querySelector('.message-list-contents');
  await press(screen.getByText('New chat', { selector: '.frame-new-chat' }));
  expect(screen.getByText('The reply keeps going while you are away.')).toBeDefined();
  expect(document.querySelector('.message-list-contents')).not.toBe(before);
});

test('a first message accepted after the owner left loads the chat list again', async () => {
  let accept = (_answer: Answer<string>) => {};
  api.sendMessage.mockReturnValue(
    new Promise((resolve) => {
      accept = resolve;
    }),
  );
  await openPage();
  await sendText('Plan a picnic');
  const drawer = await openDrawer();
  await press(drawer.getByRole('link', { name: /Build a kite/ }));
  const loadsBefore = api.listChats.mock.calls.length;
  await act(async () => accept(ok('30')));
  expect(api.listChats).toHaveBeenCalledTimes(loadsBefore + 1);
  expect(document.location.pathname).toBe('/chats/2');
});

test('the bar names the chat by its first message until the list has it', async () => {
  // Emoji count as one character each on the server.
  const text = `${'🥕'.repeat(79)}bcd`;
  await openPage();
  // The first list after the send is from before it, and the read that it leads to takes long.
  api.listChats.mockResolvedValue(ok(chats));
  holdNext(api.readChat);
  await sendText(text);
  expect(title()).toBe(`${'🥕'.repeat(79)}b…`);

  const listed = {
    id: '3',
    title: 'From the list',
    firstWords: text,
    beganWithFilesAlone: false,
    hasRunningReply: false,
    createdAt,
    archivedAt: null,
  };
  api.listChats.mockResolvedValue(ok([listed]));
  await openDrawer();
  expect(title()).toBe('From the list');
});

test('an archived chat opened by its address is named by its title and is in no row', async () => {
  const archivedAt = '2026-01-06T09:30:00.000Z';
  const archived = {
    id: '1',
    title: 'Fern care',
    firstWords: 'Repot',
    beganWithFilesAlone: false,
    hasRunningReply: false,
    createdAt,
    archivedAt,
  };
  api.listChats.mockResolvedValue(ok([archived]));
  await openPage('/chats/1');
  expect(title()).toBe('Fern care');
  expect(screen.queryByRole('link', { name: /Fern care/ })).toBeNull();
  expect(screen.getByText('Question 1')).toBeDefined();
});

test('a chat that is not loaded or does not exist is headed Chat', async () => {
  api.listChats.mockResolvedValue(noConnection);
  api.readChat.mockResolvedValue(noConnection);
  const notLoaded = await openPage('/chats/1');
  expect(title()).toBe('Chat');
  notLoaded.unmount();
  api.readChat.mockResolvedValue(missing);
  await openPage('/chats/1');
  expect(title()).toBe('Chat');
});

test('the ledge shows that a reply runs, and Stop stops that reply', async () => {
  await openPage();
  await sendText('Plan a picnic');
  expect(document.querySelector('form')?.dataset.state).toBe('running');
  expect(screen.getByText('Replying')).toBeDefined();
  api.readChat.mockResolvedValue(
    ok([message('assistant', '', { id: '30', status: 'running', lastEventNumber: 0 })]),
  );
  act(() => stream('30').onConnection(false));
  expect(document.querySelector('form')?.dataset.state).toBe('lost');
  expect(screen.getByText(/this page is reconnecting/)).toBeDefined();

  await waitForButton();
  await press(screen.getByRole('button', { name: 'Stop' }));
  expect(api.stopReply).toHaveBeenCalledWith('30');
  act(() => stream('30').onFinished({ status: 'stopped', saved: true }));
  expect(screen.getByText('Stopped')).toBeDefined();
});

test('a message that was not sent stays in the field under the notice', async () => {
  api.createChat.mockResolvedValue(noConnection);
  await openPage();
  await sendText('Plan a picnic');
  expect(screen.getByRole('alert').textContent).toMatch(/^Not sent: no connection/);
  expect(field().value).toBe('Plan a picnic');
});

/** Answers a send only when the test says so. */
function holdSend() {
  let answer = (_answer: Answer<string>) => {};
  api.sendMessage.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  return (given: Answer<string>) => act(async () => answer(given));
}

/** In short parts, because React draws nothing before each act ends. */
async function wait(milliseconds: number) {
  const end = performance.now() + milliseconds;
  while (performance.now() < end) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

function articles() {
  return Array.from(document.querySelectorAll<HTMLElement>('article'));
}

function workingLine() {
  return document.querySelector('.working-line');
}

test('a message stands in the new chat from the press, above the working line', async () => {
  const answer = holdSend();
  await openPage();
  await sendText('Plan a picnic');
  expect(shownMessages()).toEqual(['YouPlan a picnic', 'GengarWorking']);
  expect(articles().map(({ dataset }) => dataset.arrived)).toEqual(['true', 'true']);
  expect(field().value).toBe('');
  expect(screen.queryByText('The reply keeps going while you are away.')).toBeNull();
  await answer(ok('30'));
  expect(shownMessages()).toEqual(['YouPlan a picnic', 'GengarWorking']);
});

test('a message and its reply stay the same elements from the press to the load after the end', async () => {
  const answer = holdSend();
  await openPage('/chats/1');
  await sendText('And in winter?');
  const atPress = articles().slice(2);
  expect(atPress).toHaveLength(2);
  const line = workingLine();
  const areSame = () => articles().every((article, at) => at < 2 || article === atPress[at - 2]);

  await answer(ok('30'));
  expect(areSame()).toBe(true);
  // The line does not start anew.
  expect(workingLine()).toBe(line);
  act(() => stream('30').onText('Water it less.'));
  // The read that a waiting command asks for goes on until the end.
  api.readChat.mockResolvedValue(noConnection);
  await act(async () => stream('30').onCommandWaiting('5'));
  const sendId = api.sendMessage.mock.calls[0]?.[2] ?? null;
  api.readChat.mockResolvedValue(
    ok([
      message('user', 'Question 1'),
      message('assistant', 'Answer 1'),
      message('user', 'And in winter?', { id: '29', sendId }),
      message('assistant', 'Water it less.', { id: '30' }),
    ]),
  );
  const loadsBefore = api.readChat.mock.calls.length;
  act(() => stream('30').onFinished({ status: 'done', saved: true }));
  expect(areSame()).toBe(true);
  await settle();
  expect(api.readChat).toHaveBeenCalledTimes(loadsBefore + 1);
  expect(areSame()).toBe(true);
  expect(articles()).toHaveLength(4);
});

test('the first words of a sent reply are let out in steps', async () => {
  await openPage();
  await sendText('Plan a picnic');
  const text = 'Bread, cheese and a rug for the grass, and something to drink.';
  act(() => stream('30').onText(text));
  // The words have come, and none is on screen yet.
  expect(shownMessages()[1]).toBe('GengarWorking');
  expect(document.querySelector('.reply-markdown')?.matches(':empty')).toBe(true);

  const steps = new Set<string>();
  while (!shownMessages()[1]?.endsWith('drink.')) {
    await wait(20);
    steps.add(shownMessages()[1] ?? '');
  }
  expect(steps.size).toBeGreaterThan(3);
  // The first word took the place of the line at once.
  for (const step of steps) expect(step).toMatch(/^Gengar(Working|Bread.*)$/);
});

test('a running reply read from the server is whole at once', async () => {
  api.readChat.mockResolvedValue(
    ok([message('assistant', 'Bread, cheese and', { id: '30', status: 'running' })]),
  );
  await openPage('/chats/1');
  expect(shownMessages()).toEqual(['GengarBread, cheese and']);
  expect(document.querySelector('.reply-markdown-new')).toBeNull();
  expect(articles()[0]?.dataset.arrived).toBeUndefined();
});

test.each<[string, () => void]>([
  ['fails', () => stream('30').onFinished({ status: 'failed', saved: true })],
  ['is stopped', () => stream('30').onFinished({ status: 'stopped', saved: true })],
  ['loses its connection', () => stream('30').onConnection(false)],
])('a reply that %s shows all its words at once', async (_, happen) => {
  await openPage();
  await sendText('Plan a picnic');
  act(() => stream('30').onText('Bread, cheese and a rug.'));
  api.readChat.mockResolvedValue(noConnection);
  act(happen);
  expect(shownMessages()[1]).toContain('GengarBread, cheese and a rug.');
});

test('Stop shows the words that came at once, before the reply has ended', async () => {
  await openPage();
  await sendText('Plan a picnic');
  await waitForButton();
  act(() => stream('30').onText('Bread, cheese and a rug.'));
  expect(shownMessages()[1]).toBe('GengarWorking');
  await press(screen.getByRole('button', { name: 'Stop' }));
  expect(shownMessages()[1]).toBe('GengarBread, cheese and a rug.');
});

/** What the server has of the chat once the reply to the message sent there has ended. */
function chatAfterReply(question: string, answer: string) {
  const sendId = api.sendMessage.mock.calls[0]?.[2] ?? null;
  return ok([
    message('user', question, { id: '29', sendId }),
    message('assistant', answer, { id: '30' }),
  ]);
}

test('the words of a reply that ends by itself still flow', async () => {
  await openPage();
  await sendText('Plan a picnic');
  api.readChat.mockResolvedValue(chatAfterReply('Plan a picnic', 'Yes.'));
  act(() => stream('30').onText('Yes.'));
  act(() => stream('30').onFinished({ status: 'done', saved: true }));
  // The line stays until the word is there, though the reply has ended.
  expect(shownMessages()[1]).toBe('GengarWorking');
  await wait(550);
  expect(shownMessages()[1]).toBe('GengarYes.');
});

test('a reply that ended without a word to show leaves no working line', async () => {
  await openPage();
  await sendText('Draw a rule');
  api.readChat.mockResolvedValue(chatAfterReply('Draw a rule', '---'));
  act(() => stream('30').onText('---'));
  act(() => stream('30').onFinished({ status: 'done', saved: true }));
  expect(workingLine()).not.toBeNull();
  await wait(600);
  expect(workingLine()).toBeNull();
  expect(document.querySelector('hr')).not.toBeNull();
});

test('a reply without words that is read from the server has no working line', async () => {
  api.readChat.mockResolvedValue(ok([message('assistant', '---')]));
  await openPage('/chats/1');
  expect(document.querySelector('hr')).not.toBeNull();
  expect(workingLine()).toBeNull();
});

test('a word of a running reply waits for its rest', async () => {
  await openPage();
  await sendText('Plan a picnic');
  vi.useFakeTimers();
  act(() => stream('30').onText('Bread and che'));
  for (let waits = 0; waits < 5; waits += 1) act(() => vi.advanceTimersByTime(40));
  expect(shownMessages()[1]?.trim()).toBe('GengarBread and');
});

test('a connection that is lost stops the working line, above its sentence', async () => {
  await openPage();
  await sendText('Plan a picnic');
  const line = workingLine();
  api.readChat.mockResolvedValue(noConnection);
  act(() => stream('30').onConnection(false));
  expect(workingLine()).toBe(line);
  expect(line?.hasAttribute('data-still')).toBe(true);
  expect(line?.nextElementSibling?.textContent).toMatch(/^Connection lost\./);
});

test('a message that was not sent fades out as the element it was, and is gone then', async () => {
  const answer = holdSend();
  await openPage();
  await sendText('Plan a picnic');
  const atPress = articles();
  await answer({ ok: false, failure: { kind: 'refused', status: 400, sentence: 'Refused' } });
  expect(field().value).toBe('Plan a picnic');
  expect(articles()).toEqual(atPress);
  for (const article of articles()) {
    expect(article.matches('[data-leaving][inert]:not([data-arrived])')).toBe(true);
  }
  expect(screen.getByText('The reply keeps going while you are away.')).toBeDefined();
  await wait(350);
  expect(articles()).toEqual([]);
});

test('a message on its way is not shown in another chat', async () => {
  const answer = holdSend();
  await openPage('/chats/1');
  await sendText('And in winter?');
  const drawer = await openDrawer();
  await press(drawer.getByRole('link', { name: /Build a kite/ }));
  expect(shownMessages()).toEqual(['YouQuestion 2', 'GengarAnswer 2']);
  await answer(ok('30'));
  expect(shownMessages()).toEqual(['YouQuestion 2', 'GengarAnswer 2']);
});

test('a reply whose end was not saved offers a new chat', async () => {
  await openPage();
  await sendText('Plan a picnic');
  act(() => stream('30').onFinished({ status: 'failed', error: 'The disk is full', saved: false }));
  expect(screen.getByRole('alert').textContent).toMatch(/^The reply could not be saved/);

  await press(within(screen.getByRole('group', { name: 'Messages' })).getByRole('button'));
  expect(document.location.pathname).toBe('/');
  expect(shownMessages()).toEqual([]);
  expect(document.activeElement).toBe(field());
});

test('a chat whose last reply was not saved takes the next message', async () => {
  await openPage();
  await sendText('Plan a picnic');
  act(() => stream('30').onFinished({ status: 'failed', error: 'The disk is full', saved: false }));
  await waitForButton();
  api.sendMessage.mockResolvedValue(ok('31'));
  await sendText('For six people');
  expect(api.sendMessage).toHaveBeenLastCalledWith(
    '3',
    'For six people',
    expect.any(String),
    FIRST_CHOICE,
    [],
  );
  expect(field().value).toBe('');
});

test('a chat that did not load is loaded again by Try again', async () => {
  api.readChat.mockResolvedValue(noConnection);
  await openPage('/chats/1');
  expect(screen.getByText('This chat did not load.')).toBeDefined();
  api.readChat.mockResolvedValue(ok([message('user', 'Repot the fern')]));
  await press(screen.getByRole('button', { name: 'Try again' }));
  expect(shownMessages()).toEqual(['YouRepot the fern']);
});

test('a missing chat is forgotten as the chat last open', async () => {
  api.readChat.mockResolvedValue(missing);
  const page = await openPage('/chats/9');
  expect(screen.getByText('This chat does not exist.')).toBeDefined();
  page.unmount();
  await openPage('/');
  expect(document.location.pathname).toBe('/');
});

test('loading the page focuses the message field on a desktop only', async () => {
  const phone = await openPage('/chats/1');
  expect(document.activeElement).toBe(document.body);
  phone.unmount();
  isDesktop = true;
  await openPage('/chats/1');
  expect(document.activeElement).toBe(field());
});

test('an ended login reloads the page once, with no message, and keeps the text', async () => {
  const before = await openPage('/chats/1');
  fireEvent.change(field(), { target: { value: 'And the pot?' } });
  before.unmount();

  // The list and the chat are both refused.
  api.listChats.mockResolvedValue(loginEnded);
  api.readChat.mockResolvedValue(loginEnded);
  const refused = await openPage('/chats/1');
  expect(reload).toHaveBeenCalledOnce();
  expect(screen.queryByRole('alert')).toBeNull();
  refused.unmount();

  api = fakeApi();
  await openPage();
  expect(document.location.pathname).toBe('/chats/1');
  expect(field().value).toBe('And the pot?');
});

test('an ended login that is still refused after the reload is told in the ledge', async () => {
  api.listChats.mockResolvedValue(loginEnded);
  api.readChat.mockResolvedValue(loginEnded);
  const refused = await openPage('/chats/1');
  refused.unmount();
  reload.mockReset();

  await openPage('/chats/1');
  expect(reload).not.toHaveBeenCalled();
  expect(loginNotice()).not.toBeNull();
  // The list says so too, where it would show loading blocks for ever.
  const list = within(screen.getByRole('navigation', { name: 'Chats' }));
  expect(list.getByRole('alert').textContent).toBe('The chat list did not load.');
  await press(screen.getByRole('button', { name: 'Log in again' }));
  expect(reload).toHaveBeenCalledOnce();
});

test('the notice of an ended login goes when the text changes or a new try works', async () => {
  sessionStorage.setItem('gengar.loginReload', 'yes');
  api.readChat.mockResolvedValue(loginEnded);
  await openPage('/chats/1');
  expect(loginNotice()).not.toBeNull();
  fireEvent.change(field(), { target: { value: 'And the pot?' } });
  expect(loginNotice()).toBeNull();

  await press(screen.getByRole('button', { name: 'Try again' }));
  expect(loginNotice()).not.toBeNull();
  api.readChat.mockResolvedValue(ok([message('user', 'Repot the fern')]));
  await press(screen.getByRole('button', { name: 'Try again' }));
  expect(loginNotice()).toBeNull();
});

test.each<[string, () => Promise<void>]>([
  ['another chat', () => press(screen.getByRole('link', { name: /Build a kite/ }))],
  ['a new chat', () => press(screen.getByText('New chat', { selector: '.frame-new-chat' }))],
  ['the drawer', () => press(screen.getByRole('button', { name: 'Open the chat list' }))],
  [
    'an earlier chat with Back',
    () => act(async () => void window.dispatchEvent(new PopStateEvent('popstate'))),
  ],
])('opening %s takes the notice of an ended login away', async (_name, open) => {
  sessionStorage.setItem('gengar.loginReload', 'yes');
  api.readChat.mockResolvedValue(loginEnded);
  await openPage('/chats/1');
  expect(loginNotice()).not.toBeNull();
  api.readChat.mockResolvedValue(ok([]));
  await open();
  expect(loginNotice()).toBeNull();
});

test('loading the list again takes the notice of an ended login away', async () => {
  sessionStorage.setItem('gengar.loginReload', 'yes');
  api.listChats.mockResolvedValue(loginEnded);
  await openPage('/chats/1');
  expect(loginNotice()).not.toBeNull();
  await press(screen.getByRole('button', { name: 'Try again' }));
  expect(loginNotice()).not.toBeNull();
  api.listChats.mockResolvedValue(ok(chats));
  await press(screen.getByRole('button', { name: 'Try again' }));
  expect(loginNotice()).toBeNull();
  expect(title()).toBe('Repot the fern');
});

test('the rows stay without a failure while an ended login reloads the page', async () => {
  await openPage('/chats/1');
  api.listChats.mockResolvedValue(loginEnded);
  await openDrawer();
  expect(reload).toHaveBeenCalledOnce();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getAllByRole('link', { name: /Build a kite/ }).length).toBeGreaterThan(0);
});

const ARCHIVED = 'This chat is archived. A new message puts it back in the list.';
const refusal: Answer<never> = {
  ok: false,
  failure: { kind: 'refused', status: 500, sentence: 'The server is busy' },
};

/** Opens the archived chat 4. */
async function openArchived() {
  api.listChats.mockResolvedValue(ok([...chats, shelf]));
  return openPage('/chats/4');
}

/** What the message box says, but for a notice that closes. */
function ledgeNotice() {
  return document.querySelector('.ledge-notice:not([data-closing])')?.textContent ?? null;
}

function putBackButton() {
  return screen.getByRole('button', { name: 'Put back' });
}

/** Answers a put back only when the test says so. */
function holdPutBack() {
  let answer = (_answer: Answer<undefined>) => {};
  api.unarchiveChat.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  return (given: Answer<undefined>) => act(async () => answer(given));
}

function messageList() {
  return screen.getByRole('group', { name: 'Messages' });
}

/** The line that only a screen reader reads. */
function statusLine() {
  return document.querySelector('.frame > [role="status"]')?.textContent;
}

test('an archived chat opens with its notice', async () => {
  await openArchived();
  expect(ledgeNotice()).toBe(`${ARCHIVED}Put back`);
  expect(screen.queryByRole('alert')).toBeNull();
  await press(screen.getByRole('link', { name: /Build a kite/ }));
  expect(ledgeNotice()).toBeNull();
});

test('no archived notice until the list has loaded', async () => {
  let answerList = (_answer: Answer<ChatSummary[]>) => {};
  api.listChats.mockReturnValue(
    new Promise((resolve) => {
      answerList = resolve;
    }),
  );
  await openPage('/chats/4');
  expect(shownMessages()).toEqual(['YouQuestion 4', 'GengarAnswer 4']);
  expect(ledgeNotice()).toBeNull();
  await act(async () => answerList(ok([...chats, shelf])));
  expect(ledgeNotice()).toBe(`${ARCHIVED}Put back`);
});

test('Not sent stands before the archived notice', async () => {
  await openArchived();
  api.sendMessage.mockResolvedValue(refusal);
  await sendText('And the varnish?');
  expect(ledgeNotice()).toBe('Not sent. The server is busy. Your message is still here.');
  fireEvent.change(field(), { target: { value: 'And the varnish' } });
  expect(ledgeNotice()).toBe(`${ARCHIVED}Put back`);
});

test('an ended login stands before the archived notice', async () => {
  sessionStorage.setItem('gengar.loginReload', 'yes');
  api.readChat.mockResolvedValue(loginEnded);
  await openArchived();
  expect(loginNotice()).not.toBeNull();
  fireEvent.change(field(), { target: { value: 'Hi' } });
  expect(ledgeNotice()).toBe(`${ARCHIVED}Put back`);
});

test('typing leaves the archived notice as it is', async () => {
  await openArchived();
  const button = putBackButton();
  button.focus();
  fireEvent.change(field(), { target: { value: 'And the varnish?' } });
  expect(putBackButton()).toBe(button);
  expect(document.querySelector('.ledge-notice[data-closing]')).toBeNull();
});

test('Put back takes the notice away and says so', async () => {
  isDesktop = true;
  await openArchived();
  const answer = holdPutBack();
  putBackButton().focus();
  await press(putBackButton());
  expect(api.unarchiveChat).toHaveBeenCalledExactlyOnceWith('4');
  const busy = screen.getByRole('button', { name: 'Putting back' });
  expect(document.activeElement).toBe(busy);
  await press(busy);
  expect(api.unarchiveChat).toHaveBeenCalledTimes(1);
  expect(statusLine()).toBe('');

  await answer(ok(undefined));
  expect(ledgeNotice()).toBeNull();
  expect(document.activeElement).toBe(messageList());
  expect(statusLine()).toBe('Put back');
  // The row is back in the main list.
  expect(screen.getByRole('link', { name: /Paint the shelf/ })).toBeDefined();
});

test('Put back leaves the focus with an owner who writes', async () => {
  await openArchived();
  const answer = holdPutBack();
  await press(putBackButton());
  field().focus();
  await answer(ok(undefined));
  expect(ledgeNotice()).toBeNull();
  expect(document.activeElement).toBe(field());
});

test('a list that shows the chat back does not end a Put back before its answer', async () => {
  await openArchived();
  const answer = holdPutBack();
  await press(putBackButton());
  api.listChats.mockResolvedValue(ok([...chats, { ...shelf, archivedAt: null }]));
  await act(async () => void window.dispatchEvent(new Event('focus')));
  expect(screen.getByRole('button', { name: 'Putting back' })).toBeDefined();
  expect(statusLine()).toBe('');
  await answer(ok(undefined));
  expect(ledgeNotice()).toBeNull();
  expect(statusLine()).toBe('Put back');
  expect(screen.getByRole('link', { name: /Paint the shelf/ })).toBeDefined();
});

test('what was said of one chat does not stand at the next', async () => {
  await openArchived();
  await press(putBackButton());
  expect(statusLine()).toBe('Put back');
  await press(screen.getByRole('link', { name: /Build a kite/ }));
  expect(statusLine()).toBe('');
});

test('the status line goes on with the chat after Put back', async () => {
  await openArchived();
  await press(putBackButton());
  expect(statusLine()).toBe('Put back');
  await sendText('And the varnish?');
  expect(statusLine()).toBe('Replying');
  // The list read after the send takes a row away, and a press just after that does nothing.
  await waitForButton();
  await press(screen.getByRole('link', { name: /Build a kite/ }));
  expect(statusLine()).toBe('');
});

test('a second Put back in the same chat is said anew', async () => {
  await openArchived();
  await press(putBackButton());
  // Another tab has archived the chat again.
  await act(async () => void window.dispatchEvent(new Event('focus')));
  const answer = holdPutBack();
  await press(putBackButton());
  // The same words in the same place would not be read out.
  expect(statusLine()).toBe('');
  await answer(ok(undefined));
  expect(statusLine()).toBe('Put back');
});

test('a Put back that ends at another chat says and moves nothing there', async () => {
  await openArchived();
  const answer = holdPutBack();
  await press(putBackButton());
  await press(screen.getByRole('link', { name: /Build a kite/ }));
  expect(ledgeNotice()).toBeNull();
  await answer(ok(undefined));
  expect(statusLine()).toBe('');
  expect(document.activeElement).not.toBe(messageList());
  expect(screen.getByRole('link', { name: /Paint the shelf/ })).toBeDefined();
});

test.each<[Answer<never>, string]>([
  [noConnection, 'Not put back: no connection to the server.'],
  [refusal, 'Not put back. The server is busy.'],
])('a put back that failed can be tried again: %j', async (failure, sentence) => {
  await openArchived();
  api.unarchiveChat.mockResolvedValueOnce(failure);
  putBackButton().focus();
  await press(putBackButton());
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toBe(`${sentence}Try again`);
  expect(alert.querySelector('svg')).not.toBeNull();
  const again = screen.getByRole('button', { name: 'Try again' });
  expect(document.activeElement).toBe(again);

  const answer = holdPutBack();
  await press(again);
  expect(ledgeNotice()).toContain(ARCHIVED);
  await answer(ok(undefined));
  expect(api.unarchiveChat).toHaveBeenCalledTimes(2);
  expect(ledgeNotice()).toBeNull();
  expect(statusLine()).toBe('Put back');
});

test('a put back whose answer was lost ends when the list shows the chat back', async () => {
  await openArchived();
  api.unarchiveChat.mockResolvedValue(noConnection);
  api.listChats.mockResolvedValue(ok([...chats, { ...shelf, archivedAt: null }]));
  await press(putBackButton());
  expect(ledgeNotice()).toBeNull();
  expect(statusLine()).toBe('Put back');
  expect(screen.getByRole('link', { name: /Paint the shelf/ })).toBeDefined();
});

test.each<[string, () => Promise<void>]>([
  ['another chat', () => press(screen.getByRole('link', { name: /Build a kite/ }))],
  ['a new chat', () => press(screen.getByText('New chat', { selector: '.frame-new-chat' }))],
  [
    'an earlier chat with Back',
    async () => {
      history.pushState(null, '', '/chats/1');
      await act(async () => void window.dispatchEvent(new PopStateEvent('popstate')));
    },
  ],
])('a failed put back is over once %s was open', async (_name, open) => {
  await openArchived();
  api.unarchiveChat.mockResolvedValue(noConnection);
  await press(putBackButton());
  await open();
  expect(ledgeNotice()).toBeNull();
  history.pushState(null, '', '/chats/4');
  await act(async () => void window.dispatchEvent(new PopStateEvent('popstate')));
  expect(ledgeNotice()).toBe(`${ARCHIVED}Put back`);
});

test('a chat that another tab puts back after a failure was left is not said', async () => {
  await openArchived();
  api.unarchiveChat.mockResolvedValue(noConnection);
  await press(putBackButton());
  await press(screen.getByRole('link', { name: /Build a kite/ }));
  history.pushState(null, '', '/chats/4');
  await act(async () => void window.dispatchEvent(new PopStateEvent('popstate')));
  api.listChats.mockResolvedValue(ok([...chats, { ...shelf, archivedAt: null }]));
  await act(async () => void window.dispatchEvent(new Event('focus')));
  expect(ledgeNotice()).toBeNull();
  expect(statusLine()).toBe('');
});

const bench: ChatSummary = { ...shelf, id: '5', title: 'Oil the bench', firstWords: 'Oil it' };

async function goTo(address: string) {
  history.pushState(null, '', address);
  await act(async () => void window.dispatchEvent(new PopStateEvent('popstate')));
}

/** Presses Put back in chat 4 and then in chat 5, and returns what answers each. */
async function putTwoBack() {
  api.listChats.mockResolvedValue(ok([...chats, shelf, bench]));
  await openPage('/chats/4');
  const answerShelf = holdPutBack();
  await press(putBackButton());
  await goTo('/chats/5');
  const answerBench = holdPutBack();
  await press(putBackButton());
  return { answerShelf, answerBench };
}

function listed(name: RegExp) {
  return screen.queryByRole('link', { name }) !== null;
}

test('two put backs answered in the order of the presses each end with their answer', async () => {
  const { answerShelf, answerBench } = await putTwoBack();
  await answerShelf(ok(undefined));
  expect(listed(/Paint the shelf/)).toBe(true);
  expect(listed(/Oil the bench/)).toBe(false);
  expect(statusLine()).toBe('');
  expect(screen.getByRole('button', { name: 'Putting back' })).toBeDefined();
  await answerBench(ok(undefined));
  expect(listed(/Oil the bench/)).toBe(true);
  expect(statusLine()).toBe('Put back');
  expect(document.activeElement).toBe(messageList());
});

test('two put backs answered the other way round each end with their answer', async () => {
  const { answerShelf, answerBench } = await putTwoBack();
  await answerBench(ok(undefined));
  expect(listed(/Oil the bench/)).toBe(true);
  expect(listed(/Paint the shelf/)).toBe(false);
  expect(statusLine()).toBe('Put back');
  await goTo('/chats/4');
  expect(screen.getByRole('button', { name: 'Putting back' })).toBeDefined();
  await answerShelf(ok(undefined));
  expect(listed(/Paint the shelf/)).toBe(true);
  expect(ledgeNotice()).toBeNull();
  expect(statusLine()).toBe('Put back');
  expect(document.activeElement).toBe(messageList());
});

test('a put back of another chat leaves the failure on screen', async () => {
  const { answerShelf, answerBench } = await putTwoBack();
  await answerBench(noConnection);
  api.listChats.mockResolvedValue(ok([...chats, { ...shelf, archivedAt: null }, bench]));
  await answerShelf(ok(undefined));
  expect(ledgeNotice()).toBe('Not put back: no connection to the server.Try again');
  // The chat that is back goes to the main list with the next press.
  await press(screen.getByRole('button', { name: 'Try again' }));
  expect(listed(/Paint the shelf/)).toBe(true);
  expect(listed(/Oil the bench/)).toBe(true);
});

test('a put back of another chat leaves the word of a deleted one on screen', async () => {
  const { answerShelf, answerBench } = await putTwoBack();
  api.listChats.mockResolvedValue(ok([...chats, { ...shelf, archivedAt: null }]));
  await answerBench(missing);
  await answerShelf(ok(undefined));
  expect(ledgeNotice()).toBe('This chat was already deleted.');
});

test('a message that puts the chat back after a failure is told as Replying', async () => {
  await openArchived();
  api.unarchiveChat.mockResolvedValue(noConnection);
  await press(putBackButton());
  api.listChats.mockResolvedValue(ok([...chats, { ...shelf, archivedAt: null }]));
  await sendText('And the varnish?');
  expect(ledgeNotice()).toBeNull();
  expect(listed(/Paint the shelf/)).toBe(true);
  expect(statusLine()).toBe('Replying');
});

test('Put back is said while a reply runs that was told before the press', async () => {
  await openArchived();
  api.listChats.mockResolvedValue(ok([...chats, shelf]));
  await sendText('And the varnish?');
  expect(statusLine()).toBe('Replying');
  await press(putBackButton());
  expect(statusLine()).toBe('Put back');
});

test.each([true, false])(
  'the message list shows the focus ring only when the button did: %s',
  async (showedRing) => {
    await openArchived();
    const button = putBackButton();
    if (showedRing) button.focus();
    // jsdom does not know how the focus came.
    const find = document.querySelector.bind(document);
    vi.spyOn(document, 'querySelector').mockImplementation((selector: string) =>
      selector === '.ledge-notice button:focus-visible'
        ? showedRing
          ? button
          : null
        : find(selector),
    );
    const focus = vi.spyOn(messageList(), 'focus');
    await press(button);
    expect(document.activeElement).toBe(messageList());
    expect(focus).toHaveBeenCalledExactlyOnceWith({ focusVisible: showedRing });
  },
);

test('Try again keeps its word until Putting back shows', async () => {
  await openArchived();
  api.unarchiveChat.mockResolvedValueOnce(noConnection);
  await press(putBackButton());
  const answer = holdPutBack();
  await press(screen.getByRole('button', { name: 'Try again' }));
  const busy = screen.getByRole('button', { name: 'Putting back' });
  expect(busy.querySelector('.ledge-notice-label')?.textContent).toBe('Try again');
  await answer(noConnection);
  expect(screen.getByRole('button', { name: 'Try again' })).toBe(busy);
});

test('the notice of the next archived chat is a new one, to be read out again', async () => {
  api.listChats.mockResolvedValue(ok([...chats, shelf, bench]));
  await openPage('/chats/4');
  const before = document.querySelector('.ledge-notice');
  await goTo('/chats/5');
  expect(ledgeNotice()).toBe(`${ARCHIVED}Put back`);
  expect(document.querySelector('.ledge-notice')).not.toBe(before);
});

test('an ended login offers no second try', async () => {
  sessionStorage.setItem('gengar.loginReload', 'yes');
  await openArchived();
  api.unarchiveChat.mockResolvedValue(loginEnded);
  await press(putBackButton());
  expect(loginNotice()?.textContent).toBe('Your login has ended.Log in again');
  fireEvent.change(field(), { target: { value: 'Hi' } });
  expect(screen.getByRole('alert').textContent).toBe('Not put back. Your login has ended.');
});

test('a put back tells no failure while an ended login reloads the page', async () => {
  await openArchived();
  api.unarchiveChat.mockResolvedValue(loginEnded);
  await press(putBackButton());
  expect(reload).toHaveBeenCalledOnce();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('button', { name: 'Putting back' })).toBeDefined();
});

test('a chat that was deleted meanwhile says so without a button', async () => {
  await openArchived();
  api.unarchiveChat.mockResolvedValue(missing);
  api.listChats.mockResolvedValue(ok(chats));
  putBackButton().focus();
  await press(putBackButton());
  expect(ledgeNotice()).toBe('This chat was already deleted.');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(document.activeElement).toBe(messageList());
  expect(statusLine()).toBe('');
});

test.each([/Build a kite/, 'New chat'])(
  'a deleted chat leaves the archive with a press on %s',
  async (name) => {
    isDesktop = true;
    await openArchived();
    api.unarchiveChat.mockResolvedValue(missing);
    api.listChats.mockResolvedValue(ok(chats));
    await press(putBackButton());
    const column = within(screen.getByRole('navigation', { name: 'Chats' }));
    await press(column.getByRole(name === 'New chat' ? 'button' : 'link', { name }));
    await press(column.getByRole('button', { name: 'Archived' }));
    expect(column.queryByRole('link', { name: /Paint the shelf/ })).toBeNull();
  },
);

test('a failure that is left does not take the focus', async () => {
  await openArchived();
  api.unarchiveChat.mockResolvedValue(noConnection);
  await press(putBackButton());
  // Back to an entry of the same chat.
  await act(async () => void window.dispatchEvent(new PopStateEvent('popstate')));
  expect(ledgeNotice()).toBe(`${ARCHIVED}Put back`);
  expect(document.activeElement).toBe(document.body);
});

test('the notice stays when a message is refused', async () => {
  await openArchived();
  const loadsBefore = api.listChats.mock.calls.length;
  const answer = holdSend();
  await sendText('And the varnish?');
  expect(ledgeNotice()).toBe(`${ARCHIVED}Put back`);
  await answer(refusal);
  fireEvent.change(field(), { target: { value: 'Hi' } });
  expect(ledgeNotice()).toBe(`${ARCHIVED}Put back`);
  expect(api.listChats).toHaveBeenCalledTimes(loadsBefore);
});

test('the notice goes when the list shows the chat back', async () => {
  await openArchived();
  let answerList = (_answer: Answer<ChatSummary[]>) => {};
  api.listChats.mockReturnValue(
    new Promise((resolve) => {
      answerList = resolve;
    }),
  );
  await sendText('And the varnish?');
  expect(statusLine()).toBe('Replying');
  // The server may have known the message already, and then the chat stays in the archive.
  expect(ledgeNotice()).toBe(`${ARCHIVED}Put back`);
  await act(async () => answerList(ok([...chats, { ...shelf, archivedAt: null }])));
  expect(ledgeNotice()).toBeNull();
  expect(statusLine()).toBe('Replying');
});

test('only the reply that changed is parsed again', async () => {
  await openPage('/chats/1');
  await sendText('And in winter?');
  act(() => stream('30').onText('Water it '));
  markdown.parsed = [];

  act(() => stream('30').onText('less.'));
  await wait(700);
  expect(markdown.parsed.at(-1)).toBe('Water it less.');
  for (const parsed of markdown.parsed) expect('Water it less.').toContain(parsed);
  markdown.parsed = [];
  fireEvent.change(field(), { target: { value: 'Thank you' } });
  expect(markdown.parsed).toEqual([]);
});

test('a chat opened again has its lines closed', async () => {
  const input = { inputText: '{"file_path":"leeks.md"}', isInputCut: false };
  const result = { result: 'Lee', isResultCut: true };
  const place = { id: '7', parentToolCallId: null, textPosition: 0 };
  const read = { ...place, name: 'Read', status: 'done', ...input, ...result };
  const whole = { id: '7', replyId: '2', parentToolCallId: null, name: 'Read', status: 'done' };
  api.readToolCall.mockResolvedValue(ok({ ...whole, input: {}, result: 'Leeks and beans' }));
  api.readChat.mockImplementation(async (chatId) =>
    ok([message('assistant', `Answer ${chatId}`, { toolCalls: chatId === '1' ? [read] : [] })]),
  );
  await openPage('/chats/1');
  const line = () => screen.getByRole('button', { name: 'Read a file' });
  await press(line());
  expect(line().getAttribute('aria-expanded')).toBe('true');
  await press(screen.getByRole('button', { name: 'Show all' }));
  expect(api.readToolCall.mock.calls).toEqual([['7']]);
  expect(screen.getByText('Leeks and beans')).toBeDefined();

  await press((await openDrawer()).getByText('Build a kite'));
  expect(shownMessages()).toEqual(['GengarAnswer 2']);
  await press((await openDrawer()).getByText('Repot the fern'));
  expect(line().getAttribute('aria-expanded')).toBe('false');
  expect(document.querySelector('.step-details')).toBeNull();
});

test('a reply too costly to draw leaves the page working, and typing does not try it again', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const wideTable = `${'|a'.repeat(100)}|\n${'|-'.repeat(100)}|\n${'|b|\n'.repeat(60)}`;
  api.readChat.mockResolvedValue(
    ok([message('assistant', wideTable), message('user', 'And in short?')]),
  );
  await openPage('/chats/1');
  expect(screen.getByText(/too complex to format/)).toBeDefined();
  expect(shownMessages()).toContain('YouAnd in short?');
  expect(logged).toHaveBeenCalled();
  logged.mockClear();
  markdown.parsed = [];

  await sendText('Only the first row');
  expect(shownMessages()).toContain('YouOnly the first row');
  expect(markdown.parsed).toEqual([]);
  expect(logged).not.toHaveBeenCalled();
});

const ARCHIVED_HERE = 'Archived. A new message puts this chat back in the list.';
const ARCHIVED_SAID = 'Archived. Undo is above the message box.';

const archivedFern: ChatSummary = { ...(chats[0] as ChatSummary), archivedAt: createdAt };

function menuButton() {
  return screen.getByRole('button', { name: 'Menu for this chat' });
}

/** Opens the menu of the chat on screen and lets the moment pass in which no press counts. */
async function openMenu(waitForPresses = waitForButton) {
  await press(menuButton());
  await waitForPresses();
  return within(document.querySelector<HTMLElement>('.chat-menu[open]') as HTMLElement);
}

async function archiveFromBar() {
  const menu = await openMenu();
  await press(menu.getByRole('button', { name: 'Archive' }));
  // For a moment after the menu closed no press counts.
  await waitForButton();
}

// The column of the page has its own Undo and Try again, in the chat's row.
function noticeButton(name: string) {
  const notice = document.querySelector<HTMLElement>('.ledge-notice:not([data-closing])');
  return within(notice as HTMLElement).getByRole('button', { name });
}

function undoButton() {
  return noticeButton('Undo');
}

/** Answers an archive only when the test says so. */
function holdArchive() {
  let answer = (_answer: Answer<undefined>) => {};
  api.archiveChat.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  return (given: Answer<undefined>) => act(async () => answer(given));
}

test('the bar has a menu while the chat loads and none in the new chat', async () => {
  api.listChats.mockReturnValue(new Promise(() => {}));
  api.readChat.mockReturnValue(new Promise(() => {}));
  await openPage('/chats/1');
  expect(menuButton().getAttribute('aria-haspopup')).toBe('dialog');
  await press(screen.getByText('New chat', { selector: '.frame-new-chat' }));
  expect(screen.queryByRole('button', { name: 'Menu for this chat' })).toBeNull();
});

test('the bar keeps its menu for a chat that did not load', async () => {
  api.readChat.mockResolvedValue(noConnection);
  await openPage('/chats/1');
  expect(menuButton()).toBeDefined();
});

test('archived from the bar, the chat stays open with Undo', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  const answer = holdArchive();
  await archiveFromBar();
  expect(api.archiveChat).toHaveBeenCalledExactlyOnceWith('1');
  expect(drawerIsOpen()).toBe(false);
  // Nothing says Archived before the server has it.
  expect(ledgeNotice()).toContain('Archiving');
  expect(statusLine()).toBe('');

  await answer(ok(undefined));
  expect(ledgeNotice()).toBe(`${ARCHIVED_HERE}Undo`);
  expect(statusLine()).toBe(ARCHIVED_SAID);
  expect(title()).toBe('Repot the fern');
  expect(shownMessages()).toEqual(['YouQuestion 1', 'GengarAnswer 1']);
  expect(document.activeElement).toBe(menuButton());
  // Its row keeps its place until the owner does something else.
  expect(column().getByRole('button', { name: 'Undo' })).toBeDefined();
});

test('Undo in the notice puts the chat back', async () => {
  await openPage('/chats/1');
  await archiveFromBar();
  const answer = holdPutBack();
  undoButton().focus();
  await press(undoButton());
  expect(api.unarchiveChat).toHaveBeenCalledExactlyOnceWith('1');
  expect(noticeButton('Putting back')).toBeDefined();
  expect(ledgeNotice()).toContain(ARCHIVED_HERE);

  await answer(ok(undefined));
  expect(ledgeNotice()).toBeNull();
  expect(statusLine()).toBe('Put back');
  expect(document.activeElement).toBe(messageList());
});

test('an Undo that failed can be tried again', async () => {
  await openPage('/chats/1');
  await archiveFromBar();
  api.unarchiveChat.mockResolvedValueOnce(noConnection);
  api.listChats.mockResolvedValue(ok([archivedFern, chats[1] as ChatSummary]));
  await press(undoButton());
  expect(ledgeNotice()).toBe('Not put back: no connection to the server.Try again');
  await press(noticeButton('Try again'));
  expect(ledgeNotice()).toBeNull();
  expect(statusLine()).toBe('Put back');
});

test('the notice says Put back after another chat was open', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  await archiveFromBar();
  api.listChats.mockResolvedValue(ok([archivedFern, chats[1] as ChatSummary]));
  await goTo('/chats/2');
  await goTo('/chats/1');
  expect(ledgeNotice()).toBe(`${ARCHIVED}Put back`);
});

test("an archived chat's menu puts it back, and the focus stays on its button", async () => {
  await openArchived();
  const menu = await openMenu();
  await press(menu.getByRole('button', { name: 'Put back' }));
  expect(api.unarchiveChat).toHaveBeenCalledExactlyOnceWith('4');
  expect(ledgeNotice()).toBeNull();
  expect(statusLine()).toBe('Put back');
  expect(document.activeElement).toBe(menuButton());
});

test('the menu keeps the act it had when it opened, when a list comes meanwhile', async () => {
  await openPage('/chats/1');
  const menu = await openMenu();
  await readList(archivedFern);
  expect(menu.getByRole('button', { name: 'Archive' })).toBeDefined();
});

test.each<[Answer<never>, string]>([
  [noConnection, 'Not archived: no connection to the server.'],
  [refusal, 'Not archived. The server is busy.'],
])('an archive that failed can be tried again: %j', async (failure, sentence) => {
  await openPage('/chats/1');
  api.archiveChat.mockResolvedValueOnce(failure);
  await archiveFromBar();
  expect(screen.getByRole('alert').textContent).toBe(`${sentence}Try again`);
  expect(statusLine()).toBe('');

  const again = noticeButton('Try again');
  again.focus();
  const answer = holdArchive();
  await press(again);
  const busy = noticeButton('Archiving');
  expect(busy).toBe(again);
  expect(document.activeElement).toBe(busy);
  expect(screen.getByRole('alert').textContent).toContain(sentence);

  await answer(ok(undefined));
  expect(ledgeNotice()).toBe(`${ARCHIVED_HERE}Undo`);
  expect(statusLine()).toBe(ARCHIVED_SAID);
  // Undo stands where Try again was: a second Enter or tap must not take the archive back.
  expect(document.activeElement).toBe(messageList());
  await press(undoButton());
  expect(api.unarchiveChat).not.toHaveBeenCalled();
  await waitForButton();
  await press(undoButton());
  expect(api.unarchiveChat).toHaveBeenCalledExactlyOnceWith('1');
});

test('an archive whose answer was lost ends when the list shows the chat archived', async () => {
  await openPage('/chats/1');
  api.archiveChat.mockResolvedValue(noConnection);
  api.listChats.mockResolvedValue(ok([archivedFern, chats[1] as ChatSummary]));
  await archiveFromBar();
  expect(ledgeNotice()).toBe(`${ARCHIVED_HERE}Undo`);
  expect(statusLine()).toBe(ARCHIVED_SAID);
});

test('an archive of a chat that was deleted meanwhile says so', async () => {
  await openPage('/chats/1');
  api.archiveChat.mockResolvedValue(missing);
  api.listChats.mockResolvedValue(ok([chats[1] as ChatSummary]));
  await archiveFromBar();
  expect(ledgeNotice()).toBe('This chat was already deleted.');
});

test('an archive with an ended login says so, without Try again', async () => {
  sessionStorage.setItem('gengar.loginReload', 'yes');
  await openPage('/chats/1');
  api.archiveChat.mockResolvedValue(loginEnded);
  await archiveFromBar();
  expect(loginNotice()).not.toBeNull();
  fireEvent.change(field(), { target: { value: 'Hi' } });
  expect(ledgeNotice()).toBe('Not archived. Your login has ended.');
});

test('a failed archive is shown though the list did not load', async () => {
  api.listChats.mockResolvedValue(noConnection);
  await openPage('/chats/1');
  api.archiveChat.mockResolvedValue(noConnection);
  await archiveFromBar();
  expect(ledgeNotice()).toBe('Not archived: no connection to the server.Try again');
});

test('two archives answered the other way round each end on their own', async () => {
  await openPage('/chats/1');
  const answerFern = holdArchive();
  await archiveFromBar();
  await goTo('/chats/2');
  const answerKite = holdArchive();
  await archiveFromBar();
  await answerKite(ok(undefined));
  expect(statusLine()).toBe(ARCHIVED_SAID);
  expect(ledgeNotice()).toBe(`${ARCHIVED_HERE}Undo`);
  field().focus();
  await answerFern(ok(undefined));
  expect(ledgeNotice()).toBe(`${ARCHIVED_HERE}Undo`);
  expect(document.activeElement).toBe(field());
  await goTo('/chats/1');
  expect(ledgeNotice()).toBe(`${ARCHIVED}Put back`);
  expect(statusLine()).toBe('');
});

test('words that came after the press on Archive are kept', async () => {
  await openPage('/chats/1');
  const answer = holdArchive();
  await archiveFromBar();
  await sendText('And in winter?');
  expect(statusLine()).toBe('Replying');
  await answer(ok(undefined));
  expect(statusLine()).toBe('Replying');
});

test("the browser's Back closes the menu", async () => {
  await openPage('/chats/1');
  await openMenu();
  await goTo('/chats/2');
  expect(document.querySelector('.chat-menu[open]')).toBeNull();
  expect(menuButton().getAttribute('aria-expanded')).toBe('false');
  expect(api.archiveChat).not.toHaveBeenCalled();
});

test('an archive leaves the focus where it went meanwhile', async () => {
  await openPage('/chats/1');
  const first = holdArchive();
  await archiveFromBar();
  menuButton().blur();
  await first(ok(undefined));
  expect(document.activeElement).toBe(document.body);
});

test('a second try to archive leaves the focus with an owner who writes', async () => {
  await openPage('/chats/1');
  api.archiveChat.mockResolvedValueOnce(noConnection);
  await archiveFromBar();
  const answer = holdArchive();
  await press(noticeButton('Try again'));
  field().focus();
  await answer(ok(undefined));
  expect(document.activeElement).toBe(field());
});

test('an archive has its Undo though the list did not load', async () => {
  api.listChats.mockResolvedValue(noConnection);
  await openPage('/chats/1');
  await archiveFromBar();
  expect(statusLine()).toBe(ARCHIVED_SAID);
  expect(ledgeNotice()).toBe(`${ARCHIVED_HERE}Undo`);

  api.unarchiveChat.mockResolvedValueOnce(noConnection);
  await press(undoButton());
  expect(ledgeNotice()).toBe('Not put back: no connection to the server.Try again');
  const notice = document.querySelector<HTMLElement>('.ledge-notice') as HTMLElement;
  await press(within(notice).getByRole('button', { name: 'Try again' }));
  expect(ledgeNotice()).toBeNull();
  expect(statusLine()).toBe('Put back');
});

test('the notice tells of an archive itself when the status line has other words', async () => {
  await openPage('/chats/1');
  await sendText('And in winter?');
  await waitForButton();
  const answer = holdArchive();
  await archiveFromBar();
  await act(async () => stream('30').onFinished({ status: 'done', saved: true }));
  expect(statusLine()).toBe('Reply finished');
  api.listChats.mockResolvedValue(ok([archivedFern, chats[1] as ChatSummary]));
  await answer(ok(undefined));
  expect(statusLine()).toBe('Reply finished');
  expect(ledgeNotice()).toBe(`${ARCHIVED_HERE}Undo`);
  expect(liveness()).toBeNull();
});

test('an archive of a chat that another device had archived already is said', async () => {
  await openPage('/chats/1');
  const menu = await openMenu();
  api.listChats.mockResolvedValue(ok([archivedFern, chats[1] as ChatSummary]));
  await act(async () => void window.dispatchEvent(new Event('focus')));
  await press(menu.getByRole('button', { name: 'Archive' }));
  expect(statusLine()).toBe(ARCHIVED_SAID);
});

test('Archive takes the notice of an ended login out of the way', async () => {
  sessionStorage.setItem('gengar.loginReload', 'yes');
  api.readChat.mockResolvedValue(loginEnded);
  await openPage('/chats/1');
  expect(loginNotice()).not.toBeNull();
  await archiveFromBar();
  expect(ledgeNotice()).toBe(`${ARCHIVED_HERE}Undo`);
});

/** What the status region of the message box holds, the hidden parts with it. */
function ledgeRegion() {
  return document.querySelector('.ledge [role="status"]') as HTMLElement;
}

function liveness() {
  return document.querySelector('.ledge-notice:not([data-closing])')?.getAttribute('aria-live');
}

/** Another tab has moved chat 1, and this one reads the list as its window gets the focus. */
async function readList(first: ChatSummary) {
  api.listChats.mockResolvedValue(ok([first, chats[1] as ChatSummary]));
  await act(async () => void window.dispatchEvent(new Event('focus')));
}

test('Archiving stands in the notice until the answer, and Archived is said once', async () => {
  await openPage('/chats/1');
  const answer = holdArchive();
  await archiveFromBar();
  expect(ledgeRegion().textContent).toContain('Archiving');
  expect(liveness()).toBeNull();
  expect(statusLine()).toBe('');

  await answer(ok(undefined));
  expect(ledgeNotice()).toBe(`${ARCHIVED_HERE}Undo`);
  expect(statusLine()).toBe(ARCHIVED_SAID);
  // The status line has said it, so the notice does not.
  expect(liveness()).toBe('off');
});

test('a press on Undo while the archive is asked starts nothing', async () => {
  await openPage('/chats/1');
  const answer = holdArchive();
  await archiveFromBar();
  await readList(archivedFern);
  // The button keeps its room and stays hidden.
  expect(ledgeRegion().textContent).toContain('Archiving');
  await press(undoButton());
  await answer(ok(undefined));
  expect(api.unarchiveChat).not.toHaveBeenCalled();
  expect(statusLine()).toBe(ARCHIVED_SAID);
});

test('the menu offers no Put back while the archive is asked', async () => {
  await openPage('/chats/1');
  const answer = holdArchive();
  await archiveFromBar();
  await readList(archivedFern);
  await press(menuButton());
  expect(document.querySelector('.chat-menu[open]')).toBeNull();
  await answer(ok(undefined));
  expect(api.unarchiveChat).not.toHaveBeenCalled();
  expect(statusLine()).toBe(ARCHIVED_SAID);
});

test('the menu offers no Archive while the put back is asked', async () => {
  await openArchived();
  const answer = holdPutBack();
  await press(putBackButton());
  api.listChats.mockResolvedValue(ok([...chats, { ...shelf, archivedAt: null }]));
  await act(async () => void window.dispatchEvent(new Event('focus')));
  await press(menuButton());
  expect(document.querySelector('.chat-menu[open]')).toBeNull();
  await answer(ok(undefined));
  expect(api.archiveChat).not.toHaveBeenCalled();
  expect(statusLine()).toBe('Put back');
});

test('Undo that a list puts in the place of Try again takes no press at once', async () => {
  await openPage('/chats/1');
  api.archiveChat.mockResolvedValue(noConnection);
  await archiveFromBar();
  noticeButton('Try again').focus();
  await readList(archivedFern);
  expect(document.activeElement).toBe(messageList());
  await press(undoButton());
  expect(api.unarchiveChat).not.toHaveBeenCalled();
});

test('an archive made elsewhere after the chat was put back offers Put back', async () => {
  await openPage('/chats/1');
  await archiveFromBar();
  await readList(chats[0] as ChatSummary);
  await readList(archivedFern);
  expect(ledgeNotice()).toBe(`${ARCHIVED}Put back`);
});

test('the status line points to no Undo while another notice stands', async () => {
  await openPage('/chats/1');
  api.sendMessage.mockResolvedValue(noConnection);
  await sendText('And in winter?');
  await waitForButton();
  await archiveFromBar();
  expect(ledgeNotice()).toContain('Not sent');
  expect(statusLine()).toBe('Archived');
});

test('a put back that failed while another chat was open is never said', async () => {
  api.listChats.mockResolvedValue(noConnection);
  await openPage('/chats/1');
  await archiveFromBar();
  const answer = holdPutBack();
  await press(undoButton());
  await goTo('/chats/2');
  await answer(noConnection);
  await goTo('/chats/1');
  expect(statusLine()).toBe('');
});

function rowMenu(drawer: ReturnType<typeof within>, name: string) {
  return drawer.getByRole('button', { name: `Menu for ${name}` });
}

/** Archives a chat through the menu of its row. */
async function archiveFromRow(
  list: ReturnType<typeof within>,
  name: string,
  waitForPresses = waitForButton,
) {
  await press(rowMenu(list, name));
  await waitForPresses();
  const menu = within(document.querySelector<HTMLElement>('.chat-menu[open]') as HTMLElement);
  await press(menu.getByRole('button', { name: 'Archive' }));
  // For a moment after the menu closed no press counts, and Undo waits as long.
  await waitForPresses();
}

function column() {
  return within(document.querySelector<HTMLElement>('.frame-column') as HTMLElement);
}

/** What the lines of the two chat lists say. */
function listLines() {
  const lines = document.querySelectorAll('.chat-list > [role="status"]');
  return Array.from(lines, (line) => line.textContent).join('');
}

test("a row's menu archives from the drawer, which stays open", async () => {
  await openPage('/chats/1');
  const drawer = await openDrawer();
  await archiveFromRow(drawer, 'Build a kite');
  expect(api.archiveChat.mock.calls).toEqual([['2']]);
  expect(screen.getByRole('dialog', { name: 'Chat list' })).toBeDefined();
  expect(drawer.getByRole('button', { name: 'Undo' })).toBeDefined();
});

test("the list says Archived and the page's line does not", async () => {
  await openPage('/chats/1');
  const answer = holdArchive();
  await archiveFromRow(column(), 'Repot the fern');
  const notice = () => document.querySelector('.ledge-notice');
  // The line of the list speaks of it, so the notice of the open chat does not.
  expect(notice()?.getAttribute('aria-live')).toBe('off');
  await answer(ok(undefined));
  expect(listLines()).toBe('Archived');
  expect(statusLine()).toBe('');
  expect(notice()?.getAttribute('aria-live')).toBe('off');
  await waitForButton();
  await press(column().getByRole('button', { name: 'Undo' }));
  expect(listLines()).toBe('Put back');
  expect(statusLine()).toBe('');
});

test('a failure of a row is said by the list alone', async () => {
  api.archiveChat.mockResolvedValueOnce(noConnection);
  await openPage('/chats/1');
  await archiveFromRow(column(), 'Repot the fern');
  expect(listLines()).toBe('Not archived: no connection to the server.');
  expect(document.querySelector('.ledge-notice')?.getAttribute('aria-live')).toBe('off');
  // Try again of the notice is the page's press, and the list says nothing of it.
  api.archiveChat.mockResolvedValueOnce(noConnection);
  await press(noticeButton('Try again'));
  expect(document.querySelector('.ledge-notice')?.getAttribute('aria-live')).toBeNull();
  const answer = holdArchive();
  await press(noticeButton('Try again'));
  await answer(ok(undefined));
  expect(listLines()).not.toContain('Archived');
  expect(statusLine()).toBe(ARCHIVED_SAID);
});

test('Undo in the row takes the notice away too', async () => {
  await openPage('/chats/1');
  await archiveFromRow(column(), 'Repot the fern');
  expect(ledgeNotice()).toBe(`${ARCHIVED_HERE}Undo`);
  await press(column().getByRole('button', { name: 'Undo' }));
  expect(ledgeNotice()).toBeNull();
  expect(api.unarchiveChat.mock.calls).toEqual([['1']]);
  expect(column().getByRole('link', { name: /Repot the fern/ })).toBeDefined();
});

test('Undo in the notice gives the row back too', async () => {
  await openPage('/chats/1');
  await archiveFromRow(column(), 'Repot the fern');
  await press(undoButton());
  expect(column().queryByRole('button', { name: 'Undo' })).toBeNull();
  expect(column().getByRole('link', { name: /Repot the fern/ })).toBeDefined();
  expect(listLines()).not.toContain('Put back');
});

test("the bar's button and a row's are not both expanded", async () => {
  await openPage('/chats/1');
  await press(column().getByRole('button', { name: 'Menu for Repot the fern' }));
  expect(screen.getAllByRole('button', { expanded: true, hidden: true })).toHaveLength(1);
  await waitForButton();
  await press(screen.getByRole('button', { name: 'Close' }));
  await waitForButton();
  await press(menuButton());
  expect(screen.getAllByRole('button', { expanded: true, hidden: true })).toEqual([menuButton()]);
});

test.each<[string, () => Promise<unknown>]>([
  ['the drawer closes', async () => press(screen.getByRole('dialog', { name: 'Chat list' }))],
  ['a chat opens', () => press(column().getByRole('link', { name: /Build a kite/ }))],
  ['New chat is pressed', () => press(column().getByRole('button', { name: 'New chat' }))],
  ['the Archived view opens', () => press(column().getByRole('button', { name: 'Archived' }))],
  ['the browser goes back', () => goTo('/chats/2')],
])('Undo rows go with the next thing done elsewhere: %s', async (what, doElsewhere) => {
  await openPage('/chats/1');
  const list = what === 'the drawer closes' ? await openDrawer() : column();
  await archiveFromRow(list, 'Repot the fern');
  expect(column().queryByRole('button', { name: 'Undo', hidden: true })).not.toBeNull();
  await doElsewhere();
  // The Archived view shows no main rows, so it is left again before they are read.
  const back = column().queryByRole('button', { name: 'Back' });
  if (back) await press(back);
  // A row that leaves has closed.
  await waitForButton();
  expect(column().queryByRole('button', { name: 'Undo', hidden: true })).toBeNull();
});

test("a row's Try again is the list's press also after one from the bar", async () => {
  api.archiveChat.mockResolvedValueOnce(noConnection);
  await openPage('/chats/1');
  await archiveFromBar();
  await press(column().getByRole('button', { name: 'Try again' }));
  expect(listLines()).toBe('Archived');
  expect(statusLine()).toBe('');
});

test("a row's menu closes with the drawer it was opened in", async () => {
  await openPage('/chats/1');
  const drawer = await openDrawer();
  await press(rowMenu(drawer, 'Build a kite'));
  const dialog = screen.getByRole<HTMLDialogElement>('dialog', { name: 'Chat list' });
  // As the browser reports a drawer that it closed.
  dialog.open = false;
  await act(async () => void fireEvent(dialog, new Event('close')));
  expect(document.querySelector('.chat-menu[open]')).toBeNull();
});

test("a press on a row's menu takes its failure away", async () => {
  api.archiveChat.mockResolvedValueOnce(noConnection);
  await openPage('/chats/1');
  await archiveFromRow(column(), 'Build a kite');
  expect(column().queryByRole('button', { name: 'Try again' })).not.toBeNull();
  await press(rowMenu(column(), 'Build a kite'));
  expect(column().queryByRole('button', { name: 'Try again', hidden: true })).toBeNull();
});

test('an archive that fails while the Archived view is open is shown after Back', async () => {
  await openPage('/chats/1');
  const answer = holdArchive();
  await archiveFromRow(column(), 'Build a kite');
  await press(column().getByRole('button', { name: 'Archived' }));
  await answer(noConnection);
  await press(column().getByRole('button', { name: 'Back' }));
  expect(column().queryByRole('button', { name: 'Try again' })).not.toBeNull();
});

test.each<[string, () => Promise<unknown>]>([
  ['the scrim', () => press(screen.getByRole('dialog', { name: 'Chat list' }))],
  ['Back', () => goTo('/chats/1')],
])('the page tells of an archive whose drawer was closed by %s', async (_, closeDrawer) => {
  await openPage('/chats/1');
  const answer = holdArchive();
  await archiveFromRow(await openDrawer(), 'Repot the fern');
  await closeDrawer();
  await answer(ok(undefined));
  expect(statusLine()).toBe(ARCHIVED_SAID);
  expect(listLines()).toBe('');
});

test('the page tells of a failure whose drawer was closed before the answer', async () => {
  await openPage('/chats/1');
  const answer = holdArchive();
  await archiveFromRow(await openDrawer(), 'Repot the fern');
  await press(screen.getByRole('dialog', { name: 'Chat list' }));
  await answer(noConnection);
  expect(screen.getByRole('alert').getAttribute('aria-live')).toBeNull();
  expect(listLines()).toBe('');
  // The notice has said it.
  expect(statusLine()).toBe('');
});

test.each<[string, Awaited<ReturnType<typeof api.archiveChat>>, string]>([
  ['done', ok(undefined), 'Build a kite: Archived.'],
  ['failed', noConnection, 'Build a kite: Not archived: no connection to the server.'],
])(
  'the page names another chat whose archive was %s after its drawer closed',
  async (_, result, words) => {
    await openPage('/chats/1');
    const answer = holdArchive();
    await archiveFromRow(await openDrawer(), 'Build a kite');
    await press(screen.getByRole('dialog', { name: 'Chat list' }));
    expect(statusLine()).toBe('');
    await answer(result);
    expect(statusLine()).toBe(words);
    expect(listLines()).toBe('');
  },
);

test("a list's word of an archive goes with an Undo above the message box", async () => {
  isDesktop = true;
  await openPage('/chats/1');
  await archiveFromRow(column(), 'Repot the fern');
  expect(listLines()).toBe('Archived');
  await press(within(ledgeRegion()).getByRole('button', { name: 'Undo' }));
  expect(statusLine()).toBe('Put back');
  expect(listLines()).toBe('');
});

test("the page's line points to no Undo after Undo in the row", async () => {
  await openPage('/chats/1');
  await archiveFromBar();
  await press(column().getByRole('button', { name: 'Undo' }));
  expect(statusLine()).toBe('');
});

test('a chat once archived from its row is told of like any other on a later visit', async () => {
  await openPage('/chats/1');
  await archiveFromRow(column(), 'Repot the fern');
  await goTo('/chats/2');
  await goTo('/chats/1');
  expect(ledgeNotice()).toBe(`${ARCHIVED}Put back`);
  expect(document.querySelector('.ledge-notice')?.getAttribute('aria-live')).toBeNull();
});

test('the column keeps its own voice through Back, and nothing is said twice', async () => {
  await openPage('/chats/1');
  const answer = holdArchive();
  await archiveFromRow(column(), 'Repot the fern');
  await goTo('/chats/1');
  await answer(ok(undefined));
  expect(listLines()).toBe('Archived');
  expect(statusLine()).toBe('');

  // A move that had ended before the drawer closed was said by its list.
  await goTo('/chats/2');
  // A row has just left, and for a moment no press in the list counts.
  await waitForButton();
  await archiveFromRow(await openDrawer(), 'Build a kite');
  await press(screen.getByRole('dialog', { name: 'Chat list' }));
  expect(statusLine()).toBe('');
});

/** Opens the Archived view of the column or the drawer and puts `Paint the shelf` back. */
async function putBackFromArchive(list: ReturnType<typeof within>) {
  await press(list.getByRole('button', { name: 'Archived' }));
  await actFromRow(list, 'Paint the shelf', 'Put back');
}

async function actFromRow(list: ReturnType<typeof within>, name: string, label: string) {
  await press(rowMenu(list, name));
  await waitForButton();
  const menu = within(document.querySelector<HTMLElement>('.chat-menu[open]') as HTMLElement);
  await press(menu.getByRole('button', { name: label }));
  await waitForButton();
}

test.each<[string, () => Promise<unknown>]>([
  ['Back', async () => press(column().getByRole('button', { name: 'Back' }))],
  ['a chat opens', () => press(column().getByRole('link', { name: /Oil the bench/ }))],
  [
    'New chat is pressed',
    () => press(screen.getAllByRole('button', { name: 'New chat' })[0] as HTMLElement),
  ],
  ['the browser goes back', () => goTo('/chats/2')],
])('a row put back goes when the view is left: %s', async (what, leave) => {
  isDesktop = true;
  api.listChats.mockResolvedValue(ok([...chats, shelf, bench]));
  await openPage('/chats/1');
  await putBackFromArchive(column());
  expect(column().getByRole('button', { name: 'Undo' })).toBeDefined();
  await leave();
  await waitForButton();
  expect(column().queryByRole('button', { name: 'Undo' })).toBeNull();
  if (what !== 'Back') await press(column().getByRole('button', { name: 'Back' }));
  expect(column().getByRole('link', { name: /Paint the shelf/ })).toBeDefined();
});

test('a row put back goes when the view is left with the drawer', async () => {
  api.listChats.mockResolvedValue(ok([...chats, shelf]));
  await openPage('/chats/1');
  const drawer = await openDrawer();
  await putBackFromArchive(drawer);
  await press(screen.getByRole('dialog', { name: 'Chat list' }));
  const again = await openDrawer();
  expect(again.getByRole('link', { name: /Paint the shelf/ })).toBeDefined();
});

test.each<[string, () => Promise<unknown>]>([
  ['Back', async () => {}],
  ['a chat opens', () => press(column().getByRole('link', { name: /Paint the shelf/ }))],
  ['the browser goes back', () => goTo('/chats/2')],
])('a failure behind the Archived view waits for the main list: %s', async (what, doInView) => {
  isDesktop = true;
  api.listChats.mockResolvedValue(ok([...chats, shelf]));
  await openPage('/chats/1');
  const answer = holdArchive();
  await archiveFromRow(column(), 'Repot the fern');
  await press(column().getByRole('button', { name: 'Archived' }));
  await answer(noConnection);
  await doInView();
  await press(column().getByRole('button', { name: 'Back' }));
  expect(column().getByRole('button', { name: 'Try again' }), what).toBeDefined();
});

test('a failure behind the Archived view is still there after the drawer closed', async () => {
  await openPage('/chats/1');
  const drawer = await openDrawer();
  const answer = holdArchive();
  await archiveFromRow(drawer, 'Repot the fern');
  await press(drawer.getByRole('button', { name: 'Archived' }));
  await answer(noConnection);
  await press(screen.getByRole('dialog', { name: 'Chat list' }));
  const again = await openDrawer();
  expect(again.getByRole('button', { name: 'Try again' })).toBeDefined();
});

test('a chat put back after Back is in the main list', async () => {
  isDesktop = true;
  api.listChats.mockResolvedValue(ok([...chats, shelf]));
  await openPage('/chats/1');
  const answer = holdPutBack();
  await putBackFromArchive(column());
  await press(column().getByRole('button', { name: 'Back' }));
  await answer(ok(undefined));
  expect(column().getByRole('link', { name: /Paint the shelf/ })).toBeDefined();
  expect(listLines()).toBe('Put back');
});

test('a put back that fails after Back is shown at the next look at the view', async () => {
  isDesktop = true;
  api.listChats.mockResolvedValue(ok([...chats, shelf]));
  await openPage('/chats/1');
  const answer = holdPutBack();
  await putBackFromArchive(column());
  await press(column().getByRole('button', { name: 'Back' }));
  await answer(noConnection);
  await press(column().getByRole('link', { name: /Build a kite/ }));
  await press(column().getByRole('button', { name: 'Archived' }));
  expect(column().getByRole('button', { name: 'Try again' })).toBeDefined();
});

test('a put back that fails after the drawer closed survives New chat', async () => {
  api.listChats.mockResolvedValue(ok([...chats, shelf]));
  await openPage('/chats/1');
  const answer = holdPutBack();
  await putBackFromArchive(await openDrawer());
  await press(screen.getByRole('dialog', { name: 'Chat list' }));
  await answer(noConnection);
  await press(screen.getAllByRole('button', { name: 'New chat' })[0] as HTMLElement);
  const drawer = await openDrawer();
  await press(drawer.getByRole('button', { name: 'Archived' }));
  expect(drawer.getByRole('button', { name: 'Try again' })).toBeDefined();
});

/** Archives a kite in the drawer of a phone and closes it before the server has answered. */
async function archiveAndCloseDrawer() {
  await openPage('/chats/1');
  const answer = holdArchive();
  await archiveFromRow(await openDrawer(), 'Build a kite');
  await press(screen.getByRole('dialog', { name: 'Chat list' }));
  return answer;
}

test.each<[string, () => Promise<unknown>]>([
  ['New chat', () => press(screen.getAllByRole('button', { name: 'New chat' })[0] as HTMLElement)],
  ['the browser goes back', () => goTo('/chats/2')],
])('an archive that failed behind a closed drawer survives %s', async (_, goElsewhere) => {
  const answer = await archiveAndCloseDrawer();
  await answer(noConnection);
  await goElsewhere();
  const drawer = await openDrawer();
  expect(drawer.getByRole('button', { name: 'Try again' })).toBeDefined();
});

test('a failure the message box has told is over once its chat is left', async () => {
  api.archiveChat.mockResolvedValue(noConnection);
  await openPage('/chats/1');
  await archiveFromBar();
  await press(screen.getAllByRole('button', { name: 'New chat' })[0] as HTMLElement);
  const drawer = await openDrawer();
  expect(drawer.queryByRole('button', { name: 'Try again' })).toBeNull();
});

test('an Undo that fails after Back shows its chat and failure in the main list', async () => {
  isDesktop = true;
  api.listChats.mockResolvedValue(ok([...chats, shelf]));
  await openPage('/chats/1');
  // From the put back on, the server has the chat out of the archive.
  api.listChats.mockResolvedValue(ok([...chats, { ...shelf, archivedAt: null }]));
  await putBackFromArchive(column());
  const answer = holdArchive();
  await press(column().getByRole('button', { name: 'Undo' }));
  await press(column().getByRole('button', { name: 'Back' }));
  await answer(noConnection);
  expect(column().getByRole('link', { name: /Paint the shelf/ })).toBeDefined();
  expect(column().getByRole('button', { name: 'Try again' })).toBeDefined();
});

test('an archive that ends while the Archived view shows is listed there', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  const answer = holdArchive();
  await archiveFromRow(column(), 'Build a kite');
  await press(column().getByRole('button', { name: 'Archived' }));
  await answer(ok(undefined));
  expect(column().getByRole('link', { name: /Build a kite/ })).toBeDefined();
});

test('a failure that another notice kept out of the message box survives New chat', async () => {
  await openPage('/chats/1');
  api.sendMessage.mockResolvedValue(noConnection);
  await sendText('And in winter?');
  await waitForButton();
  api.archiveChat.mockResolvedValue(noConnection);
  await archiveFromBar();
  expect(ledgeNotice()).toContain('Not sent');
  await press(screen.getAllByRole('button', { name: 'New chat' })[0] as HTMLElement);
  const drawer = await openDrawer();
  expect(drawer.getByRole('button', { name: 'Try again' })).toBeDefined();
});

// A chat that is gone

test('a deleted chat has no menu and takes no message', async () => {
  isDesktop = true;
  // The list still has the chat, by its name and as an archived one.
  api.listChats.mockResolvedValue(ok([...chats, shelf]));
  await openPage('/chats/4');
  expect(title()).toBe('Paint the shelf');
  api.sendMessage.mockResolvedValue(missing);
  field().focus();
  await sendText('And the brackets?');

  const list = within(screen.getByRole('group', { name: 'Messages' }));
  expect(list.getByText('This chat was deleted.')).toBeDefined();
  expect(list.getByText('What you had not sent is gone too.')).toBeDefined();
  expect(statusLine()).toBe('This chat was deleted. What you had not sent is gone too.');
  expect(title()).toBe('Chat');
  expect(document.title).toBe('Chat – Gengar');
  expect(screen.queryByRole('button', { name: 'Menu for this chat' })).toBeNull();
  expect(ledgeNotice()).toBeNull();
  expect(field()).toMatchObject({ value: '', readOnly: true });
  expect(field().placeholder).toBe('Nothing can be sent here');
  expect(document.activeElement).toBe(field());

  fireEvent.keyDown(field(), { key: 'Enter' });
  fireEvent.keyDown(field(), { key: 'Enter', repeat: true });
  await press(screen.getByRole('button', { name: 'Send' }));
  expect(api.sendMessage).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem('gengar.lastChat')).toBeNull();

  await press(list.getByRole('button', { name: 'New chat' }));
  expect(document.location.pathname).toBe('/');
  expect(field()).toMatchObject({ value: '', readOnly: false, placeholder: 'Write a message' });
  expect(statusLine()).toBe('');
});

const waysToLeave: [string, () => Promise<unknown>][] = [
  ['another chat', () => press(column().getByRole('link', { name: /Build a kite/ }))],
  ['New chat', () => press(screen.getByText('New chat', { selector: '.frame-new-chat' }))],
  ['Back', () => goTo('/chats/2')],
];

test.each(waysToLeave)(
  'a 404 for a chat the owner has left touches nothing on screen: %s',
  async (_, leave) => {
    await openPage('/chats/1');
    const answer = holdSend();
    await sendText('And in winter?');
    await leave();
    fireEvent.change(field(), { target: { value: 'And the tail?' } });
    const drawnBefore = document.body.innerHTML;
    expect(localStorage.getItem('gengar.draft.1')).not.toBeNull();

    await answer(missing);
    expect(document.body.innerHTML).toBe(drawnBefore);
    expect(field().value).toBe('And the tail?');
    expect(statusLine()).toBe('');
    expect(localStorage.getItem('gengar.draft.1')).toBeNull();

    api.readChat.mockResolvedValue(missing);
    await goTo('/chats/1');
    expect(screen.getByText('This chat does not exist.')).toBeDefined();
    expect(screen.queryByText(/What you had not sent/)).toBeNull();
    expect(field().value).toBe('');
  },
);

// A chat that another tab deleted

const kite = chats[1] as ChatSummary;
const DELETED = 'This chat was deleted.';
const ALREADY_DELETED = 'This chat was already deleted.';

/** Holds the next answer of a route until the test gives it. */
function holdNext<Value>(route: { mockReturnValueOnce(answer: Promise<Answer<Value>>): unknown }) {
  let give = (_answer: Answer<Value>) => {};
  route.mockReturnValueOnce(
    new Promise((resolve) => {
      give = resolve;
    }),
  );
  return (given: Answer<Value>) => act(async () => give(given));
}

/** The window gets the focus, and the page reads the list. */
async function lookAtPage() {
  await act(async () => void window.dispatchEvent(new Event('focus')));
  await settle();
}

/** From now on the server has only these chats, and answers 404 for the open one. */
function deleteElsewhere(left: ChatSummary[]) {
  api.listChats.mockResolvedValue(ok(left));
  api.readChat.mockResolvedValue(missing);
}

function goneSentence() {
  return within(messageList()).queryByText(DELETED);
}

/** Whatever says the word to a screen reader: the lines of the page and the lists, and the notice. */
function timesSaid(words: string) {
  const isNoticeHeard = ledgeNotice() !== null && liveness() !== 'off';
  const notice = isNoticeHeard ? ledgeNotice() : '';
  return [statusLine(), listLines(), notice].join('|').split(words).length - 1;
}

test('a list without the open chat reads the chat once', async () => {
  await openPage('/chats/1');
  fireEvent.change(field(), { target: { value: 'And in winter?' } });
  api.readChat.mockClear();
  deleteElsewhere([kite]);
  const answerRead = holdNext(api.readChat);
  await lookAtPage();
  expect(api.readChat.mock.calls).toEqual([['1']]);
  // The list alone proves nothing.
  expect(goneSentence()).toBeNull();
  expect(field().value).toBe('And in winter?');

  await answerRead(missing);
  await settle();
  expect(goneSentence()).not.toBeNull();
  expect(statusLine()).toBe(`${DELETED} What you had not sent is gone too.`);
  expect(field()).toMatchObject({ value: '', readOnly: true });
  expect(api.readChat).toHaveBeenCalledTimes(1);
});

test('a chat that no list shows is read once for each list and stays', async () => {
  isDesktop = true;
  await openPage('/chats/9');
  api.readChat.mockClear();
  await lookAtPage();
  expect(api.readChat.mock.calls).toEqual([['9']]);
  expect(shownMessages()).toEqual(['YouQuestion 9', 'GengarAnswer 9']);

  // A move of another chat changes the list on screen, and no list was read.
  api.listChats.mockResolvedValueOnce(noConnection);
  await lookAtPage();
  await archiveFromRow(column(), 'Build a kite');
  await press(column().getByRole('button', { name: 'Archived' }));
  expect(api.readChat).toHaveBeenCalledTimes(1);
  await lookAtPage();
  expect(api.readChat).toHaveBeenCalledTimes(2);
  expect(goneSentence()).toBeNull();
});

test('a chat that the archive holds is not read for its list', async () => {
  await openArchived();
  api.readChat.mockClear();
  await lookAtPage();
  expect(api.readChat).not.toHaveBeenCalled();
});

test('a chat just made stays when a list from before it arrives', async () => {
  await openPage();
  const answerList = holdNext(api.listChats);
  await lookAtPage();
  await sendText('Plan a picnic');
  await answerList(ok(chats));
  await settle();
  expect(document.location.pathname).toBe('/chats/3');
  expect(goneSentence()).toBeNull();
  expect(field().readOnly).toBe(false);
});

test.each([noConnection, { ok: false, failure: { kind: 'refused', status: 404, sentence: '' } }])(
  'a failed read of a missing chat leaves it open: %j',
  async (failure) => {
    await openPage('/chats/1');
    fireEvent.change(field(), { target: { value: 'And in winter?' } });
    api.listChats.mockResolvedValue(ok([kite]));
    api.readChat.mockResolvedValue(failure as Answer<never>);
    await lookAtPage();
    expect(shownMessages()).toEqual(['YouQuestion 1', 'GengarAnswer 1']);
    expect(field()).toMatchObject({ value: 'And in winter?', readOnly: false });
    expect(localStorage.getItem('gengar.draft.1')).toContain('And in winter?');
    expect(statusLine()).toBe('');
  },
);

test('Undo on a chat deleted elsewhere shows the gone chat and says it once', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  await archiveFromBar();
  deleteElsewhere([kite]);
  api.unarchiveChat.mockResolvedValue(missing);
  const answerRead = holdNext(api.readChat);
  await press(undoButton());
  expect(ledgeNotice()).toBe(ALREADY_DELETED);
  expect(timesSaid(ALREADY_DELETED)).toBe(1);

  await answerRead(missing);
  await settle();
  expect(goneSentence()).not.toBeNull();
  expect(ledgeNotice()).toBeNull();
  expect(statusLine()).toBe('');
  expect(listLines()).toBe('');
  await wait(250);
  expect(column().queryByText(ALREADY_DELETED)).toBeNull();
});

test.each<[string, 'archive' | 'put-back']>([
  ['Put back', 'put-back'],
  ['Try again', 'put-back'],
  ['Try again', 'archive'],
])('%s on a chat deleted elsewhere shows the gone chat: %s', async (label, moveAct) => {
  api.listChats.mockResolvedValue(ok([...chats, shelf]));
  await openPage(moveAct === 'archive' ? '/chats/1' : '/chats/4');
  const route = moveAct === 'archive' ? api.archiveChat : api.unarchiveChat;
  if (label === 'Try again') {
    route.mockResolvedValueOnce(noConnection);
    if (moveAct === 'archive') await archiveFromBar();
    else await press(noticeButton('Put back'));
  }
  route.mockResolvedValue(missing);
  deleteElsewhere([kite]);
  const answerRead = holdNext(api.readChat);
  noticeButton(label).focus();
  await press(noticeButton(label));
  expect(timesSaid(ALREADY_DELETED)).toBe(1);
  expect(document.activeElement).toBe(messageList());
  await answerRead(missing);
  await settle();
  expect(goneSentence()).not.toBeNull();
  expect(ledgeNotice()).toBeNull();
  expect(statusLine()).toBe('');
});

test('Undo in a row of the open chat deleted elsewhere is said by the list alone', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  await archiveFromRow(column(), 'Repot the fern');
  deleteElsewhere([kite]);
  api.unarchiveChat.mockResolvedValue(missing);
  const answerRead = holdNext(api.readChat);
  await press(column().getByRole('button', { name: 'Undo' }));
  expect(listLines()).toBe(ALREADY_DELETED);
  expect(liveness()).toBe('off');
  expect(statusLine()).toBe('');

  await answerRead(missing);
  await settle();
  expect(goneSentence()).not.toBeNull();
  expect(ledgeNotice()).toBeNull();
  expect(statusLine()).toBe('');
  expect(listLines()).toBe(ALREADY_DELETED);
  await wait(250);
  expect(column().queryByText(ALREADY_DELETED, { selector: '.chat-list-gone' })).toBeNull();
});

test('a list that ends an Undo row lets the page say that the chat was deleted', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  await archiveFromRow(column(), 'Repot the fern');
  deleteElsewhere([kite]);
  await lookAtPage();
  await settle();
  // The list has told of its own press before, and this end was no answer to one.
  expect(statusLine()).toBe(DELETED);
  expect(listLines()).toBe('Archived');
  await wait(250);
  expect(column().queryByRole('button', { name: 'Undo' })).toBeNull();
});

test('a list that takes the Undo of the notice leaves no word of it', async () => {
  await openPage('/chats/1');
  await archiveFromBar();
  expect(statusLine()).toBe(ARCHIVED_SAID);
  deleteElsewhere([kite]);
  const answerRead = holdNext(api.readChat);
  await lookAtPage();
  expect(timesSaid(ALREADY_DELETED)).toBe(1);
  await answerRead(missing);
  await settle();
  expect(goneSentence()).not.toBeNull();
  expect(statusLine()).toBe('');
});

test('a deleted chat whose notice another one hides is said by the page', async () => {
  await openArchived();
  api.sendMessage.mockResolvedValue({
    ok: false,
    failure: { kind: 'refused', status: 400, sentence: 'Too long' },
  });
  await sendText('And the brackets?');
  expect(ledgeNotice()).toContain('Not sent');
  deleteElsewhere(chats);
  api.unarchiveChat.mockResolvedValue(missing);
  const menu = await openMenu();
  await press(menu.getByRole('button', { name: 'Put back' }));
  await settle();
  expect(statusLine()).toBe(`${DELETED} What you had not sent is gone too.`);
});

test('an Undo answered after the page has said that the chat is gone adds nothing', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  await archiveFromRow(column(), 'Repot the fern');
  const answerUndo = holdPutBack();
  await press(column().getByRole('button', { name: 'Undo' }));
  deleteElsewhere([kite]);
  api.sendMessage.mockResolvedValue(missing);
  await sendText('And in winter?');
  expect(statusLine()).toContain(DELETED);
  await answerUndo(missing);
  await settle();
  expect(listLines()).toBe('');
  expect(statusLine()).toContain(DELETED);
  await wait(250);
  expect(column().queryByText(ALREADY_DELETED)).toBeNull();
});

test('a move that is gone reads the chat once until another list comes', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  await archiveFromRow(column(), 'Repot the fern');
  api.listChats.mockResolvedValue(ok([kite]));
  api.readChat.mockClear();
  holdNext(api.readChat);
  await lookAtPage();
  await archiveFromRow(column(), 'Build a kite');
  expect(api.readChat).toHaveBeenCalledTimes(1);
  api.readChat.mockResolvedValue(missing);
  await lookAtPage();
  await settle();
  expect(api.readChat).toHaveBeenCalledTimes(2);
  expect(statusLine()).toBe(DELETED);
});

test('a chat whose move ended while the owner was away is read once and tells its text', async () => {
  await openPage('/chats/1');
  fireEvent.change(field(), { target: { value: 'And in winter?' } });
  await archiveFromBar();
  const answerUndo = holdPutBack();
  await press(undoButton());
  await goTo('/chats/2');
  deleteElsewhere([kite]);
  await answerUndo(missing);
  await settle();
  api.readChat.mockClear();
  await goTo('/chats/1');
  await settle();
  expect(api.readChat).toHaveBeenCalledTimes(1);
  expect(statusLine()).toBe('This chat does not exist. What you had not sent is gone too.');
});

test('an Undo answered 404 is told by its list when the page has said nothing', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  await archiveFromRow(column(), 'Repot the fern');
  const answerUndo = holdPutBack();
  await press(column().getByRole('button', { name: 'Undo' }));
  await goTo('/chats/2');
  deleteElsewhere([kite]);
  await goTo('/chats/1');
  await settle();
  expect(within(messageList()).getByText('This chat does not exist.')).toBeDefined();
  expect(statusLine()).toBe('');
  await answerUndo(missing);
  await settle();
  expect(listLines()).toBe(ALREADY_DELETED);
  expect(statusLine()).toBe('');
});

test.each([true, false])(
  'the message list shows the ring of a Try again that found the chat deleted: %s',
  async (showedRing) => {
    await openPage('/chats/1');
    api.archiveChat.mockResolvedValueOnce(noConnection);
    await archiveFromBar();
    api.archiveChat.mockResolvedValue(missing);
    api.listChats.mockResolvedValue(ok([kite]));
    const button = noticeButton('Try again');
    button.focus();
    // jsdom does not know how the focus came.
    const find = document.querySelector.bind(document);
    vi.spyOn(document, 'querySelector').mockImplementation((selector: string) => {
      if (selector !== '.ledge-notice button:focus-visible') return find(selector);
      return showedRing && button.isConnected ? button : null;
    });
    const focus = vi.spyOn(messageList(), 'focus');
    await press(button);
    expect(ledgeNotice()).toBe(ALREADY_DELETED);
    expect(focus).toHaveBeenCalledExactlyOnceWith({ focusVisible: showedRing });
  },
);

const waysOn: [string, () => Promise<unknown>][] = [
  ['a row', () => press(column().getByRole('link', { name: /Build a kite/ }))],
  ['New chat', () => press(screen.getByText('New chat', { selector: '.frame-new-chat' }))],
  ['Back to a chat', () => goTo('/chats/2')],
  ['Back to the new chat', () => goTo('/')],
];

test.each(waysOn)(
  'a list that lacks a chat the owner has left reads nothing: %s',
  async (_, go) => {
    await openPage('/chats/1');
    const answerList = holdNext(api.listChats);
    await lookAtPage();
    await go();
    await settle();
    api.readChat.mockClear();
    const chatBefore = document.querySelector('.frame-pane')?.innerHTML;
    await answerList(ok([kite]));
    await settle();
    expect(api.readChat).not.toHaveBeenCalled();
    expect(document.querySelector('.frame-pane')?.innerHTML).toBe(chatBefore);
    expect(statusLine()).toBe('');
    expect(listLines()).toBe('');
  },
);

test.each(waysOn)(
  'the 404 of a chat left by Back says nothing, nor of one left otherwise: %s',
  async (_, go) => {
    await openPage('/chats/1');
    api.listChats.mockResolvedValue(ok([kite]));
    const answerRead = holdNext(api.readChat);
    await lookAtPage();
    // The row that the list no longer has closes, and for a moment no press counts there.
    await waitForButton();
    await go();
    await settle();
    const listsRead = api.listChats.mock.calls.length;
    const drawnBefore = document.body.innerHTML;
    await answerRead(missing);
    await settle();
    expect(document.body.innerHTML).toBe(drawnBefore);
    expect(statusLine()).toBe('');
    expect(api.listChats).toHaveBeenCalledTimes(listsRead);
  },
);

test('an Undo answered 404 after its chat was left reads no chat', async () => {
  await openPage('/chats/1');
  await archiveFromBar();
  const answerUndo = holdPutBack();
  await press(undoButton());
  await goTo('/chats/2');
  api.readChat.mockClear();
  api.listChats.mockResolvedValue(ok([kite]));
  await answerUndo(missing);
  await settle();
  expect(api.readChat).not.toHaveBeenCalled();
  expect(shownMessages()).toEqual(['YouQuestion 2', 'GengarAnswer 2']);
  expect(ledgeNotice()).toBeNull();
  expect(statusLine()).toBe('');
});

test.each<[string, () => Promise<unknown>]>([
  ['shut', async () => {}],
  ['open', openDrawer],
  [
    'opened again',
    async () => {
      await openDrawer();
      fireEvent.click(screen.getByRole('dialog', { name: 'Chat list' }));
      await openDrawer();
    },
  ],
  [
    'at the Archived view',
    async () => press((await openDrawer()).getByRole('button', { name: 'Archived' })),
  ],
])('the drawer and its view do not change what a gone chat shows: %s', async (_, setDrawer) => {
  await openPage('/chats/1');
  api.listChats.mockResolvedValue(ok([kite]));
  const answerRead = holdNext(api.readChat);
  await lookAtPage();
  await setDrawer();
  const wasOpen = drawerIsOpen();
  await answerRead(missing);
  await settle();
  expect(messageList().textContent).toContain(DELETED);
  // Behind an open drawer the page's line is not heard.
  expect(statusLine()).toBe(wasOpen ? '' : DELETED);
  expect(listLines()).toBe('');
  expect(ledgeNotice()).toBeNull();
  expect(drawerIsOpen()).toBe(wasOpen);
  expect(document.location.pathname).toBe('/chats/1');
});

/** Every change of the page's line from now on, in order, with whether a dialog was open then. */
function followStatusLine() {
  const heard: [string, boolean][] = [];
  const line = document.querySelector('.frame > [role="status"]') as HTMLElement;
  const observer = new MutationObserver(() => {
    heard.push([line.textContent ?? '', document.querySelector('dialog[open]') !== null]);
  });
  observer.observe(line, { childList: true, characterData: true, subtree: true });
  return heard;
}

function drawerDialog() {
  return document.querySelector('.chat-list-drawer') as HTMLElement;
}

/** Another tab deletes the open chat, and this one reads that it is gone. */
async function findChatGone() {
  deleteElsewhere([kite]);
  await lookAtPage();
  await settle();
  expect(messageList().textContent).toContain(DELETED);
}

test('a gone chat is announced once the menu has closed', async () => {
  await openPage('/chats/1');
  fireEvent.change(field(), { target: { value: 'And in winter?' } });
  await openMenu();
  const heard = followStatusLine();
  await findChatGone();
  expect(heard).toEqual([[`${DELETED} What you had not sent is gone too.`, false]]);
});

test("a gone chat is announced once another chat's menu has closed", async () => {
  isDesktop = true;
  await openPage('/chats/1');
  await press(rowMenu(column(), 'Build a kite'));
  await waitForButton();
  const heard = followStatusLine();
  await findChatGone();
  expect(statusLine()).toBe('');
  await press(screen.getByRole('button', { name: 'Close' }));
  expect(heard).toEqual([[DELETED, false]]);
});

test('a gone chat is announced once the drawer has closed, and once', async () => {
  await openPage('/chats/1');
  await openDrawer();
  const heard = followStatusLine();
  await findChatGone();
  expect(statusLine()).toBe('');
  await press(drawerDialog());
  expect(heard).toEqual([[DELETED, false]]);

  await openDrawer();
  await press(drawerDialog());
  expect(statusLine()).toBe(DELETED);
  expect(heard).toHaveLength(1);
});

test("a gone chat whose row's menu closes over the drawer waits for the drawer", async () => {
  await openPage('/chats/1');
  const drawer = await openDrawer();
  await press(rowMenu(drawer, 'Repot the fern'));
  await waitForButton();
  const heard = followStatusLine();
  await findChatGone();
  expect(document.querySelector('.chat-menu[open]')).toBeNull();
  expect(statusLine()).toBe('');
  await waitForButton();
  await press(drawerDialog());
  expect(heard).toEqual([[DELETED, false]]);
});

test('a gone chat is announced once when its cover closes in one moment with a menu', async () => {
  const wide = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('matchMedia', (query: string) =>
    query === '(min-width: 56.25em)' ? wide : Object.assign(new EventTarget(), { matches: false }),
  );
  await openPage('/chats/1');
  const drawer = await openDrawer();
  await press(rowMenu(drawer, 'Build a kite'));
  await waitForButton();
  const heard = followStatusLine();
  await findChatGone();
  expect(statusLine()).toBe('');
  // The window is widened, which closes the drawer and the menu over it.
  wide.matches = true;
  await act(async () => {
    wide.dispatchEvent(Object.assign(new Event('change'), { matches: true }));
  });
  await settle();
  expect(document.querySelector('dialog[open]')).toBeNull();
  expect(heard).toEqual([[DELETED, false]]);
});

test.each<[string, () => Promise<unknown>]>([
  ['a row', () => press(within(drawerDialog()).getByRole('link', { name: /Build a kite/ }))],
  ['New chat', () => press(within(drawerDialog()).getByRole('button', { name: 'New chat' }))],
  ['Back to a chat', () => goTo('/chats/2')],
  ['Back to the new chat', () => goTo('/')],
])('a gone chat left behind the drawer is never announced: %s', async (_, go) => {
  await openPage('/chats/1');
  await openDrawer();
  const heard = followStatusLine();
  await findChatGone();
  // For a moment after the row closed no press counts there.
  await waitForButton();
  api.readChat.mockResolvedValue(ok([]));
  await go();
  await settle();
  expect(drawerIsOpen()).toBe(false);
  expect(document.location.pathname).not.toBe('/chats/1');
  expect(heard).toEqual([]);
});

test.each(['the drawer', "the bar's menu"])(
  'a gone chat archived here is announced once %s has closed',
  async (cover) => {
    await openPage('/chats/1');
    await archiveFromBar();
    deleteElsewhere([kite]);
    let heard: [string, boolean][];
    if (cover === 'the drawer') {
      heard = followStatusLine();
      // Opening it reads the list.
      await openDrawer();
      await settle();
      expect(heard).toEqual([]);
      await press(drawerDialog());
    } else {
      await openMenu();
      heard = followStatusLine();
      await lookAtPage();
    }
    await settle();
    expect(goneSentence()).not.toBeNull();
    expect(heard).toEqual([[DELETED, false]]);
    expect(listLines()).toBe('');
  },
);

test('an Undo above the box answered behind the drawer: the gone chat is announced once it has closed', async () => {
  await openPage('/chats/1');
  await archiveFromBar();
  const answerUndo = holdPutBack();
  await press(undoButton());
  await openDrawer();
  const heard = followStatusLine();
  deleteElsewhere([kite]);
  await answerUndo(missing);
  await settle();
  expect(messageList().textContent).toContain(DELETED);
  expect(heard).toEqual([]);
  await press(drawerDialog());
  expect(heard).toEqual([[DELETED, false]]);
  expect(listLines()).toBe('');
});

test('the words of a chat that is still there do not wait for the drawer', async () => {
  await openPage('/chats/1');
  await sendText('And in winter?');
  await openDrawer();
  act(() => stream('30').onFinished({ status: 'done', saved: true }));
  expect(statusLine()).toBe('Reply finished');
});

test('a chat found gone on a later visit is held back while the drawer covers it', async () => {
  await openPage('/chats/1');
  await findChatGone();
  expect(statusLine()).toBe(DELETED);
  await goTo('/');
  localStorage.setItem('gengar.draft.1', JSON.stringify({ text: 'And in winter?' }));
  const answerRead = holdNext(api.readChat);
  await goTo('/chats/1');
  await openDrawer();
  const heard = followStatusLine();
  await answerRead(missing);
  await settle();
  expect(heard).toEqual([]);
  await press(drawerDialog());
  const sentences = 'This chat does not exist. What you had not sent is gone too.';
  expect(heard).toEqual([[sentences, false]]);
});

const titledFern = { ...(chats[0] as ChatSummary), title: 'Fern care' };

test("the bar keeps the chat's name until its read has answered", async () => {
  api.listChats.mockResolvedValue(ok([titledFern, kite]));
  await openPage('/chats/1');
  expect(title()).toBe('Fern care');
  deleteElsewhere([kite]);
  const answerRead = holdNext(api.readChat);
  await lookAtPage();
  expect(title()).toBe('Fern care');
  const menu = await openMenu();
  expect(menu.getByText('Fern care')).toBeDefined();
  await answerRead(missing);
  await settle();
  expect(title()).toBe('Chat');
});

test('a chat renamed in a newer list shows its new name', async () => {
  api.listChats.mockResolvedValue(ok([titledFern, kite]));
  await openPage('/chats/1');
  api.listChats.mockResolvedValue(ok([{ ...titledFern, title: 'Fern in winter' }, kite]));
  await lookAtPage();
  expect(title()).toBe('Fern in winter');
});

test('the kept name of a chat is not given to the next one', async () => {
  api.listChats.mockResolvedValue(ok([titledFern]));
  await openPage('/chats/1');
  await goTo('/chats/9');
  await settle();
  expect(title()).toBe('Question 9');
  await goTo('/');
  expect(title()).toBe('New chat');
});

test('the menu of an archived chat keeps its act until the read has answered', async () => {
  await openArchived();
  api.listChats.mockResolvedValue(ok(chats));
  holdNext(api.readChat);
  await lookAtPage();
  const menu = await openMenu();
  expect(menu.getByRole('button', { name: 'Put back' })).toBeDefined();
});

test("a gone chat closes no other chat's menu", async () => {
  isDesktop = true;
  await openPage('/chats/1');
  await press(rowMenu(column(), 'Build a kite'));
  deleteElsewhere([kite]);
  await lookAtPage();
  await settle();
  expect(goneSentence()).not.toBeNull();
  expect(document.querySelector('.chat-menu[open]')?.getAttribute('aria-label')).toBe(
    'Build a kite',
  );
});

test.each(['the bar', 'its row'])(
  'the menu of a chat that is gone closes: opened from %s',
  async (opener) => {
    isDesktop = true;
    await openPage('/chats/1');
    if (opener === 'the bar') await press(menuButton());
    else await press(rowMenu(column(), 'Repot the fern'));
    deleteElsewhere([kite]);
    await lookAtPage();
    await settle();
    expect(goneSentence()).not.toBeNull();
    expect(document.querySelector('.chat-menu[open]')).toBeNull();
    // jsdom lets a row that closes take the focus, and a browser does not.
    if (opener === 'the bar') expect(document.activeElement).toBe(messageList());
    expect(api.archiveChat).not.toHaveBeenCalled();
  },
);

test('a tap where the closed menu stood presses nothing', async () => {
  await openPage('/chats/1');
  await openMenu();
  deleteElsewhere([kite]);
  await lookAtPage();
  await settle();
  expect(document.querySelector('.chat-menu[open]')).toBeNull();
  const newChat = within(messageList()).getByRole('button', { name: 'New chat' });
  await press(newChat);
  expect(document.location.pathname).toBe('/chats/1');
  await waitForButton();
  await press(newChat);
  expect(document.location.pathname).toBe('/');
});

test.each(['Send', 'a read'])('a chat found gone leaves the list beside it: by %s', async (by) => {
  isDesktop = true;
  await openPage('/chats/1');
  const listsRead = api.listChats.mock.calls.length;
  api.listChats.mockResolvedValue(ok([kite]));
  if (by === 'Send') {
    api.sendMessage.mockResolvedValue(missing);
    await sendText('And in winter?');
  } else {
    await goTo('/chats/2');
    api.readChat.mockResolvedValue(missing);
    await goTo('/chats/1');
  }
  await settle();
  expect(api.listChats).toHaveBeenCalledTimes(listsRead + 1);
  await wait(250);
  expect(column().queryByRole('link', { name: /Repot the fern/ })).toBeNull();
  expect(column().getByRole('link', { name: /Build a kite/ })).toBeDefined();
});

test.each([true, false])(
  'the focus of the menu button goes to the messages when the chat is gone: ring %s',
  async (showedRing) => {
    await openPage('/chats/1');
    const button = menuButton();
    button.focus();
    // jsdom does not know how the focus came.
    const matches = button.matches.bind(button);
    vi.spyOn(button, 'matches').mockImplementation((selector: string) =>
      selector === ':focus-visible' ? showedRing : matches(selector),
    );
    const focus = vi.spyOn(messageList(), 'focus');
    deleteElsewhere([kite]);
    await lookAtPage();
    await settle();
    expect(goneSentence()).not.toBeNull();
    expect(focus).toHaveBeenCalledExactlyOnceWith({ focusVisible: showedRing });
    expect(document.activeElement).toBe(messageList());

    // It moves once, and not again as the owner goes on.
    messageList().blur();
    await goTo('/');
    expect(document.activeElement).toBe(document.body);
  },
);

test('a chat that turns out gone moves the focus of nothing but its menu button', async () => {
  await openPage('/chats/1');
  field().focus();
  deleteElsewhere([kite]);
  await lookAtPage();
  await settle();
  expect(goneSentence()).not.toBeNull();
  expect(document.activeElement).toBe(field());
});

// Delete in the menu of the open chat

const REPLY_STOPS = 'The reply that is running is stopped first.';
const TEXT_GOES = 'The text you have not sent goes too.';
const NOTHING_TO_DECIDE = { deletedMemoryIds: [], keptMemoryIds: [], pinnedMemoryIds: [] };

function questionDialog() {
  return document.querySelector<HTMLDialogElement>('.delete-question[open]');
}

function question() {
  return within(questionDialog() as HTMLElement);
}

/** Whether the question says a sentence of this chat. One that is over keeps only its room. */
function isToldInQuestion(sentence: string) {
  const line = question().queryByText(sentence);
  return line !== null && line.dataset.over !== 'true';
}

/** Presses Delete in the bar's menu. For a moment after the question opened no press counts. */
async function askToDelete(waitForPresses = waitForButton) {
  const menu = await openMenu(waitForPresses);
  await press(menu.getByRole('button', { name: 'Delete' }));
  await waitForPresses();
}

/** Delete takes a press only after it has stood still for 800 ms. */
async function pressDeleteInQuestion(waitForDelete = () => wait(850)) {
  await waitForDelete();
  await press(question().getByRole('button', { name: 'Delete' }));
}

/** The server as it is after the delete: without the chat, and with every other one. */
function serverWithout(goneId: string) {
  api.listChats.mockResolvedValue(ok(chats.filter(({ id }) => id !== goneId)));
  api.readChat.mockImplementation(async (chatId) =>
    chatId === goneId ? missing : ok([message('user', `Question ${chatId}`)]),
  );
}

/** Answers the delete only when the test says so. A success leaves the server without the chat. */
function holdDelete(goneId = '1') {
  const give = holdNext(api.deleteChat);
  return async (given: Answer<undefined>) => {
    if (given.ok || given === missing) serverWithout(goneId);
    await give(given);
    await settle();
  };
}

function chatListButton() {
  return screen.getByRole('button', { name: 'Open the chat list' });
}

const waysToKeep: [string, () => Promise<unknown>][] = [
  ['Keep', () => press(question().getByRole('button', { name: 'Keep' }))],
  [
    'Escape',
    async () => {
      const dialog = questionDialog() as HTMLDialogElement;
      // As the browser reports a dialog that it closed.
      dialog.open = false;
      await act(async () => void fireEvent(dialog, new Event('close')));
    },
  ],
  [
    'the scrim',
    async () => {
      // The question has no size in jsdom, so any place is beside it.
      fireEvent.click(questionDialog() as HTMLElement, { clientX: -9, clientY: -9 });
      await settle();
    },
  ],
];

test.each(waysToKeep)('opening and closing the question sends nothing: %s', async (_, close) => {
  await openPage('/chats/1');
  menuButton().focus();
  const listsRead = api.listChats.mock.calls.length;
  await askToDelete();
  expect(document.querySelector('.chat-menu[open]')).toBeNull();
  expect(questionDialog()?.getAttribute('aria-label')).toBe('Delete “Repot the fern”?');
  expect(isToldInQuestion(REPLY_STOPS)).toBe(false);
  expect(isToldInQuestion(TEXT_GOES)).toBe(false);

  await wait(850);
  await close();
  await settle();
  expect(questionDialog()).toBeNull();
  expect(document.activeElement).toBe(menuButton());
  expect(api.deleteChat).not.toHaveBeenCalled();
  expect(api.listChats).toHaveBeenCalledTimes(listsRead);
  expect(document.location.pathname).toBe('/chats/1');
  expect(statusLine()).toBe('');
});

test('a second tap after Delete in the menu presses nothing', async () => {
  await openPage('/chats/1');
  fireEvent.change(field(), { target: { value: 'And in winter?' } });
  const menu = await openMenu();
  await press(menu.getByRole('button', { name: 'Delete' }));
  fireEvent.click(questionDialog() as HTMLElement, { clientX: -9, clientY: -9 });
  expect(questionDialog()).not.toBeNull();
  await press(question().getByRole('button', { name: 'Delete' }));

  await waitForButton();
  await press(question().getByRole('button', { name: 'Keep' }));
  await press(screen.getByRole('button', { name: 'Send' }));
  expect(api.sendMessage).not.toHaveBeenCalled();
  expect(field().value).toBe('And in winter?');
  expect(api.deleteChat).not.toHaveBeenCalled();
});

test('a double tap on Delete sends one request, and a press before 800 ms none', async () => {
  await openPage('/chats/1');
  holdDelete();
  await askToDelete();
  const button = question().getByRole('button', { name: 'Delete' });
  await press(button);
  expect(api.deleteChat).not.toHaveBeenCalled();
  await wait(850);
  fireEvent.click(button);
  fireEvent.click(button);
  await settle();
  await wait(850);
  await press(button);
  expect(api.deleteChat.mock.calls).toEqual([['1', NOTHING_TO_DECIDE]]);
});

test('the question tells of a running reply and of an unsent text', async () => {
  await openPage('/chats/1');
  fireEvent.change(field(), { target: { value: '  ' } });
  await askToDelete();
  expect(isToldInQuestion(TEXT_GOES)).toBe(false);
  await press(question().getByRole('button', { name: 'Keep' }));
  await waitForButton();

  await sendText('And in winter?');
  await askToDelete();
  expect(isToldInQuestion(REPLY_STOPS)).toBe(true);
  expect(isToldInQuestion(TEXT_GOES)).toBe(false);
  // The reply can end while the question is open.
  act(() => stream('30').onFinished({ status: 'done', saved: true }));
  expect(isToldInQuestion(REPLY_STOPS)).toBe(false);
  // Its room stays, so that nothing moves, and the next question has none.
  expect(question().queryByText(REPLY_STOPS)).not.toBeNull();
  await press(question().getByRole('button', { name: 'Keep' }));
  await waitForButton();

  fireEvent.change(field(), { target: { value: 'And in spring?' } });
  await askToDelete();
  expect(isToldInQuestion(TEXT_GOES)).toBe(true);
  expect(question().queryByText(REPLY_STOPS)).toBeNull();
});

test('what the question says stands still while it deletes and after Back', async () => {
  await openPage('/chats/1');
  await sendText('And in winter?');
  fireEvent.change(field(), { target: { value: 'And in spring?' } });
  await askToDelete();
  const answer = holdDelete();
  await pressDeleteInQuestion();
  // The server stops the reply first.
  act(() => stream('30').onFinished({ status: 'stopped', saved: true }));
  expect(isToldInQuestion(REPLY_STOPS)).toBe(true);
  await goTo('/chats/2');
  expect(isToldInQuestion(REPLY_STOPS)).toBe(true);
  expect(isToldInQuestion(TEXT_GOES)).toBe(true);
  await answer(noConnection);
  expect(isToldInQuestion(TEXT_GOES)).toBe(true);
});

test('a chat without a name yet is asked about without one', async () => {
  api.listChats.mockReturnValue(new Promise(() => {}));
  api.readChat.mockReturnValue(new Promise(() => {}));
  await openPage('/chats/1');
  await askToDelete();
  expect(questionDialog()?.getAttribute('aria-label')).toBe('Delete this chat?');
});

test('the question keeps the name the chat had when its menu opened', async () => {
  await openPage('/chats/1');
  const menu = await openMenu();
  await readList({ ...(chats[0] as ChatSummary), title: 'Fern in winter' });
  await press(menu.getByRole('button', { name: 'Delete' }));
  expect(questionDialog()?.getAttribute('aria-label')).toBe('Delete “Repot the fern”?');
});

test('deleted from the bar, the page shows the new chat', async () => {
  isDesktop = true;
  await openPage('/chats/2');
  history.pushState(null, '', '/chats/1');
  await act(async () => void window.dispatchEvent(new PopStateEvent('popstate')));
  const push = vi.spyOn(history, 'pushState');
  const entries = history.length;
  await askToDelete();
  const answer = holdDelete();
  await pressDeleteInQuestion();
  expect(question().getByRole('button', { name: 'Deleting' })).toBeDefined();
  expect(document.location.pathname).toBe('/chats/1');

  await answer(ok(undefined));
  expect(questionDialog()).toBeNull();
  expect(document.location.pathname).toBe('/');
  expect(title()).toBe('New chat');
  expect(shownMessages()).toEqual([]);
  expect(localStorage.getItem('gengar.lastChat')).toBeNull();
  await wait(250);
  expect(column().queryByRole('link', { name: /Repot the fern/ })).toBeNull();
  expect(column().getByRole('link', { name: /Build a kite/ })).toBeDefined();
  expect(api.deleteChat.mock.calls).toEqual([['1', NOTHING_TO_DECIDE]]);

  // The chat's own entry became the new chat's, so Back leads to what was open before it.
  expect(push).not.toHaveBeenCalled();
  expect(history.length).toBe(entries);
  history.back();
  await wait(50);
  expect(document.location.pathname).toBe('/chats/2');
});

test("a delete drops the chat's stored text and keeps the new chat's", async () => {
  localStorage.setItem('gengar.draft.new', JSON.stringify({ text: 'Plan a picnic' }));
  localStorage.setItem('gengar.draft.2', JSON.stringify({ text: 'And the tail?' }));
  const firstSends = [
    { sendId: 'a', chatId: '1', text: 'Repot the fern' },
    { sendId: 'b', chatId: '2', text: 'Build a kite' },
  ];
  localStorage.setItem('gengar.firstSends', JSON.stringify(firstSends));
  await openPage('/chats/1');
  fireEvent.change(field(), { target: { value: 'And in winter?' } });
  expect(localStorage.getItem('gengar.draft.1')).not.toBeNull();
  await askToDelete();
  const answer = holdDelete();
  await pressDeleteInQuestion();
  expect(localStorage.getItem('gengar.draft.1')).not.toBeNull();

  const keptAtTheMove: (string | null)[] = [];
  const replace = history.replaceState.bind(history);
  vi.spyOn(history, 'replaceState').mockImplementation((...to) => {
    keptAtTheMove.push(localStorage.getItem('gengar.draft.1'));
    keptAtTheMove.push(localStorage.getItem('gengar.firstSends'));
    replace(...to);
  });
  await answer(ok(undefined));
  expect(keptAtTheMove).toEqual([null, JSON.stringify([firstSends[1]])]);
  expect(field().value).toBe('Plan a picnic');
  expect(localStorage.getItem('gengar.draft.2')).toContain('And the tail?');
  expect(localStorage.getItem('gengar.draft.1')).toBeNull();
});

test.each<[string, boolean, boolean]>([
  ['a phone, by touch', false, false],
  ['a phone, by key', false, true],
  ['a desktop, by mouse', true, false],
  ['a desktop, by key', true, true],
])(
  'the focus after a delete goes by width and shows no ring after a tap: %s',
  async (_, isWide, showedRing) => {
    isDesktop = isWide;
    await openPage('/chats/1');
    menuButton().focus();
    await askToDelete();
    api.deleteChat.mockImplementation(async () => {
      serverWithout('1');
      return ok(undefined);
    });
    // jsdom does not know how the focus came.
    const find = document.querySelector.bind(document);
    vi.spyOn(document, 'querySelector').mockImplementation((selector: string) => {
      if (!selector.endsWith(':focus-visible')) return find(selector);
      return showedRing ? find(selector.replace(':focus-visible', '')) : null;
    });
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    await pressDeleteInQuestion();
    await settle();
    expect(document.location.pathname).toBe('/');
    const focused = isWide ? field() : chatListButton();
    expect(document.activeElement).toBe(focused);
    expect(focus.mock.contexts.at(-1)).toBe(focused);
    expect(focus.mock.lastCall).toEqual([{ focusVisible: showedRing }]);
  },
);

test('Chat deleted is said once, by the page', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  await sendText('And in winter?');
  await askToDelete();
  const answer = holdDelete();
  await pressDeleteInQuestion();
  const heard = followStatusLine();
  await answer(ok(undefined));
  await wait(250);
  // What stood in the line goes with the chat.
  expect(heard.filter(([words]) => words !== '')).toEqual([['Chat deleted', false]]);
  expect(statusLine()).toBe('Chat deleted');
  expect(listLines()).toBe('');
});

test("the bar's menu waits for a move that is asked", async () => {
  await openPage('/chats/1');
  const answer = holdArchive();
  await archiveFromBar();
  expect(menuButton().getAttribute('aria-disabled')).toBe('true');
  await press(menuButton());
  expect(document.querySelector('.chat-menu[open]')).toBeNull();
  await answer(ok(undefined));
  expect(menuButton().getAttribute('aria-disabled')).toBeNull();
  const menu = await openMenu();
  expect(menu.getByRole('button', { name: 'Put back' })).toBeDefined();
});

test.each(['the bar', 'its row'])(
  'a chat deleted with its Undo leaves no Undo behind: archived from %s',
  async (from) => {
    isDesktop = true;
    await openPage('/chats/1');
    if (from === 'the bar') await archiveFromBar();
    else await archiveFromRow(column(), 'Repot the fern');
    expect(column().queryByRole('button', { name: 'Undo' })).not.toBeNull();
    const linesBefore = listLines();
    await askToDelete();
    const answer = holdDelete();
    await pressDeleteInQuestion();
    const heard = followStatusLine();
    const undoRow = column().getByRole('button', { name: 'Undo' });
    const kiteRow = column().getByRole('link', { name: /Build a kite/ });
    await answer(ok(undefined));
    // For a moment the rows move up under the finger.
    await press(undoRow);
    await press(kiteRow);
    expect(document.location.pathname).toBe('/');
    expect(api.unarchiveChat).not.toHaveBeenCalled();

    await wait(450);
    expect(column().queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(ledgeNotice()).toBeNull();
    expect(heard.filter(([words]) => words !== '')).toEqual([['Chat deleted', false]]);
    expect(listLines()).toBe(linesBefore);
  },
);

test.each<[string, 'archive' | 'put-back', string]>([
  ['the bar', 'archive', '1'],
  ['its row', 'archive', '1'],
  ['the bar', 'put-back', '4'],
  ['its row', 'put-back', '4'],
])(
  'a chat deleted after a failed archive leaves no failure behind: from %s, %s',
  async (from, moveAct, id) => {
    isDesktop = true;
    api.listChats.mockResolvedValue(ok([...chats, shelf]));
    api.archiveChat.mockResolvedValue(noConnection);
    api.unarchiveChat.mockResolvedValue(noConnection);
    await openPage(`/chats/${id}`);
    const isArchive = moveAct === 'archive';
    if (!isArchive) await press(column().getByRole('button', { name: 'Archived' }));
    if (from === 'its row') {
      const name = isArchive ? 'Repot the fern' : 'Paint the shelf';
      await actFromRow(column(), name, isArchive ? 'Archive' : 'Put back');
    } else if (isArchive) await archiveFromBar();
    else await press(putBackButton());
    expect(ledgeNotice()).toContain('no connection');
    expect(column().queryByRole('button', { name: 'Try again' })).not.toBeNull();
    const linesBefore = listLines();

    await askToDelete();
    const answer = holdDelete(id);
    await pressDeleteInQuestion();
    const heard = followStatusLine();
    await answer(ok(undefined));
    await wait(450);
    expect(ledgeNotice()).toBeNull();
    expect(column().queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(heard.filter(([words]) => words !== '')).toEqual([['Chat deleted', false]]);
    expect(listLines()).toBe(linesBefore);
  },
);

test.each([
  ['204', ok(undefined)],
  ['404', missing],
])('Back during a delete leaves the page where Back led: %s', async (_, given) => {
  isDesktop = true;
  await openPage('/chats/1');
  fireEvent.change(field(), { target: { value: 'And in winter?' } });
  await askToDelete();
  const answer = holdDelete();
  await goTo('/chats/2');
  // The question still names its own chat, and its Delete is for that one.
  expect(questionDialog()?.getAttribute('aria-label')).toBe('Delete “Repot the fern”?');
  await pressDeleteInQuestion();
  expect(api.deleteChat.mock.calls).toEqual([['1', NOTHING_TO_DECIDE]]);
  await answer(given);

  expect(questionDialog()).toBeNull();
  expect(document.location.pathname).toBe('/chats/2');
  expect(title()).toBe('Build a kite');
  expect(statusLine()).toBe('Chat deleted');
  expect(document.activeElement).toBe(field());
  expect(localStorage.getItem('gengar.draft.1')).toBeNull();
  expect(localStorage.getItem('gengar.lastChat')).toBe('2');
  await wait(250);
  expect(column().queryByRole('link', { name: /Repot the fern/ })).toBeNull();
  expect(api.deleteChat).toHaveBeenCalledTimes(1);
});

test('Back during a delete leaves the text of the chat it led to', async () => {
  await openPage('/chats/2');
  fireEvent.change(field(), { target: { value: 'And the tail?' } });
  await goTo('/chats/1');
  await askToDelete();
  const answer = holdDelete();
  await pressDeleteInQuestion();
  await goTo('/chats/2');
  await answer(ok(undefined));
  expect(field().value).toBe('And the tail?');
  expect(localStorage.getItem('gengar.draft.2')).toContain('And the tail?');
  expect(document.activeElement).toBe(chatListButton());
});

test('Back and Forward to the chat during its delete end at the new chat', async () => {
  await openPage('/chats/1');
  await askToDelete();
  const answer = holdDelete();
  await pressDeleteInQuestion();
  await goTo('/chats/2');
  await goTo('/chats/1');
  await answer(ok(undefined));
  expect(document.location.pathname).toBe('/');
  expect(title()).toBe('New chat');
  expect(statusLine()).toBe('Chat deleted');
  await goTo('/chats/1');
  await settle();
  expect(within(messageList()).getByText('This chat does not exist.')).toBeDefined();
});

test('a failure after Back stands in the question', async () => {
  await openPage('/chats/1');
  await askToDelete();
  const answer = holdDelete();
  await pressDeleteInQuestion();
  await goTo('/chats/2');
  await answer(noConnection);
  expect(question().getByRole('alert').textContent).toContain('The chat may already be deleted.');
  expect(questionDialog()?.getAttribute('aria-label')).toBe('Delete “Repot the fern”?');
  expect(document.location.pathname).toBe('/chats/2');
  expect(column().queryByRole('link', { name: /Repot the fern/, hidden: true })).not.toBeNull();
  expect(statusLine()).toBe('');

  const listsRead = api.listChats.mock.calls.length;
  await waitForButton();
  await press(question().getByRole('button', { name: 'Close' }));
  expect(questionDialog()).toBeNull();
  expect(api.listChats).toHaveBeenCalledTimes(listsRead + 1);
  expect(api.deleteChat).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(menuButton());
});

test('a delete whose answer was lost shows the gone chat once the question is closed', async () => {
  await openPage('/chats/1');
  await askToDelete();
  const answer = holdDelete();
  await pressDeleteInQuestion();
  await answer(noConnection);
  serverWithout('1');
  await waitForButton();
  const heard = followStatusLine();
  await press(question().getByRole('button', { name: 'Close' }));
  await settle();
  expect(goneSentence()).not.toBeNull();
  expect(heard).toEqual([[DELETED, false]]);
});

test('a question for a chat deleted elsewhere ends as deleted', async () => {
  await openPage('/chats/1');
  await askToDelete();
  const heard = followStatusLine();
  serverWithout('1');
  await lookAtPage();
  await settle();
  expect(goneSentence()).not.toBeNull();
  expect(questionDialog()?.getAttribute('aria-label')).toBe('Delete “Repot the fern”?');
  // The page behind the question is not heard.
  expect(heard).toEqual([]);

  const answer = holdDelete();
  await pressDeleteInQuestion();
  await answer(missing);
  expect(questionDialog()).toBeNull();
  expect(document.location.pathname).toBe('/');
  expect(heard).toEqual([['Chat deleted', false]]);
});

test('a chat deleted elsewhere is told once its question is closed with Keep', async () => {
  await openPage('/chats/1');
  menuButton().focus();
  await askToDelete();
  const heard = followStatusLine();
  serverWithout('1');
  await lookAtPage();
  await settle();
  await press(question().getByRole('button', { name: 'Keep' }));
  expect(heard).toEqual([[DELETED, false]]);
  expect(document.activeElement).toBe(messageList());
  expect(api.deleteChat).not.toHaveBeenCalled();
});

test('an ended login during a delete reloads the page once', async () => {
  await openPage('/chats/1');
  await askToDelete();
  const answer = holdDelete();
  await pressDeleteInQuestion();
  await answer(loginEnded);
  expect(reload).toHaveBeenCalledTimes(1);
  // The page is about to load anew, so nothing says that the delete failed.
  expect(question().queryByText(/Your login has ended/)).toBeNull();
  expect(question().getByRole('button', { name: 'Deleting' })).toBeDefined();
});

test('an ended login that is still refused is told by the question and then by the page', async () => {
  sessionStorage.setItem('gengar.loginReload', 'yes');
  await openPage('/chats/1');
  await askToDelete();
  const answer = holdDelete();
  await pressDeleteInQuestion();
  await answer(loginEnded);
  expect(reload).not.toHaveBeenCalled();
  expect(question().getByText('Not deleted. Your login has ended.')).toBeDefined();
  expect(ledgeNotice()).toContain('Your login has ended.');

  // Another try takes the page's notice away, as every request does.
  holdDelete();
  await pressDeleteInQuestion();
  expect(ledgeNotice()).toBeNull();
  expect(api.deleteChat).toHaveBeenCalledTimes(2);
});

test('no second question opens over the first', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  await askToDelete();
  await goTo('/chats/2');
  // A browser lets no press through to the page behind the question.
  const menu = await openMenu();
  await press(menu.getByRole('button', { name: 'Delete' }));
  await waitForButton();
  expect(questionDialog()?.getAttribute('aria-label')).toBe('Delete “Repot the fern”?');
  await pressDeleteInQuestion();
  expect(api.deleteChat.mock.calls).toEqual([['1', NOTHING_TO_DECIDE]]);
});

test('a message to the deleted chat whose answer was lost leaves no text behind', async () => {
  await openPage('/chats/1');
  const answerSend = holdSend();
  await sendText('And in winter?');
  await askToDelete();
  const answer = holdDelete();
  await pressDeleteInQuestion();
  await answer(ok(undefined));
  await answerSend(noConnection);
  await settle();
  expect(localStorage.getItem('gengar.draft.1')).toBeNull();
  expect(field().value).toBe('');
  expect(document.location.pathname).toBe('/');
  expect(ledgeNotice()).toBeNull();
});

/** The new chat's first message, whose chat was made and whose answer was lost, seen in that chat. */
async function openMadeChatWithLostMessage() {
  await openPage();
  api.sendMessage.mockResolvedValue(noConnection);
  api.readChat.mockResolvedValue(noConnection);
  await sendText('Plan a picnic');
  await press((await openDrawer()).getByRole('link', { name: /Plan a picnic/ }));
  expect(document.location.pathname).toBe('/chats/3');
  expect(field().value).toBe('Plan a picnic');
}

/** Sends the new chat's first message, opens the chat made for it from the list and deletes it. */
async function deleteMadeChatWhileSending() {
  await openPage();
  const answerSend = holdSend();
  await sendText('Plan a picnic');
  await press((await openDrawer()).getByRole('link', { name: /Plan a picnic/ }));
  expect(document.location.pathname).toBe('/chats/3');
  expect(shownMessages()).toEqual(['YouPlan a picnic', 'GengarWorking']);
  await askToDelete();
  const answer = holdDelete('3');
  await pressDeleteInQuestion();
  await answer(ok(undefined));
  return answerSend;
}

test.each<[string, Answer<string>]>([
  ['202', ok('30')],
  ['404', missing],
  ['a lost one', noConnection],
  ['a conflict', { ok: false, failure: { kind: 'refused', status: 409, sentence: 'Busy' } }],
])('a late answer does not lead to the chat deleted here: %s', async (_, late) => {
  const answerSend = await deleteMadeChatWhileSending();
  expect(document.location.pathname).toBe('/');
  expect(shownMessages()).toEqual([]);
  expect(workingLine()).toBeNull();
  expect(statusLine()).toBe('Chat deleted');
  expect(field()).toMatchObject({ value: '', readOnly: false });
  fireEvent.change(field(), { target: { value: 'Mend the kite' } });

  await answerSend(late);
  await settle();
  expect(document.location.pathname).toBe('/');
  expect(title()).toBe('New chat');
  expect(shownMessages()).toEqual([]);
  expect(field().value).toBe('Mend the kite');
  expect(ledgeNotice()).toBeNull();
  expect(statusLine()).toBe('Chat deleted');
  expect(streams).toEqual({});
  expect(localStorage.getItem('gengar.draft.3')).toBeNull();
  expect(JSON.parse(localStorage.getItem('gengar.draft.new') ?? '')).toEqual({
    text: 'Mend the kite',
  });
});

test('a first message on its way stays when another chat is deleted here', async () => {
  await openPage('/chats/1');
  await askToDelete();
  await goTo('/');
  const answerSend = holdSend();
  await sendText('Plan a picnic');
  const answer = holdDelete();
  await pressDeleteInQuestion();
  await answer(ok(undefined));
  expect(shownMessages()).toEqual(['YouPlan a picnic', 'GengarWorking']);
  await answerSend(ok('30'));
  expect(document.location.pathname).toBe('/chats/3');
});

test('a made chat that is gone leads back to the new chat with its text', async () => {
  await openMadeChatWithLostMessage();
  api.sendMessage.mockResolvedValue(missing);
  serverWithout('3');
  await waitForButton();
  await press(screen.getByRole('button', { name: 'Send' }));
  await settle();
  expect(document.location.pathname).toBe('/');
  expect(title()).toBe('New chat');
  expect(screen.queryByRole('button', { name: 'Menu for this chat' })).toBeNull();
  expect(field().value).toBe('Plan a picnic');
  expect(ledgeNotice()).toContain('Your message is still here.');
  await wait(250);
  expect(column().queryByRole('link', { name: /Plan a picnic/ })).toBeNull();

  // The text goes to a chat of its own.
  api.createChat.mockResolvedValue(ok('5'));
  api.sendMessage.mockResolvedValue(ok('50'));
  await press(screen.getByRole('button', { name: 'Send' }));
  expect(api.sendMessage).toHaveBeenLastCalledWith(
    '5',
    'Plan a picnic',
    expect.any(String),
    FIRST_CHOICE,
    [],
  );
});

test('a made chat found gone from the new chat leaves the address alone', async () => {
  const draft = { text: 'Plan a picnic', sendId: 'send-0', chatId: '3' };
  localStorage.setItem('gengar.draft.new', JSON.stringify(draft));
  serverWithout('3');
  const replace = vi.spyOn(history, 'replaceState');
  await openPage();
  expect(JSON.parse(localStorage.getItem('gengar.draft.new') ?? '')).toEqual({
    text: 'Plan a picnic',
  });
  expect(field().value).toBe('Plan a picnic');
  expect(replace).not.toHaveBeenCalled();
});

test('the menu of a made chat that is gone closes', async () => {
  await openMadeChatWithLostMessage();
  await openMenu();
  serverWithout('3');
  await lookAtPage();
  await settle();
  expect(document.location.pathname).toBe('/');
  expect(document.querySelector('.chat-menu[open]')).toBeNull();
  expect(field().value).toBe('Plan a picnic');
});

test('a made chat deleted from the bar leaves the text of the new chat untied', async () => {
  await openMadeChatWithLostMessage();
  await askToDelete();
  // The text is the new chat's, and stays.
  expect(isToldInQuestion(TEXT_GOES)).toBe(false);
  const answer = holdDelete('3');
  await pressDeleteInQuestion();
  await answer(ok(undefined));
  expect(document.location.pathname).toBe('/');
  expect(field().value).toBe('Plan a picnic');
  expect(JSON.parse(localStorage.getItem('gengar.draft.new') ?? '')).toEqual({
    text: 'Plan a picnic',
  });
  expect(statusLine()).toBe('Chat deleted');
});

// The memories in the delete question

const LOOKING = 'Looking for the memories of this chat';
const NOT_LOADED = 'The memories of this chat did not load, so it cannot be deleted yet.';
const LIST_CHANGED =
  'Not deleted: the memories of this chat have changed. Look at the list, then press Delete again.';

function memory(id: string, text: string): ChatMemory {
  return { id, text, kind: 'preference', isPinned: false, isReplaced: false, createdAt };
}

const NOTE =
  'An older version that is not listed is deleted with the memory that replaced it, and stays when that one is kept.';
const walnuts = memory('11', 'Is allergic to walnuts');
const tea = memory('12', 'Drinks tea without milk');
const rowing = memory('13', 'Goes rowing on Tuesdays');
const welsh = { ...memory('19', 'Speaks Welsh'), reason: 'It also came up in another chat.' };

function memoriesOf(
  deleted: ChatMemory[],
  staying: ChatMemoryLists['staying'] = [],
): ChatMemoryLists {
  return { deleted, staying, olderVersionsNote: NOTE };
}

/** The server refuses, because the memories are these now. */
function changedTo(lists: ChatMemoryLists): Answer<never> {
  const sentence = 'The memories of this chat have changed';
  const body = { error: sentence, ...lists };
  return { ok: false, failure: { kind: 'refused', status: 409, sentence, body } };
}

function inQuestion(name: string) {
  return question().getByRole('button', { name });
}

function questionHeadings() {
  const headings = question().queryAllByRole('heading', { level: 3 });
  return headings.map((heading) => heading.textContent);
}

/** The words over and in each row, and its button. */
function memoryRows() {
  const rows = question().queryAllByRole('listitem');
  return rows.map((row) =>
    Array.from(row.querySelectorAll('p, button'), (part) => part.textContent),
  );
}

/** Every word of the question's own status and alert from now on. */
function followQuestion() {
  const heard: [string, string][] = [];
  for (const role of ['status', 'alert']) {
    const line = question().getByRole(role);
    const observer = new MutationObserver(() => {
      const words = line.textContent ?? '';
      if (words !== '' && heard.at(-1)?.[1] !== words) heard.push([role, words]);
    });
    observer.observe(line, { childList: true, characterData: true, subtree: true });
  }
  return heard;
}

/** The question of the open chat, once its memories stand in it. */
async function askWithMemories(lists: ChatMemoryLists) {
  api.readChatMemories.mockResolvedValue(ok(lists));
  await openPage('/chats/1');
  await askToDelete();
}

test('the list is told once, and the focus stays on the safe button', async () => {
  const answer = holdNext(api.readChatMemories);
  await openPage('/chats/1');
  const menu = await openMenu();
  await press(menu.getByRole('button', { name: 'Delete' }));
  const heard = followQuestion();
  const pageHeard = followStatusLine();
  const keep = inQuestion('Keep');
  expect(document.activeElement).toBe(keep);
  expect(isToldInQuestion('This cannot be undone.')).toBe(true);
  expect(question().queryByText(LOOKING, { selector: '.delete-question-looking' })).toBeNull();
  await wait(900);
  expect(question().getByText(LOOKING, { selector: '.delete-question-looking' })).toBeDefined();
  await press(inQuestion('Delete'));
  expect(api.deleteChat).not.toHaveBeenCalled();

  await answer(ok(memoriesOf([walnuts, tea], [welsh])));
  expect(questionHeadings()).toEqual(['2 memories go', '1 memory stays']);
  // The safe button keeps the focus and tells itself from the rows.
  expect(inQuestion('Keep chat')).toBe(keep);
  expect(document.activeElement).toBe(keep);
  await press(inQuestion('Keep Drinks tea without milk'));
  expect(questionHeadings()[0]).toBe('1 memory goes, 1 kept');
  expect(heard).toEqual([
    ['status', LOOKING],
    ['status', '2 memories go. You can keep each of them'],
  ]);
  expect(pageHeard).toEqual([]);

  // Its 800 ms start when the list stands.
  await press(inQuestion('Delete'));
  expect(api.deleteChat).not.toHaveBeenCalled();
  await pressDeleteInQuestion();
  expect(api.deleteChat.mock.calls).toEqual([
    ['1', { deletedMemoryIds: ['11'], keptMemoryIds: ['12'], pinnedMemoryIds: [] }],
  ]);
});

test('no memories: the question is as short as ever', async () => {
  await askWithMemories(memoriesOf([]));
  await wait(400);
  expect(questionHeadings()).toEqual([]);
  expect(question().getByRole('status').textContent).toBe('');
  expect(questionDialog()?.querySelector('.delete-question-top:last-child')).not.toBeNull();
  expect(inQuestion('Keep')).toBeDefined();
});

test('only memories that stay: No memory goes', async () => {
  await askWithMemories(memoriesOf([], [welsh]));
  expect(questionHeadings()).toEqual(['No memory goes', '1 memory stays']);
  expect(memoryRows()).toEqual([['Speaks Welsh', 'It also came up in another chat.']]);
  expect(question().getByRole('status').textContent).toBe('No memory goes');
  await pressDeleteInQuestion();
  expect(api.deleteChat.mock.calls).toEqual([['1', NOTHING_TO_DECIDE]]);
});

test('everything kept: the chat goes alone', async () => {
  await askWithMemories(memoriesOf([walnuts, tea]));
  await press(inQuestion('Keep Is allergic to walnuts'));
  await press(inQuestion('Keep Drinks tea without milk'));
  expect(questionHeadings()).toEqual(['No memory goes, 2 kept']);
  await pressDeleteInQuestion();
  expect(api.deleteChat.mock.calls).toEqual([
    ['1', { deletedMemoryIds: [], keptMemoryIds: ['11', '12'], pinnedMemoryIds: [] }],
  ]);
  expect(questionDialog()).toBeNull();
  await settle();
  expect(statusLine()).toBe('Chat deleted, 2 memories kept');
});

test.each<[string, () => void]>([
  ['Close', () => fireEvent.click(inQuestion('Close'))],
  ['a press beside it', () => fireEvent.click(questionDialog() as Element, { clientX: -9 })],
])('a chat already gone leaves the question until it is closed: %s', async (_name, close) => {
  await askWithMemories(memoriesOf([walnuts, tea]));
  await press(inQuestion('Keep Drinks tea without milk'));
  const answer = holdDelete();
  await pressDeleteInQuestion();
  serverWithout('1');
  await answer(missing);
  expect(question().getByRole('alert').textContent).toBe(
    'This chat was already deleted. A memory you kept may be gone with it.',
  );
  expect(questionHeadings()).toEqual(['1 memory you wanted to keep']);
  await wait(900);
  expect(inQuestion('Delete').getAttribute('aria-disabled')).toBe('true');
  await press(inQuestion('Delete'));
  expect(api.deleteChat).toHaveBeenCalledTimes(1);
  close();
  await settle();
  expect(questionDialog()).toBeNull();
  expect(document.location.pathname).toBe('/');
  expect(statusLine()).toBe('Chat deleted');
});

test('memories that did not load are read again, and until then nothing is deleted', async () => {
  api.readChatMemories.mockResolvedValueOnce(noConnection);
  await openPage('/chats/1');
  await askToDelete();
  expect(question().getByRole('alert').textContent).toBe(NOT_LOADED);
  await pressDeleteInQuestion();
  expect(api.deleteChat).not.toHaveBeenCalled();

  const answer = holdNext(api.readChatMemories);
  await press(inQuestion('Try again'));
  expect(question().getByRole('alert').textContent).toBe('');
  expect(question().queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(document.activeElement).toBe(inQuestion('Keep'));
  await answer(ok(memoriesOf([walnuts])));
  expect(questionHeadings()).toEqual(['1 memory goes']);
  expect(document.activeElement).toBe(inQuestion('Keep chat'));
});

test('a chat that is gone when its memories are read ends as deleted', async () => {
  const answer = holdNext(api.readChatMemories);
  await openPage('/chats/1');
  await askToDelete();
  serverWithout('1');
  await answer(missing);
  await settle();
  expect(questionDialog()).toBeNull();
  expect(document.location.pathname).toBe('/');
  expect(statusLine()).toBe('Chat deleted');
  expect(api.deleteChat).not.toHaveBeenCalled();
});

test('an ended login found by the memories reloads the page, which says nothing else', async () => {
  const answer = holdNext(api.readChatMemories);
  await openPage('/chats/1');
  await askToDelete();
  await answer(loginEnded);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(question().getByRole('alert').textContent).toBe('');
  expect(question().queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(inQuestion('Delete').getAttribute('aria-disabled')).toBe('true');
});

test('while it deletes no Keep counts, and a lost answer sends the same choices again', async () => {
  await askWithMemories(memoriesOf([walnuts, tea]));
  await press(inQuestion('Keep Drinks tea without milk'));
  const answer = holdDelete();
  await pressDeleteInQuestion();
  expect(inQuestion('Deleting')).toBeDefined();
  const kept = inQuestion('Kept Drinks tea without milk');
  await press(kept);
  await press(inQuestion('Keep Is allergic to walnuts'));
  await press(inQuestion('Keep chat'));
  // A finger that goes down now and comes up after the failure would give a kept memory away.
  fireEvent.pointerDown(kept);
  await answer(noConnection);
  fireEvent.click(kept, { detail: 1 });
  expect(questionHeadings()).toEqual(['1 memory goes, 1 kept']);
  expect(question().getByRole('alert').textContent).toBe(
    'The server’s answer did not come. The chat may already be deleted. Press Delete to try again with the same choices, or close and ask again to change them.',
  );
  expect(inQuestion('Close')).toBeDefined();

  await press(inQuestion('Keep Is allergic to walnuts'));
  expect(inQuestion('Keep Is allergic to walnuts').getAttribute('aria-disabled')).toBe('true');
  await pressDeleteInQuestion();
  const decision = { deletedMemoryIds: ['11'], keptMemoryIds: ['12'], pinnedMemoryIds: [] };
  expect(api.deleteChat.mock.calls).toEqual([
    ['1', decision],
    ['1', decision],
  ]);
  expect(api.readChatMemories).toHaveBeenCalledTimes(1);
});

test('a changed list stands in place of the old one, and Delete keeps the focus and waits', async () => {
  const scrolledTo: (string | null)[] = [];
  HTMLElement.prototype.scrollIntoView = function note() {
    scrolledTo.push(this.textContent);
  };
  await askWithMemories(memoriesOf([walnuts, tea]));
  await press(inQuestion('Keep Drinks tea without milk'));
  const answer = holdDelete();
  await wait(850);
  inQuestion('Delete').focus();
  await press(inQuestion('Delete'));
  const heard = followQuestion();
  scrolledTo.length = 0;
  await answer(changedTo(memoriesOf([rowing, walnuts, tea])));
  expect(questionHeadings()).toEqual(['2 memories go, 1 kept']);
  expect(memoryRows()).toEqual([
    ['New in this list', 'Goes rowing on Tuesdays', 'Keep'],
    ['Is allergic to walnuts', 'Keep'],
    ['Drinks tea without milk', 'Kept'],
  ]);
  expect(scrolledTo).toEqual([expect.stringContaining('Goes rowing on Tuesdays')]);
  expect(heard).toEqual([['alert', `${LIST_CHANGED}2 memories go, 1 kept.`]]);
  expect(document.activeElement).toBe(inQuestion('Delete'));

  // No press counts for a moment, also not one on Keep chat.
  await press(inQuestion('Kept Drinks tea without milk'));
  await press(inQuestion('Keep chat'));
  await press(inQuestion('Delete'));
  expect(questionHeadings()).toEqual(['2 memories go, 1 kept']);
  await waitForButton();
  await press(inQuestion('Keep Goes rowing on Tuesdays'));
  await press(inQuestion('Delete'));
  expect(api.deleteChat).toHaveBeenCalledTimes(1);
  // The alert is not said again for a press on Keep.
  expect(heard).toHaveLength(1);
  await pressDeleteInQuestion();
  expect(api.deleteChat.mock.lastCall).toEqual([
    '1',
    { deletedMemoryIds: ['11'], keptMemoryIds: ['13', '12'], pinnedMemoryIds: [] },
  ]);
});

test('the first memory of a chat that comes with a refusal is scrolled to', async () => {
  await askWithMemories(memoriesOf([]));
  const answer = holdDelete();
  await pressDeleteInQuestion();
  const scrolled = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
  await answer(changedTo(memoriesOf([walnuts])));
  expect(memoryRows()).toEqual([['New in this list', 'Is allergic to walnuts', 'Keep']]);
  expect(scrolled.mock.contexts).toEqual([question().getByRole('listitem')]);
});

test('closed, the choices are dropped and the memories are read again', async () => {
  await askWithMemories(memoriesOf([walnuts, tea]));
  await press(inQuestion('Keep Drinks tea without milk'));
  // A slip beside the question loses no choice.
  fireEvent.click(questionDialog() as HTMLElement, { clientX: -9, clientY: -9 });
  expect(questionHeadings()).toEqual(['1 memory goes, 1 kept']);
  await press(inQuestion('Keep chat'));
  expect(questionDialog()).toBeNull();
  await waitForButton();
  await askToDelete();
  expect(questionHeadings()).toEqual(['2 memories go']);
  expect(api.readChatMemories.mock.calls).toEqual([['1'], ['1']]);
  expect(api.deleteChat).not.toHaveBeenCalled();
});

test('an answer after closing stands in no other question', async () => {
  const answerFern = holdNext(api.readChatMemories);
  await openPage('/chats/1');
  await askToDelete();
  await press(inQuestion('Keep'));
  await waitForButton();
  const answerKite = holdNext(api.readChatMemories);
  await goTo('/chats/2');
  await askToDelete();
  await answerFern(ok(memoriesOf([walnuts])));
  expect(questionDialog()?.getAttribute('aria-label')).toBe('Delete “Build a kite”?');
  expect(questionHeadings()).toEqual([]);
  await pressDeleteInQuestion();
  expect(api.deleteChat).not.toHaveBeenCalled();
  await answerKite(ok(memoriesOf([tea])));
  expect(memoryRows()).toEqual([['Drinks tea without milk', 'Keep']]);
});

test('archiving asks for no memories', async () => {
  await openPage('/chats/1');
  await archiveFromBar();
  await press(undoButton());
  expect(api.archiveChat).toHaveBeenCalledTimes(1);
  expect(api.readChatMemories).not.toHaveBeenCalled();
});

// Deleted from a row of the chat list

type List = ReturnType<typeof within>;

/** The list in sight: the drawer, opened for it, or the column. */
async function listInSight() {
  return isDesktop ? column() : await openDrawer();
}

/** Asks from a row, deletes, and gives the answer. */
async function deleteFromRow(list: List, name: string, id: string, given = ok(undefined)) {
  await actFromRow(list, name, 'Delete');
  const answer = holdDelete(id);
  await pressDeleteInQuestion();
  await answer(given);
}

/** Every word of the three lines from now on, with whether the question was open then. */
function followLines() {
  const heard: [string, string, boolean][] = [];
  const lines = {
    page: '.frame > [role="status"]',
    column: '.frame-column .chat-list > [role="status"]',
    drawer: '.chat-list-drawer .chat-list > [role="status"]',
  };
  for (const [place, selector] of Object.entries(lines)) {
    const line = document.querySelector(selector) as HTMLElement;
    const observer = new MutationObserver(() => {
      if (line.textContent) heard.push([place, line.textContent, questionDialog() !== null]);
    });
    observer.observe(line, { childList: true, characterData: true, subtree: true });
  }
  return heard;
}

/** Lets a test widen the window past 900 px, which jsdom cannot. */
function widthThatChanges() {
  const queries: (EventTarget & { matches: boolean })[] = [];
  vi.stubGlobal('matchMedia', (query: string) => {
    const matches = query === '(min-width: 56.25em)' && isDesktop;
    const watched = Object.assign(new EventTarget(), { matches });
    queries.push(watched);
    return watched;
  });
  return (isWide: boolean) => {
    isDesktop = isWide;
    act(() => {
      for (const query of queries) {
        query.matches = isWide;
        query.dispatchEvent(Object.assign(new Event('change'), { matches: isWide }));
      }
    });
  };
}

test.each<[string, boolean, string, string]>([
  ['the drawer', false, 'chats', 'Build a kite'],
  ['the column', true, 'chats', 'Build a kite'],
  ['the drawer, Archived', false, 'archived', 'Paint the shelf'],
  ['the column, Archived', true, 'archived', 'Paint the shelf'],
])('Delete from a row asks about that chat: %s', async (_, isWide, view, name) => {
  isDesktop = isWide;
  api.listChats.mockResolvedValue(ok([...chats, shelf, bench]));
  await openPage('/chats/1');
  const list = await listInSight();
  if (view === 'archived') await press(list.getByRole('button', { name: 'Archived' }));
  const listsRead = api.listChats.mock.calls.length;
  rowMenu(list, name).focus();
  await actFromRow(list, name, 'Delete');
  expect(questionDialog()?.getAttribute('aria-label')).toBe(`Delete “${name}”?`);
  expect(document.activeElement).toBe(question().getByRole('button', { name: 'Keep' }));
  // Whether a reply runs there can have changed since the list was read.
  expect(api.listChats).toHaveBeenCalledTimes(listsRead + 1);

  await press(question().getByRole('button', { name: 'Keep' }));
  expect(questionDialog()).toBeNull();
  expect(document.activeElement).toBe(rowMenu(list, name));
  expect(drawerIsOpen()).toBe(!isWide);
  expect(api.deleteChat).not.toHaveBeenCalled();
  expect(api.listChats).toHaveBeenCalledTimes(listsRead + 1);
});

test.each([true, false])(
  "a row's question says that the reply is stopped only while one runs: %s",
  async (hasRunningReply) => {
    api.listChats.mockResolvedValue(ok([chats[0] as ChatSummary, { ...kite, hasRunningReply }]));
    await openPage('/chats/1');
    const drawer = await openDrawer();
    await actFromRow(drawer, 'Build a kite', 'Delete');
    expect(isToldInQuestion(REPLY_STOPS)).toBe(hasRunningReply);
  },
);

test.each([true, false])(
  "a row's question follows the list that is read when it opens: a reply runs: %s",
  async (runsNow) => {
    const [open] = chats as [ChatSummary];
    api.listChats.mockResolvedValue(ok([open, { ...kite, hasRunningReply: !runsNow }]));
    await openPage('/chats/1');
    const drawer = await openDrawer();
    api.listChats.mockResolvedValue(ok([open, { ...kite, hasRunningReply: runsNow }]));
    await actFromRow(drawer, 'Build a kite', 'Delete');
    expect(isToldInQuestion(REPLY_STOPS)).toBe(runsNow);
  },
);

test("Delete in a row's menu takes the row's failure away", async () => {
  api.archiveChat.mockResolvedValue(noConnection);
  await openPage('/chats/1');
  const drawer = await openDrawer();
  await actFromRow(drawer, 'Build a kite', 'Archive');
  expect(drawer.getByRole('button', { name: 'Try again' })).toBeDefined();
  await actFromRow(drawer, 'Build a kite', 'Delete');
  await press(question().getByRole('button', { name: 'Keep' }));
  expect(drawer.queryByRole('button', { name: 'Try again' })).toBeNull();
});

test.each<[string, () => Promise<unknown>]>([
  ['Keep', () => press(question().getByRole('button', { name: 'Keep' }))],
  ['Delete', () => pressDeleteInQuestion()],
])('a second tap after the question presses no row: %s', async (_, closeQuestion) => {
  api.listChats.mockResolvedValue(ok([...chats, shelf]));
  await openPage('/chats/1');
  const drawer = await openDrawer();
  await actFromRow(drawer, 'Build a kite', 'Delete');
  api.deleteChat.mockImplementation(async () => {
    serverWithout('2');
    return ok(undefined);
  });
  await closeQuestion();
  expect(questionDialog()).toBeNull();
  await press(drawer.getByRole('link', { name: /Repot the fern/ }));
  await press(rowMenu(drawer, 'Repot the fern'));
  await press(drawer.getByRole('button', { name: 'New chat' }));
  expect(drawerIsOpen()).toBe(true);
  expect(document.location.pathname).toBe('/chats/1');
  expect(document.querySelector('.chat-menu[open]')).toBeNull();
});

test('a row deletes its own chat once and leaves the open one', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  fireEvent.change(field(), { target: { value: 'And in winter?' } });
  await actFromRow(column(), 'Build a kite', 'Delete');
  // The list is read anew behind the question, in another order.
  api.listChats.mockResolvedValue(ok([...chats].reverse()));
  await lookAtPage();
  const answer = holdDelete('2');
  await wait(850);
  const button = question().getByRole('button', { name: 'Delete' });
  fireEvent.click(button);
  fireEvent.click(button);
  await settle();
  await answer(ok(undefined));
  await wait(250);
  expect(api.deleteChat.mock.calls).toEqual([['2', NOTHING_TO_DECIDE]]);
  expect(column().queryByRole('link', { name: /Build a kite/ })).toBeNull();
  expect(document.location.pathname).toBe('/chats/1');
  expect(shownMessages()).toEqual(['YouQuestion 1', 'GengarAnswer 1']);
  expect(field().value).toBe('And in winter?');
});

test("deleted from the drawer, only the drawer's list says so", async () => {
  await openPage('/chats/1');
  const drawer = await openDrawer();
  const heard = followLines();
  await deleteFromRow(drawer, 'Build a kite', '2');
  await wait(250);
  expect(heard).toEqual([['drawer', 'Chat deleted', false]]);
  expect(drawerIsOpen()).toBe(true);
  expect(document.activeElement).toBe(rowMenu(drawer, 'Repot the fern'));
});

test('the list tells how many memories a delete from its row kept', async () => {
  api.readChatMemories.mockResolvedValue(ok(memoriesOf([walnuts, tea])));
  await openPage('/chats/1');
  const drawer = await openDrawer();
  await actFromRow(drawer, 'Build a kite', 'Delete');
  await press(inQuestion('Keep Drinks tea without milk'));
  const heard = followLines();
  await pressDeleteInQuestion();
  await wait(250);
  expect(heard).toEqual([['drawer', 'Chat deleted, 1 memory kept', false]]);
});

test('deleted from the column, only the column says so', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  const heard = followLines();
  await deleteFromRow(column(), 'Build a kite', '2', missing);
  await wait(250);
  expect(heard).toEqual([['column', 'Chat deleted', false]]);
  expect(document.activeElement).toBe(rowMenu(column(), 'Repot the fern'));
});

test.each([true, false])(
  'the focus after a delete from a row moves once, with the ring of Delete: %s',
  async (showedRing) => {
    await openPage('/chats/1');
    const drawer = await openDrawer();
    await actFromRow(drawer, 'Build a kite', 'Delete');
    const answer = holdDelete('2');
    // jsdom does not know how the focus came.
    const find = document.querySelector.bind(document);
    vi.spyOn(document, 'querySelector').mockImplementation((selector: string) => {
      if (!selector.endsWith(':focus-visible')) return find(selector);
      return showedRing ? find(selector.replace(':focus-visible', '')) : null;
    });
    await pressDeleteInQuestion();
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    // As in a browser, where the closing row is inert and takes no focus.
    rowMenu(drawer, 'Build a kite').setAttribute('disabled', '');
    await answer(ok(undefined));
    const moves = focus.mock.contexts.map((target, index) => [target, focus.mock.calls[index]]);
    expect(moves.slice(1)).toEqual([
      [rowMenu(drawer, 'Repot the fern'), [{ focusVisible: showedRing }]],
    ]);
  },
);

test('the open chat deleted from the drawer leaves the drawer open', async () => {
  await openPage('/chats/1');
  const drawer = await openDrawer();
  const heard = followLines();
  const push = vi.spyOn(history, 'pushState');
  await deleteFromRow(drawer, 'Repot the fern', '1');
  expect(drawerIsOpen()).toBe(true);
  expect(document.location.pathname).toBe('/');
  expect(push).not.toHaveBeenCalled();
  expect(title()).toBe('New chat');
  expect(shownMessages()).toEqual([]);
  expect(document.activeElement).toBe(rowMenu(drawer, 'Build a kite'));
  await wait(250);
  expect(heard).toEqual([['drawer', 'Chat deleted', false]]);
  expect(drawer.queryByRole('link', { name: /Repot the fern/ })).toBeNull();
});

test('the open chat deleted from the Archived view leaves no Undo', async () => {
  api.archiveChat.mockImplementation(async () => {
    api.listChats.mockResolvedValue(ok([archivedFern, kite]));
    return ok(undefined);
  });
  await openPage('/chats/1');
  await archiveFromBar();
  expect(undoButton()).toBeDefined();
  const drawer = await openDrawer();
  await press(drawer.getByRole('button', { name: 'Archived' }));
  const heard = followLines();
  await deleteFromRow(drawer, 'Repot the fern', '1');
  expect(document.activeElement).toBe(drawer.getByRole('button', { name: 'Back' }));
  await wait(450);
  expect(drawerIsOpen()).toBe(true);
  expect(title()).toBe('New chat');
  expect(ledgeNotice()).toBeNull();
  expect(screen.queryByRole('button', { name: 'Undo', hidden: true })).toBeNull();
  expect(heard).toEqual([['drawer', 'Chat deleted', false]]);
});

test("a delete from a row drops that chat's stored text", async () => {
  const kept = { 'gengar.draft.1': 'And in winter?', 'gengar.draft.new': 'Plan a picnic' };
  for (const [key, text] of Object.entries(kept)) {
    localStorage.setItem(key, JSON.stringify({ text }));
  }
  localStorage.setItem('gengar.draft.2', JSON.stringify({ text: 'And the tail?' }));
  const firstSends = [
    { sendId: 'a', chatId: '1', text: 'Repot the fern' },
    { sendId: 'b', chatId: '2', text: 'Build a kite' },
  ];
  localStorage.setItem('gengar.firstSends', JSON.stringify(firstSends));
  await openPage('/chats/1');
  await deleteFromRow(await openDrawer(), 'Build a kite', '2');
  expect(localStorage.getItem('gengar.draft.2')).toBeNull();
  expect(JSON.parse(localStorage.getItem('gengar.firstSends') ?? '')).toEqual([firstSends[0]]);
  for (const [key, text] of Object.entries(kept)) {
    expect(JSON.parse(localStorage.getItem(key) ?? '')).toMatchObject({ text });
  }
  expect(field().value).toBe('And in winter?');
});

test('the question from a row tells nothing of the open chat', async () => {
  await openPage('/chats/1');
  await sendText('And in winter?');
  fireEvent.change(field(), { target: { value: 'And in spring?' } });
  // A question before has told both.
  await askToDelete();
  expect(isToldInQuestion(REPLY_STOPS)).toBe(true);
  expect(isToldInQuestion(TEXT_GOES)).toBe(true);
  await press(question().getByRole('button', { name: 'Keep' }));
  await waitForButton();
  await actFromRow(await openDrawer(), 'Build a kite', 'Delete');
  expect(question().queryByText(REPLY_STOPS)).toBeNull();
  expect(question().queryByText(TEXT_GOES)).toBeNull();
});

test.each([
  ['And the tail?', true],
  ['  ', false],
])('the question from a row tells of the text kept for that chat: "%s"', async (text, isTold) => {
  localStorage.setItem('gengar.draft.2', JSON.stringify({ text }));
  await openPage('/chats/1');
  await actFromRow(await openDrawer(), 'Build a kite', 'Delete');
  expect(question().queryByText(TEXT_GOES) !== null).toBe(isTold);
});

test('the question from the row of the open chat tells of its reply and text', async () => {
  await openPage('/chats/1');
  await sendText('And in winter?');
  fireEvent.change(field(), { target: { value: 'And in spring?' } });
  await actFromRow(await openDrawer(), 'Repot the fern', 'Delete');
  expect(isToldInQuestion(REPLY_STOPS)).toBe(true);
  expect(isToldInQuestion(TEXT_GOES)).toBe(true);
});

// The owner went on before the answer to a delete from a row

const waysToShutTheDrawer: [string, (widen: (isWide: boolean) => void) => Promise<unknown>][] = [
  ['Back during a delete from a row', () => goTo('/chats/2')],
  ['a drawer shut by a wider window', async (widen) => widen(true)],
];

test.each(
  waysToShutTheDrawer.flatMap(([name, shut]) => [
    [name, 'chats', shut] as const,
    [name, 'archived', shut] as const,
  ]),
)('%s is told by the page: from %s', async (name, view, shut) => {
  const widen = widthThatChanges();
  const isFromArchive = view === 'archived';
  const row = isFromArchive ? 'Paint the shelf' : 'Repot the fern';
  const id = isFromArchive ? '4' : '1';
  api.listChats.mockResolvedValue(ok([...chats, shelf]));
  await openPage('/chats/1');
  const drawer = await openDrawer();
  if (isFromArchive) await press(drawer.getByRole('button', { name: 'Archived' }));
  await actFromRow(drawer, row, 'Delete');
  const answer = holdDelete(id);
  await pressDeleteInQuestion();
  await shut(widen);
  expect(document.querySelector('.chat-list-drawer[open]')).toBeNull();
  expect(questionDialog()?.getAttribute('aria-label')).toBe(`Delete “${row}”?`);
  const heard = followLines();
  await answer(ok(undefined));

  expect(questionDialog()).toBeNull();
  expect(document.activeElement).toBe(isDesktop ? field() : chatListButton());
  await wait(250);
  expect(heard).toEqual([['page', 'Chat deleted', false]]);
  expect(screen.queryByRole('link', { name: new RegExp(row), hidden: true })).toBeNull();
  expect(api.deleteChat.mock.calls).toEqual([[id, NOTHING_TO_DECIDE]]);
  const isBack = name.startsWith('Back');
  if (isBack) expect(document.location.pathname).toBe('/chats/2');
  else expect(document.location.pathname).toBe(isFromArchive ? '/chats/1' : '/');
});

test('a column hidden by a narrower window leaves it to the page to tell', async () => {
  isDesktop = true;
  const widen = widthThatChanges();
  await openPage('/chats/1');
  await actFromRow(column(), 'Build a kite', 'Delete');
  const answer = holdDelete('2');
  await pressDeleteInQuestion();
  widen(false);
  const heard = followLines();
  await answer(ok(undefined));
  expect(heard).toEqual([['page', 'Chat deleted', false]]);
  expect(document.activeElement).toBe(chatListButton());
});

test('Back to the chat during its delete from the column ends at the new chat', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  await actFromRow(column(), 'Build a kite', 'Delete');
  const answer = holdDelete('2');
  await pressDeleteInQuestion();
  await goTo('/chats/2');
  const heard = followLines();
  await answer(ok(undefined));
  expect(document.location.pathname).toBe('/');
  expect(title()).toBe('New chat');
  expect(heard).toEqual([['column', 'Chat deleted', false]]);
  expect(document.activeElement).toBe(rowMenu(column(), 'Repot the fern'));
});

test.each<[string, () => Promise<unknown>]>([
  ['the drawer as it was', async () => {}],
  ['the drawer shut by Back', () => goTo('/chats/2')],
])('a failed delete from a row stands in the question, with %s', async (_, goOn) => {
  await openPage('/chats/1');
  const drawer = await openDrawer();
  await actFromRow(drawer, 'Build a kite', 'Delete');
  const heard = followLines();
  const answer = holdDelete('2');
  await pressDeleteInQuestion();
  await goOn();
  const wasDrawerOpen = document.querySelector('.chat-list-drawer[open]') !== null;
  await answer(noConnection);
  expect(question().getByRole('alert').textContent).toContain('The chat may already be deleted.');
  expect(questionDialog()?.getAttribute('aria-label')).toBe('Delete “Build a kite”?');

  // The delete had worked, which the list tells.
  serverWithout('2');
  const listsRead = api.listChats.mock.calls.length;
  await waitForButton();
  await press(question().getByRole('button', { name: 'Close' }));
  expect(api.listChats.mock.calls.length).toBeGreaterThan(listsRead);
  await wait(250);
  expect(column().queryByRole('link', { name: /Build a kite/, hidden: true })).toBeNull();
  expect(api.deleteChat).toHaveBeenCalledTimes(1);
  expect(document.querySelector('.chat-list-drawer[open]') !== null).toBe(wasDrawerOpen);
  expect(heard.filter(([, words]) => words === 'Chat deleted')).toEqual([]);
});

test('a second try from a row that works is told by its list', async () => {
  await openPage('/chats/1');
  const drawer = await openDrawer();
  const heard = followLines();
  await deleteFromRow(drawer, 'Build a kite', '2', noConnection);
  const answer = holdDelete('2');
  await pressDeleteInQuestion();
  await answer(missing);
  expect(heard).toEqual([['drawer', 'Chat deleted', false]]);
  expect(document.activeElement).toBe(rowMenu(drawer, 'Repot the fern'));
});

test('a delete in the Archived view keeps a failure of the main list', async () => {
  isDesktop = true;
  api.listChats.mockResolvedValue(ok([...chats, shelf, bench]));
  await openPage('/chats/1');
  const answerArchive = holdArchive();
  await archiveFromRow(column(), 'Build a kite');
  await press(column().getByRole('button', { name: 'Archived' }));
  await answerArchive(noConnection);
  await deleteFromRow(column(), 'Paint the shelf', '4');
  expect(document.activeElement).toBe(rowMenu(column(), 'Oil the bench'));
  api.listChats.mockResolvedValue(ok([...chats, bench]));
  await waitForButton();
  await press(column().getByRole('button', { name: 'Back' }));
  expect(column().queryByRole('button', { name: 'Try again' })).not.toBeNull();
  expect(column().getByRole('link', { name: /Build a kite/ })).toBeDefined();
});

test('an answer of a list asked for before the delete does not bring the row back', async () => {
  await openPage('/chats/1');
  const drawer = await openDrawer();
  await actFromRow(drawer, 'Build a kite', 'Delete');
  const answer = holdDelete('2');
  await pressDeleteInQuestion();
  const answerList = holdNext(api.listChats);
  await lookAtPage();
  await answer(ok(undefined));
  await answerList(ok(chats));
  await wait(250);
  expect(drawer.queryByRole('link', { name: /Build a kite/ })).toBeNull();
  expect(drawer.getByRole('link', { name: /Repot the fern/ })).toBeDefined();
});

test('a question kept after a delete still finds a place for the focus', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  await deleteFromRow(column(), 'Build a kite', '2');
  await waitForButton();
  await askToDelete();
  serverWithout('1');
  await lookAtPage();
  await press(question().getByRole('button', { name: 'Keep' }));
  expect(document.activeElement).toBe(messageList());
});

/** The sentence under the name that says when the chat was started. */
function startInQuestion() {
  return questionDialog()?.querySelector('.delete-question-head p')?.textContent;
}

/** The menu button of one row of the column, where names do not tell the rows apart. */
function menuInColumnOf(address: string) {
  const row = document.querySelector(`.frame-column a[href="${address}"]`)?.closest('li');
  return row?.querySelector('.chat-menu-button') as HTMLElement;
}

/** `Build a kite` as it was started then, and another chat of that name. */
function kitesOf(startedAt: Date, twinArchivedAt: string | null): ChatSummary[] {
  const twin = { ...kite, id: '6', archivedAt: twinArchivedAt };
  return [{ ...kite, createdAt: startedAt.toISOString() }, twin];
}

function formatted(date: Date, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat(undefined, options).format(date);
}

const thisYear = new Date().getFullYear();

test.each<[string, string, Date, string | null, Intl.DateTimeFormatOptions]>([
  ['its row', 'in the main list', new Date(thisYear, 0, 3, 14, 5), null, {}],
  ['its row', 'archived', new Date(2020, 11, 24, 14, 5), createdAt, { year: 'numeric' }],
  ['the bar', 'archived', new Date(thisYear, 0, 3, 14, 5), createdAt, {}],
])(
  'two chats of one name are told apart in the question: from %s, the other one %s',
  async (from, _, startedAt, twinArchivedAt, yearOption) => {
    isDesktop = true;
    const kites = kitesOf(startedAt, twinArchivedAt);
    api.listChats.mockResolvedValue(ok(kites));
    await openPage(from === 'the bar' ? '/chats/2' : '/');
    if (from === 'the bar') await askToDelete();
    else {
      await press(menuInColumnOf('/chats/2'));
      await waitForButton();
      const menu = within(document.querySelector<HTMLElement>('.chat-menu[open]') as HTMLElement);
      await press(menu.getByRole('button', { name: 'Delete' }));
    }
    const day = formatted(startedAt, { day: 'numeric', month: 'long', ...yearOption });
    // The time does not break between its digits and AM or PM.
    const time = formatted(startedAt, { hour: 'numeric', minute: '2-digit' }).replace(
      ' ',
      '\u00a0',
    );
    const sentence = `This chat was started on ${day} at ${time}.`;
    expect(startInQuestion()).toBe(sentence);

    // It stands, though the other chat goes and this one gets a name of its own meanwhile.
    api.listChats.mockResolvedValue(ok([{ ...(kites[0] as ChatSummary), title: 'Kite plans' }]));
    await lookAtPage();
    expect(startInQuestion()).toBe(sentence);
  },
);

test.each(['its row', 'the bar'])('a name of its own brings no date: from %s', async (from) => {
  isDesktop = true;
  await openPage('/chats/2');
  if (from === 'the bar') await askToDelete();
  else await actFromRow(column(), 'Build a kite', 'Delete');
  expect(startInQuestion()).toBeUndefined();

  // Nor does one come with a list that brings another chat of that name.
  api.listChats.mockResolvedValue(ok([...chats, { ...kite, id: '6' }]));
  await lookAtPage();
  expect(startInQuestion()).toBeUndefined();
});

test('a name that only looks the same brings the date', async () => {
  isDesktop = true;
  api.listChats.mockResolvedValue(ok([...chats, { ...bench, title: 'build  a ki\u200bte ' }]));
  await openPage('/chats/1');
  await actFromRow(column(), 'Build a kite', 'Delete');
  expect(startInQuestion()).toContain('This chat was started on');
  // The name itself is shown as it is.
  expect(questionDialog()?.getAttribute('aria-label')).toBe('Delete “Build a kite”?');
});

test.each([
  ['the first words', 'Build a kite', null],
  ['a title the page did not know yet', 'Build a kite', 'Kite plans'],
])('the bar tells the date of a list that came after its menu: %s', async (_, words, title) => {
  api.readChat.mockResolvedValue(ok([message('user', words)]));
  const answerList = holdNext(api.listChats);
  // React's development mode reads the list twice, and only the last answer counts.
  const answerLastList = holdNext(api.listChats);
  await openPage('/chats/2');
  const menu = await openMenu();
  const twins = [kite, { ...kite, id: '6' }].map((one) => ({ ...one, title }));
  await answerList(ok(twins));
  await answerLastList(ok(twins));
  await press(menu.getByRole('button', { name: 'Delete' }));
  expect(questionDialog()?.getAttribute('aria-label')).toBe('Delete “Build a kite”?');
  expect(startInQuestion()).toContain('This chat was started on');
});

test('a chat that left the list under its open menu still has its date', async () => {
  isDesktop = true;
  const twin = { ...kite, id: '6', title: 'Build a kite', createdAt: '2020-03-04T09:30:00.000Z' };
  api.listChats.mockResolvedValue(ok([...chats, twin]));
  await openPage('/chats/1');
  await press(menuInColumnOf('/chats/6'));
  await waitForButton();
  api.listChats.mockResolvedValue(ok(chats));
  await lookAtPage();
  const menu = within(document.querySelector<HTMLElement>('.chat-menu[open]') as HTMLElement);
  await press(menu.getByRole('button', { name: 'Delete' }));
  expect(startInQuestion()).toContain('2020');
});

test('a second delete is told by the page too', async () => {
  const widen = widthThatChanges();
  api.listChats.mockResolvedValue(ok([...chats, { ...bench, archivedAt: null }]));
  await openPage('/chats/1');
  const heard = followLines();
  for (const [name, id] of [
    ['Oil the bench', '5'],
    ['Build a kite', '2'],
  ] as const) {
    await actFromRow(await openDrawer(), name, 'Delete');
    const answer = holdDelete(id);
    await pressDeleteInQuestion();
    widen(true);
    await answer(ok(undefined));
    widen(false);
    await waitForButton();
  }
  const told = ['page', 'Chat deleted', false];
  expect(heard).toEqual([told, told]);
}, 10_000);

const waitingCommand: Command = {
  id: '5',
  replyId: '30',
  askedByToolCallId: null,
  command: 'rm old.txt',
  timeout: null,
  status: 'waiting',
  isSudo: false,
  protectedService: null,
  waitsBecause: 'delete',
  warning: null,
  cannotRunMessage: null,
  canAlwaysAllow: true,
  isAlwaysAllowed: false,
  explanation: null,
  usedByToolCallId: null,
  createdAt,
  decidedAt: null,
};

function replyWithCommand(changes: Partial<Command> = {}) {
  const commands = [{ ...waitingCommand, ...changes }];
  return message('assistant', 'I remove it.', { id: '30', commands });
}

function statusWords() {
  return screen.getAllByRole('status').map(({ textContent }) => textContent);
}

/** jsdom has no layout, so the box of a command is given one that shows all of it. */
function giveCommandsAHeight() {
  const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
  rects.mockReturnValue(new DOMRect(0, 0, 358, 20));
}

test('a waiting command is announced', async () => {
  api.readChat.mockResolvedValue(ok([replyWithCommand({ explanation: 'It deletes a file.' })]));
  await openPage('/chats/1');
  expect(screen.getByRole('group', { name: 'Gengar wants to run a command' })).toBeDefined();
  expect(statusWords()).toContain('A command waits for your decision');
});

test('a command that did not load says so', async () => {
  const running = message('assistant', 'I remove it.', { id: '30', status: 'running' });
  api.readChat.mockResolvedValue(ok([running]));
  await openPage('/chats/1');
  api.readChat.mockResolvedValue(noConnection);
  await act(async () => stream('30').onCommandWaiting('5'));
  const notice = 'A command waits for your decision, but it did not load.';
  expect(screen.getByRole('alert').textContent).toBe(notice);

  api.readChat.mockResolvedValue(ok([{ ...replyWithCommand(), status: 'running' }]));
  await press(screen.getByRole('button', { name: 'Try again' }));
  expect(screen.queryByText(notice)).toBeNull();
  expect(screen.getByRole('group', { name: 'Gengar wants to run a command' })).toBeDefined();
});

test('Allow on a card sends one decision and the new reply is followed', async () => {
  giveCommandsAHeight();
  api.readChat.mockResolvedValue(ok([replyWithCommand()]));
  api.decideCommand.mockResolvedValue(ok('31'));
  await openPage('/chats/1');
  expect(api.explainCommand.mock.calls).toEqual([['5', false]]);
  await wait(850);
  const allowed = replyWithCommand({ status: 'allowed', decidedAt: createdAt });
  const next = message('assistant', '', { id: '31', status: 'running' });
  api.readChat.mockResolvedValue(ok([allowed, next]));
  const allow = screen.getByRole('button', { name: 'Allow' });
  fireEvent.click(allow);
  fireEvent.click(allow);
  await settle();
  expect(api.decideCommand.mock.calls).toEqual([['5', 'allow']]);
  expect(statusWords()).toContain('Command allowed');
  expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
  expect(Object.keys(streams)).toEqual(['31']);
});

test.each(['Ask again', 'Deny'])(
  'a press on %s takes the notice of an ended login away',
  async (name) => {
    sessionStorage.setItem('gengar.loginReload', 'yes');
    api.explainCommand.mockResolvedValue(loginEnded);
    api.readChat.mockResolvedValue(ok([replyWithCommand()]));
    await openPage('/chats/1');
    expect(loginNotice()).not.toBeNull();
    // Neither is answered, so nothing brings the notice back.
    api.explainCommand.mockReturnValue(new Promise(() => {}));
    api.decideCommand.mockReturnValue(new Promise(() => {}));
    await wait(850);
    await press(screen.getByRole('button', { name }));
    expect(loginNotice()).toBeNull();
    expect(api.decideCommand.mock.calls).toEqual(name === 'Deny' ? [['5', 'deny']] : []);
  },
);

function commandStep(id: string, changes: Partial<ToolCall> = {}): ToolCall {
  return {
    id,
    parentToolCallId: null,
    name: 'Bash',
    status: 'done',
    textPosition: 0,
    inputText: '{"command":"rm old.txt"}',
    isInputCut: false,
    result: null,
    isResultCut: false,
    ...changes,
  };
}

function replyWithSteps(toolCalls: ToolCall[], changes: Partial<ChatMessage> = {}) {
  return message('assistant', '', { id: '30', toolCalls, ...changes });
}

function lineOf(name: string) {
  return screen.getByRole('button', { name });
}

test('an explanation asked for before leaving is there after coming back', async () => {
  api.readChat.mockResolvedValue(ok([replyWithSteps([commandStep('6')])]));
  let answer = (_: Answer<string>) => {};
  api.explainToolCall.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  await openPage('/chats/1');
  await press(lineOf('Ran a command'));
  expect(screen.getByText('The explanation is on its way.')).toBeDefined();
  await goInHistory('/chats/2');
  answer(ok('Deletes old.txt.'));
  await settle();
  await goInHistory('/chats/1');
  // Every step is closed again.
  expect(screen.queryByText('Deletes old.txt.')).toBeNull();
  await press(lineOf('Ran a command'));
  expect(screen.getByText('Deletes old.txt.')).toBeDefined();
  expect(api.explainToolCall.mock.calls).toEqual([['6', false]]);
});

test('one opening of a command asks once, and nothing else asks', async () => {
  const steps = [commandStep('6', { status: 'running' }), commandStep('7')];
  const running = replyWithSteps(steps, { status: 'running' });
  const readFile = commandStep('8', { name: 'Read', parentToolCallId: '9' });
  const subagent = commandStep('9', { name: 'Agent' });
  api.readChat.mockResolvedValue(ok([running]));
  await openPage('/chats/1');
  const connection = (isThere: boolean) => act(async () => stream('30').onConnection(isThere));
  // As when another tab started them, each event comes once more after a reconnect.
  const send = (toolCall: ToolCall) => act(async () => stream('30').onToolCall(toolCall));
  const goesOn = async () => {
    await send({ ...commandStep('6') });
    await connection(false);
    await connection(true);
    await send({ ...commandStep('6') });
    await send(subagent);
    await send(readFile);
  };
  await goesOn();
  await press(lineOf('Ran 2\u00A0commands'));
  await goesOn();
  await press(lineOf('A subagent did a task'));
  await press(lineOf('Read a file'));
  expect(api.explainToolCall).not.toHaveBeenCalled();

  const [row] = screen.getAllByRole('button', { name: 'rm old.txt' });
  for (let presses = 0; presses < 3; presses += 1) await press(row as HTMLElement);
  await goesOn();
  const ended = replyWithSteps([commandStep('6'), commandStep('7'), subagent, readFile]);
  api.readChat.mockResolvedValue(ok([ended]));
  await act(async () => stream('30').onFinished({ status: 'done', saved: true }));
  await press(lineOf('Ran 2\u00A0commands'));
  await press(lineOf('Ran 2\u00A0commands'));
  expect(screen.getByText('Deletes old.txt.')).toBeDefined();
  expect(api.explainToolCall.mock.calls).toEqual([['6', false]]);
  expect(api.explainCommand).not.toHaveBeenCalled();
});

test('a press on Ask again of a step asks once and takes the notice away', async () => {
  sessionStorage.setItem('gengar.loginReload', 'yes');
  api.explainToolCall.mockResolvedValue(loginEnded);
  api.readChat.mockResolvedValue(ok([replyWithSteps([commandStep('6')])]));
  await openPage('/chats/1');
  await press(lineOf('Ran a command'));
  expect(loginNotice()).not.toBeNull();
  api.explainToolCall.mockReturnValue(new Promise(() => {}));
  await press(screen.getByRole('button', { name: 'Ask again' }));
  expect(loginNotice()).toBeNull();
  expect(screen.getByText('The explanation is on its way.')).toBeDefined();
  expect(document.activeElement).toBe(lineOf('Ran a command'));
  expect(api.explainToolCall.mock.calls).toEqual([
    ['6', false],
    ['6', true],
  ]);
});

test('an opened step that asked becomes its card', async () => {
  const asking = commandStep('6', { status: 'running' });
  api.readChat.mockResolvedValue(ok([replyWithSteps([asking], { status: 'running' })]));
  await openPage('/chats/1');
  await press(lineOf('Working on a command'));
  expect(document.querySelectorAll('.step-details')).toHaveLength(1);

  const commands = [{ ...waitingCommand, askedByToolCallId: '6' }];
  const asked = replyWithSteps([{ ...asking, status: 'failed' }], { status: 'running', commands });
  api.readChat.mockResolvedValue(ok([asked]));
  await act(async () => stream('30').onCommandWaiting('5'));
  await settle();
  expect(screen.getByRole('group', { name: 'Gengar wants to run a command' })).toBeDefined();
  expect(document.querySelectorAll('.step-details, .step-line')).toHaveLength(0);
});

test('a cleared chat shows a marker', async () => {
  const messages = [message('user', 'Before'), message('assistant', 'Yes.'), message('clear', '')];
  api.readChat.mockResolvedValue(ok([...messages, message('user', 'After')]));
  await openPage('/chats/1');
  expect(shownMessages()).toEqual(['YouBefore', 'GengarYes.', 'YouAfter']);
  const marker = screen.getByText('Chat cleared. Gengar starts anew from here.');
  expect(marker.outerHTML).toBe(`<p class="marker">${marker.textContent}</p>`);
  expect(marker.parentElement?.className).toBe('message-list-contents');
  expect(marker.nextElementSibling?.textContent).toBe('YouAfter');
});

test('a command above a clear can still be decided', async () => {
  giveCommandsAHeight();
  const above = replyWithCommand({ explanation: 'It deletes a file.' });
  const below = message('assistant', 'And another.', {
    id: '31',
    commands: [{ ...waitingCommand, id: '6', replyId: '31', explanation: 'It deletes a file.' }],
  });
  const clear = message('clear', '');
  api.readChat.mockResolvedValue(ok([above, clear, below]));
  await openPage('/chats/1');
  expect(screen.getByText('Waiting command 1 of 2')).toBeDefined();
  await wait(850);
  const denied = replyWithCommand({ status: 'denied', decidedAt: createdAt });
  api.readChat.mockResolvedValue(ok([denied, clear, below]));
  await press(screen.getAllByRole('button', { name: 'Deny' })[0] as HTMLElement);
  expect(api.decideCommand.mock.calls).toEqual([['5', 'deny']]);
  expect(screen.getAllByRole('button', { name: 'Deny' })).toHaveLength(1);
});

/** jsdom has no layout, and a list without a height has no strip. */
function giveTheListAHeight() {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(700);
}

function strip() {
  return document.querySelector('.waiting-strip[data-shown="true"]');
}

/** The card and the strip in each drawing, to tell whether they come and go in the same one. */
function watchCardAndStrip() {
  const seen: string[] = [];
  const look = () => {
    const card = document.querySelector('.command-card') ? 'card' : 'no card';
    seen.push(`${card}, ${strip() ? 'strip' : 'no strip'}`);
  };
  const observer = new MutationObserver(look);
  observer.observe(document.body, { childList: true, subtree: true, attributes: true });
  onTestFinished(() => observer.disconnect());
  return seen;
}

test('the strip comes with the first waiting card and goes with the last', async () => {
  giveTheListAHeight();
  const running = message('assistant', 'I remove it.', { id: '30', status: 'running' });
  api.readChat.mockResolvedValue(ok([running]));
  await openPage('/chats/1');
  expect(strip()).toBeNull();
  const seen = watchCardAndStrip();
  const second = { ...waitingCommand, id: '6' };
  const denied: Partial<Command> = { status: 'denied', decidedAt: createdAt };
  const show = async (commands: Command[]) => {
    api.readChat.mockResolvedValue(ok([{ ...running, commands }]));
    await act(async () => stream('30').onCommandWaiting('5'));
    await settle();
  };
  await show([waitingCommand]);
  expect(strip()).not.toBeNull();
  await show([{ ...waitingCommand, ...denied }, second]);
  expect(strip()).not.toBeNull();
  await show([
    { ...waitingCommand, ...denied },
    { ...second, ...denied },
  ]);
  expect(strip()).toBeNull();
  expect(new Set(seen)).toEqual(new Set(['no card, no strip', 'card, strip']));
});

test('a pending decision keeps the strip', async () => {
  giveTheListAHeight();
  api.readChat.mockResolvedValue(ok([replyWithCommand({ explanation: 'It deletes a file.' })]));
  let answer = (_: Answer<undefined>) => {};
  api.decideCommand.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  // The answers of the test arrive as they do in every other one.
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await openPage('/chats/1');
  act(() => vi.advanceTimersByTime(800));
  await press(screen.getByRole('button', { name: 'Deny' }));
  expect(api.decideCommand.mock.calls).toEqual([['5', 'deny']]);
  expect(strip()).not.toBeNull();
  const denied = replyWithCommand({ status: 'denied', decidedAt: createdAt });
  api.readChat.mockResolvedValue(ok([denied]));
  answer(ok(undefined));
  await settle();
  expect(strip()).toBeNull();
});

test('a command that cannot run, a loading chat and a gone chat have no strip', async () => {
  giveTheListAHeight();
  let load = (_: Answer<ChatMessage[]>) => {};
  api.readChat.mockReturnValue(
    new Promise((resolve) => {
      load = resolve;
    }),
  );
  await openPage('/chats/1');
  expect(strip()).toBeNull();
  load(ok([replyWithCommand({ cannotRunMessage: 'Gengar has no sudo helper yet' })]));
  await settle();
  expect(screen.getByRole('group', { name: 'Gengar wanted to run a command' })).toBeDefined();
  expect(strip()).toBeNull();

  const lookAgain = async () => {
    fireEvent(document, new Event('visibilitychange'));
    await settle();
  };
  api.readChat.mockResolvedValue(ok([replyWithCommand()]));
  await lookAgain();
  expect(strip()).not.toBeNull();
  api.readChat.mockResolvedValue(missing);
  await lookAgain();
  expect(screen.getAllByText('This chat was deleted.').length).toBeGreaterThan(0);
  expect(strip()).toBeNull();
});

test('Show waiting command leads to the cards in the order of the chat', async () => {
  giveTheListAHeight();
  const commands = [waitingCommand, { ...waitingCommand, id: '3' }];
  api.readChat.mockResolvedValue(ok([message('assistant', 'Two.', { id: '30', commands })]));
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await openPage('/chats/1');
  act(() => vi.advanceTimersByTime(400));
  const show = screen.getByRole('button', { name: 'Show waiting command' });
  const cards = screen.getAllByRole('group', { name: /^Gengar wants to run a command, / });
  for (const card of [...cards, cards[0]]) {
    fireEvent.click(show);
    expect(document.activeElement).toBe(card);
  }
});

const ALWAYS_ALLOWED = 'Always allowed commands';
const LOST_REMOVAL =
  'The server’s answer did not come. The command may already be removed. Press Remove to try again.';
const alreadyRemoved: Answer<never> = {
  ok: false,
  failure: {
    kind: 'refused',
    status: 404,
    sentence: 'This always allowed command does not exist',
  },
};

/** A clock that the test moves. A press has a time of the real one, which says nothing here. */
function holdClock() {
  latestTime = Math.max(latestTime, performance.now());
  vi.useFakeTimers({ shouldAdvanceTime: true });
  // It starts at zero, and would come once more to the time after a dialog of an earlier test closed,
  // in which no press counts.
  vi.advanceTimersByTime(latestTime + 1000);
  vi.spyOn(Event.prototype, 'timeStamp', 'get').mockReturnValue(Number.POSITIVE_INFINITY);
}

/** Longer than any time in which no press counts, in short parts as in `wait`. */
async function passTime() {
  for (let part = 0; part < 20; part += 1) {
    await act(async () => void vi.advanceTimersByTime(50));
  }
}

/** From now on the server lists these texts, the last as the newest. */
function alwaysAllow(...texts: string[]) {
  const entries = texts.map((command) => ({ id: `id of ${command}`, command, createdAt }));
  api.listAlwaysAllowedCommands.mockResolvedValue(ok(entries));
}

async function openAlwaysAllowed(list: List) {
  await press(list.getByRole('button', { name: ALWAYS_ALLOWED }));
}

/** The commands in the view, and none where the view is not open. */
function alwaysAllowedIn(list: List) {
  return list
    .queryAllByRole('button', { name: /^(Remove|Removing) / })
    .map((button: HTMLElement) => button.getAttribute('aria-label'));
}

/** Presses Remove after the pause that follows each change of the view. */
async function removeEntry(list: List, text: string) {
  act(() => vi.advanceTimersByTime(500));
  await press(list.getByRole('button', { name: `Remove ${text}` }));
}

/** What the view's own line says to a screen reader. */
function saidOfRemovals(list: List) {
  const view = list.getByRole('region', { name: ALWAYS_ALLOWED });
  // The other line in the view tells how a move in the chat list ended.
  return within(view).getAllByRole('status')[0]?.textContent;
}

test('the way into the always allowed view and back', async () => {
  alwaysAllow('rm old.txt', 'rm new.txt');
  await openPage('/chats/1');
  let drawer = await openDrawer();
  await openAlwaysAllowed(drawer);
  expect(drawer.getByRole('heading', { level: 2 }).textContent).toBe(ALWAYS_ALLOWED);
  expect(alwaysAllowedIn(drawer)).toEqual(['Remove rm new.txt', 'Remove rm old.txt']);
  // The hidden column shows the same list, and does not take the focus.
  expect(alwaysAllowedIn(column())).toEqual(alwaysAllowedIn(drawer));
  expect(document.activeElement).toBe(drawer.getByRole('button', { name: 'Back' }));
  expect(drawerIsOpen()).toBe(true);
  expect(document.location.pathname).toBe('/chats/1');

  await press(drawer.getByRole('button', { name: 'Back' }));
  expect(document.activeElement).toBe(drawer.getByRole('button', { name: ALWAYS_ALLOWED }));
  await openAlwaysAllowed(drawer);
  fireEvent.click(screen.getByRole('dialog', { name: 'Chat list' }));
  expect(drawerIsOpen()).toBe(false);
  drawer = await openDrawer();
  expect(drawer.getByRole('button', { name: 'New chat' })).toBeDefined();
  expect(drawer.queryByRole('heading', { name: ALWAYS_ALLOWED })).toBeNull();
});

test('the column keeps the always allowed view until Back', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  await openAlwaysAllowed(column());
  await press(screen.getByRole('button', { name: 'New chat' }));
  await goTo('/chats/2');
  expect(column().getByRole('heading', { name: ALWAYS_ALLOWED })).toBeDefined();
  await press(column().getByRole('button', { name: 'Back' }));
  expect(listed(/Repot the fern/)).toBe(true);
});

test('Undo rows end as the always allowed view opens, and a failure behind it waits', async () => {
  holdClock();
  isDesktop = true;
  await openPage('/chats/1');
  await archiveFromRow(column(), 'Repot the fern', passTime);
  const answer = holdArchive();
  await archiveFromRow(column(), 'Build a kite', passTime);
  api.listChats.mockResolvedValue(ok([archivedFern, kite]));
  await openAlwaysAllowed(column());
  await answer(noConnection);
  await press(column().getByRole('button', { name: 'Back' }));
  expect(column().queryByRole('button', { name: 'Undo' })).toBeNull();
  expect(listed(/Repot the fern/)).toBe(false);
  expect(column().getByText('Not archived: no connection to the server.')).toBeDefined();
});

test('the list is read when the view opens and when the page is looked at again', async () => {
  alwaysAllow('rm old.txt');
  await openPage('/chats/1');
  await lookAtPage();
  const drawer = await openDrawer();
  expect(api.listAlwaysAllowedCommands).not.toHaveBeenCalled();
  await openAlwaysAllowed(drawer);
  expect(api.listAlwaysAllowedCommands).toHaveBeenCalledTimes(1);

  alwaysAllow('rm new.txt');
  await lookAtPage();
  expect(api.listAlwaysAllowedCommands).toHaveBeenCalledTimes(2);
  expect(alwaysAllowedIn(drawer)).toEqual(['Remove rm new.txt']);
  expect(alwaysAllowedIn(column())).toEqual(['Remove rm new.txt']);

  await press(drawer.getByRole('button', { name: 'Back' }));
  await lookAtPage();
  expect(api.listAlwaysAllowedCommands).toHaveBeenCalledTimes(2);
  await openAlwaysAllowed(drawer);
  expect(api.listAlwaysAllowedCommands).toHaveBeenCalledTimes(3);
});

test('an ended login in the view shows the notice at the message box', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  isDesktop = true;
  alwaysAllow('rm old.txt');
  await openPage('/chats/1');
  await openAlwaysAllowed(column());
  sessionStorage.setItem('gengar.loginReload', 'yes');
  api.removeAlwaysAllowedCommand.mockResolvedValueOnce(loginEnded);
  await removeEntry(column(), 'rm old.txt');
  expect(loginNotice()).not.toBeNull();
  expect(saidOfRemovals(column())).toBe('Not removed. Your login has ended.');

  // Whatever asks the server again takes the notice away.
  const answerRemoval = holdNext(api.removeAlwaysAllowedCommand);
  await removeEntry(column(), 'rm old.txt');
  expect(loginNotice()).toBeNull();
  await answerRemoval(loginEnded);
  expect(loginNotice()).not.toBeNull();
  await press(column().getByRole('button', { name: 'Back' }));
  await openAlwaysAllowed(column());
  expect(loginNotice()).toBeNull();
});

test('the view shows no failure while the page loads anew for a login', async () => {
  isDesktop = true;
  api.listAlwaysAllowedCommands.mockResolvedValue(loginEnded);
  await openPage('/chats/1');
  await openAlwaysAllowed(column());
  expect(reload).toHaveBeenCalledTimes(1);
  expect(loginNotice()).toBeNull();
  expect(column().queryByText('The list did not load.')).toBeNull();
  expect(
    column().getByText(
      'These run without asking, in every chat and every run of a loop that has read no code.',
    ),
  ).toBeDefined();
});

test.each([
  ['a 204', ok(undefined), 'Removed'],
  ["the server's 404", alreadyRemoved, 'Removed'],
  ['a read without it after a lost answer', noConnection, LOST_REMOVAL],
])('a removal reads the open chat again: %s', async (_name, answer, words) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const decided: Partial<Command> = { status: 'allowed', decidedAt: createdAt };
  const card = (isAlwaysAllowed: boolean) =>
    ok([replyWithCommand({ ...decided, isAlwaysAllowed })]);
  api.readChat.mockResolvedValue(card(true));
  alwaysAllow('rm old.txt', 'rm new.txt');
  await openPage('/chats/1');
  const runsWithoutAsking = () => messageList().textContent?.includes('runs without asking');
  expect(runsWithoutAsking()).toBe(true);
  const drawer = await openDrawer();
  await openAlwaysAllowed(drawer);

  api.readChat.mockClear();
  api.readChat.mockResolvedValue(card(false));
  api.removeAlwaysAllowedCommand.mockResolvedValue(answer);
  alwaysAllow('rm new.txt');
  await removeEntry(drawer, 'rm old.txt');
  expect(alwaysAllowedIn(drawer)).toEqual(['Remove rm new.txt']);
  expect(saidOfRemovals(drawer)).toBe(words);
  expect(api.readChat.mock.calls).toEqual([['1']]);
  expect(runsWithoutAsking()).toBe(false);
});

test('a removal answered after the chat was changed reads the chat now open', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  isDesktop = true;
  alwaysAllow('rm old.txt');
  await openPage('/chats/1');
  await openAlwaysAllowed(column());
  const answerRemoval = holdNext(api.removeAlwaysAllowedCommand);
  await removeEntry(column(), 'rm old.txt');
  await goTo('/chats/2');
  await settle();
  api.readChat.mockClear();
  await answerRemoval(ok(undefined));
  expect(api.readChat.mock.calls).toEqual([['2']]);
  expect(alwaysAllowedIn(column())).toEqual([]);
});

test.each([
  ['done', ok(undefined), [], 'Removed'],
  ['done elsewhere', alreadyRemoved, [], 'Removed'],
  ['lost, and done', noConnection, [], LOST_REMOVAL],
  ['lost, and not done', noConnection, ['rm old.txt'], LOST_REMOVAL],
])('a removal answered after Back and a new opening: %s', async (_name, answer, left, words) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  alwaysAllow('rm old.txt', 'rm new.txt');
  await openPage('/chats/1');
  const drawer = await openDrawer();
  await openAlwaysAllowed(drawer);
  const answerRemoval = holdNext(api.removeAlwaysAllowedCommand);
  await removeEntry(drawer, 'rm old.txt');
  await press(drawer.getByRole('button', { name: 'Back' }));
  // The read of the new opening is from before the removal, and is answered after it.
  const answerRead = holdNext(api.listAlwaysAllowedCommands);
  await openAlwaysAllowed(drawer);
  expect(alwaysAllowedIn(drawer)).toEqual(['Remove rm new.txt', 'Removing rm old.txt']);

  alwaysAllow(...left, 'rm new.txt');
  await answerRemoval(answer);
  await answerRead(ok([{ id: 'id of rm old.txt', command: 'rm old.txt', createdAt }]));
  await settle();
  const removeOld = left.map((text) => `Remove ${text}`);
  // With a 204 the late answer lacks the newer entry, and is the latest that the server gave.
  const removeNew = answer.ok ? [] : ['Remove rm new.txt'];
  expect(alwaysAllowedIn(drawer)).toEqual([...removeNew, ...removeOld]);
  expect(saidOfRemovals(drawer)).toBe(words);
  expect(drawer.queryAllByText(LOST_REMOVAL)).toHaveLength(
    left.length + (words === LOST_REMOVAL ? 1 : 0),
  );
});

test('a removal answered while the view is closed is not said when it opens again', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  alwaysAllow('rm old.txt');
  await openPage('/chats/1');
  const drawer = await openDrawer();
  await openAlwaysAllowed(drawer);
  const answerRemoval = holdNext(api.removeAlwaysAllowedCommand);
  await removeEntry(drawer, 'rm old.txt');
  await press(drawer.getByRole('button', { name: 'Back' }));
  await answerRemoval(ok(undefined));
  expect(document.activeElement).toBe(drawer.getByRole('button', { name: ALWAYS_ALLOWED }));

  alwaysAllow();
  await openAlwaysAllowed(drawer);
  expect(drawer.getByText(/^No command is always allowed\./)).toBeDefined();
  expect(saidOfRemovals(drawer)).toBe('');
});

test('of the two drawings of the view only the one in use has the focus', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  alwaysAllow('rm old.txt', 'rm new.txt');
  await openPage('/chats/1');
  const drawer = await openDrawer();
  await openAlwaysAllowed(drawer);
  drawer.getByRole('button', { name: 'Remove rm new.txt' }).focus();
  await removeEntry(drawer, 'rm new.txt');
  expect(document.activeElement).toBe(drawer.getByRole('button', { name: 'Remove rm old.txt' }));
  await removeEntry(drawer, 'rm old.txt');
  expect(document.activeElement).toBe(drawer.getByRole('heading', { name: ALWAYS_ALLOWED }));
});

test('a chat deleted elsewhere while the view is open leaves the view as it is', async () => {
  isDesktop = true;
  alwaysAllow('rm old.txt');
  await openPage('/chats/1');
  await openAlwaysAllowed(column());
  deleteElsewhere([kite]);
  await lookAtPage();
  expect(goneSentence()).not.toBeNull();
  expect(alwaysAllowedIn(column())).toEqual(['Remove rm old.txt']);
  await press(column().getByRole('button', { name: 'Back' }));
  expect(listed(/Repot the fern/)).toBe(false);
  expect(listed(/Build a kite/)).toBe(true);
});

test('a delete from the menu of the bar leaves the view as it is', async () => {
  holdClock();
  isDesktop = true;
  alwaysAllow('rm old.txt');
  await openPage('/chats/1');
  await openAlwaysAllowed(column());
  await askToDelete(passTime);
  serverWithout('1');
  await pressDeleteInQuestion(passTime);
  expect(document.location.pathname).toBe('/');
  expect(statusLine()).toBe('Chat deleted');
  expect(document.activeElement).toBe(field());
  expect(alwaysAllowedIn(column())).toEqual(['Remove rm old.txt']);
});

test('the first list tells the open chat of a removal in another tab', async () => {
  isDesktop = true;
  const decided: Partial<Command> = { status: 'allowed', decidedAt: createdAt };
  api.readChat.mockResolvedValue(ok([replyWithCommand({ ...decided, isAlwaysAllowed: true })]));
  await openPage('/chats/1');
  api.readChat.mockResolvedValue(ok([replyWithCommand(decided)]));
  await openAlwaysAllowed(column());
  expect(column().getByText(/^No command is always allowed\./)).toBeDefined();
  expect(messageList().textContent).not.toContain('runs without asking');
});

const readsOneRun = 'It is not always allowed. This decision covers one run.';
const explainedCommand: Partial<Command> = { explanation: 'It deletes a file.' };
const isListed: Partial<Command> = { ...explainedCommand, isAlwaysAllowed: true };

function commandButton(name: string) {
  return screen.getByRole('button', { name });
}

/** A chat with a waiting command, and the clock in the hands of the test. */
async function openChatToAlwaysAllow() {
  giveCommandsAHeight();
  holdClock();
  api.readChat.mockImplementation(async (chatId) =>
    ok(chatId === '1' ? [replyWithCommand(explainedCommand)] : [message('user', 'Another')]),
  );
  await openPage('/chats/1');
}

/** Both presses, the second as soon as it counts. */
async function pressAlwaysAllow() {
  await press(commandButton('Always allow this command'));
  await passTime();
  await press(commandButton('Always allow'));
}

function decisionWords() {
  return [...document.querySelectorAll('.decision-buttons button')].map((each) => each.textContent);
}

const DECIDE = ['Deny', 'Allow', 'Always allow this command'];

test('Always allow in two presses sends one decision for always', async () => {
  await openChatToAlwaysAllow();
  const answer = holdNext(api.decideCommand);
  await pressAlwaysAllow();
  await press(commandButton('Allowing'));
  expect(api.decideCommand.mock.calls).toEqual([['5', 'always-allow']]);
  expect(decisionWords()).toEqual(['Cancel', 'Allowing']);

  const allowed = replyWithCommand({ ...isListed, status: 'allowed', decidedAt: createdAt });
  const next = message('assistant', '', { id: '31', status: 'running' });
  api.readChat.mockResolvedValue(ok([allowed, next]));
  await answer(ok('31'));
  await settle();
  expect(statusWords()).toContain('Command always allowed');
  expect(messageList().textContent).toContain('You always allow it, so it runs without asking.');
  expect(decisionWords()).toEqual([]);
  expect(Object.keys(streams)).toEqual(['31']);
  expect(api.decideCommand).toHaveBeenCalledTimes(1);
});

const refusals: [string, Answer<never>, string][] = [
  [
    'a refusal',
    { ok: false, failure: { kind: 'refused', status: 402, sentence: 'The credit is used up' } },
    'Not allowed. The credit is used up. The command still waits.',
  ],
  [
    'a lost answer that still waits',
    noConnection,
    'Not allowed: your decision did not arrive. Press Always allow this command to try again.',
  ],
];

test.each(refusals)(
  'a refused Always allow returns to Deny and Allow with its notice: %s',
  async (_, answer, sentence) => {
    await openChatToAlwaysAllow();
    api.decideCommand.mockResolvedValue(answer);
    const shown: Element[] = [];
    HTMLElement.prototype.scrollIntoView = function show() {
      shown.push(this);
    };
    await press(commandButton('Always allow this command'));
    await passTime();
    commandButton('Always allow').focus();
    await press(commandButton('Always allow'));
    await settle();
    expect(decisionWords()).toEqual(DECIDE);
    expect(screen.getByRole('alert').textContent).toBe(sentence);
    // Its start again, for a view that is lower than the notice.
    const notice = screen.getByRole('alert');
    expect(shown.slice(-2)).toEqual([notice, notice.querySelector('[data-start]')]);
    expect(document.activeElement).toBe(commandButton('Always allow this command'));

    // Neither Deny nor Allow takes the next tap of the same finger.
    await press(commandButton('Allow'));
    expect(api.decideCommand).toHaveBeenCalledTimes(1);
  },
);

test('a refused Always allow returns to Deny and Allow: an ended login has no notice here', async () => {
  sessionStorage.setItem('gengar.loginReload', 'yes');
  await openChatToAlwaysAllow();
  api.decideCommand.mockResolvedValue(loginEnded);
  await pressAlwaysAllow();
  expect(decisionWords()).toEqual(DECIDE);
  expect(loginNotice()).not.toBeNull();
  expect(screen.queryByText(/^Not allowed/)).toBeNull();
});

test('an Always allow that covers one run says so on the decided card', async () => {
  await openChatToAlwaysAllow();
  api.decideCommand.mockResolvedValue(ok('31'));
  await press(commandButton('Always allow this command'));
  await passTime();
  const allowed = replyWithCommand({ status: 'allowed', decidedAt: createdAt });
  api.readChat.mockResolvedValue(ok([allowed]));
  await press(commandButton('Always allow'));
  await settle();
  expect(screen.getByRole('alert').textContent).toBe(readsOneRun);
});

test('an Always allow reads the open list again', async () => {
  isDesktop = true;
  await openChatToAlwaysAllow();
  await openAlwaysAllowed(column());
  expect(column().getByText(/^No command is always allowed\./)).toBeDefined();
  // The answer comes when the owner is at another chat, beside the same list.
  const answer = holdNext(api.decideCommand);
  await pressAlwaysAllow();
  await goTo('/chats/2');
  alwaysAllow('rm old.txt');
  await answer(ok('31'));
  await settle();
  expect(alwaysAllowedIn(column())).toEqual(['Remove rm old.txt']);

  const reads = api.listAlwaysAllowedCommands.mock.calls.length;
  await press(column().getByRole('button', { name: 'Back' }));
  await goTo('/chats/1');
  await pressAlwaysAllow();
  expect(api.listAlwaysAllowedCommands).toHaveBeenCalledTimes(reads);
});

test('an Always allow whose answer was lost reads the open list once it shows', async () => {
  isDesktop = true;
  await openChatToAlwaysAllow();
  await openAlwaysAllowed(column());
  // The server stores it after the list was read, and before the chat is.
  api.decideCommand.mockResolvedValue(noConnection);
  alwaysAllow('rm old.txt');
  api.listAlwaysAllowedCommands.mockResolvedValueOnce(ok([]));
  await press(commandButton('Always allow this command'));
  await passTime();
  const allowed = replyWithCommand({ ...isListed, status: 'allowed', decidedAt: createdAt });
  api.readChat.mockResolvedValue(ok([allowed]));
  await press(commandButton('Always allow'));
  await settle();
  expect(alwaysAllowedIn(column())).toEqual(['Remove rm old.txt']);
});

test('a pending Always allow shows its step in a chat opened again', async () => {
  await openChatToAlwaysAllow();
  const answer = holdNext(api.decideCommand);
  await pressAlwaysAllow();
  await goTo('/chats/2');
  expect(decisionWords()).toEqual([]);
  await goTo('/chats/1');
  expect(decisionWords()).toEqual(['Cancel', 'Allowing']);
  await passTime();
  await press(commandButton('Allowing'));
  await press(commandButton('Cancel'));
  fireEvent.keyDown(commandButton('Cancel'), { key: 'Escape' });
  expect(decisionWords()).toEqual(['Cancel', 'Allowing']);
  await answer(noConnection);
  await settle();
  expect(decisionWords()).toEqual(DECIDE);
  expect(api.decideCommand).toHaveBeenCalledTimes(1);

  // A step that was only open is closed.
  await press(commandButton('Always allow this command'));
  await goTo('/chats/2');
  await goTo('/chats/1');
  expect(decisionWords()).toEqual(DECIDE);
});

test('a command decided elsewhere closes the step', async () => {
  await openChatToAlwaysAllow();
  await press(commandButton('Always allow this command'));
  commandButton('Always allow').focus();
  api.readChat.mockResolvedValue(
    ok([replyWithCommand({ ...explainedCommand, status: 'denied', decidedAt: createdAt })]),
  );
  fireEvent(document, new Event('visibilitychange'));
  await settle();
  expect(decisionWords()).toEqual([]);
  const decided = screen.getByRole('group', { name: /^You denied this command/ });
  expect(document.activeElement).toBe(decided);
  expect(api.decideCommand).not.toHaveBeenCalled();
});

/** A list whose every item counts how often the page reads this part of it to draw it. */
function countingReads<Item extends object>(items: Item[], part: keyof Item) {
  const reads = { count: 0 };
  const counted = items.map((item) => {
    const value = item[part];
    return Object.defineProperty({ ...item }, part, {
      enumerable: true,
      get() {
        reads.count += 1;
        return value;
      },
    });
  });
  return { counted, reads };
}

test.each(['chats', 'always allowed commands'])(
  'text that arrives or is typed, and a file on its way, draws no row again: %s',
  async (view) => {
    isDesktop = true;
    // Not open, as the name of the open chat stands in the bar too.
    const [, other] = chats as [ChatSummary, ChatSummary];
    const listed = countingReads([other], 'firstWords');
    const allowed = countingReads(
      [{ id: '7', command: 'rm old.txt', createdAt: '2026-12-25T10:00:00.000Z' }],
      'command',
    );
    api.listChats.mockResolvedValue(ok(listed.counted));
    api.listAlwaysAllowedCommands.mockResolvedValue(ok(allowed.counted));
    api.readChat.mockResolvedValue(
      ok([
        message('assistant', 'Leeks', { contextUse: contextUseOf(84_000) }),
        message('assistant', 'Bread', { id: '30', status: 'running', lastEventNumber: 0 }),
      ]),
    );
    await openPage('/chats/1');
    const { reads } = view === 'chats' ? listed : allowed;
    if (view !== 'chats') await openAlwaysAllowed(column());
    await settle();
    expect(reads.count).toBeGreaterThan(0);
    expect(modelControl.timesDrawn).toBeGreaterThan(0);
    expect(contextControl.timesDrawn).toBeGreaterThan(0);
    typeInField('/c');
    expect(shownCommands()).toEqual(['/clear', '/compact', '/context']);
    expect(commandRows.timesDrawn).toBeGreaterThan(0);

    reads.count = 0;
    commandRows.timesDrawn = 0;
    markdown.parsed = [];
    modelControl.timesDrawn = 0;
    contextControl.timesDrawn = 0;
    await act(async () => stream('30').onText(' and cheese'));
    await act(async () => stream('30').onText(' and leeks'));
    expect(commandRows.timesDrawn).toBe(0);
    markdown.parsed = [];
    typeInField('/co');
    expect(shownCommands()).toEqual(['/compact', '/context']);
    typeInField('And the pot?');
    // Before the running reply lets out more of its words.
    expect(markdown.parsed).toEqual([]);
    await settle();
    // Nor do files that are chosen, and the percents of their upload.
    let tellPercent = (_: number) => {};
    api.uploadFile.mockImplementationOnce((_bytes, onProgress) => {
      tellPercent = onProgress;
      return { answer: new Promise(() => {}), end() {} };
    });
    const chooser = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(chooser, { target: { files: [new File(['Leeks'], 'leeks.txt')] } });
    await settle();
    markdown.parsed = [];
    act(() => tellPercent(40));
    expect(screen.getByText('On its way, 40%')).toBeDefined();
    expect(markdown.parsed).toEqual([]);
    expect(reads.count).toBe(0);
    expect(modelControl.timesDrawn).toBe(0);
    expect(contextControl.timesDrawn).toBe(0);
  },
);

const OPUS_HIGH: Choice = { model: 'opus', effort: 'high' };
const HAIKU_LOW: Choice = { model: 'haiku', effort: 'low' };
const GOES_AGAIN =
  'This message goes again with Sonnet, medium. Opus, high counts from the next one.';

function control() {
  return screen.getByRole('button', { name: /^Model and effort for the next message: / });
}

function modelSheet() {
  return document.querySelector<HTMLDialogElement>('.model-sheet[open]');
}

/** Opens the sheet with the control, once the time in which no press counts is over. */
async function openModelSheet() {
  await passTime();
  await press(control());
  await passTime();
  return within(modelSheet() as HTMLElement);
}

/** Two presses on the control and two on an option, as the sheet closes with each choice. */
async function choose(modelName: string, effort: string) {
  await press((await openModelSheet()).getByRole('radio', { name: modelName }));
  await press((await openModelSheet()).getByRole('radio', { name: effort }));
  await passTime();
}

/** From now on each chat has one reply that was asked of this choice. */
function repliesAskedOf(choice: Choice) {
  api.readChat.mockImplementation(async (chatId) =>
    ok([message('user', `Question ${chatId}`), message('assistant', 'Bread', choice)]),
  );
}

/** The text and the choice of each message that was sent. */
function sentWith() {
  return api.sendMessage.mock.calls.map(([, text, , choice]) => [text, choice]);
}

async function pressSend() {
  await passTime();
  await press(screen.getByRole('button', { name: 'Send' }));
}

/** The reply to the message just sent ends, and the button is Send again. */
async function endReply(replyId = '30') {
  act(() => stream(replyId).onFinished({ status: 'done', saved: true }));
  await settle();
  await passTime();
}

/** A message in chat 1 whose answer was lost, with its words back in the box. */
async function loseAnswer() {
  api.sendMessage.mockResolvedValueOnce(noConnection);
  await sendText('Leeks?');
  expect(field().value).toBe('Leeks?');
}

test("the control names the next message's choice", async () => {
  repliesAskedOf(OPUS_HIGH);
  const answered = api.readChat.getMockImplementation() as Api['readChat'];
  let letAnswer = () => {};
  const isLetGo = new Promise<void>((resolve) => {
    letAnswer = resolve;
  });
  api.readChat.mockImplementation(async (chatId) => {
    await isLetGo;
    return answered(chatId);
  });
  await openPage('/chats/1');
  const room = document.querySelector('.ledge-controls-model');
  expect(room?.textContent).toBe('');
  expect(screen.queryByRole('button', { name: /^Model and effort/ })).toBeNull();

  letAnswer();
  await settle();
  expect(control().textContent).toBe('Opus, high');
  expect(control().getAttribute('aria-label')).toBe(
    'Model and effort for the next message: Opus, high',
  );
  expect(control().getAttribute('aria-expanded')).toBe('false');
  await press(screen.getByText('New chat', { selector: '.frame-new-chat' }));
  expect(control().textContent).toBe('Sonnet, medium');
});

test('a chat that did not load has no words on its control', async () => {
  api.readChat.mockResolvedValue(noConnection);
  await openPage('/chats/1');
  expect(document.querySelector('.ledge-controls-model')?.textContent).toBe('');
  expect(screen.queryByRole('button', { name: /^Model and effort/ })).toBeNull();
});

test('a choice while a reply runs', async () => {
  holdClock();
  const answer = holdSend();
  await openPage('/chats/1');
  await sendText('Leeks?');
  const sheet = await openModelSheet();
  expect(control().getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement).toBe(sheet.getByRole('radio', { name: 'Sonnet' }));
  // Within the press itself: the sheet is gone, the words are new and the control has the focus.
  fireEvent.click(sheet.getByRole('radio', { name: 'Opus' }));
  expect(modelSheet()).toBeNull();
  expect(control().textContent).toBe('Opus, medium');
  expect(document.activeElement).toBe(control());

  await answer(ok('30'));
  expect(screen.getByRole('button', { name: 'Stop' })).toBeDefined();
  await press((await openModelSheet()).getByRole('radio', { name: 'high' }));
  expect(control().textContent).toBe('Opus, high');
  expect(sentWith()).toEqual([['Leeks?', FIRST_CHOICE]]);
});

test('no control in a gone chat', async () => {
  await openPage('/chats/1');
  expect(control()).toBeDefined();
  deleteElsewhere([kite]);
  await lookAtPage();
  expect(goneSentence()).not.toBeNull();
  expect(document.querySelector('.ledge-controls-model')).toBeNull();
  expect(document.querySelector('.ledge-controls-context')).toBeNull();
});

test.each([
  ['the model control', () => control()],
  ['the context control', () => fullnessControl()],
])('a gone chat gives the focus of its control to the messages: %s', async (_, focused) => {
  await openPage('/chats/1');
  focused().focus();
  deleteElsewhere([kite]);
  await lookAtPage();
  expect(goneSentence()).not.toBeNull();
  expect(document.activeElement).toBe(messageList());
});

test('sends the shown choice', async () => {
  holdClock();
  await openPage('/chats/1');
  await choose('Opus', 'high');
  await sendText('Leeks?');
  expect(sentWith()).toEqual([['Leeks?', OPUS_HIGH]]);
  expect(control().textContent).toBe('Opus, high');
});

test('an open chat starts from its last reply', async () => {
  repliesAskedOf(HAIKU_LOW);
  await openPage('/chats/1');
  await sendText('Leeks?');
  expect(sentWith()).toEqual([['Leeks?', HAIKU_LOW]]);
});

test("the made chat keeps the new chat's choice", async () => {
  holdClock();
  await openPage();
  await choose('Opus', 'high');
  await sendText('Plan a picnic');
  expect(document.location.pathname).toBe('/chats/3');
  expect(control().textContent).toBe('Opus, high');
  await press(screen.getByText('New chat', { selector: '.frame-new-chat' }));
  expect(control().textContent).toBe('Sonnet, medium');
});

test("left before the answer, the made chat still gets the new chat's choice", async () => {
  holdClock();
  const answer = holdSend();
  await openPage();
  await choose('Opus', 'high');
  await sendText('Plan a picnic');
  await goTo('/chats/2');
  expect(control().textContent).toBe('Sonnet, medium');
  await answer(ok('30'));
  expect(control().textContent).toBe('Sonnet, medium');
  await goTo('/chats/3');
  await settle();
  expect(control().textContent).toBe('Opus, high');
  await goTo('/');
  expect(control().textContent).toBe('Sonnet, medium');
});

test('a choice made at the made chat outlasts the arrival of its first message', async () => {
  holdClock();
  await openPage();
  await choose('Opus', 'high');
  await openMadeChatAfterLostAnswer();
  // The chat that the message was tried in still goes with the new chat's choice.
  expect(control().textContent).toBe('Opus, high');
  await choose('Haiku', 'low');
  expect(ledgeNotice()).toBe(
    'This message goes again with Opus, high. Haiku, low counts from the next one.',
  );
  api.sendMessage.mockResolvedValue(ok('30'));
  await pressSend();
  expect(control().textContent).toBe('Haiku, low');
  await endReply();
  await sendText('For six people');
  expect(sentWith().slice(1)).toEqual([
    ['Plan a picnic', OPUS_HIGH],
    ['For six people', HAIKU_LOW],
  ]);
});

test('a later choice in the made chat stays after New chat finds the message arrived', async () => {
  holdClock();
  await openPage();
  await choose('Opus', 'high');
  api.sendMessage.mockResolvedValueOnce(noConnection);
  api.readChat.mockResolvedValue(noConnection);
  await sendText('Plan a picnic');
  await goTo('/chats/2');
  // The message arrived, and only its answer was lost.
  const sendId = api.sendMessage.mock.calls[0]?.[2] ?? null;
  api.readChat.mockResolvedValue(
    ok([message('user', 'Plan a picnic', { sendId }), message('assistant', 'Bread', OPUS_HIGH)]),
  );
  await goTo('/chats/3');
  await settle();
  expect(control().textContent).toBe('Opus, high');
  await choose('Haiku', 'low');
  await goTo('/');
  await settle();
  expect(document.location.pathname).toBe('/chats/3');
  expect(control().textContent).toBe('Haiku, low');
});

/** Sends the new chat's first message without an answer, and opens the chat made for it. */
async function openMadeChatAfterLostAnswer() {
  api.sendMessage.mockResolvedValueOnce(noConnection);
  api.readChat.mockResolvedValue(noConnection);
  await sendText('Plan a picnic');
  await goTo('/chats/3');
  await settle();
  expect(field().value).toBe('Plan a picnic');
}

test("a deleted chat's choice is forgotten", async () => {
  holdClock();
  await openPage('/chats/1');
  await choose('Opus', 'high');
  await askToDelete(passTime);
  const answer = holdDelete();
  await pressDeleteInQuestion(passTime);
  await answer(ok(undefined));
  expect(control().textContent).toBe('Sonnet, medium');
  // As if the server still had it: nothing of the choice was kept.
  repliesAskedOf(HAIKU_LOW);
  await goTo('/chats/1');
  await settle();
  expect(control().textContent).toBe('Haiku, low');
});

test.each([
  ['model and effort', () => openModelSheet(), () => modelSheet()],
  ['context and cost', () => openContextSheet(), () => contextSheet()],
])('the sheet closes with its chat: %s', async (_, openSheet, sheet) => {
  holdClock();
  await openPage('/chats/1');
  await openSheet();
  expect(sheet()).not.toBeNull();
  await goTo('/chats/2');
  await settle();
  expect(sheet()).toBeNull();
  expect(document.activeElement).toBe(messageList());
  await goTo('/chats/1');
  await settle();
  expect(sheet()).toBeNull();

  await openSheet();
  deleteElsewhere([kite]);
  await lookAtPage();
  expect(goneSentence()).not.toBeNull();
  expect(sheet()).toBeNull();
  expect(document.activeElement).toBe(messageList());
  expect(statusLine()).toContain('This chat was deleted.');
});

test('the sheet stays when the new chat becomes the made one', async () => {
  holdClock();
  const answer = holdSend();
  await openPage();
  await sendText('Plan a picnic');
  const sheet = await openModelSheet();
  await answer(ok('30'));
  expect(document.location.pathname).toBe('/chats/3');
  await press(sheet.getByRole('radio', { name: 'Opus' }));
  expect(control().textContent).toBe('Opus, medium');
});

test('a choice after a lost answer', async () => {
  holdClock();
  await openPage('/chats/1');
  await loseAnswer();
  expect(ledgeNotice()).toMatch(/^Not sent: no connection/);
  await choose('Opus', 'high');
  expect(ledgeNotice()).toBe(GOES_AGAIN);
  // It is no failure, and is said without the mark.
  expect(document.querySelector<HTMLElement>('.ledge-notice')?.dataset.tone).toBe('plain');
  expect(screen.queryByRole('alert')).toBeNull();

  await pressSend();
  expect(ledgeNotice()).toBeNull();
  expect(control().textContent).toBe('Opus, high');
  await endReply();
  await sendText('And beans?');
  expect(sentWith()).toEqual([
    ['Leeks?', FIRST_CHOICE],
    ['Leeks?', FIRST_CHOICE],
    ['And beans?', OPUS_HIGH],
  ]);
});

test('the first choice chosen back takes the notice away', async () => {
  holdClock();
  await openPage('/chats/1');
  await loseAnswer();
  await choose('Opus', 'high');
  await choose('Sonnet', 'medium');
  expect(ledgeNotice()).toMatch(/^Not sent: no connection/);
});

test('changed words make a new message', async () => {
  holdClock();
  await openPage('/chats/1');
  await loseAnswer();
  await choose('Opus', 'high');
  fireEvent.change(field(), { target: { value: 'Leeks or beans?' } });
  expect(ledgeNotice()).toBeNull();
  fireEvent.change(field(), { target: { value: 'Leeks?' } });
  expect(ledgeNotice()).toBe(GOES_AGAIN);
  await sendText('Leeks or beans?');
  expect(sentWith().at(-1)).toEqual(['Leeks or beans?', OPUS_HIGH]);
});

test('a choice while sending, then no answer', async () => {
  holdClock();
  const answer = holdSend();
  await openPage('/chats/1');
  await sendText('Leeks?');
  await choose('Opus', 'high');
  expect(ledgeNotice()).toBeNull();
  await answer(noConnection);
  expect(field().value).toBe('Leeks?');
  expect(ledgeNotice()).toBe(GOES_AGAIN);
});

test('left before the answer and back', async () => {
  holdClock();
  const answer = holdSend();
  await openPage('/chats/1');
  await sendText('Leeks?');
  await choose('Opus', 'high');
  await goTo('/chats/2');
  await answer(noConnection);
  expect(ledgeNotice()).toBeNull();
  await goTo('/chats/1');
  await settle();
  expect(field().value).toBe('Leeks?');
  expect(control().textContent).toBe('Opus, high');
  expect(ledgeNotice()).toBe(GOES_AGAIN);
  api.sendMessage.mockResolvedValue(ok('30'));
  await pressSend();
  expect(sentWith().at(-1)).toEqual(['Leeks?', FIRST_CHOICE]);
});

test("another tab's tried draft under a choice made here", async () => {
  holdClock();
  await openPage('/chats/1');
  await choose('Opus', 'high');
  const tried = JSON.stringify({ text: 'Leeks?', sendId: 'send-0', choice: FIRST_CHOICE });
  localStorage.setItem('gengar.draft.1', tried);
  const event = { key: 'gengar.draft.1', oldValue: null, newValue: tried };
  await act(async () => void window.dispatchEvent(new StorageEvent('storage', event)));
  expect(field().value).toBe('Leeks?');
  expect(ledgeNotice()).toBe(GOES_AGAIN);
  // The page reads the chat after the send, as the other tab's try may have arrived.
  api.readChat.mockResolvedValue(
    ok([message('assistant', '', { id: '30', status: 'running', lastEventNumber: 0 })]),
  );
  await pressSend();
  expect(api.sendMessage).toHaveBeenLastCalledWith('1', 'Leeks?', 'send-0', FIRST_CHOICE, []);
  repliesAskedOf(FIRST_CHOICE);
  await endReply();
  await sendText('And beans?');
  expect(sentWith().at(-1)).toEqual(['And beans?', OPUS_HIGH]);
});

test('a made chat with a choice of its own takes over a tried text', async () => {
  holdClock();
  const tried = { text: 'Plan a picnic', sendId: 'send-0', chatId: '3', choice: FIRST_CHOICE };
  await openPage('/chats/3');
  await choose('Opus', 'high');
  // The new chat's text was tried in this chat, which another message has reached since.
  localStorage.setItem('gengar.draft.new', JSON.stringify(tried));
  await goTo('/');
  await settle();
  expect(document.location.pathname).toBe('/chats/3');
  expect(field().value).toBe('Plan a picnic');
  expect(control().textContent).toBe('Opus, high');
  expect(ledgeNotice()).toBe(GOES_AGAIN);
  await pressSend();
  await endReply();
  await sendText('For six people');
  expect(sentWith()).toEqual([
    ['Plan a picnic', FIRST_CHOICE],
    ['For six people', OPUS_HIGH],
  ]);
});

test('an ended login stands before a message that goes again', async () => {
  holdClock();
  sessionStorage.setItem('gengar.loginReload', 'yes');
  await openPage('/chats/1');
  await loseAnswer();
  await choose('Opus', 'high');
  api.listChats.mockResolvedValueOnce(loginEnded);
  const drawer = await openDrawer();
  expect(loginNotice()).not.toBeNull();
  expect(ledgeNotice()).not.toContain('goes again');
  // Whatever asks the server again takes the notice of the login away.
  await press(drawer.getByRole('link', { name: /Repot the fern/ }));
  expect(ledgeNotice()).toBe(GOES_AGAIN);
});

test('words that came back keep their choice on the control when they go again', async () => {
  holdClock();
  const tried = { text: 'Leeks?', sendId: 'send-0', choice: OPUS_HIGH };
  localStorage.setItem('gengar.draft.1', JSON.stringify(tried));
  const answer = holdSend();
  await openPage('/chats/1');
  expect(control().textContent).toBe('Opus, high');
  expect(ledgeNotice()).toBeNull();
  await press(screen.getByRole('button', { name: 'Send' }));
  expect(control().textContent).toBe('Opus, high');
  await answer(ok('30'));
  expect(control().textContent).toBe('Opus, high');
  // A later read shows what the chat was asked of last, and the control follows it again.
  repliesAskedOf(OPUS_HIGH);
  await endReply();
  repliesAskedOf(HAIKU_LOW);
  fireEvent(document, new Event('visibilitychange'));
  await settle();
  expect(control().textContent).toBe('Haiku, low');
});

function contextUseOf(tokens: number) {
  return { tokens, limitTokens: 200_000, parts: [] };
}

/** From now on each chat has one reply of this model, which holds this many tokens of the chat. */
function chatsHold(tokens: number, choice = FIRST_CHOICE) {
  const contextUse = contextUseOf(tokens);
  api.readChat.mockImplementation(async (chatId) =>
    ok([
      message('user', `Question ${chatId}`),
      message('assistant', 'Bread', { ...choice, costUsd: 0.12, contextUse }),
    ]),
  );
}

function openQuestion() {
  return document.querySelector<HTMLDialogElement>('.question[open]');
}

/** Presses a model or an effort in the sheet, and waits until presses count again. */
async function pressInSheet(name: string) {
  await press((await openModelSheet()).getByRole('radio', { name }));
  await passTime();
}

async function answerQuestion(name: string) {
  await press(within(openQuestion() as HTMLElement).getByRole('button', { name }));
  await passTime();
}

/** The page is looked at again and reads the open chat. */
async function lookAtChat() {
  fireEvent(document, new Event('visibilitychange'));
  await settle();
}

/** Opus was chosen while the chat was short, and the chat has grown over the limit since. */
async function openChatGrownSinceChoice() {
  holdClock();
  chatsHold(49_999);
  await openPage('/chats/1');
  await pressInSheet('Opus');
  expect(openQuestion()).toBeNull();
  chatsHold(84_000);
  await lookAtChat();
  expect(control().textContent).toBe('Opus, medium');
}

test('a change of model in a long chat asks first', async () => {
  holdClock();
  chatsHold(84_210);
  await openPage('/chats/1');
  await pressInSheet('Opus');
  expect(modelSheet()).toBeNull();
  expect(control().textContent).toBe('Sonnet, medium');

  const dialog = openQuestion() as HTMLElement;
  expect(dialog.getAttribute('role')).toBe('alertdialog');
  expect(dialog.getAttribute('aria-label')).toBe('Change to Opus?');
  const words = Array.from(dialog.querySelectorAll('h2, p, button'), (part) => part.textContent);
  expect(words).toEqual([
    'Change to Opus?',
    'Opus has to read the whole chat again at full price, about 84,000 tokens.',
    'This happens once, with your next message.',
    'Keep Sonnet',
    'Use Opus',
  ]);
  expect(document.activeElement?.textContent).toBe('Keep Sonnet');
});

test('Keep leaves the choice', async () => {
  holdClock();
  chatsHold(84_000);
  await openPage('/chats/1');
  await pressInSheet('Opus');
  await answerQuestion('Keep Sonnet');
  expect(openQuestion()).toBeNull();
  expect(control().textContent).toBe('Sonnet, medium');
  await sendText('Leeks?');
  expect(openQuestion()).toBeNull();
  expect(sentWith()).toEqual([['Leeks?', FIRST_CHOICE]]);
});

test('Use sets it', async () => {
  holdClock();
  chatsHold(84_000);
  await openPage('/chats/1');
  fireEvent.change(field(), { target: { value: 'Leeks?' } });
  await pressInSheet('Opus');
  await answerQuestion('Use Opus');
  expect(openQuestion()).toBeNull();
  expect(control().textContent).toBe('Opus, medium');
  // Only Send sends the words that wait in the box.
  expect(sentWith()).toEqual([]);

  // Each further model would read the chat anew.
  await pressInSheet('Haiku');
  expect(openQuestion()?.textContent).toContain('Change to Haiku?');
  await answerQuestion('Keep Opus');
  expect(control().textContent).toBe('Opus, medium');

  // The choice was asked about, so Send asks nothing.
  await sendText('Leeks?');
  expect(openQuestion()).toBeNull();
  expect(sentWith()).toEqual([['Leeks?', { model: 'opus', effort: 'medium' }]]);
});

test('the effort never asks', async () => {
  holdClock();
  chatsHold(84_000);
  await openPage('/chats/1');
  await pressInSheet('high');
  expect(openQuestion()).toBeNull();
  expect(control().textContent).toBe('Sonnet, high');

  // Nor does it make Send ask again about a model that was agreed to.
  await pressInSheet('Opus');
  await answerQuestion('Use Opus');
  await pressInSheet('low');
  expect(openQuestion()).toBeNull();
  await sendText('Leeks?');
  expect(openQuestion()).toBeNull();
  expect(sentWith()).toEqual([['Leeks?', { model: 'opus', effort: 'low' }]]);
});

test('chosen back while the reply just sent runs', async () => {
  holdClock();
  chatsHold(84_000);
  await openPage('/chats/1');
  await pressInSheet('Opus');
  await answerQuestion('Use Opus');
  await sendText('Leeks?');
  await pressInSheet('Sonnet');
  expect(openQuestion()?.textContent).toContain('Change to Sonnet?');
  await answerQuestion('Use Sonnet');
  expect(control().textContent).toBe('Sonnet, medium');
  // The reply that runs reads the chat with Opus already.
  await pressInSheet('Opus');
  expect(openQuestion()).toBeNull();
  expect(control().textContent).toBe('Opus, medium');
});

test('an effort chosen while the reply runs keeps no answer for a later change', async () => {
  holdClock();
  chatsHold(84_000);
  await openPage('/chats/1');
  await pressInSheet('Opus');
  await answerQuestion('Use Opus');
  await sendText('Leeks?');
  await pressInSheet('high');
  chatsHold(90_000, { model: 'opus', effort: 'medium' });
  await endReply();
  // Another device has gone on with Sonnet.
  chatsHold(95_000);
  await lookAtChat();
  expect(control().textContent).toBe('Opus, high');
  await sendText('And beans?');
  expect(openQuestion()?.textContent).toContain('about 95,000 tokens');
});

test('the reply grows the chat over the limit after the choice', async () => {
  holdClock();
  chatsHold(49_999);
  await openPage('/chats/1');
  await sendText('Leeks?');
  await pressInSheet('Opus');
  expect(openQuestion()).toBeNull();
  chatsHold(84_000);
  await endReply();

  await sendText('And beans?');
  expect(openQuestion()?.textContent).toContain('Change to Opus?');
  expect(openQuestion()?.textContent).toContain('Keep Sonnet');
  expect(field().value).toBe('And beans?');
  expect(sentWith()).toHaveLength(1);
  // A refused message comes back into the box, and its model was agreed to.
  const refused: Answer<never> = {
    ok: false,
    failure: { kind: 'refused', status: 402, sentence: 'Used up' },
  };
  api.sendMessage.mockResolvedValueOnce(refused);
  await passTime();
  await answerQuestion('Use Opus');
  expect(field().value).toBe('And beans?');
  await pressSend();
  expect(openQuestion()).toBeNull();
  const opusMedium = { model: 'opus', effort: 'medium' };
  expect(sentWith().slice(1)).toEqual([
    ['And beans?', opusMedium],
    ['And beans?', opusMedium],
  ]);
});

test('Keep at Send leaves the words', async () => {
  await openChatGrownSinceChoice();
  await pressInSheet('high');
  await sendText('Leeks?');
  await passTime();
  await answerQuestion('Keep Sonnet');
  expect(openQuestion()).toBeNull();
  expect(field().value).toBe('Leeks?');
  expect(control().textContent).toBe('Sonnet, high');
  expect(sentWith()).toEqual([]);
  await pressSend();
  expect(sentWith()).toEqual([['Leeks?', { model: 'sonnet', effort: 'high' }]]);
});

test('a message that goes again is not asked about', async () => {
  holdClock();
  chatsHold(49_999);
  await openPage('/chats/1');
  await pressInSheet('Opus');
  await loseAnswer();
  chatsHold(84_000);
  await lookAtChat();
  await pressSend();
  expect(openQuestion()).toBeNull();
  const opusMedium = { model: 'opus', effort: 'medium' };
  expect(sentWith()).toEqual([
    ['Leeks?', opusMedium],
    ['Leeks?', opusMedium],
  ]);
});

test('grown on another device, asked at Send', async () => {
  await openChatGrownSinceChoice();
  await sendText('Leeks?');
  expect(openQuestion()?.textContent).toContain('about 84,000 tokens');
  expect(sentWith()).toEqual([]);
  await passTime();
  await answerQuestion('Use Opus');
  expect(sentWith()).toEqual([['Leeks?', { model: 'opus', effort: 'medium' }]]);
  expect(field().value).toBe('');
});

test('a first reply stopped before it had a cost makes the next Send ask once more', async () => {
  await openChatGrownSinceChoice();
  await sendText('Leeks?');
  await passTime();
  await answerQuestion('Use Opus');
  const answered = api.readChat.getMockImplementation() as Api['readChat'];
  const stopped = { model: 'opus', effort: 'medium', status: 'stopped' } as const;
  api.readChat.mockImplementation(async (chatId) => {
    const read = await answered(chatId);
    return read.ok ? ok([...read.value, message('assistant', '', stopped)]) : read;
  });
  await endReply();
  await sendText('And beans?');
  expect(openQuestion()?.textContent).toContain('Change to Opus?');
});

test.each(['at the choice', 'at Send'])(
  'the chat goes while the question stands: %s',
  async (asked) => {
    async function ask() {
      if (asked === 'at the choice') await pressInSheet('Haiku');
      else await sendText('Leeks?');
      expect(openQuestion()).not.toBeNull();
    }
    await openChatGrownSinceChoice();
    await ask();
    await goTo('/chats/2');
    await settle();
    expect(openQuestion()).toBeNull();
    expect(control().textContent).toBe('Sonnet, medium');
    await goTo('/chats/1');
    await settle();
    expect(openQuestion()).toBeNull();
    expect(control().textContent).toBe('Opus, medium');

    await passTime();
    await ask();
    deleteElsewhere([kite]);
    await lookAtPage();
    expect(goneSentence()).not.toBeNull();
    expect(openQuestion()).toBeNull();
    // It is said once nothing covers the page.
    expect(statusLine()).toContain(DELETED);
    expect(sentWith()).toEqual([]);
  },
);

test.each([
  ['a model', () => pressInSheet('Opus')],
  ['a clear', () => enterCommand('/clear')],
])('an Undo answered behind the question of %s: the gone chat is announced', async (_, ask) => {
  holdClock();
  chatsHold(84_000);
  await openPage('/chats/1');
  await openMenu(passTime).then((menu) => press(menu.getByRole('button', { name: 'Archive' })));
  await passTime();
  const answerUndo = holdPutBack();
  await press(undoButton());
  await ask();
  expect(openQuestion()).not.toBeNull();
  const heard = followStatusLine();
  deleteElsewhere([kite]);
  await answerUndo(missing);
  await settle();
  expect(openQuestion()).toBeNull();
  // The notice of the Undo stood behind the question, where nobody heard it.
  expect(heard).toEqual([[DELETED, false]]);
});

test('the login ends over the question', async () => {
  sessionStorage.setItem('gengar.loginReload', 'yes');
  await openChatGrownSinceChoice();
  await sendText('Leeks?');
  expect(openQuestion()).not.toBeNull();
  api.listChats.mockResolvedValue(loginEnded);
  await lookAtPage();
  expect(openQuestion()).toBeNull();
  expect(loginNotice()).not.toBeNull();
  expect(field().value).toBe('Leeks?');
  expect(control().textContent).toBe('Opus, medium');
  expect(sentWith()).toEqual([]);

  // The notice that stands since then does not keep the question away.
  await passTime();
  await pressInSheet('Haiku');
  expect(openQuestion()?.textContent).toContain('Change to Haiku?');
});

const notRead: Answer<never> = {
  ok: false,
  failure: { kind: 'refused', status: 500, sentence: 'The server failed' },
};

/** Opus was agreed to in chat 1, and its reply runs. From its end on no read of a chat works. */
async function runReplyWithoutReadAfter() {
  holdClock();
  chatsHold(84_000);
  await openPage('/chats/1');
  await pressInSheet('Opus');
  await answerQuestion('Use Opus');
  await sendText('Leeks?');
  api.readChat.mockResolvedValue(notRead);
}

test('back to the old model before the chat was read after the reply asks', async () => {
  await runReplyWithoutReadAfter();
  await endReply();
  await pressInSheet('Sonnet');
  expect(openQuestion()?.textContent).toContain('Change to Sonnet?');
  await answerQuestion('Keep Opus');
  expect(control().textContent).toBe('Opus, medium');
});

test('the model that has just replied is not asked about before the chat was read', async () => {
  await runReplyWithoutReadAfter();
  await pressInSheet('high');
  await endReply();
  await sendText('And beans?');
  expect(openQuestion()).toBeNull();
  expect(sentWith().at(-1)).toEqual(['And beans?', OPUS_HIGH]);
});

test('Keep at Send names the model that has just replied', async () => {
  holdClock();
  chatsHold(49_999);
  await openPage('/chats/1');
  await pressInSheet('Opus');
  await loseAnswer();
  await pressInSheet('Haiku');
  chatsHold(84_000);
  await lookAtChat();
  // The words go again with Opus, and Haiku counts from the next message.
  await pressSend();
  api.readChat.mockResolvedValue(notRead);
  await endReply();
  await sendText('And beans?');
  expect(openQuestion()?.textContent).toContain('Change to Haiku?');
  await passTime();
  await answerQuestion('Keep Opus');
  expect(control().textContent).toBe('Opus, medium');
});

test('the model of a reply counts in no other chat', async () => {
  await runReplyWithoutReadAfter();
  await endReply();
  chatsHold(84_000);
  await goTo('/chats/2');
  await settle();
  await pressInSheet('Opus');
  expect(openQuestion()?.textContent).toContain('Keep Sonnet');
});

test('a refused message leaves the chat with the model it had', async () => {
  holdClock();
  chatsHold(84_000);
  await openPage('/chats/1');
  await pressInSheet('Opus');
  await answerQuestion('Use Opus');
  const answer = holdSend();
  await sendText('Leeks?');
  api.readChat.mockResolvedValue(notRead);
  await answer({ ok: false, failure: { kind: 'refused', status: 402, sentence: 'Used up' } });
  expect(field().value).toBe('Leeks?');
  await pressInSheet('Sonnet');
  expect(openQuestion()).toBeNull();
  expect(control().textContent).toBe('Sonnet, medium');
});

test('a refused message keeps its yes', async () => {
  holdClock();
  chatsHold(84_000);
  await openPage('/chats/1');
  await pressInSheet('Opus');
  await answerQuestion('Use Opus');
  const answer = holdSend();
  await sendText('Leeks?');
  await answer({ ok: false, failure: { kind: 'refused', status: 402, sentence: 'Used up' } });
  await pressSend();
  expect(openQuestion()).toBeNull();
  const opusMedium = { model: 'opus', effort: 'medium' };
  expect(sentWith()).toEqual([
    ['Leeks?', opusMedium],
    ['Leeks?', opusMedium],
  ]);
});

test('a yes for the next message outlasts the start of a reply of another model', async () => {
  holdClock();
  chatsHold(84_000);
  await openPage('/chats/1');
  await pressInSheet('Opus');
  await answerQuestion('Use Opus');
  const answer = holdSend();
  await sendText('Leeks?');
  await pressInSheet('Sonnet');
  await answerQuestion('Use Sonnet');
  await answer(ok('30'));
  chatsHold(90_000, { model: 'opus', effort: 'medium' });
  await endReply();
  await sendText('And beans?');
  expect(openQuestion()).toBeNull();
  expect(sentWith().at(-1)).toEqual(['And beans?', FIRST_CHOICE]);
});

test('another device changed the model after the reply, asked at Send', async () => {
  await runReplyWithoutReadAfter();
  // The first read after the reply shows a later one of Sonnet, sent from another device.
  chatsHold(84_000);
  await endReply();
  expect(control().textContent).toBe('Opus, medium');
  await sendText('And beans?');
  expect(openQuestion()?.textContent).toContain('Change to Opus?');
  expect(openQuestion()?.textContent).toContain('Keep Sonnet');
  expect(sentWith()).toHaveLength(1);
});

test('a clear ends what the last reply counted for', async () => {
  await runReplyWithoutReadAfter();
  await endReply();
  const contextUse = { tokens: 84_000, limitTokens: 200_000, parts: [] };
  const read = { costUsd: 0.12, contextUse };
  const cleared = [message('assistant', 'Bread', { ...OPUS_HIGH, ...read }), message('clear', '')];
  api.readChat.mockResolvedValue(ok(cleared));
  await lookAtChat();
  await pressInSheet('Haiku');
  expect(openQuestion()).toBeNull();
  // Sonnet has the chat since the clear.
  const ofSonnet = message('assistant', 'Peas', { ...FIRST_CHOICE, ...read });
  api.readChat.mockResolvedValue(ok([...cleared, ofSonnet]));
  await lookAtChat();
  await pressInSheet('Sonnet');
  expect(openQuestion()).toBeNull();
  expect(control().textContent).toBe('Sonnet, medium');
});

test('each reply counts anew before the chat was read', async () => {
  await runReplyWithoutReadAfter();
  await endReply();
  await pressInSheet('Sonnet');
  await answerQuestion('Use Sonnet');
  const answer = holdSend();
  await sendText('And beans?');
  // Also while it is being sent, when no reply of it is noted yet.
  await pressInSheet('Opus');
  await answerQuestion('Keep Sonnet');
  await answer(ok('30'));
  await endReply();
  await pressInSheet('Opus');
  expect(openQuestion()?.textContent).toContain('Keep Sonnet');
});

test('a second reply of the same choice counts after a read with another model', async () => {
  await runReplyWithoutReadAfter();
  // Another device has gone on with Sonnet before the read.
  chatsHold(84_000);
  await endReply();
  expect(control().textContent).toBe('Opus, medium');
  await sendText('And beans?');
  await passTime();
  await answerQuestion('Use Opus');
  api.readChat.mockResolvedValue(notRead);
  await endReply();
  await pressInSheet('Sonnet');
  expect(openQuestion()?.textContent).toContain('Keep Opus');
});

/** The control that says how full the context is. */
function fullnessControl() {
  return screen.getByRole('button', { name: /^Context and cost: / });
}

function contextSheet() {
  return document.querySelector<HTMLDialogElement>('.context-sheet[open]');
}

async function openContextSheet() {
  await passTime();
  await press(fullnessControl());
  await passTime();
  return within(contextSheet() as HTMLElement);
}

/** The rows of the open sheet, each with its value. */
function sheetRows() {
  const rows = contextSheet()?.querySelectorAll('.context-sheet-row') ?? [];
  return Array.from(rows, (row) => Array.from(row.children, (part) => part.textContent).join(': '));
}

/** The server's credit from now on, of which this much is used. */
function creditUsed(usedUsd: number) {
  const cycle = { cycleStart: '2026-12-01T00:00:00.000Z', cycleEnd: '2027-01-01T00:00:00.000Z' };
  api.readCredit.mockResolvedValue(ok({ usedUsd, sizeUsd: 200, ...cycle }));
}

/** Every chat has a reply that has ended and told its use, and reply 30 runs. */
function replyRuns(tokens: number) {
  api.readChat.mockResolvedValue(
    ok([
      message('assistant', 'Leeks', { contextUse: contextUseOf(tokens) }),
      message('assistant', 'Be', { id: '30', status: 'running', lastEventNumber: 0 }),
    ]),
  );
}

test('the use changes once after the reply', async () => {
  holdClock();
  replyRuns(84_000);
  await openPage('/chats/1');
  const seen: (string | null)[] = [];
  const element = fullnessControl();
  const observer = new MutationObserver(() => seen.push(element.textContent));
  observer.observe(element, { characterData: true, childList: true, subtree: true });
  onTestFinished(() => observer.disconnect());
  await act(async () => stream('30').onText('ans'));
  await lookAtChat();
  expect(fullnessControl().textContent).toBe('42% full');

  chatsHold(96_000);
  await endReply();
  expect(fullnessControl()).toBe(element);
  expect(element.textContent).toBe('48% full');
  expect(seen).toEqual(['48% full']);
  expect(statusLine()).not.toContain('48%');
  expect(element.closest('[aria-live], [role="status"]')).toBeNull();
});

test('the first reply after a clear runs: the row and the control say the same', async () => {
  holdClock();
  const before = message('assistant', 'Bread', { costUsd: 0.12, contextUse: contextUseOf(84_000) });
  const cleared = [before, message('clear', '')];
  const running = message('assistant', 'Be', { id: '30', status: 'running', lastEventNumber: 0 });
  api.readChat.mockResolvedValue(ok([...cleared, message('user', 'Leeks?'), running]));
  await openPage('/chats/1');
  expect(fullnessControl().textContent).toBe('0% full');
  await openContextSheet();
  expect(sheetRows()[0]).toBe('Held by the model: Nothing yet');

  const untold = message('assistant', 'Beans', { id: '30', status: 'failed', model: 'sonnet' });
  api.readChat.mockResolvedValue(ok([...cleared, message('user', 'Leeks?'), untold]));
  act(() => stream('30').onFinished({ status: 'failed', saved: true }));
  await settle();
  expect(sheetRows()[0]).toBe('Held by the model: Not known');
  expect(document.querySelector('.ledge-controls-context')?.textContent).toBe('?% full');
  expect(fullnessControl().getAttribute('aria-label')).toBe('Context and cost: ?% full, not known');
});

test("the sheet shows the chat's rows", async () => {
  holdClock();
  chatsHold(84_000);
  creditUsed(41.2);
  await openPage('/chats/1');
  const sheet = await openContextSheet();
  expect(fullnessControl().getAttribute('aria-expanded')).toBe('true');
  expect(sheetRows()).toEqual([
    'Held by the model: 84k of 200k tokens, 42%',
    'Cost of its replies: $0.12',
    'Read from cache, all replies: Not known',
    'Used this cycle: $41.20 of $200, 21%',
    expect.stringContaining('Next cycle starts: '),
  ]);
  await press(sheet.getByRole('button', { name: 'Close' }));
  expect(contextSheet()).toBeNull();
  expect(document.activeElement).toBe(fullnessControl());

  await passTime();
  await press(screen.getByText('New chat', { selector: '.frame-new-chat' }));
  expect(fullnessControl().textContent).toBe('0% full');
  await openContextSheet();
  expect(sheetRows().slice(0, 2)).toEqual([
    'Held by the model: Nothing yet',
    'Cost of its replies: $0.00',
  ]);
});

test('a sheet whose chat is left goes with the figures it had', async () => {
  holdClock();
  chatsHold(84_000);
  await openPage('/chats/1');
  await openContextSheet();
  const leaving = contextSheet();
  chatsHold(20_000);
  await goTo('/chats/2');
  await settle();
  expect(fullnessControl().textContent).toBe('10% full');
  expect(leaving?.open).toBe(false);
  // Still in the page, or it would be gone at once and not be seen leaving.
  expect(leaving?.isConnected).toBe(true);
  expect(leaving?.textContent).toContain('84k of 200k tokens');
});

test('the credit is read at the three moments', async () => {
  holdClock();
  replyRuns(84_000);
  await openPage('/chats/1');
  // Strict Mode runs the effect of the opening twice.
  expect(api.readCredit).toHaveBeenCalledTimes(2);
  api.readCredit.mockClear();

  await act(async () => stream('30').onText('ans'));
  await lookAtChat();
  expect(api.readCredit).not.toHaveBeenCalled();
  chatsHold(96_000);
  await endReply();
  expect(api.readCredit).toHaveBeenCalledTimes(1);

  const sheet = await openContextSheet();
  expect(api.readCredit).toHaveBeenCalledTimes(2);
  expect(sheet.getByText('No connection to the server.')).toBeDefined();
  const answer = holdNext(api.readCredit);
  await press(sheet.getByRole('button', { name: 'Try again' }));
  expect(api.readCredit).toHaveBeenCalledTimes(3);
  expect(sheet.getByRole('button', { name: 'Loading' })).toBeDefined();
  creditUsed(41.2);
  await answer(await api.readCredit());
  expect(sheetRows()).toContain('Used this cycle: $41.20 of $200, 21%');
  expect(sheet.queryByRole('button', { name: 'Try again' })).toBeNull();
});

test('a stopped reply has the credit read, one left behind in its chat does not', async () => {
  holdClock();
  await openPage('/chats/1');
  await sendText('Leeks?');
  await passTime();
  api.readCredit.mockClear();
  await press(screen.getByRole('button', { name: 'Stop' }));
  expect(api.readCredit).not.toHaveBeenCalled();
  act(() => stream('30').onFinished({ status: 'stopped', saved: true }));
  await settle();
  expect(api.readCredit).toHaveBeenCalledTimes(1);

  await passTime();
  api.sendMessage.mockResolvedValueOnce(ok('32'));
  await sendText('Beans?');
  expect(screen.getByRole('button', { name: 'Stop' })).toBeDefined();
  await goTo('/chats/2');
  await settle();
  expect(api.readCredit).toHaveBeenCalledTimes(1);
});

test('a reply ends under the sheet', async () => {
  holdClock();
  chatsHold(84_000);
  creditUsed(41.2);
  await openPage('/chats/1');
  await sendText('Leeks?');
  const sheet = await openContextSheet();
  const close = sheet.getByRole('button', { name: 'Close' });
  close.focus();
  expect(sheetRows()[0]).toBe('Held by the model: 84k of 200k tokens, 42%');

  chatsHold(96_000);
  creditUsed(42);
  await endReply();
  expect(contextSheet()).not.toBeNull();
  expect(sheetRows()[0]).toBe('Held by the model: 96k of 200k tokens, 48%');
  expect(sheetRows()).toContain('Used this cycle: $42.00 of $200, 21%');
  expect(document.activeElement).toBe(close);
});

test('the login ends at a credit read', async () => {
  holdClock();
  api.readCredit.mockResolvedValue(loginEnded);
  await openPage('/chats/1');
  expect(reload).toHaveBeenCalledTimes(1);
  expect(loginNotice()).toBeNull();
  cleanup();

  // The page was loaded anew for it, and the login is still refused.
  api.readCredit.mockResolvedValue(noConnection);
  await openPage('/chats/1');
  const answer = holdNext(api.readCredit);
  await openContextSheet();
  expect(contextSheet()).not.toBeNull();
  await answer(loginEnded);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(loginNotice()).not.toBeNull();
  // It would cover the notice.
  expect(contextSheet()).toBeNull();
  expect(document.activeElement).toBe(fullnessControl());

  // A new read takes the notice away until it is answered.
  const answerAgain = holdNext(api.readCredit);
  await openContextSheet();
  expect(loginNotice()).toBeNull();
  await answerAgain(noConnection);
  expect(contextSheet()).not.toBeNull();
});

test('a send refused for the credit keeps the words', async () => {
  await openPage('/chats/1');
  const sentence = "This cycle's credit of $200 is used up. The next cycle starts on 2027-01-01";
  api.sendMessage.mockResolvedValueOnce({
    ok: false,
    failure: { kind: 'refused', status: 402, sentence },
  });
  await sendText('Leeks?');
  expect(screen.getByRole('alert').textContent).toBe(
    `Not sent. ${sentence}. Your message is still here.`,
  );
  expect(field().value).toBe('Leeks?');
});

/** Types into the field that has the focus, or gets it first. */
function typeInField(text: string) {
  act(() => field().focus());
  fireEvent.change(field(), { target: { value: text } });
}

/** The commands in the open list, and undefined while there is none. */
function shownCommands() {
  const list = screen.queryByRole('listbox', { name: 'Commands' });
  if (!list) return undefined;
  const rows = within(list).queryAllByRole('option');
  return rows.map((row) => row.querySelector('code')?.textContent);
}

/** Presses a key in the field, and says whether the page used it. */
async function pressKey(key: string) {
  const isUnused = fireEvent.keyDown(field(), { key });
  await settle();
  return !isUnused;
}

function sendButton() {
  return screen.getByRole('button', { name: 'Send' });
}

const ALL_OFFERED = ['/clear', '/compact', '/context', '/model', '/effort'];

test('a slash opens the list', async () => {
  await openPage('/chats/1');
  typeInField('/');
  expect(shownCommands()).toEqual(ALL_OFFERED);
  expect(screen.getByRole('option', { name: '/context, Context, cost and credit' })).toBeDefined();
  const list = screen.getByRole('listbox', { name: 'Commands' });
  expect(field().getAttribute('aria-controls')).toBe(list.id);
  const marked = () =>
    document.getElementById(field().getAttribute('aria-activedescendant') ?? '')?.textContent;
  expect(marked()).toContain('/clear');
  await pressKey('ArrowUp');
  expect(marked()).toContain('/effort');

  typeInField('/m');
  expect(shownCommands()).toEqual(['/model']);
  typeInField('/x');
  expect(list.isConnected).toBe(true);
  expect(shownCommands()).toEqual([]);
  expect(list.textContent).toBe('No such command. Send sends it as text.');
  typeInField('Leeks and /');
  expect(shownCommands()).toBeUndefined();

  // It goes with the focus and comes back with it.
  typeInField('/');
  act(() => control().focus());
  expect(shownCommands()).toBeUndefined();
  act(() => field().focus());
  expect(shownCommands()).toEqual(ALL_OFFERED);
});

test('no list before the chat was read', async () => {
  const answer = holdNext(api.readChat);
  api.readChat.mockReturnValue(new Promise(() => {}));
  await openPage('/chats/1');
  typeInField('/model');
  expect(shownCommands()).toBeUndefined();
  expect(sendButton().getAttribute('aria-disabled')).toBe('true');
  await pressKey('Enter');
  expect(modelSheet()).toBeNull();
  expect(field().value).toBe('/model');
  await answer(noConnection);
});

test('/model opens the sheet and the focus comes back to the field', async () => {
  holdClock();
  await openPage('/chats/1');
  await passTime();
  typeInField('/m');
  expect(await pressKey('Enter')).toBe(true);
  expect(field().value).toBe('');
  expect(shownCommands()).toBeUndefined();
  expect(document.activeElement?.textContent).toBe('Sonnet');
  await passTime();
  await press(within(modelSheet() as HTMLElement).getByRole('radio', { name: 'Opus' }));
  expect(modelSheet()).toBeNull();
  expect(document.activeElement).toBe(field());
  expect(statusLine()).toBe('Next message: Opus, medium');
  expect(sentWith()).toEqual([]);

  // Closed without a choice there is nothing to say.
  await passTime();
  typeInField('/model');
  await act(async () => void vi.advanceTimersByTime(500));
  expect(statusLine()).toBe('1 command');
  await press(screen.getByRole('option', { name: /^\/model/ }));
  await passTime();
  await press(within(modelSheet() as HTMLElement).getByRole('button', { name: 'Close' }));
  expect(document.activeElement).toBe(field());
  expect(statusLine()).toBe('');
});

test('a choice from the control says nothing on the status line', async () => {
  holdClock();
  await openPage('/chats/1');
  await pressInSheet('Opus');
  expect(control().textContent).toBe('Opus, medium');
  expect(statusLine()).toBe('');
});

test('a model chosen after /model in a long chat is told once it is agreed to', async () => {
  holdClock();
  chatsHold(84_000);
  await openPage('/chats/1');
  await passTime();
  for (const answer of ['Keep Sonnet', 'Use Opus']) {
    typeInField('/model');
    await pressKey('Enter');
    await passTime();
    await press(within(modelSheet() as HTMLElement).getByRole('radio', { name: 'Opus' }));
    expect(openQuestion()).not.toBeNull();
    expect(statusLine()).toBe('');
    await passTime();
    await answerQuestion(answer);
    expect(statusLine()).toBe(answer === 'Use Opus' ? 'Next message: Opus, medium' : '');
  }
});

test('/effort starts on the effort', async () => {
  holdClock();
  await openPage('/chats/1');
  await passTime();
  typeInField('/');
  await press(screen.getByRole('option', { name: /^\/effort/ }));
  expect(field().value).toBe('');
  const sheet = within(modelSheet() as HTMLElement);
  expect(document.activeElement).toBe(sheet.getByRole('radio', { name: 'medium' }));
  await passTime();
  await press(sheet.getByRole('radio', { name: 'high' }));
  expect(document.activeElement).toBe(field());
  expect(statusLine()).toBe('Next message: Sonnet, high');
});

test('/context opens the figures', async () => {
  holdClock();
  chatsHold(84_000);
  await openPage('/chats/1');
  await passTime();
  const readsBefore = api.readCredit.mock.calls.length;
  typeInField('/context');
  await pressKey('Enter');
  expect(field().value).toBe('');
  expect(sheetRows()).toContain('Held by the model: 84k of 200k tokens, 42%');
  expect(api.readCredit).toHaveBeenCalledTimes(readsBefore + 1);
  await passTime();
  await press(within(contextSheet() as HTMLElement).getByRole('button', { name: 'Close' }));
  expect(document.activeElement).toBe(field());
});

test('a command works while a reply runs', async () => {
  holdClock();
  await openPage('/chats/1');
  await sendText('Leeks?');
  await passTime();
  typeInField('/mod');
  await pressKey('Enter');
  expect(modelSheet()).not.toBeNull();
  expect(api.stopReply).not.toHaveBeenCalled();
});

test('Send uses a whole name', async () => {
  holdClock();
  await openPage('/chats/1');
  await passTime();
  typeInField('/Effort ');
  // The blank has closed the list.
  expect(shownCommands()).toBeUndefined();
  await press(sendButton());
  expect(field().value).toBe('');
  expect(document.activeElement?.textContent).toBe('medium');
  await passTime();
  await press(within(modelSheet() as HTMLElement).getByRole('button', { name: 'Close' }));
  await passTime();

  typeInField('/context');
  await pressKey('Escape');
  expect(shownCommands()).toBeUndefined();
  await pressKey('Enter');
  expect(contextSheet()).not.toBeNull();
  await passTime();
  await press(within(contextSheet() as HTMLElement).getByRole('button', { name: 'Close' }));
  await passTime();

  // From a tap on Send alone, too, the focus comes back to the field.
  act(() => control().focus());
  fireEvent.change(field(), { target: { value: '/model' } });
  await press(sendButton());
  await passTime();
  await press(within(modelSheet() as HTMLElement).getByRole('radio', { name: 'Opus' }));
  expect(document.activeElement).toBe(field());
  expect(sentWith()).toEqual([]);
});

test('a part of a name cannot be sent', async () => {
  await openPage('/chats/1');
  typeInField('/mo');
  expect(sendButton().getAttribute('aria-disabled')).toBe('true');
  await press(sendButton());
  expect(field().value).toBe('/mo');
  expect(sentWith()).toEqual([]);
  typeInField('/model');
  expect(sendButton().getAttribute('aria-disabled')).toBe('false');
});

test('a part of a name cannot be sent with the focus on Send', async () => {
  await openPage('/chats/1');
  typeInField('/mo');
  act(() => sendButton().focus());
  expect(shownCommands()).toBeUndefined();
  expect(sendButton().getAttribute('aria-disabled')).toBe('true');
  await press(sendButton());
  expect(field().value).toBe('/mo');
  expect(sentWith()).toEqual([]);

  // Closed by Escape it is text, wherever the focus goes.
  act(() => field().focus());
  await pressKey('Escape');
  act(() => sendButton().focus());
  expect(sendButton().getAttribute('aria-disabled')).toBe('false');
});

test('words after a command are not sent', async () => {
  const notice =
    'Not sent. /model takes no words after it. To send this as text, start it with a space.';
  await openPage('/chats/1');
  typeInField('/model opus');
  await pressKey('Enter');
  expect(screen.getByRole('alert').textContent).toBe(notice);
  expect(field().value).toBe('/model opus');
  await press(sendButton());
  expect(ledgeNotice()).toBe(notice);
  expect(sentWith()).toEqual([]);

  typeInField(' /model opus');
  expect(ledgeNotice()).toBeNull();
  await press(sendButton());
  expect(sentWith().map(([text]) => text)).toEqual([' /model opus']);
});

test('the notice of words after a command stays in its chat', async () => {
  await openPage('/chats/1');
  typeInField('/model opus');
  await press(sendButton());
  await goTo('/chats/2');
  await settle();
  typeInField('/model opus');
  expect(ledgeNotice()).toBeNull();
});

test('a slash that names no command is sent as text', async () => {
  holdClock();
  await openPage('/chats/1');
  await passTime();
  for (const [index, text] of ['/etc/hosts', '/mo', '/leeks'].entries()) {
    typeInField(text);
    if (text === '/mo') await pressKey('Escape');
    api.sendMessage.mockResolvedValueOnce(ok(`4${index}`));
    await pressKey('Enter');
    await endReply(`4${index}`);
  }
  expect(sentWith().map(([text]) => text)).toEqual(['/etc/hosts', '/mo', '/leeks']);
});

test('a text sent after Escape goes again when it was refused', async () => {
  await openPage('/chats/1');
  typeInField('/mo');
  await pressKey('Escape');
  api.sendMessage.mockResolvedValueOnce({
    ok: false,
    failure: { kind: 'refused', status: 402, sentence: 'Used up' },
  });
  await pressKey('Enter');
  expect(field().value).toBe('/mo');
  expect(shownCommands()).toBeUndefined();
  await pressKey('Enter');
  expect(sentWith()).toHaveLength(2);
});

test('the list closes with its chat', async () => {
  sessionStorage.setItem('gengar.loginReload', 'yes');
  await openPage('/chats/1');
  typeInField('/con');
  expect(shownCommands()).toEqual(['/context']);
  await goTo('/chats/2');
  await settle();
  expect(shownCommands()).toBeUndefined();
  await goTo('/chats/1');
  await settle();
  expect(field().value).toBe('/con');
  expect(shownCommands()).toEqual(['/context']);

  api.listChats.mockResolvedValueOnce(loginEnded);
  await lookAtPage();
  expect(loginNotice()).not.toBeNull();
  expect(document.activeElement).toBe(field());
  expect(shownCommands()).toBeUndefined();
  typeInField('/cont');
  expect(loginNotice()).toBeNull();
  expect(shownCommands()).toEqual(['/context']);

  deleteElsewhere([kite]);
  await lookAtPage();
  expect(goneSentence()).not.toBeNull();
  expect(shownCommands()).toBeUndefined();
});

test('Escape in one chat, a slash draft in the next', async () => {
  await openPage('/chats/2');
  typeInField('/m');
  await goTo('/chats/1');
  await settle();
  typeInField('/c');
  await pressKey('Escape');
  expect(shownCommands()).toBeUndefined();
  await goTo('/chats/2');
  await settle();
  expect(field().value).toBe('/m');
  expect(shownCommands()).toEqual(['/model']);
});

test('the status tells the number of commands', async () => {
  holdClock();
  await openPage('/chats/1');
  typeInField('/');
  await act(async () => void vi.advanceTimersByTime(400));
  expect(statusLine()).toBe('');
  await act(async () => void vi.advanceTimersByTime(100));
  expect(statusLine()).toBe('5 commands');
  typeInField('/m');
  await act(async () => void vi.advanceTimersByTime(500));
  expect(statusLine()).toBe('1 command');
  typeInField('/mx');
  await act(async () => void vi.advanceTimersByTime(500));
  expect(statusLine()).toBe('No such command. Send sends it as text.');
  await pressKey('Escape');
  expect(statusLine()).toBe('');
});

test('what the page says after the number of commands stays when the list closes', async () => {
  holdClock();
  await openPage('/chats/1');
  await sendText('Leeks?');
  typeInField('/');
  await act(async () => void vi.advanceTimersByTime(500));
  expect(statusLine()).toBe('5 commands');
  act(() => stream('30').onFinished({ status: 'done', saved: true }));
  await settle();
  expect(statusLine()).toBe('Reply finished');
  await pressKey('Escape');
  expect(statusLine()).toBe('Reply finished');
});

test('left while sending, another device changed the model, asked at Send', async () => {
  holdClock();
  chatsHold(84_000);
  await openPage('/chats/1');
  await pressInSheet('Opus');
  await answerQuestion('Use Opus');
  const answer = holdSend();
  await sendText('Leeks?');
  await goTo('/chats/2');
  await answer(ok('30'));
  // The last reply of the chat is one of Sonnet by now, sent from another device.
  await goTo('/chats/1');
  await settle();
  await passTime();
  expect(control().textContent).toBe('Opus, medium');
  await sendText('And beans?');
  expect(openQuestion()?.textContent).toContain('Change to Opus?');
  expect(sentWith()).toHaveLength(1);
});

test('the answer lost, another device changed the model, asked at Send', async () => {
  holdClock();
  chatsHold(84_000);
  await openPage('/chats/1');
  await pressInSheet('Opus');
  await answerQuestion('Use Opus');
  const answer = holdSend();
  await sendText('Leeks?');
  const sendId = api.sendMessage.mock.calls[0]?.[2] ?? null;
  const read = { costUsd: 0.12, contextUse: contextUseOf(84_000) };
  api.readChat.mockResolvedValue(
    ok([
      message('user', 'Leeks?', { sendId }),
      message('assistant', 'Bread', { model: 'opus', effort: 'medium', ...read }),
      message('user', 'Peas?'),
      message('assistant', 'Soup', { ...FIRST_CHOICE, ...read }),
    ]),
  );
  await answer(noConnection);
  await settle();
  expect(field().value).toBe('');
  expect(control().textContent).toBe('Opus, medium');
  await passTime();
  await sendText('And beans?');
  expect(openQuestion()?.textContent).toContain('Change to Opus?');
  expect(sentWith()).toHaveLength(1);
});

test('an effort chosen while the agreed message is sent, then a refusal, asks nothing', async () => {
  holdClock();
  chatsHold(84_000);
  await openPage('/chats/1');
  await pressInSheet('Opus');
  await answerQuestion('Use Opus');
  const answer = holdSend();
  await sendText('Leeks?');
  await pressInSheet('high');
  await answer({ ok: false, failure: { kind: 'refused', status: 402, sentence: 'Used up' } });
  await pressSend();
  expect(openQuestion()).toBeNull();
  expect(sentWith()).toEqual([
    ['Leeks?', { model: 'opus', effort: 'medium' }],
    ['Leeks?', OPUS_HIGH],
  ]);
});

// Clearing and compacting

const BUSY = 'This chat already has a reply running';
const CLEARED = 'Chat cleared. Gengar starts anew from here.';
const COMPACTED =
  'Chat compacted, from about 120,000 to 8,000 tokens. Gengar goes on from a summary of what is above.';
const CLEAR_UNKNOWN =
  'It is not known whether the chat was cleared: no connection to the server. This page keeps checking.';

const leeksTalk = [
  message('user', 'Leeks?'),
  message('assistant', 'Soup.', {
    ...HAIKU_LOW,
    costUsd: 0.12,
    contextUse: contextUseOf(84_210),
  }),
];
const clearedTalk = [...leeksTalk, message('clear', '')];
const compactStep = commandStep('compact-1', {
  name: 'compact',
  inputText: '{"trigger":"manual","tokensBefore":120000,"tokensAfter":8000}',
});

/** The reply 31 that compacts. Its step comes only with its end. */
function compaction(status: ChatMessage['status']): ChatMessage {
  const isDone = status === 'done';
  return message('assistant', '', {
    id: '31',
    status,
    lastEventNumber: status === 'running' ? 0 : null,
    toolCalls: isDone ? [compactStep] : [],
    contextUse: isDone ? contextUseOf(8_000) : null,
    costUsd: isDone ? 0.3 : null,
  });
}

/** Opens chat 1, which holds these messages, with the clock in the hands of the test. */
async function openTalk(messages: ChatMessage[] = leeksTalk) {
  holdClock();
  api.readChat.mockResolvedValue(ok(messages));
  await openPage('/chats/1');
  await passTime();
}

/** Uses the command with Enter, as from the list. */
async function enterCommand(name: string) {
  await passTime();
  typeInField(name);
  await pressKey('Enter');
}

/** The heading, sentences and buttons of the question that stands. */
function questionWords() {
  const parts = openQuestion()?.querySelectorAll('h2, p, button') ?? [];
  return Array.from(parts, (part) => part.textContent);
}

/** Asks for the act and presses its button in the question, once presses count there. */
async function askAndAct(name: 'clear' | 'compact') {
  await enterCommand(`/${name}`);
  await passTime();
  const act = name === 'clear' ? 'Clear' : 'Compact';
  await press(within(openQuestion() as HTMLElement).getByRole('button', { name: act }));
  expect(openQuestion()).toBeNull();
}

/** The words in the box, and the main button with whether it can be pressed. */
function box() {
  const button = document.querySelector('.ledge-button');
  const canPress = button?.getAttribute('aria-disabled') === 'false';
  return [field().value, button?.textContent, canPress];
}

function expectNoAct() {
  expect(api.clearChat).not.toHaveBeenCalled();
  expect(api.compactChat).not.toHaveBeenCalled();
}

test.each(['Enter', 'a press on the row', 'Send'])('/clear asks first: %s', async (way) => {
  await openTalk();
  typeInField(way === 'Send' ? '/clear ' : '/clear');
  if (way === 'Enter') await pressKey('Enter');
  else if (way === 'Send') await press(sendButton());
  else await press(screen.getByRole('option', { name: /^\/clear/ }));
  expect(questionWords()).toEqual([
    'Clear this chat?',
    'Gengar will no longer know what was said here.',
    'This cannot be undone.',
    'The messages stay on this page.',
    'Cancel',
    'Clear',
  ]);
  expect(document.activeElement?.textContent).toBe('Cancel');
  expect(field().value).toBe('');
  expectNoAct();

  await passTime();
  await answerQuestion('Clear');
  expect(openQuestion()).toBeNull();
  expect(api.clearChat).toHaveBeenCalledExactlyOnceWith('1', leeksTalk.at(-1)?.id);
  expect(api.compactChat).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(field());
});

test('/compact asks first', async () => {
  await openTalk();
  await enterCommand('/compact');
  expect(questionWords()).toEqual([
    'Compact this chat?',
    'Gengar reads the chat, about 84,000 tokens, and goes on from a summary.',
    'This costs credit, as a message does.',
    'The messages stay on this page.',
    'Cancel',
    'Compact',
  ]);
  expect(field().value).toBe('');
  expectNoAct();

  await passTime();
  await answerQuestion('Compact');
  expect(openQuestion()).toBeNull();
  expect(api.compactChat).toHaveBeenCalledExactlyOnceWith('1', leeksTalk.at(-1)?.id);
  expect(api.clearChat).not.toHaveBeenCalled();
});

test('without a number when the use is not known', async () => {
  await openTalk([message('user', 'Leeks?'), message('assistant', 'Soup.')]);
  await enterCommand('/compact');
  expect(questionWords()[1]).toBe('Gengar reads the chat and goes on from a summary.');
});

test('a question asks also before the first reply of a chat was read', async () => {
  holdClock();
  await openPage();
  await sendText('Plan a picnic');
  api.readChat.mockResolvedValue(notRead);
  await endReply();
  await enterCommand('/clear');
  expect(questionWords()[0]).toBe('Clear this chat?');
  expectNoAct();
});

test.each(['/clear', '/compact'])('Cancel does nothing: %s', async (name) => {
  await openTalk();
  await enterCommand(name);
  await passTime();
  await answerQuestion('Cancel');
  expect(openQuestion()).toBeNull();
  expectNoAct();
  expect(ledgeNotice()).toBeNull();
  expect(document.activeElement).toBe(field());
  expect(box()).toEqual(['', 'Send', false]);
  // Nothing of it is left for the next question.
  await enterCommand(name === '/clear' ? '/compact' : '/clear');
  expect(questionWords()[0]).toBe(name === '/clear' ? 'Compact this chat?' : 'Clear this chat?');
});

test('a second press on the act asks for it once', async () => {
  const answer = holdNext(api.clearChat);
  await openTalk();
  await enterCommand('/clear');
  await passTime();
  const clear = within(openQuestion() as HTMLElement).getByRole('button', { name: 'Clear' });
  act(() => {
    clear.click();
    clear.click();
  });
  await answer(ok(undefined));
  expect(api.clearChat).toHaveBeenCalledTimes(1);
});

const ACTS_REFUSED = [
  { name: '/clear', notDone: 'Not cleared', nothingThere: 'This chat has nothing to clear' },
  { name: '/compact', notDone: 'Not compacted', nothingThere: 'This chat has nothing to compact' },
];

test.each(ACTS_REFUSED)('no question while a reply runs: $name', async ({ name, notDone }) => {
  await openTalk();
  await sendText('Beans?');
  await enterCommand(name);
  expect(openQuestion()).toBeNull();
  expect(ledgeNotice()).toBe(`${notDone}. ${BUSY}.`);
  expectNoAct();
  expect(box()).toEqual(['', 'Stop', true]);
});

test.each(['ends', 'is stopped', 'ends unheard'])(
  'the notice that a reply runs goes when the reply %s',
  async (how) => {
    await openTalk();
    await sendText('Beans?');
    await enterCommand('/clear');
    expect(ledgeNotice()).toBe(`Not cleared. ${BUSY}.`);
    if (how === 'ends') await endReply();
    else if (how === 'is stopped') {
      await passTime();
      await press(screen.getByRole('button', { name: 'Stop' }));
      act(() => stream('30').onFinished({ status: 'stopped', saved: true }));
      await settle();
    } else {
      // Only a read of the chat tells the page.
      const reply = message('assistant', 'Soup.', { id: '30' });
      api.readChat.mockResolvedValue(ok([...leeksTalk, message('user', 'Beans?'), reply]));
      await lookAtChat();
    }
    expect(ledgeNotice()).toBeNull();
    expect(box()).toEqual(['', 'Send', false]);
  },
);

test.each(ACTS_REFUSED)(
  'no question where nothing is held: $name',
  async ({ name, notDone, nothingThere }) => {
    await openTalk(clearedTalk);
    await enterCommand(name);
    expect(openQuestion()).toBeNull();
    expect(ledgeNotice()).toBe(`${notDone}. ${nothingThere}.`);
    expect(box()).toEqual(['', 'Send', false]);

    await goTo('/');
    await enterCommand(name);
    expect(openQuestion()).toBeNull();
    expect(ledgeNotice()).toBe(`${notDone}. ${nothingThere}.`);
    expect(box()).toEqual(['', 'Send', false]);
    expectNoAct();
  },
);

test('a reply that begins behind the question refuses the act', async () => {
  await openTalk();
  await enterCommand('/clear');
  const running = message('assistant', 'Be', { id: '30', status: 'running', lastEventNumber: 0 });
  api.readChat.mockResolvedValue(ok([...leeksTalk, message('user', 'Beans?'), running]));
  await lookAtChat();
  await passTime();
  await answerQuestion('Clear');
  expect(ledgeNotice()).toBe(`Not cleared. ${BUSY}.`);
  expectNoAct();
});

test('a cleared chat', async () => {
  creditUsed(41.2);
  await openTalk();
  const shownBefore = shownMessages();
  const answer = holdNext(api.clearChat);
  await askAndAct('clear');
  expect(document.querySelector<HTMLElement>('.ledge')?.dataset.state).toBe('sending');
  expect(field().readOnly).toBe(true);
  expect(ledgeNotice()).toBeNull();

  api.readChat.mockResolvedValue(ok(clearedTalk));
  await answer(ok(undefined));
  await settle();
  expect(document.querySelector('.marker')?.textContent).toBe(CLEARED);
  expect(shownMessages()).toEqual(shownBefore);
  expect(statusLine()).toBe('Chat cleared');
  expect(fullnessControl().textContent).toBe('0% full');
  expect(control().textContent).toBe('Haiku, low');
  expect(ledgeNotice()).toBeNull();
  expect(document.activeElement).toBe(field());
  expect(box()).toEqual(['', 'Send', false]);
  await openContextSheet();
  expect(sheetRows()).toEqual(
    expect.arrayContaining([
      'Held by the model: Nothing yet',
      'Cost of its replies: $0.12',
      'Used this cycle: $41.20 of $200, 21%',
    ]),
  );
});

test('a compaction runs and ends', async () => {
  await openTalk();
  await askAndAct('compact');
  expect(shownMessages().at(-1)).toBe('GengarWorking');
  expect(document.querySelector('.marker')).toBeNull();
  expect(statusLine()).toBe('Replying');
  expect(fullnessControl().textContent).toBe('42% full');
  expect(box()).toEqual(['', 'Stop', true]);

  api.readChat.mockResolvedValue(ok([...leeksTalk, compaction('done')]));
  await act(async () => stream('31').onToolCall(compactStep));
  await endReply('31');
  expect(document.querySelector('.marker')?.textContent).toBe(COMPACTED);
  expect(statusLine()).toBe('Chat compacted');
  expect(fullnessControl().textContent).toBe('4% full');
  expect(ledgeNotice()).toBeNull();
  expect(box()).toEqual(['', 'Send', false]);
  expect(api.compactChat).toHaveBeenCalledTimes(1);
});

test('a compaction is stopped', async () => {
  await openTalk();
  await askAndAct('compact');
  await passTime();
  await press(screen.getByRole('button', { name: 'Stop' }));
  expect(api.stopReply).toHaveBeenCalledExactlyOnceWith('31');
  api.readChat.mockResolvedValue(ok([...leeksTalk, compaction('stopped')]));
  act(() => stream('31').onFinished({ status: 'stopped', saved: true }));
  await settle();
  expect(shownMessages().at(-1)).toBe('GengarStopped');
  expect(document.querySelector('.marker')).toBeNull();
  expect(fullnessControl().textContent).toBe('42% full');
  await passTime();
  expect(box()).toEqual(['', 'Send', false]);
});

test('the pickers work while compacting', async () => {
  await openTalk();
  await askAndAct('compact');
  await pressInSheet('high');
  expect(control().textContent).toBe('Haiku, high');
  await enterCommand('/context');
  expect(sheetRows()[0]).toBe('Held by the model: 84k of 200k tokens, 42%');
  await passTime();
  await press(within(contextSheet() as HTMLElement).getByRole('button', { name: 'Close' }));
  for (const [name, focused] of [
    ['/model', 'Haiku'],
    ['/effort', 'high'],
  ] as const) {
    await enterCommand(name);
    expect(document.activeElement?.textContent).toBe(focused);
    await passTime();
    await press(within(modelSheet() as HTMLElement).getByRole('button', { name: 'Close' }));
  }
  expect(api.stopReply).not.toHaveBeenCalled();
  expect(box()).toEqual(['', 'Stop', true]);
});

function refusedWith(status: number, sentence: string): Answer<never> {
  return { ok: false, failure: { kind: 'refused', status, sentence } };
}

test('a refused compaction puts the name back', async () => {
  const usedUp = "This cycle's credit of $200 is used up. The next cycle starts on 2027-01-01";
  api.compactChat.mockResolvedValueOnce(refusedWith(402, usedUp));
  await openTalk();
  await askAndAct('compact');
  expect(screen.getByRole('alert').textContent).toBe(`Not compacted. ${usedUp}.`);
  expect(box()).toEqual(['/compact', 'Send', true]);

  // Send tries again, and that asks again.
  await pressSend();
  expect(questionWords()[0]).toBe('Compact this chat?');
  expect(ledgeNotice()).toBeNull();
  expect(api.compactChat).toHaveBeenCalledTimes(1);
});

test.each(['done', 'not done'])(
  'nothing is sent until the clear is known: found %s',
  async (found) => {
    giveCommandsAHeight();
    const withCommand = [...leeksTalk, replyWithCommand(explainedCommand)];
    await openTalk(withCommand);
    const answer = holdNext(api.clearChat);
    await askAndAct('clear');
    // Reads that got no answer either tell nothing.
    api.readChat.mockResolvedValue(noConnection);
    await answer(noConnection);
    await settle();
    expect(ledgeNotice()).toBe(CLEAR_UNKNOWN);
    expect(box()).toEqual(['', 'Send', false]);
    typeInField('Beans?');
    expect(box()).toEqual(['Beans?', 'Send', false]);
    await pressKey('Enter');
    expect(sentWith()).toEqual([]);
    await enterCommand('/clear');
    expect(openQuestion()).toBeNull();
    expect(ledgeNotice()).toBe(CLEAR_UNKNOWN);
    expect(field().value).toBe('');
    // The list lay over the buttons for a moment, so they wait anew.
    await passTime();
    for (const name of ['Deny', 'Allow'])
      expect(commandButton(name).getAttribute('aria-disabled')).toBe('false');

    const marker = message('clear', '');
    api.readChat.mockResolvedValue(ok(found === 'done' ? [...withCommand, marker] : withCommand));
    await lookAtChat();
    if (found === 'done') {
      expect(document.querySelector('.marker')?.textContent).toBe(CLEARED);
      expect(statusLine()).toBe('Chat cleared');
      expect(ledgeNotice()).toBeNull();
      expect(box()).toEqual(['', 'Send', false]);
    } else {
      expect(ledgeNotice()).toBe(
        'Not cleared: no connection to the server. Press Send to try again.',
      );
      expect(box()).toEqual(['/clear', 'Send', true]);
    }
    expect(api.clearChat).toHaveBeenCalledTimes(1);
  },
);

test.each([
  ['clear', '/clear', []],
  ['compact', '/compact', []],
  ['compact', '/clear', ['Clear this chat?']],
] as const)('a lost %s found done under the question of %s', async (name, asked, headingAfter) => {
  await openTalk();
  api[`${name}Chat`].mockResolvedValueOnce(noConnection);
  await askAndAct(name);
  await settle();
  expect(box()).toEqual([`/${name}`, 'Send', true]);
  await enterCommand(asked);
  expect(openQuestion()).not.toBeNull();

  const found = name === 'clear' ? message('clear', '') : compaction('done');
  api.readChat.mockResolvedValue(ok([...leeksTalk, found]));
  await lookAtChat();
  expect(document.querySelectorAll('.marker')).toHaveLength(1);
  expect(questionWords().slice(0, 1)).toEqual(headingAfter);
  expect(ledgeNotice()).toBeNull();
  expect(box()).toEqual(['', 'Send', false]);
  expect(api[`${name}Chat`]).toHaveBeenCalledTimes(1);
});

test('a command can be denied until the clear is known', async () => {
  giveCommandsAHeight();
  await openTalk([...leeksTalk, replyWithCommand(explainedCommand)]);
  api.clearChat.mockResolvedValueOnce(noConnection);
  api.readChat.mockResolvedValue(noConnection);
  await askAndAct('clear');
  await passTime();
  expect(ledgeNotice()).toBe(CLEAR_UNKNOWN);
  await press(commandButton('Deny'));
  expect(api.decideCommand.mock.calls).toEqual([['5', 'deny']]);
});

test.each([
  ['cleared', ok(undefined), clearedTalk, ['', 'Send', false], null],
  [
    'refused',
    refusedWith(409, BUSY),
    leeksTalk,
    // A refusal is not told once another chat was open, and the name waits in the box.
    ['/clear', 'Send', true],
    null,
  ],
])('left before the answer and back: %s', async (_, given, talkAfter, boxAfter, notice) => {
  await openTalk();
  const answer = holdNext(api.clearChat);
  await askAndAct('clear');
  await goTo('/chats/2');
  api.readChat.mockResolvedValue(ok(talkAfter));
  await answer(given);
  await settle();
  expect(ledgeNotice()).toBeNull();
  expect(statusLine()).toBe('');
  expect(field().value).toBe('');
  await goTo('/chats/1');
  await settle();
  const isCleared = talkAfter === clearedTalk;
  expect(document.querySelectorAll('.marker')).toHaveLength(isCleared ? 1 : 0);
  expect(fullnessControl().textContent).toBe(isCleared ? '0% full' : '42% full');
  expect(ledgeNotice()).toBe(notice);
  expect(box()).toEqual(boxAfter);
  expect(api.clearChat).toHaveBeenCalledTimes(1);
});

test('a chat opened again before the answer still waits for it', async () => {
  await openTalk();
  const answer = holdNext(api.compactChat);
  await askAndAct('compact');
  await goTo('/chats/2');
  await settle();
  await goTo('/chats/1');
  await settle();
  expect(field().readOnly).toBe(true);
  await answer(ok('31'));
  expect(shownMessages().at(-1)).toBe('GengarWorking');
  expect(box()).toEqual(['', 'Stop', true]);
  expect(api.compactChat).toHaveBeenCalledTimes(1);
});

test('a reload shows the chat as it is', async () => {
  await openTalk();
  holdNext(api.clearChat);
  await askAndAct('clear');
  cleanup();
  api.readChat.mockResolvedValue(ok(clearedTalk));
  await openPage('/chats/1');
  expect(document.querySelector('.marker')?.textContent).toBe(CLEARED);
  expect(openQuestion()).toBeNull();
  expect(ledgeNotice()).toBeNull();
  expect(box()).toEqual(['', 'Send', false]);
  expect(api.clearChat).toHaveBeenCalledTimes(1);
});

test('another device compacts first', async () => {
  await openTalk();
  const answer = holdNext(api.compactChat);
  await askAndAct('compact');
  api.readChat.mockResolvedValue(ok([...leeksTalk, compaction('running')]));
  await answer(refusedWith(409, BUSY));
  await settle();
  expect(ledgeNotice()).toBe(`Not compacted. ${BUSY}.`);
  expect(shownMessages().at(-1)).toBe('GengarWorking');
  expect(box()).toEqual(['/compact', 'Stop', true]);

  api.readChat.mockResolvedValue(ok([...leeksTalk, compaction('done')]));
  await act(async () => stream('31').onToolCall(compactStep));
  await endReply('31');
  expect(document.querySelectorAll('.marker')).toHaveLength(1);
  expect(ledgeNotice()).toBeNull();
  expect(box()).toEqual(['/compact', 'Send', true]);
  expect(api.compactChat).toHaveBeenCalledTimes(1);
});

test('an archived chat is put back by a compaction', async () => {
  holdClock();
  api.readChat.mockResolvedValue(ok(leeksTalk));
  await openArchived();
  expect(ledgeNotice()).toBe(`${ARCHIVED}Put back`);
  api.listChats.mockResolvedValue(ok([...chats, { ...shelf, archivedAt: null }]));
  await askAndAct('compact');
  expect(api.compactChat).toHaveBeenCalledExactlyOnceWith('4', leeksTalk.at(-1)?.id);
  expect(ledgeNotice()).toBeNull();
  expect(listed(/Paint the shelf/)).toBe(true);
  expect(box()).toEqual(['', 'Stop', true]);
});

test.each(['/clear', '/compact'])('the question closes with its chat: %s', async (name) => {
  await openTalk();
  await enterCommand(name);
  await goTo('/chats/2');
  await settle();
  expect(openQuestion()).toBeNull();
  await goTo('/chats/1');
  await settle();
  expect(openQuestion()).toBeNull();

  await enterCommand(name);
  expect(openQuestion()).not.toBeNull();
  deleteElsewhere([kite]);
  await lookAtPage();
  expect(goneSentence()).not.toBeNull();
  expect(openQuestion()).toBeNull();
  // It is said once nothing covers the page.
  expect(statusLine()).toContain(DELETED);
  expectNoAct();
  expect(box()).toEqual(['', 'Send', false]);
});

test('the login ends over the question of a clear', async () => {
  sessionStorage.setItem('gengar.loginReload', 'yes');
  await openTalk();
  await enterCommand('/clear');
  api.listChats.mockResolvedValue(loginEnded);
  await lookAtPage();
  expect(openQuestion()).toBeNull();
  expect(loginNotice()).not.toBeNull();
  expectNoAct();
  expect(box()).toEqual(['', 'Send', false]);
});

test('the login ends at a clear', async () => {
  api.clearChat.mockResolvedValue(loginEnded);
  await openTalk();
  await askAndAct('clear');
  expect(reload).toHaveBeenCalledTimes(1);
  expect(ledgeNotice()).toBeNull();
  cleanup();

  // The page was loaded anew for it, and the login is still refused.
  await openPage('/chats/1');
  expect(openQuestion()).toBeNull();
  expect(box()).toEqual(['/clear', 'Send', true]);
  await askAndAct('clear');
  expect(reload).toHaveBeenCalledTimes(1);
  expect(loginNotice()).not.toBeNull();
  expect(box()).toEqual(['/clear', 'Send', true]);
  expect(api.clearChat).toHaveBeenCalledTimes(2);
});

/** A chat whose first message was one file and no words. */
const filesAlone: ChatSummary = {
  id: '6',
  title: null,
  firstWords: '',
  beganWithFilesAlone: true,
  hasRunningReply: false,
  createdAt: new Date(thisYear, 0, 3, 9, 5).toISOString(),
  archivedAt: null,
};

/** The end of its made name, written as the device of the test writes dates. */
function madeNameEnd(month: 'short' | 'long') {
  const started = new Date(filesAlone.createdAt);
  const day = formatted(started, { day: 'numeric', month });
  const time = formatted(started, { timeStyle: 'short' }).replace(/\s/g, '\u00a0');
  return `from ${day}, ${time}`;
}

function filesAloneMessage(text = '') {
  const file = { id: '7', name: 'list.txt', mediaType: 'text/plain', sizeBytes: 12 };
  return message('user', text, { files: [file] });
}

test('a chat of files alone is named by its start everywhere', async () => {
  isDesktop = true;
  const name = `Chat ${madeNameEnd('short')}`;
  api.listChats.mockResolvedValue(ok([...chats, filesAlone]));
  api.readChat.mockResolvedValue(ok([filesAloneMessage()]));
  await openPage('/chats/6');

  expect(title()).toBe(name);
  expect(document.title).toBe(`${name} – Gengar`);
  const link = document.querySelector('.frame-column a[href="/chats/6"] bdi');
  expect(link?.textContent).toBe(name);
  expect(menuInColumnOf('/chats/6').getAttribute('aria-label')).toBe(`Menu for ${name}`);

  const menu = await openMenu();
  expect(document.querySelector('.chat-menu[open]')?.textContent).toContain(name);
  await press(menu.getByRole('button', { name: 'Archive' }));
  await waitForButton();
  const row = document.querySelector('.frame-column .chat-list-moved');
  expect(row?.textContent).toBe(`Archived:${name}`);
});

/**
 * Opens a chat before the list has come, which it does when the test says so. Only the list knows
 * the name of a chat that began with a file alone.
 */
async function openBeforeTheList(firstWords = '') {
  const reads = Promise.withResolvers<Answer<ChatSummary[]>>();
  api.listChats.mockReturnValue(reads.promise);
  api.readChat.mockResolvedValue(ok([filesAloneMessage(firstWords)]));
  await openPage('/chats/6');
  return async (listed: ChatSummary[]) => {
    reads.resolve(ok(listed));
    await settle();
  };
}

function askedToDelete() {
  return question().getByRole('heading', { level: 2 }).textContent;
}

test('a menu opened before the list came gets the name with it', async () => {
  const bringList = await openBeforeTheList();
  const menu = await openMenu();
  const menuName = () => document.querySelector('.chat-menu[open] .chat-menu-name')?.textContent;
  expect(menuName()).toBe('Chat');
  await bringList([...chats, filesAlone]);
  expect(menuName()).toBe(`Chat ${madeNameEnd('short')}`);

  // The name can have moved the acts under the finger.
  await press(menu.getByRole('button', { name: 'Archive' }));
  await press(menu.getByRole('button', { name: 'Delete' }));
  expect(menuName()).toBe(`Chat ${madeNameEnd('short')}`);
  expect(api.archiveChat).not.toHaveBeenCalled();
  await wait(400);
  await press(menu.getByRole('button', { name: 'Delete' }));
  expect(askedToDelete()).toBe(`Delete the chat ${madeNameEnd('long')}?`);
});

test('a delete question asked before the list came gets the name with it', async () => {
  const bringList = await openBeforeTheList();
  const menu = await openMenu();
  await press(menu.getByRole('button', { name: 'Delete' }));
  expect(askedToDelete()).toBe('Delete this chat?');
  const named = { ...filesAlone, title: 'Seed list' };
  await bringList([...chats, named, { ...named, id: '8' }]);
  expect(askedToDelete()).toBe('Delete “Seed list”?');
  expect(startInQuestion()).toContain('This chat was started on');

  // It keeps the name it has from then on.
  api.listChats.mockResolvedValue(ok([...chats, { ...named, title: 'Leeks' }]));
  await lookAtPage();
  expect(askedToDelete()).toBe('Delete “Seed list”?');
});

test('a menu opened before the list came learns from it that the chat is archived', async () => {
  const bringList = await openBeforeTheList('Sow the leeks');
  const menu = await openMenu();
  const leeks = { ...filesAlone, firstWords: 'Sow the leeks', beganWithFilesAlone: false };
  await bringList([...chats, { ...leeks, archivedAt: leeks.createdAt }]);
  expect(menu.queryByRole('button', { name: 'Archive' })).toBeNull();

  // The finger was on its way to Archive.
  await press(menu.getByRole('button', { name: 'Put back' }));
  expect(api.unarchiveChat).not.toHaveBeenCalled();
  await wait(400);
  await press(menu.getByRole('button', { name: 'Put back' }));
  expect(api.unarchiveChat).toHaveBeenCalledExactlyOnceWith('6');
  expect(api.archiveChat).not.toHaveBeenCalled();
});

test('a delete question tells twins apart once the list has come', async () => {
  const bringList = await openBeforeTheList('Twin name');
  const menu = await openMenu();
  await press(menu.getByRole('button', { name: 'Delete' }));
  expect(askedToDelete()).toBe('Delete “Twin name”?');
  expect(startInQuestion()).toBeUndefined();
  // The question stands as it was read, also where the list has a title for the chat.
  const twin = { ...filesAlone, title: 'Twin title', beganWithFilesAlone: false };
  await bringList([...chats, twin, { ...twin, id: '8' }]);
  expect(askedToDelete()).toBe('Delete “Twin name”?');
  expect(startInQuestion()).toContain('This chat was started on');
});

test("the bar keeps its title while its menu is open, as the menu stands at the title's end", async () => {
  const bringList = await openBeforeTheList();
  const menu = await openMenu();
  const before = title();
  await bringList([...chats, filesAlone]);
  expect(title()).toBe(before);
  await press(menu.getByRole('button', { name: 'Close' }));
  expect(title()).toBe(`Chat ${madeNameEnd('short')}`);
});

test("a title takes the made name's place", async () => {
  isDesktop = true;
  api.listChats.mockResolvedValue(ok([...chats, filesAlone]));
  await openPage('/chats/6');
  expect(title()).toBe(`Chat ${madeNameEnd('short')}`);

  api.listChats.mockResolvedValue(ok([...chats, { ...filesAlone, title: 'Seed list' }]));
  await lookAtPage();
  expect(title()).toBe('Seed list');
  expect(menuInColumnOf('/chats/6').getAttribute('aria-label')).toBe('Menu for Seed list');
});

test('a chat of files alone is Chat until the list has it', async () => {
  api.readChat.mockResolvedValue(ok([filesAloneMessage(' \n ')]));
  await openPage('/chats/6');
  expect(title()).toBe('Chat');
  await askToDelete();
  expect(questionDialog()?.getAttribute('aria-label')).toBe('Delete this chat?');
  expect(startInQuestion()).toBeUndefined();
});

test.each(['its row', 'the bar'])(
  'two chats of one minute get no start sentence: %s',
  async (from) => {
    isDesktop = true;
    api.listChats.mockResolvedValue(ok([...chats, filesAlone, { ...filesAlone, id: '8' }]));
    await openPage('/chats/6');
    if (from === 'the bar') await askToDelete();
    else {
      await press(menuInColumnOf('/chats/6'));
      await waitForButton();
      const menu = within(document.querySelector<HTMLElement>('.chat-menu[open]') as HTMLElement);
      await press(menu.getByRole('button', { name: 'Delete' }));
      await waitForButton();
    }
    const asked = `Delete the chat ${madeNameEnd('long')}?`;
    expect(questionDialog()?.getAttribute('aria-label')).toBe(asked);
    expect(startInQuestion()).toBeUndefined();
  },
);

// Saves of memories

const WELSH = 'Speaks Welsh';

function save(id: string, changes: Partial<MemorySave> = {}) {
  return memorySave(id, { replyId: '30', toolCallId: '70', text: WELSH, ...changes });
}

function rememberStep(id: string, status: string): ToolCall {
  const name = 'mcp__memory__remember';
  const input = { inputText: '{}', isInputCut: false, result: null, isResultCut: false };
  return { id, parentToolCallId: null, name, status, textPosition: 6, ...input };
}

function rememberingReply(...toolCalls: ToolCall[]) {
  return message('assistant', 'Noted.', { id: '30', toolCalls });
}

/** The words of the lines of one kind, in the order they stand. */
function linesOf(className: 'step-line-words' | 'remembered-line-words') {
  return Array.from(document.querySelectorAll(`.${className}`), ({ textContent }) => textContent);
}

/** Each later read of the saves waits until the test answers it. The oldest one is first. */
function holdSaves() {
  const answers: ((answer: Answer<MemorySave[]>) => void)[] = [];
  api.readMemorySaves.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
  return answers;
}

async function answerWith(
  answer: ((answer: Answer<MemorySave[]>) => void) | undefined,
  given: Answer<MemorySave[]>,
) {
  if (!answer) throw new Error('No read of the saves waits');
  answer(given);
  await settle();
}

/** A chat whose reply runs, with one step that saves a memory. */
async function openChatThatSaves() {
  const running = {
    ...rememberingReply(rememberStep('70', 'running')),
    status: 'running' as const,
  };
  api.readChat.mockResolvedValue(ok([running]));
  await openPage('/chats/1');
  expect(linesOf('remembered-line-words')).toEqual(['Saving a memory']);
  return holdSaves();
}

test('a save of an ended reply is loading, and one of a running reply is being saved', async () => {
  const ended = rememberingReply(rememberStep('70', 'done'));
  const running = { ...ended, id: '40', toolCalls: [rememberStep('80', 'done')] };
  api.readChat.mockResolvedValue(ok([ended, { ...running, status: 'running' as const }]));
  const answers = holdSaves();
  await openPage('/chats/1');
  await wait(1_000);
  expect(linesOf('remembered-line-words')).toEqual(['Loading a memory', 'Saving a memory']);

  // It ended while the chat was open, and the read after its end says so too.
  api.readChat.mockResolvedValue(ok([ended, running]));
  act(() => stream('40').onFinished({ status: 'done', saved: true }));
  await settle();
  expect(linesOf('remembered-line-words')).toEqual(['Loading a memory', 'Saving a memory']);
  await answerWith(answers.at(-1), ok([save('31')]));
  expect(linesOf('remembered-line-words')).toEqual([`Remembered: ${WELSH}`]);
});

test('no step line before the read of what a step saved', async () => {
  const answers = await openChatThatSaves();
  act(() => stream('30').onToolCall(rememberStep('70', 'done')));
  await settle();
  expect(linesOf('remembered-line-words')).toEqual(['Saving a memory']);
  expect(linesOf('step-line-words')).toEqual([]);

  await answerWith(answers.shift(), ok([save('31')]));
  expect(linesOf('remembered-line-words')).toEqual([`Remembered: ${WELSH}`]);
  expect(linesOf('step-line-words')).toEqual([]);
  expect(screen.queryByRole('button', { name: `Undo ${WELSH}` })).not.toBeNull();
});

test("a stopped save shows after the reply's end", async () => {
  const answers = await openChatThatSaves();
  api.readChat.mockResolvedValue(ok([rememberingReply(rememberStep('70', 'failed'))]));
  act(() => stream('30').onFinished({ status: 'stopped', saved: true }));
  await settle();
  expect(linesOf('remembered-line-words')).toEqual(['Saving a memory']);
  await answerWith(answers.shift(), ok([save('31')]));
  expect(linesOf('remembered-line-words')).toEqual([`Remembered: ${WELSH}`]);
  expect(linesOf('step-line-words')).toEqual([]);
});

test.each<[string, Answer<MemorySave[]>]>([
  ['the read has no save of it', ok([])],
  ['the read fails', noConnection],
])('a refused save keeps its step line: %s', async (_case, answer) => {
  const answers = await openChatThatSaves();
  act(() => stream('30').onToolCall(rememberStep('70', 'failed')));
  await answerWith(answers.shift(), answer);
  expect(linesOf('remembered-line-words')).toEqual([]);
  expect(linesOf('step-line-words')).toHaveLength(1);
  expect(screen.queryByRole('alert')).toBeNull();
});

test('an archived chat shows its saves, and a chat that is gone shows none', async () => {
  api.listChats.mockResolvedValue(ok([...chats, shelf]));
  api.readChat.mockResolvedValue(ok([rememberingReply(rememberStep('70', 'done'))]));
  api.readMemorySaves.mockResolvedValue(ok([save('31', { state: 'gone', canUndo: false })]));
  await openPage('/chats/4');
  expect(linesOf('remembered-line-words')).toEqual([`Deleted since: ${WELSH}`]);

  api.readChat.mockResolvedValue(missing);
  fireEvent(document, new Event('visibilitychange'));
  await settle();
  expect(document.querySelector('.messages-missing')?.textContent).toBe('This chat was deleted.');
  expect(linesOf('remembered-line-words')).toEqual([]);
});

test('saves that are read after the chat was left show in no other chat', async () => {
  const answers = await openChatThatSaves();
  act(() => stream('30').onToolCall(rememberStep('70', 'done')));
  const [readBeforeLeaving] = answers.splice(0);
  api.readChat.mockResolvedValue(ok([message('assistant', 'Hello.', { id: '40' })]));
  await goTo('/chats/2');
  const [readOfOther] = answers.splice(0);
  await answerWith(readOfOther, ok([]));
  // With the reply of the other chat, or it would have no place there in any case.
  await answerWith(readBeforeLeaving, ok([save('31', { replyId: '40', toolCallId: null })]));
  expect(shownMessages()).toEqual(['GengarHello.']);
  expect(linesOf('remembered-line-words')).toEqual([]);
});

test('a chat opened again shows what the read of this opening found', async () => {
  const answers = await openChatThatSaves();
  act(() => stream('30').onToolCall(rememberStep('70', 'done')));
  const [readBeforeLeaving] = answers.splice(0);
  await goTo('/chats/2');
  await answerWith(answers.shift(), ok([]));
  api.readChat.mockResolvedValue(ok([rememberingReply(rememberStep('70', 'done'))]));
  await goTo('/chats/1');
  const undone = save('31', { state: 'undone', canUndo: false });
  await answerWith(answers.shift(), ok([undone]));
  // It tells of the time before the undo.
  await answerWith(readBeforeLeaving, ok([save('31')]));
  expect(linesOf('remembered-line-words')).toEqual([`Undone: ${WELSH}`]);
});

test('a word that streams in, and a read that finds the same, draw no line again', async () => {
  const running = { ...rememberingReply(rememberStep('70', 'done')), status: 'running' as const };
  api.readChat.mockResolvedValue(ok([running]));
  api.readMemorySaves.mockImplementation(async () => ok([save('31')]));
  await openPage('/chats/1');
  expect(linesOf('remembered-line-words')).toEqual([`Remembered: ${WELSH}`]);
  drawnTexts.length = 0;

  for (const word of [' And', ' what', ' else?']) act(() => stream('30').onText(word));
  await settle();
  const readsBefore = api.readMemorySaves.mock.calls.length;
  fireEvent(document, new Event('visibilitychange'));
  await settle();
  expect(api.readMemorySaves.mock.calls.length).toBe(readsBefore + 1);
  expect(document.querySelector('article')?.textContent).toContain('And what else?');
  expect(drawnTexts.filter((text) => text === WELSH)).toEqual([]);
});

// Undo on the line of a save

const LAKE = 'Stays by the lake';
const HILLS = 'Stays in the hills';
const lake = save('31', { toolCallId: '70', text: LAKE });
const oldLake = { id: lake.memoryId, text: LAKE, wasPinned: false, isCurrent: false };
const hills = save('32', { toolCallId: '80', text: HILLS, replaced: [oldLake] });
const replacedLake = { state: 'replaced', replacedByText: HILLS, canUndo: false } as const;
const undoneHills = { state: 'undone', canUndo: false } as const;
/** What the server has before an undo of the newer save, and after it. */
const savesBefore = [save('31', { ...lake, ...replacedLake }), hills];
const savesAfter = [
  lake,
  save('32', { ...hills, ...undoneHills, replaced: [{ ...oldLake, isCurrent: true }] }),
];
const WORDS_BEFORE = [
  `Remembered: ${LAKE}Replaced since by: ${HILLS}`,
  `Remembered: ${HILLS}In place of: ${LAKE}`,
];
const WORDS_AFTER = [`Remembered: ${LAKE}`, `Undone: ${HILLS}Remembered again: ${LAKE}`];
const SAID_UNDONE = `Undone: ${HILLS}. Remembered again: ${LAKE}`;
const NOT_UNDONE = 'Not undone. Press Undo to try again.';
const NOT_KNOWN =
  'The server\u2019s answer did not come. The memory may already be undone. Press Undo to try again.';

function refused(status: number, sentence: string, body?: unknown): Answer<never> {
  return { ok: false, failure: { kind: 'refused', status, sentence, body } };
}

const NOT_LATEST = 'Not undone: this memory was saved again or replaced since.';
const notLatest = refused(409, NOT_LATEST, { error: NOT_LATEST, refused: 'not_latest' });
const alreadyUndone = refused(409, 'Already undone.', { refused: 'already_undone' });
const unknownSave = refused(404, 'Not undone: this memory or this save of it does not exist.');

function undoOf(text: string) {
  return screen.queryByRole('button', { name: new RegExp(`^Undo(ing)? ${text}`) });
}

function undoNotices() {
  const notices = document.querySelectorAll('.remembered-line-notice');
  return Array.from(notices, ({ textContent }) => textContent);
}

function serverHasSaves(saves: MemorySave[]) {
  api.readMemorySaves.mockImplementation(async () => ok(saves));
}

/** A chat with two saves, of which the second took the place of the first. */
async function openTwoSaves() {
  const steps = [rememberStep('70', 'done'), rememberStep('80', 'done')];
  api.readChat.mockImplementation(async (chatId) =>
    ok(chatId === '1' ? [rememberingReply(...steps)] : [message('assistant', 'Hello.')]),
  );
  serverHasSaves(savesBefore);
  const view = await openPage('/chats/1');
  expect(linesOf('remembered-line-words')).toEqual(WORDS_BEFORE);
  await waitForButton();
  return view;
}

/** Presses Undo of the second save. The test gives the answer. */
async function pressUndo() {
  const give = holdNext(api.undoMemorySave);
  const undo = undoOf(HILLS) as HTMLElement;
  undo.focus();
  await press(undo);
  return give;
}

test('Undo that is pressed waits for its answer and takes no second press', async () => {
  await openTwoSaves();
  await pressUndo();
  const undo = undoOf(HILLS) as HTMLElement;
  expect(undo.textContent).toBe('Undo');
  await wait(450);
  expect(undo.textContent).toBe('Undoing');
  await press(undo);
  // The ids alone, and no text.
  expect(api.undoMemorySave.mock.calls).toEqual([[hills.memoryId, '32']]);
  expect(linesOf('remembered-line-words')).toEqual(WORDS_BEFORE);
});

test('the other lines follow an undo, and only the memory of its save is drawn no more', async () => {
  const rows = [memoryRow('9'), memoryRow(hills.memoryId)];
  memoriesApi.readMemories.mockResolvedValue(allMemories(rows, TOO_MANY_FOR_PHONE_MAP));
  await openTwoSaves();
  await goTo('/memories');
  await goBack();
  await waitForButton();
  const answer = await pressUndo();
  const reads = holdSaves();
  await answer(ok(undefined));
  expect(reads).toHaveLength(1);
  expect(linesOf('remembered-line-words')).toEqual([WORDS_BEFORE[0], WORDS_AFTER[1]]);
  expect(undoOf(LAKE)).toBeNull();
  await answerWith(reads[0], ok(savesAfter));
  expect(linesOf('remembered-line-words')).toEqual(WORDS_AFTER);
  expect(undoOf(HILLS)).toBeNull();
  expect(undoNotices()).toEqual([]);

  // The Undo that came back takes no press at first.
  await press(undoOf(LAKE) as HTMLElement);
  await waitForButton();
  expect(api.undoMemorySave).toHaveBeenCalledTimes(1);
  await press(undoOf(LAKE) as HTMLElement);
  expect(api.undoMemorySave).toHaveBeenLastCalledWith(lake.memoryId, '31');
  holdMemoryReads();
  await goTo('/memories');
  expect(memoriesRegion().textContent).toContain('bed 9 ');
  expect(memoriesRegion().textContent).not.toContain(`bed ${hills.memoryId} `);
});

test('a line of another reply that changes its height holds back a press on Undo', async () => {
  const other = { ...rememberingReply(), id: '20' };
  api.readChat.mockResolvedValue(ok([other, rememberingReply()]));
  const above = save('31', { replyId: '20', toolCallId: null, text: LAKE, canUndo: false });
  const below = save('32', { ...hills, toolCallId: null });
  serverHasSaves([above, below]);
  await openPage('/chats/1');
  await waitForButton();
  serverHasSaves([{ ...above, state: 'gone' }, below]);
  const [lineAbove] = document.querySelectorAll('.remembered-line');
  if (lineAbove) lineAbove.getBoundingClientRect = () => new DOMRect(0, 0, 358, 68);
  await lookAtPage();
  expect(linesOf('remembered-line-words')[0]).toBe(`Deleted since: ${LAKE}`);
  await press(undoOf(HILLS) as HTMLElement);
  expect(api.undoMemorySave).not.toHaveBeenCalled();
  await waitForButton();
  await press(undoOf(HILLS) as HTMLElement);
  expect(api.undoMemorySave).toHaveBeenCalledTimes(1);
});

test('a list that has moved to its end holds back a press on Undo', async () => {
  await openTwoSaves();
  const list = document.querySelector('.message-list') as HTMLElement;
  Object.defineProperty(list, 'scrollHeight', { value: 1_000 });
  api.sendMessage.mockResolvedValue(ok('31'));
  await sendText('And the beds?');
  await press(undoOf(HILLS) as HTMLElement);
  expect(api.undoMemorySave).not.toHaveBeenCalled();
  await waitForButton();
  await press(undoOf(HILLS) as HTMLElement);
  expect(api.undoMemorySave).toHaveBeenCalledTimes(1);
});

test('a read from before the undo answers last', async () => {
  await openTwoSaves();
  const answer = await pressUndo();
  const reads = holdSaves();
  await lookAtPage();
  await answer(ok(undefined));
  const [before, after] = reads;
  await answerWith(after, ok(savesAfter));
  await answerWith(before, ok(savesBefore));
  expect(linesOf('remembered-line-words')).toEqual(WORDS_AFTER);
});

test('an undo is told once', async () => {
  await openTwoSaves();
  const heard = followStatusLine();
  const answer = await pressUndo();
  serverHasSaves(savesAfter);
  await answer(ok(undefined));
  await lookAtPage();
  await wait(150);
  expect(heard.map(([words]) => words)).toEqual([SAID_UNDONE]);
});

test('focus after Undo', async () => {
  await openTwoSaves();
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  const answer = await pressUndo();
  focus.mockClear();
  serverHasSaves(savesAfter);
  await answer(ok(undefined));
  await settle();
  expect(document.activeElement?.className).toBe('remembered-line-words');
  expect(document.activeElement?.textContent).toBe(WORDS_AFTER[1]);
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
});

test.each<[string, Answer<MemorySave[]>, string[]]>([
  ['answers', ok(savesAfter), WORDS_AFTER],
  ['fails', noConnection, [WORDS_BEFORE[0] as string, `Undone: ${HILLS}`]],
])('an undo that another tab made before says so once its read %s', async (_, read, words) => {
  await openTwoSaves();
  const heard = followStatusLine();
  const answer = await pressUndo();
  const reads = holdSaves();
  await answer(alreadyUndone);
  await wait(250);
  expect(undoOf(HILLS)?.textContent).toBe('Undoing');
  expect(linesOf('remembered-line-words')).toEqual(WORDS_BEFORE);
  await answerWith(reads[0], read);
  await wait(150);
  expect(heard.map(([said]) => said)).toEqual(['Already undone.']);
  expect(linesOf('remembered-line-words')).toEqual(words);
  expect(undoOf(HILLS)).toBeNull();
  expect(undoNotices()).toEqual([]);
});

test('a refused undo says why until the read after its own, and has no Undo', async () => {
  await openTwoSaves();
  const answer = await pressUndo();
  const reads = holdSaves();
  await answer(notLatest);
  expect(undoOf(HILLS)?.getAttribute('aria-disabled')).toBe('true');
  expect(undoNotices()).toEqual([]);
  expect(statusLine()).toBe('');

  // A failed read leaves the words as they are, and is none of the two.
  await answerWith(reads.shift(), noConnection);
  expect(undoOf(HILLS)).toBeNull();
  expect(undoNotices()).toEqual([NOT_LATEST]);
  expect(statusLine()).toBe(NOT_LATEST);
  expect(screen.queryByRole('alert')).toBeNull();
  await lookAtPage();
  const now = [savesBefore[0], save('32', { ...hills, state: 'gone', canUndo: false })];
  await answerWith(reads.shift(), ok(now as MemorySave[]));
  expect(linesOf('remembered-line-words')[1]).toBe(`Deleted since: ${HILLS}`);
  expect(undoNotices()).toEqual([NOT_LATEST]);
  await lookAtPage();
  await answerWith(reads.shift(), ok(now as MemorySave[]));
  expect(undoNotices()).toEqual([]);
  expect(linesOf('remembered-line-words')[1]).toBe(`Deleted since: ${HILLS}`);
});

test('a refused undo changes the line once, with its read', async () => {
  await openTwoSaves();
  const answer = await pressUndo();
  const reads = holdSaves();
  await answer(notLatest);
  const now = [savesBefore[0], save('32', { ...hills, state: 'gone', canUndo: false })];
  await answerWith(reads[0], ok(now as MemorySave[]));
  expect(linesOf('remembered-line-words')[1]).toBe(`Deleted since: ${HILLS}`);
  expect(undoNotices()).toEqual([NOT_LATEST]);
  expect(statusLine()).toBe(NOT_LATEST);
});

test('an undo of a memory that is gone', async () => {
  await openTwoSaves();
  const answer = await pressUndo();
  const reads = holdSaves();
  const chatReads = api.readChat.mock.calls.length;
  await answer(unknownSave);
  expect(linesOf('remembered-line-words')[1]).toBe(`Deleted since: ${HILLS}`);
  expect(statusLine()).toBe(`Deleted since: ${HILLS}`);
  expect(undoOf(HILLS)).toBeNull();
  await answerWith(reads[0], ok([lake, save('32', { ...hills, state: 'gone', canUndo: false })]));
  expect(undoNotices()).toEqual([]);
  expect(api.readChat).toHaveBeenCalledTimes(chatReads);
});

const lostAnswers: [string, Answer<never>][] = [
  ['no answer', noConnection],
  ['a 502', refused(502, 'The server answered 502')],
  ["a gateway's 404", refused(404, 'The server answered 404')],
];

test.each(lostAnswers)('%s to an undo that was done', async (_, lost) => {
  await openTwoSaves();
  const answer = await pressUndo();
  const reads = holdSaves();
  await answer(lost);
  await wait(250);
  expect(undoOf(HILLS)?.textContent).toBe('Undoing');
  expect(undoNotices()).toEqual([]);
  expect(reads).toHaveLength(1);
  await answerWith(reads[0], ok(savesAfter));
  expect(linesOf('remembered-line-words')).toEqual(WORDS_AFTER);
  expect(statusLine()).toBe(SAID_UNDONE);
  expect(undoNotices()).toEqual([]);
});

test.each(lostAnswers)('%s to an undo that was not done', async (_, lost) => {
  await openTwoSaves();
  const answer = await pressUndo();
  await answer(lost);
  await settle();
  expect(undoNotices()).toEqual([NOT_UNDONE]);
  expect(statusLine()).toBe(NOT_UNDONE);
  expect(undoOf(HILLS)?.textContent).toBe('Undo');
  expect(screen.queryByRole('alert')).toBeNull();
  // Only another press sends it again, and takes the notice away.
  await waitForButton();
  expect(api.undoMemorySave).toHaveBeenCalledTimes(1);
  await pressUndo();
  expect(api.undoMemorySave).toHaveBeenCalledTimes(2);
  expect(undoNotices()).toEqual([]);
});

test('an undo and the read after it both without an answer', async () => {
  await openTwoSaves();
  const answer = await pressUndo();
  const reads = holdSaves();
  await answer(noConnection);
  await answerWith(reads.shift(), noConnection);
  expect(undoNotices()).toEqual([NOT_KNOWN]);
  expect(statusLine()).toBe(NOT_KNOWN);
  expect(undoOf(HILLS)?.getAttribute('aria-disabled')).toBe('false');

  // The next look finds out.
  await lookAtPage();
  await answerWith(reads.shift(), ok(savesBefore));
  expect(undoNotices()).toEqual([NOT_UNDONE]);
  await lookAtPage();
  await answerWith(reads.shift(), ok(savesBefore));
  expect(undoNotices()).toEqual([]);
  await lookAtPage();
  await answerWith(reads.shift(), ok(savesAfter));
  expect(undoNotices()).toEqual([]);
  expect(linesOf('remembered-line-words')).toEqual(WORDS_AFTER);
  expect(api.undoMemorySave).toHaveBeenCalledTimes(1);
});

test('an undo after the login has ended gives Undo back and logs in again', async () => {
  await openTwoSaves();
  const answer = await pressUndo();
  await answer(loginEnded);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(undoOf(HILLS)?.getAttribute('aria-disabled')).toBe('false');
  expect(undoNotices()).toEqual([]);
  // Another tap of the same finger sends nothing.
  await press(undoOf(HILLS) as HTMLElement);
  expect(api.undoMemorySave).toHaveBeenCalledTimes(1);
});

test('an undo beside a running reply leaves its step waiting for its save', async () => {
  const answers = await openChatThatSaves();
  await lookAtPage();
  await answerWith(answers.shift(), ok([save('29', { toolCallId: null, text: HILLS })]));
  await waitForButton();
  const answer = await pressUndo();
  act(() => stream('30').onToolCall(rememberStep('70', 'done')));
  await settle();
  const [readOfStep] = answers.splice(0);
  await answer(ok(undefined));
  await answerWith(readOfStep, ok([save('31')]));
  expect(linesOf('remembered-line-words')).toEqual(['Saving a memory', `Undone: ${HILLS}`]);
  const undone = save('29', { toolCallId: null, text: HILLS, ...undoneHills });
  await answerWith(answers.shift(), ok([undone, save('31')]));
  expect(linesOf('remembered-line-words')).toEqual([`Remembered: ${WELSH}`, `Undone: ${HILLS}`]);
});

describe("an undo's answer after leaving", () => {
  test('for another chat is neither shown nor said there', async () => {
    await openTwoSaves();
    const answer = await pressUndo();
    await goTo('/chats/2');
    await settle();
    const readsBefore = api.readMemorySaves.mock.calls.length;
    await answer(notLatest);
    await settle();
    expect(statusLine()).toBe('');
    expect(undoNotices()).toEqual([]);
    expect(api.readMemorySaves).toHaveBeenCalledTimes(readsBefore);
    // Back there the page shows what is true, without the notice of a press long ago.
    serverHasSaves(savesAfter);
    await goTo('/chats/1');
    await settle();
    expect(linesOf('remembered-line-words')).toEqual(WORDS_AFTER);
    expect(undoNotices()).toEqual([]);
  });

  test('and coming back is shown and said, and Undo waits for it', async () => {
    await openTwoSaves();
    const answer = await pressUndo();
    await goTo('/chats/2');
    await settle();
    await goTo('/chats/1');
    await settle();
    expect(undoOf(HILLS)?.getAttribute('aria-disabled')).toBe('true');
    await waitForButton();
    await press(undoOf(HILLS) as HTMLElement);
    expect(api.undoMemorySave).toHaveBeenCalledTimes(1);
    serverHasSaves(savesAfter);
    await answer(ok(undefined));
    await settle();
    expect(linesOf('remembered-line-words')).toEqual(WORDS_AFTER);
    expect(statusLine()).toBe(SAID_UNDONE);
  });

  test('during the opening keeps the lines whole until its own read answers', async () => {
    await openTwoSaves();
    const answer = await pressUndo();
    await goTo('/chats/2');
    await settle();
    const reads = holdSaves();
    await goTo('/chats/1');
    await settle();
    await answer(ok(undefined));
    const [ofOpening, afterUndo] = reads;
    await answerWith(ofOpening, ok(savesBefore));
    expect(linesOf('step-line-words')).toEqual([]);
    await answerWith(afterUndo, ok(savesAfter));
    expect(linesOf('remembered-line-words')).toEqual(WORDS_AFTER);
  });

  test('by a reload shows what the server has', async () => {
    const view = await openTwoSaves();
    const answer = await pressUndo();
    view.unmount();
    serverHasSaves(savesAfter);
    await openPage('/chats/1');
    await answer(ok(undefined));
    expect(linesOf('remembered-line-words')).toEqual(WORDS_AFTER);
    expect(statusLine()).toBe('');
  });

  test('while the tab is hidden shows, and the look after it finds out what was lost', async () => {
    await openTwoSaves();
    const answer = await pressUndo();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    api.readMemorySaves.mockImplementation(async () => noConnection);
    await answer(noConnection);
    await settle();
    expect(undoNotices()).toEqual([NOT_KNOWN]);
    visibility.mockRestore();
    serverHasSaves(savesAfter);
    fireEvent(document, new Event('visibilitychange'));
    await settle();
    expect(linesOf('remembered-line-words')).toEqual(WORDS_AFTER);
    expect(undoNotices()).toEqual([]);
  });

  test('from a chat that was deleted elsewhere shows that it is gone', async () => {
    await openTwoSaves();
    const answer = await pressUndo();
    api.readChat.mockResolvedValue(missing);
    api.readMemorySaves.mockResolvedValue(missing);
    await answer(unknownSave);
    await settle();
    expect(goneSentence()).not.toBeNull();
    expect(statusLine()).toBe(DELETED);
    expect(linesOf('remembered-line-words')).toEqual([]);
  });

  test('from a chat known to be deleted says nothing more', async () => {
    await openTwoSaves();
    const answer = await pressUndo();
    api.readChat.mockResolvedValue(missing);
    fireEvent(document, new Event('visibilitychange'));
    await settle();
    expect(goneSentence()).not.toBeNull();
    const readsBefore = api.readMemorySaves.mock.calls.length;
    await answer(unknownSave);
    await settle();
    expect(statusLine()).toBe(DELETED);
    expect(api.readMemorySaves).toHaveBeenCalledTimes(readsBefore);
  });
});

// A suggested pin on the line of a save

const suggestedHills = save('32', { ...hills, isPinSuggested: true });
const OFFER = 'Gengar suggests a pin, so that this never fades.Do not pinPin';
const NO_MEMORY = 'Not changed: this memory does not exist or was replaced.';
const unknownMemory = refused(404, NO_MEMORY);

function pinned(changes: Partial<MemorySave> = {}) {
  return [savesBefore[0] as MemorySave, save('32', { ...hills, isPinned: true, ...changes })];
}

function pinPart() {
  return document.querySelector('.remembered-line-offer, .remembered-line-answer')?.textContent;
}

function pinButton(word: string) {
  return screen.getByRole('button', { name: `${word} ${HILLS}` });
}

/** The chat of `openTwoSaves`, with a pin suggested for the newer memory. */
async function openSuggestedPin() {
  const view = await openTwoSaves();
  serverHasSaves([savesBefore[0] as MemorySave, suggestedHills]);
  await lookAtPage();
  expect(pinPart()).toBe(OFFER);
  await waitForButton();
  return view;
}

/** Presses a button of the pin. The test gives the answer, and what the server has then. */
async function pressPin(word: string) {
  const give = holdNext(api.setMemoryPinned);
  const button = pinButton(word);
  button.focus();
  await press(button);
  return async (given: Answer<undefined>, saves?: MemorySave[]) => {
    if (saves) serverHasSaves(saves);
    await give(given);
    await settle();
  };
}

async function openAndPress(word: string) {
  await openSuggestedPin();
  return pressPin(word);
}

test('focus on the pin: it waits for its answer, and then takes the other one', async () => {
  const answer = await openAndPress('Pin');
  await wait(450);
  expect(pinButton('Saving').textContent).toBe('Saving');
  await press(pinButton('Do not pin'));
  await press(undoOf(HILLS) as HTMLElement);
  expect(api.undoMemorySave).not.toHaveBeenCalled();
  await answer(ok(undefined), pinned());
  expect(pinPart()).toBe('Pinned.Remove pin');
  expect(statusLine()).toBe('Pinned');
  expect(document.activeElement).toBe(pinButton('Remove pin from'));
  // The next look leaves the button there.
  await lookAtPage();
  await waitForButton();
  const answerRemoved = await pressPin('Remove pin from');
  await answerRemoved(ok(undefined), pinned({ isPinned: false }));
  expect(pinPart()).toBe('Not pinned.Pin');
  expect(statusLine()).toBe('Not pinned');
  expect(document.activeElement).toBe(pinButton('Pin'));
  // The ids alone, and no text.
  expect(api.setMemoryPinned.mock.calls).toEqual([
    [hills.memoryId, true],
    [hills.memoryId, false],
  ]);
});

test('Do not pin is answered with Not pinned, until the chat is left', async () => {
  const answer = await openAndPress('Do not pin');
  await answer(ok(undefined), pinned({ isPinned: false }));
  expect(pinPart()).toBe('Not pinned.Pin');
  await goTo('/chats/2');
  await settle();
  await goTo('/chats/1');
  await settle();
  expect(pinPart()).toBeUndefined();
  expect(linesOf('remembered-line-words')).toEqual(WORDS_BEFORE);
  // A pin that another tab gives it says so, without a button.
  serverHasSaves(pinned());
  await lookAtPage();
  expect(pinPart()).toBeUndefined();
  expect(linesOf('remembered-line-words')[1]).toBe(`${WORDS_BEFORE[1]}Pinned.`);
});

test.each<[string, Partial<MemorySave>, string, string]>([
  ['deleted', { state: 'gone' }, `Deleted since: ${HILLS}`, `Deleted since: ${HILLS}`],
  [
    'replaced',
    { state: 'replaced', replacedByText: LAKE },
    `Remembered: ${HILLS}Replaced since by: ${LAKE}`,
    `Replaced since by: ${LAKE}`,
  ],
])(
  'a pin of a memory that was %s takes the words that are true now',
  async (_, now, line, said) => {
    const answer = await openAndPress('Pin');
    await answer(unknownMemory, pinned({ isPinned: false, canUndo: false, ...now }));
    expect(linesOf('remembered-line-words')[1]).toBe(line);
    expect(pinPart()).toBeUndefined();
    expect(undoNotices()).toEqual([]);
    expect(statusLine()).toBe(said);
    expect(document.activeElement?.className).toBe('remembered-line-words');
  },
);

test('a refused pin whose read fails says why, and has no button', async () => {
  const answer = await openAndPress('Pin');
  api.readMemorySaves.mockImplementation(async () => noConnection);
  await answer(unknownMemory);
  expect(pinPart()).toBeUndefined();
  expect(undoNotices()).toEqual([NO_MEMORY]);
  expect(statusLine()).toBe(NO_MEMORY);
  serverHasSaves(pinned({ state: 'gone', canUndo: false, isPinned: false }));
  await lookAtPage();
  expect(undoNotices()).toEqual([]);
  expect(linesOf('remembered-line-words')[1]).toBe(`Deleted since: ${HILLS}`);
});

test.each(lostAnswers)('%s to a pin that was stored', async (_, lost) => {
  const answer = await openAndPress('Pin');
  const reads = holdSaves();
  await answer(lost);
  expect(pinButton('Pin').getAttribute('aria-disabled')).toBe('true');
  expect(reads).toHaveLength(1);
  await answerWith(reads[0], ok(pinned()));
  expect(pinPart()).toBe('Pinned.Remove pin');
  expect(statusLine()).toBe('Pinned');
  expect(undoNotices()).toEqual([]);
});

test.each(['Pin', 'Do not pin'])(
  'no answer to %s, which was not stored, brings the buttons back',
  async (word) => {
    const answer = await openAndPress(word);
    await answer(noConnection);
    const notice = `Not saved. Press ${word} to try again.`;
    expect(pinPart()).toBe(OFFER);
    expect(undoNotices()).toEqual([notice]);
    expect(statusLine()).toBe(notice);
    expect(document.activeElement).toBe(pinButton(word));
    expect(api.setMemoryPinned).toHaveBeenCalledTimes(1);
    await lookAtPage();
    expect(undoNotices()).toEqual([]);
  },
);

test('no answer to Remove pin, and none to the read after it', async () => {
  const answerPin = await openAndPress('Pin');
  await answerPin(ok(undefined), pinned());
  await waitForButton();
  const answer = await pressPin('Remove pin from');
  api.readMemorySaves.mockImplementation(async () => noConnection);
  await answer(noConnection);
  const notKnown = 'The server\u2019s answer did not come. Press Remove pin to try again.';
  expect(pinPart()).toBe('Pinned.Remove pin');
  expect(undoNotices()).toEqual([notKnown]);
  expect(statusLine()).toBe(notKnown);
  // The next look finds out.
  serverHasSaves(pinned());
  await lookAtPage();
  expect(undoNotices()).toEqual(['Not saved. Press Remove pin to try again.']);
  serverHasSaves(pinned({ isPinned: false }));
  await lookAtPage();
  expect(undoNotices()).toEqual([]);
  expect(pinPart()).toBe('Not pinned.Pin');
});

test('a pin after the login has ended gives the buttons back and logs in again', async () => {
  const answer = await openAndPress('Pin');
  await answer(loginEnded);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(pinPart()).toBe(OFFER);
  expect(pinButton('Pin').getAttribute('aria-disabled')).toBe('false');
  expect(undoNotices()).toEqual([]);
});

test('a press on a pin takes the notice of an ended login away', async () => {
  await openSuggestedPin();
  sessionStorage.setItem('gengar.loginReload', 'yes');
  api.listChats.mockResolvedValue(loginEnded);
  await lookAtPage();
  expect(loginNotice()).not.toBeNull();
  await waitForButton();
  await pressPin('Pin');
  expect(loginNotice()).toBeNull();
});

test('an undo takes the offer of a pin away', async () => {
  await openSuggestedPin();
  const answer = await pressUndo();
  serverHasSaves(savesAfter);
  await answer(ok(undefined));
  await settle();
  expect(pinPart()).toBeUndefined();
  expect(linesOf('remembered-line-words')).toEqual(WORDS_AFTER);
});

describe("a pin's answer after leaving", () => {
  test.each<[string, Answer<undefined>]>([
    ['done', ok(undefined)],
    ['refused', unknownMemory],
    ['lost', noConnection],
  ])(
    'for another chat with the same memory is neither shown nor said there: %s',
    async (_, given) => {
      const answer = await openAndPress('Pin');
      const here = save('41', { ...suggestedHills, id: '41', replyId: '50', toolCallId: null });
      api.readChat.mockResolvedValue(ok([{ ...rememberingReply(), id: '50' }]));
      serverHasSaves([here]);
      await goTo('/chats/2');
      await settle();
      expect(pinPart()).toBe(OFFER);
      const readsBefore = api.readMemorySaves.mock.calls.length;
      await answer(given);
      expect(statusLine()).toBe('');
      expect(pinPart()).toBe(OFFER);
      expect(undoNotices()).toEqual([]);
      expect(api.readMemorySaves).toHaveBeenCalledTimes(readsBefore);
    },
  );

  test('and coming back is shown and said, and the buttons wait for it', async () => {
    const answer = await openAndPress('Pin');
    await goTo('/chats/2');
    await settle();
    await goTo('/chats/1');
    await settle();
    expect(pinPart()).toBe(OFFER);
    await waitForButton();
    await press(pinButton('Do not pin'));
    expect(api.setMemoryPinned).toHaveBeenCalledTimes(1);
    await answer(ok(undefined), pinned());
    expect(pinPart()).toBe('Pinned.Remove pin');
    expect(statusLine()).toBe('Pinned');
  });

  test('after its answer the pin keeps its word, without the button', async () => {
    const answer = await openAndPress('Pin');
    await goTo('/chats/2');
    await answer(ok(undefined));
    expect(statusLine()).toBe('');
    serverHasSaves(pinned());
    await goTo('/chats/1');
    await settle();
    expect(pinPart()).toBeUndefined();
    expect(linesOf('remembered-line-words')[1]).toBe(`${WORDS_BEFORE[1]}Pinned.`);
    expect(statusLine()).toBe('');
  });

  test('by a reload shows what the server has', async () => {
    const view = await openSuggestedPin();
    const answer = await pressPin('Pin');
    view.unmount();
    serverHasSaves(pinned());
    await openPage('/chats/1');
    await answer(ok(undefined));
    expect(linesOf('remembered-line-words')[1]).toBe(`${WORDS_BEFORE[1]}Pinned.`);
    expect(statusLine()).toBe('');
  });

  test('from a chat that was deleted elsewhere shows that it is gone', async () => {
    const answer = await openAndPress('Pin');
    api.readChat.mockResolvedValue(missing);
    api.readMemorySaves.mockResolvedValue(missing);
    await answer(unknownMemory);
    expect(goneSentence()).not.toBeNull();
    expect(statusLine()).toBe(DELETED);
  });
});

// Saves told to a screen reader

/** The page has read that no save is there yet. The next read of the chat shows the reply ended. */
async function openBeforeItSaves() {
  const answers = await openChatThatSaves();
  await lookAtPage();
  await answerWith(answers.shift(), ok([]));
  api.readChat.mockResolvedValue(ok([rememberingReply(rememberStep('70', 'done'))]));
  return answers;
}

/** A reply that runs has saved these in its step, and the page has read them. */
async function saveWhileReplying(...saves: MemorySave[]) {
  const answers = await openBeforeItSaves();
  act(() => stream('30').onToolCall(rememberStep('70', 'done')));
  await settle();
  serverHasSaves(saves);
  await answerWith(answers.shift(), ok(saves));
}

async function finishSavingReply() {
  act(() => stream('30').onFinished({ status: 'done', saved: true }));
  await settle();
}

const COMMAND_WAITS = 'A command waits for your decision';

function replyThatSavedAndWaits() {
  const command = { ...waitingCommand, explanation: 'Deletes old.txt.' };
  return { ...rememberingReply(rememberStep('70', 'done')), commands: [command] };
}

const oldTea = { id: '9', text: 'Drinks tea', wasPinned: true, isCurrent: false };

test.each<[string, MemorySave[], string]>([
  ['one', [save('31')], `Remembered: ${WELSH}. Reply finished`],
  [
    'one in place of a pinned memory, with a suggested pin',
    [save('31', { replaced: [oldTea], isPinSuggested: true })],
    `Remembered: ${WELSH}. In place of a pinned memory. A pin is suggested. Reply finished`,
  ],
  [
    'several, and only the current ones count',
    ['31', '32', '33'].map((id) => save(id)).concat(save('34', undoneHills)),
    'Remembered 3 memories. Reply finished',
  ],
  ['a repeat that replaced nothing', [save('31', { isRepeat: true })], 'Reply finished'],
])("saves are told with the reply's end: %s", async (_, saves, words) => {
  await saveWhileReplying(...saves);
  expect(statusLine()).toBe('Replying');
  const heard = followStatusLine();
  await finishSavingReply();
  await lookAtPage();
  expect(heard.map(([said]) => said)).toEqual([words]);
});

test('a save undone before the end is not told', async () => {
  await saveWhileReplying(save('31', { text: HILLS }));
  await waitForButton();
  const answer = await pressUndo();
  serverHasSaves([save('31', { text: HILLS, ...undoneHills })]);
  await answer(ok(undefined));
  await settle();
  const heard = followStatusLine();
  await finishSavingReply();
  // Nor is it told later, when it is current again.
  serverHasSaves([save('31', { text: HILLS })]);
  await lookAtPage();
  expect(heard.map(([said]) => said)).toEqual(['Reply finished']);
});

test('a save known only after the end is told alone', async () => {
  const answers = await openBeforeItSaves();
  const heard = followStatusLine();
  await finishSavingReply();
  await answerWith(answers.at(-1), ok([save('31')]));
  await lookAtPage();
  await answerWith(answers.at(-1), ok([save('31')]));
  expect(heard.map(([said]) => said)).toEqual(['Reply finished', `Remembered: ${WELSH}`]);
});

test('the lines of a first read and what another tab saved are not told', async () => {
  const before = save('29', { toolCallId: null, text: LAKE });
  const running = { ...rememberingReply(), status: 'running' as const };
  api.readChat.mockResolvedValue(ok([running]));
  serverHasSaves([before]);
  await openPage('/chats/1');
  api.readChat.mockResolvedValue(ok([rememberingReply()]));
  const heard = followStatusLine();
  await finishSavingReply();
  // Another tab had a reply of its own, which this one never saw run.
  const elsewhere = { ...rememberingReply(), id: '40' };
  api.readChat.mockResolvedValue(ok([rememberingReply(), elsewhere]));
  serverHasSaves([before, save('41', { replyId: '40', toolCallId: null })]);
  fireEvent(document, new Event('visibilitychange'));
  await settle();
  expect(linesOf('remembered-line-words')).toHaveLength(2);
  expect(heard.map(([said]) => said)).toEqual(['Reply finished']);
});

const endedReply = rememberingReply(rememberStep('70', 'done'));

test.each([
  ['the end', endedReply, 'Reply finished', false],
  ['the end, whose read answers later', endedReply, 'Reply finished', true],
  ['a command that waits', replyThatSavedAndWaits(), COMMAND_WAITS, false],
  ['a command that is read later', replyThatSavedAndWaits(), COMMAND_WAITS, true],
])(
  'what was saved waits until the drawer has closed, before %s',
  async (_, reply, words, isLate) => {
    await saveWhileReplying(save('31'));
    await openDrawer();
    const answerChat = holdNext(api.readChat);
    await finishSavingReply();
    if (!isLate) await answerChat(ok([reply]));
    expect(statusLine()).toBe(isLate ? 'Reply finished' : words);
    const heard = followStatusLine();
    await press(screen.getByRole('dialog', { name: 'Chat list' }));
    if (isLate) await answerChat(ok([reply]));
    expect(heard).toEqual([[`Remembered: ${WELSH}. ${words}`, false]]);
  },
);

test.each([
  ['before', true],
  ['after', false],
])('a late save is told with a new command that waits, read just %s it', async (_, isFirst) => {
  const answers = await openBeforeItSaves();
  const answerChat = holdNext(api.readChat);
  await finishSavingReply();
  const heard = followStatusLine();
  await act(async () => {
    const steps = [
      () => answers.at(-1)?.(ok([save('31')])),
      () => void answerChat(ok([replyThatSavedAndWaits()])),
    ];
    for (const step of isFirst ? steps : steps.reverse()) step();
  });
  await settle();
  const words = heard.map(([said]) => said).filter((said) => said.includes('Remembered'));
  expect(words).toEqual([`Remembered: ${WELSH}. ${COMMAND_WAITS}`]);
  expect(statusLine()).toBe(words[0]);
});

test('a late save waits for a read of the chat, also for one that fails', async () => {
  const answers = await openBeforeItSaves();
  const answerChat = holdNext(api.readChat);
  await finishSavingReply();
  await answerWith(answers.at(-1), ok([save('31')]));
  expect(statusLine()).toBe('Reply finished');
  await answerChat(noConnection);
  expect(statusLine()).toBe(`Remembered: ${WELSH}`);
});

test('a late save waits behind the drawer, and for no read that a message cuts off', async () => {
  const answers = await openBeforeItSaves();
  await openDrawer();
  await finishSavingReply();
  await answerWith(answers.at(-1), ok([save('31')]));
  expect(statusLine()).toBe('Reply finished');
  await press(screen.getByRole('dialog', { name: 'Chat list' }));
  expect(statusLine()).toBe(`Remembered: ${WELSH}. Reply finished`);
  api.readChat.mockReturnValue(new Promise(() => {}));
  fireEvent(document, new Event('visibilitychange'));
  await waitForButton();
  holdNext(api.sendMessage);
  await sendText('And now?');
  await answerWith(answers.at(-1), ok([save('31'), save('32', { text: HILLS })]));
  expect(statusLine()).toBe(`Remembered: ${HILLS}`);
});

test('a step that the end cut off is told, though the first read of the saves failed', async () => {
  api.readMemorySaves.mockImplementation(async () => noConnection);
  const step = rememberStep('70', 'running');
  api.readChat.mockResolvedValue(ok([{ ...rememberingReply(step), status: 'running' as const }]));
  await openPage('/chats/1');
  api.readChat.mockResolvedValue(ok([rememberingReply(rememberStep('70', 'interrupted'))]));
  serverHasSaves([save('31')]);
  await finishSavingReply();
  expect(statusLine()).toBe(`Remembered: ${WELSH}`);
});

test('an offer that was answered before the end is not told', async () => {
  await saveWhileReplying(save('31', { text: HILLS, isPinSuggested: true }));
  await waitForButton();
  const answer = await pressPin('Do not pin');
  await answer(ok(undefined), [save('31', { text: HILLS })]);
  await finishSavingReply();
  expect(statusLine()).toBe(`Remembered: ${HILLS}. Reply finished`);
});

test('what was saved behind the drawer is not told in the chat that is opened from it', async () => {
  await saveWhileReplying(save('31'));
  const drawer = await openDrawer();
  await finishSavingReply();
  api.readChat.mockResolvedValue(ok([message('assistant', 'Hello.')]));
  const heard = followStatusLine();
  await press(drawer.getByRole('link', { name: /Build a kite/ }));
  await settle();
  expect(drawerIsOpen()).toBe(false);
  expect(heard.filter(([said]) => said.includes('Remembered'))).toEqual([]);
});

test('an end that only a read shows is told with its saves, before a command that waits', async () => {
  await saveWhileReplying(save('31'));
  const waiting = replyThatSavedAndWaits();
  api.readChat.mockResolvedValue(ok([waiting]));
  act(() => stream('30').onConnection(false));
  await settle();
  expect(statusLine()).toBe(
    `Remembered: ${WELSH}. Reply finished. A command waits for your decision`,
  );
  // The next command that waits is told without them.
  const second = { ...waitingCommand, id: '6', explanation: 'Deletes new.txt.' };
  api.readChat.mockResolvedValue(ok([{ ...waiting, commands: [...waiting.commands, second] }]));
  fireEvent(document, new Event('visibilitychange'));
  await settle();
  expect(statusLine()).toBe('2 commands wait for your decision');
});

// The memories, at their addresses

// With as many of them, /memories shows the list on a phone, also after some are deleted.
const TOO_MANY_FOR_PHONE_MAP = 60;

function backToChat() {
  return screen.getByRole('button', { name: 'Back to chat' });
}

/** What scrolls under the bar. */
function memoriesRegion() {
  return screen.getByRole('group', { name: /^Memor(y|ies)$/ });
}

test('the memories stand in the place of the chat, and no row is marked as open', async () => {
  await openPage('/chats/1');
  expect(column().getByRole('link', { current: 'page' }).textContent).toContain('Repot the fern');
  await goTo('/memories');
  expect(title()).toBe('Memories');
  expect(document.title).toBe('Memories – Gengar');
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
  expect(screen.queryByRole('group', { name: 'Messages' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Menu for this chat' })).toBeNull();
  const current = column().getAllByRole('link', { current: 'page' });
  expect(current.map(({ textContent }) => textContent)).toEqual(['Memories']);
});

test('loading a memories address puts the focus on what scrolls, also on a desktop', async () => {
  isDesktop = true;
  localStorage.setItem('gengar.lastChat', '1');
  await openPage('/memories/7');
  expect(document.location.pathname).toBe('/memories/7');
  expect(document.title).toBe('Memory – Gengar');
  expect(document.activeElement).toBe(memoriesRegion());
});

test('Back to chat opens the chat behind and gives the focus to its messages', async () => {
  localStorage.setItem('gengar.lastChat', '1');
  await openPage('/memories');
  await press(backToChat());
  expect(document.location.pathname).toBe('/chats/1');
  expect(title()).toBe('Repot the fern');
  expect(shownMessages()).toEqual(['YouQuestion 1', 'GengarAnswer 1']);
  expect(document.activeElement).toBe(messageList());
});

test('Back to chat without a chat before opens the new chat', async () => {
  await openPage('/memories/map');
  await press(backToChat());
  expect(document.location.pathname).toBe('/');
  expect(title()).toBe('New chat');
  expect(document.activeElement).toBe(messageList());
});

test('a chat opened from the drawer takes the place of the memories', async () => {
  localStorage.setItem('gengar.lastChat', '1');
  await openPage('/memories');
  let drawer = await openDrawer();
  await press(drawer.getByRole('link', { name: /Repot the fern/ }));
  expect(document.location.pathname).toBe('/chats/1');
  expect(title()).toBe('Repot the fern');

  await goTo('/memories');
  drawer = await openDrawer();
  fireEvent.click(drawer.getByRole('button', { name: 'New chat' }));
  expect(document.activeElement).toBe(field());
  await settle();
  expect(title()).toBe('New chat');
});

test.each([
  ['Back to chat', () => press(backToChat())],
  ["the browser's Back", () => goTo('/chats/1')],
])('a draft survives a visit to the memories, left by %s', async (_, goBack) => {
  await openPage('/chats/1');
  const readsBefore = api.readChat.mock.calls.length;
  fireEvent.change(field(), { target: { value: 'And in win' } });
  await goTo('/memories');
  await goBack();
  expect(field().value).toBe('And in win');
  expect(shownMessages()).toEqual(['YouQuestion 1', 'GengarAnswer 1']);
  // The chat was open all the time, so nothing of it is read anew.
  expect(api.readChat).toHaveBeenCalledTimes(readsBefore);
});

test('a draft survives a reload at the memories', async () => {
  const before = await openPage('/chats/1');
  fireEvent.change(field(), { target: { value: 'And in win' } });
  await goTo('/memories');
  before.unmount();
  await openPage('/memories');
  await press(backToChat());
  expect(title()).toBe('Repot the fern');
  expect(field().value).toBe('And in win');
});

test('a reply runs on behind the memories', async () => {
  await openPage('/chats/1');
  await sendText('And in winter?');
  act(() => stream('30').onText('Keep it '));
  await goTo('/memories');
  act(() => stream('30').onText('dry.'));
  await press(backToChat());
  expect(shownMessages().at(-1)).toContain('Keep it dry.');
  expect(screen.getByRole('button', { name: 'Stop' })).toBeDefined();
  // What came in before is there, and does not arrive a second time.
  expect(document.querySelector('.messages-message[data-arrived]')).toBeNull();
});

test('an answer that comes behind the memories is said once, on return', async () => {
  await openPage('/chats/1');
  await sendText('And in winter?');
  expect(statusLine()).toBe('Replying');
  await goTo('/memories');
  expect(statusLine()).toBe('');
  const heard = followStatusLine();
  act(() => stream('30').onText('Keep it dry.'));
  act(() => stream('30').onFinished({ status: 'done', saved: true }));
  await settle();
  expect(heard).toEqual([]);

  await press(backToChat());
  expect(heard.map(([said]) => said)).toEqual(['Reply finished']);
  await goTo('/memories');
  await press(backToChat());
  expect(heard.map(([said]) => said)).toEqual(['Reply finished', '']);
});

test('an answer that comes behind the memories is said together with what it saved', async () => {
  await saveWhileReplying(save('31'));
  await goTo('/memories');
  await finishSavingReply();
  const heard = followStatusLine();
  await press(backToChat());
  expect(heard.map(([said]) => said)).toEqual([`Remembered: ${WELSH}. Reply finished`]);
});

test('a reply that runs all the time is not said again on return', async () => {
  await openPage('/chats/1');
  await sendText('And in winter?');
  await goTo('/memories');
  const heard = followStatusLine();
  await press(backToChat());
  expect(heard).toEqual([]);
});

test('an undo that ends behind the memories is said on return', async () => {
  await openTwoSaves();
  const answer = await pressUndo();
  await goTo('/memories');
  const heard = followStatusLine();
  serverHasSaves([save('31', { text: LAKE }), save('32', { text: HILLS, ...undoneHills })]);
  await answer(ok(undefined));
  await settle();
  expect(heard).toEqual([]);
  await press(backToChat());
  expect(heard).toHaveLength(1);
  expect(statusLine()).toContain(`Undone: ${HILLS}`);
});

test('a chat made behind the memories is the one that Back to chat opens', async () => {
  const accept = holdNext(api.sendMessage);
  await openPage();
  await sendText('Plan a picnic');
  await goTo('/memories');
  await accept(ok('30'));
  await settle();
  expect(document.location.pathname).toBe('/memories');
  expect(title()).toBe('Memories');
  await press(backToChat());
  expect(document.location.pathname).toBe('/chats/3');
  expect(shownMessages()).toEqual(['YouPlan a picnic', 'GengarWorking']);
});

test('a chat deleted elsewhere behind the memories is told on return', async () => {
  await openPage('/chats/1');
  await goTo('/memories');
  const heard = followStatusLine();
  serverWithout('1');
  await lookAtPage();
  expect(title()).toBe('Memories');
  expect(heard).toEqual([]);
  await press(backToChat());
  expect(goneSentence()).not.toBeNull();
  expect(heard.map(([said]) => said)).toEqual([DELETED]);
});

test('a chat deleted from the list behind the memories leaves the page where it is, and no memory is drawn from before it', async () => {
  isDesktop = true;
  memoriesApi.readMemories.mockResolvedValue(allMemories([memoryRow('9')]));
  await openPage('/chats/1');
  await goTo('/memories');
  holdMemoryReads();
  await deleteFromRow(column(), 'Repot the fern', '1');
  expect(document.location.pathname).toBe('/memories');
  expect(title()).toBe('Memories');
  await waitForButton();
  await press(backToChat());
  expect(document.location.pathname).toBe('/');
  expect(title()).toBe('New chat');
  await goTo('/memories/list');
  expect(memoriesRegion().textContent).not.toContain('bed 9');
});

test('a chat deleted beside the list of memories has it read anew', async () => {
  isDesktop = true;
  const before = allMemories([memoryRow('9'), memoryRow('8')]);
  memoriesApi.readMemories.mockResolvedValue(before);
  await openPage('/memories/list');
  const giveOlder = holdNext(memoriesApi.readMemories);
  await lookAtPage();
  memoriesApi.readMemories.mockResolvedValue(allMemories([memoryRow('8')]));
  await deleteFromRow(column(), 'Repot the fern', '1');
  await giveOlder(before);
  expect(memoryLink(/bed 8/)).toBeDefined();
  expect(memoriesRegion().textContent).not.toContain('bed 9');
});

test.each([
  ['memories', '/memories'],
  ['reminders', '/reminders'],
  ['words of a run', '/loops/3/7'],
])('a sheet of the message box closes as the %s open, and stays closed', async (_, address) => {
  holdClock();
  await openPage('/chats/1');
  await openModelSheet();
  expect(modelSheet()).not.toBeNull();
  await goTo(address);
  expect(document.querySelector('dialog[open]')).toBeNull();
  await goTo('/chats/1');
  expect(document.querySelector('dialog[open]')).toBeNull();
});

test('an archive that ends behind the memories is not said there', async () => {
  const answer = holdArchive();
  await openPage('/chats/1');
  await archiveFromBar();
  await goTo('/memories');
  const heard = followStatusLine();
  await answer(ok(undefined));
  await settle();
  expect(heard).toEqual([]);
  await press(backToChat());
  expect(ledgeNotice()).toContain('Archived. A new message puts this chat back in the list.');
});

const waysBackToChat: [string, 'phone' | 'desktop', () => Promise<unknown>][] = [
  ['Back to chat', 'phone', () => press(backToChat())],
  ["the browser's Back", 'phone', () => goTo('/chats/1')],
  ["the browser's Back", 'desktop', () => goTo('/chats/1')],
  [
    "the chat's row",
    'desktop',
    () => press(column().getByRole('link', { name: /Repot the fern/ })),
  ],
  [
    "the chat's row",
    'phone',
    async () => press((await openDrawer()).getByRole('link', { name: /Repot the fern/ })),
  ],
];

/** Sends in chat 1 and goes to the memories, where the server refuses the login. */
async function endLoginBehindMemories() {
  sessionStorage.setItem('gengar.loginReload', 'yes');
  const answer = holdNext(api.sendMessage);
  await openPage('/chats/1');
  await sendText('And in winter?');
  await goTo('/memories');
  await answer(loginEnded);
  api.listChats.mockResolvedValue(loginEnded);
}

test.each(waysBackToChat)(
  'a login that ended behind the memories is told in the chat on return: %s, %s',
  async (_, width, goBack) => {
    isDesktop = width === 'desktop';
    await endLoginBehindMemories();
    await goBack();
    expect(title()).toBe('Repot the fern');
    expect(loginNotice()).not.toBeNull();
    expect(field().value).toBe('And in winter?');
  },
);

test('a login that ended behind the memories is told in the new chat too', async () => {
  await endLoginBehindMemories();
  await press(column().getByRole('button', { name: 'New chat' }));
  expect(title()).toBe('New chat');
  expect(loginNotice()).not.toBeNull();
});

/** Presses Archive in the bar of chat 1 and goes to the memories, where the archive fails. */
async function failArchiveBehindMemories() {
  const answer = holdArchive();
  await openPage('/chats/1');
  await archiveFromBar();
  await goTo('/memories');
  await answer(noConnection);
  await settle();
}

const NOT_ARCHIVED = 'Not archived: no connection to the server.Try again';

test.each(waysBackToChat)(
  'an archive that failed behind the memories is told in the chat on return: %s, %s',
  async (_, width, goBack) => {
    isDesktop = width === 'desktop';
    await failArchiveBehindMemories();
    await goBack();
    expect(title()).toBe('Repot the fern');
    expect(ledgeNotice()).toBe(NOT_ARCHIVED);
  },
);

test.each<[string, 'phone' | 'desktop', () => Promise<unknown>]>([
  [
    'New chat',
    'phone',
    async () => press((await openDrawer()).getByRole('button', { name: 'New chat' })),
  ],
  ['the Archived view', 'desktop', () => press(column().getByRole('button', { name: 'Archived' }))],
])('an archive that failed behind the memories waits for its chat: %s', async (_, width, goOn) => {
  isDesktop = width === 'desktop';
  await failArchiveBehindMemories();
  await goOn();
  expect(ledgeNotice()).toBeNull();
  await goTo('/chats/1');
  expect(ledgeNotice()).toBe(NOT_ARCHIVED);
});

test('after New chat at the memories the row still tells of an archive that failed', async () => {
  isDesktop = true;
  await failArchiveBehindMemories();
  await press(column().getByRole('button', { name: 'New chat' }));
  expect(title()).toBe('New chat');
  expect(column().getByRole('button', { name: 'Try again' })).toBeDefined();
});

test.each<[string, () => Promise<unknown>]>([
  ['the main list', () => archiveFromRow(column(), 'Build a kite')],
  ['the Archived view', () => putBackFromArchive(column())],
])('leaving the memories settles the other chats of %s', async (_, move) => {
  isDesktop = true;
  api.listChats.mockResolvedValue(ok([...chats, shelf]));
  await openPage('/chats/1');
  await goTo('/memories');
  await move();
  expect(column().getByRole('button', { name: 'Undo' })).toBeDefined();
  await goTo('/chats/1');
  // The row closes first.
  await wait(250);
  expect(column().queryByRole('button', { name: 'Undo' })).toBeNull();
});

test('leaving the memories keeps a failure that the always allowed commands hide', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  await goTo('/memories');
  const answer = holdArchive();
  await archiveFromRow(column(), 'Build a kite');
  await openAlwaysAllowed(column());
  await answer(noConnection);
  await settle();
  await goTo('/chats/1');
  await press(column().getByRole('button', { name: 'Back' }));
  expect(column().getByRole('button', { name: 'Try again' })).toBeDefined();
});

test('Keep in a question that stays open over the memories gives the focus to them', async () => {
  await openPage('/chats/1');
  await askToDelete();
  await goTo('/memories');
  // As a browser leaves it when the pressed button goes with the question.
  (document.activeElement as HTMLElement).blur();
  await press(question().getByRole('button', { name: 'Keep' }));
  expect(questionDialog()).toBeNull();
  expect(document.activeElement).toBe(memoriesRegion());
});

test('a chat deleted in a question that Back left open gives the focus to the memories', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  await askToDelete();
  await goTo('/memories');
  // As a browser leaves it when the pressed button goes with the question.
  (document.activeElement as HTMLElement).blur();
  const answer = holdDelete();
  const heard = followStatusLine();
  await pressDeleteInQuestion();
  await answer(ok(undefined));
  expect(heard.map(([said]) => said)).toEqual(['Chat deleted']);
  expect(document.location.pathname).toBe('/memories');
  expect(document.activeElement).toBe(memoriesRegion());
});

test('an end that waits behind the memories is said with a save that is known later', async () => {
  const answers = await openBeforeItSaves();
  await goTo('/memories');
  await finishSavingReply();
  await answerWith(answers.at(-1), ok([save('31')]));
  const heard = followStatusLine();
  await press(backToChat());
  expect(heard.map(([said]) => said)).toEqual([`Remembered: ${WELSH}. Reply finished`]);
});

test('what waited behind the memories goes with its chat', async () => {
  isDesktop = true;
  await openTwoSaves();
  const answer = await pressUndo();
  await goTo('/memories');
  serverHasSaves([save('31', { text: LAKE }), save('32', { text: HILLS, ...undoneHills })]);
  await answer(ok(undefined));
  await settle();
  await deleteFromRow(column(), 'Repot the fern', '1');
  await waitForButton();
  await press(backToChat());
  expect(title()).toBe('New chat');
  expect(statusLine()).toBe('');
});

test('a chat opened from the column at the memories leaves the focus on its row', async () => {
  isDesktop = true;
  await openPage('/memories');
  const row = column().getByRole('link', { name: /Build a kite/ });
  row.focus();
  await press(row);
  expect(title()).toBe('Build a kite');
  expect(document.activeElement).toBe(row);
});

test('Back to chat pressed with the focus ring shows the ring around the messages', async () => {
  await openPage('/memories');
  backToChat().focus();
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  await press(backToChat());
  expect(focus.mock.contexts.at(-1)).toBe(messageList());
  expect(focus).toHaveBeenLastCalledWith({ focusVisible: true });
});

test('a memory shows no name for its chat before the chat list has answered', async () => {
  memoriesApi.readMemory.mockResolvedValue(ok(oneMemory('7')));
  let answerList = (_answer: Answer<ChatSummary[]>) => {};
  const list = new Promise<Answer<ChatSummary[]>>((resolve) => {
    answerList = resolve;
  });
  api.listChats.mockReturnValue(list);
  await openPage('/memories/7');
  const { getByRole } = within(screen.getByRole('main'));
  expect(getByRole('link', { name: 'The name of this chat is loading' })).toBeDefined();
  answerList(noConnection);
  await settle();
  expect(getByRole('link', { name: 'Chat' })).toBeDefined();
});

test('the name of a chat goes on loading while the page reloads for a new login', async () => {
  memoriesApi.readMemory.mockResolvedValue(ok(oneMemory('7')));
  api.listChats.mockResolvedValue(loginEnded);
  await openPage('/memories/7');
  expect(reload).toHaveBeenCalledOnce();
  const { getByRole } = within(screen.getByRole('main'));
  expect(getByRole('link', { name: 'The name of this chat is loading' })).toBeDefined();
});

test('a memory leads to its newer version, to all memories and to its chat', async () => {
  const older = oneMemory('7', { state: 'older', newerId: '9' });
  memoriesApi.readMemory.mockResolvedValue(ok(older));
  await openPage('/memories/7');
  const steps = history.length;
  screen.getByRole('button', { name: 'Show the newer one' }).focus();
  let answerNewer = (_answer: Answer<OneMemory>) => {};
  const newer = new Promise<Answer<OneMemory>>((resolve) => {
    answerNewer = resolve;
  });
  memoriesApi.readMemory.mockReturnValue(newer);
  await press(screen.getByRole('button', { name: 'Show the newer one' }));
  // Nothing of the older one stays at the address of the newer one.
  expect(screen.queryByRole('heading', { level: 2, name: /Waters bed/ })).toBeNull();
  answerNewer(ok(oneMemory('9')));
  await settle();
  expect(document.location.pathname).toBe('/memories/9');
  expect(history.length).toBe(steps + 1);
  expect(screen.getByRole('heading', { name: 'Waters bed 9 on dry days' })).toBeDefined();
  expect(document.activeElement).toBe(memoriesRegion());

  screen.getByRole('button', { name: 'All memories' }).focus();
  await press(screen.getByRole('button', { name: 'All memories' }));
  expect(document.location.pathname).toBe('/memories');
  expect(history.length).toBe(steps + 1);
  expect(document.activeElement).toBe(memoriesRegion());

  memoriesRegion().blur();
  await goTo('/memories/9');
  const { getByRole } = within(screen.getByRole('main'));
  getByRole('link', { name: 'Repot the fern' }).focus();
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  await press(getByRole('link', { name: 'Repot the fern' }));
  expect(focus).toHaveBeenLastCalledWith({ focusVisible: true });
  expect(document.location.pathname).toBe('/chats/1');
  expect(shownMessages()).toEqual(['YouQuestion 1', 'GengarAnswer 1']);
  expect(document.activeElement).toBe(messageList());
});

test('a login that ended at a memory reloads the page once, and is then told there', async () => {
  memoriesApi.readMemory.mockResolvedValue(loginEnded);
  const { unmount } = await openPage('/memories/7');
  expect(reload).toHaveBeenCalledOnce();
  expect(loginNotice()).toBeNull();
  unmount();
  await openPage('/memories/7');
  expect(reload).toHaveBeenCalledOnce();
  expect(loginNotice()).not.toBeNull();
});

test('the status line says that a memory loads, until its page is left', async () => {
  memoriesApi.readMemory.mockReturnValue(new Promise(() => {}));
  await openPage('/memories/7');
  await waitForButton();
  expect(statusLine()).toBe('Loading the memory');
  await goTo('/memories');
  expect(statusLine()).toBe('');
});

test('a row of the list opens its memory with a step, and the focus goes to its page', async () => {
  memoriesApi.readMemories.mockResolvedValue(allMemories([memoryRow('7')]));
  memoriesApi.readMemory.mockResolvedValue(ok(oneMemory('7')));
  await openPage('/memories/list');
  const steps = history.length;
  const row = within(screen.getByRole('main')).getByRole('link');
  row.focus();
  await press(row);
  expect(document.location.pathname).toBe('/memories/7');
  expect(history.length).toBe(steps + 1);
  expect(screen.getByRole('button', { name: 'All memories' })).toBeDefined();
  expect(document.activeElement).toBe(memoriesRegion());
});

test('an answer after the page was left is said by no status line', async () => {
  let answerLate = (_answer: Answer<AllMemories>) => {};
  const late = new Promise<Answer<AllMemories>>((resolve) => {
    answerLate = resolve;
  });
  memoriesApi.readMemories.mockReturnValue(late);
  await openPage('/memories');
  await waitForButton();
  expect(statusLine()).toBe('Loading the memories');
  await press(backToChat());
  expect(statusLine()).toBe('');
  answerLate(loginEnded);
  await settle();
  expect(statusLine()).toBe('');
  expect(reload).not.toHaveBeenCalled();
  expect(loginNotice()).toBeNull();
});

test('a piece of a running reply draws no row of the memories again', async () => {
  let draws = 0;
  const row = {
    ...memoryRow('7'),
    get text() {
      draws += 1;
      return 'Drinks tea';
    },
  };
  memoriesApi.readMemories.mockResolvedValue(allMemories([row], TOO_MANY_FOR_PHONE_MAP));
  await openPage('/chats/1');
  await sendText('And in winter?');
  await goTo('/memories');
  const link = within(screen.getByRole('main')).getByRole('link', { name: 'Drinks tea' });
  expect(draws).toBeGreaterThan(0);
  draws = 0;
  act(() => stream('30').onText('Keep it '));
  act(() => stream('30').onText('dry.'));
  expect(draws).toBe(0);
  await press(link);
  expect(document.location.pathname).toBe('/memories/7');
});

/** What the browser does with a step, once the page has followed it. */
async function follow(step: () => void) {
  await act(async () => {
    const arrived = new Promise((resolve) => {
      window.addEventListener('popstate', resolve, { once: true });
    });
    step();
    await arrived;
  });
  await settle();
}

function goBack() {
  return follow(() => history.back());
}

function allMemoriesButton() {
  return screen.getByRole('button', { name: 'All memories' });
}

function memoryLink(name: RegExp) {
  return within(memoriesRegion()).getByRole('link', { name });
}

/** Opens memory 7 from far down the list. */
async function openFromList(count = 3) {
  memoriesApi.readMemories.mockResolvedValue(
    allMemories([memoryRow('9'), memoryRow('8'), memoryRow('7')], count),
  );
  memoriesApi.readMemory.mockImplementation(async (id) => ok(oneMemory(id)));
  await openPage('/memories/list');
  memoriesRegion().scrollTop = 900;
  memoryLink(/bed 7/).focus();
  await press(memoryLink(/bed 7/));
  expect(document.location.pathname).toBe('/memories/7');
}

function expectListAsLeft() {
  expect(document.location.pathname).toBe('/memories/list');
  expect(memoriesRegion().scrollTop).toBe(900);
  expect(document.activeElement).toBe(memoryLink(/bed 7/));
}

describe('back from a memory', () => {
  test('All memories and Back lead to the list as it was left, and Forward to the memory', async () => {
    await openFromList();
    const steps = history.length;
    expect(memoriesRegion().scrollTop).toBe(0);
    await follow(() => fireEvent.click(allMemoriesButton()));
    expectListAsLeft();
    await follow(() => history.forward());
    expect(document.location.pathname).toBe('/memories/7');
    expect(document.activeElement).toBe(memoriesRegion());
    await goBack();
    expectListAsLeft();
    // Neither way has added a step.
    expect(history.length).toBe(steps);
  });

  test('the list stands there before its new read has answered', async () => {
    await openFromList();
    memoriesApi.readMemories.mockReturnValue(new Promise(() => {}));
    await goBack();
    expectListAsLeft();
  });

  test('the way back to the list takes no focus from the chat list beside it', async () => {
    await openFromList();
    const newChat = screen.getByRole('button', { name: 'New chat' });
    newChat.focus();
    await goBack();
    expect(memoriesRegion().scrollTop).toBe(900);
    expect(document.activeElement).toBe(newChat);
  });

  test('an Undo in its chat keeps the place, of the memory and of the list', async () => {
    await openTwoSaves();
    cleanup();
    await openFromList();
    memoriesRegion().scrollTop = 300;
    await press(memoryLink(/Repot the fern/));
    await waitForButton();
    await (await pressUndo())(ok(undefined));
    holdMemoryReads();
    await goBack();
    expect(memoriesRegion().scrollTop).toBe(300);
    expect(document.activeElement).toBe(memoryLink(/Repot the fern/));
    await goBack();
    expectListAsLeft();
  });

  test('two presses on All memories go back one step', async () => {
    await openFromList();
    const back = vi.spyOn(history, 'back');
    await follow(() => {
      fireEvent.click(allMemoriesButton());
      fireEvent.click(allMemoriesButton());
    });
    expect(back).toHaveBeenCalledOnce();
    expectListAsLeft();
  });

  test('a second tap on All memories opens no row', async () => {
    await openFromList();
    await follow(() => fireEvent.click(allMemoriesButton()));
    await press(memoryLink(/bed 9/));
    expect(document.location.pathname).toBe('/memories/list');
    await waitForButton();
    await press(memoryLink(/bed 9/));
    expect(document.location.pathname).toBe('/memories/9');
  });

  test('Back from its chat keeps its place, with the focus on the link to the chat', async () => {
    await openFromList();
    memoriesRegion().scrollTop = 300;
    memoriesApi.readMemory.mockReturnValue(new Promise(() => {}));
    await press(memoryLink(/Repot the fern/));
    expect(document.location.pathname).toBe('/chats/1');
    await goBack();
    expect(document.location.pathname).toBe('/memories/7');
    expect(memoriesRegion().scrollTop).toBe(300);
    expect(document.activeElement).toBe(memoryLink(/Repot the fern/));
    await goBack();
    expectListAsLeft();
  });

  test('the browser’s Back takes no focus from the list of chats beside it', async () => {
    isDesktop = true;
    await openFromList();
    const chat = column().getByRole('link', { name: /Repot the fern/ });
    chat.focus();
    await goBack();
    expect(document.activeElement).toBe(chat);
    expect(memoriesRegion().scrollTop).toBe(900);
  });

  test('the number of rows shown is kept', async () => {
    const rows = Array.from({ length: 250 }, (_, index) => memoryRow(String(index + 1)));
    memoriesApi.readMemory.mockImplementation(async (id) => ok(oneMemory(id)));
    memoriesApi.readMemories.mockResolvedValue(allMemories(rows));
    await openPage('/memories/list');
    await press(screen.getByRole('button', { name: 'Show 100 more' }));
    await waitForButton();
    await press(memoryLink(/bed 150 /));
    await goBack();
    expect(within(memoriesRegion()).getAllByRole('link')).toHaveLength(200);
    expect(document.activeElement).toBe(memoryLink(/bed 150 /));
  });
});

describe('a search in the list of memories', () => {
  const rows = [memoryRow('9'), memoryRow('8'), memoryRow('7')];

  /** Opens memory 7 from far down what the search for tea has found. */
  async function openFromSearch() {
    memoriesApi.readMemories.mockResolvedValue(allMemories([memoryRow('9')]));
    memoriesApi.readMemory.mockImplementation(async (id) => ok(oneMemory(id)));
    memoriesApi.searchMemories.mockResolvedValue(ok(rows));
    await openPage('/memories/list');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'tea' } });
    await press(screen.getByRole('button', { name: 'Search' }));
    expect(statusLine()).toBe('3 memories, the closest first.');
    await waitForButton();
    memoriesRegion().scrollTop = 500;
    memoryLink(/bed 7/).focus();
    await press(memoryLink(/bed 7/));
    expect(document.location.pathname).toBe('/memories/7');
    expect(statusLine()).toBe('');
  }

  /** Goes back to the search, which the test answers. As in a browser, an empty page is not scrolled. */
  async function goBackToSearch() {
    let give = (_answer: Answer<MemoryRow[]>) => {};
    const late = new Promise<Answer<MemoryRow[]>>((resolve) => {
      give = resolve;
    });
    memoriesApi.searchMemories.mockReturnValue(late);
    await goBack();
    expect(within(memoriesRegion()).queryByRole('link')).toBeNull();
    memoriesRegion().scrollTop = 0;
    return (answer: Answer<MemoryRow[]>) => act(async () => give(answer));
  }

  test('a search is made again on return', async () => {
    await openFromSearch();
    memoriesApi.searchMemories.mockClear();
    const answer = await goBackToSearch();
    expect(memoriesApi.searchMemories).toHaveBeenLastCalledWith('tea');
    expect(screen.getByRole<HTMLInputElement>('searchbox').value).toBe('tea');
    const changed = memoryRow('7', { text: 'Waters bed 7 at night' });
    await answer(ok([memoryRow('9'), changed]));
    expect(document.activeElement).toBe(memoryLink(/bed 7 at night/));
    expect(memoriesRegion().scrollTop).toBe(500);
    expect(`${document.location.href} ${JSON.stringify(history.state)}`).not.toContain('tea');
  });

  test('the place in what a search found is kept when the page is left before its answer', async () => {
    await openFromSearch();
    await goBackToSearch();
    await follow(() => history.forward());
    const answer = await goBackToSearch();
    await answer(ok(rows));
    expect(document.activeElement).toBe(memoryLink(/bed 7/));
    expect(memoriesRegion().scrollTop).toBe(500);
  });

  test('a reload shows the whole list', async () => {
    await openFromSearch();
    await goBack();
    cleanup();
    memoriesApi.searchMemories.mockClear();
    await openPage();
    expect(memoryLink(/bed 9/)).toBeDefined();
    expect(screen.getByRole<HTMLInputElement>('searchbox').value).toBe('');
    expect(memoriesApi.searchMemories).not.toHaveBeenCalled();
  });
});

describe('all memories after an address', () => {
  test('also after the newer version of a memory that was opened from the list', async () => {
    await openFromList();
    memoriesApi.readMemory.mockImplementation(async (id) =>
      ok(id === '8' ? oneMemory('8', { state: 'older', newerId: '9' }) : oneMemory(id)),
    );
    await goBack();
    await waitForButton();
    await press(memoryLink(/bed 8/));
    await press(screen.getByRole('button', { name: 'Show the newer one' }));
    expect(document.location.pathname).toBe('/memories/9');
    await press(allMemoriesButton());
    // The step before is the older version, not the list.
    expect(document.location.pathname).toBe('/memories');
  });

  test('the address is replaced', async () => {
    memoriesApi.readMemory.mockResolvedValue(ok(oneMemory('7')));
    await openPage('/memories/7');
    const steps = history.length;
    await press(allMemoriesButton());
    expect(document.location.pathname).toBe('/memories');
    expect(history.length).toBe(steps);
  });

  test('also after a reload of a memory that was opened from the list', async () => {
    await openFromList(TOO_MANY_FOR_PHONE_MAP);
    cleanup();
    await openPage();
    const steps = history.length;
    const back = vi.spyOn(history, 'back');
    await press(allMemoriesButton());
    expect(document.location.pathname).toBe('/memories');
    expect(back).not.toHaveBeenCalled();
    expect(history.length).toBe(steps);
    expect(memoriesRegion().scrollTop).toBe(0);
    // The list has come in the place of the memory, so a second tap opens nothing.
    await press(memoryLink(/bed 9/));
    expect(document.location.pathname).toBe('/memories');
  });
});

describe('a step to the same kind of place', () => {
  test('two lists side by side after a reload each keep their own place', async () => {
    await openFromList();
    cleanup();
    await openPage();
    await press(allMemoriesButton());
    memoriesRegion().scrollTop = 200;
    await goBack();
    // Nothing of the first list is kept over the reload.
    expect(document.location.pathname).toBe('/memories/list');
    expect(memoriesRegion().scrollTop).toBe(0);
    expect(document.activeElement).toBe(memoriesRegion());
    await waitForButton();
    memoriesRegion().scrollTop = 900;
    await press(memoryLink(/bed 7/));
    await follow(() => fireEvent.click(allMemoriesButton()));
    expectListAsLeft();
  });

  test('two steps back to an older list show it as it was left, before its new read', async () => {
    await openFromList();
    await press(column().getByRole('link', { name: 'Memories' }));
    memoriesRegion().scrollTop = 200;
    memoriesApi.readMemories.mockReturnValue(new Promise(() => {}));
    await follow(() => history.go(-2));
    expectListAsLeft();
    await follow(() => history.go(2));
    expect(document.location.pathname).toBe('/memories');
    expect(memoriesRegion().scrollTop).toBe(200);
  });

  test('two steps back to the same memory, All memories does not leave the page', async () => {
    const answer = allMemories([memoryRow('7')], TOO_MANY_FOR_PHONE_MAP);
    memoriesApi.readMemories.mockResolvedValue(answer);
    memoriesApi.readMemory.mockResolvedValue(ok(oneMemory('7')));
    await openPage('/memories/7');
    memoriesRegion().scrollTop = 300;
    await press(column().getByRole('link', { name: 'Memories' }));
    await waitForButton();
    await press(memoryLink(/bed 7/));
    memoriesApi.readMemory.mockReturnValue(new Promise(() => {}));
    await follow(() => history.go(-2));
    expect(memoriesRegion().scrollTop).toBe(300);
    expect(screen.getByRole('heading', { name: 'History' })).toBeDefined();
    const back = vi.spyOn(history, 'back');
    await press(allMemoriesButton());
    expect(back).not.toHaveBeenCalled();
    expect(document.location.pathname).toBe('/memories');
  });

  test('a new read of the same step draws no new page', async () => {
    await openFromList();
    await goBack();
    const region = memoriesRegion();
    await lookAtPage();
    expect(memoriesRegion()).toBe(region);
    expectListAsLeft();
  });
});

/** Keeps the later reads of the memories waiting, so that only what was kept can show. */
function holdMemoryReads() {
  memoriesApi.readMemories.mockReturnValue(new Promise(() => {}));
  memoriesApi.readMemory.mockReturnValue(new Promise(() => {}));
}

describe('what is kept of the memories', () => {
  const goneMemory: Answer<never> = {
    ok: false,
    failure: { kind: 'refused', status: 404, sentence: 'This memory does not exist' },
  };

  test('a memory that is gone is not drawn again at any step', async () => {
    await openFromList();
    await goBack();
    memoriesApi.readMemory.mockResolvedValue(goneMemory);
    await follow(() => history.forward());
    expect(screen.getByRole('alert').textContent).toContain('This memory is gone.');
    holdMemoryReads();
    await goBack();
    expect(memoryLink(/bed 9/)).toBeDefined();
    expect(memoriesRegion().textContent).not.toContain('bed 7');
    expect(document.activeElement).toBe(memoriesRegion());
    await follow(() => history.forward());
    expect(memoriesRegion().textContent).not.toContain('bed 7');
    // The list is still the step before.
    await follow(() => fireEvent.click(allMemoriesButton()));
    expect(document.location.pathname).toBe('/memories/list');
  });

  test('a row that a newer list left out is not drawn again at an older step', async () => {
    await openFromList();
    memoriesApi.readMemories.mockResolvedValue(allMemories([memoryRow('10'), memoryRow('9')]));
    await press(column().getByRole('link', { name: 'Memories' }));
    holdMemoryReads();
    await goBack();
    expect(document.location.pathname).toBe('/memories/7');
    expect(memoriesRegion().textContent).not.toContain('bed 7');
    await goBack();
    expect(memoriesRegion().scrollTop).toBe(900);
    expect(memoryLink(/bed 10/)).toBeDefined();
    expect(memoriesRegion().textContent).not.toContain('bed 7');
  });

  test('an older version has no row, but stays known until the newer one is gone', async () => {
    await openFromList(TOO_MANY_FOR_PHONE_MAP);
    memoriesApi.readMemory.mockResolvedValue(ok(oneMemory('7', { state: 'older', newerId: '8' })));
    await goBack();
    await follow(() => history.forward());
    holdMemoryReads();
    await press(column().getByRole('link', { name: 'Memories' }));
    expect(memoryLink(/bed 9/)).toBeDefined();
    expect(memoriesRegion().textContent).not.toContain('bed 7');
    memoriesApi.readMemories.mockResolvedValue(allMemories([memoryRow('9')]));
    await lookAtPage();
    await goBack();
    expect(screen.getByRole('heading', { name: 'Waters bed 7 on dry days' })).toBeDefined();
    memoriesApi.readMemory.mockResolvedValue(goneMemory);
    await press(screen.getByRole('button', { name: 'Show the newer one' }));
    holdMemoryReads();
    await goBack();
    expect(document.location.pathname).toBe('/memories/7');
    expect(memoriesRegion().textContent).not.toContain('bed 7');
  });
});

test('what the memories read between the press of Undo and its answer is not kept', async () => {
  await openTwoSaves();
  const undone = memoryRow(hills.memoryId);
  const before = allMemories([memoryRow('9'), undone], TOO_MANY_FOR_PHONE_MAP);
  memoriesApi.readMemories.mockResolvedValue(before);
  const answer = await pressUndo();
  await goTo('/memories/list');
  expect(memoryLink(new RegExp(undone.text))).toBeDefined();
  holdMemoryReads();
  // It can be stored without an answer.
  await answer(noConnection);
  expect(memoryLink(/bed 9/)).toBeDefined();
  expect(memoriesRegion().textContent).not.toContain(undone.text);
  await goTo('/memories');
  expect(memoriesRegion().textContent).not.toContain(undone.text);
});

test('a delete leads back to the list, and says so once more for the next memory', async () => {
  await openFromList();
  memoriesApi.readMemories.mockImplementation(async () => {
    const deletedIds = memoriesApi.deleteMemory.mock.calls.map(([id]) => id);
    const rows = [memoryRow('9'), memoryRow('8'), memoryRow('7')];
    return allMemories(rows.filter(({ id }) => !deletedIds.includes(id)));
  });
  const heard = followStatusLine();
  for (const [deleted, next] of [
    [7, 8],
    [8, 9],
  ]) {
    await press(screen.getByRole('button', { name: 'Delete this memory' }));
    await wait(850);
    await follow(() => fireEvent.click(screen.getByRole('button', { name: 'Delete' })));
    expect(document.location.pathname).toBe('/memories/list');
    expect(statusLine()).toBe('Deleted.');
    expect(memoriesRegion().textContent).not.toContain(`bed ${deleted}`);
    const row = memoryLink(new RegExp(`bed ${next}`));
    expect(document.activeElement).toBe(row);
    await waitForButton();
    await press(row);
    await waitForButton();
  }
  expect(heard.filter(([said]) => said === 'Deleted.')).toHaveLength(2);
});

/** Presses Delete in the question about the memory on show, and leaves the answer to the test. */
async function pressDelete() {
  let give = (_answer: Answer<undefined>) => {};
  const late = new Promise<Answer<undefined>>((resolve) => {
    give = resolve;
  });
  memoriesApi.deleteMemory.mockReturnValueOnce(late);
  await waitForButton();
  await press(screen.getByRole('button', { name: 'Delete this memory' }));
  await wait(850);
  await press(screen.getByRole('button', { name: 'Delete' }));
  expect(memoriesApi.deleteMemory).toHaveBeenCalledOnce();
  return (answer: Answer<undefined>) => act(async () => give(answer));
}

describe('back after a delete', () => {
  test('of a memory opened by its address leads to the step before it', async () => {
    await openPage('/chats/1');
    memoriesApi.readMemory.mockResolvedValue(ok(oneMemory('7')));
    await goTo('/memories/7');
    await (await pressDelete())(ok(undefined));
    expect(document.location.pathname).toBe('/memories');
    await goBack();
    expect(document.location.pathname).toBe('/chats/1');
  });

  test('leads to no older version of it, and to no earlier step of its own', async () => {
    await openFromList(TOO_MANY_FOR_PHONE_MAP);
    memoriesApi.readMemory.mockImplementation(async (id) => {
      const older = oneMemory('7', { state: 'older', newerId: '9' });
      return ok(id === '7' ? older : oneMemory(id, { placeId: '7' }));
    });
    await goBack();
    await follow(() => history.forward());
    await waitForButton();
    await press(screen.getByRole('button', { name: 'Show the newer one' }));
    expect(document.location.pathname).toBe('/memories/9');
    await press(column().getByRole('link', { name: 'Memories' }));
    await waitForButton();
    await press(memoryLink(/bed 9/));
    const answer = await pressDelete();
    await follow(() => answer(ok(undefined)));
    const addresses = [document.location.pathname];
    memoriesApi.readMemory.mockResolvedValue(memoryMissing);
    for (let steps = 0; steps < 3; steps += 1) {
      await goBack();
      addresses.push(document.location.pathname);
      expect(screen.queryByRole('alert')).toBeNull();
    }
    expect(addresses).toEqual(['/memories', '/memories', '/memories', '/memories/list']);
  });
});

describe('a delete answered after leaving', () => {
  const NOT_THERE = 'Not deleted: this memory was changed since you opened it.';
  const refused500: Answer<never> = {
    ok: false,
    failure: { kind: 'refused', status: 500, sentence: 'The server answered 500' },
  };
  const changed = changedMeanwhile({
    id: '9',
    text: 'Waters bed 9',
    olderVersions: 1,
    isPinned: false,
  });

  test.each([
    ['it is deleted', ok(undefined), 'Deleted.'],
    ['it was changed', changed, NOT_THERE],
    ['it was gone', changedMeanwhile(null), 'This memory was already deleted.'],
    ['the login ended', loginEnded, 'Your login has ended.'],
    ['the answer was lost', noConnection, 'Not deleted.'],
  ])('is said once over the list: %s', async (_, answer, words) => {
    await openFromList();
    const give = await pressDelete();
    await goBack();
    const back = vi.spyOn(history, 'back');
    const heard = followStatusLine();
    // The list is read anew after a delete, and that does not take the place of the words.
    memoriesApi.readMemories.mockReturnValue(new Promise(() => {}));
    await give(answer);
    await wait(400);
    expect(heard.map(([said]) => said)).toEqual([words]);
    expect(document.location.pathname).toBe('/memories/list');
    expect(back).not.toHaveBeenCalled();
    expect(memoriesApi.deleteMemory).toHaveBeenCalledOnce();
  });

  test.each([
    ['it is deleted', ok(undefined), 'The memory you left was deleted.'],
    ['it was gone', changedMeanwhile(null), 'The memory you left was deleted.'],
    ['it was changed', changed, 'The memory you left was not deleted.'],
    ['it is still there', refused500, 'The memory you left was not deleted.'],
    ['nothing is known', noConnection, 'Whether the memory you left was deleted is not known.'],
    ['the login ended', loginEnded, 'Your login has ended.'],
  ])('names the memory that was left over another one: %s', async (_, answer, words) => {
    await openFromList();
    const give = await pressDelete();
    await goBack();
    await waitForButton();
    await press(memoryLink(/bed 8/));
    if (answer === noConnection) memoriesApi.readMemory.mockResolvedValue(noConnection);
    const heard = followStatusLine();
    await give(answer);
    await wait(400);
    expect(heard.map(([said]) => said)).toEqual([words]);
    expect(screen.getByRole('heading', { name: 'Waters bed 8 on dry days' })).toBeDefined();
  });

  test.each([
    ['it is deleted', ok(undefined), 'The memory you left was deleted.'],
    ['it is still there', refused500, 'The memory you left was not deleted.'],
  ])('names the memory in a chat: %s', async (_, answer, words) => {
    await openPage('/chats/1');
    memoriesApi.readMemory.mockResolvedValue(ok(oneMemory('7')));
    await goTo('/memories/7');
    const give = await pressDelete();
    await goBack();
    await give(answer);
    expect(statusLine()).toBe(words);
  });

  test('is said once in a chat, and the memory shows at no later step', async () => {
    await openPage('/chats/1');
    memoriesApi.readMemory.mockResolvedValue(ok(oneMemory('7')));
    await goTo('/memories/7');
    const give = await pressDelete();
    await goBack();
    const heard = followStatusLine();
    await give(ok(undefined));
    await wait(400);
    expect(heard.map(([said]) => said)).toEqual(['The memory you left was deleted.']);
    expect(document.location.pathname).toBe('/chats/1');
    expect(memoriesApi.deleteMemory).toHaveBeenCalledOnce();
    await follow(() => history.forward());
    expect(document.location.pathname).toBe('/memories');
  });
});

function correctionField() {
  return screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'What Gengar should remember' });
}

/** Opens the field for the memory on show, whose buttons then count a press. */
async function pressCorrect() {
  await waitForButton();
  await press(screen.getByRole('button', { name: 'Correct' }));
  await waitForButton();
  return correctionField();
}

async function typeCorrection(text: string) {
  fireEvent.change(await pressCorrect(), { target: { value: text } });
}

/** Saves a correction of the memory on show, and leaves the answer to the test. */
async function pressSaveCorrection(id = '7', text = 'Waters bed 7 at night') {
  const answer = Promise.withResolvers<Answer<string>>();
  memoriesApi.correctMemory.mockReturnValueOnce(answer.promise);
  await typeCorrection(text);
  await press(screen.getByRole('button', { name: 'Save correction' }));
  expect(memoriesApi.correctMemory).toHaveBeenLastCalledWith(id, text);
  return (given: Answer<string>) => act(async () => answer.resolve(given));
}

describe('a corrected memory', () => {
  const oldText = 'Waters bed 7 on dry days';
  const changed = replacedMeanwhile({ id: '12', text: 'Waters bed 7 at dawn', isPinned: false });
  const refused = correctionRefused('secret', 'Not saved: the text holds a password.');
  const NOT_CORRECTED = `Not corrected: “${oldText}”.`;
  const NOT_KNOWN = `Not known whether this was corrected: “${oldText}”.`;

  test('leads back to the list as it was left, with its new text', async () => {
    await openFromList();
    const steps = history.length;
    const answer = await pressSaveCorrection();
    await answer(ok('12'));
    expect(document.location.pathname).toBe('/memories/12');
    expect(history.length).toBe(steps);
    expect(statusLine()).toBe('Corrected.');
    memoriesApi.readMemories.mockReturnValue(new Promise(() => {}));
    await follow(() => fireEvent.click(allMemoriesButton()));
    expect(document.location.pathname).toBe('/memories/list');
    expect(memoriesRegion().scrollTop).toBe(900);
    expect(memoriesRegion().textContent).not.toContain(oldText);
    expect(document.activeElement).toBe(memoryLink(/at night/));
    await follow(() => history.forward());
    expect(document.location.pathname).toBe('/memories/12');
    expect(document.querySelector('[data-corrected]')).toBeNull();
  });

  test('can be corrected again, and that is said anew', async () => {
    await openFromList();
    await (await pressSaveCorrection())(ok('12'));
    const heard = followStatusLine();
    await (await pressSaveCorrection('12', 'Waters no bed'))(ok('13'));
    expect(document.location.pathname).toBe('/memories/13');
    expect(heard.map(([said]) => said)).toEqual(['', 'Corrected.']);
  });

  test.each([
    ['it is saved', ok('12'), 'The memory you left was corrected.', /at night/],
    ['it was changed', changed, 'Not corrected: “Waters bed 7 at dawn”.', /at dawn/],
    ['it is refused', refused, NOT_CORRECTED, /on dry days/],
    ['the login ended', loginEnded, 'Your login has ended.', /on dry days/],
  ])('answered after leaving is said once over the list: %s', async (_, given, words, name) => {
    await openFromList();
    const answer = await pressSaveCorrection();
    await goBack();
    const heard = followStatusLine();
    // The list is read anew, and neither that nor an older answer brings the old text back.
    memoriesApi.readMemories.mockReturnValue(new Promise(() => {}));
    await answer(given);
    await wait(400);
    expect(heard.map(([said]) => said)).toEqual([words]);
    expect(document.location.pathname).toBe('/memories/list');
    const links = within(memoriesRegion()).getAllByRole('link');
    expect(links.at(-1)?.textContent).toMatch(name);
    expect(memoriesApi.correctMemory).toHaveBeenCalledOnce();
  });

  test('answered after leaving shows its new text in what a search found', async () => {
    await openFromList();
    const answer = await pressSaveCorrection();
    await goBack();
    memoriesApi.searchMemories.mockResolvedValue(ok([memoryRow('7'), memoryRow('9')]));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'beds' } });
    await press(screen.getByRole('button', { name: 'Search' }));
    expect(memoryLink(/bed 7 on dry days/)).toBeDefined();
    await answer(ok('12'));
    expect(memoryLink(/at night/).getAttribute('href')).toBe('/memories/12');
    expect(memoriesRegion().textContent).not.toContain(oldText);
    expect(memoriesApi.searchMemories).toHaveBeenCalledOnce();
  });

  test('that joined another one stands once in the list and in what a search found', async () => {
    await openFromList();
    const answer = await pressSaveCorrection();
    await goBack();
    memoriesApi.searchMemories.mockResolvedValue(ok([memoryRow('7'), memoryRow('9')]));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'beds' } });
    await press(screen.getByRole('button', { name: 'Search' }));
    memoriesApi.readMemories.mockReturnValue(new Promise(() => {}));
    await answer(replacedMeanwhile({ id: '9', text: 'Waters bed 9', isPinned: false }));
    const rows = () => within(memoriesRegion()).getAllByRole('link');
    expect(rows().map((row) => row.getAttribute('href'))).toEqual(['/memories/9']);
    // The notice of the read moves the rows once more.
    await wait(800);
    await press(screen.getByRole('button', { name: 'Clear' }));
    expect(rows().map((row) => row.getAttribute('href'))).toEqual(['/memories/9', '/memories/8']);
    expect(memoriesRegion().textContent).not.toContain('are shown');
  });

  test('answered after the list read it leaves the row as it was read', async () => {
    await openFromList();
    const answer = await pressSaveCorrection('7', 'Waters <3 beds');
    memoriesApi.readMemories.mockResolvedValue(
      allMemories([memoryRow('12', { text: 'Waters ‹3 beds' })]),
    );
    await goBack();
    memoriesApi.readMemories.mockReturnValue(new Promise(() => {}));
    await answer(ok('12'));
    expect(memoryLink(/‹3 beds/)).toBeDefined();
  });

  test.each([
    ['it is saved', ok('12'), 'The memory you left was corrected.'],
    ['it is refused', refused, NOT_CORRECTED],
    ['nothing is known', noConnection, NOT_KNOWN],
  ])('answered after leaving is named over another memory: %s', async (_, given, words) => {
    await openFromList();
    const answer = await pressSaveCorrection();
    await goBack();
    await waitForButton();
    await press(memoryLink(/bed 8/));
    memoriesApi.readMemory.mockResolvedValue(noConnection);
    const heard = followStatusLine();
    await answer(given);
    await wait(400);
    expect(heard.map(([said]) => said)).toEqual([words]);
    expect(document.location.pathname).toBe('/memories/8');
  });

  test.each([
    ['saved', ok('12'), 'The memory you left was corrected.'],
    ['not known', noConnection, NOT_KNOWN],
  ])(
    'answered on its page that was opened anew is read there again: %s',
    async (_, given, words) => {
      await openFromList();
      const answer = await pressSaveCorrection();
      await goBack();
      await follow(() => history.forward());
      const older = oneMemory('7', { state: 'older', newerId: '12' });
      memoriesApi.readMemory.mockResolvedValue(ok(older));
      // The read after a lost answer is lost as well.
      if (given === noConnection) memoriesApi.readMemory.mockResolvedValueOnce(noConnection);
      await answer(given);
      expect(statusLine()).toBe(words);
      expect(screen.getByRole('button', { name: 'Show the newer one' })).toBeDefined();
    },
  );

  test.each(['the list', 'a chat'])(
    'saved while its page, opened anew from %s, waits for it goes on to the new version',
    async (from) => {
      if (from === 'the list') await openFromList();
      else {
        await openPage('/chats/1');
        memoriesApi.readMemory.mockResolvedValue(ok(oneMemory('7')));
        await goTo('/memories/7');
      }
      const answer = await pressSaveCorrection();
      await goBack();
      await follow(() => history.forward());
      await pressCorrect();
      expect(screen.getByRole('button', { name: 'Saving' })).toBeDefined();
      const steps = history.length;
      const heard = followStatusLine();
      const newer = oneMemory('12', { placeId: '7', text: 'Waters bed 7 at night' });
      memoriesApi.readMemory.mockResolvedValue(ok(newer));
      await answer(ok('12'));
      expect(document.location.pathname).toBe('/memories/12');
      expect(history.length).toBe(steps);
      expect(screen.queryByRole('textbox')).toBeNull();
      expect(screen.getByRole('heading', { name: 'Waters bed 7 at night' })).toBeDefined();
      expect(heard.map(([said]) => said)).toEqual(['Corrected.']);
    },
  );

  test('answered in a chat is named there, and what was typed is kept', async () => {
    await openPage('/chats/1');
    memoriesApi.readMemory.mockResolvedValue(ok(oneMemory('7')));
    await goTo('/memories/7');
    const answer = await pressSaveCorrection();
    await goBack();
    await answer(refused);
    expect(statusLine()).toBe(NOT_CORRECTED);
    await follow(() => history.forward());
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(memoriesRegion().textContent).toContain(oldText);
    expect((await pressCorrect()).value).toBe('Waters bed 7 at night');
  });

  test('whose end is not known is read before it can be corrected again', async () => {
    await openFromList();
    const answer = await pressSaveCorrection();
    memoriesApi.readMemory.mockResolvedValue(noConnection);
    await answer(noConnection);
    expect(screen.getByRole('alert').textContent).toBe('Whether it was saved is not known.');
    await goBack();
    holdMemoryReads();
    await follow(() => history.forward());
    expect(screen.getByRole('heading', { name: oldText })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Correct' })).toBeNull();
  });
});

describe('a text typed for a memory', () => {
  const oldText = 'Waters bed 7 on dry days';
  const typed = 'Waters bed 7 at night';
  const atDawn = 'Waters bed 7 at dawn';
  const refused = correctionRefused('secret', 'Not saved: the text holds a password.');
  const NOT_CORRECTED = `Not corrected: “${oldText}”.`;
  const NOT_KNOWN = `Not known whether this was corrected: “${oldText}”.`;

  /** The server once version 12 with this text has taken the place of version 7. */
  function serverHasNewer(text: string) {
    const older = oneMemory('7', { state: 'older', newerId: '12' });
    const newer = oneMemory('12', { placeId: '7', text, olderVersions: 1 });
    memoriesApi.readMemory.mockImplementation(async (id) => ok(id === '7' ? older : newer));
  }

  async function backAndForward() {
    await goBack();
    await follow(() => history.forward());
  }

  function canSave() {
    const save = screen.getByRole('button', { name: 'Save correction' });
    return save.getAttribute('aria-disabled') === 'false';
  }

  /** Over the list no full stop follows the text, which can be cut there. */
  const inSight = (words: string) => words.replace(/\.$/, '');

  function wordsInSight() {
    // The notice stays at the top of what scrolls.
    const words = '.all-memories > .all-memories-notice > .all-memories-muted.memory-deleted-words';
    return document.querySelector(words)?.textContent;
  }

  test('an ended login found by the list of chats leaves an open correction, until it is cancelled', async () => {
    await openFromList();
    await typeCorrection(typed);
    api.listChats.mockResolvedValue(loginEnded);
    await lookAtPage();
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe(typed);
    await waitForButton();
    await press(screen.getByRole('button', { name: 'Cancel' }));
    await lookAtPage();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test('an ended login is told in the chat while a typed correction is kept', async () => {
    await openFromList();
    await typeCorrection(typed);
    await press(backToChat());
    api.listChats.mockResolvedValue(loginEnded);
    await lookAtPage();
    expect(reload).not.toHaveBeenCalled();
    expect(loginNotice()?.textContent).toContain('Log in again');
    await follow(() => history.back());
    expect((await pressCorrect()).value).toBe(typed);
  });

  test.each(['the memory', 'the list of memories', 'the chat'])(
    'an ended login says in the place of %s that the typed correction is not saved',
    async (place) => {
      await openFromList();
      await typeCorrection(typed);
      if (place === 'the list of memories')
        await follow(() => fireEvent.click(allMemoriesButton()));
      else await press(backToChat());
      memoriesApi.readMemory.mockResolvedValue(loginEnded);
      memoriesApi.readMemories.mockResolvedValue(loginEnded);
      api.listChats.mockResolvedValue(loginEnded);
      if (place === 'the memory') await follow(() => history.back());
      await lookAtPage();
      expect(reload).not.toHaveBeenCalled();
      expect(loginNotice()?.textContent).toMatch(
        /Logging in here drops what you typed\. To keep it, log in from another tab and come back/,
      );
    },
  );

  test('a login that came back in another tab takes its notice away', async () => {
    await openFromList();
    await typeCorrection(typed);
    await press(backToChat());
    api.listChats.mockResolvedValueOnce(loginEnded);
    await lookAtPage();
    expect(loginNotice()).not.toBeNull();
    await lookAtPage();
    expect(loginNotice()).toBeNull();
    await follow(() => history.back());
    expect((await pressCorrect()).value).toBe(typed);
  });

  test('a refused save says no longer that the login has ended once it is back', async () => {
    await openFromList();
    const answer = await pressSaveCorrection();
    await answer(loginEnded);
    expect(reload).not.toHaveBeenCalled();
    const problem = within(memoriesRegion()).getByRole('alert');
    expect(problem.textContent).toContain('Not saved: your login has ended.');
    await lookAtPage();
    expect(problem.textContent).toBe('');
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe(typed);
    expect(canSave()).toBe(true);
  });

  test('a memory that an ended login refused is read once the login is back', async () => {
    await openFromList();
    await typeCorrection(typed);
    await press(backToChat());
    const { readMemory } = memoriesApi;
    const answers = readMemory.getMockImplementation();
    readMemory.mockResolvedValue(loginEnded);
    await follow(() => history.back());
    await lookAtPage();
    expect(screen.queryByRole('button', { name: 'Correct' })).toBeNull();
    if (answers) readMemory.mockImplementation(answers);
    await lookAtPage();
    expect((await pressCorrect()).value).toBe(typed);
  });

  test('an ended login is told at the open field, and no longer once the login is back', async () => {
    await openFromList();
    await typeCorrection(typed);
    api.listChats.mockResolvedValueOnce(loginEnded);
    await lookAtPage();
    const problem = within(memoriesRegion()).getByRole('alert');
    expect(problem.textContent).toContain('Not saved: your login has ended.');
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe(typed);
    await lookAtPage();
    expect(problem.textContent).toBe('');
  });

  test('what was typed is kept over Back and Forward', async () => {
    await openFromList();
    await typeCorrection(typed);
    await backAndForward();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('heading', { name: oldText })).toBeDefined();
    const field = await pressCorrect();
    expect(field.value).toBe(typed);
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(typed.length);
    expect(screen.getByText('21 of 300')).toBeDefined();
    expect(screen.getByRole('alert').textContent).toBe('');
    expect(canSave()).toBe(true);
    expect(memoriesApi.correctMemory).not.toHaveBeenCalled();
  });

  test('what was typed is kept over All memories, and stays with its memory', async () => {
    await openFromList();
    await typeCorrection(typed);
    await follow(() => fireEvent.click(allMemoriesButton()));
    await waitForButton();
    await press(memoryLink(/bed 8/));
    expect((await pressCorrect()).value).toBe('Waters bed 8 on dry days');
    await goBack();
    await waitForButton();
    await press(memoryLink(/bed 7/));
    expect((await pressCorrect()).value).toBe(typed);
  });

  test('what was typed is kept over Back to chat', async () => {
    await openFromList();
    await typeCorrection(typed);
    await press(backToChat());
    await goBack();
    expect((await pressCorrect()).value).toBe(typed);
  });

  test.each([
    ['refused', refused],
    ['not known', noConnection],
  ])(
    'what was typed is kept after a save that failed once the page was left: %s',
    async (_, given) => {
      await openFromList();
      const answer = await pressSaveCorrection();
      await goBack();
      if (given === noConnection) memoriesApi.readMemory.mockResolvedValueOnce(noConnection);
      await answer(given);
      await waitForButton();
      await press(memoryLink(/bed 7/));
      expect((await pressCorrect()).value).toBe(typed);
      expect(memoriesApi.correctMemory).toHaveBeenCalledOnce();
    },
  );

  test.each(['Cancel', 'Escape'])('%s drops what was kept', async (way) => {
    await openFromList();
    await typeCorrection(typed);
    await backAndForward();
    const field = await pressCorrect();
    if (way === 'Escape') fireEvent.keyDown(field, { key: 'Escape' });
    else await press(screen.getByRole('button', { name: 'Cancel' }));
    await backAndForward();
    expect((await pressCorrect()).value).toBe(oldText);
  });

  test.each(['on its page', 'after leaving', 'on its page opened anew'])(
    'a saved correction drops what was kept: %s',
    async (where) => {
      await openFromList();
      const answer = await pressSaveCorrection('7', 'Waters <3 beds');
      if (where !== 'on its page') await goBack();
      if (where === 'on its page opened anew') {
        await follow(() => history.forward());
        await pressCorrect();
      }
      serverHasNewer('Waters ‹3 beds');
      await answer(ok('12'));
      if (where === 'after leaving') {
        await follow(() => history.forward());
        expect(screen.queryByRole('textbox')).toBeNull();
        await press(screen.getByRole('button', { name: 'Show the newer one' }));
      }
      expect(document.location.pathname).toBe('/memories/12');
      expect((await pressCorrect()).value).toBe('Waters ‹3 beds');
      expect(screen.getByRole('alert').textContent).toBe('');
    },
  );

  test.each(['on its page', 'elsewhere', 'before its correction'])(
    'a deleted memory drops what was kept: %s',
    async (where) => {
      await openFromList();
      if (where === 'before its correction') {
        const answer = await pressSaveCorrection();
        await goBack();
        await answer(correctedGone);
      } else {
        await typeCorrection(typed);
        if (where === 'elsewhere') memoriesApi.readMemory.mockResolvedValue(memoryMissing);
        await backAndForward();
        if (where === 'on its page') {
          const answer = await pressDelete();
          await follow(() => answer(ok(undefined)));
        } else {
          expect(screen.getByRole('alert').textContent).toContain('This memory is gone.');
          await goBack();
        }
      }
      // An undo elsewhere can have brought it back.
      memoriesApi.readMemory.mockImplementation(async (id) => ok(oneMemory(id)));
      await wait(450);
      await press(column().getByRole('link', { name: 'Memories' }));
      await waitForButton();
      await press(memoryLink(/bed 7/));
      expect((await pressCorrect()).value).toBe(oldText);
    },
    10_000, // the pauses before a press counts add up
  );

  test('what was typed is in no storage and not in the address', async () => {
    await openFromList();
    const expectNowhere = () => {
      const state = JSON.stringify([history.state, { ...sessionStorage }, { ...localStorage }]);
      expect(`${state} ${document.location.href} ${document.title}`).not.toMatch(/orchid|%20key/);
    };
    await typeCorrection('orchid key');
    expectNowhere();
    await backAndForward();
    expectNowhere();
    await follow(() => fireEvent.click(allMemoriesButton()));
    expectNowhere();
    await waitForButton();
    await press(memoryLink(/bed 7/));
    const answer = await pressSaveCorrection('7', 'orchid key too');
    await press(backToChat());
    expectNowhere();
    await answer(refused);
    expectNowhere();
    await goBack();
    cleanup();
    await openPage();
    expect((await pressCorrect()).value).toBe(oldText);
  });

  test.each(['a late refusal', 'the list'])(
    'a kept text over a newer version opens with what the memory now says: %s',
    async (what) => {
      await openFromList();
      const newerRow = memoryRow('12', { placeId: '7', text: atDawn });
      if (what === 'the list') {
        await typeCorrection(typed);
        memoriesApi.readMemories.mockResolvedValue(allMemories([newerRow]));
        await goBack();
      } else {
        const answer = await pressSaveCorrection();
        await goBack();
        memoriesApi.readMemories.mockReturnValue(new Promise(() => {}));
        await answer(replacedMeanwhile({ id: '12', text: atDawn, isPinned: false }));
      }
      memoriesApi.correctMemory.mockClear();
      serverHasNewer(atDawn);
      // Its row leads there without a look at the older version, once the rows stand still.
      await wait(800);
      await press(memoryLink(/at dawn/));
      expect(screen.getByRole('heading', { name: atDawn })).toBeDefined();
      expect((await pressCorrect()).value).toBe(typed);
      const sentence = screen.getByRole('alert');
      expect(sentence.textContent).toBe(
        `Not saved: this memory was changed since you opened it. It now says “${atDawn}”. Save correction puts your text in its place.`,
      );
      expect(document.activeElement).toBe(sentence);
      // It stays so over another look.
      await backAndForward();
      expect((await pressCorrect()).value).toBe(typed);
      expect(document.activeElement).toBe(screen.getByRole('alert'));
      await press(screen.getByRole('button', { name: 'Save correction' }));
      expect(memoriesApi.correctMemory).toHaveBeenCalledExactlyOnceWith('12', typed);
    },
  );

  test.each(['a late refusal', 'a read'])(
    'a kept text that the newer version already says is dropped: %s',
    async (what) => {
      await openFromList();
      if (what === 'a read') {
        await typeCorrection(typed);
        await goBack();
      } else {
        const answer = await pressSaveCorrection();
        await goBack();
        await answer(replacedMeanwhile({ id: '12', text: typed, isPinned: false }));
      }
      serverHasNewer(typed);
      await follow(() => history.forward());
      await press(screen.getByRole('button', { name: 'Show the newer one' }));
      expect((await pressCorrect()).value).toBe(typed);
      expect(screen.getByRole('alert').textContent).toBe('');
      expect(canSave()).toBe(false);
    },
  );

  test('a read of the older version that comes after a late corrected is read anew', async () => {
    await openFromList();
    const answer = await pressSaveCorrection();
    // Of more memories than the list holds this one is left out, as after a search for it.
    memoriesApi.readMemories.mockResolvedValue(allMemories([memoryRow('9')], 3000));
    await goBack();
    const read = Promise.withResolvers<Answer<OneMemory>>();
    memoriesApi.readMemory.mockReturnValue(read.promise);
    await follow(() => history.forward());
    serverHasNewer(typed);
    await answer(ok('12'));
    await act(async () => read.resolve(ok(oneMemory('7'))));
    await settle();
    expect(screen.queryByRole('button', { name: 'Correct' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show the newer one' })).toBeDefined();
  });

  /** Leaves while a correction is sent, and opens its page and its field again. */
  async function returnWhileSaving() {
    await openFromList();
    const answer = await pressSaveCorrection();
    await backAndForward();
    await pressCorrect();
    return answer;
  }

  const failedWords = 'Not saved. Press Save correction to try again.';
  test.each([
    ['refused', refused, 'Not saved: the text holds a password.'],
    ['lost', noConnection, failedWords],
    ['changed', replacedMeanwhile({ id: '12', text: atDawn, isPinned: false }), atDawn],
  ])('a field opened again while it is saved waits for the answer: %s', async (_, given, words) => {
    const answer = await returnWhileSaving();
    const field = correctionField();
    expect(field.value).toBe(typed);
    expect(field.readOnly).toBe(true);
    expect(memoriesRegion().textContent).not.toContain('Not saved yet');
    await wait(1100);
    expect(screen.getByRole('button', { name: 'Saving' })).toBeDefined();
    await press(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(field, { key: 'Escape' });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(correctionField().value).toBe(typed);
    const heard = followStatusLine();
    // The page is not read anew under the field, which would close it.
    if (words === atDawn) serverHasNewer(atDawn);
    await answer(given);
    expect(screen.getByRole('alert').textContent).toContain(words);
    expect(correctionField().readOnly).toBe(false);
    await wait(400);
    // The field tells it, so nothing else does, also not over the list.
    expect(heard).toEqual([]);
    expect(memoriesApi.correctMemory).toHaveBeenCalledOnce();
    await press(screen.getByRole('button', { name: 'Save correction' }));
    const id = words === atDawn ? '12' : '7';
    expect(memoriesApi.correctMemory).toHaveBeenLastCalledWith(id, typed);
    await goBack();
    expect(wordsInSight()).toBeUndefined();
  });

  test('a lost text of an earlier look keeps the next one from being told as saved', async () => {
    const answer = await returnWhileSaving();
    await answer(noConnection);
    fireEvent.change(correctionField(), { target: { value: 'Waters no bed' } });
    const corrected = { what: 'corrected', at: '2026-03-01T08:00:00.000Z', before: [oldText] };
    const older = oneMemory('7', { state: 'older', newerId: '12' });
    const history = [corrected, ...older.history] as OneMemory['history'];
    memoriesApi.readMemory.mockResolvedValue(ok({ ...older, history }));
    memoriesApi.correctMemory.mockResolvedValueOnce(noConnection);
    await waitForButton();
    await press(screen.getByRole('button', { name: 'Save correction' }));
    expect(screen.getByRole('alert').textContent).toBe('Whether it was saved is not known.');
    expect(correctionField().value).toBe('Waters no bed');
  });

  test('a newer version opened while the older one is saved is told when that fails', async () => {
    await openFromList();
    const answer = await pressSaveCorrection();
    memoriesApi.readMemories.mockResolvedValue(
      allMemories([memoryRow('12', { placeId: '7', text: atDawn })]),
    );
    serverHasNewer(atDawn);
    await goBack();
    await waitForButton();
    await press(memoryLink(/at dawn/));
    expect((await pressCorrect()).readOnly).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe('');
    await answer(noConnection);
    expect(screen.getByRole('alert').textContent).toContain(`It now says “${atDawn}”.`);
    expect(correctionField().value).toBe(typed);
    memoriesApi.readMemory.mockClear();
    await waitForButton();
    await press(screen.getByRole('button', { name: 'Cancel' }));
    expect(memoriesApi.readMemory).toHaveBeenCalledWith('12');
  });

  test('a field that waits stays over a newer version until the answer', async () => {
    await openFromList();
    const answer = await pressSaveCorrection();
    await goBack();
    const read = Promise.withResolvers<Answer<OneMemory>>();
    memoriesApi.readMemory.mockReturnValue(read.promise);
    await follow(() => history.forward());
    await pressCorrect();
    const older = oneMemory('7', { state: 'older', newerId: '12' });
    await act(async () => read.resolve(ok(older)));
    expect(correctionField().readOnly).toBe(true);
    memoriesApi.readMemory.mockResolvedValue(noConnection);
    await answer(ok('12'));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(memoriesRegion().textContent).toContain('This memory did not load.');
  });

  test('a late corrected leaves another text that was typed meanwhile', async () => {
    await openFromList();
    const answer = await pressSaveCorrection();
    memoriesApi.readMemories.mockResolvedValue(
      allMemories([memoryRow('12', { placeId: '7', text: typed })]),
    );
    serverHasNewer(typed);
    await goBack();
    await waitForButton();
    await press(memoryLink(/at night/));
    await typeCorrection('Waters no bed');
    await answer(ok('12'));
    await backAndForward();
    expect((await pressCorrect()).value).toBe('Waters no bed');
  });

  /** Leaves while a correction is sent, and opens the field of the memory that this one has joined. */
  async function openJoinedWhileSaving() {
    await openFromList();
    const answer = await pressSaveCorrection();
    const older = oneMemory('7', { state: 'older', newerId: '8', placeId: '8' });
    memoriesApi.readMemory.mockImplementation(async (id) => ok(id === '7' ? older : oneMemory(id)));
    await backAndForward();
    await press(screen.getByRole('button', { name: 'Show the newer one' }));
    await pressCorrect();
    expect(screen.getByRole('button', { name: 'Saving' })).toBeDefined();
    return answer;
  }

  test('a failure is told once when a chat has joined the memory into another one', async () => {
    const answer = await openJoinedWhileSaving();
    const heard = followStatusLine();
    await answer(refused);
    expect(screen.getByRole('alert').textContent).toContain('the text holds a password');
    expect(correctionField().value).toBe(typed);
    expect(heard).toEqual([]);
    await goBack();
    await goBack();
    expect(document.location.pathname).toBe('/memories/list');
    expect(wordsInSight()).toBeUndefined();
  });

  test('a save of a memory that has joined another one leaves that one on show', async () => {
    const answer = await openJoinedWhileSaving();
    await answer(ok('12'));
    expect(document.location.pathname).toBe('/memories/8');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(statusLine()).toBe('The memory you left was corrected.');
    // Nothing is left of what was typed.
    expect((await pressCorrect()).value).toBe('Waters bed 8 on dry days');
  });

  test('a failure of one memory is told while the field of another one waits', async () => {
    await openFromList();
    const answer = await pressSaveCorrection();
    await goBack();
    await waitForButton();
    await press(memoryLink(/bed 8/));
    await pressSaveCorrection('8', 'Waters no bed');
    await backAndForward();
    await pressCorrect();
    await answer(refused);
    expect(statusLine()).toBe(NOT_CORRECTED);
  });

  test.each([
    ['refused', refused, NOT_CORRECTED],
    ['not known', noConnection, NOT_KNOWN],
  ])(
    'a correction that failed after All memories stands over the list: %s',
    async (_, given, words) => {
      await openFromList();
      const answer = await pressSaveCorrection();
      memoriesApi.readMemory.mockResolvedValue(noConnection);
      await follow(() => fireEvent.click(allMemoriesButton()));
      await waitForButton();
      const heard = followStatusLine();
      await answer(given);
      expect(wordsInSight()).toBe(inSight(words));
      // The line has moved the rows.
      await press(memoryLink(/bed 8/));
      expect(document.location.pathname).toBe('/memories/list');
      await wait(400);
      expect(heard.map(([said]) => said)).toEqual([words]);
    },
  );

  test('the words over the list and a read that failed stand in one notice', async () => {
    await openFromList();
    const answer = await pressSaveCorrection();
    await goBack();
    memoriesApi.readMemories.mockResolvedValue(noConnection);
    await lookAtPage();
    const button = () => screen.getByRole('button', { name: 'Try again' });
    button().focus();
    await answer(refused);
    expect(wordsInSight()).toBe(inSight(NOT_CORRECTED));
    expect(document.querySelectorAll('.all-memories > .all-memories-notice')).toHaveLength(1);
    expect(button().closest('.all-memories > .all-memories-notice')?.textContent).toContain(
      inSight(NOT_CORRECTED),
    );
    // Its button came anew, and the page keys still scroll.
    expect(document.activeElement).toBe(memoriesRegion());
  });

  test('a correction that failed over another memory stands over the list when it is opened', async () => {
    await openFromList();
    const answer = await pressSaveCorrection();
    await goBack();
    await waitForButton();
    await press(memoryLink(/bed 8/));
    await answer(refused);
    expect(memoriesRegion().textContent).not.toContain(NOT_CORRECTED);
    await goBack();
    expect(wordsInSight()).toBe(inSight(NOT_CORRECTED));
  });

  test('the words wait for the list also while another memory is corrected', async () => {
    await openFromList();
    const answer = await pressSaveCorrection();
    await goBack();
    await waitForButton();
    await press(memoryLink(/bed 8/));
    await answer(refused);
    await (await pressSaveCorrection('8', 'Waters no bed'))(ok('13'));
    expect(document.location.pathname).toBe('/memories/13');
    await goBack();
    expect(wordsInSight()).toBe(inSight(NOT_CORRECTED));
  });

  test('a correction that failed after Back to chat stands over the list when it is opened', async () => {
    await openFromList();
    const answer = await pressSaveCorrection();
    await press(backToChat());
    const heard = followStatusLine();
    await answer(refused);
    await wait(400);
    expect(heard.map(([said]) => said)).toEqual([NOT_CORRECTED]);
    await press(column().getByRole('link', { name: 'Memories' }));
    expect(wordsInSight()).toBe(inSight(NOT_CORRECTED));
    // They go when the memories are left.
    await press(backToChat());
    await goBack();
    expect(wordsInSight()).toBeUndefined();
  });

  test.each(['the list', 'the chat'])(
    'the words over the list go when a memory is opened: from %s',
    async (place) => {
      await openFromList();
      const answer = await pressSaveCorrection();
      if (place === 'the list') await goBack();
      else await press(backToChat());
      await answer(refused);
      if (place === 'the list') {
        // A read of the whole list leaves them.
        await lookAtPage();
        expect(wordsInSight()).toBe(inSight(NOT_CORRECTED));
        await waitForButton();
        await press(memoryLink(/bed 8/));
      }
      await goBack();
      if (place === 'the chat') await goBack();
      expect(document.location.pathname).toBe('/memories/list');
      expect(wordsInSight()).toBeUndefined();
    },
  );

  test.each([
    ['a late corrected', ok('12')],
    ['a late ended login', loginEnded],
  ])('%s shows no line', async (_, given) => {
    await openFromList();
    const answer = await pressSaveCorrection();
    await goBack();
    await answer(given);
    expect(statusLine()).not.toBe('');
    expect(wordsInSight()).toBeUndefined();
  });

  test('the words over the list do not come back once the memory was corrected', async () => {
    await openFromList();
    const answer = await pressSaveCorrection();
    await goBack();
    await answer(refused);
    await lookAtPage();
    expect(wordsInSight()).toBe(inSight(NOT_CORRECTED));
    await waitForButton();
    await press(memoryLink(/bed 7/));
    const newer = memoryRow('12', { placeId: '7', text: typed });
    memoriesApi.readMemories.mockResolvedValue(allMemories([newer, memoryRow('8')]));
    await (await pressSaveCorrection())(ok('12'));
    await goBack();
    expect(memoryLink(/at night/)).toBeDefined();
    expect(wordsInSight()).toBeUndefined();
  });

  describe('once a memory is gone', () => {
    /** Memory 7 is corrected, and the refusal comes at the place that `leave` leads to. */
    async function refuseAfter(leave: () => Promise<unknown>) {
      isDesktop = true;
      await openFromList();
      const answer = await pressSaveCorrection();
      await leave();
      await answer(refused);
      // No later list tells of what is gone, unless the test lets it.
      memoriesApi.readMemories.mockReturnValue(new Promise(() => {}));
    }

    function rowsWithout(id: string) {
      return ['9', '8', '7'].filter((other) => other !== id).map((other) => memoryRow(other));
    }

    async function openAgain(id: string) {
      await goBack();
      await waitForButton();
      await press(memoryLink(new RegExp(`bed ${id}`)));
    }

    async function readAfterRefusal(id: string, given: Answer<OneMemory>) {
      const read = Promise.withResolvers<Answer<OneMemory>>();
      await refuseAfter(async () => {
        memoriesApi.readMemory.mockReturnValue(read.promise);
        await openAgain(id);
      });
      await act(async () => read.resolve(given));
      await goBack();
    }

    const ways: Record<string, (id: string) => Promise<void>> = {
      async 'an undo in the chat'(id) {
        api.readChat.mockResolvedValue(ok([rememberingReply(rememberStep('70', 'done'))]));
        serverHasSaves([save('31', { memoryId: id, canUndo: true })]);
        await refuseAfter(() => goTo('/chats/1'));
        await waitForButton();
        await press(undoOf(WELSH) as HTMLElement);
        expect(api.undoMemorySave).toHaveBeenCalledWith(id, '31');
        await goTo('/memories/list');
      },
      async 'a delete on its page'(id) {
        await refuseAfter(() => openAgain(id));
        const answer = await pressDelete();
        await follow(() => answer(ok(undefined)));
      },
      'a read of its page': (id) => readAfterRefusal(id, memoryMissing),
      'a read of its page as an older version, without a newer one': (id) =>
        readAfterRefusal(id, ok(oneMemory(id, { state: 'older', newerId: null }))),
      async 'a pin of its newer version'(id) {
        await refuseAfter(goBack);
        const newer = memoryRow('12', { placeId: id, text: 'Waters no bed' });
        memoriesApi.readMemories.mockResolvedValue(allMemories([newer, ...rowsWithout(id)]));
        await lookAtPage();
        expect(wordsInSight()).toBe(inSight(NOT_CORRECTED));
        memoriesApi.setMemoryPinned.mockResolvedValue(pinRefused);
        memoriesApi.readMemory.mockResolvedValue(memoryMissing);
        await waitForButton();
        await press(screen.getByRole('button', { name: 'Pin Waters no bed' }));
      },
      async 'a read of the list that they waited for'(id) {
        await refuseAfter(() => press(backToChat()));
        memoriesApi.readMemories.mockResolvedValue(allMemories(rowsWithout(id)));
        await goTo('/memories/list');
      },
    };

    test.each(Object.keys(ways))('the words over the list name it no more: %s', async (way) => {
      await ways[way]?.('7');
      expect(document.location.pathname).toBe('/memories/list');
      expect(memoriesRegion().textContent).not.toContain('Not corrected');
    });

    test.each(Object.keys(ways))('those about another memory stay: %s', async (way) => {
      await ways[way]?.('8');
      expect(wordsInSight()).toBe(inSight(NOT_CORRECTED));
    });

    test('the status line takes its text back', async () => {
      await refuseAfter(goBack);
      expect(statusLine()).toBe(NOT_CORRECTED);
      memoriesApi.readMemories.mockResolvedValue(allMemories(rowsWithout('8')));
      await lookAtPage();
      expect(statusLine()).toBe(NOT_CORRECTED);
      memoriesApi.readMemories.mockResolvedValue(allMemories(rowsWithout('7')));
      await lookAtPage();
      expect(statusLine()).toBe('');
    });

    test('a cut list does not tell that a memory is gone', async () => {
      await refuseAfter(goBack);
      memoriesApi.readMemories.mockResolvedValue(allMemories(rowsWithout('7'), 2001));
      await lookAtPage();
      expect(wordsInSight()).toBe(inSight(NOT_CORRECTED));
    });

    // Any memory can have gone with it.
    test.each(['beside the list', 'behind the chat'])(
      'the words over the list go with a deleted chat: %s',
      async (where) => {
        await refuseAfter(where === 'beside the list' ? goBack : () => press(backToChat()));
        await deleteFromRow(column(), 'Repot the fern', '1');
        if (where !== 'beside the list') await goTo('/memories/list');
        expect(memoriesRegion().textContent).not.toContain('Not corrected');
      },
    );
  });

  test('a correction whose memory was deleted meanwhile names no text of it', async () => {
    await openFromList();
    const answer = await pressSaveCorrection();
    await goBack();
    memoriesApi.readMemories.mockReturnValue(new Promise(() => {}));
    const heard = followStatusLine();
    await answer(correctedGone);
    const words = 'Not corrected: this memory was deleted meanwhile.';
    const line = within(memoriesRegion()).getByText(words);
    expect(line.className).toContain('memory-deleted-words');
    expect(memoriesRegion().textContent).not.toContain(oldText);
    expect(heard.map(([said]) => said)).toEqual([words]);
  });

  test('the words over the list stay over the choice between map and list', async () => {
    await openFromList();
    const answer = await pressSaveCorrection();
    await goBack();
    await answer(refused);
    await waitForButton();
    for (const view of ['Map', 'List']) {
      await press(screen.getByRole('button', { name: view }));
      expect(screen.getByRole('button', { name: view, pressed: true })).toBeDefined();
      expect(wordsInSight()).toBe(inSight(NOT_CORRECTED));
    }
    expect(document.location.pathname).toBe('/memories/list');
  });
});

describe('Back to chat after a look at the chat of a memory', () => {
  /** From where the page is: Memories, memory 7, its chat 1 and back to the memory. */
  async function lookAtItsChat() {
    const answer = allMemories([memoryRow('7')], TOO_MANY_FOR_PHONE_MAP);
    memoriesApi.readMemories.mockResolvedValue(answer);
    memoriesApi.readMemory.mockResolvedValue(ok(oneMemory('7')));
    await press(column().getByRole('link', { name: 'Memories' }));
    await press(memoryLink(/bed 7/));
    await press(memoryLink(/Repot the fern/));
    expect(document.location.pathname).toBe('/chats/1');
    await goBack();
  }

  test('leads to the chat that the memories were opened from, with its draft', async () => {
    await openPage('/chats/2');
    fireEvent.change(field(), { target: { value: 'And a tail' } });
    await lookAtItsChat();
    await goBack();
    expect(document.location.pathname).toBe('/memories');
    await press(backToChat());
    expect(document.location.pathname).toBe('/chats/2');
    expect(field().value).toBe('And a tail');
    expect(document.activeElement).toBe(messageList());
  });

  test('leads there from the memory and from a list opened there too', async () => {
    await openPage('/chats/2');
    await lookAtItsChat();
    await press(column().getByRole('link', { name: 'Memories' }));
    await press(backToChat());
    expect(document.location.pathname).toBe('/chats/2');
    await goBack();
    await goBack();
    expect(document.location.pathname).toBe('/memories/7');
    await press(backToChat());
    expect(document.location.pathname).toBe('/chats/2');
  });

  test('leads to the new chat when they were opened from it', async () => {
    await openPage('/');
    fireEvent.change(field(), { target: { value: 'Plan a picnic' } });
    await lookAtItsChat();
    await press(backToChat());
    expect(document.location.pathname).toBe('/');
    expect(field().value).toBe('Plan a picnic');
  });

  test('leads to the chat that the new one has become meanwhile', async () => {
    const accept = holdNext(api.sendMessage);
    await openPage('/');
    await sendText('Plan a picnic');
    await lookAtItsChat();
    await accept(ok('30'));
    await press(backToChat());
    expect(document.location.pathname).toBe('/chats/3');
  });

  test('leads to the chat shown last when the first one is deleted', async () => {
    await openPage('/chats/2');
    await lookAtItsChat();
    isDesktop = true;
    serverWithout('2');
    await lookAtPage();
    await press(backToChat());
    expect(document.location.pathname).toBe('/chats/1');
  });
});

test('Memories pressed at the list takes no focus at a later step', async () => {
  isDesktop = true;
  await openFromList();
  const link = column().getByRole('link', { name: 'Memories' });
  await press(link);
  link.focus();
  await press(link);
  await goBack();
  expect(document.location.pathname).toBe('/memories/7');
  expect(document.activeElement).toBe(link);
});

test('Memories in the drawer leads from a memory to a new list, and Back to the memory', async () => {
  await openFromList();
  const steps = history.length;
  // The drawer gives the focus back to its button as it closes.
  chatListButton().focus();
  const drawer = await openDrawer();
  await press(drawer.getByRole('link', { name: 'Memories' }));
  expect(drawerIsOpen()).toBe(false);
  expect(document.location.pathname).toBe('/memories');
  expect(history.length).toBe(steps + 1);
  expect(memoriesRegion().scrollTop).toBe(0);
  expect(document.activeElement).toBe(memoriesRegion());
  await goBack();
  expect(document.location.pathname).toBe('/memories/7');
  // The older of the two lists is still the one that the memory was opened from.
  await goBack();
  expectListAsLeft();
});

test('Memories in the column leads from a chat to the list, and adds no step there', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  const link = column().getByRole('link', { name: 'Memories' });
  link.focus();
  await press(link);
  expect(document.location.pathname).toBe('/memories');
  expect(document.activeElement).toBe(memoriesRegion());
  expect(column().getAllByRole('link', { current: 'page' })).toEqual([link]);
  const steps = history.length;
  await press(link);
  expect(history.length).toBe(steps);
});

const name = meetingPoint('a', 'Call me Robin');
const place = meetingPoint('b', 'Works from home on Mondays', ['Works from home on Fridays']);
const greeting = message('assistant', 'What should I call you?', { id: '20' });

/** Chat 1 is a meeting with an answer of the owner's, and so are the other chats. */
function openMeetings(points: Parameters<typeof chatMeeting>[0]) {
  api.readChat.mockResolvedValue(
    ok([greeting, message('user', 'Robin'), message('assistant', 'Hello Robin', { id: '21' })]),
  );
  meetingApi.readChatMeeting.mockResolvedValue(chatMeeting(points));
}

function pointList() {
  return screen.queryByRole('region', { name: 'What Gengar understood' });
}

/** The messages and the list, in their order. */
function shownInOrder() {
  const parts = document.querySelectorAll('.message-list-contents article, .point-list h2');
  return Array.from(parts, ({ textContent }) => textContent);
}

/** The reply 30 ends, and the server then has it with the message before. */
async function endMeetingReply(words = 'And your work?') {
  const before = await api.readChat('1');
  if (!before.ok) throw new Error('The chat is not there');
  const sendId = api.sendMessage.mock.lastCall?.[2] ?? null;
  const answer = message('user', 'I repair radios', { sendId });
  const reply = message('assistant', words, { id: '30', model: 'sonnet', costUsd: 0.02 });
  api.readChat.mockResolvedValue(ok([...before.value, answer, reply]));
  act(() => stream('30').onText(words));
  act(() => stream('30').onFinished({ status: 'done', saved: true }));
  await settle();
}

test('the point list of a meeting stands under its last message', async () => {
  openMeetings([name, place]);
  await openPage('/chats/1');
  expect(shownInOrder().at(-1)).toBe('What Gengar understood');
  const list = within(pointList() as HTMLElement);
  expect(list.getByRole('button', { name: 'Kept: Call me Robin' })).toBeDefined();
  expect(list.getByText('Works from home on Fridays')).toBeDefined();
  // Nothing has happened that is to be heard.
  expect(statusLine()).not.toContain('understood');
});

test('no point list shows in a normal chat or while it loads', async () => {
  await openPage('/chats/1');
  expect(document.querySelector('.point-list')).toBeNull();
  const give = holdNext(meetingApi.readChatMeeting);
  await goTo('/chats/2');
  await settle();
  expect(document.querySelector('.point-list, .point-list-problem')).toBeNull();
  await give(chatMeeting([name]));
  expect(pointList()).not.toBeNull();
});

test('a point list that did not load says so in a meeting alone', async () => {
  meetingApi.readChatMeeting.mockResolvedValue(noConnection);
  await openPage('/chats/1');
  expect(screen.queryByText('The points did not load.')).toBeNull();

  openMeetings([name]);
  meetingApi.readChatMeeting.mockResolvedValue(noConnection);
  await goTo('/chats/2');
  await settle();
  expect(screen.getByRole('alert').textContent).toBe('The points did not load.');
  meetingApi.readChatMeeting.mockResolvedValue(chatMeeting([name]));
  await press(screen.getByRole('button', { name: 'Try again' }));
  expect(screen.queryByText('The points did not load.')).toBeNull();
  expect(pointList()).not.toBeNull();
  expect(statusLine()).toBe('What Gengar understood: 1 point.');
});

test('the point list stands above a reply that runs, and under it once it has ended', async () => {
  openMeetings([name, place]);
  await openPage('/chats/1');
  const before = shownInOrder();
  await sendText('I repair radios');
  const working = ['YouI repair radios', 'GengarWorking'];
  expect(shownInOrder()).toEqual([...before, ...working]);
  const switchOfPlace = () => screen.getByRole('button', { name: `Kept: ${place.text}` });
  switchOfPlace().focus();

  const work = meetingPoint('c', 'Repairs old radios');
  const give = holdNext(meetingApi.readChatMeeting);
  await endMeetingReply();
  expect(shownInOrder().slice(0, before.length)).toEqual(before);
  await give(chatMeeting([place, work], '2'));
  expect(shownInOrder()).toEqual([
    ...before.slice(0, -1),
    'YouI repair radios',
    // Its words may still be on their way, the first one too.
    expect.stringMatching(/^Gengar(And|Working)/),
    'What Gengar understood',
  ]);
  expect(screen.queryByRole('button', { name: 'Kept: Call me Robin' })).toBeNull();
  expect(document.activeElement).toBe(switchOfPlace());
  expect(statusLine()).toBe('What Gengar understood: 2 points.');
});

test('the point list stands under the reply also when it is the same, with the left out points', async () => {
  openMeetings([name, place]);
  await openPage('/chats/1');
  await press(screen.getByRole('button', { name: 'Kept: Call me Robin' }));
  await sendText('I repair radios');
  screen.getByRole('button', { name: 'Keep: Call me Robin' }).focus();
  await endMeetingReply();
  expect(shownInOrder().at(-1)).toBe('What Gengar understood');
  const leftOut = screen.getByRole('button', { name: 'Keep: Call me Robin' });
  expect(document.activeElement).toBe(leftOut);
});

test('the point list stands with its heading in focus when the focused point is gone', async () => {
  openMeetings([name, place]);
  await openPage('/chats/1');
  await sendText('I repair radios');
  screen.getByRole('button', { name: 'Kept: Call me Robin' }).focus();
  meetingApi.readChatMeeting.mockResolvedValue(chatMeeting([place], '2'));
  await endMeetingReply();
  expect(document.activeElement?.textContent).toBe('What Gengar understood');
});

test('a point list that comes late changes only its own chat', async () => {
  openMeetings([name]);
  await openPage('/chats/1');
  await sendText('I repair radios');
  const give = holdNext(meetingApi.readChatMeeting);
  await endMeetingReply();
  meetingApi.readChatMeeting.mockResolvedValue(chatMeeting(null));
  await goTo('/chats/2');
  await settle();
  await give(chatMeeting([name, place], '2'));
  expect(pointList()).toBeNull();
  expect(statusLine()).not.toContain('understood');
});

test('what is left out goes with the delete of its chat', async () => {
  openMeetings([name]);
  await openPage('/chats/1');
  await press(screen.getByRole('button', { name: 'Kept: Call me Robin' }));
  const keysOfPoints = () => Object.keys(localStorage).filter((key) => key.includes('leftOut'));
  expect(keysOfPoints()).toHaveLength(1);
  await askToDelete();
  const answer = holdDelete();
  await pressDeleteInQuestion();
  expect(keysOfPoints()).toHaveLength(1);
  await answer(ok(undefined));
  expect(keysOfPoints()).toEqual([]);
});

test('what is left out goes too when the chat is found deleted', async () => {
  openMeetings([name]);
  await openPage('/chats/1');
  await press(screen.getByRole('button', { name: 'Kept: Call me Robin' }));
  api.readChat.mockResolvedValue(missing);
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
  await settle();
  expect(Object.keys(localStorage).filter((key) => key.includes('leftOut'))).toEqual([]);
});

function listButton(word: string | RegExp) {
  return within(pointList() as HTMLElement).getByRole('button', { name: word });
}

/** Opens chat 1 with a list that takes presses by now. */
async function openMeetingToSave(points = [name, place]) {
  holdClock();
  openMeetings(points);
  await openPage('/chats/1');
  await passTime();
}

const saveOfPoint = (id: string, text: string) =>
  memorySave(id, { replyId: '21', toolCallId: '9', text });

test('no press but the one on the button sends to save the points', async () => {
  await openMeetingToSave();
  for (const button of within(pointList() as HTMLElement).getAllByRole('button', {
    name: /^(Kept|Keep):/,
  })) {
    await press(button);
    await press(button);
    fireEvent.keyDown(button, { key: 'Enter' });
  }
  await sendText('I repair radios');
  await press(listButton('Save 2 points'));
  await endMeetingReply();
  expect(meetingApi.savePoints).not.toHaveBeenCalled();
});

test('save the points: one line takes the place of the list, and the lines in the reply come', async () => {
  await openMeetingToSave();
  await press(listButton('Kept: Call me Robin'));
  const button = listButton('Save 1 point');
  button.focus();
  const give = holdNext(meetingApi.savePoints);
  await press(button);
  await press(button);
  expect(meetingApi.savePoints.mock.calls).toEqual([['1', '1', ['b']]]);
  await passTime();
  expect(document.activeElement).toBe(listButton('Saving'));

  api.readMemorySaves.mockResolvedValue(ok([saveOfPoint('31', place.text)]));
  await give(ok({ savedCount: 1, isRepeat: false }));
  await settle();
  expect(pointList()).toBeNull();
  const line = document.querySelector('.point-list-saved');
  expect(line?.textContent).toBe('1 point saved. Memories');
  expect(document.activeElement).toBe(line);
  expect(statusLine()).toBe('1 point saved.');
  expect(screen.getByRole('button', { name: `Undo ${place.text}` })).toBeDefined();
  expect(Object.keys(localStorage).filter((key) => key.includes('leftOut'))).toEqual([]);

  await passTime();
  await press(within(line as HTMLElement).getByRole('link', { name: 'Memories' }));
  expect(document.location.pathname).toBe('/memories');
});

test('save the points: a tap right after the drawer has closed does not save', async () => {
  await openMeetingToSave();
  const drawer = await openDrawer();
  await passTime();
  await press(drawer.getByRole('link', { current: 'page' }));
  expect(drawerIsOpen()).toBe(false);
  await act(async () => void vi.advanceTimersByTime(250));
  await press(listButton('Save 2 points'));
  expect(meetingApi.savePoints).not.toHaveBeenCalled();
  await passTime();
  await press(listButton('Save 2 points'));
  expect(meetingApi.savePoints).toHaveBeenCalledOnce();
});

test('save the points: a newer list takes the place of the line, and the focus stays there', async () => {
  await openMeetingToSave();
  listButton('Save 2 points').focus();
  await press(listButton('Save 2 points'));
  meetingApi.readChatMeeting.mockResolvedValue(chatMeeting(null));
  await sendText('I repair radios');
  expect(document.querySelector('.point-list-saved')).not.toBeNull();
  meetingApi.readChatMeeting.mockResolvedValue(chatMeeting([place], '2'));
  document.querySelector<HTMLElement>('.point-list-saved')?.focus();
  await endMeetingReply();
  expect(document.querySelector('.point-list-saved')).toBeNull();
  expect(shownInOrder().at(-1)).toBe('What Gengar understood');
  expect(document.activeElement).toBe(messageList());
});

test('save the points of a reply that ended here: the status line tells of the save once', async () => {
  await openMeetingToSave();
  await sendText('I repair radios');
  await endMeetingReply();
  await passTime();
  const heard = followStatusLine();
  const ofReply = [saveOfPoint('31', name.text), saveOfPoint('32', place.text)];
  api.readMemorySaves.mockResolvedValue(ok(ofReply.map((one) => ({ ...one, replyId: '30' }))));
  await press(listButton('Save 2 points'));
  await passTime();
  expect(screen.getAllByRole('button', { name: /^Undo / })).toHaveLength(2);
  expect(heard.map(([words]) => words)).toEqual(['2 points saved.']);
});

test('save the points: what the owner types meanwhile keeps the focus', async () => {
  await openMeetingToSave();
  const give = holdNext(meetingApi.savePoints);
  await press(listButton('Save 2 points'));
  field().focus();
  await give(ok({ savedCount: 2, isRepeat: false }));
  expect(document.activeElement).toBe(field());
  expect(statusLine()).toBe('2 points saved.');
});

test('save the points: the line is there on return from the memories, and takes no focus', async () => {
  await openMeetingToSave();
  const give = holdNext(meetingApi.savePoints);
  await press(listButton('Save 2 points'));
  await goTo('/memories');
  await give(ok({ savedCount: 2, isRepeat: false }));
  await goBack();
  const line = document.querySelector('.point-list-saved');
  expect(line?.textContent).toBe('2 points saved. Memories');
  expect(document.activeElement).not.toBe(line);
  expect(statusLine()).toBe('2 points saved.');
});

test('save the points: a refused point says why, and its switch gets the focus', async () => {
  await openMeetingToSave();
  meetingApi.savePoints.mockResolvedValue(pointRefused('b'));
  listButton('Save 2 points').focus();
  const statusBefore = statusLine();
  await press(listButton('Save 2 points'));
  expect(screen.getByRole('alert').textContent).toMatch(/^Not saved: this point reads as a secret/);
  expect(document.activeElement).toBe(listButton(`Kept: ${place.text}`));
  expect(statusLine()).toBe(statusBefore);
  await passTime();
  await press(listButton(`Kept: ${place.text}`));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(listButton('Save 1 point').getAttribute('aria-disabled')).toBe('false');
});

test('save the points: the button that a reason has moved takes no press at once', async () => {
  await openMeetingToSave();
  meetingApi.savePoints.mockResolvedValue(pointRefused('b'));
  await press(listButton('Save 2 points'));
  await passTime();
  await press(listButton(`Kept: ${place.text}`));
  expect(screen.queryByRole('alert')).toBeNull();
  await press(listButton('Save 1 point'));
  expect(meetingApi.savePoints).toHaveBeenCalledOnce();
  await passTime();
  await press(listButton('Save 1 point'));
  expect(meetingApi.savePoints).toHaveBeenCalledTimes(2);
});

test('save the points: a newer list comes with the sentence of the server', async () => {
  await openMeetingToSave();
  meetingApi.savePoints.mockResolvedValue(NEWER_LIST);
  meetingApi.readChatMeeting.mockResolvedValue(chatMeeting([place], '2'));
  const reads = api.readChat.mock.calls.length;
  await press(listButton('Save 2 points'));
  await settle();
  const sentence = 'Not saved: a newer list has come. Read it, then save.';
  expect(statusLine()).toBe(sentence);
  const button = listButton('Save 1 point');
  const reason = document.getElementById(button.getAttribute('aria-describedby') ?? '');
  expect(reason?.textContent).toBe(sentence);
  // The messages that the list came with are not on this page yet.
  expect(api.readChat.mock.calls.length).toBeGreaterThan(reads);
});

test('a late answer to save changes only its own chat', async () => {
  await openMeetingToSave();
  const give = holdNext(meetingApi.savePoints);
  await press(listButton('Save 2 points'));
  await goTo('/chats/2');
  await settle();
  const before = [statusLine(), shownInOrder()];
  await give(ok({ savedCount: 2, isRepeat: false }));
  await settle();
  expect([statusLine(), shownInOrder()]).toEqual(before);
  expect(document.querySelector('.point-list-saved')).toBeNull();
});

test('a late answer to save is told once in a chat that was opened again', async () => {
  await openMeetingToSave();
  const give = holdNext(meetingApi.savePoints);
  await press(listButton('Save 2 points'));
  await goTo('/chats/2');
  await settle();
  await goTo('/chats/1');
  await settle();
  expect(listButton(/^Sav/).getAttribute('aria-disabled')).toBe('true');
  const heard = followStatusLine();
  await give(ok({ savedCount: 2, isRepeat: false }));
  await passTime();
  expect(heard.map(([words]) => words)).toEqual(['2 points saved.']);
  expect(document.querySelectorAll('.point-list-saved')).toHaveLength(1);
});

test('a new meeting has cost nothing until its first reply', async () => {
  holdClock();
  api.readChat.mockResolvedValue(ok([greeting]));
  meetingApi.readChatMeeting.mockResolvedValue(chatMeeting(null));
  await openPage('/chats/1');
  expect(fullnessControl().textContent).toBe('0% full');
  const sheet = await openContextSheet();
  expect(sheetRows().slice(0, 2)).toEqual([
    'Held by the model: Nothing yet',
    'Cost of its replies: $0.00',
  ]);
  expect(sheetRows().join()).not.toContain('Read from cache');
  await press(sheet.getByRole('button', { name: 'Close' }));
  await passTime();
  await sendText('I repair radios');
  await endMeetingReply();
  await openContextSheet();
  expect(sheetRows()).toContain('Cost of its replies: $0.02');
});

const IN_THE_LIST = 'The first meeting is in the chat list.';

/** From now on chat 40 is a meeting in which only Gengar has written. */
function serverHasMeeting(isFinished = false) {
  const others = chats.map((chat) => ({ ...chat }));
  const row = { ...shelf, id: '40', title: 'First meeting', firstWords: '', archivedAt: null };
  api.listChats.mockResolvedValue(ok([...others, row]));
  api.readChat.mockImplementation(async (chatId) =>
    ok([chatId === '40' ? greeting : message('user', `Question ${chatId}`)]),
  );
  meetingApi.readChatMeeting.mockImplementation(async (chatId) =>
    ok(chatId === '40' ? { isFinished, list: null } : null),
  );
  const unfinishedChatId = isFinished ? null : '40';
  const state = { isOpeningDue: false, unfinishedChatId, wasFinished: isFinished };
  meetingApi.readMeeting.mockResolvedValue(ok(state));
}

function meetingRow(list: List) {
  return list.getByRole('button', { name: /first meeting/ });
}

test('first meeting row: two presses in the drawer open one meeting and close the drawer', async () => {
  await openPage('/chats/1');
  const drawer = await openDrawer();
  const give = holdNext(meetingApi.startMeeting);
  expect(meetingRow(drawer).textContent).toBe('Start the first meeting');
  await press(meetingRow(drawer));
  await press(meetingRow(drawer));
  expect(drawerIsOpen()).toBe(true);
  expect(document.location.pathname).toBe('/chats/1');
  const push = vi.spyOn(history, 'pushState');
  serverHasMeeting();
  await give(ok('40'));
  await settle();
  expect(meetingApi.startMeeting).toHaveBeenCalledOnce();
  expect(drawerIsOpen()).toBe(false);
  expect(document.location.pathname).toBe('/chats/40');
  expect(push).toHaveBeenCalledOnce();
  expect(title()).toBe('First meeting');
  expect(shownMessages()).toEqual(['GengarWhat should I call you?']);
  expect(meetingRow(await openDrawer()).textContent).toBe('Carry on the first meeting');
});

test('first meeting row: it leads back to the open meeting from the memories', async () => {
  isDesktop = true;
  serverHasMeeting();
  await openPage('/chats/40');
  await goTo('/memories');
  await press(meetingRow(column()));
  expect(document.location.pathname).toBe('/chats/40');
  expect(statusLine()).not.toContain(IN_THE_LIST);
});

test.each<[string, () => Promise<unknown>]>([
  ['another chat', () => goTo('/chats/2')],
  ['the memories', () => goTo('/memories')],
  ['another view of the list', () => press(column().getByRole('button', { name: 'Archived' }))],
  ['a dialog', () => openMenu()],
])(
  'first meeting row: nothing opens once the owner is at %s, and that is said once',
  async (_, leave) => {
    isDesktop = true;
    await openPage('/chats/1');
    const give = holdNext(meetingApi.startMeeting);
    await press(meetingRow(column()));
    await leave();
    await settle();
    const address = document.location.pathname;
    serverHasMeeting();
    await give(ok('40'));
    await settle();
    expect(document.location.pathname).toBe(address);
    if (address === '/memories') await goTo('/chats/1');
    await settle();
    expect(ledgeNotice()).toBe(IN_THE_LIST);
    expect(timesSaid(IN_THE_LIST)).toBe(1);
  },
);

test('first meeting row: nothing opens after the drawer was closed, and the list has the chat', async () => {
  await openPage('/chats/1');
  const drawer = await openDrawer();
  const give = holdNext(meetingApi.startMeeting);
  await press(meetingRow(drawer));
  await press(drawerDialog());
  expect(drawerIsOpen()).toBe(false);
  serverHasMeeting();
  await give(ok('40'));
  await settle();
  expect(document.location.pathname).toBe('/chats/1');
  expect(ledgeNotice()).toBe(IN_THE_LIST);
  expect(column().getByRole('link', { name: /First meeting/ })).toBeDefined();
});

test('first meeting row: a failure is told over the foot until the drawer closes', async () => {
  await openPage('/chats/1');
  const drawer = await openDrawer();
  meetingApi.startMeeting.mockResolvedValueOnce(noConnection);
  await press(meetingRow(drawer));
  expect(drawer.getByRole('alert').textContent).toBe('The meeting did not open. Try again.');
  expect(drawerIsOpen()).toBe(true);
  await press(drawerDialog());
  expect((await openDrawer()).queryByRole('alert')).toBeNull();
});

test('first meeting row: its words are read at each look, as another tab may have changed them', async () => {
  isDesktop = true;
  await openPage('/chats/1');
  expect(meetingRow(column()).textContent).toBe('Start the first meeting');
  serverHasMeeting();
  await lookAtPage();
  expect(meetingRow(column()).textContent).toBe('Carry on the first meeting');
  serverHasMeeting(true);
  await openDrawer();
  expect(meetingRow(column()).textContent).toBe('Run the first meeting again');
});

test('first meeting row: a save changes its words, and an older read does not change them back', async () => {
  serverHasMeeting();
  await openMeetingToSave();
  const give = holdNext(meetingApi.readMeeting);
  await openDrawer();
  await press(drawerDialog());
  await passTime();
  const finished = { isOpeningDue: false, unfinishedChatId: null, wasFinished: true };
  meetingApi.readMeeting.mockResolvedValue(ok(finished));
  await press(listButton('Save 2 points'));
  expect(meetingRow(column()).textContent).toBe('Run the first meeting again');
  await give(ok({ ...finished, unfinishedChatId: '1', wasFinished: false }));
  expect(meetingRow(column()).textContent).toBe('Run the first meeting again');
});

test('first meeting row: nothing is said when the owner has opened the meeting meanwhile', async () => {
  isDesktop = true;
  serverHasMeeting();
  await openPage('/chats/1');
  const give = holdNext(meetingApi.startMeeting);
  await press(meetingRow(column()));
  await goTo('/chats/40');
  await settle();
  const heard = followStatusLine();
  await give(ok('40'));
  await settle();
  expect(document.location.pathname).toBe('/chats/40');
  expect(ledgeNotice()).toBeNull();
  expect(heard.join()).not.toContain(IN_THE_LIST);
});

test.each<[string, Answer<{ savedCount: number; isRepeat: boolean }>]>([
  ['late', ok({ savedCount: 2, isRepeat: false })],
  ['lost', noConnection],
])(
  'first meeting row: a save whose answer is %s changes its words after the owner has left',
  async (_, answer) => {
    isDesktop = true;
    serverHasMeeting();
    await openMeetingToSave();
    const give = holdNext(meetingApi.savePoints);
    await press(listButton('Save 2 points'));
    await goTo('/chats/2');
    await settle();
    const finished = { isOpeningDue: false, unfinishedChatId: null, wasFinished: true };
    meetingApi.readMeeting.mockResolvedValue(ok(finished));
    await give(answer);
    await settle();
    expect(meetingRow(column()).textContent).toBe('Run the first meeting again');
  },
);

test('first meeting row: a new chat that gets its address meanwhile is no other place', async () => {
  isDesktop = true;
  await openPage('/');
  const giveChat = holdNext(api.createChat);
  await sendText('Leeks?');
  const giveMeeting = holdNext(meetingApi.startMeeting);
  await press(meetingRow(column()));
  await giveChat(ok('3'));
  await settle();
  expect(document.location.pathname).toBe('/chats/3');
  serverHasMeeting();
  await giveMeeting(ok('40'));
  await settle();
  expect(document.location.pathname).toBe('/chats/40');
  expect(ledgeNotice()).toBeNull();
});

test('first meeting row: its words are read again once the meeting is found deleted', async () => {
  serverHasMeeting();
  await openPage('/chats/40');
  const reads = meetingApi.readMeeting.mock.calls.length;
  const none = { isOpeningDue: false, unfinishedChatId: null, wasFinished: false };
  meetingApi.readMeeting.mockResolvedValue(ok(none));
  api.sendMessage.mockResolvedValue(missing);
  await sendText('Robin');
  await settle();
  expect(goneSentence()).not.toBeNull();
  expect(meetingApi.readMeeting.mock.calls.length).toBeGreaterThan(reads);
  expect(meetingRow(column()).textContent).toBe('Start the first meeting');
});

test('first meeting row: its words are read again after a delete', async () => {
  serverHasMeeting();
  await openPage('/chats/40');
  expect(meetingRow(column()).textContent).toBe('Carry on the first meeting');
  const none = { isOpeningDue: false, unfinishedChatId: null, wasFinished: false };
  await askToDelete();
  meetingApi.readMeeting.mockResolvedValue(ok(none));
  await pressDeleteInQuestion();
  await settle();
  expect(meetingRow(column()).textContent).toBe('Start the first meeting');
});

function skipButton() {
  return document.querySelector<HTMLElement>('.skip-question-button');
}

function skipShows() {
  return skipButton()?.dataset.shown === 'true';
}

/** Opens the meeting, and waits until Skip takes a press. */
async function openMeetingToSkip() {
  holdClock();
  serverHasMeeting();
  await openPage('/chats/40');
  await passTime();
}

test('skip sends the words of the owner through the message box', async () => {
  await openMeetingToSkip();
  expect(skipShows()).toBe(true);
  expect(messageList().contains(skipButton())).toBe(true);
  const give = holdNext(api.sendMessage);
  skipButton()?.focus();
  await press(skipButton() as HTMLElement);
  await press(skipButton() as HTMLElement);
  expect(shownMessages().slice(1)).toEqual(['YouSkip this question.', 'GengarWorking']);
  expect(document.activeElement).toBe(messageList());
  expect(skipShows()).toBe(false);
  await give(ok('30'));
  await press(skipButton() as HTMLElement);
  expect(field().value).toBe('');
  expect(api.sendMessage.mock.calls.map(([id, text, , choice]) => [id, text, choice])).toEqual([
    ['40', 'Skip this question.', FIRST_CHOICE],
  ]);
});

test('skip that is not sent leaves its words in the box, and is away until that is empty', async () => {
  await openMeetingToSkip();
  api.sendMessage.mockResolvedValue(noConnection);
  await press(skipButton() as HTMLElement);
  await settle();
  expect(field().value).toBe('Skip this question.');
  expect(ledgeNotice()).toContain('Not sent');
  expect(skipShows()).toBe(false);
  fireEvent.change(field(), { target: { value: '' } });
  expect(skipShows()).toBe(true);
});

test('skip in a long meeting asks before another model reads it, as Send does', async () => {
  holdClock();
  serverHasMeeting();
  chatsHold(60_000);
  await openPage('/chats/40');
  await passTime();
  await choose('Opus', 'medium');
  await answerQuestion('Use Opus');
  await passTime();
  await press(skipButton() as HTMLElement);
  expect(api.sendMessage.mock.lastCall?.[1]).toBe('Skip this question.');
  expect(api.sendMessage.mock.lastCall?.[3]).toEqual({ model: 'opus', effort: 'medium' });
});

test('skip that fails after the owner has left waits in the box of the meeting', async () => {
  await openMeetingToSkip();
  const give = holdNext(api.sendMessage);
  await press(skipButton() as HTMLElement);
  await goTo('/chats/2');
  await settle();
  await give(noConnection);
  await settle();
  expect(field().value).toBe('');
  expect(skipButton()).toBeNull();
  await goTo('/chats/40');
  await settle();
  expect(field().value).toBe('Skip this question.');
  expect(skipShows()).toBe(false);
  expect(api.sendMessage).toHaveBeenCalledOnce();
});

test('skip that was tried with another model waits in the box, which says so', async () => {
  await openMeetingToSkip();
  api.sendMessage.mockResolvedValueOnce(noConnection);
  await press(skipButton() as HTMLElement);
  await settle();
  fireEvent.change(field(), { target: { value: '' } });
  await choose('Opus', 'high');
  await press(skipButton() as HTMLElement);
  expect(api.sendMessage).toHaveBeenCalledOnce();
  expect(field().value).toBe('Skip this question.');
  expect(ledgeNotice()).toBe(GOES_AGAIN);
  await press(screen.getByRole('button', { name: 'Send' }));
  expect(api.sendMessage.mock.lastCall?.[3]).toEqual(FIRST_CHOICE);
});

test('skip that was tried with the same model goes again at once', async () => {
  await openMeetingToSkip();
  api.sendMessage.mockResolvedValueOnce(noConnection);
  await press(skipButton() as HTMLElement);
  await settle();
  fireEvent.change(field(), { target: { value: '' } });
  await passTime();
  await press(skipButton() as HTMLElement);
  expect(api.sendMessage).toHaveBeenCalledTimes(2);
  const [first, again] = api.sendMessage.mock.calls;
  expect(again).toEqual(first);
});

test('skip goes with the first character or file in the box, also one from another tab', async () => {
  await openMeetingToSkip();
  fireEvent.change(field(), { target: { value: 'R' } });
  expect(skipShows()).toBe(false);
  await press(skipButton() as HTMLElement);
  expect(api.sendMessage).not.toHaveBeenCalled();
  fireEvent.change(field(), { target: { value: '' } });
  expect(skipShows()).toBe(true);
  const newValue = JSON.stringify({ text: 'Robin' });
  localStorage.setItem('gengar.draft.40', newValue);
  const event = { key: 'gengar.draft.40', oldValue: null, newValue };
  await act(async () => void window.dispatchEvent(new StorageEvent('storage', event)));
  expect(field().value).toBe('Robin');
  expect(skipShows()).toBe(false);
  fireEvent.change(field(), { target: { value: '' } });
  expect(skipShows()).toBe(true);
  const files = [new File(['{'], 'plan.json', { type: 'application/json' })];
  fireEvent.paste(field(), { clipboardData: { files, getData: () => '' } });
  expect(skipShows()).toBe(false);
});

test('skip is not there in a normal or finished chat, nor until the meeting is read', async () => {
  serverHasMeeting();
  await openPage('/chats/1');
  expect(skipButton()).toBeNull();
  const give = holdNext(meetingApi.readChatMeeting);
  await goTo('/chats/40');
  await settle();
  expect(skipButton()).toBeNull();
  await give(ok({ isFinished: true, list: null }));
  expect(skipButton()).toBeNull();
  await goTo('/chats/1');
  await settle();
  await goTo('/chats/40');
  await settle();
  expect(skipShows()).toBe(true);
  // An answer that comes late is of the chat that was left.
  await goTo('/chats/1');
  const giveLate = holdNext(meetingApi.readChatMeeting);
  await goTo('/chats/40');
  await goTo('/chats/2');
  await giveLate(ok({ isFinished: false, list: null }));
  await settle();
  expect(skipButton()).toBeNull();
});

test('skip gives way to a point list, and does not show before that is read', async () => {
  await openMeetingToSkip();
  await sendText('I repair radios');
  expect(skipShows()).toBe(false);
  const give = holdNext(meetingApi.readChatMeeting);
  act(() => stream('30').onText('Good.'));
  api.readChat.mockResolvedValue(
    ok([greeting, message('user', 'I repair radios'), message('assistant', 'Good.', { id: '30' })]),
  );
  act(() => stream('30').onFinished({ status: 'done', saved: true }));
  await settle();
  expect(skipButton()).not.toBeNull();
  expect(skipShows()).toBe(false);
  await give(chatMeeting([name]));
  expect(skipButton()).toBeNull();
  await passTime();
  await press(listButton('Save 1 point'));
  expect(document.querySelector('.point-list-saved')).not.toBeNull();
  expect(skipButton()).toBeNull();
});

const NOT_OPENED = 'Gengar would like to get to know you: see First meeting in the chat list.';
const OPENED = 'The first meeting has opened. Your other chats are in the chat list.';

/** The opening is due, and the claim waits for the answer that the test gives. */
function meetingIsDue() {
  const state = { isOpeningDue: true, unfinishedChatId: null, wasFinished: false };
  meetingApi.readMeeting.mockResolvedValue(ok(state));
  return holdNext(meetingApi.claimOpening);
}

test.each([
  ['the last chat', '1', '/chats/1'],
  ['the new chat', undefined, '/'],
])('opens by itself over %s, as a step from which Back leads there', async (_, last, before) => {
  isDesktop = true;
  if (last) localStorage.setItem('gengar.lastChat', last);
  const give = meetingIsDue();
  // Drops the steps ahead that an earlier Back has left.
  history.pushState(null, '', '/');
  await openPage('/');
  // Usable at once, with nothing said.
  expect(document.location.pathname).toBe(before);
  expect(field().disabled).toBe(false);
  expect(meetingApi.claimOpening).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(field());
  const steps = history.length;
  const heard = followStatusLine();
  serverHasMeeting();
  await give(ok('40'));
  await settle();
  expect(document.location.pathname).toBe('/chats/40');
  expect(history.length).toBe(steps + 1);
  expect(shownMessages()).toEqual(['GengarWhat should I call you?']);
  expect(skipShows()).toBe(true);
  expect(document.activeElement).toBe(field());
  expect(statusLine()).toBe(OPENED);
  expect(heard.filter(([words]) => words === OPENED)).toHaveLength(1);
  expect(ledgeNotice()).toBeNull();
  expect(column().getByRole('link', { name: /First meeting/ })).toBeDefined();
  history.back();
  await waitFor(() => expect(document.location.pathname).toBe(before));
  await settle();
  await lookAtPage();
  expect(document.location.pathname).toBe(before);
  expect(meetingApi.claimOpening).toHaveBeenCalledOnce();
});

test('opens by itself on a phone without a focus, so that no keyboard opens', async () => {
  const give = meetingIsDue();
  await openPage('/');
  serverHasMeeting();
  await give(ok('40'));
  await settle();
  expect(document.location.pathname).toBe('/chats/40');
  expect(document.activeElement).toBe(document.body);
});

test('opens by itself only where the page was loaded at the bare address', async () => {
  meetingIsDue();
  await openPage('/chats/1');
  expect(meetingApi.claimOpening).not.toHaveBeenCalled();
});

test('opens by itself only over an empty message box', async () => {
  createDrafts().write('new', { text: 'Leeks?' });
  meetingIsDue();
  await openPage('/');
  expect(field().value).toBe('Leeks?');
  expect(meetingApi.claimOpening).not.toHaveBeenCalled();
});

test.each<[string, () => Promise<unknown> | unknown]>([
  ['a press', () => press(document.querySelector('.message-list') ?? document.body)],
  ['a character', () => fireEvent.change(field(), { target: { value: 'L' } })],
  ['a turn of the wheel', () => fireEvent.wheel(document.body)],
])('opens by itself no more after %s, before the claim or after it', async (_, doIt) => {
  meetingIsDue();
  // The first of two reads, as in strict mode, is older than the second.
  holdNext(meetingApi.readMeeting);
  const giveRead = holdNext(meetingApi.readMeeting);
  const { unmount } = await openPage('/');
  await doIt();
  await giveRead(ok({ isOpeningDue: true, unfinishedChatId: null, wasFinished: false }));
  await lookAtPage();
  expect(meetingApi.claimOpening).not.toHaveBeenCalled();
  unmount();

  localStorage.clear();
  meetingApi.claimOpening.mockReset();
  const giveClaim = meetingIsDue();
  await openPage('/');
  expect(meetingApi.claimOpening).toHaveBeenCalledOnce();
  await doIt();
  serverHasMeeting();
  await giveClaim(ok('40'));
  await settle();
  expect(document.location.pathname).toBe('/');
  expect(ledgeNotice()).toBe(NOT_OPENED);
  expect(statusLine()).toBe(NOT_OPENED);
  expect(timesSaid(NOT_OPENED)).toBe(1);
  expect(column().getByRole('link', { name: /First meeting/ })).toBeDefined();
});

test('opens by itself in one tab alone, and the other says nothing', async () => {
  isDesktop = true;
  localStorage.setItem('gengar.lastChat', '1');
  const give = meetingIsDue();
  await openPage('/');
  serverHasMeeting();
  await give(await createMeetingApiFake().claimOpening());
  await settle();
  expect(document.location.pathname).toBe('/chats/1');
  expect(ledgeNotice()).toBeNull();
  expect(statusLine()).toBe('');
  expect(column().queryByRole('alert')).toBeNull();
  expect(meetingRow(column()).textContent).toBe('Carry on the first meeting');
});

describe('a run', () => {
  const RUN = '/loops/3/7';

  beforeEach(() => {
    loopsApi.readLoop.mockResolvedValue(ok(loop('3', { name: 'Disk \u202Eecaps' })));
    loopsApi.readRun.mockResolvedValue(ok(run({ chatId: '40' })));
  });

  test('its loop names it, and no message box, chat menu or New chat stands with it', async () => {
    await openPage(RUN);
    expect(title()).toBe('Disk [U+202E]ecaps');
    // The history of the browser gets no name of a loop.
    expect(document.title).toBe('Run – Gengar');
    expect(shownMessages()).toEqual(['GengarAnswer 40']);
    expect(document.activeElement).toBe(messageList());
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Menu for this chat' })).toBeNull();
    const bar = within(screen.getByRole('banner'));
    expect(bar.queryByRole('button', { name: 'New chat' })).toBeNull();
    // No chat is marked as open, as the run is none of the list.
    const current = column().getAllByRole('link', { current: 'page' });
    expect(current.map((one) => one.textContent)).toEqual(['Reminders and loops']);

    await press(bar.getByRole('button', { name: 'Back to loop' }));
    expect(document.location.pathname).toBe('/loops/3');
  });

  test('without the name of its loop it is called Run', async () => {
    loopsApi.readLoop.mockResolvedValue(noConnection);
    await openPage(RUN);
    expect(title()).toBe('Run');
  });

  test('the chat behind keeps what is typed, and is the chat last open', async () => {
    await openPage('/chats/1');
    fireEvent.change(field(), { target: { value: 'And in win' } });
    await goTo(RUN);
    expect(shownMessages()).toEqual(['GengarAnswer 40']);
    expect(localStorage.getItem('gengar.lastChat')).toBe('1');
    await goTo('/chats/1');
    expect(field().value).toBe('And in win');
    expect(shownMessages()).toEqual(['YouQuestion 1', 'GengarAnswer 1']);
    expect(document.activeElement).toBe(messageList());
  });

  test('an answer in the chat behind is said on return, and not over the run', async () => {
    await openPage('/chats/1');
    await sendText('And in winter?');
    await goTo(RUN);
    const heard = followStatusLine();
    act(() => stream('30').onFinished({ status: 'done', saved: true }));
    await settle();
    expect(heard).toEqual([]);
    await goTo('/chats/1');
    expect(heard.map(([said]) => said)).toEqual(['Reply finished']);
  });

  test('a step from one run to another shows the other', async () => {
    loopsApi.readRun.mockImplementation(async (_, id) => ok(run({ chatId: `4${id}` })));
    await openPage(RUN);
    expect(shownMessages()).toEqual(['GengarAnswer 47']);
    await goTo('/loops/3/8');
    expect(shownMessages()).toEqual(['GengarAnswer 48']);
    expect(document.activeElement).toBe(messageList());
  });

  test('a login that ended loads the page anew once, and is then told in the run', async () => {
    loopsApi.readRun.mockResolvedValue(loginEnded);
    const { unmount } = await openPage(RUN);
    expect(reload).toHaveBeenCalledOnce();
    expect(loginNotice()).toBeNull();
    unmount();
    await openPage(RUN);
    expect(reload).toHaveBeenCalledOnce();
    expect(within(messageList()).getByRole('alert').textContent).toBe('Your login has ended.');
  });

  test.each<[string, () => Promise<void>]>([
    ['Keep', () => press(question().getByRole('button', { name: 'Keep' }))],
    ['Delete', () => pressDeleteInQuestion()],
  ])('%s in a question that stays open gives it the focus', async (_, answer) => {
    isDesktop = true;
    await openPage('/chats/1');
    await askToDelete();
    await goTo(RUN);
    // As a browser leaves it when the pressed button goes with the question.
    (document.activeElement as HTMLElement).blur();
    await answer();
    expect(questionDialog()).toBeNull();
    expect(document.location.pathname).toBe(RUN);
    expect(document.activeElement).toBe(messageList());
  });
});

describe('the reminders', () => {
  function region() {
    return screen.getByRole('group', { name: 'Reminders' });
  }

  function link() {
    return column().getByRole('link', { name: 'Reminders and loops' });
  }

  test('their link opens them in the place of the chat', async () => {
    remindersApi.readReminders.mockResolvedValue(remindersList([electrician]));
    await openPage('/chats/1');
    await press(link());
    expect(document.location.pathname).toBe('/reminders');
    expect(document.activeElement).toBe(region());
    expect(title()).toBe('Reminders and loops');
    expect(document.title).toBe('Reminders – Gengar');
    expect(within(region()).getByText('Call the electrician')).toBeDefined();
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Messages' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Menu for this chat' })).toBeNull();
    expect(column().getAllByRole('link', { current: 'page' })).toEqual([link()]);
  });

  test('the device is sent from a chat, and turned off at the foot of the reminders', async () => {
    installPushBrowser({ permission: 'granted' }).subscribe(PUBLIC_KEY);
    try {
      remindersApi.readReminders.mockResolvedValue(remindersList([electrician]));
      await openPage('/chats/1');
      expect(pushApi.turnOnDevice).toHaveBeenCalledOnce();
      await press(link());
      await waitForButton();
      await press(within(region()).getByRole('button', { name: 'Turn off' }));
      expect(within(region()).getByText('This device gets no notifications.')).toBeDefined();
      expect(pushApi.turnOffDevice).toHaveBeenCalledOnce();
    } finally {
      removePushBrowser();
    }
  });

  test('their link leads from one reminder to the list, and the focus to what scrolls', async () => {
    remindersApi.readReminders.mockResolvedValue(remindersList([oven]));
    await openPage('/reminders/2');
    await press(link());
    expect(document.location.pathname).toBe('/reminders');
    expect(document.activeElement).toBe(region());
  });

  test('a login that ends over the open form loads nothing anew, and does once it is left', async () => {
    remindersApi.readReminders.mockResolvedValue(remindersList([plants]));
    await openPage('/reminders');
    await waitForButton();
    await press(within(region()).getByRole('button', { name: 'New reminder' }));
    const words = screen.getByLabelText<HTMLInputElement>('What');
    fireEvent.change(words, { target: { value: 'Repot the fern' } });
    remindersApi.readReminders.mockResolvedValue(loginEnded);
    await lookAtPage();
    expect(reload).not.toHaveBeenCalled();
    expect(words.value).toBe('Repot the fern');
    expect(within(region()).getByRole('alert').textContent).toBe(
      'Your login has ended. Logging in again drops what you typed here.',
    );
    // Where it stands open, its link leads nowhere and drops nothing.
    await press(link());
    expect(words.isConnected).toBe(true);

    await waitForButton();
    await press(within(region()).getByRole('button', { name: 'Cancel' }));
    await lookAtPage();
    expect(reload).toHaveBeenCalledOnce();
  });

  test('Back leads from the form to the open row, and from a chat past the form', async () => {
    async function goBack() {
      await act(async () => {
        history.back();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    }
    const newReminder = () => within(region()).getByRole('button', { name: 'New reminder' });
    const row = () => within(region()).getByRole('button', { name: 'Water the plants' });
    remindersApi.readReminders.mockResolvedValue(remindersList([plants]));
    await openPage('/chats/1');
    await goTo('/reminders');
    await waitForButton();
    await press(row());
    await waitForButton();
    await press(newReminder());
    await goBack();
    expect(screen.queryByRole('form', { name: 'New reminder' })).toBeNull();
    expect(row().getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(newReminder());

    await waitForButton();
    await press(newReminder());
    await press(backToChat());
    expect(document.location.pathname).toBe('/chats/1');
    await goBack();
    expect(history.state).toBeNull();
    expect(row()).toBeDefined();

    // Another address of the reminders is a new place, as always.
    await waitForButton();
    await press(newReminder());
    await goTo('/reminders/3');
    const isMarked = () => within(region()).getByRole('listitem').dataset.isMarked;
    expect(isMarked()).toBe('true');
    await goBack();
    expect(document.location.pathname).toBe('/reminders');
    expect(isMarked()).toBe('false');
    expect(history.state).toBeNull();
    await goBack();
    expect(document.location.pathname).toBe('/chats/1');
  });

  test.each<[string, string]>([
    ['a chat', '/chats/1'],
    ['the memories', '/memories'],
  ])('a step to them from %s reads them anew, over the list that is known', async (_, from) => {
    remindersApi.readReminders.mockResolvedValue(remindersList([electrician]));
    await openPage(from);
    const readsBefore = remindersApi.readReminders.mock.calls.length;
    const answer = holdNext(remindersApi.readReminders);
    await goTo('/reminders');
    expect(remindersApi.readReminders).toHaveBeenCalledTimes(readsBefore + 1);
    expect(within(region()).getByText('Call the electrician')).toBeDefined();
    await answer(remindersList([plants]));
    expect(within(region()).getByRole('listitem').textContent).toContain('Water the plants');
  });

  test.each(['/reminders', '/reminders/7'])(
    'loading %s puts the focus on what scrolls, and the skip link leads there',
    async (address) => {
      isDesktop = true;
      await openPage(address);
      expect(document.title).toBe('Reminders – Gengar');
      expect(document.activeElement).toBe(region());
      backToChat().focus();
      fireEvent.click(screen.getByRole('link', { name: 'Skip to the reminders' }));
      expect(document.activeElement).toBe(region());
    },
  );

  test.each<[string, () => Promise<unknown>]>([
    ['Back to chat', () => press(backToChat())],
    ["the browser's Back", () => goTo('/chats/1')],
  ])('the chat stays behind, with what is typed, left by %s', async (_, goOn) => {
    await openPage('/chats/1');
    const readsBefore = api.readChat.mock.calls.length;
    fireEvent.change(field(), { target: { value: 'And in win' } });
    await goTo('/reminders');
    await goOn();
    expect(document.location.pathname).toBe('/chats/1');
    expect(field().value).toBe('And in win');
    expect(shownMessages()).toEqual(['YouQuestion 1', 'GengarAnswer 1']);
    expect(document.activeElement).toBe(messageList());
    expect(api.readChat).toHaveBeenCalledTimes(readsBefore);
  });

  test('the chat stays behind also over a reload', async () => {
    const before = await openPage('/chats/1');
    fireEvent.change(field(), { target: { value: 'And in win' } });
    await goTo('/reminders');
    before.unmount();
    await openPage('/reminders');
    await press(backToChat());
    expect(title()).toBe('Repot the fern');
    expect(field().value).toBe('And in win');
  });

  test('Back to chat without a chat before opens the new chat', async () => {
    await openPage('/reminders');
    await press(backToChat());
    expect(document.location.pathname).toBe('/');
    expect(title()).toBe('New chat');
  });

  test('from the memories to the reminders and back the focus goes to each page', async () => {
    await openPage('/memories');
    // It stands on both pages, and would keep the focus.
    backToChat().focus();
    await goTo('/reminders');
    expect(document.activeElement).toBe(region());
    await press(column().getByRole('link', { name: 'Memories' }));
    expect(title()).toBe('Memories');
    expect(document.activeElement).toBe(memoriesRegion());
  });

  test('a meeting that starts at the memories opens no more once the owner is there', async () => {
    isDesktop = true;
    await openPage('/memories');
    const give = holdNext(meetingApi.startMeeting);
    await press(meetingRow(column()));
    await goTo('/reminders');
    serverHasMeeting();
    await give(ok('40'));
    await settle();
    expect(document.location.pathname).toBe('/reminders');
  });

  test('an answer that comes behind the reminders is said once, on return', async () => {
    await openPage('/chats/1');
    await sendText('And in winter?');
    await goTo('/reminders');
    const heard = followStatusLine();
    act(() => stream('30').onText('Keep it dry.'));
    act(() => stream('30').onFinished({ status: 'done', saved: true }));
    await settle();
    expect(heard).toEqual([]);
    await press(backToChat());
    expect(heard.map(([said]) => said)).toEqual(['Reply finished']);
  });

  test('a look reads them again, and a read that fails keeps them', async () => {
    remindersApi.readReminders.mockResolvedValue(remindersList([electrician]));
    await openPage('/reminders');
    remindersApi.readReminders.mockResolvedValue(noConnection);
    await lookAtPage();
    expect(within(region()).getByRole('alert').textContent).toBe('The reminders did not load.');
    expect(within(region()).getByText('Call the electrician')).toBeDefined();

    remindersApi.readReminders.mockResolvedValue(remindersList([plants]));
    await press(within(region()).getByRole('button', { name: 'Try again' }));
    expect(within(region()).queryByRole('alert')).toBeNull();
    expect(within(region()).getByRole('listitem').textContent).toContain('Water the plants');
    expect(document.activeElement).toBe(region());
  });

  test.each<[string, Answer<RemindersList>]>([
    ['the reminders', remindersList([electrician])],
    ['no connection', noConnection],
  ])('an answer after the page was left shows nothing and moves no focus: %s', async (_, late) => {
    await openPage('/reminders');
    remindersApi.readReminders.mockResolvedValue(noConnection);
    await lookAtPage();
    const answer = holdNext(remindersApi.readReminders);
    await press(within(region()).getByRole('button', { name: 'Try again' }));
    await press(backToChat());
    const heard = followStatusLine();
    field().focus();
    await answer(late);
    await settle();
    expect(heard).toEqual([]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Call the electrician')).toBeNull();
    expect(document.activeElement).toBe(field());
  });

  test('login ended: the page loads anew once, and then tells it in the place of the list', async () => {
    remindersApi.readReminders.mockResolvedValue(loginEnded);
    const { unmount } = await openPage('/reminders');
    expect(reload).toHaveBeenCalledOnce();
    expect(loginNotice()).toBeNull();
    unmount();
    await openPage('/reminders');
    expect(reload).toHaveBeenCalledOnce();
    expect(loginNotice()?.textContent).toBe('Your login has ended.');
    fireEvent.click(within(region()).getByRole('button', { name: 'Log in again' }));
    expect(reload).toHaveBeenCalledTimes(2);
  });

  test('a read that fails is not told in a chat', async () => {
    remindersApi.readReminders.mockResolvedValue(noConnection);
    await openPage('/chats/1');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(statusLine()).toBe('');
  });

  test('Done in the row that the address opened moves it, and the status line tells it until the page is left', async () => {
    remindersApi.readReminders.mockResolvedValue(remindersList([oven]));
    await openPage('/reminders/2');
    await waitForButton();
    const reminder = {
      ...oven,
      state: 'done',
      goneOnWords: 'Thu 7 Jan 2027, 18:04',
    } as const;
    remindersApi.markReminderDone.mockResolvedValue(ok({ reminder, wasDoneAlready: false }));
    remindersApi.readReminders.mockResolvedValue(remindersList([reminder]));
    await press(within(region()).getByRole('button', { name: 'Done, Look at the oven' }));
    expect(within(region()).getByText('Gone on Thu 7 Jan 2027, 18:04')).toBeDefined();
    expect(statusLine()).toBe('Done: Look at the oven');
    await press(backToChat());
    expect(statusLine()).toBe('');
  });

  describe('a message of the worker', () => {
    let worker: EventTarget;

    beforeEach(() => {
      worker = new EventTarget();
      // jsdom has none.
      Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true });
      remindersApi.readReminders.mockResolvedValue(remindersList([electrician, plants]));
    });

    afterEach(() => {
      // The page lets go of it before it is gone.
      cleanup();
      Reflect.deleteProperty(navigator, 'serviceWorker');
    });

    /** As the worker tells the page of a tap on a notification. */
    async function tap(data: unknown = { type: 'open-reminders', address: '/reminders/3' }) {
      await act(async () => void worker.dispatchEvent(new MessageEvent('message', { data })));
      await settle();
    }

    function rowOfAddress() {
      return within(region()).getByText('Water the plants').closest('li');
    }

    test('a message of the worker opens the row, and the chat keeps what is typed', async () => {
      await openPage('/chats/1');
      const readsBefore = api.readChat.mock.calls.length;
      fireEvent.change(field(), { target: { value: 'And in winter?' } });
      await tap();
      expect(document.location.pathname).toBe('/reminders/3');
      expect(rowOfAddress()?.dataset.isMarked).toBe('true');
      expect(document.activeElement).toBe(rowOfAddress());
      await press(backToChat());
      expect(title()).toBe('Repot the fern');
      expect(field().value).toBe('And in winter?');
      expect(api.readChat).toHaveBeenCalledTimes(readsBefore);
      expect(reload).not.toHaveBeenCalled();
    });

    test.each<[string, () => Promise<unknown>]>([
      ['the drawer', openDrawer],
      ['the menu of the chat', () => openMenu()],
      ['the question whether to delete', () => askToDelete()],
      ['a sheet', () => press(screen.getByRole('button', { name: /^Model and effort/ }))],
    ])('closes what lies over the page, and the row has the focus: %s', async (_, open) => {
      await openPage('/chats/1');
      await open();
      expect(document.querySelector('dialog[open]')).not.toBeNull();
      await tap();
      expect(document.querySelector('dialog[open]')).toBeNull();
      expect(document.activeElement).toBe(rowOfAddress());
    });

    test('keeps the correction that is typed at a memory', async () => {
      memoriesApi.readMemory.mockResolvedValue(ok(oneMemory('7')));
      await openPage('/memories/7');
      await typeCorrection('Waters bed 7 at night');
      await tap();
      expect(document.activeElement).toBe(rowOfAddress());
      await act(async () => {
        history.back();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(document.location.pathname).toBe('/memories/7');
      expect((await pressCorrect()).value).toBe('Waters bed 7 at night');
    });

    test('keeps the form that is open, and an ended login says what it would drop', async () => {
      await openPage('/reminders');
      await waitForButton();
      await press(within(region()).getByRole('button', { name: 'New reminder' }));
      fireEvent.change(screen.getByLabelText('What'), { target: { value: 'Oil the hinges' } });
      await tap();
      expect(screen.queryByRole('form')).toBeNull();
      expect(document.activeElement).toBe(rowOfAddress());

      remindersApi.readReminders.mockResolvedValue(loginEnded);
      await lookAtPage();
      expect(reload).not.toHaveBeenCalled();
      expect(within(region()).getByRole('alert').textContent).toContain('drops');
      await waitForButton();
      await press(within(region()).getByRole('button', { name: 'Go on with the new reminder' }));
      expect(screen.getByLabelText<HTMLInputElement>('What').value).toBe('Oil the hinges');
    });

    test('a tap for the list gives the focus to what scrolls', async () => {
      await openPage('/chats/1');
      await tap({ type: 'open-reminders', address: '/reminders' });
      expect(document.location.pathname).toBe('/reminders');
      expect(document.activeElement).toBe(region());
    });

    test.each([
      null,
      'open-reminders',
      { type: 'other', address: '/reminders/3' },
      { type: 'open-reminders' },
      { type: 'open-reminders', address: 7 },
    ])('of another shape changes nothing: %j', async (data) => {
      await openPage('/chats/1');
      await tap(data);
      expect(document.location.pathname).toBe('/chats/1');
    });
  });

  test.each([
    ['one', 'Show reminder', '7', '/reminders/7'],
    ['all', 'Reminders', undefined, '/reminders'],
  ])('a link of a line in the chat opens %s without loading anew', async (_, name, id, address) => {
    const changes = id ? {} : { status: 'interrupted', result: null };
    const toolCalls = [reminderStep('set', setAnswer, { textPosition: 4, ...changes })];
    api.readChat.mockResolvedValue(ok([message('assistant', 'Yes.', { toolCalls })]));
    await openPage('/chats/1');
    const readsBefore = api.readChat.mock.calls.length;
    fireEvent.change(field(), { target: { value: 'And in winter?' } });
    remindersApi.readReminders.mockResolvedValue(remindersList([{ ...electrician, id: '7' }]));
    await press(within(messageList()).getByRole('link', { name }));
    expect(document.location.pathname).toBe(address);
    const row = within(region()).getByText('Call the electrician').closest('li');
    expect(document.activeElement).toBe(id ? row : region());
    await press(backToChat());
    expect(field().value).toBe('And in winter?');
    expect(api.readChat).toHaveBeenCalledTimes(readsBefore);
  });

  describe('the way back to a chat that a link led out of', () => {
    const links = () => within(messageList()).getAllByRole('link', { name: 'Show reminder' });

    async function leaveByLastLink() {
      const toolCalls = [
        reminderStep('set', setAnswer, { textPosition: 4 }),
        reminderStep('set', setAnswer, { textPosition: 4, id: '92' }),
      ];
      api.readChat.mockResolvedValue(ok([message('assistant', 'Yes.', { toolCalls })]));
      remindersApi.readReminders.mockResolvedValue(remindersList([{ ...electrician, id: '7' }]));
      await openPage('/chats/1');
      expect(links()).toHaveLength(2);
      await press(links()[1] as HTMLElement);
      expect(document.location.pathname).toBe('/reminders/7');
    }

    test.each([
      ['Back to chat', () => press(backToChat())],
      ['Back', () => goBack()],
    ])('%s brings that link into view, with the focus', async (_name, goBackToChat) => {
      await leaveByLastLink();
      const shown = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mock.contexts;
      await goBackToChat();
      expect(document.activeElement).toBe(links()[1]);
      expect(shown.at(-1)).toBe(links()[1]);
    });

    test('a later press in the messages, or a way out of another place, leaves no link', async () => {
      await leaveByLastLink();
      await press(backToChat());
      await press(messageList());
      await goTo('/reminders');
      await press(backToChat());
      expect(document.activeElement).toBe(messageList());
    });

    test('a chat opened from the list begins at its end', async () => {
      isDesktop = true;
      await leaveByLastLink();
      const shown = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mock.contexts;
      const inList = column().getByRole('link', { name: /Repot the fern/ });
      fireEvent.click(inList);
      await settle();
      expect(links()).toHaveLength(2);
      expect(document.activeElement).not.toBe(links()[1]);
      expect(shown).not.toContain(links()[1]);
    });
  });

  test('a link of a line takes the notice of an ended login away, as any step to a page', async () => {
    const toolCalls = [reminderStep('set', setAnswer, { textPosition: 4 })];
    api.readChat.mockResolvedValue(ok([message('assistant', 'Yes.', { toolCalls })]));
    remindersApi.readReminders.mockResolvedValue(loginEnded);
    const before = await openPage('/chats/1');
    before.unmount();
    await openPage('/chats/1');
    expect(loginNotice()).not.toBeNull();
    remindersApi.readReminders.mockResolvedValue(remindersList([]));
    await press(within(messageList()).getByRole('link', { name: 'Show reminder' }));
    await press(backToChat());
    expect(loginNotice()).toBeNull();
  });
});

describe('the notice of reminders that reached no device', () => {
  const ONE = 'A reminder is due and did not reach you.Show reminders';
  const noDevice: Reminder = { ...electrician, sendResult: 'no_device' };
  const notDelivered: Reminder = { ...electrician, id: '8', sendResult: 'not_delivered' };

  function serverHas(...reminders: Reminder[]) {
    remindersApi.readReminders.mockResolvedValue(remindersList(reminders));
  }

  test.each(['/', '/chats/1', '/chats/2'])('one failed reminder: %s', async (address) => {
    serverHas(noDevice, plants);
    await openPage(address);
    expect(ledgeNotice()).toBe(ONE);
    expect(
      within(document.querySelector('.ledge') as HTMLElement).getByRole('alert'),
    ).toBeDefined();
    await waitForButton();
    await press(noticeButton('Show reminders'));
    expect(document.location.pathname).toBe('/reminders');
    expect(title()).toBe('Reminders and loops');
  });

  test('several', async () => {
    serverHas(noDevice, notDelivered, { ...noDevice, id: '9' }, electrician);
    await openPage('/chats/1');
    expect(ledgeNotice()).toBe('3 reminders are due and did not reach you.Show reminders');
  });

  test.each<[string, Reminder]>([
    ['done', { ...noDevice, state: 'done', goneOnWords: 'Thu 7 Jan 2027, 18:04' }],
    ['snoozed', { ...oven, sendResult: null }],
  ])('done meanwhile: %s', async (_, after) => {
    serverHas(noDevice);
    await openPage('/chats/1');
    field().focus();
    fireEvent.change(field(), { target: { value: 'And in winter?' } });
    expect(ledgeNotice()).toBe(ONE);
    serverHas(after);
    await lookAtPage();
    expect(ledgeNotice()).toBeNull();
    expect(field().value).toBe('And in winter?');
    expect(document.activeElement).toBe(field());
  });

  test('a read that fails shows nothing', async () => {
    serverHas(noDevice);
    await openPage('/chats/1');
    remindersApi.readReminders.mockResolvedValue(noConnection);
    await lookAtPage();
    expect(ledgeNotice()).toBeNull();
    serverHas(noDevice);
    await lookAtPage();
    expect(ledgeNotice()).toBe(ONE);
  });

  test.each<[string, () => Promise<unknown>, () => Promise<unknown>]>([
    ['the drawer', openDrawer, () => press(screen.getByRole('dialog', { name: 'Chat list' }))],
    ['a menu', openMenu, () => press(document.querySelector('.chat-menu') as HTMLElement)],
  ])('it does not come while %s shows, and one that stands there stays', async (_, open, leave) => {
    await openPage('/chats/1');
    await open();
    serverHas(noDevice);
    await lookAtPage();
    expect(ledgeNotice()).toBeNull();
    await leave();
    expect(ledgeNotice()).toBe(ONE);
    const alert = document.querySelector('.ledge-notice');
    await open();
    expect(ledgeNotice()).toBe(ONE);
    await leave();
    expect(document.querySelector('.ledge-notice')).toBe(alert);
  });

  test.each(['/memories', '/reminders'])('not at %s', async (address) => {
    serverHas(noDevice);
    await openPage('/chats/1');
    await goTo(address);
    expect(ledgeNotice()).toBeNull();
    await press(backToChat());
    expect(ledgeNotice()).toBe(ONE);
  });

  test('it comes within a minute while the owner writes, without a look', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await openPage('/chats/1');
    field().focus();
    fireEvent.change(field(), { target: { value: 'And in winter?' } });
    serverHas(noDevice);
    act(() => vi.advanceTimersByTime(60_000));
    await settle();
    expect(ledgeNotice()).toBe(ONE);
    expect(document.activeElement).toBe(field());
    expect(field().value).toBe('And in winter?');
  });

  test('one that goes at a look gives the focus of its button to the message box', async () => {
    serverHas(noDevice);
    await openPage('/chats/1');
    noticeButton('Show reminders').focus();
    serverHas();
    await lookAtPage();
    expect(ledgeNotice()).toBeNull();
    expect(document.activeElement).toBe(field());
  });

  test('one notice at a time', async () => {
    const standing = `${ARCHIVED}Put back`;
    api.listChats.mockResolvedValue(ok([...chats, shelf]));
    await openPage('/chats/4');
    expect(ledgeNotice()).toBe(standing);
    // It tells how the chat stands, and gives way.
    serverHas(noDevice);
    await lookAtPage();
    expect(ledgeNotice()).toBe(ONE);

    await goTo('/chats/1');
    api.sendMessage.mockResolvedValue(noConnection);
    await sendText('And in winter?');
    expect(ledgeNotice()).not.toBeNull();
    expect(ledgeNotice()).not.toContain('did not reach you');
    await waitForButton();
    fireEvent.change(field(), { target: { value: 'And in spring?' } });
    expect(ledgeNotice()).toBe(ONE);
    // A tap that was meant for the notice before it.
    await press(noticeButton('Show reminders'));
    expect(document.location.pathname).toBe('/chats/1');
  });

  test('once the chat was left by a link in it, its archive is no news and goes after', async () => {
    serverHas(noDevice);
    const toolCalls = [reminderStep('set', setAnswer, { textPosition: 4 })];
    api.readChat.mockResolvedValue(ok([message('assistant', 'Yes.', { toolCalls })]));
    await openPage('/chats/1');
    await archiveFromBar();
    expect(ledgeNotice()).toContain(ARCHIVED_HERE);
    await press(within(messageList()).getByRole('link', { name: 'Show reminder' }));
    await press(backToChat());
    expect(ledgeNotice()).toBe(ONE);
  });

  test('a chat that was put back in the list beside it holds the notice back no longer', async () => {
    isDesktop = true;
    serverHas(noDevice);
    api.listChats.mockResolvedValue(ok([...chats, shelf]));
    await openPage('/chats/4');
    await press(column().getByRole('button', { name: 'Archived' }));
    await press(rowMenu(column(), 'Paint the shelf'));
    await waitForButton();
    const menu = within(document.querySelector<HTMLElement>('.chat-menu[open]') as HTMLElement);
    await press(menu.getByRole('button', { name: 'Put back' }));
    await waitForButton();
    expect(column().getByText('Put back')).toBeDefined();
    expect(ledgeNotice()).toBe(ONE);
  });

  test('what came of Archive pressed in this chat goes first', async () => {
    serverHas(noDevice);
    await openPage('/chats/1');
    const answer = holdArchive();
    await archiveFromBar();
    expect(ledgeNotice()).toContain('Archiving');
    await answer(noConnection);
    expect(ledgeNotice()).toContain('Not archived');
    await press(noticeButton('Try again'));
    expect(ledgeNotice()).toContain(ARCHIVED_HERE);
    await waitForButton();
    await press(undoButton());
    expect(ledgeNotice()).toBe(ONE);
    // A second tap on Undo.
    await press(noticeButton('Show reminders'));
    expect(document.location.pathname).toBe('/chats/1');
  });
});

describe('the loops', () => {
  function region() {
    return screen.getByRole('group', { name: 'Loops' });
  }

  function button(name: string) {
    return within(region()).getByRole('button', { name });
  }

  beforeEach(() => {
    loopsApi.readLoops.mockResolvedValue(loopsList([loopRow('3', { name: 'Disk' })]));
  });

  test('their address shows them in the place of the chat, under the bar of reminders', async () => {
    await openPage('/loops');
    expect(title()).toBe('Reminders and loops');
    expect(document.title).toBe('Loops – Gengar');
    expect(document.activeElement).toBe(region());
    expect(screen.getByRole('link', { name: 'Skip to the loops' })).toBeDefined();
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Messages' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Menu for this chat' })).toBeNull();
    expect(within(region()).getByRole('link', { name: 'Disk' })).toBeDefined();
  });

  test('a row opens its loop, and Back returns to the row', async () => {
    loopsApi.readLoop.mockResolvedValue(ok(loop('3', { name: 'Disk' })));
    await openPage('/loops');
    await press(within(region()).getByRole('link', { name: 'Disk' }));
    expect(document.location.pathname).toBe('/loops/3');
    history.back();
    await waitFor(() => expect(document.location.pathname).toBe('/loops'));
    await wait(50);
    expect(document.activeElement).toBe(within(region()).getByRole('link', { name: 'Disk' }));
  });

  test('a saved new loop opens its page, and Back leads to the list', async () => {
    loopsApi.createLoop.mockResolvedValue(ok(loop('9', { name: 'Heap' })));
    loopsApi.readLoop.mockResolvedValue(ok(loop('9', { name: 'Heap' })));
    await openPage('/loops');
    await waitForButton();
    await press(button('New loop'));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Heap' } });
    fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'Look.' } });
    await waitForButton();
    await press(screen.getByRole('button', { name: 'Start loop' }));
    expect(document.location.pathname).toBe('/loops/9');
    expect(statusLine()).toBe('Loop started: Heap');
    history.back();
    await waitFor(() => expect(document.location.pathname).toBe('/loops'));
    await wait(50);
    expect(screen.queryByRole('form')).toBeNull();
  });

  /** Opens the form of a new loop, fills it and presses Start loop. */
  async function startLoop(name: string) {
    await waitForButton();
    await press(button('New loop'));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: name } });
    fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'Look.' } });
    await waitForButton();
    await press(screen.getByRole('button', { name: 'Start loop' }));
  }

  test('a loop saved after the page was left stands in the list that is opened again', async () => {
    let answer: (value: Answer<ReturnType<typeof loop>>) => void = () => {};
    loopsApi.createLoop.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await openPage('/loops');
    await startLoop('Heap');
    await goTo('/chats/1');
    await goTo('/loops');
    const rows = [loopRow('3', { name: 'Disk' }), loopRow('9', { name: 'Heap' })];
    loopsApi.readLoops.mockResolvedValue(loopsList(rows));
    await act(async () => answer(ok(loop('9', { name: 'Heap' }))));
    expect(within(region()).getByRole('link', { name: 'Heap' })).toBeDefined();
    // The form was laid aside with its press, and its list is in sight again.
    expect(statusLine()).toBe('Loop started: Heap');
    expect(button('New loop')).toBeDefined();
  });

  test('back from a new loop leads to no row of a loop opened before', async () => {
    loopsApi.readLoop.mockResolvedValue(ok(loop('3', { name: 'Disk' })));
    loopsApi.createLoop.mockResolvedValue(ok(loop('9', { name: 'Heap' })));
    await openPage('/loops');
    await press(within(region()).getByRole('link', { name: 'Disk' }));
    history.back();
    await waitFor(() => expect(document.location.pathname).toBe('/loops'));
    await wait(50);
    await startLoop('Heap');
    history.back();
    await waitFor(() => expect(document.location.pathname).toBe('/loops'));
    await wait(50);
    expect(document.activeElement).toBe(region());
  });

  test('after the form is left over an ended login no typed text is warned of', async () => {
    await openPage('/loops');
    await waitForButton();
    await press(button('New loop'));
    loopsApi.readLoops.mockResolvedValue(loginEnded);
    await lookAtPage();
    await waitForButton();
    await press(screen.getByRole('button', { name: 'Cancel' }));
    expect(within(region()).getByRole('alert').textContent).toBe('Your login has ended.');
  });

  test('a login that ends with one of two forms left loads nothing anew', async () => {
    await openPage('/loops');
    await waitForButton();
    await press(button('Change'));
    const dollars = screen.getByLabelText<HTMLInputElement>('Dollars a month for all loops');
    fireEvent.change(dollars, { target: { value: '12' } });
    await press(button('New loop'));
    await waitForButton();
    await press(screen.getByRole('button', { name: 'Cancel' }));
    loopsApi.readLoops.mockResolvedValue(loginEnded);
    await lookAtPage();
    expect(reload).not.toHaveBeenCalled();
    expect(dollars.value).toBe('12');

    await waitForButton();
    await press(button('Cancel'));
    await lookAtPage();
    expect(reload).toHaveBeenCalledOnce();
  });
});

describe('the two views of reminders and loops', () => {
  let worker: EventTarget;

  beforeEach(() => {
    worker = new EventTarget();
    // jsdom has none.
    Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true });
    remindersApi.readReminders.mockResolvedValue(remindersList([electrician, plants]));
    loopsApi.readLoops.mockResolvedValue(loopsList([loopRow('3', { name: 'Disk' })]));
    loopsApi.readLoop.mockResolvedValue(ok(loop('3', { name: 'Disk' })));
    loopsApi.readRuns.mockResolvedValue(ok({ runs: [runRow('7')], hasMore: false }));
    loopsApi.readRun.mockResolvedValue(ok(run({ chatId: '40' })));
  });

  afterEach(() => {
    // The page lets go of it before it is gone.
    cleanup();
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });

  /** As the worker tells the page of a tap on a notification. */
  async function tap(address: string) {
    const data = { type: 'open-reminders', address };
    await act(async () => void worker.dispatchEvent(new MessageEvent('message', { data })));
    await settle();
  }

  async function goBack(to: string) {
    history.back();
    await waitFor(() => expect(document.location.pathname).toBe(to));
    await wait(50);
  }

  function region(name: 'Reminders' | 'Loops') {
    return screen.getByRole('group', { name });
  }

  function view(name: string) {
    return within(document.querySelector('main') as HTMLElement).getByRole('link', { name });
  }

  function button(name: string) {
    return screen.getByRole('button', { name });
  }

  async function typeNewLoop(name: string) {
    await waitForButton();
    await press(button('New loop'));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: name } });
    fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'Look.' } });
  }

  test('each view is a step of the history, and keeps the focus on its link', async () => {
    await openPage('/reminders');
    expect(view('Reminders').getAttribute('aria-current')).toBe('page');
    view('Loops').focus();
    await press(view('Loops'));
    expect(document.location.pathname).toBe('/loops');
    expect(title()).toBe('Reminders and loops');
    expect(document.title).toBe('Loops – Gengar');
    expect(view('Loops').getAttribute('aria-current')).toBe('page');
    expect(document.activeElement).toBe(view('Loops'));
    expect(region('Loops').dataset.isSwitched).toBe('true');
    expect(screen.queryByRole('group', { name: 'Reminders' })).toBeNull();

    await goBack('/reminders');
    expect(region('Reminders').dataset.isSwitched).toBe('true');
    expect(document.activeElement).toBe(region('Reminders'));
  });

  test('a loop and its runs belong to the link in the foot of the chat list', async () => {
    isDesktop = true;
    for (const address of ['/loops', '/loops/3', '/loops/3/7']) {
      await openPage(address);
      const current = column().getByRole('link', { current: 'page' });
      expect(current.textContent).toBe('Reminders and loops');
      cleanup();
    }
  });

  test('an ended login is still told on the reminders once the quiet hours are closed', async () => {
    await openPage('/reminders');
    await waitForButton();
    await press(button('Set quiet hours'));
    pushApi.setQuietHours.mockResolvedValue(loginEnded);
    await waitForButton();
    await press(button('Save'));
    expect(screen.getAllByRole('alert')[0]?.textContent).toContain(
      'Logging in here drops what you typed.',
    );
    fireEvent.keyDown(button('Cancel'), { key: 'Escape' });
    await settle();
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('Your login has ended.');
    expect(screen.getByRole('button', { name: 'Log in again' })).toBeDefined();
  });

  test('a Turn off of the quiet hours with an ended login says so, with the way back in', async () => {
    const hours = { from: '22:00', to: '07:00' };
    pushApi.readPush.mockResolvedValue(
      ok({ publicKey: PUBLIC_KEY, hideWords: false, devicesOn: 1, quietHours: hours }),
    );
    await openPage('/reminders');
    await waitForButton();
    await press(button('New reminder'));
    fireEvent.change(screen.getByLabelText('What'), { target: { value: 'Oil the hinges' } });
    await tap('/loops/3');
    await goBack('/reminders');
    await waitForButton();
    pushApi.setQuietHours.mockResolvedValue(loginEnded);
    pushApi.readPush.mockResolvedValue(loginEnded);
    await press(button('Turn off, quiet hours'));
    expect(reload).not.toHaveBeenCalled();
    const words = screen.getAllByRole('alert').map((one) => one.textContent);
    expect(words).toContain('Not saved. Your login has ended.');
    expect(screen.getByRole('button', { name: 'Log in again' })).toBeDefined();
  });

  test('the part Notifications is one and the same on both, and leads from the line', async () => {
    installPushBrowser();
    pushApi.readPush.mockResolvedValue(
      ok({ publicKey: PUBLIC_KEY, hideWords: false, devicesOn: 0, quietHours: null }),
    );
    try {
      await openPage('/reminders');
      const words = () => document.querySelector('.reminder-notifications')?.textContent;
      const onReminders = words();
      await press(view('Loops'));
      await waitForButton();
      expect(words()).toBe(onReminders);
      const parts = within(region('Loops')).getAllByRole('heading', { level: 2 });
      expect(parts.at(-1)?.textContent).toBe('Notifications');
      const sentence = 'No device gets notifications. What loops say shows only here.';
      expect(within(region('Loops')).getByText(sentence)).toBeDefined();
      const [inLine, inPart] = screen.getAllByRole('button', { name: 'Turn on notifications' });
      await press(inLine as HTMLElement);
      expect(document.activeElement).toBe(inPart);
    } finally {
      cleanup();
      removePushBrowser();
    }
  });

  test.each(['/loops/3', '/loops/3/7', '/reminders/3'])(
    'a tap that leads to %s lays the form of a new loop aside',
    async (address) => {
      await openPage('/loops');
      await typeNewLoop('Heap');
      await tap(address);
      expect(document.location.pathname).toBe(address);
      expect(screen.queryByRole('form')).toBeNull();
      expect(screen.queryByRole('group', { name: 'Loops' })).toBeNull();
      expect(document.querySelector('[hidden]')?.contains(document.activeElement)).toBe(false);

      await goBack('/loops');
      await waitForButton();
      expect(screen.queryByRole('button', { name: 'New loop' })).toBeNull();
      await press(button('Go on with the new loop'));
      const name = screen.getByLabelText<HTMLInputElement>('Name');
      expect(name.value).toBe('Heap');
      expect(document.activeElement).toBe(name);
      await waitForButton();
      await press(button('Cancel'));
      expect(document.activeElement).toBe(button('New loop'));
      // The step back is taken later, and would else lead the next test away.
      await waitFor(() => expect(history.state).toBeNull());
    },
  );

  describe('the form on the page of a loop', () => {
    beforeEach(() => {
      loopsApi.readLoop.mockImplementation(async (id) => ok(loop(id, { name: `Loop ${id}` })));
      // A test before that held the clock leaves jsdom without frames.
      vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) =>
        window.setTimeout(() => frame(performance.now())),
      );
      vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));
    });

    // By its role, which one out of sight has not.
    const name = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Name' });

    async function typeEdit(text: string) {
      await waitForButton();
      await press(button('Edit'));
      fireEvent.change(name(), { target: { value: text } });
    }

    test.each(['/loops/5', '/loops/3/7', '/reminders/3'])(
      'a tap that leads to %s lays it aside, and it comes back at its own loop',
      async (address) => {
        await openPage('/loops/3');
        await typeEdit('Typed at 3');
        await tap(address);
        expect(document.location.pathname).toBe(address);
        expect(screen.queryByRole('form')).toBeNull();
        expect(screen.queryByRole('button', { name: /^Go on with/ })).toBeNull();
        await goBack('/loops/3');
        await waitForButton();
        await press(button('Go on with Edit'));
        expect(name().value).toBe('Typed at 3');
        expect(loopsApi.changeLoop).not.toHaveBeenCalled();
      },
    );

    test('two loops keep a form each, and a form that goes leaves the other in its place', async () => {
      await openPage('/loops/3');
      await typeEdit('Typed at 3');
      await tap('/loops/5');
      expect(button('Edit')).toBeDefined();
      await typeEdit('Typed at 5');
      await tap('/loops/3');
      await waitForButton();
      await press(button('Go on with Edit'));
      expect(name().value).toBe('Typed at 3');
      // The pages keep their order, as one that is moved loses its focus and its place.
      const pages = () =>
        [...document.querySelectorAll<HTMLElement>('main [aria-label="Loop"]')].map((one) =>
          one.hidden ? 'kept' : 'shown',
        );
      expect(pages()).toEqual(['shown', 'kept']);
      await waitForButton();
      await press(button('Cancel'));
      expect(document.activeElement).toBe(button('Edit'));
      expect(pages()).toEqual(['shown', 'kept']);
      await waitFor(() => expect(history.state).toBeNull());
      await tap('/loops/5');
      // Without a form the page of loop 3 is not kept.
      expect(pages()).toEqual(['shown']);
      await waitForButton();
      await press(button('Go on with Edit'));
      expect(name().value).toBe('Typed at 5');
    });

    test('from a run of the same loop the focus goes to its row', async () => {
      await openPage('/loops/3');
      await typeEdit('Typed at 3');
      await tap('/loops/3/7');
      await press(button('Back to loop'));
      await wait(50);
      expect(document.activeElement?.getAttribute('href')).toBe('/loops/3/7');
      expect(button('Go on with Edit')).toBeDefined();
    });

    test('a press that is answered at another page is not told there', async () => {
      await openPage('/loops/3');
      await typeEdit('Typed at 3');
      await tap('/loops/3');
      await waitForButton();
      const answer = holdNext(loopsApi.pauseLoop);
      await press(button('Pause'));
      await tap('/loops/5');
      const heard = followStatusLine();
      await answer(ok(loop('3', { state: 'paused', pauseReason: 'owner' })));
      await settle();
      expect(heard).toEqual([]);
    });

    test('a press that is answered late leaves the way back to a run of another loop', async () => {
      loopsApi.readRuns.mockImplementation(async (id) =>
        ok({ runs: [runRow(id === '5' ? '8' : '7')], hasMore: false }),
      );
      await openPage('/loops/3');
      await typeEdit('Typed at 3');
      await tap('/loops/3');
      await waitForButton();
      const answer = holdNext(loopsApi.pauseLoop);
      await press(button('Pause'));
      await tap('/loops/5/8');
      await answer(ok(loop('3', { state: 'paused', pauseReason: 'owner' })));
      await settle();
      await press(button('Back to loop'));
      await wait(50);
      expect(document.activeElement?.getAttribute('href')).toBe('/loops/5/8');
    });

    test('a tap to the same loop gives the focus to what scrolls', async () => {
      await openPage('/loops/3');
      await typeEdit('Typed at 3');
      name().focus();
      await tap('/loops/3');
      expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Loop' }));
    });
  });

  test('a tap on a notification of a loop lays the form of a reminder aside', async () => {
    await openPage('/reminders');
    await waitForButton();
    await press(button('New reminder'));
    fireEvent.change(screen.getByLabelText('What'), { target: { value: 'Oil the hinges' } });
    await tap('/loops/3');
    expect(screen.queryByRole('form')).toBeNull();
    await goBack('/reminders');
    await waitForButton();
    await press(button('Go on with the new reminder'));
    expect(screen.getByLabelText<HTMLInputElement>('What').value).toBe('Oil the hinges');
  });

  test('a form laid aside is at risk of a new login, also in a chat, until it is closed', async () => {
    await openPage('/loops');
    await typeNewLoop('Heap');
    await tap('/loops/3');
    loopsApi.readLoop.mockResolvedValue(loginEnded);
    await lookAtPage();
    expect(reload).not.toHaveBeenCalled();
    // The form is not in sight here either.
    expect(screen.getByRole('alert').textContent).toContain(
      'drops the loop or reminder you began.',
    );

    await press(backToChat());
    api.listChats.mockResolvedValue(loginEnded);
    await lookAtPage();
    expect(reload).not.toHaveBeenCalled();
    expect(loginNotice()?.textContent).toContain(
      'Your login has ended. Logging in here drops the loop or reminder you began. To keep it, log in from another tab and come back.',
    );

    await goTo('/loops');
    await waitForButton();
    await press(button('Go on with the new loop'));
    await waitForButton();
    await press(button('Cancel'));
    await lookAtPage();
    expect(reload).toHaveBeenCalledOnce();
  });

  test('a loop saved while its form is laid aside opens nothing and is in the list', async () => {
    const answer = holdNext(loopsApi.createLoop);
    await openPage('/loops');
    await typeNewLoop('Heap');
    await waitForButton();
    await press(button('Start loop'));
    await tap('/loops/3');
    const rows = [loopRow('3', { name: 'Disk' }), loopRow('9', { name: 'Heap' })];
    loopsApi.readLoops.mockResolvedValue(loopsList(rows));
    const focused = document.activeElement;
    await answer(ok(loop('9', { name: 'Heap' })));
    await settle();
    expect(document.location.pathname).toBe('/loops/3');
    expect(document.activeElement).toBe(focused);
    expect(statusLine()).toBe('');
    await goBack('/loops');
    expect(button('New loop')).toBeDefined();
    expect(view('Heap')).toBeDefined();
  });

  test('a press that is answered while its page is out of sight is told at no other page', async () => {
    remindersApi.readReminders.mockResolvedValue(remindersList([oven]));
    await openPage('/reminders');
    await waitForButton();
    await press(button('New reminder'));
    await tap('/reminders/2');
    await waitForButton();
    const answer = holdNext(remindersApi.markReminderDone);
    await press(button('Done, Look at the oven'));
    await tap('/loops/3');
    const heard = followStatusLine();
    const reminder = { ...oven, state: 'done', goneOnWords: 'Thu 7 Jan 2027, 18:04' } as const;
    await answer(ok({ reminder, wasDoneAlready: false }));
    await settle();
    expect(heard).toEqual([]);
    expect(statusLine()).toBe('');
  });

  test('what the status line told of a press goes with its page, also where that is kept', async () => {
    remindersApi.readReminders.mockResolvedValue(remindersList([oven]));
    await openPage('/reminders');
    await waitForButton();
    await press(button('New reminder'));
    await tap('/reminders/2');
    await waitForButton();
    const reminder = { ...oven, state: 'done', goneOnWords: 'Thu 7 Jan 2027, 18:04' } as const;
    remindersApi.markReminderDone.mockResolvedValue(ok({ reminder, wasDoneAlready: false }));
    await press(button('Done, Look at the oven'));
    expect(statusLine()).toBe('Done: Look at the oven');
    await tap('/loops/3');
    expect(statusLine()).toBe('');
  });

  test('a loop saved while its form is laid aside over the list stands there at once', async () => {
    const answer = holdNext(loopsApi.createLoop);
    await openPage('/loops');
    await typeNewLoop('Heap');
    await waitForButton();
    await press(button('Start loop'));
    await tap('/loops');
    expect(button('Go on with the new loop')).toBeDefined();
    const rows = [loopRow('3', { name: 'Disk' }), loopRow('9', { name: 'Heap' })];
    loopsApi.readLoops.mockResolvedValue(loopsList(rows));
    await answer(ok(loop('9', { name: 'Heap' })));
    await settle();
    expect(document.location.pathname).toBe('/loops');
    expect(view('Heap')).toBeDefined();
    expect(button('New loop')).toBeDefined();
    expect(statusLine()).toBe('Loop started: Heap');
  });

  test('a step to either list reads anew how notifications stand', async () => {
    await openPage('/chats/1');
    for (const address of ['/reminders', '/loops']) {
      const readsBefore = pushApi.readPush.mock.calls.length;
      await goTo(address);
      await settle();
      expect(pushApi.readPush).toHaveBeenCalledTimes(readsBefore + 1);
    }
  });

  test('an ended login names both a correction and a form that wait', async () => {
    memoriesApi.readMemory.mockResolvedValue(ok(oneMemory('7')));
    await openPage('/memories/7');
    await typeCorrection('Waters bed 7 at night');
    await goTo('/loops');
    await typeNewLoop('Heap');
    await press(backToChat());
    api.listChats.mockResolvedValue(loginEnded);
    await lookAtPage();
    expect(loginNotice()?.textContent).toContain(
      'Logging in here drops what you typed and the loop or reminder you began. To keep them, log in from another tab and come back.',
    );
  });

  const openedForms: [string, string, string, string][] = [
    ['a new loop', '/loops', 'New loop', 'the new loop'],
    ['Edit of a loop', '/loops/3', 'Edit', 'Edit'],
    ['a new reminder', '/reminders', 'New reminder', 'the new reminder'],
    ['Edit of a reminder', '/reminders/3', 'Edit', 'Edit'],
  ];
  const firstField = () => screen.getByRole<HTMLInputElement>('textbox', { name: /^(Name|What)$/ });

  /** Opens a form at its address, with a chat behind it. */
  async function openFormOver(address: string, word: string) {
    isDesktop = true;
    remindersApi.readReminders.mockResolvedValue(remindersList([plants]));
    await openPage('/chats/1');
    await goTo(address);
    await waitForButton();
    await press(button(word));
  }

  const waysOut: [string, () => Promise<unknown>][] = [
    ['Back to chat', () => press(backToChat())],
    ['a chat of the list', () => press(column().getByRole('link', { name: /Build a kite/ }))],
    ['New chat', () => press(column().getByRole('button', { name: 'New chat' }))],
    ['the memories', () => press(column().getByRole('link', { name: 'Memories' }))],
  ];

  test.each(openedForms.flatMap((form) => waysOut.map((way) => [...form, ...way] as const)))(
    '%s (%s) is laid aside by another step: %s, %s, %s',
    async (_form, address, word, goOn, _way, leave) => {
      await openFormOver(address, word);
      fireEvent.change(firstField(), { target: { value: 'Typed' } });
      await leave();
      expect(document.location.pathname).not.toBe(address);
      expect(screen.queryByRole('form')).toBeNull();
      expect(screen.queryByRole('button', { name: /^Go on with/ })).toBeNull();

      await goTo(address);
      await waitForButton();
      await press(button(`Go on with ${goOn}`));
      expect(firstField().value).toBe('Typed');
      expect(loopsApi.createLoop).not.toHaveBeenCalled();
      expect(loopsApi.changeLoop).not.toHaveBeenCalled();
      expect(remindersApi.createReminder).not.toHaveBeenCalled();
      expect(remindersApi.changeReminder).not.toHaveBeenCalled();
    },
  );

  test.each(openedForms)(
    '%s (%s) in which nothing was changed is dropped',
    async (_, address, word) => {
      // The first limit of a new loop is lowered to that of all, which is no change of the owner's.
      const list = loopsList([loopRow('3', { name: 'Disk' })]).value;
      loopsApi.readLoops.mockResolvedValue(ok({ ...list, all: { ...list.all, limitUsd: 3 } }));
      await openFormOver(address, word);
      const before = firstField().value;
      // What was typed and taken out again is no change either.
      fireEvent.change(firstField(), { target: { value: 'Typed' } });
      fireEvent.change(firstField(), { target: { value: before } });
      await press(backToChat());
      expect(document.querySelector('main [hidden]')).toBeNull();
      await goTo(address);
      await waitForButton();
      expect(button(word)).toBeDefined();
    },
  );

  test.each(openedForms)(
    'an ended login in a chat names the form that waits: %s (%s)',
    async (_, address, word) => {
      await openFormOver(address, word);
      fireEvent.change(firstField(), { target: { value: 'Typed' } });
      await press(backToChat());
      api.listChats.mockResolvedValue(loginEnded);
      await lookAtPage();
      expect(loginNotice()?.textContent).toContain(
        'Logging in here drops the loop or reminder you began. To keep it,',
      );
    },
  );

  test('the link in the foot of the chat list lays the form of a loop aside', async () => {
    await openFormOver('/loops/3', 'Edit');
    fireEvent.change(firstField(), { target: { value: 'Typed' } });
    await press(column().getByRole('link', { name: 'Reminders and loops' }));
    expect(document.location.pathname).toBe('/reminders');
    await goTo('/loops/3');
    await waitForButton();
    await press(button('Go on with Edit'));
    expect(firstField().value).toBe('Typed');
  });

  test('a page that is kept behind a chat reads nothing and leaves the chat its focus', async () => {
    await openFormOver('/loops/3', 'Edit');
    fireEvent.change(firstField(), { target: { value: 'Typed' } });
    firstField().focus();
    await goTo('/chats/1');
    expect(document.activeElement).toBe(messageList());
    const reads = loopsApi.readLoop.mock.calls.length;
    await lookAtPage();
    expect(loopsApi.readLoop).toHaveBeenCalledTimes(reads);
    expect(screen.queryByRole('group', { name: 'Loop' })).toBeNull();
  });

  test('a refused save of a reminder is told once its page is there again', async () => {
    remindersApi.readReminders.mockResolvedValue(remindersList([plants]));
    await openPage('/reminders/3');
    await waitForButton();
    await press(button('Edit'));
    fireEvent.change(firstField(), { target: { value: 'Oil the hinges' } });
    await waitForButton();
    const answer = holdNext(remindersApi.changeReminder);
    await press(button('Save changes'));
    await tap('/loops/3');
    await answer({
      ok: false,
      failure: { kind: 'refused', status: 400, sentence: 'This time has passed.', body: {} },
    });
    await settle();
    expect(screen.queryByText(/Not saved/)).toBeNull();
    await goBack('/reminders/3');
    const strip = document.querySelector('.reminders-page-strip');
    expect(strip?.textContent?.replaceAll('\u00a0', ' ')).toBe('Not saved: Oil the hinges');
    // Another address of the reminders begins without it, as always.
    await goTo('/reminders');
    expect(screen.queryByText(/Not saved/)).toBeNull();
  });

  test('a loop that is saved late is told at no other page, though the list is kept', async () => {
    const answer = holdNext(loopsApi.createLoop);
    await openPage('/loops');
    await typeNewLoop('Heap');
    await waitForButton();
    await press(button('Start loop'));
    await goBack('/loops');
    await typeNewLoop('Disks');
    await tap('/loops/3');
    const heard = followStatusLine();
    await answer(ok(loop('9', { name: 'Heap' })));
    await settle();
    expect(heard).toEqual([]);
  });

  test('the words of an ended login follow the limit for all loops', async () => {
    await openPage('/loops');
    await waitForButton();
    await press(button('Change'));
    loopsApi.readLoops.mockResolvedValue(loginEnded);
    await lookAtPage();
    const words = () => within(region('Loops')).getByRole('alert').textContent;
    expect(words()).toContain('Logging in here drops what you typed. To keep it');
    await waitForButton();
    await press(button('Cancel'));
    expect(words()).toBe('Your login has ended.');
    await waitForButton();
    await press(button('Change'));
    expect(words()).toContain('Logging in here drops what you typed. To keep it');
    await act(async () => void fireEvent.keyDown(screen.getByRole('form'), { key: 'Escape' }));
    expect(words()).toBe('Your login has ended.');
  });

  test('Back to chat from the page of a loop that a run led to opens the chat', async () => {
    await openPage('/chats/1');
    await tap('/loops/3/7');
    expect(title()).toBe('Disk');
    await press(button('Back to loop'));
    await press(backToChat());
    expect(document.location.pathname).toBe('/chats/1');
    expect(title()).toBe('Repot the fern');
    expect(localStorage.getItem('gengar.lastChat')).toBe('1');
  });
});

describe('the way back from a run to its row', () => {
  beforeEach(() => {
    loopsApi.readLoop.mockResolvedValue(ok(loop('3')));
    const rows = ['9', '7'].map((id) => runRow(id, { timeLine: `Run ${id}` }));
    loopsApi.readRuns.mockResolvedValue(ok({ runs: rows, hasMore: false }));
    loopsApi.readRun.mockResolvedValue(ok(run({ chatId: '40' })));
    // A test before that held the clock leaves jsdom without frames.
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) =>
      window.setTimeout(() => frame(performance.now())),
    );
    vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));
  });

  function row(id: string) {
    return screen.getByRole('link', { name: `Run ${id}` });
  }

  /** The row gets the focus a frame after the page is drawn. */
  async function backToLoop() {
    await press(screen.getByRole('button', { name: 'Back to loop' }));
    await wait(50);
  }

  /** As the browser's Back does it. */
  async function browserBack(to: string) {
    history.back();
    await waitFor(() => expect(document.location.pathname).toBe(to));
    await wait(50);
  }

  test('also when the run was reached again by the browser', async () => {
    await openPage('/loops/3');
    await press(row('7'));
    await backToLoop();
    await browserBack('/loops/3/7');
    await browserBack('/loops/3');

    expect(document.activeElement).toBe(row('7'));
  });

  test('is of the run that is left, not of the one that was pressed', async () => {
    await openPage('/loops/3');
    await press(row('7'));
    await goTo('/loops/3/9');
    await backToLoop();

    expect(document.activeElement).toBe(row('9'));
  });

  test('also after the page was loaded at the run', async () => {
    await openPage('/loops/3/7');
    await backToLoop();

    expect(document.activeElement).toBe(row('7'));
  });

  test('is forgotten once the loop and its runs are left', async () => {
    await openPage('/loops/3/7');
    await goTo('/chats/1');
    await goTo('/loops/3');
    await wait(50);

    expect(document.activeElement).not.toBe(row('7'));
  });
});

describe('the links of a loop line in the chat', () => {
  beforeEach(() => {
    loopsApi.readLoop.mockResolvedValue(ok(loop('7')));
    loopsApi.readRuns.mockResolvedValue(ok({ runs: [], hasMore: false }));
  });

  function chatWithLoops(...toolCalls: ToolCall[]) {
    api.readChat.mockResolvedValue(ok([message('assistant', 'Yes.', { toolCalls })]));
  }

  function link(name: string) {
    return within(messageList()).getByRole('link', { name });
  }

  test('Show loop opens the loop without loading anew, and what is typed stays', async () => {
    chatWithLoops(loopStep('make', madeAnswer, { textPosition: 4 }));
    await openPage('/chats/1');
    const readsBefore = api.readChat.mock.calls.length;
    fireEvent.change(field(), { target: { value: 'And at night?' } });
    await press(link('Show loop'));
    expect(document.location.pathname).toBe('/loops/7');
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Loop' }));
    await press(backToChat());
    expect(document.activeElement).toBe(link('Show loop'));
    expect(field().value).toBe('And at night?');
    expect(api.readChat).toHaveBeenCalledTimes(readsBefore);
  });

  test('Loops of a line that was cut off leads to all of them', async () => {
    chatWithLoops(loopStep('make', {}, { textPosition: 4, status: 'interrupted', result: null }));
    await openPage('/chats/1');
    await press(link('Loops'));
    expect(document.location.pathname).toBe('/loops');
  });

  test('a press takes the notice of an ended login away, as any step to a page', async () => {
    chatWithLoops(loopStep('make', madeAnswer, { textPosition: 4 }));
    remindersApi.readReminders.mockResolvedValue(loginEnded);
    const before = await openPage('/chats/1');
    before.unmount();
    await openPage('/chats/1');
    expect(loginNotice()).not.toBeNull();
    remindersApi.readReminders.mockResolvedValue(remindersList([]));
    await press(link('Show loop'));
    await press(backToChat());
    expect(loginNotice()).toBeNull();
  });

  test('a press settles a failed archive of the chat, as any step to a page', async () => {
    chatWithLoops(loopStep('make', madeAnswer, { textPosition: 4 }));
    api.archiveChat.mockResolvedValue(noConnection);
    await openPage('/chats/1');
    await archiveFromBar();
    expect(ledgeNotice()).toContain('Not archived');
    await press(link('Show loop'));
    await press(backToChat());
    expect(ledgeNotice()).toBeNull();
  });
});
