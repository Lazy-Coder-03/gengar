import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createReplyStreams } from './reply-stream.ts';
import type { Answer, ToolCall } from './types.ts';

let connections: FakeEventSource[] = [];

/** Never connects again by itself, and like a browser's gives no event once closed. */
class FakeEventSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = FakeEventSource.CONNECTING;
  address: string;

  constructor(address: string) {
    super();
    this.address = address;
    connections.push(this);
  }

  close() {
    this.readyState = FakeEventSource.CLOSED;
  }

  open() {
    this.readyState = FakeEventSource.OPEN;
    this.give(new Event('open'));
  }

  text(number: number, text: string) {
    this.give(
      new MessageEvent('text', { data: JSON.stringify({ text }), lastEventId: `${number}` }),
    );
  }

  toolCall(kind: 'started' | 'finished', number: number, step: object = {}) {
    const data = JSON.stringify(step);
    this.give(new MessageEvent(`tool_call_${kind}`, { data, lastEventId: `${number}` }));
  }

  commandWaiting(number: number, commandId: string) {
    const data = JSON.stringify({ commandId });
    this.give(new MessageEvent('command_waiting', { data, lastEventId: `${number}` }));
  }

  finished(lastEventId: string, payload: object) {
    this.give(new MessageEvent('finished', { data: JSON.stringify(payload), lastEventId }));
  }

  // A browser's own would now be about to connect again.
  drop() {
    this.readyState = FakeEventSource.CONNECTING;
    this.give(new Event('error'));
  }

  private give(event: Event) {
    if (this.readyState !== FakeEventSource.CLOSED) this.dispatchEvent(event);
  }
}

const loggedIn: Answer<undefined> = { ok: true, value: undefined };
const loginEnded: Answer<undefined> = { ok: false, failure: { kind: 'login-ended' } };
const noConnection: Answer<undefined> = { ok: false, failure: { kind: 'no-connection' } };

const checkLogin = vi.fn<() => Promise<Answer<undefined>>>();
const listener = {
  onText: vi.fn(),
  onToolCall: vi.fn(),
  onCommandWaiting: vi.fn(),
  onFinished: vi.fn(),
  onConnection: vi.fn(),
  onLoginEnded: vi.fn(),
};
let visibility: DocumentVisibilityState = 'visible';
let closeStream = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  checkLogin.mockResolvedValue(loggedIn);
});

