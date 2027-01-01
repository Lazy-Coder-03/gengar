import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type RemindersPlace, useChatAddress } from './chat-address.ts';

const LAST_CHAT = 'gengar.lastChat';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// The history of the test's window goes on from the test before, so each load adds its own entry.
function loadPage(address: string) {
  history.pushState(null, '', address);
  return renderHook(() => useChatAddress(), { reactStrictMode: true }).result;
}

async function goBack() {
  const address = location.pathname;
  history.back();
  await waitFor(() => expect(location.pathname).not.toBe(address));
}

test('the address of a chat is that chat, and it becomes the chat last open', () => {
  const page = loadPage('/chats/7');
  expect(page.current.chatId).toBe('7');
  expect(localStorage.getItem(LAST_CHAT)).toBe('7');
});

test('the bare address is the new chat when no chat was open before', () => {
  const page = loadPage('/');
  expect(page.current.chatId).toBeUndefined();
  expect(location.pathname).toBe('/');
});

test.each([
  '/chats/',
  '/chats/abc',
  '/chats/7/events',
  '/chats/1234567890123456789',
  '/old/chats/7',
  '/chats/7%2f8',
])('%s names no chat, and does not lead to the chat last open', (address) => {
  localStorage.setItem(LAST_CHAT, '7');
  const page = loadPage(address);
  expect(page.current.chatId).toBeUndefined();
  expect(location.pathname).toBe(address);
});

test.each(['/chats/%37', '/chat%73/7'])('%s is chat 7, as the server reads it', (address) => {
  expect(loadPage(address).current.chatId).toBe('7');
  expect(localStorage.getItem(LAST_CHAT)).toBe('7');
});

test.each(['/chats/%', '/chats/%ff', '/memories/%', '/memories/%ff'])(
  '%s cannot be decoded, and opens the new chat',
  (address) => {
    const page = loadPage(address);
    expect(page.current.chatId).toBeUndefined();
    expect(page.current.memories).toBeUndefined();
    expect(location.pathname).toBe(address);
  },
);

test('the longest chat id counts', () => {
  expect(loadPage('/chats/123456789012345678').current.chatId).toBe('123456789012345678');
});

test('/chats/001 is chat 1', () => {
  const page = loadPage('/chats/001');
  expect(page.current.chatId).toBe('1');
  expect(localStorage.getItem(LAST_CHAT)).toBe('1');
  const push = vi.spyOn(history, 'pushState');
  act(() => page.current.openChat('1'));
  expect(push).not.toHaveBeenCalled();
});

test('a last chat stored with leading zeros is the plain chat', () => {
  localStorage.setItem(LAST_CHAT, '001');
  history.pushState(null, '', '/');
  // Without strict mode, which asks a second time and then reads the address.
  const { result: page, unmount } = renderHook(() => useChatAddress());
  expect(page.current.chatId).toBe('1');
  expect(location.pathname).toBe('/chats/1');
  unmount();
});

test('the bare address is replaced by the chat last open when the page loads', () => {
  localStorage.setItem(LAST_CHAT, '7');
  history.pushState(null, '', '/');
  const entries = history.length;
  const { result: page } = renderHook(() => useChatAddress(), { reactStrictMode: true });
  expect(page.current.chatId).toBe('7');
  expect(location.pathname).toBe('/chats/7');
  expect(history.length).toBe(entries);
});

test.each(['', 'abc', '../replies/2', '1234567890123456789', '7 ', '{"id":"7"}'])(
  'a stored last chat that reads %j counts as none',
  (stored) => {
    localStorage.setItem(LAST_CHAT, stored);
    const page = loadPage('/');
    expect(page.current.chatId).toBeUndefined();
    expect(location.pathname).toBe('/');
  },
);

test.each<[string, string | undefined, boolean]>([
  ['/', '7', true],
  ['/', undefined, true],
  ['/chats/7', '7', false],
  ['/memories', '7', false],
  ['/chats/', undefined, false],
])('loaded at the bare address is known for %s with the last chat %s: %s', (at, last, isBare) => {
  if (last) localStorage.setItem(LAST_CHAT, last);
  const page = loadPage(at);
  expect(page.current.isLoadedAtBareAddress).toBe(isBare);
  act(() => (isBare ? page.current.openChat('8') : page.current.openNewChat()));
  expect(page.current.isLoadedAtBareAddress).toBe(isBare);
});

