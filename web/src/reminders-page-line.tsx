import { AlertMark } from './alert-mark.tsx';
import { ignoreHeldEnter } from './chat-list-rows.tsx';

type RemindersPageLineProps = {
  sentence: string;
  onTurnOn(): void;
  onLeaveOff?: () => void;
};

/** What the owner must know of the notifications before the list. No alert: it comes of no press. */
export function RemindersPageLine({ sentence, onTurnOn, onLeaveOff }: RemindersPageLineProps) {
  return (
    <div className="reminders-page-line">
      <p className="chat-list-failure-line">
        <AlertMark />
        <span>{sentence}</span>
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
        {onLeaveOff && (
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
