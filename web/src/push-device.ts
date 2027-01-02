import type { PushApi, PushSettings, SentDevice } from './push-api.ts';
import { isSurelyNotSaved } from './reminder-row-presses.ts';
import type { Answer, Failure } from './types.ts';

/** Whether notifications reach this device, and if not, what stands in the way. */
export type DeviceState = 'on' | 'off' | 'blocked' | 'not-supported' | 'not-on-home-screen';

export const NOT_SAVED = 'Not saved. Try again.';
const NOT_SAVED_LOGIN_ENDED = 'Not saved. Your login has ended.';
const NOT_REACHED =
  'This browser did not reach its push service. Try again, or use another browser.';

// As long as a request to the server. A browser that does not reach its push service can wait for
// ever, and so does one whose worker never starts.
const LONGEST_WAIT_MILLISECONDS = 20_000;

/** Another try cannot help once the login has ended. */
export function notSavedFor(failure: Failure): string {
  return failure.kind === 'login-ended' ? NOT_SAVED_LOGIN_ENDED : NOT_SAVED;
}

/** Asks for nothing and tells of no failure: without the worker the page works as before. */
export async function registerWorker(): Promise<ServiceWorkerRegistration | undefined> {
  // A browser has none at an address that is not secure.
  if (!('serviceWorker' in navigator)) return undefined;
  try {
    return await inTime(
      navigator.serviceWorker.register('/service-worker.js', { updateViaCache: 'none' }),
    );
  } catch {
    // The browser refuses workers, or the file did not come, as after the end of the login.
    return undefined;
  }
}

/** As the browser says it. Asks neither the owner nor the server. */
export async function deviceState(): Promise<DeviceState> {
  if (isIPhoneOrIPad() && !isOnHomeScreen()) return 'not-on-home-screen';
  const isSupported =
    'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (!isSupported) return 'not-supported';
  if (Notification.permission === 'denied') return 'blocked';
  if (Notification.permission !== 'granted') return 'off';
  return (await subscriptionNow()) ? 'on' : 'off';
}

/**
 * Gives the server the subscription of this device again, since the server can have lost it. A device
 * that was turned off from another one lets go of it, and stays off. Where the server has another key
 * by now, a new one takes its place. `known` is what the server has just said, if it was asked, and
 * `tellDropped` runs once the server surely no longer has the device.
 */
export async function keepPushDevice(
  api: PushApi,
  known?: Answer<PushSettings>,
  tellDropped: () => void = () => undefined,
): Promise<DeviceState> {
  const state = await deviceState();
  if (state !== 'on') return state;
  const settings = known ?? (await api.readPush());
  // It goes at the next look.
  if (!settings.ok) return 'on';
  const { publicKey } = settings.value;
  const subscription = await subscriptionNow();
  if (!subscription) return 'off';
  const answer = await api.turnOnDevice(sentDevice(subscription));
  if (isRefusedDevice(answer)) {
    tellDropped();
    await letGo(subscription);
    return 'off';
  }
  if (!answer.ok || isMadeWith(subscription, publicKey)) return 'on';

  // Only now, since the server knows a device that was turned off by its old address alone.
  if (!(await api.turnOffDevice(subscription.endpoint)).ok) return 'on';
  await letGo(subscription);
  const renewed = await subscribe(publicKey);
  if (!renewed) return 'off';
  if (!isRefusedDevice(await api.turnOnDevice(sentDevice(renewed)))) return 'on';
  await letGo(renewed);
  return 'off';
}

/**
 * For a browser that has the permission. Gives why it failed, and the device is off then.
 * `tellSending` runs just before the server is asked, which can have the device from then on.
 */
export async function turnOnPush(
  api: PushApi,
  tellSending: () => void = () => undefined,
): Promise<string | undefined> {
  const registration = await registerWorker();
  if (!registration) {
    // The file of the worker does not come after the end of the login either.
    const answer = await api.readPush();
    return answer.ok ? NOT_SAVED : notSavedFor(answer.failure);
  }
  const settings = await api.readPush();
  if (!settings.ok) return notSavedFor(settings.failure);
  const { publicKey } = settings.value;
  let subscription = await subscriptionNow();
  if (subscription && !isMadeWith(subscription, publicKey)) {
    await forget(api, subscription);
    subscription = undefined;
  }
  subscription ??= await subscribe(publicKey);
  if (!subscription) return NOT_REACHED;
  tellSending();
  let answer = await api.turnOnDevice(sentDevice(subscription));
  if (isRefusedDevice(answer)) {
    // The server takes one that was turned off only as a new device.
    await letGo(subscription);
    subscription = await subscribe(publicKey);
    if (!subscription) return NOT_REACHED;
    answer = await api.turnOnDevice(sentDevice(subscription));
  }
  if (answer.ok) {
    void showExample(registration);
    return undefined;
  }
  if (isSurelyNotSaved(answer.failure)) await letGo(subscription);
  else await forget(api, subscription);
  // A new device is refused only where there are too many, and the server says so.
  return isRefusedDevice(answer) ? answer.failure.sentence : notSavedFor(answer.failure);
}

const EXAMPLE = 'example';

/** Shows whether this device displays them, and not that the push service delivers. */
async function showExample(registration: ServiceWorkerRegistration) {
  try {
    await registration.showNotification('Notifications are on', {
      body: 'Reminders and loops come like this.',
      icon: '/icon-192.png',
      tag: EXAMPLE, // so that there is never a second one
    });
  } catch {
    // The browser refuses to show it, and the device is on all the same.
  }
}

