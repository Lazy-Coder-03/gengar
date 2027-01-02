import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { beforeEach, expect, test, vi } from 'vitest';
import {
  type LoopToTell,
  notificationForLoop,
  type TellKind,
} from '../../server/src/loop-notification.ts';

const ORIGIN = 'https://gengar.example';
const script = readFileSync(join(import.meta.dirname, '../public/service-worker.js'), 'utf8');

const DUE = {
  title: 'Due Fri 1 Jan 2027, 09:00',
  body: 'Call the electrician',
  navigate: `${ORIGIN}/reminders/7`,
  tag: 'tag-of-seven',
  data: { reminderId: '7', dueAt: '2027-01-01T03:30:00.000Z' },
};
const UNREADABLE = ['Reminder', { body: 'Open Gengar to read it.', icon: '/icon-192.png' }];
const BUTTONS = [
  { action: 'done', title: 'Done' },
  { action: 'snooze', title: 'Snooze 30 min' },
];

type Shown = { title: string; body: string; tag: string; data: unknown };
type Listener = (event: object) => void;

const showNotification = vi.fn(async (_title: string, _options: object) => {});
const openWindow = vi.fn(async (_address: string) => null);
const matchAll = vi.fn(async (_options: object): Promise<object[]> => []);
const skipWaiting = vi.fn(async () => {});
const fetchAnswer = vi.fn(async (_address: string, _request: RequestInit) => answer({}));
let listeners: Record<string, Listener>;

/** Starts the worker anew, in a world that has nothing else: a word to a console would throw. */
function startWorker(Notification: { maxActions?: number } = { maxActions: 2 }) {
  listeners = {};
  const self = {
    addEventListener: (type: string, listener: Listener) => {
      listeners[type] = listener;
    },
    location: { origin: ORIGIN },
    registration: { showNotification },
    clients: { matchAll, openWindow },
    skipWaiting,
  };
  runInNewContext(script, { self, Notification, fetch: fetchAnswer, URL, AbortSignal });
}

beforeEach(() => {
  vi.clearAllMocks();
  matchAll.mockResolvedValue([]);
  fetchAnswer.mockImplementation(async () => answer({ reminder: { id: '7' } }));
  startWorker();
});

/** Gives the worker an event, and waits for all that it asked the browser to wait for. */
async function tell(type: string, event: object) {
  const waits: Promise<unknown>[] = [];
  listeners[type]?.({ ...event, waitUntil: (wait: Promise<unknown>) => waits.push(wait) });
  expect(waits).toHaveLength(1);
  await Promise.all(waits);
}

function pushText(text: string) {
  return tell('push', { data: { json: () => JSON.parse(text) } });
}

function push(notification: object) {
  return pushText(JSON.stringify({ web_push: 8030, notification }));
}

/** What was shown last, as the browser gives it back at a press. */
function shownLast() {
  const [title = '', options] = showNotification.mock.lastCall ?? [];
  return { title, ...(options as Omit<Shown, 'title'>), close: vi.fn() };
}

async function pressOn(notification: object, action = '') {
  await tell('notificationclick', { notification, action });
}

function answer(body: unknown, { status = 200, type = 'basic' } = {}) {
  const json = async () => (typeof body === 'string' ? JSON.parse(body) : body);
  return { ok: status >= 200 && status < 300, status, type, json };
}

test('every push shows one notification, with what it holds and nothing it does not know', async () => {
  await push({ ...DUE, sound: 'bell.mp3', data: { ...DUE.data, mood: 'good' } });
  expect(showNotification.mock.calls).toEqual([
    [
      DUE.title,
      {
        body: DUE.body,
        icon: '/icon-192.png',
        tag: DUE.tag,
        renotify: true,
        data: { navigate: DUE.navigate, ...DUE.data },
        actions: BUTTONS,
      },
    ],
  ]);
});

test('renotify only with a tag, without which the browser would show nothing', async () => {
  await push({ ...DUE, tag: undefined });
  await push({ ...DUE, tag: '' });
  await push({ ...DUE, tag: 7 });
  expect(showNotification).toHaveBeenCalledTimes(3);
  for (const [, options] of showNotification.mock.calls) {
    expect(options).not.toHaveProperty('renotify');
    expect(options).not.toHaveProperty('tag');
  }
});

