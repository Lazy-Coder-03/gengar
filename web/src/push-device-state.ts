import { useCallback, useEffect, useRef, useState } from 'react';
import type { RemindersPlace } from './chat-address.ts';
import { useReadAtEachLook } from './loaded-chats.ts';
import type { PushApi, PushSettings, QuietHours } from './push-api.ts';
import {
  type DeviceState,
  deviceState,
  keepPushDevice,
  notSavedFor,
  turnOffPush,
  turnOffPushOfAll,
  turnOffPushOfOthers,
  turnOnPush,
} from './push-device.ts';
import { useDeviceMark } from './push-device-mark.ts';
import { isSurelyNotSaved } from './reminder-row-presses.ts';
import type { Answer } from './types.ts';

type PushKnown = {
  device?: DeviceState; // until the browser has said it
  settings?: PushSettings; // stay when a later read fails
};

const TURN_OFF_NOT_KNOWN = 'Whether it was saved is not known. Press Turn off again.';

export type PushPress = 'device' | 'others' | 'hide-words' | 'quiet-hours';

/** What came of a press. */
type Outcome = { device?: DeviceState; problem?: string };

export type Push = PushKnown & {
  waitsFor?: PushPress; // stays over a visit to another page
  /** It was turned on here, and is not on, without a press here that asked for that. */
  isOffUnasked: boolean;
  /** It was turned on here, and neither a press here nor the server said since that it is off. */
  canBeCounted: boolean;
  leaveOff(): void;
  // None for a press that did not count, as another waited.
  turnOn(): Promise<Outcome | undefined>;
  turnOff(): Promise<Outcome | undefined>;
  turnOffOthers(): Promise<Outcome | undefined>;
  setHideWords(hideWords: boolean): Promise<Outcome | undefined>;
  turnOffQuietHours(): Promise<Outcome | undefined>;
  /** For the form of the quiet hours, which shows itself what came of it. */
  saveQuietHours(quietHours: QuietHours): Promise<Answer<undefined>>;
  readSettings(): Promise<void>;
  /** A request about the notifications was refused for the login. */
  loginEnded(): void;
};

/**
 * How notifications stand on this device and at the server. The app sends its device again as it
 * starts and at each look. The settings are read at the start, so that the page of the reminders has
 * them in its first frame, and then only for that page, at `place`.
 */