/** It says that notifications are on, which is no longer true. */
async function closeExample() {
  try {
    const registration = await inTime(navigator.serviceWorker.getRegistration());
    if (!registration) return;
    const shown = await inTime(registration.getNotifications({ tag: EXAMPLE }));
    // With a new subscription in the place of the old one it is true again.
    if (isWanted) return;
    for (const example of shown) example.close();
  } catch {
    // The browser does not tell what it shows, and the device is off all the same.
  }
}

/** Gives why it failed, and the device is still on then. */
export async function turnOffPush(api: PushApi): Promise<string | undefined> {
  let subscription: PushSubscription | undefined;
  try {
    subscription = await readSubscription();
  } catch {
    // It can still be there.
    return NOT_SAVED;
  }
  if (!subscription) return undefined;
  const answer = await api.turnOffDevice(subscription.endpoint);
  if (!answer.ok) return notSavedFor(answer.failure);
  return (await letGo(subscription)) ? undefined : NOT_SAVED;
}

/**
 * Gives why it failed, or that this device is off itself. It is sent again first: one that was turned
 * off meanwhile would turn off the one that is on, and none would be left.
 */
export async function turnOffPushOfOthers(
  api: PushApi,
): Promise<{ problem?: string } | { device: 'off' }> {
  const subscription = await subscriptionNow();
  if (!subscription) return { problem: NOT_SAVED };
  const kept = await api.turnOnDevice(sentDevice(subscription));
  if (isRefusedDevice(kept)) {
    await letGo(subscription);
    return { device: 'off' };
  }
  if (!kept.ok) return { problem: notSavedFor(kept.failure) };
  const answer = await api.turnOffOthers(subscription.endpoint);
  return { problem: answer.ok ? undefined : notSavedFor(answer.failure) };
}

/** For a browser that gets none. Gives why it failed, or that this device is on meanwhile. */
export async function turnOffPushOfAll(
  api: PushApi,
): Promise<{ problem?: string } | { device: 'on' }> {
  // Another page can have turned it on, and the owner has not seen that.
  if ((await deviceState()) === 'on') return { device: 'on' };
  const answer = await api.turnOffAll();
  return { problem: answer.ok ? undefined : notSavedFor(answer.failure) };
}

async function readSubscription(): Promise<PushSubscription | undefined> {
  const registration = await inTime(navigator.serviceWorker.getRegistration());
  if (!registration) return undefined;
  return (await inTime(registration.pushManager.getSubscription())) ?? undefined;
}

async function subscriptionNow(): Promise<PushSubscription | undefined> {
  try {
    return await readSubscription();
  } catch {
    // The browser refuses its storage, and keeps none then.
    return undefined;
  }
}

function isMadeWith(subscription: PushSubscription, publicKey: string): boolean {
  const key = subscription.options.applicationServerKey;
  // Not every browser tells it.
  return !key || inBase64Url(key) === publicKey;
}

// Whether a subscription is the last thing asked, and neither its end nor a try that came to nothing.
let isWanted = false;

async function subscribe(publicKey: string): Promise<PushSubscription | undefined> {
  isWanted = true;
  let coming: Promise<PushSubscription> | undefined;
  try {
    // Only an active worker can have one.
    const { pushManager } = await inTime(navigator.serviceWorker.ready);
    coming = pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
    return await inTime(coming);
  } catch {
    // The browser has no push service, or does not reach it. One that still comes was told as not
    // saved, but a later try gets the same one, until that is ended too.
    isWanted = false;
    coming?.then(
      (late) => {
        if (!isWanted) void letGo(late);
      },
      () => undefined,
    );
    return undefined;
  }
}

/** Fails when the browser takes too long. */
function inTime<Value>(answer: Promise<Value>): Promise<Value> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('The browser gave no answer')),
      LONGEST_WAIT_MILLISECONDS,
    );
    answer.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** The server would count one that it kept as a further device. It can fail to hear of it. */
async function forget(api: PushApi, subscription: PushSubscription) {
  await api.turnOffDevice(subscription.endpoint);
  await letGo(subscription);
}

/** Whether the browser has ended it. */
async function letGo(subscription: PushSubscription): Promise<boolean> {
  isWanted = false;
  try {
    if (!(await inTime(subscription.unsubscribe()))) return false;
  } catch {
    return false;
  }
  void closeExample(); // no press waits for it
  return true;
}

/** The server refuses further members, such as the end that a browser can give. */
function sentDevice(subscription: PushSubscription): SentDevice {
  const { p256dh = '', auth = '' } = subscription.toJSON().keys ?? {};
  return { endpoint: subscription.endpoint, keys: { p256dh, auth } };
}

function isRefusedDevice(answer: Answer<undefined>): answer is RefusedDevice {
  return !answer.ok && answer.failure.kind === 'refused' && answer.failure.status === 409;
}

type RefusedDevice = { ok: false; failure: { kind: 'refused'; status: number; sentence: string } };

function inBase64Url(key: ArrayBuffer): string {
  const text = btoa(String.fromCharCode(...new Uint8Array(key)));
  return text.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function isIPhoneOrIPad(): boolean {
  const { userAgent, maxTouchPoints } = navigator;
  // An iPad names itself a Mac, and no Mac has a touch screen.
  return /iPhone|iPad/.test(userAgent) || (userAgent.includes('Macintosh') && maxTouchPoints > 1);
}

function isOnHomeScreen(): boolean {
  return window.matchMedia('(display-mode: standalone)').matches;
}
