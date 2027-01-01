import { afterEach, expect, test, vi } from 'vitest';
import { registerWorker } from './push-device.ts';

afterEach(() => {
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

function browserHas(serviceWorker: object) {
  // jsdom has none.
  Object.defineProperty(navigator, 'serviceWorker', { value: serviceWorker, configurable: true });
}

test('the worker is registered, and each check for a new one asks the server', async () => {
  const registration = {};
  const register = vi.fn(async () => registration);
  browserHas({ register });
  expect(await registerWorker()).toBe(registration);
  expect(register.mock.calls).toEqual([['/service-worker.js', { updateViaCache: 'none' }]]);
});

test('a registration that fails is silent, and so is a browser without workers', async () => {
  browserHas({ register: () => Promise.reject(new TypeError('The login has ended')) });
  expect(await registerWorker()).toBeUndefined();
  Reflect.deleteProperty(navigator, 'serviceWorker');
  expect(await registerWorker()).toBeUndefined();
});
