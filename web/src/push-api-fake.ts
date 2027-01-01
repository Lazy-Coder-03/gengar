import { vi } from 'vitest';
import type { PushApi } from './push-api.ts';

// Made up, in the form of a real one.
export const PUBLIC_KEY =
  'BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-P_8';

export const saved = { ok: true, value: undefined } as const;

/** As the server refuses a device. */
export function refusedDevice(sentence: string) {
  const body = { error: sentence };
  return { ok: false, failure: { kind: 'refused', status: 409, sentence, body } } as const;
}

/** The server with this many devices on, which takes every press. */
export function createPushApiFake(devicesOn = 1) {
  const settings = { publicKey: PUBLIC_KEY, hideWords: false, devicesOn };
  return {
    readPush: vi.fn<PushApi['readPush']>(async () => ({ ok: true, value: settings })),
    turnOnDevice: vi.fn<PushApi['turnOnDevice']>(async () => saved),
    turnOffDevice: vi.fn<PushApi['turnOffDevice']>(async () => saved),
    turnOffOthers: vi.fn<PushApi['turnOffOthers']>(async () => saved),
    turnOffAll: vi.fn<PushApi['turnOffAll']>(async () => saved),
    setHideWords: vi.fn<PushApi['setHideWords']>(async () => saved),
  };
}
