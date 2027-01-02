import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { loginEnded, noConnection } from './memories-api-fake.ts';
import { createPushApiFake, PUBLIC_KEY, refusedDevice, saved } from './push-api-fake.ts';
import {
  deviceState,
  keepPushDevice,
  registerWorker,
  turnOffPush,
  turnOffPushOfAll,
  turnOffPushOfOthers,
  turnOnPush,
} from './push-device.ts';
import { beDevice, installPushBrowser, removePushBrowser } from './push-device-fake.ts';

const STOPPED = refusedDevice('Not turned on: this device was turned off.');
const FULL = refusedDevice(
  'Not turned on: 10 devices get notifications already. Turn one off first.',
);
const NOT_SAVED = 'Not saved. Try again.';
const NOT_SAVED_LOGIN = 'Not saved. Your login has ended.';
const NOT_REACHED =
  'This browser did not reach its push service. Try again, or use another browser.';
const OTHER_KEY = PUBLIC_KEY.replace('BAEC', 'BAED');
const first = { endpoint: 'https://push.example/1', keys: { p256dh: 'key-1', auth: 'auth-1' } };
const second = { endpoint: 'https://push.example/2', keys: { p256dh: 'key-2', auth: 'auth-2' } };

let api: ReturnType<typeof createPushApiFake>;

beforeEach(() => {
  api = createPushApiFake();
  // jsdom has none.
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
});
afterEach(removePushBrowser);

function browserHas(serviceWorker: object) {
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

describe('how the device stands', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15';
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15';

  test('on with the permission and a subscription, else off', async () => {
    const browser = installPushBrowser();
    expect(await deviceState()).toBe('off');
    browser.Notification.permission = 'granted';
    expect(await deviceState()).toBe('off');
    browser.subscribe(PUBLIC_KEY);
    expect(await deviceState()).toBe('on');
    browser.Notification.permission = 'default';
    expect(await deviceState()).toBe('off');
    browser.Notification.permission = 'denied';
    expect(await deviceState()).toBe('blocked');
  });

  test('a browser that refuses to tell of its subscription has none', async () => {
    const browser = installPushBrowser({ permission: 'granted' });
    browser.pushManager.getSubscription.mockRejectedValue(new DOMException('', 'SecurityError'));
    expect(await deviceState()).toBe('off');
  });

  test.each(['Notification', 'PushManager', 'serviceWorker'])(
    'not supported without %s',
    async (missing) => {
      installPushBrowser({ permission: 'granted' });
      if (missing === 'serviceWorker') Reflect.deleteProperty(navigator, missing);
      else Reflect.deleteProperty(window, missing);
      expect(await deviceState()).toBe('not-supported');
    },
  );

  test.each([
    ['an iPhone', IPHONE, 5, 'not-on-home-screen'],
    ['an iPad, which names itself a Mac', MAC, 5, 'not-on-home-screen'],
    ['a Mac', MAC, 0, 'off'],
  ])('%s outside the home screen', async (_name, userAgent, touches, state) => {
    installPushBrowser();
    beDevice(userAgent, touches);
    expect(await deviceState()).toBe(state);
  });

  test('an iPhone at the home screen is as any other, and an old one cannot', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(display-mode: standalone)',
    }));
    beDevice(IPHONE);
    expect(await deviceState()).toBe('not-supported');
    installPushBrowser();
    expect(await deviceState()).toBe('off');
  });
});

