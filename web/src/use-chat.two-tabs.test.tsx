import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createDrafts } from './drafts.ts';
import type { Answer, ChatMessage, Drafts, ReplyStreamListener } from './types.ts';
import { useChat } from './use-chat.ts';

const noConnection: Answer<never> = { ok: false, failure: { kind: 'no-connection' } };

/** A request waits for the test to let it reach the server, and then to give its answer back. */
type Request = {
  tab: Tab;
  kind: 'read' | 'create' | 'send' | 'stop';
  reach(): Answer<unknown>;
  settle(answer: Answer<unknown>): void;
  answer: Answer<unknown> | undefined;
  isSettled: boolean;
};

type FakeStream = {
  tab: Tab;
  replyId: string;
  listener: ReplyStreamListener;
  isClosed: boolean;
  isLost: boolean;
};

type StorageListener = { tab: Tab; listener: (event: StorageEvent) => void };

type Tab = {
  chatId: string | undefined;
  readonly now: ReturnType<typeof useChat>;
  goTo(chatId?: string): void;
  close(): void;
};

let chats: Map<string, ChatMessage[]>;
let isShuttingDown = false;
let requests: Request[] = [];
let streams: FakeStream[] = [];
let storageListeners: StorageListener[] = [];
let storageEvents: { from: Tab | undefined; event: StorageEvent }[] = [];
let writingTab: Tab | undefined;
let tabs: Tab[] = [];
let lastId = 0;
let sendIdsMade = 0;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  chats = new Map();
  isShuttingDown = false;
  requests = [];
  streams = [];
  storageListeners = [];
  storageEvents = [];
  tabs = [];
  lastId = 0;
  sendIdsMade = 0;
  giveEachTabItsStorageEvents();
});

afterEach(() => {
  for (const tab of tabs) tab.close();
  expect(storageListeners).toHaveLength(0);
  expect(streams.filter(({ isClosed }) => !isClosed)).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** A browser tells a change of the storage to every tab but the one that made it. */
function giveEachTabItsStorageEvents() {
  const { addEventListener, removeEventListener } = window;
  vi.spyOn(window, 'addEventListener').mockImplementation((...given: unknown[]) => {
    const [name, listener] = given as [string, StorageListener['listener']];
    if (name !== 'storage') Reflect.apply(addEventListener, window, given);
    else if (writingTab) storageListeners.push({ tab: writingTab, listener });
  });
  vi.spyOn(window, 'removeEventListener').mockImplementation((...given: unknown[]) => {
    const [name, listener] = given;
    if (name !== 'storage') Reflect.apply(removeEventListener, window, given);
    storageListeners = storageListeners.filter((known) => known.listener !== listener);
  });

  const { setItem, removeItem } = Storage.prototype;
  function noteChange(key: string, change: () => void) {
    const oldValue = localStorage.getItem(key);
    change();
    const newValue = localStorage.getItem(key);
    if (oldValue === newValue) return;
    const event = new StorageEvent('storage', { key, oldValue, newValue });
    storageEvents.push({ from: writingTab, event });
  }
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key, value) =>
    noteChange(key, () => setItem.call(localStorage, key, value)),
  );
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation((key) =>
    noteChange(key, () => removeItem.call(localStorage, key)),
  );
}

function tellStorageEvents() {
  for (let next = storageEvents.shift(); next; next = storageEvents.shift()) {
    const { from, event } = next;
    const others = storageListeners.filter(({ tab }) => tab !== from);
    act(() => {
      for (const { listener } of others) listener(event);
    });
  }
}

// The server's own rules, as in server/src/routes.ts and server/src/store.ts

function refused(status: number, sentence: string): Answer<never> {
  return { ok: false, failure: { kind: 'refused', status, sentence } };
}

function ok<Value>(value: Value): Answer<Value> {
  return { ok: true, value };
}

function nextId() {
  lastId += 1;
  return `${lastId}`;
}

function message(role: ChatMessage['role'], text: string, sendId: string | null): ChatMessage {
  return {
    id: nextId(),
    role,
    text,
    status: role === 'assistant' ? 'running' : null,
    error: null,
    lastEventNumber: role === 'assistant' ? 0 : null,
    sendId,
    createdAt: '2026-01-05T09:30:00.000Z',
  };
}

function createChat() {
  const chatId = nextId();
  chats.set(chatId, []);
  return ok(chatId);
}

function readChat(chatId: string) {
  const messages = chats.get(chatId);
  if (!messages) return refused(404, 'This chat does not exist');
  return ok(messages.map((stored) => ({ ...stored })));
}

