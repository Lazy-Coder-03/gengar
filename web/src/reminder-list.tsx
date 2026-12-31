import { Fragment } from 'react';
import { MemoryText } from './memory-text.tsx';
import type { Reminder } from './reminders-types.ts';
// The headings and the rows have the build of the memory list.
import './memory-list.css';
import './reminder-list.css';

const PARTS: { heading: string; states: Reminder['state'][] }[] = [
  { heading: 'Due', states: ['due'] },
  { heading: 'Coming up', states: ['snoozed', 'coming'] },
  { heading: 'Paused', states: ['paused'] },
  { heading: 'Done or deleted in the last 7 days', states: ['done', 'deleted'] },
];

/** Each part with the reminders in the order that they are given in. */
export function ReminderList({ reminders }: { reminders: Reminder[] }) {
  return PARTS.map(({ heading, states }) => {
    const rows = reminders.filter(({ state }) => states.includes(state));
    if (rows.length === 0) return null;
    return (
      <Fragment key={heading}>
        <h2 className="memory-list-heading">{heading}</h2>
        <ul className="memory-list-rows">
          {rows.map((reminder) => (
            <Row key={reminder.id} reminder={reminder} />
          ))}
        </ul>
      </Fragment>
    );
  });
}

function Row({ reminder }: { reminder: Reminder }) {
  // One that comes once has no repeat.
  const lines = linesUnderWords(reminder).filter((line) => line !== null);
  return (
    <li className="reminder-list-row">
      <MemoryText text={reminder.words} />
      {lines.map((line) => (
        <p key={line} className="reminder-list-line">
          {withWholeDays(line)}
        </p>
      ))}
    </li>
  );
}

function linesUnderWords(reminder: Reminder): (string | null)[] {
  const { state, dueWords, nextWords, repeatWords, snoozedUntilWords, goneOnWords } = reminder;
  switch (state) {
    case 'due':
      return [dueWords];
    case 'snoozed':
      return [`Snoozed until ${snoozedUntilWords}`];
    case 'coming':
      return [nextWords, repeatWords];
    case 'paused':
      return [repeatWords];
    case 'done':
      return ['Done', `Gone on ${goneOnWords}`];
    case 'deleted':
      return ['Deleted', `Gone on ${goneOnWords}`];
  }
}

/** No line ends between the number of a day and its month. */
function withWholeDays(line: string): string {
  return line.replace(/(\d) (?=[A-Z])/g, '$1\u00a0');
}