describe('at each visit', () => {
  test('sent again at each visit', async () => {
    const browser = installPushBrowser({ permission: 'granted' });
    browser.subscribe(PUBLIC_KEY);
    expect(await keepPushDevice(api)).toBe('on');
    expect(await keepPushDevice(api)).toBe('on');
    // Without the member that the server does not take.
    expect(api.turnOnDevice.mock.calls).toEqual([[first], [first]]);
    expect(browser.pushManager.subscribe).not.toHaveBeenCalled();
  });

  test.each<[string, NotificationPermission, boolean, string]>([
    ['no subscription', 'granted', false, 'off'],
    ['no permission', 'default', true, 'off'],
    ['a block', 'denied', true, 'blocked'],
  ])('asks nothing with %s', async (_name, permission, isSubscribed, state) => {
    const browser = installPushBrowser({ permission });
    if (isSubscribed) browser.subscribe(PUBLIC_KEY);
    expect(await keepPushDevice(api)).toBe(state);
    expect(browser.Notification.requestPermission).not.toHaveBeenCalled();
    expect(browser.pushManager.subscribe).not.toHaveBeenCalled();
    expect(api.readPush).not.toHaveBeenCalled();
    expect(api.turnOnDevice).not.toHaveBeenCalled();
  });

  test('a stopped device turns itself off, and does not come back', async () => {
    const browser = installPushBrowser({ permission: 'granted' });
    browser.subscribe(PUBLIC_KEY);
    api.turnOnDevice.mockResolvedValue(STOPPED);
    expect(await keepPushDevice(api)).toBe('off');
    expect(browser.subscription()).toBeNull();
    expect(await keepPushDevice(api)).toBe('off');
    expect(api.turnOnDevice).toHaveBeenCalledOnce();
    expect(browser.pushManager.subscribe).not.toHaveBeenCalled();
  });

  test('a stopped device whose subscription stays is off too', async () => {
    const browser = installPushBrowser({ permission: 'granted' });
    vi.mocked(browser.subscribe(PUBLIC_KEY).unsubscribe).mockRejectedValue(new DOMException());
    api.turnOnDevice.mockResolvedValue(STOPPED);
    expect(await keepPushDevice(api)).toBe('off');
  });

  test.each([
    ['no connection', noConnection],
    ['the login has ended', loginEnded],
    ['a server that is not ready', refusedDevice('Not ready', 503)],
    ['a device that the server cannot read', refusedDevice('Not a device', 400)],
  ])('%s turns nothing off', async (_name, answer) => {
    const browser = installPushBrowser({ permission: 'granted' });
    browser.subscribe(PUBLIC_KEY);
    api.turnOnDevice.mockResolvedValue(answer);
    expect(await keepPushDevice(api)).toBe('on');
    api.readPush.mockResolvedValue(answer);
    expect(await keepPushDevice(api)).toBe('on');
    expect(browser.subscription()).not.toBeNull();
  });

  test('another key: the subscription is made anew once', async () => {
    const browser = installPushBrowser({ permission: 'granted' });
    browser.subscribe(OTHER_KEY);
    expect(await keepPushDevice(api)).toBe('on');
    expect(browser.pushManager.subscribe.mock.calls).toEqual([
      [{ userVisibleOnly: true, applicationServerKey: PUBLIC_KEY }],
    ]);
    // The server hears of the old address first, and forgets it.
    expect(api.turnOnDevice.mock.calls).toEqual([[first], [second]]);
    expect(api.turnOffDevice.mock.calls).toEqual([[first.endpoint]]);
    await keepPushDevice(api);
    expect(browser.pushManager.subscribe).toHaveBeenCalledOnce();
  });

  test('another key: a stopped device turns itself off and makes no new subscription', async () => {
    const browser = installPushBrowser({ permission: 'granted' });
    browser.subscribe(OTHER_KEY);
    api.turnOnDevice.mockResolvedValue(STOPPED);
    expect(await keepPushDevice(api)).toBe('off');
    expect(browser.pushManager.subscribe).not.toHaveBeenCalled();
    expect(browser.subscription()).toBeNull();
    expect(api.turnOnDevice.mock.calls).toEqual([[first]]);
  });

  test.each(['turnOnDevice', 'turnOffDevice'] as const)(
    'another key: without an answer to %s all stays for the next visit',
    async (route) => {
      const browser = installPushBrowser({ permission: 'granted' });
      browser.subscribe(OTHER_KEY);
      api[route].mockResolvedValue(noConnection);
      expect(await keepPushDevice(api)).toBe('on');
      expect(browser.subscription()?.endpoint).toBe(first.endpoint);
      expect(browser.pushManager.subscribe).not.toHaveBeenCalled();
    },
  );

  test('another key: a new address that is one too many is off', async () => {
    const browser = installPushBrowser({ permission: 'granted' });
    browser.subscribe(OTHER_KEY);
    api.turnOnDevice.mockResolvedValueOnce(saved).mockResolvedValueOnce(FULL);
    expect(await keepPushDevice(api)).toBe('off');
    expect(browser.subscription()).toBeNull();
  });

  test('a browser that does not tell the key keeps its subscription', async () => {
    const browser = installPushBrowser({ permission: 'granted' });
    Object.assign(browser.subscribe(OTHER_KEY).options, { applicationServerKey: null });
    expect(await keepPushDevice(api)).toBe('on');
    expect(api.turnOnDevice.mock.calls).toEqual([[first]]);
  });

  test('another key, and the browser makes no new one: the device is off', async () => {
    const browser = installPushBrowser({ permission: 'granted' });
    browser.subscribe(OTHER_KEY);
    browser.pushManager.subscribe.mockRejectedValue(new DOMException('', 'AbortError'));
    expect(await keepPushDevice(api)).toBe('off');
    expect(api.turnOnDevice.mock.calls).toEqual([[first]]);
  });
});

