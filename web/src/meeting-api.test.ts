import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMeetingApi, refusedPointIn } from './meeting-api.ts';
import { meetingPoint } from './meeting-api-fake.ts';
import type { Failure } from './types.ts';

const fetchFake = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchFake);
});

afterEach(() => {
  fetchFake.mockReset();
  vi.unstubAllGlobals();
});

function answerWith(status: number, body: unknown) {
  fetchFake.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
}

const api = createMeetingApi();
const notAsPromised = { ok: false, failure: { kind: 'refused', status: 200 } };
const list = { id: '5', points: [meetingPoint('a', 'Call me Robin', ['Is called Rob'])] };

test('the meeting is read', async () => {
  const value = { isOpeningDue: true, unfinishedChatId: '7', wasFinished: false };
  answerWith(200, value);
  expect(await api.readMeeting()).toEqual({ ok: true, value });
  expect(fetchFake.mock.calls[0]?.[0]).toBe('/api/meeting');
  expect(fetchFake.mock.calls[0]?.[1]).toMatchObject({ method: 'GET' });
  answerWith(200, { ...value, unfinishedChatId: null });
  expect(await api.readMeeting()).toMatchObject({ ok: true, value: { unfinishedChatId: null } });
});

test.each([
  ['/api/meeting', api.startMeeting],
  ['/api/meeting/opening', api.claimOpening],
])('%s gives the chat', async (address, open) => {
  answerWith(200, { chatId: '7' });
  expect(await open()).toEqual({ ok: true, value: '7' });
  expect(fetchFake.mock.calls[0]?.[0]).toBe(address);
  expect(fetchFake.mock.calls[0]?.[1]).toMatchObject({ method: 'POST' });
  answerWith(200, { id: '7' });
  expect(await open()).toMatchObject(notAsPromised);
});

test.each([
  ['a normal chat', null],
  ['a meeting without a list', { isFinished: false, list: null }],
  ['a finished meeting with a list', { isFinished: true, list }],
  ['a list without points', { isFinished: false, list: { id: '5', points: [] } }],
])("a chat's meeting is read: %s", async (_, meeting) => {
  answerWith(200, { meeting });
  expect(await api.readChatMeeting('7')).toEqual({ ok: true, value: meeting });
  expect(fetchFake.mock.calls[0]?.[0]).toBe('/api/chats/7/meeting');
});

test.each([
  {},
  { meeting: { list: null } },
  { meeting: { isFinished: false } },
  { meeting: { isFinished: false, list: { id: 5, points: [] } } },
  { meeting: { isFinished: false, list: { id: '5' } } },
  { meeting: { isFinished: false, list: { id: '5', points: [null] } } },
  { meeting: { isFinished: false, list: { id: '5', points: [{ id: 'a', text: 'Tea' }] } } },
  {
    meeting: {
      isFinished: false,
      list: { id: '5', points: [{ id: 'a', text: 'Tea', replaces: [{ id: '3' }] }] },
    },
  },
])('a meeting that is not as it should be is none: %j', async (body) => {
  answerWith(200, body);
  expect(await api.readChatMeeting('7')).toMatchObject(notAsPromised);
});

test('a save sends the ids of the kept points and no text', async () => {
  answerWith(200, { savedCount: 1, isRepeat: false });
  const value = { savedCount: 1, isRepeat: false };
  expect(await api.savePoints('7', '5', ['a'])).toEqual({ ok: true, value });
  const [address, options] = fetchFake.mock.calls[0] ?? [];
  expect(address).toBe('/api/chats/7/meeting/lists/5/save');
  expect(options).toMatchObject({ method: 'POST', body: '{"kept":["a"]}' });
  answerWith(200, { savedCount: 1 });
  expect(await api.savePoints('7', '5', ['a'])).toMatchObject(notAsPromised);
});

test('a refused save keeps the point that it names', async () => {
  const body = { error: 'Not saved: this looks like a password.', pointId: 'a' };
  answerWith(422, body);
  const answer = await api.savePoints('7', '5', ['a']);
  const failure: Failure = { kind: 'refused', status: 422, sentence: body.error, body };
  expect(answer).toEqual({ ok: false, failure });
  expect(refusedPointIn(failure)).toEqual({ pointId: 'a', sentence: body.error });
  expect(refusedPointIn({ ...failure, body: { error: body.error } })).toBeUndefined();
  expect(refusedPointIn({ ...failure, status: 409 })).toBeUndefined();
});