test('opening a chat adds a history entry, so Back goes to the chat before', async () => {
  const page = loadPage('/chats/7');
  const push = vi.spyOn(history, 'pushState');
  act(() => page.current.openChat('8'));
  expect(page.current.chatId).toBe('8');
  expect(location.pathname).toBe('/chats/8');
  expect(push).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem(LAST_CHAT)).toBe('8');

  await goBack();
  await waitFor(() => expect(page.current.chatId).toBe('7'));
  expect(localStorage.getItem(LAST_CHAT)).toBe('7');
});

test('opening the chat that is open already adds no history entry', () => {
  const page = loadPage('/chats/7');
  const push = vi.spyOn(history, 'pushState');
  act(() => page.current.openChat('7'));
  expect(push).not.toHaveBeenCalled();
  act(() => page.current.openNewChat());
  act(() => page.current.openNewChat());
  expect(push).toHaveBeenCalledTimes(1);
});

test('opening the new chat adds a history entry and forgets the last chat', async () => {
  const page = loadPage('/chats/7');
  act(() => page.current.openNewChat());
  expect(page.current.chatId).toBeUndefined();
  expect(location.pathname).toBe('/');
  expect(localStorage.getItem(LAST_CHAT)).toBeNull();

  await goBack();
  await waitFor(() => expect(page.current.chatId).toBe('7'));
});

test('Back to the new chat stays there', async () => {
  const page = loadPage('/');
  act(() => page.current.openChat('8'));

  await goBack();
  await waitFor(() => expect(page.current.chatId).toBeUndefined());
  expect(location.pathname).toBe('/');

  // Also when the page is loaded again there, as after an ended login.
  const { result: loadedAgain } = renderHook(() => useChatAddress());
  expect(loadedAgain.current.chatId).toBeUndefined();
  expect(location.pathname).toBe('/');
});

test('the address of a chat just made takes the place of the bare one', () => {
  const page = loadPage('/');
  const push = vi.spyOn(history, 'pushState');
  const entries = history.length;
  act(() => page.current.replaceWithChat('9'));
  expect(page.current.chatId).toBe('9');
  expect(location.pathname).toBe('/chats/9');
  expect(push).not.toHaveBeenCalled();
  expect(history.length).toBe(entries);
  expect(localStorage.getItem(LAST_CHAT)).toBe('9');
});

test("the new chat replaces a deleted chat's address", async () => {
  const page = loadPage('/chats/8');
  act(() => page.current.openChat('7'));
  const push = vi.spyOn(history, 'pushState');
  const entries = history.length;
  act(() => page.current.replaceWithNewChat());
  expect(page.current.chatId).toBeUndefined();
  expect(location.pathname).toBe('/');
  expect(push).not.toHaveBeenCalled();
  expect(history.length).toBe(entries);

  await goBack();
  await waitFor(() => expect(page.current.chatId).toBe('8'));
  expect(location.pathname).toBe('/chats/8');
});

test('a reload after it stays at the new chat', () => {
  const page = loadPage('/chats/7');
  act(() => page.current.replaceWithNewChat());
  expect(localStorage.getItem(LAST_CHAT)).toBeNull();

  const { result: loadedAgain } = renderHook(() => useChatAddress());
  expect(loadedAgain.current.chatId).toBeUndefined();
  expect(location.pathname).toBe('/');
});

test('a chat that no longer exists is forgotten and its address stays', () => {
  const page = loadPage('/chats/7');
  act(() => page.current.forgetLastChat());
  expect(localStorage.getItem(LAST_CHAT)).toBeNull();
  expect(page.current.chatId).toBe('7');
  expect(location.pathname).toBe('/chats/7');
});

