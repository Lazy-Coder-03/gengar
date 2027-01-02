import { ask, expectNoBody, isBoolean, isString, type Unchecked } from './api.ts';
import type { Answer } from './types.ts';

/** The span of every day in which loops tell nothing, as `HH:MM`. */
export type QuietHours = { from: string; to: string };

export type PushSettings = {
  publicKey: string; // what the browser makes a subscription with
  hideWords: boolean;
  devicesOn: number;
  quietHours: QuietHours | null; // null when they are off
};

/** What the server needs of a browser's subscription to send to it. */
export type SentDevice = { endpoint: string; keys: { p256dh: string; auth: string } };

export type PushApi = {
  readPush(): Promise<Answer<PushSettings>>;
  /** Refused with 409 for a device that was turned off from another one, and for an eleventh. */
  turnOnDevice(device: SentDevice): Promise<Answer<undefined>>;
  turnOffDevice(endpoint: string): Promise<Answer<undefined>>;
  /** Every device but this one. */
  turnOffOthers(endpoint: string): Promise<Answer<undefined>>;
  /** For a browser that gets none itself, and so has no address to keep. */
  turnOffAll(): Promise<Answer<undefined>>;
  setHideWords(hideWords: boolean): Promise<Answer<undefined>>;
  /** None turns them off. Refused where the two times are the same. */
  setQuietHours(quietHours: QuietHours | null): Promise<Answer<undefined>>;
};

export function createPushApi(): PushApi {
  return {
    readPush: () => ask('GET', '/api/push', pushSettings),
    turnOnDevice: (device) => ask('PUT', '/api/push/device', expectNoBody, device),
    turnOffDevice: (endpoint) => ask('DELETE', '/api/push/device', expectNoBody, { endpoint }),
    turnOffOthers: (endpoint) => ask('POST', '/api/push/others-off', expectNoBody, { endpoint }),
    turnOffAll: () => ask('POST', '/api/push/others-off', expectNoBody, {}),
    setHideWords: (hideWords) => ask('PUT', '/api/push/hide-words', expectNoBody, { hideWords }),
    setQuietHours: (quietHours) =>
      ask('PUT', '/api/push/quiet-hours', expectNoBody, quietHours ?? { off: true }),
  };
}

function pushSettings(text: string): PushSettings {
  const settings: Unchecked<PushSettings> = JSON.parse(text);
  const { publicKey, hideWords, devicesOn, quietHours } = settings;
  if (!isString(publicKey) || !isBoolean(hideWords) || !Number.isInteger(devicesOn)) {
    throw new Error('The answer has no settings');
  }
  const span = quietHours as Unchecked<QuietHours> | null | undefined;
  if (span !== null && !(isString(span?.from) && isString(span?.to))) {
    throw new Error('The answer has no quiet hours');
  }
  return settings as PushSettings;
}