function storeMessage(chatId: string, text: string, sendId: string) {
  if (isShuttingDown) return refused(503, 'The server is shutting down');
  const messages = chats.get(chatId);
  if (!messages) return refused(404, 'This chat does not exist');
  const repeated = messages.findIndex((stored) => stored.sendId === sendId);
  if (repeated !== -1) {
    if (messages[repeated]?.text !== text) return refused(409, 'This sendId was already used');
    return ok(messages[repeated + 1]?.id);
  }
  if (messages.some(({ status }) => status === 'running')) return refused(409, 'Already running');
  const answer = message('assistant', '', null);
  messages.push(message('user', text, sendId), answer);
  return ok(answer.id);
}

function endReply(replyId: string, status: 'done' | 'stopped') {
  const answer = storedMessages().find(({ id }) => id === replyId);
  if (answer?.status !== 'running') return refused(409, 'This reply is not running');
  answer.status = status;
  return ok(undefined);
}

function storedMessages() {
  return [...chats.values()].flat();
}

function storedTexts() {
  return storedMessages()
    .filter(({ role }) => role === 'user')
    .map(({ text }) => text);
}

// The tabs

function createTab(chatId?: string): Tab {
  const own = createDrafts();
  /** Notes which tab uses the storage, so that the others are told. */
  function asThisTab<Result>(use: () => Result): Result {
    writingTab = tab;
    try {
      return use();
    } finally {
      writingTab = undefined;
    }
  }
  const drafts: Drafts = {
    read: (key) => own.read(key),
    write: (key, draft) => asThisTab(() => own.write(key, draft)),
    clear: (key) => asThisTab(() => own.clear(key)),
    follow: (key, listener) => asThisTab(() => own.follow(key, listener)),
    keepMadeChat: (made, tried) => asThisTab(() => own.keepMadeChat(made, tried)),
    madeChat: (sendId) => own.madeChat(sendId),
    textsTriedIn: (made) => own.textsTriedIn(made),
    forgetTriedText: (sendId) => asThisTab(() => own.forgetTriedText(sendId)),
    forgetMadeChat: (made) => asThisTab(() => own.forgetMadeChat(made)),
    isStorageLost: () => own.isStorageLost(),
  };

  function ask(kind: Request['kind'], reach: Request['reach']) {
    // biome-ignore lint/suspicious/noExplicitAny: one queue holds the answers of every route
    return new Promise<Answer<any>>((resolve) => {
      requests.push({ tab, kind, reach, settle: resolve, answer: undefined, isSettled: false });
    });
  }

  const options: Parameters<typeof useChat>[1] = {
    api: {
      checkLogin: () => Promise.reject(new Error('Only the stream checks the login')),
      listChats: () => Promise.reject(new Error('Only the chat list reads the chats')),
      readChat: (id) => ask('read', () => readChat(id)),
      createChat: () => ask('create', createChat),
      sendMessage: (id, text, sendId) => ask('send', () => storeMessage(id, text, sendId)),
      stopReply: (replyId) => ask('stop', () => endReply(replyId, 'stopped')),
    },
    openReplyStream(replyId, _after, listener) {
      const stream = { tab, replyId, listener, isClosed: false, isLost: false };
      streams.push(stream);
      return () => {
        stream.isClosed = true;
      };
    },
    drafts,
    newSendId() {
      sendIdsMade += 1;
      return `send-${sendIdsMade}`;
    },
    onChatCreated: (made) => tab.goTo(made),
    onLoginEnded: () => {},
  };

  const tab: Tab = {
    chatId,
    get now() {
      return view.result.current;
    },
    goTo(next?: string) {
      tab.chatId = next;
      view.rerender({ id: next });
    },
    close: () => view.unmount(),
  };
  const view = renderHook((props: { id: string | undefined }) => useChat(props.id, options), {
    initialProps: { id: chatId },
  });
  tabs.push(tab);
  return tab;
}

/** One thing that happens, with all that follows from it at once. */
async function step(happen: () => void) {
  await act(async () => happen());
  tellStorageEvents();
  // A stream that is connected tells the end of its reply.
  for (const { id, status } of storedMessages()) {
    if (status !== 'done' && status !== 'stopped') continue;
    for (const stream of streams) {
      if (stream.replyId !== id || stream.isClosed || stream.isLost) continue;
      act(() => stream.listener.onFinished({ status, saved: true }));
    }
  }
  tellStorageEvents();
}

