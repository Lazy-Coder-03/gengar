import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { chatMeeting, createMeetingApiFake, meetingPoint } from './meeting-api-fake.ts';
import type { ChatMeeting } from './meeting-types.ts';
import type { Answer, ShownMessage } from './types.ts';
import { forgetLeftOut, useMeeting } from './use-meeting.ts';

const name = meetingPoint('a', 'Call me Robin');
const work = meetingPoint('b', 'Repairs old radios');
const day = meetingPoint('c', 'Is at the workshop until four');
const noConnection: Answer<never> = { ok: false, failure: { kind: 'no-connection' } };
const loginEnded: Answer<never> = { ok: false, failure: { kind: 'login-ended' } };

let api: ReturnType<typeof createMeetingApiFake>;
const onLoginEnded = vi.fn();
const onNewList = vi.fn();

beforeEach(() => {
  api = createMeetingApiFake();
  localStorage.clear();
  onLoginEnded.mockClear();
  onNewList.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function message(
  id: string,
  role: ShownMessage['role'],
  status: ShownMessage['status'] = role === 'assistant' ? 'done' : null,
): ShownMessage {
  const none = { error: null, files: [], toolCalls: [], commands: [] };
  return { id, key: `key ${id}`, role, text: id, readLength: 0, status, ...none };
}

const first = message('1', 'assistant');
const asked = [first, message('2', 'user'), message('3', 'assistant', 'running')];
const answered = [first, message('2', 'user'), message('3', 'assistant')];

type Given = { chatId: string | undefined; messages: ShownMessage[] };

async function open(given: Given = { chatId: '7', messages: [first] }) {
  const view = renderHook(
    (props: Given) => useMeeting(props.chatId, props.messages, { api, onLoginEnded, onNewList }),
    { initialProps: given, wrapper: StrictMode },
  );
  await act(async () => {});
  return {
    get now() {
      return view.result.current;
    },
    async show(next: Given) {
      view.rerender(next);
      await act(async () => {});
    },
    async toggle(id: string) {
      act(() => view.result.current.toggleLeftOut(id));
    },
    async retry() {
      act(() => view.result.current.retry());
      await act(async () => {});
    },
    /** What the page does once the list can move unseen. */
    move() {
      act(() => view.result.current.moveToPlace());
    },
    close: view.unmount,
  };
}

/** Keeps every read waiting. Each is answered by its place in the list given back. */
function holdReads() {
  const held: ((answer: Answer<ChatMeeting | null>) => void)[] = [];
  api.readChatMeeting.mockImplementation(() => new Promise((resolve) => held.push(resolve)));
  return held;
}

/** Everything that this device keeps, by its keys. */
function kept() {
  return JSON.stringify(Object.entries(localStorage));
}

test('the list is read as the chat opens, and again once a reply has ended', async () => {
  api.readChatMeeting.mockResolvedValue(chatMeeting([name]));
  const meeting = await open();
  expect(meeting.now.list?.points).toEqual([name]);
  expect(onNewList).not.toHaveBeenCalled();
  const reads = api.readChatMeeting.mock.calls.length;

  api.readChatMeeting.mockResolvedValue(chatMeeting([name, work], '2'));
  await meeting.show({ chatId: '7', messages: asked });
  expect(api.readChatMeeting).toHaveBeenCalledTimes(reads);
  expect(meeting.now.list?.points).toEqual([name]);
  await meeting.show({ chatId: '7', messages: answered });
  expect(api.readChatMeeting).toHaveBeenCalledTimes(reads + 1);
  expect(meeting.now.list?.points).toEqual([name, work]);
  expect(onNewList.mock.calls).toEqual([['7', { id: '2', points: [name, work] }]]);
});

test('messages that load after the first read have the list read again, as at the opening', async () => {
  api.readChatMeeting.mockResolvedValue(chatMeeting(null));
  const meeting = await open({ chatId: '7', messages: [] });
  const reads = holdReads();
  await meeting.show({ chatId: '7', messages: answered });
  expect(reads).toHaveLength(1);
  // Nothing has ended here, so nothing makes room for a list to come.
  expect(meeting.now.messagesAbove).toBe(3);
  await act(async () => reads[0]?.(chatMeeting([name])));
  expect(meeting.now.list?.points).toEqual([name]);
  expect(meeting.now.isNewList).toBe(false);
  expect(onNewList).not.toHaveBeenCalled();
});

test('the same points stay the same value over a read, and a chat opened again waits no more', async () => {
  api.readChatMeeting.mockImplementation(async () => chatMeeting([name], '1'));
  const meeting = await open();
  const points = meeting.now.list?.points;
  api.readChatMeeting.mockImplementation(async () => chatMeeting([{ ...name }], '2'));
  await meeting.show({ chatId: '7', messages: answered });
  expect(meeting.now.list?.id).toBe('2');
  expect(meeting.now.list?.points).toBe(points);
  expect(meeting.now.isWaiting).toBe(true);

  await meeting.show({ chatId: '8', messages: [first] });
  await meeting.show({ chatId: '7', messages: answered });
  expect(meeting.now).toMatchObject({ messagesAbove: 3, isWaiting: false });
});

test('a chat that is no meeting is read once, and the new chat never', async () => {
  const meeting = await open({ chatId: undefined, messages: [] });
  expect(api.readChatMeeting).not.toHaveBeenCalled();
  await meeting.show({ chatId: '7', messages: asked });
  const reads = api.readChatMeeting.mock.calls.length;
  expect(reads).toBeGreaterThan(0);
  await meeting.show({ chatId: '7', messages: answered });
  expect(api.readChatMeeting).toHaveBeenCalledTimes(reads);
  expect(meeting.now.list).toBeUndefined();
});

test('the list stands above the message on its way until the read after its reply', async () => {
  api.readChatMeeting.mockResolvedValue(chatMeeting([name]));
  const meeting = await open();
  expect(meeting.now.messagesAbove).toBe(1);
  await meeting.show({ chatId: '7', messages: asked });
  expect(meeting.now.messagesAbove).toBe(1);
  const reads = holdReads();
  await meeting.show({ chatId: '7', messages: answered });
  expect(meeting.now.messagesAbove).toBe(1);
  await act(async () => reads[0]?.(chatMeeting([name])));
  // It may still be in sight.
  expect(meeting.now).toMatchObject({ messagesAbove: 1, standsUnder: 'key 1', isWaiting: true });
  meeting.move();
  expect(meeting.now).toMatchObject({ messagesAbove: 3, standsUnder: 'key 3', isWaiting: false });
  await meeting.show({ chatId: '7', messages: [...answered, message('4', 'clear')] });
  meeting.move();
  expect(meeting.now.messagesAbove).toBe(4);
  // A compaction is a reply without a message of the owner's.
  const compacting = [...answered, message('5', 'assistant', 'running')];
  await meeting.show({ chatId: '7', messages: compacting });
  expect(meeting.now.messagesAbove).toBe(3);
});

test('a read that failed is told in a meeting alone, and a try reads again', async () => {
  api.readChatMeeting.mockResolvedValue(noConnection);
  const meeting = await open({ chatId: '7', messages: [message('1', 'user')] });
  expect(meeting.now.hasFailed).toBe(false);
  await meeting.show({ chatId: '8', messages: [first] });
  expect(meeting.now.hasFailed).toBe(true);

  const reads = holdReads();
  await meeting.retry();
  expect(meeting.now.hasFailed).toBe(false);
  await act(async () => reads[0]?.(chatMeeting([name])));
  expect(meeting.now.list?.points).toEqual([name]);
});

test('a failure takes the place of the list, also while a try is under way', async () => {
  api.readChatMeeting.mockResolvedValue(chatMeeting([name]));
  const meeting = await open();
  api.readChatMeeting.mockResolvedValue(noConnection);
  await meeting.show({ chatId: '7', messages: answered });
  expect(meeting.now).toMatchObject({ hasFailed: true, list: undefined, messagesAbove: 1 });
  const reads = holdReads();
  await meeting.retry();
  expect(meeting.now).toMatchObject({ hasFailed: false, list: undefined });
  await act(async () => reads[0]?.(chatMeeting([name])));
  expect(meeting.now.list?.points).toEqual([name]);
  // Nothing stood there meanwhile, so nothing holds the new one there.
  expect(meeting.now).toMatchObject({ messagesAbove: 3, isWaiting: false });
});

test('an ended login is told, and a chat that is gone is no failure of its list', async () => {
  api.readChatMeeting.mockResolvedValue(loginEnded);
  const meeting = await open();
  expect(onLoginEnded).toHaveBeenCalled();
  const sentence = 'This chat does not exist';
  const gone: Answer<never> = { ok: false, failure: { kind: 'refused', status: 404, sentence } };
  api.readChatMeeting.mockResolvedValue(gone);
  await meeting.show({ chatId: '8', messages: [first] });
  expect(meeting.now.hasFailed).toBe(false);
});

test('an answer after the chat was left, reopened or closed changes nothing there', async () => {
  const reads = holdReads();
  const meeting = await open();
  const ofFirstStay = reads.length;
  await meeting.show({ chatId: '8', messages: [first] });
  const ofOther = reads.length;
  await act(async () => reads[ofFirstStay - 1]?.(chatMeeting([name])));
  expect(meeting.now.list).toBeUndefined();

  await meeting.show({ chatId: '7', messages: [first] });
  await act(async () => reads[ofOther - 1]?.(chatMeeting([work])));
  await act(async () => reads[ofFirstStay - 1]?.(loginEnded));
  expect(meeting.now.list).toBeUndefined();
  await act(async () => reads.at(-1)?.(chatMeeting([day])));
  expect(meeting.now.list?.points).toEqual([day]);
  expect(onLoginEnded).not.toHaveBeenCalled();

  await meeting.show({ chatId: '7', messages: answered });
  meeting.close();
  await act(async () => reads.at(-1)?.(loginEnded));
  expect(onLoginEnded).not.toHaveBeenCalled();
});

test('the answer to a read of before a reply ended does not take the place of a later one', async () => {
  const reads = holdReads();
  const meeting = await open();
  const before = reads.length - 1;
  await meeting.show({ chatId: '7', messages: answered });
  await act(async () => reads.at(-1)?.(chatMeeting([name, work], '2')));
  await act(async () => reads[before]?.(chatMeeting([name])));
  expect(meeting.now.list?.id).toBe('2');
});

test('left out: the ids are kept over a reload and a new list, and never a text', async () => {
  api.readChatMeeting.mockResolvedValue(chatMeeting([name, work]));
  let meeting = await open();
  expect(meeting.now.leftOutIds).toEqual(new Set());
  await meeting.toggle('a');
  await meeting.toggle('b');
  await meeting.toggle('b');
  expect(meeting.now.leftOutIds).toEqual(new Set(['a']));
  expect(kept()).not.toMatch(/Robin|radios/);

  meeting.close();
  meeting = await open();
  expect(meeting.now.leftOutIds).toEqual(new Set(['a']));
  api.readChatMeeting.mockResolvedValue(chatMeeting([name, day], '2'));
  await meeting.show({ chatId: '7', messages: answered });
  expect(meeting.now.leftOutIds).toEqual(new Set(['a']));
  await meeting.show({ chatId: '8', messages: [first] });
  expect(meeting.now.leftOutIds).toEqual(new Set());
});

test('left out: an id that the new list no longer has is forgotten', async () => {
  api.readChatMeeting.mockResolvedValue(chatMeeting([name, work]));
  const meeting = await open();
  await meeting.toggle('a');
  await meeting.toggle('b');
  api.readChatMeeting.mockResolvedValue(chatMeeting([work], '2'));
  await meeting.show({ chatId: '7', messages: answered });
  expect(meeting.now.leftOutIds).toEqual(new Set(['b']));
  expect(kept()).not.toContain('\\"a\\"');
  api.readChatMeeting.mockResolvedValue(chatMeeting(null));
  await meeting.show({ chatId: '7', messages: [...answered, message('5', 'assistant')] });
  expect(localStorage).toHaveLength(0);
});

test('left out: a second tab that never saw the choice does not erase it', async () => {
  api.readChatMeeting.mockResolvedValue(chatMeeting([name, work]));
  const one = await open();
  const other = await open();
  await one.toggle('a');
  await one.show({ chatId: '7', messages: answered });
  await other.show({ chatId: '7', messages: answered });
  expect(other.now.leftOutIds).toEqual(new Set(['a']));
  await other.toggle('b');
  expect((await open()).now.leftOutIds).toEqual(new Set(['a', 'b']));
});

test('left out: a press in one tab counts for the entry as another tab left it', async () => {
  api.readChatMeeting.mockResolvedValue(chatMeeting([name, work]));
  const one = await open();
  const other = await open();
  await one.toggle('a');
  await other.toggle('b');
  expect((await open()).now.leftOutIds).toEqual(new Set(['a', 'b']));
});

test('left out: what another tab changes shows at once, also when it empties the storage', async () => {
  api.readChatMeeting.mockResolvedValue(chatMeeting([name, work]));
  const one = await open();
  const other = await open();
  await one.toggle('a');
  const key = Object.keys(localStorage)[0];
  act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'gengar.lastChat' })));
  expect(other.now.leftOutIds).toEqual(new Set());
  // The browser tells the other tabs alone.
  act(() => void window.dispatchEvent(new StorageEvent('storage', { key })));
  expect(other.now.leftOutIds).toEqual(new Set(['a']));
  localStorage.clear();
  act(() => void window.dispatchEvent(new StorageEvent('storage', { key: null })));
  expect(other.now.leftOutIds).toEqual(new Set());
});

