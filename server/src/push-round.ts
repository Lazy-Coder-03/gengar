import type { PushDevices, PushSettings } from './push-devices.ts';
import type { PushDevice, PushSender } from './push-sender.ts';
import { errorKind } from './replies.ts';

/** The waits before the second and the third try. */
const TRY_AGAIN_MILLISECONDS = [5_000, 30_000];
// Three tries of 15 s with their waits end before it.
const ROUND_LIMIT_MILLISECONDS = 90_000;
/**
 * How long a stop waits before it gives up. The push service may have what was sent already, and its
 * answer tells. It comes within a second as a rule.
 */
export const ANSWER_AFTER_STOP_MILLISECONDS = 4_000;

export type PushNotification = {
  payload: string;
  /** How long a push service keeps it for a device that is off. */
  ttlSeconds: number;
  /** A push service lets a newer message with the same topic take the place of one it still has. */
  topic: string;
};

type HideWords = Pick<PushSettings, 'hideWords'>;

/** What a round asks of the devices. */
export type RoundDevices = Pick<PushDevices, 'listOn' | 'stop'> & {
  settings(): Promise<HideWords>;
};

/**
 * Sends one notification to each of the devices, with up to two further tries at those whose push
 * service does not have it. Returns whether at least one device's push service took it.
 */
export async function sendToDevices<Told>({
  told,
  devicesOn,
  hideWords,
  readAgain,
  notificationOf,
  devices,
  sender,
  stopping,
  givingUp,
}: {
  told: Told;
  devicesOn: PushDevice[];
  hideWords: boolean;
  /** What is to be told after a wait. Undefined when that is nothing any more. */
  readAgain: () => Promise<Told | undefined>;
  notificationOf: (told: Told, settings: HideWords) => PushNotification;
  devices: RoundDevices;
  sender: PushSender;
  /** Lets no further try begin. */
  stopping: AbortSignal;
  /** Ends the requests that are still without an answer. */
  givingUp: AbortSignal;
}): Promise<boolean> {
  const limit = AbortSignal.timeout(ROUND_LIMIT_MILLISECONDS);
  const noMoreTries = AbortSignal.any([stopping, limit]);
  const noAnswer = AbortSignal.any([givingUp, limit]);
  let isSent = false;

  /** Returns the devices whose push service does not have it. */
  async function sendOnce(
    current: Told,
    waiting: PushDevice[],
    settings: HideWords,
  ): Promise<PushDevice[]> {
    const { payload, ...options } = notificationOf(current, settings);
    const results = await Promise.all(
      waiting.map((device) => sender.send(device, payload, options, noAnswer)),
    );
    if (results.includes('taken')) isSent = true;
    for (const [index, device] of waiting.entries()) {
      if (results[index] === 'gone') await stopGone(devices, device);
    }
    return waiting.filter((_device, index) => results[index] === 'not-taken');
  }

  /** What holds after the wait. Undefined when nothing is to be told any more or a read failed. */
  async function readForNextTry(left: PushDevice[]) {
    try {
      const current = await readAgain();
      if (current === undefined) return undefined;
      // The owner may have hidden the words or turned a device off during the wait.
      const settings = await devices.settings();
      const endpoints = left.map(({ endpoint }) => endpoint);
      const nowOn = await devices.listOn();
      const stillOn = nowOn.filter(({ endpoint }) => endpoints.includes(endpoint));
      return { current, settings, stillOn };
    } catch (error) {
      // Not thrown, since another device may have been told, which the result has to say.
      console.error(`A notification was not tried again (${errorKind(error)})`);
      return undefined;
    }
  }

  let left = await sendOnce(told, devicesOn, { hideWords });
  for (const milliseconds of TRY_AGAIN_MILLISECONDS) {
    if (left.length === 0 || noMoreTries.aborted) break;
    await waitUnlessEnded(milliseconds, noMoreTries);
    if (noMoreTries.aborted) break;
    const next = await readForNextTry(left);
    if (next === undefined || noMoreTries.aborted) break;
    left = await sendOnce(next.current, next.stillOn, next.settings);
  }
  return isSent;
}

async function stopGone(
  devices: Pick<PushDevices, 'stop'>,
  { endpoint }: PushDevice,
): Promise<void> {
  try {
    await devices.stop(endpoint);
  } catch (error) {
    // The others still get theirs, and this one is found gone again by the next notification.
    console.error(`A device that is gone could not be stopped (${errorKind(error)})`);
  }
}

function waitUnlessEnded(milliseconds: number, signal: AbortSignal): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, milliseconds);
  const end = () => {
    clearTimeout(timer);
    resolve();
  };
  signal.addEventListener('abort', end, { once: true });
  return promise;
}