describe('turning on', () => {
  test('registers the worker, subscribes with the key of the server and stores the device', async () => {
    const browser = installPushBrowser({ permission: 'granted' });
    expect(await turnOnPush(api)).toBeUndefined();
    expect(browser.serviceWorker.register).toHaveBeenCalledOnce();
    expect(browser.pushManager.subscribe.mock.calls).toEqual([
      [{ userVisibleOnly: true, applicationServerKey: PUBLIC_KEY }],
    ]);
    expect(api.turnOnDevice.mock.calls).toEqual([[first]]);
  });

  test('a device that was stopped becomes a new one', async () => {
    const browser = installPushBrowser({ permission: 'granted' });
    browser.subscribe(PUBLIC_KEY);
    api.turnOnDevice.mockResolvedValueOnce(STOPPED);
    expect(await turnOnPush(api)).toBeUndefined();
    expect(api.turnOnDevice.mock.calls).toEqual([[first], [second]]);
    expect(browser.subscription()?.endpoint).toBe(second.endpoint);
  });

  test('an eleventh device says why it cannot be, and stays off', async () => {
    const browser = installPushBrowser({ permission: 'granted' });
    api.turnOnDevice.mockResolvedValue(FULL);
    expect(await turnOnPush(api)).toBe(FULL.failure.sentence);
    expect(api.turnOnDevice).toHaveBeenCalledTimes(2);
    // It was clearly refused, so the server has nothing to forget.
    expect(api.turnOffDevice).not.toHaveBeenCalled();
    expect(browser.subscription()).toBeNull();
  });

  test('a device with an old key is made anew', async () => {
    const browser = installPushBrowser({ permission: 'granted' });
    browser.subscribe(OTHER_KEY);
    expect(await turnOnPush(api)).toBeUndefined();
    expect(api.turnOffDevice.mock.calls).toEqual([[first.endpoint]]);
    expect(api.turnOnDevice.mock.calls).toEqual([[second]]);
  });

  test.each([
    ['is asked to forget it', saved],
    ['gives no answer again', noConnection],
  ])('after a lost answer the server %s, and the device is off', async (_name, answer) => {
    const browser = installPushBrowser({ permission: 'granted' });
    api.turnOnDevice.mockResolvedValue(noConnection);
    api.turnOffDevice.mockImplementation(async () => {
      // As long as the browser can still send the address.
      expect(browser.subscription()).not.toBeNull();
      return answer;
    });
    expect(await turnOnPush(api)).toBe(NOT_SAVED);
    expect(api.turnOffDevice.mock.calls).toEqual([[first.endpoint]]);
    expect(browser.subscription()).toBeNull();
  });

  test.each<[string, string, (browser: ReturnType<typeof installPushBrowser>) => void]>([
    ['no answer to the device', NOT_SAVED, () => api.turnOnDevice.mockResolvedValue(noConnection)],
    ['no settings', NOT_SAVED, () => api.readPush.mockResolvedValue(noConnection)],
    [
      'no worker',
      NOT_SAVED,
      ({ serviceWorker }) => serviceWorker.register.mockRejectedValue(new TypeError('no file')),
    ],
    [
      'no push service',
      NOT_REACHED,
      ({ pushManager }) => pushManager.subscribe.mockRejectedValue(new DOMException('no service')),
    ],
  ])('%s leaves the device off', async (_name, sentence, fail) => {
    const browser = installPushBrowser({ permission: 'granted' });
    fail(browser);
    expect(await turnOnPush(api)).toBe(sentence);
    expect(browser.showNotification).not.toHaveBeenCalled();
    expect(browser.subscription()).toBeNull();
  });

  test('one notification shows how reminders come, and none at a visit', async () => {
    const { showNotification } = installPushBrowser({ permission: 'granted' });
    expect(await turnOnPush(api)).toBeUndefined();
    const example = {
      body: 'Reminders and loops come like this.',
      icon: '/icon-192.png',
      tag: 'example',
    };
    expect(showNotification.mock.calls).toEqual([['Notifications are on', example]]);
    expect(await keepPushDevice(api)).toBe('on');
    expect(showNotification).toHaveBeenCalledOnce();
  });

  test.each([
    ['refuses to show it', () => Promise.reject(new TypeError('No permission'))],
    ['never answers', () => new Promise<never>(() => {})],
  ])('a browser that %s leaves the device on', async (_name, show) => {
    const browser = installPushBrowser({ permission: 'granted' });
    browser.showNotification.mockImplementation(show);
    expect(await turnOnPush(api)).toBeUndefined();
    expect(browser.subscription()).not.toBeNull();
  });

  test('no push service for the new one of a stopped device leaves it off', async () => {
    const browser = installPushBrowser({ permission: 'granted' });
    browser.subscribe(PUBLIC_KEY);
    api.turnOnDevice.mockResolvedValue(STOPPED);
    browser.pushManager.subscribe.mockRejectedValue(new DOMException('no service'));
    expect(await turnOnPush(api)).toBe(NOT_REACHED);
    expect(browser.subscription()).toBeNull();
  });
});

