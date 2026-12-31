import { useEffect, useRef } from 'react';
import { LoadFailure } from './chat-list-rows.tsx';
import { useDroppedFiles } from './dropped-files.ts';
import { LoginEndedLine } from './login-ended-line.tsx';
import { ReminderList } from './reminder-list.tsx';
import type { RemindersList } from './reminders-types.ts';
import type { RemindersRead } from './use-reminders.ts';
// The page has the build of the memories page.
import './memories-page.css';
import './reminders-page.css';

type RemindersPageProps = RemindersRead & {
  isReloading: boolean; // for a new login
  onRetry(): void;
};

/** What stands under the bar at an address of the reminders. */
export function RemindersPage({ list, problem, isReloading, onRetry }: RemindersPageProps) {
  // Nothing here takes a file, and without this the browser would open a dropped one.
  useDroppedFiles(undefined);
  const regionRef = useRef<HTMLDivElement>(null);
  // While the page loads anew for a login, no failure is told.
  const shownProblem = isReloading ? undefined : problem;

  // A problem that goes takes its button with it, and the focus that this had.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change takes the focus once
  useEffect(() => {
    if (document.activeElement !== document.body) return;
    regionRef.current?.focus({ focusVisible: false });
  }, [shownProblem]);

  return (
    // The focus on what scrolls lets the page keys scroll it.
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for the fields of a form
    <div
      ref={regionRef}
      className="memories-page reminders-page"
      role="group"
      aria-label="Reminders"
      tabIndex={-1}
    >
      <div className="all-memories">
        {shownProblem && (
          <div className="all-memories-notice">
            {shownProblem === 'login-ended' ? (
              <LoginEndedLine />
            ) : (
              <LoadFailure sentence="The reminders did not load." onRetry={onRetry} />
            )}
          </div>
        )}
        {list && <Contents reminders={list.reminders} />}
      </div>
    </div>
  );
}

function Contents({ reminders }: Pick<RemindersList, 'reminders'>) {
  if (reminders.length === 0) return <p className="all-memories-lead">No reminders yet.</p>;
  return (
    <>
      <p className="all-memories-muted">Times are Kolkata time.</p>
      <ReminderList reminders={reminders} />
    </>
  );
}
