import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createApi } from './api.ts';
import { reloadOnceForLogin } from './login-ended.ts';

const reload = vi.fn();

beforeEach(() => {
  vi.stubGlobal('location', { reload });
});

afterEach(() => {
  reload.mockReset();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

async function requestAnsweredWith(status: number) {
  vi.stubGlobal('fetch', async () => new Response('{"chats":[]}', { status }));
  await createApi().listChats();
}

test('the first expiry reloads the page', () => {
  expect(reloadOnceForLogin()).toBe(true);
  expect(reload).toHaveBeenCalledOnce();
});

test('the mark is stored before the page goes away', () => {
  reload.mockImplementation(() => {
    expect(sessionStorage.getItem('gengar.loginReload')).not.toBeNull();
  });
  reloadOnceForLogin();
  expect(reload).toHaveBeenCalledOnce();
});

test('the login ends, is still refused, comes back and ends again', async () => {
  await requestAnsweredWith(401);
  expect(reloadOnceForLogin()).toBe(true);

  await requestAnsweredWith(401);
  expect(reloadOnceForLogin()).toBe(false);
  await requestAnsweredWith(503);
  expect(reloadOnceForLogin()).toBe(false);
  expect(reload).toHaveBeenCalledOnce();

  await requestAnsweredWith(200);
  expect(sessionStorage.getItem('gengar.loginReload')).toBeNull();
  expect(reloadOnceForLogin()).toBe(true);
  expect(reload).toHaveBeenCalledTimes(2);
  expect(reloadOnceForLogin()).toBe(false);
  expect(reload).toHaveBeenCalledTimes(2);
});