test('turning off tells the server first, and then ends the subscription', async () => {
  const browser = installPushBrowser({ permission: 'granted' });
  browser.subscribe(PUBLIC_KEY);
  api.turnOffDevice.mockResolvedValueOnce(noConnection);
  expect(await turnOffPush(api)).toBe(NOT_SAVED);
  expect(browser.subscription()).not.toBeNull();
  expect(await turnOffPush(api)).toBeUndefined();
  expect(api.turnOffDevice).toHaveBeenLastCalledWith(first.endpoint);
  expect(browser.subscription()).toBeNull();
  // Off already, as after the same press in another tab.
  expect(await turnOffPush(api)).toBeUndefined();
  expect(api.turnOffDevice).toHaveBeenCalledTimes(2);
});

describe('the example, once the device is off', () => {
  async function turnOnBesideReminder() {
    const browser = installPushBrowser({ permission: 'granted' });
    await browser.showNotification('Mon 4 Jan, 09:00', { tag: 'of-a-reminder' });
    expect(await turnOnPush(api)).toBeUndefined();
    expect(browser.titlesShown()).toEqual(['Mon 4 Jan, 09:00', 'Notifications are on']);
    return browser;
  }

  test('goes with Turn off, and the one of a reminder stays', async () => {
    const browser = await turnOnBesideReminder();
    expect(await turnOffPush(api)).toBeUndefined();
    await vi.waitFor(() => expect(browser.titlesShown()).toEqual(['Mon 4 Jan, 09:00']));
  });

  test('goes at the visit that finds the device turned off from another one', async () => {
    const browser = await turnOnBesideReminder();
    api.turnOnDevice.mockResolvedValueOnce(STOPPED);
    expect(await keepPushDevice(api)).toBe('off');
    await vi.waitFor(() => expect(browser.titlesShown()).toEqual(['Mon 4 Jan, 09:00']));
  });

  test('stays where a visit gives the device a new subscription', async () => {
    const browser = await turnOnBesideReminder();
    api.readPush.mockResolvedValue({
      ok: true,
      value: { publicKey: OTHER_KEY, hideWords: false, devicesOn: 1, quietHours: null },
    });
    expect(await keepPushDevice(api)).toBe('on');
    await vi.waitFor(() => expect(browser.getNotifications).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve));
    expect(browser.titlesShown()).toContain('Notifications are on');
  });

  test('stays where Turn off was not saved', async () => {
    const browser = await turnOnBesideReminder();
    api.turnOffDevice.mockResolvedValueOnce(noConnection);
    expect(await turnOffPush(api)).toBe(NOT_SAVED);
    expect(browser.titlesShown()).toContain('Notifications are on');
  });

  test('a browser that does not tell what it shows is off all the same', async () => {
    const browser = await turnOnBesideReminder();
    browser.getNotifications.mockRejectedValue(new DOMException('no storage'));
    expect(await turnOffPush(api)).toBeUndefined();
    expect(browser.subscription()).toBeNull();
  });
});

test('a subscription that the browser keeps is not turned off', async () => {
  const browser = installPushBrowser({ permission: 'granted' });
  vi.mocked(browser.subscribe(PUBLIC_KEY).unsubscribe).mockResolvedValue(false);
  expect(await turnOffPush(api)).toBe(NOT_SAVED);
});

