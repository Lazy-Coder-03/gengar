import { AlertMark } from './alert-mark.tsx';
import { ignoreHeldEnter } from './chat-list-rows.tsx';
import type { Push } from './push-device-state.ts';
import { bringIntoView } from './use-counted-press.ts';

const NO_DEVICE = 'No device gets notifications.';
const OFF_UNASKED = 'Notifications were turned off on this device.';

type PageState = {
  hasRows: boolean; // in its list
  isAnswered: boolean; // by the first read, also where that failed
};

/** What the owner must know of the notifications before the list, if anything. */
export function lineOfNotifications(push: Push | undefined, { hasRows, isAnswered }: PageState) {
  // Of a device that is on, the count can be from before that.
  if (push?.settings?.devicesOn === 0 && push.device !== 'on' && hasRows) return 'no-device';
  return push?.isOffUnasked && isAnswered ? 'off-unasked' : undefined;
}

type RemindersPageLineProps = {
  line: NonNullable<ReturnType<typeof lineOfNotifications>>;
  onlyHere: string; // what it means for this list that no device is on
  onTurnOn(): void;
  onLeaveOff(): void;
};

/** Over both lists. No alert: it comes of no press. */
export function RemindersPageLine(props: RemindersPageLineProps) {
  const { line, onlyHere, onTurnOn, onLeaveOff } = props;
  return (
    <div className="reminders-page-line">
      <p className="chat-list-failure-line">
        <AlertMark />
        <span>{line === 'no-device' ? `${NO_DEVICE} ${onlyHere}` : OFF_UNASKED}</span>
      </p>
      <div className="reminders-page-line-buttons">
        {/* It has the build of the export of the memories. */}
        <button
          type="button"
          className="all-memories-export"
          onClick={onTurnOn}
          onKeyDown={ignoreHeldEnter}
        >
          Turn on notifications
        </button>
        {line === 'off-unasked' && (
          <button
            type="button"
            className="quiet-button"
            onClick={onLeaveOff}
            onKeyDown={ignoreHeldEnter}
          >
            Leave off
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Asks the browser nothing, which only the button there does. The ring shows after a tap too: where
 * the whole page is in sight, nothing else would show that the press did something.
 */
export function goToNotifications(region: HTMLElement | null) {
  const part = region?.querySelector<HTMLElement>('.reminder-notifications');
  part?.previousElementSibling?.scrollIntoView({ block: 'start' });
  // What is about this device comes first there. Without a button its sentence says what to do.
  const own = part?.firstElementChild;
  const target = own?.querySelector('button') ?? own?.querySelector('p') ?? region;
  target?.focus({ preventScroll: true, focusVisible: true });
  if (target !== region) bringIntoView(target);
}