const type = (tab: Tab, text: string) => step(() => tab.now.setText(text));

const send = (tab: Tab) =>
  step(() => {
    tab.now.send();
  });

function reachServer(request: Request) {
  request.answer = request.reach();
}

function giveAnswer(request: Request, answer: Answer<unknown>) {
  request.isSettled = true;
  request.settle(answer);
}

function waiting(tab: Tab, kind: Request['kind']) {
  const found = requests.find(
    (request) => request.tab === tab && request.kind === kind && !request.isSettled,
  );
  if (!found) throw new Error(`No ${kind} request is waiting`);
  return found;
}

async function answer(tab: Tab, kind: Request['kind']) {
  const request = waiting(tab, kind);
  await step(() => {
    if (!request.answer) reachServer(request);
    giveAnswer(request, request.answer ?? noConnection);
  });
}

async function answerAll() {
  for (let next = requests.find(isWaiting); next; next = requests.find(isWaiting)) {
    await answer(next.tab, next.kind);
  }
}

function isWaiting({ isSettled }: Request) {
  return !isSettled;
}

function shown(tab: Tab) {
  return tab.now.messages.filter(({ role }) => role === 'user').map(({ text }) => text);
}

async function openTwoTabs(text: string) {
  chats.set('7', []);
  const first = createTab('7');
  const second = createTab('7');
  await answerAll();
  await type(first, text);
  return { first, second };
}

test('the text of one tab shows in the other, and once sent leaves both', async () => {
  const { first, second } = await openTwoTabs('Leeks?');
  expect(second.now.text).toBe('Leeks?');
  await send(second);
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?', sendId: 'send-1' });
  await answer(second, 'send');
  await answerAll();
  for (const tab of [first, second]) {
    expect(tab.now.text).toBe('');
    expect(tab.now.phase).toBe('running');
    expect(shown(tab)).toEqual(['Leeks?']);
  }
});

test('a text tried in one tab keeps its sendId in the other', async () => {
  const { first, second } = await openTwoTabs('Leeks?');
  await send(second);
  await type(first, 'Leeks? ');
  await type(first, 'Leeks?');
  await send(first);
  await answerAll();
  expect(storedTexts()).toEqual(['Leeks?']);
  expect(first.now).toMatchObject({ text: '', phase: 'running' });
  expect(second.now).toMatchObject({ text: '', phase: 'running' });
});

test('a tab with a text of its own keeps it', async () => {
  chats.set('7', []);
  localStorage.setItem('gengar.draft.7', JSON.stringify({ text: 'Rice?' }));
  const tab = createTab('7');
  await answerAll();
  const event = new StorageEvent('storage', {
    key: 'gengar.draft.7',
    oldValue: JSON.stringify({ text: 'Leeks?' }),
    newValue: null,
  });
  storageEvents.push({ from: undefined, event });
  await step(() => {});
  expect(tab.now.text).toBe('Rice?');
  expect(requests.filter(isWaiting)).toHaveLength(0);
});

test('a notice stays when only the ids of the text change, and goes with the text', async () => {
  const { first, second } = await openTwoTabs('Leeks?');
  isShuttingDown = true;
  await send(first);
  await answer(first, 'send');
  expect(first.now.notice).toBeDefined();
  await type(second, 'Leeks');
  await type(second, 'Leeks?');
  expect(first.now).toMatchObject({ text: 'Leeks?', notice: undefined });
  await send(first);
  await answer(first, 'send');
  await step(() => createDraftsOfAnotherTab('7', { text: 'Leeks?', sendId: 'send-other' }));
  expect(first.now.notice).toBeDefined();
});

function createDraftsOfAnotherTab(key: string, draft: { text: string; sendId: string }) {
  createDrafts().write(key, draft);
}

test('a change made elsewhere during a send is taken over once its answer is there', async () => {
  const { first, second } = await openTwoTabs('Leeks?');
  isShuttingDown = true;
  await send(first);
  await type(second, 'Leeks and rice?');
  expect(first.now).toMatchObject({ text: 'Leeks?', phase: 'sending' });
  await answer(first, 'send');
  expect(first.now).toMatchObject({ text: 'Leeks and rice?', phase: 'idle', notice: undefined });

  isShuttingDown = false;
  await send(first);
  await type(second, 'And pie?');
  await answer(first, 'send');
  expect(shown(first)).toEqual(['Leeks and rice?']);
  expect(first.now.text).toBe('And pie?');
  expect(second.now.text).toBe('And pie?');
});