test('chats open also when the browser refuses its storage', () => {
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('refused', 'SecurityError');
  });
  const page = loadPage('/');
  expect(page.current.chatId).toBeUndefined();
  act(() => page.current.openChat('8'));
  expect(page.current.chatId).toBe('8');
  act(() => page.current.openNewChat());
  expect(page.current.chatId).toBeUndefined();
});

test('a page that is gone no longer follows the address', async () => {
  history.pushState(null, '', '/chats/7');
  const removed = vi.spyOn(window, 'removeEventListener');
  const added = vi.spyOn(window, 'addEventListener');
  const { unmount } = renderHook(() => useChatAddress());
  const [, listener] = added.mock.calls.find(([name]) => name === 'popstate') ?? [];
  expect(listener).toBeDefined();
  unmount();
  expect(removed).toHaveBeenCalledWith('popstate', listener);
});

test('Back is told while the chat that is left still stands', async () => {
  history.pushState(null, '', '/chats/7');
  const seen: (string | undefined)[] = [];
  const { result: page, unmount } = renderHook(() => {
    const address = useChatAddress(() => seen.push(address.chatId));
    return address;
  });
  act(() => page.current.openChat('8'));
  expect(seen).toEqual([]);
  await goBack();
  await waitFor(() => expect(page.current.chatId).toBe('7'));
  expect(seen).toEqual(['8']);
  unmount();
});

// The memories' addresses

test.each([
  ['/memories', { view: 'auto' }],
  ['/memories/map', { view: 'map' }],
  ['/memories/list', { view: 'list' }],
  ['/memories/7', { memoryId: '7' }],
  ['/memories/007', { memoryId: '7' }],
  ['/memories/123456789012345678', { memoryId: '123456789012345678' }],
  ['/memories/%37', { memoryId: '7' }],
  ['/memorie%73', { view: 'auto' }],
  ['/memories/%6cist', { view: 'list' }],
])('%s shows the memories, with the chat last open behind them', (address, memories) => {
  localStorage.setItem(LAST_CHAT, '7');
  const page = loadPage(address);
  expect(page.current.memories).toEqual(memories);
  expect(page.current.chatId).toBe('7');
  expect(location.pathname).toBe(address);
  expect(localStorage.getItem(LAST_CHAT)).toBe('7');
});

test.each([
  '/',
  '/chats/7',
  '/memories/',
  '/memories/abc',
  '/memories/map/7',
  '/memories/1234567890123456789',
  '/old/memories',
  '/old/memories/7',
  '/memories/7/more',
  '/memories%2f7',
  '/memories/%2537',
])('%s is no address of the memories', (address) => {
  expect(loadPage(address).current.memories).toBeUndefined();
});

test('without a chat last open the new chat is behind the memories', () => {
  const page = loadPage('/memories');
  expect(page.current.chatId).toBeUndefined();
  expect(page.current.memories).toEqual({ view: 'auto' });
});

test('the memories and one of them open with a step each, and the chat stays behind', async () => {
  const page = loadPage('/chats/7');
  const push = vi.spyOn(history, 'pushState');
  act(() => page.current.openMemories());
  expect(location.pathname).toBe('/memories');
  expect(page.current).toMatchObject({ memories: { view: 'auto' }, chatId: '7' });
  act(() => page.current.openMemory('12'));
  expect(location.pathname).toBe('/memories/12');
  expect(page.current).toMatchObject({ memories: { memoryId: '12' }, chatId: '7' });
  expect(push).toHaveBeenCalledTimes(2);
  expect(localStorage.getItem(LAST_CHAT)).toBe('7');

  await goBack();
  await waitFor(() => expect(page.current.memories).toEqual({ view: 'auto' }));
  await goBack();
  await waitFor(() => expect(page.current.memories).toBeUndefined());
  expect(page.current.chatId).toBe('7');
  expect(location.pathname).toBe('/chats/7');

  history.forward();
  await waitFor(() => expect(page.current.memories).toEqual({ view: 'auto' }));
  expect(page.current.chatId).toBe('7');
  expect(localStorage.getItem(LAST_CHAT)).toBe('7');
});

