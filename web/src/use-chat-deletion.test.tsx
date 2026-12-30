import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createApi } from './api.ts';
import type { Answer, Api, ChatMemory, ChatMemoryLists, MemoryDecision } from './types.ts';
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

const NOTE = 'Older versions of a memory are not listed. They are deleted with it.';
const NONE: ChatMemoryLists = { deleted: [], staying: [], olderVersionsNote: NOTE };
const NOTHING_TO_DECIDE: MemoryDecision = {
  deletedMemoryIds: [],
  keptMemoryIds: [],
  pinnedMemoryIds: [],
};

const createdAt = '2026-12-20T10:00:00.000Z';

function memory(id: string): ChatMemory {
  const text = `Memory ${id}`;
  return { id, text, kind: 'preference', isPinned: false, isReplaced: false, createdAt };
}

/** The lists of a chat whose memories with these ids go, and those that stay. */
function listsOf(ids: string[], stayingIds: string[] = []): ChatMemoryLists {
  const reason = 'It also came up in another chat.';
  const staying = stayingIds.map((id) => ({ ...memory(id), reason }));
  return { ...NONE, deleted: ids.map(memory), staying };
}

/** The refusal of a decision about another list than this one. */
function changedTo(lists: unknown): Answer<never> {
  const sentence = 'The memories of this chat have changed';
  const body = { error: sentence, ...(lists as object) };
  return { ok: false, failure: { kind: 'refused', status: 409, sentence, body } };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Each delete waits until the test answers it, and so does each read when no lists are given.
function setUp(lists: ChatMemoryLists | 'held' = NONE) {
  const waiting: ((answer: Answer<undefined>) => void)[] = [];
  const deleteChat = vi.fn<Api['deleteChat']>(
    () => new Promise((resolve) => waiting.push(resolve)),
  );
  const reads: ((answer: Answer<ChatMemoryLists>) => void)[] = [];
  const readChatMemories = vi.fn<Api['readChatMemories']>(() =>
    lists === 'held'
      ? new Promise((resolve) => reads.push(resolve))
      : Promise.resolve({ ok: true, value: lists }),
  );
  const callbacks = { reloadList: vi.fn(), onDeleted: vi.fn(), onLoginEnded: vi.fn() };
  const api = { deleteChat, readChatMemories } as unknown as Api;
  const { result, rerender } = renderHook((props) => useChatDeletion({ api, ...props }), {
    initialProps: callbacks,
    wrapper: StrictMode,
  });

  const ask = (chatId: string) => act(async () => result.current.ask(chatId));
  const toggle = (id: string) => act(() => result.current.toggleKept(id));
  const keep = () => act(() => result.current.keep());
  // Not awaited, so that the test goes on while the request is out.
  const confirm = () => act(() => void result.current.confirm());
  const answer = async (request: number, value: Answer<undefined>) => {
    await act(async () => waiting[request]?.(value));
  };
  const answerRead = async (request: number, value: Answer<ChatMemoryLists>) => {
    await act(async () => reads[request]?.(value));
  };
  const requests = { deleteChat, readChatMemories, answer, answerRead };
  return { ...requests, ...callbacks, result, rerender, ask, keep, confirm, toggle };
}

/** A question about chat 7 whose first delete has been answered. */
async function setUpAnswered(value: Answer<undefined>) {
  const deletion = setUp();
  await deletion.ask('7');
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

test('a question that is kept deletes nothing and reads nothing', async () => {
  const { ask, keep, confirm, deleteChat, reloadList, onDeleted, result } = setUp();
  await ask('7');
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
  await ask('7');
  confirm();
  expect(deletion.deleteChat.mock.calls).toEqual([['7', NOTHING_TO_DECIDE]]);
  expect(deletion.onDeleted).not.toHaveBeenCalled();
  expect(deletion.result.current).toMatchObject({ askedChatId: '7', phase: 'deleting' });

  await answer(0, value);
  expect(deletion.onDeleted.mock.calls).toEqual([['7', 0]]);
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

test('a second press before the page has drawn the first sends nothing', async () => {
  const { ask, deleteChat, result } = setUp();
  await ask('7');
  act(() => {
    void result.current.confirm();
    void result.current.confirm();
  });
  expect(deleteChat).toHaveBeenCalledTimes(1);
});

test('nothing interrupts a delete that is out', async () => {
  const { ask, keep, confirm, answer, deleteChat, reloadList, onDeleted, result } = setUp();
  async function pressEverything() {
    confirm();
    keep();
    await ask('7');
    await ask('8');
    confirm();
    expect(result.current).toMatchObject({ askedChatId: '7', phase: 'deleting' });
  }

  await ask('7');
  confirm();
  await pressEverything();
  expect(deleteChat.mock.calls).toEqual([['7', NOTHING_TO_DECIDE]]);

  await answer(0, noConnection);
  confirm();
  await pressEverything();
  expect(deleteChat.mock.calls).toEqual([
    ['7', NOTHING_TO_DECIDE],
    ['7', NOTHING_TO_DECIDE],
  ]);
  expect(reloadList).not.toHaveBeenCalled();

  await answer(1, noSuchChat);
  expect(onDeleted.mock.calls).toEqual([['7', 0]]);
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
  await ask('8');
  expect(result.current).toMatchObject({ askedChatId: '8', phase: 'asking', keepWord: 'Keep' });
  expect(result.current.failureSentence).toBeUndefined();
  confirm();
  expect(deleteChat.mock.calls).toEqual([
    ['7', NOTHING_TO_DECIDE],
    ['8', NOTHING_TO_DECIDE],
  ]);
});

test('an answer goes to the functions of the last render', async () => {
  const { ask, confirm, answer, rerender, ...first } = setUp();
  const latest = { reloadList: vi.fn(), onDeleted: vi.fn(), onLoginEnded: vi.fn() };
  await ask('7');
  confirm();
  rerender(latest);
  await answer(0, done);
  expect(latest.onDeleted.mock.calls).toEqual([['7', 0]]);
  expect(first.onDeleted).not.toHaveBeenCalled();
});

test('an ended login and Close go to the functions of the last render', async () => {
  const { ask, keep, confirm, answer, rerender, ...first } = setUp();
  const latest = { reloadList: vi.fn(), onDeleted: vi.fn(), onLoginEnded: vi.fn() };
  await ask('7');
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
  vi.stubGlobal('fetch', async (address: string) =>
    address.endsWith('/memories')
      ? new Response(JSON.stringify(NONE))
      : new Response(body, { status: 404 }),
  );
  const onDeleted = vi.fn();
  const options = { api: createApi(), reloadList: vi.fn(), onDeleted, onLoginEnded: vi.fn() };
  const { result } = renderHook(() => useChatDeletion(options));
  // `ask` waits for no answer, so the read is let through before the press.
  act(() => result.current.ask('7'));
  await act(() => vi.advanceTimersByTimeAsync(10));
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
  await answer(1, value);
  confirm();
  await answer(2, value);
  expect(result.current.failureSentence).toBe(sentence);

  // A new question, also one in place of the failed one, forgets it.
  await ask('7');
  confirm();
  await answer(3, value);
  expect(result.current.failureSentence).toMatch(/^Not deleted\. /);
});

test('a request that breaks off ends as a lost answer', async () => {
  const { ask, confirm, answer, deleteChat, onDeleted, result } = setUp(listsOf([], ['9']));
  deleteChat.mockRejectedValueOnce(new Error('The storage is refused'));
  await ask('7');
  await act(() => result.current.confirm());
  expect(result.current).toMatchObject({ phase: 'failed', failureSentence: LOST });
  confirm();
  await answer(0, noSuchChat);
  expect(onDeleted.mock.calls).toEqual([['7', 0]]);
});

// The memories of the chat

const CHANGED =
  'Not deleted: the memories of this chat have changed. Look at the list, then press Delete again.';

const KEPT_ONE_GONE =
  ' A memory you kept is no longer listed. It may go with the one that replaced it.';

test('the list on its way: nothing can be deleted before it stands', async () => {
  const { ask, confirm, answerRead, deleteChat, readChatMemories, result } = setUp('held');
  await ask('7');
  expect(readChatMemories.mock.calls).toEqual([['7']]);
  expect(result.current).toMatchObject({ memoriesState: 'reading', keepWord: 'Keep' });
  confirm();
  expect(deleteChat).not.toHaveBeenCalled();
  expect(result.current.phase).toBe('asking');

  await answerRead(0, { ok: true, value: listsOf(['1', '2'], ['9']) });
  expect(result.current).toMatchObject({ memoriesState: 'read', keepWord: 'Keep chat' });
  expect(result.current.askedMemories?.lists).toEqual(listsOf(['1', '2'], ['9']));
  expect(result.current.listWords).toBe('2 memories go. You can keep each of them');
  confirm();
  expect(deleteChat).toHaveBeenCalledTimes(1);
});

test('no memories: the question is the short one, and its delete decides on nothing', async () => {
  const { ask, confirm, deleteChat, result } = setUp();
  await ask('7');
  expect(result.current).toMatchObject({ memoriesState: 'read', keepWord: 'Keep' });
  expect(result.current.askedMemories).toBeUndefined();
  expect(result.current.listWords).toBeUndefined();
  confirm();
  expect(deleteChat.mock.calls).toEqual([['7', NOTHING_TO_DECIDE]]);
});

test.each<[string, ChatMemoryLists, string | undefined]>([
  ['one goes', listsOf(['1']), '1 memory goes. You can keep it'],
  ['only memories that stay', listsOf([], ['8', '9']), 'No memory goes'],
])('what is told when the list stands: %s', async (_name, lists, words) => {
  const { ask, toggle, result } = setUp(lists);
  await ask('7');
  expect(result.current).toMatchObject({ listWords: words, keepWord: 'Keep chat' });
  // A press on Keep is told by the button alone.
  toggle('1');
  expect(result.current.listWords).toBe(words);
});

test('the decision names each memory once', async () => {
  const { ask, toggle, confirm, deleteChat } = setUp(listsOf(['1', '2', '3', '4'], ['9']));
  await ask('7');
  for (const id of ['2', '4', '3', '4']) toggle(id);
  confirm();
  expect(deleteChat.mock.calls).toEqual([
    ['7', { deletedMemoryIds: ['1', '4'], keptMemoryIds: ['2', '3'], pinnedMemoryIds: [] }],
  ]);
});

test('everything kept: the chat goes alone', async () => {
  const { ask, toggle, confirm, answer, deleteChat, onDeleted } = setUp(listsOf(['1', '2']));
  await ask('7');
  toggle('1');
  toggle('2');
  confirm();
  expect(deleteChat.mock.calls).toEqual([
    ['7', { deletedMemoryIds: [], keptMemoryIds: ['1', '2'], pinnedMemoryIds: [] }],
  ]);
  await answer(0, done);
  expect(onDeleted.mock.calls).toEqual([['7', 2]]);
});

test('while the chat is deleted no choice changes', async () => {
  const { ask, toggle, confirm, answer, result } = setUp(listsOf(['1', '2']));
  await ask('7');
  toggle('1');
  confirm();
  toggle('1');
  toggle('2');
  expect(result.current.askedMemories?.keptIds).toEqual(new Set(['1']));
  await answer(0, noConnection);
  expect(result.current.askedMemories?.keptIds).toEqual(new Set(['1']));
});

test.each([
  ['the answer was lost', noConnection, 'again with the same choices, or close'],
  ['the reply could not be saved', busy, 'could not be saved'],
])('the list and the choices stay, and are sent again: %s', async (_name, given, words) => {
  const { ask, toggle, confirm, answer, deleteChat, readChatMemories, result } = setUp(
    listsOf(['1', '2']),
  );
  await ask('7');
  toggle('2');
  confirm();
  await answer(0, given);
  expect(result.current).toMatchObject({ phase: 'failed', keepWord: 'Close', isPaused: false });
  expect(result.current.failureSentence).toContain(words);
  expect(result.current.failureNumber).toBeUndefined();
  confirm();
  const decision = { deletedMemoryIds: ['1'], keptMemoryIds: ['2'], pinnedMemoryIds: [] };
  expect(deleteChat.mock.calls).toEqual([
    ['7', decision],
    ['7', decision],
  ]);
  expect(readChatMemories).toHaveBeenCalledTimes(1);
});

test('a changed list', async () => {
  const { ask, toggle, confirm, answer, result, ...deletion } = setUp(listsOf(['1', '2', '3']));
  await ask('7');
  toggle('2');
  toggle('3');
  confirm();
  await answer(0, changedTo(listsOf(['5', '1', '2'])));
  expect(result.current).toMatchObject({
    askedChatId: '7',
    phase: 'failed',
    failureSentence: CHANGED + KEPT_ONE_GONE,
    failureNumber: '2 memories go, 1 kept.',
    keepWord: 'Keep chat',
    isPaused: true,
  });
  // The alert tells the new number.
  expect(result.current.listWords).toBeUndefined();
  expect(result.current.askedMemories?.lists).toMatchObject(listsOf(['5', '1', '2']));
  expect(result.current.askedMemories?.keptIds).toEqual(new Set(['2']));
  expect(result.current.askedMemories?.newIds).toEqual(new Set(['5']));
  expect(deletion.onDeleted).not.toHaveBeenCalled();
  expect(deletion.readChatMemories).toHaveBeenCalledTimes(1);

  // No press counts for 400 ms.
  act(() => vi.advanceTimersByTime(399));
  toggle('1');
  confirm();
  deletion.keep();
  expect(deletion.deleteChat).toHaveBeenCalledTimes(1);
  expect(result.current).toMatchObject({ askedChatId: '7', isPaused: true });
  expect(result.current.askedMemories?.keptIds).toEqual(new Set(['2']));
  act(() => vi.advanceTimersByTime(1));
  expect(result.current.isPaused).toBe(false);

  confirm();
  expect(deletion.deleteChat.mock.lastCall).toEqual([
    '7',
    { deletedMemoryIds: ['5', '1'], keptMemoryIds: ['2'], pinnedMemoryIds: [] },
  ]);
});

test('a memory pinned while the question is open is told, and sent as shown', async () => {
  const { ask, confirm, answer, deleteChat, result } = setUp(listsOf(['1', '2']));
  await ask('7');
  confirm();
  const lists = listsOf(['1', '2']);
  const pinned = { ...lists, deleted: [{ ...memory('2'), isPinned: true }, memory('1')] };
  await answer(0, changedTo(pinned));
  expect(result.current.failureSentence).toBe(
    'Not deleted: the memories of this chat have changed. A memory that would go is pinned now. Look at the list, then press Delete again.',
  );
  expect(result.current.askedMemories?.newIds).toEqual(new Set());
  act(() => vi.advanceTimersByTime(400));
  confirm();
  expect(deleteChat.mock.lastCall?.[1]).toEqual({
    deletedMemoryIds: ['2', '1'],
    keptMemoryIds: [],
    pinnedMemoryIds: ['2'],
  });
});

test('a pin on a kept memory, or one seen before, is not told', async () => {
  const lists = listsOf(['1', '2', '3']);
  const seen = { ...memory('2'), isPinned: true };
  const { ask, toggle, confirm, answer, result } = setUp({
    ...lists,
    deleted: [memory('1'), seen, memory('3')],
  });
  await ask('7');
  toggle('1');
  confirm();
  await answer(0, changedTo({ ...lists, deleted: [{ ...memory('1'), isPinned: true }, seen] }));
  expect(result.current.failureSentence).toBe(CHANGED);
});

test('a list changed twice', async () => {
  const { ask, toggle, confirm, answer, deleteChat, result } = setUp(listsOf(['1', '2']));
  await ask('7');
  toggle('1');
  toggle('2');
  confirm();
  await answer(0, changedTo(listsOf(['1', '3'])));
  act(() => vi.advanceTimersByTime(400));
  confirm();
  // The second memory was gone, so its choice went with it.
  await answer(1, changedTo(listsOf(['1', '2', '3'])));
  expect(result.current.isPaused).toBe(true);
  expect(result.current.failureNumber).toBe('2 memories go, 1 kept.');
  expect(result.current.askedMemories?.keptIds).toEqual(new Set(['1']));
  expect(result.current.askedMemories?.newIds).toEqual(new Set(['2']));
  act(() => vi.advanceTimersByTime(400));
  confirm();
  expect(deleteChat.mock.lastCall?.[1]).toEqual({
    deletedMemoryIds: ['2', '3'],
    keptMemoryIds: ['1'],
    pinnedMemoryIds: [],
  });
});

test('after a lost answer no choice changes until a refusal proves the chat', async () => {
  const { ask, toggle, confirm, answer, deleteChat, result } = setUp(listsOf(['1', '2']));
  await ask('7');
  toggle('1');
  confirm();
  await answer(0, noConnection);
  expect(result.current).toMatchObject({ keepWord: 'Close', canChoose: false });
  toggle('2');
  confirm();
  const [first, second] = deleteChat.mock.calls;
  expect(second).toEqual(first);

  await answer(1, changedTo(listsOf(['1', '2', '3'])));
  expect(result.current).toMatchObject({ keepWord: 'Keep chat', canChoose: false });
  act(() => vi.advanceTimersByTime(400));
  expect(result.current.canChoose).toBe(true);
  toggle('2');
  expect(result.current.askedMemories?.keptIds).toEqual(new Set(['1', '2']));

  // The refusal for a reply that could not be saved proves it as well.
  confirm();
  await answer(2, noConnection);
  confirm();
  await answer(3, busy);
  expect(result.current).toMatchObject({ keepWord: 'Close', canChoose: true });
  expect(result.current.failureSentence).toContain('The chat is still here.');
});

const NONE_LEFT =
  'Not deleted: the memories of this chat have changed. None is left to delete. Press Delete again.';

test.each<[string, ChatMemoryLists, string, string | undefined]>([
  ['a kept one stays anyway', listsOf(['2'], ['1']), CHANGED, '1 memory goes.'],
  ['none is left', NONE, NONE_LEFT, undefined],
])('what a changed list says: %s', async (_name, lists, sentence, number) => {
  const { ask, toggle, confirm, answer, result } = setUp(listsOf(['1', '2']));
  await ask('7');
  toggle('1');
  confirm();
  await answer(0, changedTo(lists));
  expect(result.current).toMatchObject({ phase: 'failed', failureSentence: sentence });
  expect(result.current.failureNumber).toBe(number);
});

test('a chat found gone leaves the question when a memory was kept', async () => {
  const { ask, toggle, confirm, answer, result, ...deletion } = setUp(listsOf(['1', '2']));
  await ask('7');
  toggle('1');
  confirm();
  await answer(0, noSuchChat);
  expect(result.current).toMatchObject({
    phase: 'failed',
    failureSentence: 'This chat was already deleted. A memory you kept may be gone with it.',
    keepWord: 'Close',
    canChoose: false,
    isGone: true,
  });
  toggle('1');
  confirm();
  expect(result.current.askedMemories?.keptIds).toEqual(new Set(['1']));
  expect(deletion.deleteChat).toHaveBeenCalledTimes(1);
  expect(deletion.onDeleted).not.toHaveBeenCalled();
  deletion.keep();
  expect(deletion.onDeleted.mock.calls).toEqual([['7', 0]]);
  expect(deletion.reloadList).not.toHaveBeenCalled();
});

test('a chat found gone after a lost answer ends as deleted, without a number', async () => {
  const { ask, toggle, confirm, answer, onDeleted, result } = setUp(listsOf(['1', '2']));
  await ask('7');
  toggle('1');
  confirm();
  await answer(0, noConnection);
  confirm();
  await answer(1, noSuchChat);
  expect(result.current.askedChatId).toBeUndefined();
  expect(onDeleted.mock.calls).toEqual([['7', 0]]);
});

test('a changed list that cannot be read leaves nothing to delete', async () => {
  const { ask, confirm, answer, deleteChat, result } = setUp(listsOf(['1']));
  await ask('7');
  confirm();
  await answer(0, changedTo({ ...NONE, staying: [memory('1')] }));
  expect(result.current).toMatchObject({ phase: 'asking', memoriesState: 'not-loaded' });
  expect(result.current.askedMemories).toBeUndefined();
  confirm();
  expect(deleteChat).toHaveBeenCalledTimes(1);
});

test.each([
  ['no connection', noConnection],
  ['500', refused(500, 'Something went wrong on the server')],
  ['a 404 that is not the server’s own', refused(404, 'The server answered 404')],
])('the list cannot be read: %s', async (_name, value) => {
  const { ask, confirm, answerRead, deleteChat, readChatMemories, result } = setUp('held');
  await ask('7');
  act(() => result.current.readAgain());
  expect(readChatMemories).toHaveBeenCalledTimes(1);
  await answerRead(0, value);
  expect(result.current).toMatchObject({ memoriesState: 'not-loaded', keepWord: 'Keep' });
  confirm();
  expect(deleteChat).not.toHaveBeenCalled();

  act(() => {
    result.current.readAgain();
    result.current.readAgain();
  });
  expect(readChatMemories.mock.calls).toEqual([['7'], ['7']]);
  expect(result.current.memoriesState).toBe('reading');
  await answerRead(1, { ok: true, value: listsOf(['1']) });
  expect(result.current).toMatchObject({ memoriesState: 'read', keepWord: 'Keep chat' });
});

test('a read that breaks off ends as one that did not load', async () => {
  const { ask, readChatMemories, result } = setUp();
  readChatMemories.mockRejectedValueOnce(new Error('The storage is refused'));
  await ask('7');
  expect(result.current.memoriesState).toBe('not-loaded');
});

test('a chat found gone by the read ends as deleted', async () => {
  const { ask, answerRead, deleteChat, onDeleted, result } = setUp('held');
  await ask('7');
  await answerRead(0, noSuchChat);
  expect(onDeleted.mock.calls).toEqual([['7', 0]]);
  expect(result.current.askedChatId).toBeUndefined();
  expect(deleteChat).not.toHaveBeenCalled();
});

test('an ended login found by the read is told', async () => {
  const { ask, answerRead, onLoginEnded, result } = setUp('held');
  await ask('7');
  await answerRead(0, loginEnded);
  expect(onLoginEnded).toHaveBeenCalledTimes(1);
  expect(result.current.memoriesState).toBe('not-loaded');
});

test.each<[string, Answer<ChatMemoryLists>]>([
  ['a list', { ok: true, value: listsOf(['1']) }],
  ['a gone chat', noSuchChat],
  ['an ended login', loginEnded],
])('an answer after closing changes nothing: %s', async (_name, late) => {
  const { ask, keep, answerRead, result, ...deletion } = setUp('held');
  await ask('7');
  keep();
  await answerRead(0, late);
  expect(result.current.askedChatId).toBeUndefined();

  // Nor does it stand in the next question, also when that is about the same chat.
  await ask('7');
  keep();
  await ask('7');
  await answerRead(1, late);
  expect(result.current).toMatchObject({ askedChatId: '7', memoriesState: 'reading' });
  await answerRead(2, { ok: true, value: listsOf(['2']) });
  await answerRead(1, late);
  expect(result.current.askedMemories?.lists).toEqual(listsOf(['2']));
  expect(deletion.onDeleted).not.toHaveBeenCalled();
  expect(deletion.onLoginEnded).not.toHaveBeenCalled();
});

test('closed, the choices are dropped and the list is read again', async () => {
  const { ask, toggle, keep, readChatMemories, result } = setUp(listsOf(['1', '2']));
  await ask('7');
  toggle('1');
  keep();
  await ask('7');
  expect(readChatMemories).toHaveBeenCalledTimes(2);
  expect(result.current.askedMemories?.keptIds).toEqual(new Set());
});
