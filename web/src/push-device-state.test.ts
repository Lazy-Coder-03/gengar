import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPushApiFake, PUBLIC_KEY, refusedDevice, saved } from './push-api-fake.ts';
import { installPushBrowser, removePushBrowser } from './push-device-fake.ts';
import { usePush } from './push-device-state.ts';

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