export function usePush(
  api: PushApi,
  place: RemindersPlace | undefined,
  onLoginEnded: () => void,
): Push {
  const [known, setKnown] = useState<PushKnown>({});
  const [waitsFor, setWaitsFor] = useState<PushPress>();
  const { mark, keepMark, isDropped, keepDropped } = useDeviceMark();
  const isPressWaiting = useRef(false); // at once, where the state above is drawn later
  const isLookWaiting = useRef(false);
  const isStarted = useRef(false);
  // A look can end a subscription that a press has just made, so they go one after the other.
  const lastInTurn = useRef<Promise<unknown>>(Promise.resolve());
  const isPageShown = useRef(false);
  const loginEndedRef = useRef(onLoginEnded);
  useEffect(() => {
    isPageShown.current = place !== undefined;
    loginEndedRef.current = onLoginEnded;
  });

  const inTurn = useCallback(<Value>(work: () => Promise<Value>): Promise<Value> => {
    // The tabs have one subscription between them. Without locks a browser has no push either.
    const inLock = () =>
      'locks' in navigator ? navigator.locks.request('gengar.push-device', work) : work();
    const done = lastInTurn.current.then(inLock);
    lastInTurn.current = done;
    return done;
  }, []);

  const learn = useCallback((news: PushKnown) => {
    setKnown((before) => ({ ...before, ...news }));
  }, []);

  const look = useCallback(() => {
    // One that has not begun yet sees all that this one would.
    if (isLookWaiting.current) return;
    isLookWaiting.current = true;
    void inTurn(async () => {
      isLookWaiting.current = false;
      let atStart: Answer<PushSettings> | undefined;
      if (!isStarted.current) {
        isStarted.current = true;
        atStart = await api.readPush();
        if (atStart.ok) learn({ settings: atStart.value });
      }
      const device = await keepPushDevice(api, atStart, () => keepDropped(true));
      if (!isPageShown.current) {
        learn({ device });
        return;
      }
      const answer = await api.readPush();
      // Together, since the count of the others depends on both.
      learn(answer.ok ? { device, settings: answer.value } : { device });
      if (!answer.ok && answer.failure.kind === 'login-ended') loginEndedRef.current();
    });
  }, [api, inTurn, learn, keepDropped]);

  useEffect(() => {
    // The browser answers at once, and the server maybe never.
    void deviceState().then((device) => learn({ device }));
    look();
  }, [look, learn]);
  useReadAtEachLook(look);
  useEffect(() => {
    if (place) look();
  }, [place, look]);

  /** `news` is what holds when `work` gives neither a problem nor another state of the device. */
  async function press(
    name: PushPress,
    work: () => Promise<Outcome>,
    news: (before: PushKnown) => PushKnown,
  ): Promise<Outcome | undefined> {
    if (isPressWaiting.current) return undefined;
    isPressWaiting.current = true;
    setWaitsFor(name);
    const { device, problem } = await inTurn(work);
    isPressWaiting.current = false;
    setWaitsFor(undefined);
    if (device) setKnown((before) => withDevice(before, device));
    else if (problem === undefined) setKnown(news);
    // Finds out the rest, such as how many devices are on or that the login has ended.
    look();
    return { device, problem };
  }

  function pressDevice(wished: 'on' | 'off', work: () => Promise<string | undefined>) {
    return press(
      'device',
      async () => {
        const problem = await work();
        if (problem !== undefined) return { problem };
        keepMark(wished === 'on' ? 'yes' : undefined);
        return { device: wished };
      },
      (before) => before,
    );
  }

  return {
    ...known,
    waitsFor,
    isOffUnasked: mark === 'yes' && known.device !== undefined && known.device !== 'on',
    canBeCounted: mark !== undefined && !isDropped,
    leaveOff: () => keepMark('left-off'),
    async turnOn() {
      // Within the press, since some browsers ask only there. The owner can leave it unanswered, so
      // until then nothing waits.
      if ((await Notification.requestPermission()) === 'granted') {
        return pressDevice('on', () => turnOnPush(api, () => keepDropped(false)));
      }
      const device = await deviceState();
      learn({ device });
      // One that still reads tells what it saw before the owner answered.
      look();
      return { device };
    },
    turnOff: () => pressDevice('off', () => turnOffPush(api)),
    turnOffOthers: () =>
      known.device === 'on'
        ? press(
            'others',
            async () => {
              const outcome = await turnOffPushOfOthers(api);
              if ('device' in outcome) keepDropped(true);
              return outcome;
            },
            (before) => withSettings(before, { devicesOn: 1 }),
          )
        : press(
            'others',
            () => turnOffPushOfAll(api),
            (before) => withSettings(before, { devicesOn: 0 }),
          ),
    setHideWords: (hideWords) =>
      press(
        'hide-words',
        async () => {
          const answer = await api.setHideWords(hideWords);
          return answer.ok ? {} : { problem: notSavedFor(answer.failure) };
        },
        (before) => withSettings(before, { hideWords }),
      ),
    turnOffQuietHours: () =>
      press(
        'quiet-hours',
        async () => {
          const answer = await api.setQuietHours(null);
          if (answer.ok) return {};
          const { failure } = answer;
          return {
            problem: isSurelyNotSaved(failure) ? notSavedFor(failure) : TURN_OFF_NOT_KNOWN,
          };
        },
        (before) => withSettings(before, { quietHours: null }),
      ),
    saveQuietHours: (quietHours) =>
      // After a look that is under way, which would bring back what stood before.
      inTurn(async () => {
        const answer = await api.setQuietHours(quietHours);
        // Also where the read that follows fails.
        if (answer.ok) setKnown((before) => withSettings(before, { quietHours }));
        return answer;
      }),
    readSettings: () =>
      inTurn(async () => {
        const answer = await api.readPush();
        if (answer.ok) learn({ settings: answer.value });
        else if (answer.failure.kind === 'login-ended') loginEndedRef.current();
      }),
    loginEnded: () => loginEndedRef.current(),
  };
}

/** What holds after a press, until the next read. */
function withSettings(known: PushKnown, changes: Partial<PushSettings>): PushKnown {
  return { ...known, settings: known.settings && { ...known.settings, ...changes } };
}

/** The count of the devices has this one too. */
function withDevice(known: PushKnown, device: DeviceState): PushKnown {
  const devicesOn = (known.settings?.devicesOn ?? 0) + (device === 'on' ? 1 : -1);
  return { ...withSettings(known, { devicesOn: Math.max(devicesOn, 0) }), device };
}
