import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { AlertMark } from './alert-mark.tsx';
import { ignoreHeldEnter } from './chat-list-rows.tsx';
import { isInSight } from './memory-pin.tsx';
import type { StatusLineWords } from './one-memory.tsx';
import type { DeviceState } from './push-device.ts';
import type { Push, PushPress } from './push-device-state.ts';
import { useTakesLong } from './remembered-line.tsx';
import { bringIntoView } from './use-counted-press.ts';
// The buttons have the build of those of an open row, and the choice that of the export sheet's.
import './reminder-row.css';
import './export-sheet.css';
import './reminder-notifications.css';

const SENTENCES: Record<DeviceState, string> = {
  on: 'This device gets notifications.',
  off: 'This device gets no notifications.',
  blocked:
    "Notifications from Gengar are blocked here: allow them in the browser's settings for this site, or in the phone's settings for the app, then come back.",
  'not-supported': 'This browser cannot get notifications.',
  'not-on-home-screen':
    'On an iPhone or iPad, notifications work only when Gengar is opened from the home screen.',
};
const OTHERS_OFF = 'Notifications are on for this device alone.';
const ALL_OFF = 'No device gets notifications.';

/** Told while what the press was about stands as it did: a lost answer can have been a yes. */
type Problem = { of: PushPress; sentence: string; stood: unknown };

type ReminderNotificationsProps = StatusLineWords & {
  push: Push;
  refusePressTooSoon(): boolean;
};