test('an error of the browser is not taken for a device that is off', async () => {
  const browser = installPushBrowser({ permission: 'granted' });
  browser.subscribe(PUBLIC_KEY);
  browser.pushManager.getSubscription.mockRejectedValue(new DOMException('', 'AbortError'));
  expect(await turnOffPush(api)).toBe(NOT_SAVED);
  expect(api.turnOffDevice).not.toHaveBeenCalled();
});

test('the others are turned off by the address of this device, once it is sent again', async () => {
  const browser = installPushBrowser({ permission: 'granted' });
  expect(await turnOffPushOfOthers(api)).toEqual({ problem: NOT_SAVED });
  expect(api.turnOffOthers).not.toHaveBeenCalled();
  browser.subscribe(PUBLIC_KEY);
  expect(await turnOffPushOfOthers(api)).toEqual({ problem: undefined });
  expect(api.turnOnDevice.mock.calls).toEqual([[first]]);
  expect(api.turnOffOthers).toHaveBeenCalledExactlyOnceWith(first.endpoint);
  api.turnOffOthers.mockResolvedValue(noConnection);
  expect(await turnOffPushOfOthers(api)).toEqual({ problem: NOT_SAVED });
});

test('all are turned off from a browser that gets none', async () => {
  installPushBrowser();
  expect(await turnOffPushOfAll(api)).toEqual({ problem: undefined });
  expect(api.turnOffAll).toHaveBeenCalledOnce();
  api.turnOffAll.mockResolvedValue(noConnection);
  expect(await turnOffPushOfAll(api)).toEqual({ problem: NOT_SAVED });
});

test('a device that another page turned on meanwhile does not turn itself off', async () => {
  installPushBrowser({ permission: 'granted' }).subscribe(PUBLIC_KEY);
  expect(await turnOffPushOfAll(api)).toEqual({ device: 'on' });
  expect(api.turnOffAll).not.toHaveBeenCalled();
});

test('a device that was turned off meanwhile turns no other off', async () => {
  const browser = installPushBrowser({ permission: 'granted' });
  browser.subscribe(PUBLIC_KEY);
  // Without an answer it is not known whether it is still on.
  api.turnOnDevice.mockResolvedValueOnce(noConnection);
  expect(await turnOffPushOfOthers(api)).toEqual({ problem: NOT_SAVED });
  api.turnOnDevice.mockResolvedValueOnce(STOPPED);
  expect(await turnOffPushOfOthers(api)).toEqual({ device: 'off' });
  expect(api.turnOffOthers).not.toHaveBeenCalled();
  expect(browser.subscription()).toBeNull();
});

