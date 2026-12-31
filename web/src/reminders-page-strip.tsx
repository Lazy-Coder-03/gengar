import { AlertMark } from './alert-mark.tsx';
import { MemoryText } from './memory-text.tsx';
import { withWholeDays } from './reminder-row.tsx';
import { NOT_SAVED_BUT_CHANGED, type PressResult } from './reminder-row-presses.ts';
import './reminders-page-strip.css';

/**
 * What the last press did, under the list, since its row can have moved out of sight. A screen reader
 * has heard it from the status line or the alert. Without a result it keeps its room.
 */
export function RemindersPageStrip({ result }: { result?: PressResult }) {
  return (
    <div className="reminders-page-strip">
      <div className="reminders-page-strip-column" data-longest={NOT_SAVED_BUT_CHANGED}>
        {result && <Words {...result} />}
      </div>
    </div>
  );
}

function Words({ act, words, isRefused }: PressResult) {
  if (isRefused) {
    return (
      <p className="reminders-page-strip-words chat-list-failure-line">
        <AlertMark />
        <span>{words}</span>
      </p>
    );
  }
  if (!act) return <p className="reminders-page-strip-words">{withWholeDays(words)}</p>;
  return (
    <p className="reminders-page-strip-words" data-is-cut="true">
      {/* A long word would leave the act alone on the first line, which can be the only one. */}
      <span className="reminders-page-strip-act">{act}&nbsp;</span>
      <MemoryText text={words} />
    </p>
  );
}