/** Whether reminders reach this device, and what the owner can change about it. */
export function ReminderNotifications(props: ReminderNotificationsProps) {
  const { push, refusePressTooSoon, say, takeBack } = props;
  const { device, settings, waitsFor } = push;
  const hintId = useId();
  const partRef = useRef<HTMLDivElement>(null);
  const isStill = useTakesLong(waitsFor !== undefined);
  const [problem, setProblem] = useState<Problem>();
  const [wishedHidden, setWishedHidden] = useState(false);
  // The control of the last press here, until its focus has been looked after.
  const pressedRef = useRef<{ control: HTMLElement; showedRing: boolean }>(undefined);
  const isLeftRef = useRef(false);
  const saidRef = useRef('');

  useEffect(() => {
    isLeftRef.current = false;
    return () => {
      isLeftRef.current = true;
      takeBack(saidRef.current);
    };
  }, [takeBack]);

  const isOn = device === 'on';
  const othersOn = (settings?.devicesOn ?? 0) - (isOn ? 1 : 0);
  const hasOthers = othersOn > 0;
  const hasButton = device === 'on' || device === 'off';
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change can take a button away
  useLayoutEffect(() => {
    const pressed = pressedRef.current;
    if (!pressed || pressed.control.isConnected) return;
    pressedRef.current = undefined;
    if (document.activeElement !== document.body) return;
    const target =
      partRef.current?.querySelector('button') ??
      partRef.current?.closest<HTMLElement>('.memories-page');
    target?.focus({ preventScroll: true, focusVisible: pressed.showedRing });
    // A ring out of sight would hide what the next key presses.
    if (pressed.showedRing && target instanceof HTMLButtonElement) bringIntoView(target);
  }, [device, hasOthers]);

  const problemRef = useRef<HTMLParagraphElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each problem comes into view once
  useLayoutEffect(() => {
    const control = pressedRef.current?.control;
    const region = partRef.current?.closest('.memories-page');
    // The owner can have scrolled on meanwhile.
    if (control && region && isInSight(control, region)) bringIntoView(problemRef.current);
  }, [problem]);

  if (device === undefined) return null;

  const standing = { device, others: settings?.devicesOn, 'hide-words': settings?.hideWords };

  async function press(
    of: PushPress,
    control: HTMLElement,
    send: () => ReturnType<Push['turnOn']>,
    wordsOf: (device?: DeviceState) => string,
  ) {
    if (waitsFor !== undefined || refusePressTooSoon()) return;
    pressedRef.current = { control, showedRing: control.matches(':focus-visible') };
    setProblem(undefined);
    takeBack(saidRef.current);
    const outcome = await send();
    if (!outcome || isLeftRef.current) return;
    if (outcome.problem !== undefined) {
      setProblem({ of, sentence: outcome.problem, stood: standing[of] });
      return;
    }
    saidRef.current = wordsOf(outcome.device);
    if (saidRef.current !== '') say(saidRef.current);
  }

  function problemOf(press: PushPress): ReactNode {
    if (problem?.of !== press || problem.stood !== standing[press]) return null;
    return (
      <p ref={problemRef} className="chat-list-failure-line reminder-row-failure" role="alert">
        <AlertMark />
        <span>{problem.sentence}</span>
      </p>
    );
  }

  return (
    <>
      <h2 className="memory-list-heading">Notifications</h2>
      <div ref={partRef} className="reminder-row-acts reminder-notifications">
        <div>
          {/* The line over the list gives it the focus where no button can take it. It can always
              have it, so that it keeps it when a button comes. */}
          <p className="reminder-notifications-words" tabIndex={-1}>
            {SENTENCES[device]}
          </p>
          {hasButton && (
            <PressButton
              word={device === 'on' ? 'Turn off' : 'Turn on notifications'}
              isFilled={device === 'off'}
              isHeld={waitsFor !== undefined}
              isStill={isStill}
              isWaiting={waitsFor === 'device'}
              onPress={(control) =>
                press(
                  'device',
                  control,
                  device === 'on' ? push.turnOff : push.turnOn,
                  (now = device) => SENTENCES[now],
                )
              }
            />
          )}
          {problemOf('device')}
        </div>
        {settings && (
          <div>
            <label
              className="export-sheet-choice reminder-notifications-choice"
              data-is-still={isStill}
            >
              <input
                type="checkbox"
                aria-describedby={hintId}
                aria-disabled={waitsFor !== undefined}
                checked={waitsFor === 'hide-words' ? wishedHidden : settings.hideWords}
                onChange={({ target }) => {
                  const isHidden = target.checked;
                  // A screen reader says the new state of the checkbox itself.
                  void press(
                    'hide-words',
                    target,
                    () => {
                      setWishedHidden(isHidden);
                      return push.setHideWords(isHidden);
                    },
                    () => '',
                  );
                }}
              />
              Hide the words of a reminder
            </label>
            <p id={hintId} className="all-memories-muted">
              A locked phone can show the words. With this on, a notification only says when a
              reminder was due. This holds for all your devices.
            </p>
            {problemOf('hide-words')}
          </div>
        )}
        {hasOthers && (
          <div>
            <p className="reminder-notifications-words">
              {isOn
                ? `Notifications are on for ${othersOn + 1} devices.`
                : sentenceOfOthers(othersOn, push.canBeCounted)}
            </p>
            <PressButton
              word="Turn off on the others"
              isHeld={waitsFor !== undefined}
              isStill={isStill}
              isWaiting={waitsFor === 'others'}
              onPress={(control) =>
                press('others', control, push.turnOffOthers, (now) => {
                  if (now) return SENTENCES[now];
                  return isOn ? OTHERS_OFF : ALL_OFF;
                })
              }
            />
            {problemOf('others')}
          </div>
        )}
      </div>
    </>
  );
}

/** For a device that is not on. `canBeThisOne` where the server can still have it from before. */
function sentenceOfOthers(devicesOn: number, canBeThisOne: boolean): string {
  if (canBeThisOne) {
    return devicesOn === 1
      ? 'Notifications are still set for 1 device, which can be this one from before.'
      : `Notifications are still set for ${devicesOn} devices, which can include this one from before.`;
  }
  return `Notifications are on for ${devicesOn} other ${devicesOn === 1 ? 'device' : 'devices'}.`;
}

type PressButtonProps = {
  word: string;
  isFilled?: boolean;
  isHeld: boolean; // while any press of this part waits
  isStill: boolean; // once that takes long, and is seen
  isWaiting: boolean;
  onPress(control: HTMLElement): void;
};

function PressButton(props: PressButtonProps) {
  const { word, isFilled = false, isHeld, isStill, isWaiting, onPress } = props;
  return (
    <button
      type="button"
      className={`reminder-row-act ${isFilled ? 'reminder-row-done' : 'quiet-button'}`}
      aria-disabled={isHeld}
      data-busy={isStill || undefined}
      data-word={word}
      onClick={({ currentTarget }) => onPress(currentTarget)}
      onKeyDown={ignoreHeldEnter}
    >
      <span>{isStill && isWaiting ? 'Saving' : word}</span>
    </button>
  );
}
