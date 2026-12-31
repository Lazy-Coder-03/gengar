import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { createMeetingApiFake } from './meeting-api-fake.ts';
import type { MeetingState } from './meeting-types.ts';
import type { Answer } from './types.ts';
import { useFirstMeeting } from './use-first-meeting.ts';

const NEVER: MeetingState = { isOpeningDue: false, unfinishedChatId: null, wasFinished: false };
const UNFINISHED: MeetingState = { ...NEVER, unfinishedChatId: '40' };
const FINISHED: MeetingState = { ...NEVER, wasFinished: true };
const noConnection: Answer<never> = { ok: false, failure: { kind: 'no-connection' } };
const loginEnded: Answer<never> = { ok: false, failure: { kind: 'login-ended' } };

let api: ReturnType<typeof createMeetingApiFake>;
const on = {
  onOpen: vi.fn(),
  onNotOpened: vi.fn(),
  onLoginEnded: vi.fn(),
};

beforeEach(() => {
  api = createMeetingApiFake();
  for (const told of Object.values(on)) told.mockReset();
});

function ok<Value>(value: Value): Answer<Value> {
  return { ok: true, value };
}

/** Answers the next request only when the test says so. */
function hold<Value>(route: { mockReturnValueOnce(answer: Promise<Answer<Value>>): unknown }) {
  let give = (_answer: Answer<Value>) => {};
  route.mockReturnValueOnce(
    new Promise((resolve) => {
      give = resolve;
    }),
  );
  return (given: Answer<Value>) => act(async () => give(given));
}

async function open(first = { place: 'chat 1' }) {
  const drawn = renderHook((given) => useFirstMeeting({ api, ...on, ...given }), {
    initialProps: first,
    wrapper: StrictMode,
  });
  await act(async () => {});
  return drawn;
}

test.each([
  [NEVER, 'Start the first meeting'],
  [UNFINISHED, 'Carry on the first meeting'],
  [FINISHED, 'Run the first meeting again'],
  [{ ...UNFINISHED, wasFinished: true }, 'Carry on the new meeting'],
])('the words of the row name what a press does: %j', async (state, words) => {
  api.readMeeting.mockResolvedValue(ok(state));
  const { result } = await open();
  expect(result.current.words).toBe(words);
});

test('there are no words until the server has answered, and a failed read keeps the last ones', async () => {
  api.readMeeting.mockResolvedValue(noConnection);
  const { result } = await open();
  expect(result.current.words).toBeUndefined();
  api.readMeeting.mockResolvedValue(ok(FINISHED));
  await act(async () => void window.dispatchEvent(new Event('focus')));
  expect(result.current.words).toBe('Run the first meeting again');
  api.readMeeting.mockRejectedValue(new Error('lost'));
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
  expect(result.current.words).toBe('Run the first meeting again');
});

test('the answer to an older read changes nothing', async () => {
  const { result } = await open();
  const give = hold(api.readMeeting);
  act(() => void result.current.read());
  api.readMeeting.mockResolvedValue(ok(FINISHED));
  await act(async () => result.current.read());
  await give(ok(UNFINISHED));
  expect(result.current.words).toBe('Run the first meeting again');
});

test('a start opens the chat that the server names, once, and reads the words again', async () => {
  const { result } = await open();
  const give = hold(api.startMeeting);
  act(() => {
    void result.current.start();
    void result.current.start();
  });
  expect(result.current.isStarting).toBe(true);
  act(() => void result.current.start());
  expect(api.startMeeting).toHaveBeenCalledOnce();
  api.readMeeting.mockResolvedValue(ok(UNFINISHED));
  await give(ok('40'));
  expect(on.onOpen.mock.calls).toEqual([['40']]);
  expect(result.current.isStarting).toBe(false);
  expect(result.current.words).toBe('Carry on the first meeting');
  expect(on.onNotOpened).not.toHaveBeenCalled();
});

test.each([
  ['a failed answer', () => Promise.resolve(noConnection), 0],
  ['a lost one', () => Promise.reject(new Error('lost')), 0],
  ['an ended login', () => Promise.resolve(loginEnded), 1],
])('%s to a start is told until the next press', async (_, answer, timesLoginEnded) => {
  const { result } = await open();
  api.startMeeting.mockImplementationOnce(answer);
  const reads = api.readMeeting.mock.calls.length;
  await act(async () => result.current.start());
  expect(result.current.hasFailed).toBe(true);
  expect(result.current.isStarting).toBe(false);
  expect(on.onLoginEnded).toHaveBeenCalledTimes(timesLoginEnded);
  expect(on.onOpen).not.toHaveBeenCalled();
  // The meeting can be there although its answer was lost.
  expect(api.readMeeting.mock.calls.length).toBeGreaterThan(reads);

  const give = hold(api.startMeeting);
  act(() => void result.current.start());
  expect(result.current.hasFailed).toBe(false);
  await give(ok('40'));
  expect(on.onOpen).toHaveBeenCalledOnce();
});

test('a start whose answer comes after the owner has gone on opens nothing', async () => {
  const { result, rerender } = await open();
  const give = hold(api.startMeeting);
  act(() => void result.current.start());
  rerender({ place: 'chat 2' });
  // Also when the owner has come back since.
  rerender({ place: 'chat 1' });
  await give(ok('40'));
  expect(on.onOpen).not.toHaveBeenCalled();
  expect(on.onNotOpened.mock.calls).toEqual([['40']]);

  await act(async () => result.current.start());
  expect(on.onOpen).toHaveBeenCalledOnce();
});
