import { type MouseEvent, type ReactNode, type Ref, useId } from 'react';
import type { StatusLineWords } from './one-memory.tsx';
import type { QuietHours } from './push-api.ts';
import type { Push } from './push-device-state.ts';
import { SettingInPlace } from './setting-in-place.tsx';
import './quiet-hours.css';

const NAME = 'Quiet hours';
// What the fields of Set quiet hours begin with, the span that quiet hours have at first.
const AT_FIRST: QuietHours = { from: '22:00', to: '07:00' };

/** How the quiet hours stand. With no device on, nothing rings in them or out of them. */
export function quietSentence(quietHours: QuietHours | null, devicesOn: number): string {
  if (devicesOn === 0) {
    if (!quietHours) return 'No quiet hours.';
    return `Quiet from ${quietHours.from} to ${quietHours.to}, once a device gets notifications.`;
  }
  if (!quietHours) return 'No quiet hours. Loops can notify you at any time.';
  return `Quiet from ${quietHours.from} to ${quietHours.to}. Loops run, but tell you nothing until then. Reminders still come.`;
}

type QuietHoursSettingProps = StatusLineWords & {
  partRef: Ref<HTMLDivElement>;
  push: Push;
  quietHours: QuietHours | null; // null when they are off
  devicesOn: number;
  isHeld: boolean; // while a press of the part waits
  isStill: boolean; // once that takes long, and is seen
  turnOff: ReactNode; // the button beside Change, while they are on
  problem: ReactNode; // of the last press on Turn off
  noteForm(isOpen: boolean): void;
};

/** In which hours of each day loops tell nothing, and the way to change it. */
export function QuietHoursSetting(props: QuietHoursSettingProps) {
  const { partRef, push, quietHours, isHeld, isStill, say, takeBack, noteForm } = props;
  function holdWhileWaiting(event: MouseEvent) {
    // The buttons of the open setting stay: a save waits its turn by itself, and Cancel needs none.
    if (!isHeld || !(event.target as Element).closest('.setting-in-place-buttons')) return;
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <div
      ref={partRef}
      className="quiet-hours"
      data-still={isStill || undefined}
      onClickCapture={holdWhileWaiting}
    >
      <SettingInPlace
        name={NAME}
        sentence={quietSentence(quietHours, props.devicesOn)}
        openWord={quietHours ? 'Change' : 'Set quiet hours'}
        beside={quietHours && props.turnOff}
        fields={(isSaving) => <Times first={quietHours ?? AT_FIRST} isSaving={isSaving} />}
        save={(values) =>
          push.saveQuietHours({ from: String(values.get('from')), to: String(values.get('to')) })
        }
        lastRead={quietHours}
        readAgain={push.readSettings}
        showsSaved={(values) =>
          values.get('from') === quietHours?.from && values.get('to') === quietHours?.to
        }
        onLoginEnded={push.loginEnded}
        noteForm={noteForm}
        say={say}
        takeBack={takeBack}
      />
      {props.problem}
    </div>
  );
}

/** Keep what they began with when the hours are read anew meanwhile. */
function Times({ first, isSaving }: { first: QuietHours; isSaving: boolean }) {
  const id = useId();
  const zoneId = `${id}-zone`;
  return (
    <div>
      <div className="reminder-form-when">
        {(['from', 'to'] as const).map((name) => (
          <div key={name}>
            <label className="reminder-form-label" htmlFor={`${id}-${name}`}>
              {name === 'from' ? 'From' : 'To'}
            </label>
            <input
              id={`${id}-${name}`}
              className="reminder-form-field"
              type="time"
              name={name}
              required
              defaultValue={first[name]}
              readOnly={isSaving}
              aria-describedby={zoneId}
            />
          </div>
        ))}
      </div>
      <p id={zoneId} className="reminder-form-hint">
        Times are Kolkata time.
      </p>
    </div>
  );
}