test.each([
  ['empty', null],
  ['no JSON', { json: () => JSON.parse('<html>') }],
  ['nothing', { json: () => null }],
  ['a text', { json: () => 'Due' }],
  ['without a notification', { json: () => ({ web_push: 8030 }) }],
  ['without a title', { json: () => ({ notification: { ...DUE, title: undefined } }) }],
  ['with an empty title', { json: () => ({ notification: { ...DUE, title: '' } }) }],
  ['with a body that is no text', { json: () => ({ notification: { ...DUE, body: {} } }) }],
])('an unreadable push still shows one notification: %s', async (_name, data) => {
  await tell('push', { data });
  expect(showNotification.mock.calls).toEqual([UNREADABLE]);
});

test.each<[string, number | undefined, object]>([
  ['the browser shows one button', 1, {}],
  ['the browser shows none', 0, {}],
  ['the browser says nothing of buttons', undefined, {}],
  ['the data names no reminder', 2, { data: undefined }],
  ['the id is no number', 2, { data: { ...DUE.data, reminderId: '7/../8' } }],
  ['the id is no text', 2, { data: { ...DUE.data, reminderId: 7 } }],
  ['the time is missing', 2, { data: { reminderId: '7' } }],
])('no buttons where %s', async (_name, maxActions, changes) => {
  startWorker({ maxActions });
  await push({ ...DUE, ...changes });
  expect(showNotification).toHaveBeenCalledOnce();
  expect(shownLast()).not.toHaveProperty('actions');
  // Its tap leads to the reminder all the same.
  await pressOn(shownLast());
  expect(openWindow).toHaveBeenCalledWith('/reminders/7');
});

test.each([
  ['the address of a reminder', `${ORIGIN}/reminders/7`, '/reminders/7'],
  ['the list', `${ORIGIN}/reminders`, '/reminders'],
  ['more than the address', `${ORIGIN}/reminders/7?next=//other.example#top`, '/reminders/7'],
  ['another site', 'https://other.example/reminders/7', '/reminders'],
  ['another port', `${ORIGIN}:8443/reminders/7`, '/reminders'],
  ['another page', `${ORIGIN}/chats/7`, '/reminders'],
  ['a page that only begins alike', `${ORIGIN}/reminders-of-others`, '/reminders'],
  ['a way out', `${ORIGIN}/reminders/../api/chats`, '/reminders'],
  ['a script', 'javascript:alert(1)', '/reminders'],
  ['no address', 'https://', '/reminders'],
  ['nothing', undefined, '/reminders'],
])('a tap follows only our own addresses: %s', async (_name, navigate, opened) => {
  await push({ ...DUE, navigate });
  const notification = shownLast();
  await pressOn(notification);
  expect(openWindow.mock.calls).toEqual([[opened]]);
  expect(notification.close).toHaveBeenCalledOnce();
  expect(fetchAnswer).not.toHaveBeenCalled();
});

// Each as the server sends it, by the kind of what a loop tells.
const OF_LOOP: LoopToTell = {
  id: '3',
  name: 'Free disk space',
  runId: '9',
  words: 'The disk is 91 % full.',
  lastDay: '2027-01-31',
  stateLine: 'At its limit of $5.00. Goes on Mon 1 Feb 2027.',
  madeBesideOtherText: false,
};

test.each<[TellKind, string]>([
  ['said', '/loops/3/9'],
  ['waits', '/loops/3/9'],
  ['limit', '/loops/3'],
  ['ended', '/loops/3'],
  ['paused', '/loops/3'],
])("a loop's tap: %s", async (kind, address) => {
  const sent = notificationForLoop(kind, OF_LOOP, { hideWords: false }, ORIGIN);
  await pushText(sent.payload);
  const notification = shownLast();
  expect(notification.title).toContain('Free disk space');
  expect(notification).not.toHaveProperty('actions');
  await pressOn(notification);
  expect(openWindow.mock.calls).toEqual([[address]]);

  // With Gengar open the page is told, comes to the front and loads nothing anew.
  openWindow.mockClear();
  const page = { postMessage: vi.fn(), focus: vi.fn(async () => {}) };
  matchAll.mockResolvedValue([page]);
  await pressOn(notification);
  expect(page.postMessage.mock.calls).toEqual([[{ type: 'open-reminders', address }]]);
  expect(page.focus).toHaveBeenCalledOnce();
  expect(openWindow).not.toHaveBeenCalled();
  expect(fetchAnswer).not.toHaveBeenCalled();
});