test('what is open already is opened without a step', () => {
  const page = loadPage('/memories/list');
  const push = vi.spyOn(history, 'pushState');
  act(() => page.current.openMemories());
  expect(location.pathname).toBe('/memories/list');
  act(() => page.current.openMemory('12'));
  act(() => page.current.openMemory('12'));
  expect(push).toHaveBeenCalledTimes(1);
  act(() => page.current.openMemories());
  expect(location.pathname).toBe('/memories');
  expect(push).toHaveBeenCalledTimes(2);
});

test.each([
  ['/memories/map', { view: 'map' as const }],
  ['/memories/list', { view: 'list' as const }],
  ['/memories', { view: 'auto' as const }],
  ['/memories/13', { memoryId: '13' }],
])('another place among the memories, %s, replaces the address', (address, memories) => {
  const page = loadPage('/memories/12');
  const push = vi.spyOn(history, 'pushState');
  const entries = history.length;
  act(() => page.current.replaceMemories(memories));
  expect(location.pathname).toBe(address);
  expect(page.current.memories).toEqual(memories);
  expect(push).not.toHaveBeenCalled();
  expect(history.length).toBe(entries);
});

test('the chat behind the memories opens with a step, and so does the new chat', async () => {
  localStorage.setItem(LAST_CHAT, '7');
  const page = loadPage('/memories');
  const push = vi.spyOn(history, 'pushState');
  act(() => page.current.openChat('7'));
  expect(location.pathname).toBe('/chats/7');
  expect(page.current.memories).toBeUndefined();
  expect(page.current.chatId).toBe('7');
  expect(push).toHaveBeenCalledTimes(1);

  await goBack();
  await waitFor(() => expect(page.current.memories).toEqual({ view: 'auto' }));
  act(() => page.current.openNewChat());
  expect(location.pathname).toBe('/');
  expect(page.current.memories).toBeUndefined();
  expect(page.current.chatId).toBeUndefined();
  expect(localStorage.getItem(LAST_CHAT)).toBeNull();
});

test('a chat made behind the memories leaves their address, and Back leads to it', async () => {
  const page = loadPage('/');
  act(() => page.current.openMemories());
  act(() => page.current.replaceWithChat('9'));
  expect(location.pathname).toBe('/memories');
  expect(page.current).toMatchObject({ memories: { view: 'auto' }, chatId: '9' });
  expect(localStorage.getItem(LAST_CHAT)).toBe('9');

  history.back();
  await waitFor(() => expect(page.current.memories).toBeUndefined());
  expect(location.pathname).toBe('/chats/9');
  expect(page.current.chatId).toBe('9');
});

test('a chat deleted behind the memories leaves their address, and Back leads to the new chat', async () => {
  const page = loadPage('/chats/7');
  act(() => page.current.openMemories());
  act(() => page.current.replaceWithNewChat());
  expect(location.pathname).toBe('/memories');
  expect(page.current.chatId).toBeUndefined();
  expect(localStorage.getItem(LAST_CHAT)).toBeNull();

  history.back();
  await waitFor(() => expect(page.current.memories).toBeUndefined());
  expect(location.pathname).toBe('/');
  expect(page.current.chatId).toBeUndefined();
});

test('a chat made behind the memories takes the place of the step before them alone', async () => {
  const page = loadPage('/');
  act(() => page.current.openChat('8'));
  act(() => page.current.openNewChat());
  act(() => page.current.openMemories());
  act(() => page.current.replaceWithChat('9'));
  for (const [address, chatId] of [
    ['/chats/9', '9'],
    ['/chats/8', '8'],
    ['/', undefined],
  ]) {
    history.back();
    await waitFor(() => expect(page.current.memories).toBeUndefined());
    await waitFor(() => expect(page.current.chatId).toBe(chatId));
    expect(location.pathname).toBe(address);
  }
});

test('Back past the step before the memories leads to the chat of its address', async () => {
  const page = loadPage('/chats/8');
  act(() => page.current.openNewChat());
  act(() => page.current.openMemories());
  act(() => page.current.replaceWithChat('9'));
  history.go(-2);
  await waitFor(() => expect(page.current.chatId).toBe('8'));
  expect(location.pathname).toBe('/chats/8');
});

