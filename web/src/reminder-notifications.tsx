import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AlertMark } from './alert-mark.tsx';
import { ignoreHeldEnter } from './chat-list-rows.tsx';
import { isInSight } from './memory-pin.tsx';
import type { StatusLineWords } from './one-memory.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import type { DeviceState } from './push-device.ts';
import type { Push, PushPress } from './push-device-state.ts';
import { QuietHoursSetting, quietSentence } from './quiet-hours.tsx';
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
  isLoginEnded: boolean; // the page tells it over the list, which moves this part down
  /** While the quiet hours are open, a new login would drop what was typed. */
  noteForm(isOpen: boolean): void;
};

/** Whether reminders reach this device, and what the owner can change about it. */
export function ReminderNotifications(props: ReminderNotificationsProps) {
  const { push, refusePressTooSoon, isLoginEnded, noteForm, say, takeBack } = props;
  const { device, settings, waitsFor } = push;
  const hintId = useId();
  const partRef = useRef<HTMLDivElement>(null);
  const quietRef = useRef<HTMLDivElement>(null);
  // When the fields of the quiet hours came or went, which moves what stands under them.
  const quietMovedAtRef = useRef(Number.NEGATIVE_INFINITY);
  const isStill = useTakesLong(waitsFor !== undefined);
  const [problem, setProblem] = useState<Problem>();
  const [wishedHidden, setWishedHidden] = useState(false);
  // The control of the last press here, until its focus has been looked after.
  const pressedRef = useRef<{ of: PushPress; control: HTMLElement; showedRing: boolean }>(
    undefined,
  );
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
  const quietHours = settings?.quietHours;
  const isQuietOn = Boolean(quietHours);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change can take a button away
  useLayoutEffect(() => {
    const pressed = pressedRef.current;
    if (!pressed || pressed.control.isConnected) return;
    pressedRef.current = undefined;
    if (document.activeElement !== document.body) return;
    // Turn off of the quiet hours leads to what took its place. The others lead to a button of
    // the device or of the other devices.
    const button =
      pressed.of === 'quiet-hours'
        ? quietRef.current?.querySelector('button')
        : partRef.current?.querySelector<HTMLButtonElement>(
            ':scope > div:not(.quiet-hours) > button',
          );
    const target = button ?? partRef.current?.closest<HTMLElement>('.memories-page');
    target?.focus({ preventScroll: true, focusVisible: pressed.showedRing });
    // A ring out of sight would hide what the next key presses.
    if (pressed.showedRing && target instanceof HTMLButtonElement) bringIntoView(target);
  }, [device, hasOthers, isQuietOn]);

  const problemRef = useRef<HTMLParagraphElement>(null);
  // Whether the answer, or before it the pressed control, was in sight as the owner left the page.
  // What comes in over the list moves it without a scroll, and the owner has not gone from it then.
  const wasInSightRef = useRef(false);
  const isDrawn = device !== undefined;
  useEffect(() => {
    const region = isDrawn ? partRef.current?.closest('.memories-page') : undefined;
    if (!region) return;
    const follow = () => {
      const followed = problemRef.current ?? pressedRef.current?.control;
      if (followed?.isConnected) wasInSightRef.current = isInSight(followed, region);
    };
    region.addEventListener('scroll', follow);
    return () => region.removeEventListener('scroll', follow);
  }, [isDrawn]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each of these can take it out of view
  useLayoutEffect(() => {
    if (wasInSightRef.current) bringIntoView(problemRef.current);
  }, [problem, isLoginEnded]);

  const noteQuietForm = useCallback(
    (isOpen: boolean) => {
      quietMovedAtRef.current = performance.now();
      // What a Turn off came to is over once the owner goes on to change the hours.
      if (isOpen) setProblem((before) => (before?.of === 'quiet-hours' ? undefined : before));
      noteForm(isOpen);
    },
    [noteForm],
  );

  if (device === undefined) return null;

  // The count can be from before this device was sent to the server again.
  const devicesOn = settings?.devicesOn ?? 0;
  const devicesOnWithThis = isOn ? Math.max(devicesOn, 1) : devicesOn;

  const standing = {
    device,
    others: settings?.devicesOn,
    'hide-words': settings?.hideWords,
    // The same hours come as a new object with each read.
    'quiet-hours': JSON.stringify(quietHours),
  };

  async function press(
    of: PushPress,
    control: HTMLElement,
    send: () => ReturnType<Push['turnOn']>,
    wordsOf: (device?: DeviceState) => string,
  ) {
    if (waitsFor !== undefined || refusePressTooSoon()) return;
    if (isPressTooSoonAfter(quietMovedAtRef.current)) {
      // Steady presses at one place are all meant for what stood there before.
      quietMovedAtRef.current = performance.now();
      return;
    }
    pressedRef.current = { of, control, showedRing: control.matches(':focus-visible') };
    const region = partRef.current?.closest('.memories-page');
    wasInSightRef.current = region ? isInSight(control, region) : false;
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
              Hide the words in notifications
            </label>
            <p id={hintId} className="all-memories-muted">
              A locked phone can show the words. With this on, a notification only says when a
              reminder was due, or that a loop needs you. This holds for all your devices.
            </p>
            {problemOf('hide-words')}
          </div>
        )}
        {settings && quietHours !== undefined && (
          <QuietHoursSetting
            partRef={quietRef}
            push={push}
            quietHours={quietHours}
            devicesOn={devicesOnWithThis}
            isHeld={waitsFor !== undefined}
            isStill={isStill}
            noteForm={noteQuietForm}
            say={say}
            takeBack={takeBack}
            problem={problemOf('quiet-hours')}
            turnOff={
              <PressButton
                word="Turn off"
                // The device has a Turn off of its own in this part.
                name="Turn off, quiet hours"
                isHeld={waitsFor !== undefined}
                isStill={isStill}
                isWaiting={waitsFor === 'quiet-hours'}
                onPress={(control) =>
                  press('quiet-hours', control, push.turnOffQuietHours, () =>
                    quietSentence(null, devicesOnWithThis),
                  )
                }
              />
            }
          />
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
  name?: string; // where the word alone does not tell what is pressed
  isFilled?: boolean;
  isHeld: boolean; // while any press of this part waits
  isStill: boolean; // once that takes long, and is seen
  isWaiting: boolean;
  onPress(control: HTMLElement): void;
};

function PressButton(props: PressButtonProps) {
  const { word, name, isFilled = false, isHeld, isStill, isWaiting, onPress } = props;
  return (
    <button
      type="button"
      className={`reminder-row-act ${isFilled ? 'reminder-row-done' : 'quiet-button'}`}
      aria-disabled={isHeld}
      aria-label={isStill && isWaiting ? undefined : name}
      data-busy={isStill || undefined}
      data-word={word}
      onClick={({ currentTarget }) => onPress(currentTarget)}
      onKeyDown={ignoreHeldEnter}
    >
      <span>{isStill && isWaiting ? 'Saving' : word}</span>
    </button>
  );
}