afterEach(() => {
  closeStream();
  expect(openConnections()).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
  connections = [];
  visibility = 'visible';
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function openStream(afterEventNumber = 0) {
  closeStream = createReplyStreams({ checkLogin })('3', afterEventNumber, listener);
}

function openConnections() {
  return connections.filter((connection) => connection.readyState !== FakeEventSource.CLOSED);
}

/** The one connection that is not closed. */
function current(): FakeEventSource {
  const [connection, ...others] = openConnections();
  if (!connection || others.length > 0) {
    throw new Error(`Expected one open connection, found ${openConnections().length}`);
  }
  return connection;
}

function lastNumbersAsked(): number[] {
  return connections.map(({ address }) => Number(address.split('after=')[1]));
}

function shownText(): string {
  return listener.onText.mock.calls.map(([text]) => text).join('');
}

function setVisibility(state: DocumentVisibilityState) {
  visibility = state;
  document.dispatchEvent(new Event('visibilitychange'));
}

function goOnline() {
  window.dispatchEvent(new Event('online'));
}

test('passes the pieces on and closes at the end', async () => {
  openStream(4);
  expect(current().address).toBe('/api/replies/3/events?after=4');
  const connection = current();
  connection.open();
  connection.text(5, 'You could ');
  connection.text(6, 'make soup.');
  expect(listener.onText.mock.calls).toEqual([['You could '], ['make soup.']]);

  connection.finished('7', { status: 'done' });
  expect(connection.readyState).toBe(FakeEventSource.CLOSED);
  expect(listener.onFinished.mock.calls).toEqual([[{ status: 'done', saved: true }]]);

  goOnline();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(connections).toHaveLength(1);
  expect(listener.onFinished).toHaveBeenCalledOnce();
  expect(listener.onConnection).not.toHaveBeenCalled();
});

test('a failed reply ends with its sentence', () => {
  openStream();
  current().open();
  current().finished('1', { status: 'failed', error: 'The model is busy' });
  expect(listener.onFinished).toHaveBeenCalledWith({
    status: 'failed',
    error: 'The model is busy',
    saved: true,
  });
});

test.each([
  ['the number of the last piece', 5, '5'],
  ['no number, right after connecting', undefined, ''],
])('an end with %s was not saved', (_case, pieceNumber, lastEventId) => {
  openStream(4);
  current().open();
  if (pieceNumber !== undefined) current().text(pieceNumber, 'You could ');
  current().finished(lastEventId, { status: 'failed', error: 'The end was lost' });
  expect(listener.onFinished).toHaveBeenCalledWith({
    status: 'failed',
    error: 'The end was lost',
    saved: false,
  });
});

test('reconnects from the last number', async () => {
  openStream();
  current().open();
  current().text(1, 'You ');
  current().text(2, 'could ');
  current().drop();
  expect(openConnections()).toHaveLength(0);

  await vi.advanceTimersByTimeAsync(999);
  expect(connections).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(current().address).toBe('/api/replies/3/events?after=2');
  current().open();
  current().text(2, 'could ');
  current().text(3, 'make soup.');
  current().finished('4', { status: 'done' });

  expect(shownText()).toBe('You could make soup.');
  expect(listener.onFinished).toHaveBeenCalledOnce();
});

test.each(['started', 'finished'] as const)('a tool call that %s counts', async (kind) => {
  openStream();
  current().open();
  current().text(1, 'You ');
  current().toolCall(kind, 2);
  current().drop();
  await vi.advanceTimersByTimeAsync(1000);
  expect(current().address).toBe('/api/replies/3/events?after=2');

  current().open();
  current().toolCall(kind, 3);
  current().finished('3', { status: 'failed', error: 'The end was lost' });
  expect(listener.onText.mock.calls).toEqual([['You ']]);
  expect(listener.onFinished).toHaveBeenCalledWith({
    status: 'failed',
    error: 'The end was lost',
    saved: false,
  });
});

const step: ToolCall = {
  id: '4',
  parentToolCallId: null,
  name: 'Bash',
  status: 'running',
  textPosition: 4,
  inputText: '{"command":"rm old.txt"}',
  isInputCut: false,
  result: null,
  isResultCut: false,
};

test('a step event is passed on', () => {
  openStream();
  current().open();
  current().toolCall('started', 1, step);
  const ended = { ...step, status: 'done', result: 'removed' };
  current().toolCall('finished', 2, ended);
  expect(listener.onToolCall.mock.calls).toEqual([[step], [ended]]);
});

test('a step that comes again is skipped', async () => {
  openStream();
  current().open();
  current().toolCall('started', 1, step);
  current().drop();
  await vi.advanceTimersByTimeAsync(1000);
  current().open();
  current().toolCall('started', 1, step);
  expect(listener.onToolCall).toHaveBeenCalledOnce();
});

test('a waiting command is told once', async () => {
  openStream();
  current().open();
  current().commandWaiting(1, '7');
  current().drop();
  await vi.advanceTimersByTimeAsync(1000);
  expect(current().address).toBe('/api/replies/3/events?after=1');
  current().open();
  current().commandWaiting(1, '7');
  expect(listener.onCommandWaiting.mock.calls).toEqual([['7']]);
  current().commandWaiting(2, '8');
  expect(listener.onCommandWaiting.mock.calls).toEqual([['7'], ['8']]);
});

test('an unsaved end after a waiting command is not saved', () => {
  openStream();
  current().open();
  current().text(1, 'You ');
  current().commandWaiting(2, '7');
  // A browser gives the number of the last event with an event that has none.
  current().finished('2', { status: 'failed', error: 'The end was lost' });
  expect(listener.onFinished).toHaveBeenCalledExactlyOnceWith({
    status: 'failed',
    error: 'The end was lost',
    saved: false,
  });
});

test('a try that does not open within 20 seconds is a drop', async () => {
  openStream();
  const hanging = current();
  await vi.advanceTimersByTimeAsync(19_999);
  expect(current()).toBe(hanging);
  expect(checkLogin).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(openConnections()).toHaveLength(0);
  expect(checkLogin).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1000);
  expect(connections).toHaveLength(2);

  // The 20 seconds start again with each try, and end when it opens or drops.
  await vi.advanceTimersByTimeAsync(10_000);
  goOnline();
  await vi.advanceTimersByTimeAsync(19_999);
  expect(connections).toHaveLength(3);
  current().open();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(connections).toHaveLength(3);
  expect(checkLogin).toHaveBeenCalledOnce();
});

test('a try that dropped is not dropped again by its 20 seconds', async () => {
  openStream();
  for (const seconds of [1, 2, 4, 8]) {
    current().drop();
    await vi.advanceTimersByTimeAsync(seconds * 1000);
  }
  current().drop();
  await vi.advanceTimersByTimeAsync(14_999);
  expect(checkLogin).toHaveBeenCalledTimes(5);
  expect(connections).toHaveLength(5);
  expect(vi.getTimerCount()).toBe(1);
});

test('waits 1, 2, 4, 8, then 15 seconds, and 1 again after a new piece', async () => {
  openStream();
  for (const seconds of [1, 2, 4, 8, 15, 15]) {
    const tries = connections.length;
    // Opening alone starts no new count: a server that cannot read its events opens and ends.
    current().open();
    current().drop();
    await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
    expect(connections).toHaveLength(tries);
    await vi.advanceTimersByTimeAsync(1);
    expect(connections).toHaveLength(tries + 1);
  }

  current().open();
  current().text(1, 'You ');
  current().drop();
  await vi.advanceTimersByTimeAsync(1000);
  expect(current().address).toBe('/api/replies/3/events?after=1');
});

test('tries at once when the page is back', async () => {
  openStream();
  current().open();
  current().text(1, 'You ');
  current().drop();
  setVisibility('hidden');
  expect(openConnections()).toHaveLength(0);

  setVisibility('visible');
  expect(current().address).toBe('/api/replies/3/events?after=1');
  current().drop();
  setVisibility('hidden');
  goOnline();
  expect(connections).toHaveLength(3);

  // The waits that were cut short start no try of their own.
  current().open();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(connections).toHaveLength(3);
});

test('the waits start over when the page is back', async () => {
  openStream();
  for (const seconds of [1, 2, 4]) {
    current().drop();
    await vi.advanceTimersByTimeAsync(seconds * 1000);
  }
  goOnline();
  const tries = connections.length;
  current().drop();
  await vi.advanceTimersByTimeAsync(1000);
  expect(connections).toHaveLength(tries + 1);
});

test('an open but silent stream is opened again', async () => {
  openStream();
  current().open();
  current().text(1, 'You ');
  const silent = current();

  setVisibility('hidden');
  expect(current()).toBe(silent);
  setVisibility('visible');
  expect(silent.readyState).toBe(FakeEventSource.CLOSED);
  expect(current().address).toBe('/api/replies/3/events?after=1');
  current().open();
  current().text(2, 'could ');

  goOnline();
  expect(current().address).toBe('/api/replies/3/events?after=2');
  current().open();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(shownText()).toBe('You could ');
  expect(listener.onConnection).not.toHaveBeenCalled();
});

test('a short drop is not mentioned', async () => {
  openStream();
  current().open();
  current().drop();
  await vi.advanceTimersByTimeAsync(1999);
  current().open();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(listener.onConnection).not.toHaveBeenCalled();
});

test('a longer drop is mentioned once, and so is its end', async () => {
  openStream();
  current().open();
  current().drop();
  await vi.advanceTimersByTimeAsync(1000);
  current().drop();
  await vi.advanceTimersByTimeAsync(999);
  expect(listener.onConnection).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(listener.onConnection.mock.calls).toEqual([[false]]);

  await vi.advanceTimersByTimeAsync(1000);
  current().drop();
  await vi.advanceTimersByTimeAsync(4000);
  expect(listener.onConnection.mock.calls).toEqual([[false]]);
  current().open();
  expect(listener.onConnection.mock.calls).toEqual([[false], [true]]);

  goOnline();
  current().open();
  expect(listener.onConnection.mock.calls).toEqual([[false], [true]]);

  current().drop();
  await vi.advanceTimersByTimeAsync(2000);
  expect(listener.onConnection.mock.calls).toEqual([[false], [true], [false]]);
});

test('a first connection that does not open is mentioned too', async () => {
  openStream();
  await vi.advanceTimersByTimeAsync(2000);
  expect(listener.onConnection.mock.calls).toEqual([[false]]);
});

test('an expired login stops the tries', async () => {
  openStream();
  current().open();
  expect(checkLogin).not.toHaveBeenCalled();
  checkLogin.mockResolvedValue(loginEnded);
  current().drop();
  await vi.advanceTimersByTimeAsync(0);
  expect(listener.onLoginEnded).toHaveBeenCalledOnce();

  goOnline();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(connections).toHaveLength(1);
  expect(listener.onLoginEnded).toHaveBeenCalledOnce();
  expect(listener.onConnection).not.toHaveBeenCalled();
});

test('a login that cannot be checked does not stop the tries', async () => {
  openStream();
  checkLogin.mockResolvedValue(noConnection);
  current().drop();
  await vi.advanceTimersByTimeAsync(1000);
  expect(connections).toHaveLength(2);
  expect(listener.onLoginEnded).not.toHaveBeenCalled();
});

test('a late answer about the login does not end a stream that is open again', async () => {
  let answerCheck = (_answer: Answer<undefined>) => {};
  checkLogin.mockReturnValueOnce(
    new Promise((resolve) => {
      answerCheck = resolve;
    }),
  );
  openStream();
  current().drop();
  await vi.advanceTimersByTimeAsync(1000);
  current().open();
  answerCheck(loginEnded);
  await vi.advanceTimersByTimeAsync(0);
  expect(listener.onLoginEnded).not.toHaveBeenCalled();
  current().text(1, 'You ');
  expect(shownText()).toBe('You ');
});

const steps: [string, () => Promise<void> | void][] = [
  ['connecting', () => {}],
  ['open', () => current().open()],
  ['checking the login', () => current().drop()],
  [
    'waiting',
    async () => {
      current().drop();
      await vi.advanceTimersByTimeAsync(500);
    },
  ],
  [
    'connecting again',
    async () => {
      current().drop();
      await vi.advanceTimersByTimeAsync(1000);
    },
  ],
  [
    'reported as lost',
    async () => {
      current().drop();
      await vi.advanceTimersByTimeAsync(2500);
    },
  ],
];

test.each(steps)('close stops everything while %s', async (_state, reach) => {
  openStream();
  await reach();
  checkLogin.mockResolvedValue(loginEnded);
  const tries = connections.length;
  vi.clearAllMocks();

  closeStream();
  expect(openConnections()).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);

  goOnline();
  setVisibility('visible');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(connections).toHaveLength(tries);
  expect(checkLogin).not.toHaveBeenCalled();
  for (const call of Object.values(listener)) expect(call).not.toHaveBeenCalled();
});

