import { afterEach, beforeEach, expect, type MockInstance, test, vi } from 'vitest';
import { sendToDevices } from './push-round.ts';
import type { PushDevice, PushResult, PushSender } from './push-sender.ts';

const FIRST_WAIT = 5_000;
const SECOND_WAIT = 30_000;

const deviceOf = (name: string): PushDevice => ({
  endpoint: `http://127.0.0.1:9/${name}`,
  p256dh: '',
  auth: '',
});
const PHONE = deviceOf('phone');
const LAPTOP = deviceOf('laptop');

let logged: MockInstance<typeof console.error>;
/** What each request asked, as the last part of its address and its payload. */
let requests: string[];
/** What the next requests get. Without an answer a request is taken. */
let results: PushResult[];
let devicesOn: PushDevice[];
let hideWords: boolean;
let stopped: string[];
let stopping: AbortController;
let givingUp: AbortController;

beforeEach(() => {
  vi.useFakeTimers();
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  requests = [];
  results = [];
  devicesOn = [PHONE, LAPTOP];
  hideWords = false;
  stopped = [];
  stopping = new AbortController();
  givingUp = new AbortController();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const sender: PushSender = {
  async send({ endpoint }, payload) {
    requests.push(`${endpoint.split('/').at(-1)}: ${payload}`);
    return results.shift() ?? 'taken';
  },
};

/** One round whose message is a text, or the text that `readAgain` gives before a further try. */
function startRound(
  readAgain: () => Promise<string | undefined> = async () => 'Water the basil',
  send = sender.send,
) {
  return sendToDevices({
    told: 'Water the basil',
    devicesOn,
    hideWords,
    readAgain,
    notificationOf: (words, settings) => ({
      payload: settings.hideWords ? 'hidden' : words,
      ttlSeconds: 60,
      topic: 'basil',
    }),
    devices: {
      settings: async () => ({ hideWords }),
      listOn: async () => devicesOn,
      async stop(endpoint) {
        stopped.push(endpoint);
      },
    },
    sender: { send },
    stopping: stopping.signal,
    givingUp: givingUp.signal,
  });
}

test('each device gets one request', async () => {
  const send = vi.fn(sender.send);
  expect(await startRound(undefined, send)).toBe(true);
  expect(requests).toEqual(['phone: Water the basil', 'laptop: Water the basil']);
  const options = { ttlSeconds: 60, topic: 'basil' };
  expect(send).toHaveBeenCalledWith(PHONE, 'Water the basil', options, expect.any(AbortSignal));
  expect(vi.getTimerCount()).toBe(0);
});

test('a round without devices is not sent', async () => {
  devicesOn = [];
  expect(await startRound()).toBe(false);
  expect(requests).toEqual([]);
});

test('two further tries, only at the device that does not have it', async () => {
  results = ['not-taken', 'taken', 'not-taken', 'not-taken'];
  const round = startRound();
  await vi.advanceTimersByTimeAsync(FIRST_WAIT - 1);
  expect(requests).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(requests).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(SECOND_WAIT - 1);
  expect(requests).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(1);
  expect(await round).toBe(true);
  expect(requests.slice(2)).toEqual(['phone: Water the basil', 'phone: Water the basil']);
  expect(vi.getTimerCount()).toBe(0);
});

test('false when no device took it', async () => {
  results = Array.from({ length: 6 }, () => 'not-taken');
  const round = startRound();
  await vi.advanceTimersByTimeAsync(FIRST_WAIT + SECOND_WAIT);
  expect(await round).toBe(false);
  expect(requests).toHaveLength(6);
});

test('an unknown result is not tried again', async () => {
  results = ['unknown', 'unknown'];
  expect(await startRound()).toBe(false);
  expect(requests).toHaveLength(2);
});

test('a device that is gone is stopped and not tried again', async () => {
  results = ['gone', 'taken'];
  expect(await startRound()).toBe(true);
  expect(stopped).toEqual([PHONE.endpoint]);
  expect(requests).toHaveLength(2);
});

test('a further try has what holds after the wait', async () => {
  results = ['not-taken', 'not-taken'];
  const round = startRound(async () => 'Water the mint');
  await vi.advanceTimersByTimeAsync(FIRST_WAIT - 1);
  devicesOn = [LAPTOP, deviceOf('tablet')];
  await vi.advanceTimersByTimeAsync(1);
  await round;
  expect(requests.slice(2)).toEqual(['laptop: Water the mint']);

  requests = [];
  results = ['not-taken', 'taken'];
  const hiddenRound = startRound();
  hideWords = true;
  await vi.advanceTimersByTimeAsync(FIRST_WAIT);
  await hiddenRound;
  expect(requests.at(-1)).toBe('laptop: hidden');
});

test.each([
  ['there is nothing to tell any more', async () => undefined, []],
  [
    'it cannot be read',
    () => Promise.reject(new Error('Water the basil')),
    [['A notification was not tried again (Error)']],
  ],
])('no further try when %s', async (_name, readAgain, lines) => {
  results = ['not-taken', 'taken'];
  const round = startRound(readAgain);
  await vi.advanceTimersByTimeAsync(FIRST_WAIT);
  expect(await round).toBe(true);
  expect(requests).toHaveLength(2);
  expect(logged.mock.calls).toEqual(lines);
});

test('a stop ends the wait, and only giving up ends a request', async () => {
  results = ['not-taken', 'taken'];
  const waiting = startRound();
  await vi.advanceTimersByTimeAsync(1);
  stopping.abort();
  expect(await waiting).toBe(true);
  expect(requests).toHaveLength(2);
  expect(vi.getTimerCount()).toBe(0);

  const signals: AbortSignal[] = [];
  await startRound(undefined, async (_device, _payload, _options, signal) => {
    signals.push(signal);
    return 'taken';
  });
  expect(signals[0]?.aborted).toBe(false);
  givingUp.abort();
  expect(signals[0]?.aborted).toBe(true);
});