test('left out: a full storage keeps the choice of the tab while the chat is open', async () => {
  api.readChatMeeting.mockResolvedValue(chatMeeting([name, work]));
  const meeting = await open();
  await meeting.toggle('a');
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('Full', 'QuotaExceededError');
  });
  await meeting.toggle('b');
  act(() => void window.dispatchEvent(new StorageEvent('storage', { key: null })));
  await meeting.show({ chatId: '7', messages: answered });
  expect(meeting.now.leftOutIds).toEqual(new Set(['a', 'b']));
});

test('left out: a failed read and its try keep the choice', async () => {
  api.readChatMeeting.mockResolvedValue(chatMeeting([name, work]));
  const meeting = await open();
  await meeting.toggle('a');
  api.readChatMeeting.mockResolvedValue(noConnection);
  await meeting.show({ chatId: '7', messages: answered });
  api.readChatMeeting.mockResolvedValue(chatMeeting([name, work], '2'));
  await meeting.retry();
  expect(meeting.now.leftOutIds).toEqual(new Set(['a']));
});

test('left out: a browser that refuses its storage keeps the choice while the chat is open', async () => {
  const refuse = () => {
    throw new DOMException('Refused', 'SecurityError');
  };
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(refuse);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(refuse);
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(refuse);
  api.readChatMeeting.mockResolvedValue(chatMeeting([name, work]));
  const meeting = await open();
  await meeting.toggle('a');
  api.readChatMeeting.mockResolvedValue(chatMeeting([name, day], '2'));
  await meeting.show({ chatId: '7', messages: answered });
  expect(meeting.now.leftOutIds).toEqual(new Set(['a']));
  expect(() => forgetLeftOut('7')).not.toThrow();
});

test.each(['{', '"a"', '{"a":true}', '[1,null]'])(
  'left out: a stored value that is no list of ids counts for nothing: %s',
  async (stored) => {
    api.readChatMeeting.mockResolvedValue(chatMeeting([name]));
    let meeting = await open();
    await meeting.toggle('a');
    const key = Object.keys(localStorage)[0];
    if (!key) throw new Error('Nothing was kept');
    meeting.close();
    localStorage.setItem(key, stored);
    meeting = await open();
    expect(meeting.now.leftOutIds).toEqual(new Set());
  },
);

test('left out: the entry of a deleted chat goes, and that of another one stays', async () => {
  api.readChatMeeting.mockResolvedValue(chatMeeting([name]));
  const meeting = await open();
  await meeting.toggle('a');
  await meeting.show({ chatId: '8', messages: [first] });
  await meeting.toggle('a');
  expect(localStorage).toHaveLength(2);
  forgetLeftOut('7');
  expect(Object.keys(localStorage)).toEqual([expect.stringMatching(/\.8$/)]);
});