test('the list of loops can be opened as well', async () => {
  await push({ ...DUE, navigate: `${ORIGIN}/loops` });
  await pressOn(shownLast());
  expect(openWindow).toHaveBeenCalledWith('/loops');
});

test.each([
  '/loops/3/9/1',
  '/loops/3/',
  '/loops/x',
  '/loops/3/x',
  '/loops-of-others',
  '/loops/../api/loops/3',
  `/loops/${'1'.repeat(19)}`,
  '/reminders/3/9',
])('an unknown address leads to the reminders: %s', async (path) => {
  await push({ ...DUE, navigate: `${ORIGIN}${path}` });
  await pressOn(shownLast());
  expect(openWindow.mock.calls).toEqual([['/reminders']]);
});

test('a tap tells the page that is open, and opens no other', async () => {
  const page = { postMessage: vi.fn(), focus: vi.fn(async () => {}) };
  const other = { postMessage: vi.fn(), focus: vi.fn(async () => {}) };
  // The browser gives the one that was used last first.
  matchAll.mockResolvedValue([page, other]);
  await push(DUE);
  await pressOn(shownLast());
  // A page from before the worker counts too.
  expect(matchAll).toHaveBeenCalledWith({ type: 'window', includeUncontrolled: true });
  expect(page.postMessage.mock.calls).toEqual([
    [{ type: 'open-reminders', address: '/reminders/7' }],
  ]);
  expect(page.focus).toHaveBeenCalledOnce();
  expect(other.postMessage).not.toHaveBeenCalled();
  expect(openWindow).not.toHaveBeenCalled();
});

test('a tap on a push that could not be read opens the list', async () => {
  await tell('push', { data: null });
  await pressOn(shownLast());
  expect(openWindow).toHaveBeenCalledWith('/reminders');
});

const PRESSES = [
  {
    action: 'done',
    address: '/api/reminders/7/done',
    body: { dueAt: DUE.data.dueAt },
    failed: 'Not marked as done',
    again: 'Tap to open Gengar, then press Done again.',
  },
  {
    action: 'snooze',
    address: '/api/reminders/7/snooze',
    body: { dueAt: DUE.data.dueAt, length: '30-minutes' },
    failed: 'Not snoozed',
    again: 'Tap to open Gengar, then press Snooze again.',
  },
];

test.each(PRESSES)(
  '$action from the notification is sent with the login and closes it in silence',
  async ({ action, address, body }) => {
    await push(DUE);
    const notification = shownLast();
    await pressOn(notification, action);
    expect(fetchAnswer).toHaveBeenCalledOnce();
    const [asked, request] = fetchAnswer.mock.lastCall ?? [];
    expect(asked).toBe(address);
    expect(request).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    });
    expect(JSON.parse(String(request?.body))).toEqual(body);
    expect(notification.close).toHaveBeenCalledOnce();
    expect(showNotification).toHaveBeenCalledOnce();
    expect(matchAll).not.toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
  },
);

test('done from the notification for one that was done already is a success', async () => {
  fetchAnswer.mockResolvedValue(answer({ reminder: { id: '7' }, wasDoneAlready: true }));
  await push(DUE);
  const notification = shownLast();
  await pressOn(notification, 'done');
  expect(notification.close).toHaveBeenCalledOnce();
  expect(showNotification).toHaveBeenCalledOnce();
});

const NOT_THROUGH: [string, () => Promise<ReturnType<typeof answer>>][] = [
  ['no connection', () => Promise.reject(new TypeError('Failed to fetch'))],
  ['the login has ended', async () => answer('', { status: 0, type: 'opaqueredirect' })],
  ['refused for the login', async () => answer({ error: 'Login needed' }, { status: 401 })],
  ['an account that is not allowed', async () => answer({ error: 'No' }, { status: 403 })],
  ['a wrong request', async () => answer({ error: 'Wrong' }, { status: 400 })],
  ['an error of the server', async () => answer({ error: 'Failed' }, { status: 500 })],
  [
    'an error that names the reminder',
    async () => answer({ reminder: { id: '7' } }, { status: 500 }),
  ],
  ['the page of something in front of the server', async () => answer('<html>')],
  ['no page in front of the server', async () => answer('<html>', { status: 404 })],
  ['a conflict without a sentence', async () => answer({}, { status: 409 })],
  ['a conflict that is null', async () => answer(null, { status: 409 })],
  ['an answer without the reminder', async () => answer({ ok: true })],
  ['an answer that is null', async () => answer(null)],
];