test('a change made elsewhere while the owner was at another chat is taken over', async () => {
  const { first, second } = await openTwoTabs('Leeks?');
  isShuttingDown = true;
  await send(first);
  await step(() => first.goTo());
  await type(second, 'Leeks and rice?');
  await step(() => first.goTo('7'));
  await answer(first, 'send');
  expect(first.now).toMatchObject({ text: 'Leeks and rice?', phase: 'idle' });
});

test('a message of the other tab shows also when this one sends before its load', async () => {
  chats.set('7', []);
  const second = createTab('7');
  await answerAll();
  await type(second, 'Leeks?');
  await send(second);
  // Loads before the message reaches the server.
  const first = createTab('7');
  await answer(first, 'read');
  await answer(second, 'send');
  await step(() => endReply(storedMessages()[1]?.id ?? '', 'done'));
  expect(first.now.text).toBe('');
  await type(first, 'Rice?');
  await send(first);
  await answerAll();
  expect(shown(first)).toEqual(['Leeks?', 'Rice?']);
});

test('a message both tabs send is one, also when the slower tab gets no answer', async () => {
  const { first, second } = await openTwoTabs('Leeks?');
  await send(first);
  await send(second);
  await answer(first, 'send');
  const lost = waiting(second, 'send');
  await step(() => giveAnswer(lost, noConnection));
  await answerAll();
  expect(storedTexts()).toEqual(['Leeks?']);
  expect(second.now).toMatchObject({ text: '', phase: 'running', notice: undefined });
  expect(shown(second)).toEqual(['Leeks?']);
});

test('a new chat made in one tab takes the other tab along', async () => {
  const first = createTab();
  const second = createTab();
  await type(first, 'Leeks?');
  await send(first);
  await send(second);
  await answer(first, 'create');
  await answer(first, 'send');
  await answerAll();
  expect(storedTexts()).toEqual(['Leeks?']);
  expect(second.chatId).toBe(first.chatId);
  expect(shown(second)).toEqual(['Leeks?']);
  expect(localStorage.getItem('gengar.draft.new')).toBeNull();

  // From here on both follow the text of the made chat.
  await type(first, 'And rice?');
  expect(second.now.text).toBe('And rice?');
});

test('the made chat known from another tab is used, and left when it is gone', async () => {
  const first = createTab();
  const second = createTab();
  isShuttingDown = true;
  await type(first, 'Leeks?');
  await send(first);
  await answerAll();
  const [made] = chats.keys();
  await send(second);
  expect(requests.filter(({ kind }) => kind === 'create')).toHaveLength(1);
  await answerAll();
  isShuttingDown = false;
  chats.clear();
  await send(second);
  await answerAll();
  expect(createDrafts().read('new')).toEqual({ text: 'Leeks?' });
  await send(first);
  await answerAll();
  expect(storedTexts()).toEqual(['Leeks?']);
  expect(first.chatId).not.toBe(made);
});

test('a storage cleared as a whole gets the text back', async () => {
  const { first } = await openTwoTabs('Leeks?');
  localStorage.clear();
  storageEvents.push({ from: undefined, event: new StorageEvent('storage', { key: null }) });
  await step(() => {});
  expect(first.now.text).toBe('Leeks?');
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?' });
});

/** The same numbers in every run. */
function createRandom(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
}

/** Two texts that meet in a made chat are joined by a line break. */
function textsIn(text: string) {
  return [text, ...text.split('\n')];
}

