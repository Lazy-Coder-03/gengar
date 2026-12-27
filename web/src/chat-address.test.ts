import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useChatAddress } from './chat-address.ts';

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
