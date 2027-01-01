import { ask, expectNoBody, isBoolean, isString, type Unchecked } from './api.ts';
import type { Answer } from './types.ts';

export type PushSettings = {
  publicKey: string; // what the browser makes a subscription with
  hideWords: boolean;
  devicesOn: number;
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
};

export function createPushApi(): PushApi {
  return {
    readPush: () => ask('GET', '/api/push', pushSettings),
    turnOnDevice: (device) => ask('PUT', '/api/push/device', expectNoBody, device),
    turnOffDevice: (endpoint) => ask('DELETE', '/api/push/device', expectNoBody, { endpoint }),
    turnOffOthers: (endpoint) => ask('POST', '/api/push/others-off', expectNoBody, { endpoint }),
    turnOffAll: () => ask('POST', '/api/push/others-off', expectNoBody, {}),
    setHideWords: (hideWords) => ask('PUT', '/api/push/hide-words', expectNoBody, { hideWords }),
  };
}

function pushSettings(text: string): PushSettings {
  const settings: Unchecked<PushSettings> = JSON.parse(text);
  const { publicKey, hideWords, devicesOn } = settings;
  if (!isString(publicKey) || !isBoolean(hideWords) || !Number.isInteger(devicesOn)) {
    throw new Error('The answer has no settings');
  }
  return settings as PushSettings;
}
