import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createApi } from './api.ts';
import type { Answer, Api } from './types.ts';
import { useChatDeletion } from './use-chat-deletion.ts';

const LOST =
  'The server’s answer did not come. The chat may already be deleted. Press Delete to try again.';

const done: Answer<undefined> = { ok: true, value: undefined };
const noConnection: Answer<never> = { ok: false, failure: { kind: 'no-connection' } };
const loginEnded: Answer<never> = { ok: false, failure: { kind: 'login-ended' } };
const noSuchChat = refused(404, 'This chat does not exist');
const busy = refused(409, 'This chat already has a reply running');

function refused(status: number, sentence: string): Answer<never> {
  return { ok: false, failure: { kind: 'refused', status, sentence } };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Each request waits until the test answers it.
function setUp() {
  const waiting: ((answer: Answer<undefined>) => void)[] = [];
  const deleteChat = vi.fn<Api['deleteChat']>(
    () => new Promise((resolve) => waiting.push(resolve)),
  );
  const callbacks = { reloadList: vi.fn(), onDeleted: vi.fn(), onLoginEnded: vi.fn() };
  const api = { deleteChat } as unknown as Api;
  const { result, rerender } = renderHook((props) => useChatDeletion({ api, ...props }), {
    initialProps: callbacks,
    wrapper: StrictMode,
  });

  const ask = (chatId: string) => act(() => result.current.ask(chatId));
  const keep = () => act(() => result.current.keep());
  // Not awaited, so that the test goes on while the request is out.
  const confirm = () => act(() => void result.current.confirm());
  const answer = async (request: number, value: Answer<undefined>) => {
    await act(async () => waiting[request]?.(value));
  };
  return { deleteChat, ...callbacks, result, rerender, ask, keep, confirm, answer };
}

/** A question about chat 7 whose first delete has been answered. */
async function setUpAnswered(value: Answer<undefined>) {
  const deletion = setUp();
  deletion.ask('7');
  deletion.confirm();
  await deletion.answer(0, value);
  return deletion;
}

test('nothing is asked or deleted before a press', () => {
  const { confirm, keep, deleteChat, reloadList, result } = setUp();
  confirm();
  keep();
  expect(result.current.askedChatId).toBeUndefined();
  expect(deleteChat).not.toHaveBeenCalled();
  expect(reloadList).not.toHaveBeenCalled();
});

test('a question that is kept deletes nothing and reads nothing', () => {
  const { ask, keep, confirm, deleteChat, reloadList, onDeleted, result } = setUp();
  ask('7');
  expect(result.current).toMatchObject({ askedChatId: '7', phase: 'asking', keepWord: 'Keep' });
  keep();
  expect(result.current.askedChatId).toBeUndefined();
  confirm();
  expect(deleteChat).not.toHaveBeenCalled();
  expect(reloadList).not.toHaveBeenCalled();
  expect(onDeleted).not.toHaveBeenCalled();
});

test.each([
  ['204', done],
  ['404', noSuchChat],
])('204 and 404 both end as deleted: %s', async (_name, value) => {
  const { ask, confirm, answer, ...deletion } = setUp();
  ask('7');
  confirm();
  expect(deletion.deleteChat.mock.calls).toEqual([['7']]);
  expect(deletion.onDeleted).not.toHaveBeenCalled();
  expect(deletion.result.current).toMatchObject({ askedChatId: '7', phase: 'deleting' });

  await answer(0, value);
  expect(deletion.onDeleted.mock.calls).toEqual([['7']]);
  expect(deletion.reloadList).not.toHaveBeenCalled();
  expect(deletion.onLoginEnded).not.toHaveBeenCalled();
  expect(deletion.result.current).toMatchObject({ askedChatId: undefined, phase: 'asking' });
  expect(deletion.result.current.failureSentence).toBeUndefined();
});

test('409 says the reply could not be saved', async () => {
  const { result, onDeleted } = await setUpAnswered(busy);
  expect(result.current).toMatchObject({
    askedChatId: '7',
    phase: 'failed',
    failureSentence:
      'Not deleted: the reply that ran in this chat could not be saved. The chat is still here. Press Delete to try again.',
  });
  expect(onDeleted).not.toHaveBeenCalled();
});

test.each([400, 403, 499])("another refusal shows the server's sentence: %i", async (status) => {
  const { result, onDeleted } = await setUpAnswered(refused(status, 'This page may not do that'));
  expect(result.current).toMatchObject({
    askedChatId: '7',
    phase: 'failed',
    failureSentence: 'Not deleted. This page may not do that. The chat is still here.',
  });
  expect(onDeleted).not.toHaveBeenCalled();
});

test('an ended login is told', async () => {
  const { result, onDeleted, onLoginEnded } = await setUpAnswered(loginEnded);
  expect(onLoginEnded).toHaveBeenCalledTimes(1);
  expect(result.current).toMatchObject({
    askedChatId: '7',
    phase: 'failed',
    failureSentence: 'Not deleted. Your login has ended.',
  });
  expect(onDeleted).not.toHaveBeenCalled();
});

test.each([
  ['no connection', noConnection],
  ['500', refused(500, 'Something went wrong on the server')],
  ['502', refused(502, 'The server answered 502')],
  ['an unread 200', refused(200, 'The server answered 200')],
  ['a 404 that is not the server’s own', refused(404, 'The server answered 404')],
])('a lost answer says the chat may be deleted: %s', async (_name, value) => {
  const { result, onDeleted, onLoginEnded } = await setUpAnswered(value);
  expect(result.current).toMatchObject({
    askedChatId: '7',
    phase: 'failed',
    failureSentence: LOST,
  });
  expect(onDeleted).not.toHaveBeenCalled();
  expect(onLoginEnded).not.toHaveBeenCalled();
});

test.each([
  ['204', done],
  ['404', noSuchChat],
  ['409', busy],
  ['403', refused(403, 'This page may not do that')],
  ['500', refused(500, 'Something went wrong on the server')],
  ['an unread 200', refused(200, 'The server answered 200')],
  ['no connection', noConnection],
  ['an ended login', loginEnded],
])('no end sends a second DELETE without a press: %s', async (_name, value) => {
  const { deleteChat } = await setUpAnswered(value);
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(deleteChat).toHaveBeenCalledTimes(1);
});

test('a second press before the page has drawn the first sends nothing', () => {
  const { ask, deleteChat, result } = setUp();
  ask('7');
  act(() => {
    void result.current.confirm();
    void result.current.confirm();
  });
  expect(deleteChat).toHaveBeenCalledTimes(1);
});

test('nothing interrupts a delete that is out', async () => {
  const { ask, keep, confirm, answer, deleteChat, reloadList, onDeleted, result } = setUp();
  function pressEverything() {
    confirm();
    keep();
    ask('7');
    ask('8');
    confirm();
    expect(result.current).toMatchObject({ askedChatId: '7', phase: 'deleting' });
  }

  ask('7');
  confirm();
  pressEverything();
  expect(deleteChat.mock.calls).toEqual([['7']]);

  await answer(0, noConnection);
  confirm();
  pressEverything();
  expect(deleteChat.mock.calls).toEqual([['7'], ['7']]);
  expect(reloadList).not.toHaveBeenCalled();

  await answer(1, noSuchChat);
  expect(onDeleted.mock.calls).toEqual([['7']]);
  expect(result.current.askedChatId).toBeUndefined();
});

test('closing after a failure reads the list', async () => {
  const { keep, reloadList, result } = await setUpAnswered(noConnection);
  expect(result.current.keepWord).toBe('Close');
  expect(reloadList).not.toHaveBeenCalled();
  act(() => {
    result.current.keep();
    result.current.keep();
  });
  keep();
  expect(reloadList).toHaveBeenCalledTimes(1);
  expect(result.current.askedChatId).toBeUndefined();
});

test('another try takes the sentence away and leaves Close', async () => {
  const { confirm, answer, result } = await setUpAnswered(noConnection);
  confirm();
  expect(result.current).toMatchObject({ phase: 'deleting', keepWord: 'Close' });
  expect(result.current.failureSentence).toBeUndefined();
  await answer(1, busy);
  expect(result.current).toMatchObject({ phase: 'failed', keepWord: 'Close' });
  expect(result.current.failureSentence).toContain('could not be saved');
});

test.each([
  ['after Close', true],
  ['in place of the failed one', false],
])('a new question starts with Keep: %s', async (_name, isClosedFirst) => {
  const { ask, keep, confirm, deleteChat, result } = await setUpAnswered(noConnection);
  if (isClosedFirst) keep();
  ask('8');
  expect(result.current).toMatchObject({ askedChatId: '8', phase: 'asking', keepWord: 'Keep' });
  expect(result.current.failureSentence).toBeUndefined();
  confirm();
  expect(deleteChat.mock.calls).toEqual([['7'], ['8']]);
});

test('an answer goes to the functions of the last render', async () => {
  const { ask, confirm, answer, rerender, ...first } = setUp();
  const latest = { reloadList: vi.fn(), onDeleted: vi.fn(), onLoginEnded: vi.fn() };
  ask('7');
  confirm();
  rerender(latest);
  await answer(0, done);
  expect(latest.onDeleted.mock.calls).toEqual([['7']]);
  expect(first.onDeleted).not.toHaveBeenCalled();
});

test('an ended login and Close go to the functions of the last render', async () => {
  const { ask, keep, confirm, answer, rerender, ...first } = setUp();
  const latest = { reloadList: vi.fn(), onDeleted: vi.fn(), onLoginEnded: vi.fn() };
  ask('7');
  confirm();
  rerender(latest);
  await answer(0, loginEnded);
  keep();
  expect(latest.onLoginEnded).toHaveBeenCalledTimes(1);
  expect(latest.reloadList).toHaveBeenCalledTimes(1);
  expect(first.onLoginEnded).not.toHaveBeenCalled();
  expect(first.reloadList).not.toHaveBeenCalled();
});

test.each([
  ['the server’s own', '{"error":"This chat does not exist"}', undefined],
  ['a page in front of it', '<h1>Not found</h1>', LOST],
])('a 404 is a deleted chat only from the server: %s', async (_name, body, sentence) => {
  vi.stubGlobal('fetch', async () => new Response(body, { status: 404 }));
  const onDeleted = vi.fn();
  const options = { api: createApi(), reloadList: vi.fn(), onDeleted, onLoginEnded: vi.fn() };
  const { result } = renderHook(() => useChatDeletion(options));
  act(() => result.current.ask('7'));
  await act(() => result.current.confirm());
  expect(onDeleted).toHaveBeenCalledTimes(sentence ? 0 : 1);
  expect(result.current.failureSentence).toBe(sentence);
});

const MAY_BE_DELETED = 'The chat may already be deleted.';

test.each([
  ['an ended login', loginEnded, `Your login has ended. ${MAY_BE_DELETED}`],
  ['403', refused(403, 'Not from here'), `Not from here. ${MAY_BE_DELETED}`],
])('a lost answer is remembered by later failures: %s', async (_name, value, sentence) => {
  const { ask, confirm, answer, result } = await setUpAnswered(noConnection);
  confirm();
  await answer(1, busy);
  expect(result.current.failureSentence).toContain('The chat is still here.');
  confirm();
  await answer(2, value);
  expect(result.current.failureSentence).toBe(sentence);

  // A new question, also one in place of the failed one, forgets it.
  ask('7');
  confirm();
  await answer(3, value);
  expect(result.current.failureSentence).toMatch(/^Not deleted\. /);
});

test('a request that breaks off ends as a lost answer', async () => {
  const { ask, confirm, answer, deleteChat, onDeleted, result } = setUp();
  deleteChat.mockRejectedValueOnce(new Error('The storage is refused'));
  ask('7');
  await act(() => result.current.confirm());
  expect(result.current).toMatchObject({ phase: 'failed', failureSentence: LOST });
  confirm();
  await answer(0, noSuchChat);
  expect(onDeleted.mock.calls).toEqual([['7']]);
});