test('once the memories are left, the address before them is the chat it names', async () => {
  const page = loadPage('/');
  act(() => page.current.openMemories());
  act(() => page.current.replaceWithChat('9'));
  act(() => page.current.openChat('8'));
  history.go(-2);
  await waitFor(() => expect(location.pathname).toBe('/'));
  await waitFor(() => expect(page.current.chatId).toBeUndefined());
});

// The reminders

test.each([
  ['/reminders', {}],
  ['/reminders/12', { reminderId: '12' }],
  ['/reminders/007', { reminderId: '7' }],
  ['/reminders/%37', { reminderId: '7' }],
])('the addresses of the reminders: %s, with the chat last open behind', (address, reminders) => {
  localStorage.setItem(LAST_CHAT, '7');
  const page = loadPage(address);
  expect(page.current.reminders).toEqual(reminders);
  expect(page.current).toMatchObject({ memories: undefined, chatId: '7' });
  expect(location.pathname).toBe(address);
  expect(localStorage.getItem(LAST_CHAT)).toBe('7');
});

test.each([
  '/chats/7',
  '/memories/7',
  '/reminders/',
  '/reminders/abc',
  '/reminders/1234567890123456789',
  '/reminders/7/more',
  '/reminders/%ff',
  '/old/reminders',
])('%s is no address of the reminders', (address) => {
  expect(loadPage(address).current.reminders).toBeUndefined();
});

/** As a link that the browser follows within the page, or its Forward. */
async function goTo(address: string) {
  history.pushState(null, '', address);
  await act(async () => void window.dispatchEvent(new PopStateEvent('popstate')));
}

test('the chat stays behind the reminders on back and forward', async () => {
  const page = loadPage('/chats/7');
  await goTo('/reminders');
  expect(page.current).toMatchObject({ reminders: {}, chatId: '7' });
  await goTo('/reminders/12');
  expect(page.current).toMatchObject({ reminders: { reminderId: '12' }, chatId: '7' });

  await goBack();
  await waitFor(() => expect(page.current.reminders).toEqual({}));
  await goBack();
  await waitFor(() => expect(page.current.reminders).toBeUndefined());
  expect(page.current.chatId).toBe('7');
  history.forward();
  await waitFor(() => expect(page.current.reminders).toEqual({}));
  expect(page.current.chatId).toBe('7');
  expect(localStorage.getItem(LAST_CHAT)).toBe('7');
});

test('the memories take the place of the reminders, and Back leads to them again', async () => {
  const page = loadPage('/reminders');
  act(() => page.current.openMemories());
  expect(page.current).toMatchObject({ memories: { view: 'auto' }, reminders: undefined });
  await goBack();
  await waitFor(() => expect(page.current.reminders).toEqual({}));
  expect(page.current.memories).toBeUndefined();
});

test('a chat opened at the reminders takes their place with a step', () => {
  localStorage.setItem(LAST_CHAT, '7');
  const page = loadPage('/reminders');
  const push = vi.spyOn(history, 'pushState');
  act(() => page.current.openChat('7'));
  expect(location.pathname).toBe('/chats/7');
  expect(page.current).toMatchObject({ reminders: undefined, chatId: '7' });
  expect(push).toHaveBeenCalledTimes(1);
});

test('a chat made behind the reminders leaves their address, and Back leads to it', async () => {
  const page = loadPage('/');
  await goTo('/reminders');
  act(() => page.current.replaceWithChat('9'));
  expect(location.pathname).toBe('/reminders');
  expect(page.current).toMatchObject({ reminders: {}, chatId: '9' });
  history.back();
  await waitFor(() => expect(page.current.reminders).toBeUndefined());
  expect(location.pathname).toBe('/chats/9');
  expect(page.current.chatId).toBe('9');
});

/** At the list of the reminders with a form open over it, whose closing is counted. */
function openForm(address = '/reminders') {
  const page = loadPage('/chats/7');
  history.pushState({ step: 'list' }, '', address);
  act(() => void window.dispatchEvent(new PopStateEvent('popstate')));
  const close = vi.fn();
  act(() => page.current.formStep.add(close));
  expect(history.state).not.toEqual({ step: 'list' });
  return { page, close, place: page.current.reminders };
}

