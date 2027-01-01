import { vi } from 'vitest';

type FakeSubscription = PushSubscription & { isGone?: boolean };

/**
 * A browser with a worker and a push service of its own, which jsdom has not. Each subscription has an
 * address of its own, as with a real one.
 */
export function installPushBrowser({
  permission = 'default' as NotificationPermission,
  answer = 'granted' as NotificationPermission, // of the owner, once asked
} = {}) {
  let current: FakeSubscription | null = null;
  let count = 0;

  function subscribe(publicKey: string): PushSubscription {
    count += 1;
    const endpoint = `https://push.example/${count}`;
    const bytes = Uint8Array.from(
      atob(publicKey.replaceAll('-', '+').replaceAll('_', '/')),
      (one) => one.charCodeAt(0),
    );
    const keys = { p256dh: `key-${count}`, auth: `auth-${count}` };
    const made = {
      endpoint,
      options: { applicationServerKey: bytes.buffer, userVisibleOnly: true },
      toJSON: () => ({ endpoint, expirationTime: null, keys }),
      unsubscribe: vi.fn(async () => {
        current = null;
        return true;
      }),
    };
    current = made as unknown as PushSubscription;
    return current;
  }

  const pushManager = {
    getSubscription: vi.fn(async () => current),
    subscribe: vi.fn(
      async ({
        applicationServerKey,
      }: {
        userVisibleOnly: boolean;
        applicationServerKey: string;
      }) => subscribe(applicationServerKey),
    ),
  };
  const showNotification = vi.fn(async (_title: string, _options: object) => {});
  const registration = { pushManager, showNotification };
  const serviceWorker = Object.assign(new EventTarget(), {
    register: vi.fn(async () => registration),
    getRegistration: vi.fn(async () => registration),
    ready: Promise.resolve(registration),
  });
  const Notification = {
    permission,
    requestPermission: vi.fn(async () => {
      Notification.permission = answer;
      return answer;
    }),
  };
  vi.stubGlobal('Notification', Notification);
  vi.stubGlobal('PushManager', class {});
  Object.defineProperty(navigator, 'serviceWorker', { value: serviceWorker, configurable: true });
  return {
    Notification,
    pushManager,
    showNotification,
    serviceWorker,
    /** As a visit before has left it. */
    subscribe,
    subscription: () => current,
  };
}

export function removePushBrowser() {
  vi.unstubAllGlobals();
  for (const name of ['serviceWorker', 'userAgent', 'maxTouchPoints']) {
    Reflect.deleteProperty(navigator, name);
  }
}

export function beDevice(userAgent: string, maxTouchPoints = 5) {
  Object.defineProperty(navigator, 'userAgent', { value: userAgent, configurable: true });
  Object.defineProperty(navigator, 'maxTouchPoints', { value: maxTouchPoints, configurable: true });
}
