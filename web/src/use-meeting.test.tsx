import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import {
  chatMeeting,
  createMeetingApiFake,
  meetingPoint,
  NEWER_LIST,
  pointRefused,
} from './meeting-api-fake.ts';
import type { ChatMeeting, SavedPoints } from './meeting-types.ts';
import type { Answer, ShownMessage } from './types.ts';
import { forgetLeftOut, NOT_KNOWN, useMeeting } from './use-meeting.ts';

const name = meetingPoint('a', 'Call me Robin');
const work = meetingPoint('b', 'Repairs old radios');
const day = meetingPoint('c', 'Is at the workshop until four');
const noConnection: Answer<never> = { ok: false, failure: { kind: 'no-connection' } };
const loginEnded: Answer<never> = { ok: false, failure: { kind: 'login-ended' } };

let api: ReturnType<typeof createMeetingApiFake>;
const onLoginEnded = vi.fn();
const onNewList = vi.fn();
const onSaved = vi.fn();
const onNotSaved = vi.fn();
const onChatChanged = vi.fn();
const onSaveAnswered = vi.fn();
const told = {
  onLoginEnded,
  onNewList,
  onSaveAnswered,
  onSaved,
  onNotSaved,
  onChatChanged,
};

beforeEach(() => {
  api = createMeetingApiFake();
  localStorage.clear();
  for (const heard of Object.values(told)) heard.mockClear();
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
    (props: Given) => useMeeting(props.chatId, props.messages, { api, ...told }),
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
    async save() {
      act(() => view.result.current.save());
      await act(async () => {});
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

/** Keeps every save waiting, as `holdReads` does the reads. */
function holdSaves() {
  const held: ((answer: Answer<SavedPoints>) => void)[] = [];
  api.savePoints.mockImplementation(() => new Promise((resolve) => held.push(resolve)));
  return held;
}

function saved(savedCount: number, isRepeat = false): Answer<SavedPoints> {
  return { ok: true, value: { savedCount, isRepeat } };
}

/** A meeting whose list has three points, with the second one left out. */
async function openWithOneLeftOut() {
  api.readChatMeeting.mockResolvedValue(chatMeeting([name, work, day], '4'));
  const meeting = await open();
  await meeting.toggle('b');
  return meeting;
}

test('save: a press sends the kept ids once, and nothing can be pressed until the answer', async () => {
  const saves = holdSaves();
  const meeting = await openWithOneLeftOut();
  await meeting.save();
  await meeting.save();
  expect(api.savePoints.mock.calls).toEqual([['7', '4', ['a', 'c']]]);
  expect(meeting.now.isSaving).toBe(true);
  await meeting.toggle('a');
  expect(meeting.now.leftOutIds).toEqual(new Set(['b']));

  await act(async () => saves[0]?.(saved(2)));
  expect(meeting.now).toMatchObject({ isSaving: false, list: undefined, messagesAbove: 1 });
  expect(meeting.now.saved).toMatchObject({ savedCount: 2, isRepeat: false, keptCount: 2 });
  expect(onSaved.mock.calls).toEqual([['7', meeting.now.saved]]);
  expect(localStorage).toHaveLength(0);
});

test('save: the points sent are those shown as kept, whatever another tab has stored', async () => {
  const meeting = await openWithOneLeftOut();
  const other = await open();
  await other.toggle('c');
  await meeting.save();
  expect(api.savePoints.mock.calls).toEqual([['7', '4', ['a', 'c']]]);
});

test('save: none is sent while a reply runs or a message is on its way', async () => {
  const meeting = await openWithOneLeftOut();
  for (const messages of [asked, [first, message('2', 'user')]]) {
    await meeting.show({ chatId: '7', messages });
    expect(meeting.now.isReplyUnderWay).toBe(true);
    await meeting.save();
  }
  expect(api.savePoints).not.toHaveBeenCalled();
  await meeting.show({ chatId: '7', messages: answered });
  await meeting.save();
  expect(api.savePoints).toHaveBeenCalledOnce();
});

test('save: a read from before it does not bring the saved list back', async () => {
  const meeting = await openWithOneLeftOut();
  const reads = holdReads();
  await meeting.show({ chatId: '7', messages: answered });
  await meeting.save();
  await act(async () => reads[0]?.(chatMeeting([name, work, day], '4')));
  expect(meeting.now.list).toBeUndefined();
  expect(meeting.now.saved?.savedCount).toBe(2);
  expect(onNewList).not.toHaveBeenCalled();
});

test('save: nor does one whose answer comes in the same moment as that to the save', async () => {
  const meeting = await openWithOneLeftOut();
  const reads = holdReads();
  const saves = holdSaves();
  await meeting.show({ chatId: '7', messages: answered });
  await meeting.save();
  await act(async () => {
    saves[0]?.(saved(2));
    reads[0]?.(chatMeeting([name, work, day], '4'));
  });
  expect(meeting.now.list).toBeUndefined();
  expect(meeting.now.saved?.savedCount).toBe(2);
  expect(onNewList).not.toHaveBeenCalled();
});

test('save: what another window left out of a newer list stays left out', async () => {
  const saves = holdSaves();
  const meeting = await openWithOneLeftOut();
  await meeting.save();
  api.readChatMeeting.mockResolvedValue(chatMeeting([meetingPoint('d', 'Keeps bees')], '5'));
  const other = await open();
  await other.toggle('d');
  await act(async () => saves[0]?.(saved(2, true)));
  await other.show({ chatId: '7', messages: answered });
  expect(other.now.leftOutIds).toEqual(new Set(['d']));
});

test('save: the line stays where the list stood, until another list comes under the last reply', async () => {
  const meeting = await openWithOneLeftOut();
  await meeting.save();
  await meeting.show({ chatId: '7', messages: asked });
  api.readChatMeeting.mockResolvedValue(chatMeeting(null));
  await meeting.show({ chatId: '7', messages: answered });
  expect(meeting.now).toMatchObject({ messagesAbove: 1, isWaiting: false });
  expect(meeting.now.saved).toBeDefined();
  api.readChatMeeting.mockResolvedValue(chatMeeting([day], '5'));
  const more = [...answered, message('4', 'user'), message('5', 'assistant')];
  await meeting.show({ chatId: '7', messages: more });
  expect(meeting.now).toMatchObject({ messagesAbove: 5, isWaiting: false, saved: undefined });
  expect(meeting.now.list?.id).toBe('5');
});

test('save: an answer that comes after a newer list leaves that one alone', async () => {
  const saves = holdSaves();
  const meeting = await openWithOneLeftOut();
  await meeting.save();
  api.readChatMeeting.mockResolvedValue(chatMeeting([work, day], '5'));
  await meeting.show({ chatId: '7', messages: answered });
  await act(async () => saves[0]?.(saved(2)));
  expect(meeting.now).toMatchObject({ isSaving: false, saved: undefined });
  expect(meeting.now.list?.id).toBe('5');
  expect(meeting.now.leftOutIds).toEqual(new Set(['b']));
  expect(onSaved).toHaveBeenCalledOnce();
});

test('save: a chat opened again waits for the answer, which is told once', async () => {
  const saves = holdSaves();
  const meeting = await openWithOneLeftOut();
  await meeting.save();
  await meeting.show({ chatId: '8', messages: [first] });
  expect(meeting.now.isSaving).toBe(false);
  await meeting.show({ chatId: '7', messages: [first] });
  expect(meeting.now.isSaving).toBe(true);
  await meeting.save();
  expect(api.savePoints).toHaveBeenCalledOnce();
  await act(async () => saves[0]?.(saved(2)));
  expect(meeting.now.saved?.savedCount).toBe(2);
  expect(onSaved).toHaveBeenCalledOnce();
});

test('save: an answer after the chat was left changes no other chat, and drops what was left out', async () => {
  const saves = holdSaves();
  const meeting = await openWithOneLeftOut();
  await meeting.save();
  await meeting.show({ chatId: '8', messages: [first] });
  await act(async () => saves[0]?.(saved(2)));
  expect(meeting.now.list?.id).toBe('4');
  expect(meeting.now.saved).toBeUndefined();
  expect(onSaved).not.toHaveBeenCalled();
  expect(localStorage).toHaveLength(0);
});

test('not saved: a refused point is named until it is left out, and the list stays', async () => {
  const meeting = await openWithOneLeftOut();
  api.savePoints.mockResolvedValue(pointRefused('c'));
  await meeting.save();
  expect(meeting.now.refused).toEqual({
    pointId: 'c',
    sentence: expect.stringContaining('reads as a secret'),
  });
  expect(meeting.now).toMatchObject({ isSaving: false, notSaved: undefined });
  expect(meeting.now.list?.points).toHaveLength(3);
  // It is an alert, so the status line does not say it too.
  expect(onNotSaved).not.toHaveBeenCalled();
  await meeting.toggle('a');
  expect(meeting.now.refused).toBeDefined();
  await meeting.toggle('c');
  await meeting.toggle('c');
  expect(meeting.now.refused).toBeUndefined();
});

test('not saved: the reason goes too when another tab leaves the point out', async () => {
  const meeting = await openWithOneLeftOut();
  const other = await open();
  api.savePoints.mockResolvedValue(pointRefused('c'));
  await meeting.save();
  await other.toggle('c');
  act(() => void window.dispatchEvent(new StorageEvent('storage', { key: null })));
  expect(meeting.now.refused).toBeUndefined();
});

test('not saved: the reason goes with the list, also where the next one has the point', async () => {
  const meeting = await openWithOneLeftOut();
  api.savePoints.mockResolvedValue(pointRefused('c'));
  await meeting.save();
  await meeting.show({ chatId: '7', messages: asked });
  expect(meeting.now.refused).toBeDefined();
  api.readChatMeeting.mockResolvedValue(chatMeeting([name, day], '5'));
  await meeting.show({ chatId: '7', messages: answered });
  expect(meeting.now.list?.id).toBe('5');
  expect(meeting.now.refused).toBeUndefined();
});

test('not saved: the reason of a point goes with the next answer', async () => {
  const meeting = await openWithOneLeftOut();
  api.savePoints.mockResolvedValue(pointRefused('c'));
  await meeting.save();
  api.savePoints.mockResolvedValue(noConnection);
  await meeting.save();
  expect(meeting.now).toMatchObject({ refused: undefined, notSaved: NOT_KNOWN });
  api.savePoints.mockResolvedValue(pointRefused('c'));
  await meeting.save();
  api.savePoints.mockResolvedValue(NEWER_LIST);
  await meeting.save();
  expect(meeting.now.refused).toBeUndefined();
});

test('not saved: a newer list has the list read again, under the sentence of the server', async () => {
  const meeting = await openWithOneLeftOut();
  await meeting.show({ chatId: '7', messages: answered });
  onNewList.mockClear();
  api.savePoints.mockResolvedValue(NEWER_LIST);
  const reads = holdReads();
  await meeting.save();
  const sentence = 'Not saved: a newer list has come. Read it, then save.';
  expect(meeting.now).toMatchObject({ notSaved: sentence, isSaving: false });
  // Nothing has come after the list, so it does not go above the last reply for the read.
  meeting.move();
  expect(meeting.now).toMatchObject({ messagesAbove: 3, isWaiting: false });
  await act(async () => reads[0]?.(chatMeeting([name, day], '5')));
  expect(meeting.now.list?.id).toBe('5');
  expect(meeting.now.notSaved).toBe(sentence);
  expect(onNotSaved.mock.calls).toEqual([['7', sentence]]);
  // The words of the new list would take the place of that sentence before it is heard.
  expect(onNewList).not.toHaveBeenCalled();
  expect(onChatChanged).toHaveBeenCalledOnce();

  // It is over once a reply has ended since, as the one that the server names.
  const more = [...answered, message('4', 'user')];
  await meeting.show({ chatId: '7', messages: [...more, message('5', 'assistant', 'running')] });
  expect(meeting.now).toMatchObject({ notSaved: sentence, isReplyUnderWay: true });
  await meeting.show({ chatId: '7', messages: [...more, message('5', 'assistant')] });
  expect(meeting.now.notSaved).toBeUndefined();
});

test.each<[string, Answer<never>]>([
  ['no answer', noConnection],
  ['a gateway', { ok: false, failure: { kind: 'refused', status: 502, sentence: 'Bad Gateway' } }],
])('not saved: after %s nothing is sent again by itself, and a press does', async (_, answer) => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const meeting = await openWithOneLeftOut();
  api.savePoints.mockResolvedValue(answer);
  await meeting.save();
  expect(meeting.now).toMatchObject({ notSaved: NOT_KNOWN, isSaving: false });
  expect(meeting.now.leftOutIds).toEqual(new Set(['b']));
  expect(onNotSaved.mock.calls).toEqual([['7', NOT_KNOWN]]);
  await act(async () => void window.dispatchEvent(new Event('online')));
  await act(async () => void vi.advanceTimersByTime(60_000));
  expect(api.savePoints).toHaveBeenCalledOnce();

  api.savePoints.mockResolvedValue(saved(7, true));
  await meeting.save();
  expect(meeting.now).toMatchObject({ notSaved: undefined });
  expect(meeting.now.saved).toMatchObject({ savedCount: 7, isRepeat: true });
});

test('not saved: an ended login and a chat that is gone are told as such', async () => {
  const meeting = await openWithOneLeftOut();
  api.savePoints.mockResolvedValue(loginEnded);
  await meeting.save();
  expect(onLoginEnded).toHaveBeenCalledOnce();
  const sentence = 'This chat does not exist';
  const gone: Answer<never> = { ok: false, failure: { kind: 'refused', status: 404, sentence } };
  api.savePoints.mockResolvedValue(gone);
  await meeting.save();
  expect(onChatChanged).toHaveBeenCalledOnce();
  expect(meeting.now).toMatchObject({ notSaved: undefined, isSaving: false });
  expect(onNotSaved).not.toHaveBeenCalled();
});

test('not saved: a refusal after the chat was left changes nothing in another one', async () => {
  const saves = holdSaves();
  const meeting = await openWithOneLeftOut();
  await meeting.save();
  await meeting.show({ chatId: '8', messages: [first] });
  await act(async () => saves[0]?.(pointRefused('a')));
  await meeting.show({ chatId: '7', messages: [first] });
  await meeting.save();
  await meeting.show({ chatId: '8', messages: [first] });
  await act(async () => saves[1]?.(noConnection));
  expect(meeting.now).toMatchObject({ refused: undefined, notSaved: undefined, isSaving: false });
  expect(onNotSaved).not.toHaveBeenCalled();
});