test.each(
  PRESSES.flatMap((press) => NOT_THROUGH.map(([why, reply]) => ({ ...press, why, reply }))),
)(
  'a press that did not get through is told in its place: $action, $why',
  async ({ action, failed, again, reply }) => {
    fetchAnswer.mockImplementation(reply);
    await push(DUE);
    const notification = shownLast();
    await pressOn(notification, action);
    expect(showNotification).toHaveBeenCalledTimes(2);
    expect(showNotification.mock.lastCall).toEqual([
      failed,
      {
        body: `${DUE.body}\n${again}`,
        icon: '/icon-192.png',
        tag: DUE.tag,
        renotify: true,
        data: { navigate: DUE.navigate },
      },
    ]);
    // The new one has the same tag and takes its place. To close this one could close that.
    expect(notification.close).not.toHaveBeenCalled();
    // Nothing is sent again by itself.
    expect(fetchAnswer).toHaveBeenCalledOnce();

    await pressOn(shownLast());
    expect(openWindow).toHaveBeenCalledWith('/reminders/7');
    expect(fetchAnswer).toHaveBeenCalledOnce();
  },
);

test.each(
  PRESSES.flatMap((press) => [
    { ...press, why: 'not possible by now', status: 409 },
    { ...press, why: 'the reminder is gone', status: 404 },
  ]),
)(
  'a press that the server refuses does not ask for another: $action, $why',
  async ({ action, failed, status }) => {
    fetchAnswer.mockResolvedValue(answer({ error: 'The sentence of the server.' }, { status }));
    await push(DUE);
    const notification = shownLast();
    await pressOn(notification, action);
    expect(showNotification.mock.lastCall).toEqual([
      failed,
      {
        body: `${DUE.body}\nThis can no longer be done. Tap to see the reminder.`,
        icon: '/icon-192.png',
        tag: DUE.tag,
        renotify: true,
        data: { navigate: DUE.navigate },
      },
    ]);
    expect(notification.close).not.toHaveBeenCalled();
    await pressOn(shownLast());
    expect(openWindow).toHaveBeenCalledWith('/reminders/7');
    expect(fetchAnswer).toHaveBeenCalledOnce();
  },
);

test('while one press waits, a second one on the same notification sends nothing', async () => {
  const { promise, resolve } = Promise.withResolvers<ReturnType<typeof answer>>();
  fetchAnswer.mockReturnValueOnce(promise);
  await push(DUE);
  const notification = shownLast();
  const first = pressOn(notification, 'done');
  await pressOn(notification, 'snooze');
  await pressOn(notification, 'done');
  expect(fetchAnswer).toHaveBeenCalledOnce();

  // Another reminder does not wait for it.
  const other = { ...notification, data: { ...DUE.data, reminderId: '8' }, close: vi.fn() };
  await pressOn(other, 'done');
  expect(fetchAnswer).toHaveBeenCalledTimes(2);

  resolve(answer('', { status: 503 }));
  await first;
  // After the answer the next press counts again.
  await pressOn(notification, 'done');
  expect(fetchAnswer).toHaveBeenCalledTimes(3);
});

test('a request that gets no answer ends by itself', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  await push(DUE);
  await pressOn(shownLast(), 'done');
  expect(timeout).toHaveBeenCalledWith(20_000);
  const [, request] = fetchAnswer.mock.lastCall ?? [];
  expect(request?.signal).toBe(timeout.mock.results[0]?.value);
});

test('a new version of the worker takes over without waiting for every page to close', async () => {
  await tell('install', {});
  expect(skipWaiting).toHaveBeenCalledOnce();
});

test('the worker stands between the page and the server for nothing', () => {
  expect(Object.keys(listeners).sort()).toEqual(['install', 'notificationclick', 'push']);
});
