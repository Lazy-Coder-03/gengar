import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPushApiFake, PUBLIC_KEY, refusedDevice, saved } from './push-api-fake.ts';
import { installPushBrowser, removePushBrowser } from './push-device-fake.ts';
import { usePush } from './push-device-state.ts';

const OTHER_KEY = PUBLIC_KEY.replace('BAEC', 'BAED');

let api: ReturnType<typeof createPushApiFake>;

beforeEach(() => {
  api = createPushApiFake();
  // jsdom has none.
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
});
afterEach(removePushBrowser);

async function look() {
  await act(async () => void window.dispatchEvent(new Event('focus')));
}

test('the device is sent at the start and at each look, and a stopped one no more', async () => {
  const browser = installPushBrowser({ permission: 'granted' });
  browser.subscribe(PUBLIC_KEY);
  await act(
    async () => void renderHook(() => usePush(api, undefined, () => {}), { wrapper: StrictMode }),
  );
  expect(api.turnOnDevice).toHaveBeenCalledOnce();
  await look();
  expect(api.turnOnDevice).toHaveBeenCalledTimes(2);

  api.turnOnDevice.mockResolvedValue(refusedDevice('Not turned on: this device was turned off.'));
  await look();
  expect(browser.subscription()).toBeNull();
  await look();
  expect(api.turnOnDevice).toHaveBeenCalledTimes(3);
  expect(browser.Notification.requestPermission).not.toHaveBeenCalled();
});

test('two tabs that meet a new key at once leave one address at the server', async () => {
  const browser = installPushBrowser({ permission: 'granted' });
  const addresses = new Set([browser.subscribe(OTHER_KEY).endpoint]);
  // Answers that take unlike times, so that the steps of the two tabs fall between each other.
  let wait = 0;
  function pause() {
    wait = (wait + 3) % 7;
    return new Promise((resolve) => setTimeout(resolve, wait));
  }
  api.turnOnDevice.mockImplementation(async ({ endpoint }) => {
    await pause();
    addresses.add(endpoint);
    return saved;
  });
  api.turnOffDevice.mockImplementation(async (endpoint) => {
    await pause();
    addresses.delete(endpoint);
    return saved;
  });
  const tabs = [1, 2].map(() => renderHook(() => usePush(api, undefined, () => {})));
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(tabs.map(({ result }) => result.current.device)).toEqual(['on', 'on']);
  expect([...addresses]).toEqual([browser.subscription()?.endpoint]);
});

test('looks that come while one is on its way wait for it, and are one', async () => {
  installPushBrowser({ permission: 'granted' }).subscribe(PUBLIC_KEY);
  const { promise, resolve } = Promise.withResolvers<typeof saved>();
  api.turnOnDevice.mockReturnValueOnce(promise);
  await act(async () => void renderHook(() => usePush(api, undefined, () => {})));
  await look();
  await look();
  expect(api.turnOnDevice).toHaveBeenCalledOnce();
  await act(async () => resolve(saved));
  expect(api.turnOnDevice).toHaveBeenCalledTimes(2);
});