test('close stops the answer of a login check that is under way', async () => {
  checkLogin.mockResolvedValue(loginEnded);
  openStream();
  current().drop();
  closeStream();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(listener.onLoginEnded).not.toHaveBeenCalled();
});

test('the listener may close the stream from inside a piece', async () => {
  openStream();
  listener.onText.mockImplementation(() => closeStream());
  const connection = current();
  connection.open();
  connection.text(1, 'You ');
  connection.text(2, 'could ');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(shownText()).toBe('You ');
  expect(connections).toHaveLength(1);
});

test('a whole life keeps one connection and never goes back in the numbers', async () => {
  openStream();
  const life = [
    () => current().open(),
    () => current().text(1, 'a'),
    () => setVisibility('visible'),
    () => current().drop(),
    () => vi.advanceTimersByTimeAsync(1000),
    () => current().open(),
    () => current().text(2, 'b'),
    () => current().drop(),
    () => goOnline(),
    () => goOnline(),
    () => current().open(),
    () => current().text(1, 'a'),
    () => current().text(3, 'c'),
    () => current().drop(),
    () => vi.advanceTimersByTimeAsync(1000),
    () => current().open(),
    () => current().finished('4', { status: 'stopped' }),
    () => goOnline(),
  ];
  for (const step of life) {
    await step();
    expect(openConnections().length).toBeLessThanOrEqual(1);
  }
  expect(lastNumbersAsked()).toEqual([0, 1, 1, 2, 2, 3]);
  expect(shownText()).toBe('abc');
  expect(listener.onFinished.mock.calls).toEqual([[{ status: 'stopped', saved: true }]]);
  expect(openConnections()).toHaveLength(0);
});