/** Until the browser has told of each step. */
async function waitForHistory() {
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
}

test.each(['Back', 'leaving'])('after %s the form, Forward stays at the list', async (way) => {
  const { page, close, place } = openForm();
  if (way === 'Back') history.back();
  else act(() => page.current.formStep.leave());
  await waitForHistory();
  expect(close).toHaveBeenCalledTimes(way === 'Back' ? 1 : 0);
  expect(history.state).toEqual({ step: 'list' });
  // The same place, so that the list keeps its open row.
  expect(page.current.reminders).toBe(place);

  history.forward();
  await waitForHistory();
  expect(history.state).toEqual({ step: 'list' });
  expect(page.current.reminders).toBe(place);
  history.back();
  await waitForHistory();
  expect(location.pathname).toBe('/chats/7');
});

test('the form is left once, also when it is asked for twice', async () => {
  const { page } = openForm();
  const back = vi.spyOn(history, 'back');
  act(() => {
    page.current.formStep.leave();
    page.current.formStep.leave();
  });
  expect(back).toHaveBeenCalledOnce();
  await waitForHistory();
  expect(history.state).toEqual({ step: 'list' });
});

test('a form is left also after another step kept the browser from leaving the one before', () => {
  const { page } = openForm();
  const back = vi.spyOn(history, 'back').mockImplementation(() => {});
  act(() => page.current.formStep.leave());
  act(() => page.current.openChat('8'));
  act(() => page.current.formStep.add(() => {}));
  act(() => page.current.formStep.leave());
  expect(back).toHaveBeenCalledTimes(2);
});

test.each(['/chats/8', '/reminders/12'])(
  'Back from %s leads past the step of a form to the list, as a new place',
  async (next) => {
    const { page, close, place } = openForm();
    await goTo(next);
    history.back();
    await waitForHistory();
    expect(history.state).toEqual({ step: 'list' });
    expect(page.current.reminders).toEqual({});
    expect(page.current.reminders).not.toBe(place);
    expect(close).not.toHaveBeenCalled();
  },
);

