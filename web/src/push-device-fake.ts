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
    const bytes = bytesOf(publicKey);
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
      }) => {
        const key = current?.options.applicationServerKey;
        if (!current || !key) return subscribe(applicationServerKey);
        // A browser has one subscription, and makes none with another key beside it.
        if (isSameKey(key, applicationServerKey)) return current;
        throw new DOMException('There is one with another key', 'InvalidStateError');
      },
    ),
  };
  let shown: { title: string; tag?: string; close: () => void }[] = [];
  const showNotification = vi.fn(async (title: string, options: { tag?: string }) => {
    const { tag } = options;
    const one = {
      title,
      tag,
      close: () => {
        shown = shown.filter((other) => other !== one);
      },
    };
    shown.push(one);
  });
  const getNotifications = vi.fn(async ({ tag }: { tag: string }) =>
    shown.filter((one) => one.tag === tag),
  );
  const registration = { pushManager, showNotification, getNotifications };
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
  // One after the other, as the browser gives a lock to its tabs.
  let lastInTurn: Promise<unknown> = Promise.resolve();
  const locks = {
    request: vi.fn((_name: string, work: () => Promise<unknown>) => {
      const done = lastInTurn.then(work);
      lastInTurn = done.catch(() => undefined);
      return done;
    }),
  };
  Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
  vi.stubGlobal('PushManager', class {});
  Object.defineProperty(navigator, 'serviceWorker', { value: serviceWorker, configurable: true });
  return {
    Notification,
    pushManager,
    showNotification,
    getNotifications,
    titlesShown: () => shown.map((one) => one.title),
    serviceWorker,
    /** As a visit before has left it. */
    subscribe,
    subscription: () => current,
  };
}

function bytesOf(publicKey: string) {
  const text = atob(publicKey.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(text, (one) => one.charCodeAt(0));
}

function isSameKey(key: ArrayBuffer, publicKey: string) {
  return new Uint8Array(key).toString() === bytesOf(publicKey).toString();
}

export function removePushBrowser() {
  vi.unstubAllGlobals();
  for (const name of ['serviceWorker', 'locks', 'userAgent', 'maxTouchPoints']) {
    Reflect.deleteProperty(navigator, name);
  }
}

export function beDevice(userAgent: string, maxTouchPoints = 5) {
  Object.defineProperty(navigator, 'userAgent', { value: userAgent, configurable: true });
  Object.defineProperty(navigator, 'maxTouchPoints', { value: maxTouchPoints, configurable: true });
}