describe('a browser that does not answer', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const never = new Promise<never>(() => {});

  /** What it gives once the longest wait for the browser is over, and not before. */
  async function afterWait<Value>(asked: Promise<Value>): Promise<Value> {
    const isOver = vi.fn();
    void asked.then(isOver);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(isOver).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(isOver).toHaveBeenCalled();
    return asked;
  }

  /** A browser whose first answer to `subscribe` the test gives, or never. */
  function slowBrowser() {
    const browser = installPushBrowser({ permission: 'granted' });
    const { promise, resolve } = Promise.withResolvers<PushSubscription>();
    browser.pushManager.subscribe.mockReturnValueOnce(promise);
    return { browser, answer: resolve };
  }

  test('a subscription that comes too late is ended', async () => {
    const { browser, answer } = slowBrowser();
    expect(await afterWait(turnOnPush(api))).toBe(NOT_REACHED);
    expect(api.turnOnDevice).not.toHaveBeenCalled();
    answer(browser.subscribe(PUBLIC_KEY));
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.subscription()).toBeNull();
  });

  test.each([
    ['the first', [0]],
    ['the second', [1]],
    ['the first and then the second', [0, 1]],
    ['the second and then the first', [1, 0]],
  ])('after two tries in vain, a late answer to %s is ended', async (_name, order) => {
    const { browser, answer } = slowBrowser();
    const second = Promise.withResolvers<PushSubscription>();
    browser.pushManager.subscribe.mockReturnValueOnce(second.promise);
    const answers = [answer, second.resolve];
    await afterWait(turnOnPush(api));
    await afterWait(turnOnPush(api));
    for (const index of order) {
      answers[index]?.(browser.subscribe(PUBLIC_KEY));
      await vi.advanceTimersByTimeAsync(0);
      expect(browser.subscription()).toBeNull();
    }
    expect(await keepPushDevice(api)).toBe('off');
  });

  test('a late one that a later try uses stays', async () => {
    const { browser, answer } = slowBrowser();
    await afterWait(turnOnPush(api));
    expect(await turnOnPush(api)).toBeUndefined();
    // The browser gives both the same one.
    answer(browser.subscription() as PushSubscription);
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.subscription()?.endpoint).toBe(first.endpoint);
  });

  test.each([
    ['Turn off', () => turnOffPush(api)],
    [
      'a visit to a stopped device',
      () => {
        api.turnOnDevice.mockResolvedValue(STOPPED);
        return keepPushDevice(api);
      },
    ],
  ])('a late one is ended where %s came after a later try', async (_name, end) => {
    const { browser, answer } = slowBrowser();
    await afterWait(turnOnPush(api));
    await turnOnPush(api);
    await end();
    expect(browser.subscription()).toBeNull();
    answer(browser.subscribe(PUBLIC_KEY));
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.subscription()).toBeNull();
  });

  test('a late one stays where Turn off failed after a later try', async () => {
    const { browser, answer } = slowBrowser();
    await afterWait(turnOnPush(api));
    await turnOnPush(api);
    api.turnOffDevice.mockResolvedValue(noConnection);
    expect(await turnOffPush(api)).toBe(NOT_SAVED);
    answer(browser.subscription() as PushSubscription);
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.subscription()).not.toBeNull();
  });

  test('a visit with another key ends too, and the device is off', async () => {
    const { browser } = slowBrowser();
    browser.subscribe(OTHER_KEY);
    expect(await afterWait(keepPushDevice(api))).toBe('off');
  });

  test('a worker that is never ready, or never registered, turns nothing on', async () => {
    const browser = installPushBrowser({ permission: 'granted' });
    browser.serviceWorker.ready = never;
    expect(await afterWait(turnOnPush(api))).toBe(NOT_REACHED);
    browser.serviceWorker.register.mockReturnValue(never);
    expect(await afterWait(turnOnPush(api))).toBe(NOT_SAVED);
  });

  test('a subscription that it does not read or end leaves the press not saved', async () => {
    const browser = installPushBrowser({ permission: 'granted' });
    vi.mocked(browser.subscribe(PUBLIC_KEY).unsubscribe).mockReturnValue(never);
    expect(await afterWait(turnOffPush(api))).toBe(NOT_SAVED);
    browser.pushManager.getSubscription.mockReturnValue(never);
    expect(await afterWait(turnOffPush(api))).toBe(NOT_SAVED);
    browser.serviceWorker.getRegistration.mockReturnValue(never);
    expect(await afterWait(turnOffPush(api))).toBe(NOT_SAVED);
    expect(api.turnOffDevice).toHaveBeenCalledOnce();
  });
});

test.each<[string, () => Promise<unknown>, unknown]>([
  [
    'turning on, at the device',
    () => {
      api.turnOnDevice.mockResolvedValue(loginEnded);
      return turnOnPush(api);
    },
    NOT_SAVED_LOGIN,
  ],
  [
    'turning on, at the settings',
    () => {
      api.readPush.mockResolvedValue(loginEnded);
      return turnOnPush(api);
    },
    NOT_SAVED_LOGIN,
  ],
  [
    'turning on, where the worker does not come',
    () => {
      browserHas({ register: () => Promise.reject(new TypeError('The login has ended')) });
      api.readPush.mockResolvedValue(loginEnded);
      return turnOnPush(api);
    },
    NOT_SAVED_LOGIN,
  ],
  [
    'turning off the others',
    () => {
      api.turnOnDevice.mockResolvedValue(loginEnded);
      return turnOffPushOfOthers(api);
    },
    { problem: NOT_SAVED_LOGIN },
  ],
  [
    'turning off all',
    () => {
      installPushBrowser({ permission: 'denied' });
      api.turnOffAll.mockResolvedValue(loginEnded);
      return turnOffPushOfAll(api);
    },
    { problem: NOT_SAVED_LOGIN },
  ],
])('an ended login is named: %s', async (_, send, expected) => {
  installPushBrowser({ permission: 'granted' }).subscribe(PUBLIC_KEY);
  expect(await send()).toEqual(expected);
});