test.each([11, 22, 33, 44, 55, 66])(
  'no message is lost, or paid for twice, in a random order of events (seed %d)',
  async (seed) => {
    const random = createRandom(seed);
    const pick = <Item,>(items: Item[]): Item | undefined => items[random(items.length)];
    const history: string[] = [];
    // What the owner wrote and did not replace by another text.
    const written = new Set<string>();
    const lettersToTakeBack = new Map<Tab, string>();
    let textsMade = 0;
    chats.set('7', []);
    lastId = 7;
    const open = [createTab(), createTab()];

    async function write(tab: Tab, text: string) {
      for (const replaced of textsIn(tab.now.text)) written.delete(replaced);
      if (text !== '') written.add(text);
      await type(tab, text);
    }

    async function takeStep(index: 0 | 1, action: number) {
      const tab = open[index];
      if (!tab) return;
      const isReadOnly = tab.now.phase === 'sending';
      const request = pick(requests.filter((each) => !each.isSettled || !each.answer));
      const running = storedMessages().filter(({ status }) => status === 'running');
      const stream = pick(streams.filter(({ isClosed }) => !isClosed));

      if (action < 10 && !isReadOnly) {
        textsMade += 1;
        lettersToTakeBack.delete(tab);
        await write(tab, `Question ${textsMade}`);
      } else if (action < 14 && !isReadOnly && tab.now.text !== '') {
        const text = `${tab.now.text}!`;
        // Words the owner sees in the list would be written again on purpose.
        if (!shown(tab).includes(text)) {
          lettersToTakeBack.set(tab, tab.now.text);
          await write(tab, text);
        }
      } else if (action < 24 && !isReadOnly) {
        const text = lettersToTakeBack.get(tab);
        lettersToTakeBack.delete(tab);
        if (text && tab.now.text === `${text}!` && !shown(tab).includes(text)) {
          await write(tab, text);
        }
      } else if (action < 26 && !isReadOnly) {
        await write(tab, '');
      } else if (action < 42) {
        await send(tab);
      } else if (action < 46) {
        lettersToTakeBack.delete(tab);
        const next = pick([undefined, ...chats.keys()]);
        await step(() => tab.goTo(next));
      } else if (action < 48) {
        lettersToTakeBack.delete(tab);
        // Nothing answers a page that is gone, but what it sent may still reach the server.
        tab.close();
        for (const each of requests) if (each.tab === tab) each.isSettled = true;
        await step(() => {
          open[index] = createTab(tab.chatId);
        });
      } else if (action < 50) {
        isShuttingDown = random(5) === 0;
      } else if (action < 56) {
        for (const { id } of running) await step(() => endReply(id, 'done'));
      } else if (action < 58) {
        await step(() => {
          tab.now.stop();
        });
      } else if (action < 62 && stream) {
        stream.isLost = !stream.isLost;
        const { listener, isLost } = stream;
        await step(() => listener.onConnection(!isLost));
      } else if (action < 66) {
        await step(() => vi.advanceTimersByTime(3_000));
      } else if (action < 72 && request && !request.isSettled) {
        await step(() => giveAnswer(request, noConnection));
      } else if (action < 82 && request && !request.answer) {
        reachServer(request);
        await step(() => {});
      } else if (request && !request.isSettled) {
        await answer(request.tab, request.kind);
      }
    }

    function check() {
      const stored = storedTexts();
      const keptDrafts = Object.keys(localStorage)
        .filter((key) => key.startsWith('gengar.draft.'))
        .map((key) => createDrafts().read(key.slice('gengar.draft.'.length)).text);
      const places = [...stored, ...open.map(({ now }) => now.text), ...keptDrafts].flatMap(
        textsIn,
      );
      const lost = [...written].filter((text) => !places.includes(text));
      const sendIds = storedMessages().flatMap(({ sendId }) => sendId ?? []);
      const problems = {
        lost,
        textsTwice: stored.filter((text, at) => stored.indexOf(text) !== at),
        sendIdsTwice: sendIds.filter((id, at) => sendIds.indexOf(id) !== at),
        shownTwice: open.flatMap((tab) =>
          shown(tab).filter((text, at) => shown(tab).indexOf(text) !== at),
        ),
      };
      expect(problems, history.slice(-40).join('\n')).toEqual({
        lost: [],
        textsTwice: [],
        sendIdsTwice: [],
        shownTwice: [],
      });
    }

    for (let steps = 0; steps < 500; steps += 1) {
      const index = random(2) === 0 ? 0 : 1;
      const action = random(100);
      const before = open[index]?.now;
      history.push(`${steps}: tab ${index}, action ${action}, ${before?.phase} "${before?.text}"`);
      await takeStep(index, action);
      check();
    }

    // Once every request got through and the chats are opened again, no box holds what arrived.
    isShuttingDown = false;
    for (const request of requests) if (!request.answer) reachServer(request);
    await answerAll();
    for (const tab of open) {
      await step(() => {
        tab.close();
        createTab(tab.chatId);
      });
    }
    const reopened = tabs.slice(-2);
    for (let rounds = 0; rounds < 4; rounds += 1) {
      await answerAll();
      await step(() => vi.advanceTimersByTime(3_000));
    }
    open.splice(0, 2, ...reopened);
    check();
    const stored = storedTexts();
    expect(stored.length).toBeGreaterThan(4);
    for (const { now } of open) {
      expect(stored).not.toContain(now.text);
      expect(['new', 'loaded']).toContain(now.state);
      expect(['idle', 'running']).toContain(now.phase);
    }
  },
);
