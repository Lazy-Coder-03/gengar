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
  onOpenByItself: vi.fn(),
  onNotOpened: vi.fn(),
  onNotOpenedByItself: vi.fn(),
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

const AT_START = { place: 'chat 1', isLoadedAtBareAddress: true, isBoxEmpty: true };

async function open(first = AT_START) {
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
])(
  '%s to a start stays told until the next start is answered',
  async (_, answer, timesLoginEnded) => {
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
    expect(result.current.hasFailed).toBe(true);
    await give(ok('40'));
    expect(result.current.hasFailed).toBe(false);
    expect(on.onOpen).toHaveBeenCalledOnce();
  },
);

test('a start whose answer comes after the owner has gone on opens nothing', async () => {
  const { result, rerender } = await open();
  const give = hold(api.startMeeting);
  act(() => void result.current.start());
  rerender({ ...AT_START, place: 'chat 2' });
  // Also when the owner has come back since.
  rerender(AT_START);
  await give(ok('40'));
  expect(on.onOpen).not.toHaveBeenCalled();
  expect(on.onNotOpened.mock.calls).toEqual([['40']]);

  await act(async () => result.current.start());
  expect(on.onOpen).toHaveBeenCalledOnce();
});

const DUE: MeetingState = { ...NEVER, isOpeningDue: true };

function openingIsDue() {
  // A new object with each answer, as from the server.
  api.readMeeting.mockImplementation(async () => ok({ ...DUE }));
}

test('a meeting that is due is claimed once and opens by itself', async () => {
  openingIsDue();
  const give = hold(api.claimOpening);
  const { result } = await open();
  expect(api.claimOpening).toHaveBeenCalledOnce();
  await act(async () => void window.dispatchEvent(new Event('focus')));
  api.readMeeting.mockResolvedValue(ok(UNFINISHED));
  await give(ok('40'));
  expect(on.onOpenByItself.mock.calls).toEqual([['40']]);
  expect(on.onOpen).not.toHaveBeenCalled();
  expect(on.onNotOpened).not.toHaveBeenCalled();
  expect(on.onNotOpenedByItself).not.toHaveBeenCalled();
  expect(result.current.words).toBe('Carry on the first meeting');
  expect(api.claimOpening).toHaveBeenCalledOnce();
});

test.each([
  ['it is not due', NEVER, {}],
  ['the page was loaded at the address of a chat', DUE, { isLoadedAtBareAddress: false }],
  ['the message box holds something', DUE, { isBoxEmpty: false }],
])('no opening is claimed when %s', async (_, state, given) => {
  api.readMeeting.mockResolvedValue(ok(state));
  await open({ ...AT_START, ...given });
  expect(api.claimOpening).not.toHaveBeenCalled();
});

// A scroll by wheel, finger, key or bar begins with one of these.
const ACTS = [
  'pointerdown',
  'keydown',
  'wheel',
  'touchstart',
  'input',
  'click',
  'drop',
  'popstate',
];

test.each(ACTS)('no opening is claimed after a %s, nor at a later look', async (name) => {
  // The first of two reads, as in strict mode, is older than the second.
  hold(api.readMeeting);
  const give = hold(api.readMeeting);
  openingIsDue();
  await open();
  document.body.dispatchEvent(new Event(name, { bubbles: true }));
  await give(ok(DUE));
  await act(async () => void window.dispatchEvent(new Event('focus')));
  expect(api.readMeeting.mock.calls.length).toBeGreaterThan(2);
  expect(api.claimOpening).not.toHaveBeenCalled();
});

test('a scroll that the page makes by itself does not keep the meeting away', async () => {
  // The first of two reads, as in strict mode, is older than the second.
  hold(api.readMeeting);
  const give = hold(api.readMeeting);
  openingIsDue();
  await open();
  document.body.dispatchEvent(new Event('scroll', { bubbles: true }));
  await give(ok(DUE));
  await act(async () => void window.dispatchEvent(new Event('focus')));
  expect(on.onOpenByItself).not.toHaveBeenCalled();
  expect(api.claimOpening).toHaveBeenCalledOnce();
});

test('a page that nobody looks at claims the opening once it is looked at', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  openingIsDue();
  await open();
  expect(api.claimOpening).not.toHaveBeenCalled();
  visibility.mockReturnValue('visible');
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
  expect(api.claimOpening).toHaveBeenCalledOnce();
  visibility.mockRestore();
});

test.each(ACTS)('a %s while the claim is on its way keeps the page where it is', async (name) => {
  openingIsDue();
  const give = hold(api.claimOpening);
  await open();
  document.body.dispatchEvent(new Event(name, { bubbles: true }));
  await give(ok('40'));
  expect(on.onOpenByItself).not.toHaveBeenCalled();
  expect(on.onNotOpenedByItself.mock.calls).toEqual([['40']]);
  expect(on.onNotOpened).not.toHaveBeenCalled();
});

test('text that comes from another tab while the claim is on its way keeps the page there', async () => {
  openingIsDue();
  const give = hold(api.claimOpening);
  const { rerender } = await open();
  rerender({ ...AT_START, isBoxEmpty: false });
  await give(ok('40'));
  expect(on.onOpenByItself).not.toHaveBeenCalled();
  expect(on.onNotOpenedByItself.mock.calls).toEqual([['40']]);
  expect(on.onNotOpened).not.toHaveBeenCalled();
});

test.each([
  ['a refusal, as another tab was first', () => createMeetingApiFake().claimOpening(), 0],
  ['no connection', () => Promise.resolve(noConnection), 0],
  ['a lost answer', () => Promise.reject(new Error('lost')), 0],
  ['an ended login', () => Promise.resolve(loginEnded), 1],
])('%s to the claim opens nothing and asks no second time', async (_, answer, timesLoginEnded) => {
  openingIsDue();
  api.claimOpening.mockImplementationOnce(answer);
  const { result } = await open();
  await act(async () => void window.dispatchEvent(new Event('focus')));
  expect(api.claimOpening).toHaveBeenCalledOnce();
  expect(on.onOpenByItself).not.toHaveBeenCalled();
  expect(on.onNotOpened).not.toHaveBeenCalled();
  expect(on.onNotOpenedByItself).not.toHaveBeenCalled();
  expect(on.onLoginEnded).toHaveBeenCalledTimes(timesLoginEnded);
  expect(result.current.hasFailed).toBe(false);
});

test('the claim says nothing while a press on the row opens the same meeting', async () => {
  openingIsDue();
  const giveClaim = hold(api.claimOpening);
  const { result } = await open();
  const giveStart = hold(api.startMeeting);
  window.dispatchEvent(new Event('pointerdown'));
  act(() => void result.current.start());
  await giveClaim(ok('40'));
  expect(on.onNotOpened).not.toHaveBeenCalled();
  expect(on.onNotOpenedByItself).not.toHaveBeenCalled();
  await giveStart(ok('40'));
  expect(on.onOpen.mock.calls).toEqual([['40']]);
  expect(on.onNotOpened).not.toHaveBeenCalled();
});