test('a page loaded over a form hears that it is back at the list, however soon', () => {
  history.pushState({ isReminderForm: true }, '', '/reminders');
  const back = vi.spyOn(history, 'back').mockImplementation(() => {
    history.replaceState(null, '');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  const { result } = renderHook(() => useChatAddress(), { reactStrictMode: true });
  expect(back).toHaveBeenCalledOnce();
  expect(history.state).toBeNull();
  // Later forms are left as any other.
  act(() => result.current.formStep.add(() => {}));
  act(() => result.current.formStep.leave());
  expect(back).toHaveBeenCalledTimes(2);
  expect(history.state).toBeNull();
});

test('the link leads to the reminders with one step, and to the list from one of them', async () => {
  const page = loadPage('/chats/7');
  const stepsBefore = history.length;
  act(() => page.current.openReminders());
  expect(location.pathname).toBe('/reminders');
  expect(page.current).toMatchObject({ reminders: {}, memories: undefined, chatId: '7' });
  const { reminders } = page.current;
  act(() => page.current.openReminders());
  expect(history.length).toBe(stepsBefore + 1);
  // The same place, so that an open form keeps what was typed.
  expect(page.current.reminders).toBe(reminders);

  await goTo('/reminders/12');
  act(() => page.current.openReminders());
  expect(location.pathname).toBe('/reminders');
  expect(page.current.reminders).toEqual({});
});

test.each<[string, RemindersPlace]>([
  ['/reminders/12', { reminderId: '12' }],
  ['/reminders', {}],
  // Only the worker sends it, and what it may open the page says itself.
  ['/chats/9', {}],
  ['https://other.example/reminders/12', {}],
])('a tap on a notification leads to %s with one step, over the chat', async (address, place) => {
  const page = loadPage('/chats/7');
  const stepsBefore = history.length;
  act(() => page.current.openTapped(address));
  expect(location.pathname).toBe(place.reminderId ? '/reminders/12' : '/reminders');
  expect(page.current.reminders).toEqual({ ...place, isFromTap: true });
  expect(page.current).toMatchObject({ memories: undefined, chatId: '7' });
  expect(history.length).toBe(stepsBefore + 1);

  // Where it is open already, the tap is an arrival of its own without a step.
  const before = page.current.reminders;
  act(() => page.current.openTapped(address));
  expect(page.current.reminders).not.toBe(before);
  expect(history.length).toBe(stepsBefore + 1);
  await goBack();
  await waitFor(() => expect(page.current.reminders).toBeUndefined());
  expect(location.pathname).toBe('/chats/7');
});

test('a tap takes the place of the step of an open form, and Back leads to the list', async () => {
  const { page, close } = openForm();
  act(() => page.current.openTapped('/reminders/12'));
  expect(history.state).toBeNull();
  expect(page.current.reminders).toEqual({ reminderId: '12', isFromTap: true });
  history.back();
  await waitForHistory();
  expect(history.state).toEqual({ step: 'list' });
  expect(page.current.reminders).toEqual({});
  expect(close).not.toHaveBeenCalled();
});

test.each(['/reminders', '/reminders/12'])(
  'a tap for %s over its own form goes back over the step of the form, and no further',
  async (address) => {
    const { page, close, place } = openForm(address);
    const back = vi.spyOn(history, 'back');
    act(() => page.current.openTapped(address));
    // At once, and the form is no longer open at its step.
    const tapped = page.current.reminders;
    expect(tapped).toMatchObject({ isFromTap: true });
    expect(tapped).not.toBe(place);
    act(() => page.current.openTapped(address));
    await waitForHistory();
    expect(back).toHaveBeenCalledOnce();
    expect(history.state).toEqual({ step: 'list' });
    expect(page.current.reminders).toMatchObject({ isFromTap: true });
    expect(close).not.toHaveBeenCalled();
    // One press of Back leaves the reminders.
    history.back();
    await waitForHistory();
    expect(location.pathname).toBe('/chats/7');
  },
);

test('a tap is followed at once where another step kept the browser from leaving the form', () => {
  const { page } = openForm();
  vi.spyOn(history, 'back').mockImplementation(() => {});
  act(() => page.current.formStep.leave());
  act(() => page.current.openChat('8'));
  act(() => page.current.openTapped('/reminders/12'));
  expect(location.pathname).toBe('/reminders/12');
});

test.each(['a tap', 'Cancel'])(
  'a tap for another address while %s still leads back over the form is not lost',
  async (first) => {
    const { page } = openForm('/reminders/3');
    act(() => {
      if (first === 'a tap') page.current.openTapped('/reminders/3');
      else page.current.formStep.leave();
      page.current.openTapped('/reminders/5');
      page.current.openTapped('/reminders/12');
    });
    await waitForHistory();
    expect(location.pathname).toBe('/reminders/12');
    expect(page.current.reminders).toEqual({ reminderId: '12', isFromTap: true });
    history.back();
    await waitForHistory();
    expect(location.pathname).toBe('/reminders/3');
    expect(history.state).toEqual({ step: 'list' });
    // It came once: no later step brings it back.
    expect(page.current.reminders).toEqual({ reminderId: '3' });
  },
);

const NO_LOOPS_PLACE = undefined;

test.each([
  ['/loops', {}],
  ['/loops/3', { loopId: '3' }],
  ['/loops/003', { loopId: '3' }],
  ['/loops/3/9', { loopId: '3', runId: '9' }],
  ['/loops/3/009', { loopId: '3', runId: '9' }],
  ['/loops/abc', NO_LOOPS_PLACE],
  ['/loops/3/abc', NO_LOOPS_PLACE],
  ['/loops/3/9/events', NO_LOOPS_PLACE],
  ['/loops/', NO_LOOPS_PLACE],
])('loop addresses: %s is %j', (address, place) => {
  localStorage.setItem(LAST_CHAT, '7');
  const page = loadPage(address);
  expect(page.current.loops).toEqual(place);
  expect(page.current.reminders).toBeUndefined();
});

test.each(['/reminders', '/reminders/3'])('loop addresses leave %s as it is', (address) => {
  const page = loadPage(address);
  expect(page.current.reminders).toBeDefined();
  expect(page.current.loops).toBeUndefined();
});

test('loop addresses are opened as steps, each once, with the chat kept behind', async () => {
  const page = loadPage('/chats/7');
  const push = vi.spyOn(history, 'pushState');
  act(() => page.current.openLoops());
  act(() => page.current.openLoops());
  expect(location.pathname).toBe('/loops');
  act(() => page.current.openLoop('3'));
  act(() => page.current.openLoop('3'));
  expect(location.pathname).toBe('/loops/3');
  act(() => page.current.openRun('3', '9'));
  act(() => page.current.openRun('3', '9'));
  expect(location.pathname).toBe('/loops/3/9');
  expect(page.current.loops).toEqual({ loopId: '3', runId: '9' });
  expect(page.current.chatId).toBe('7');
  expect(push).toHaveBeenCalledTimes(3);

  await goBack();
  await waitFor(() => expect(page.current.loops).toEqual({ loopId: '3' }));
  // The views of the page are steps too.
  act(() => page.current.openReminders());
  expect(page.current.loops).toBeUndefined();
  act(() => page.current.openLoops());
  expect(page.current.reminders).toBeUndefined();
  act(() => page.current.openChat('7'));
  expect(page.current.loops).toBeUndefined();
});

test.each(['/loops', '/loops/3', '/loops/3/9'])(
  'a run is never the last chat: %s leaves the chat last open',
  (address) => {
    localStorage.setItem(LAST_CHAT, '7');
    const page = loadPage(address);
    expect(page.current.chatId).toBe('7');
    act(() => page.current.openRun('3', '40'));
    expect(page.current.chatId).toBe('7');
    expect(localStorage.getItem(LAST_CHAT)).toBe('7');
  },
);

test('a run is never the last chat, also without one before', () => {
  const page = loadPage('/loops/3/9');
  expect(page.current.chatId).toBeUndefined();
  expect(localStorage.getItem(LAST_CHAT)).toBeNull();
  expect(location.pathname).toBe('/loops/3/9');
});

test('a tap on a notification of a loop opens its place, as a step of its own', () => {
  const page = loadPage('/chats/7');
  const push = vi.spyOn(history, 'pushState');
  act(() => page.current.openTapped('/loops/3/9'));
  expect(location.pathname).toBe('/loops/3/9');
  expect(page.current.loops).toEqual({ loopId: '3', runId: '9', isFromTap: true });
  act(() => page.current.openTapped('/loops/3/9'));
  expect(push).toHaveBeenCalledOnce();
  act(() => page.current.openTapped('/reminders/4'));
  expect(page.current.reminders).toEqual({ reminderId: '4', isFromTap: true });
  expect(page.current.loops).toBeUndefined();
});

test.each(['/loops', '/loops/3'])(
  'Back from a form over %s closes the form and keeps the place',
  async (address) => {
    const page = loadPage(address);
    const before = page.current.loops;
    const onBack = vi.fn();
    act(() => page.current.formStep.add(onBack));
    act(() => history.back());
    await waitFor(() => expect(onBack).toHaveBeenCalledOnce());
    expect(location.pathname).toBe(address);
    expect(page.current.loops).toBe(before);
  },
);

test('a tap on another place while a loop form is open takes the place of its step', async () => {
  const page = loadPage('/loops/3');
  const onBack = vi.fn();
  act(() => page.current.formStep.add(onBack));
  act(() => page.current.openTapped('/reminders'));
  expect(location.pathname).toBe('/reminders');
  expect(page.current.reminders).toEqual({ isFromTap: true });
  await goBack();
  expect(location.pathname).toBe('/loops/3');
  expect(onBack).not.toHaveBeenCalled();
});

test('a tap on the place under a loop form leaves its step', async () => {
  const page = loadPage('/loops/3');
  act(() => page.current.formStep.add(vi.fn()));
  const entries = history.length;
  act(() => page.current.openTapped('/loops/3'));
  await waitFor(() => expect(history.state).toBeNull());
  expect(location.pathname).toBe('/loops/3');
  expect(history.length).toBe(entries);
});
