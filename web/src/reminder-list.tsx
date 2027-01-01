import { Fragment, useLayoutEffect, useRef } from 'react';
import { ReminderRow } from './reminder-row.tsx';
import type { ReminderAct } from './reminder-row-acts.ts';
import type { RowPresses } from './reminder-row-presses.ts';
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

type ReminderListProps = {
  reminders: Reminder[];
  openId: string | undefined; // the one open row beside those that are due
  markedId: string | undefined;
  laidAsideIds: string[]; // whose form waits unseen
  presses: RowPresses;
  onToggle(id: string): void;
  onPress(reminder: Reminder, act: ReminderAct): void;
  onEdit(reminder: Reminder): void;
};

/** Each part with the reminders in the order that they are given in. */
export function ReminderList(props: ReminderListProps) {
  const { reminders, openId, markedId, laidAsideIds, presses } = props;
  const parts = PARTS.map(({ heading, states }) => ({
    heading,
    rows: reminders.filter(({ state }) => states.includes(state)),
  }));
  const ids = parts.flatMap(({ rows }) => rows.map(({ id }) => id));
  const focusHandlers = useFocusInPlace(ids, markedId);
  return parts.map(({ heading, rows }) => {
    if (rows.length === 0) return null;
    return (
      <Fragment key={heading}>
        <h2 className="memory-list-heading">{heading}</h2>
        <ul className="memory-list-rows" {...focusHandlers}>
          {rows.map((reminder) => (
            <ReminderRow
              key={reminder.id}
              reminder={reminder}
              isOpen={reminder.id === openId}
              isMarked={reminder.id === markedId}
              isEditLaidAside={laidAsideIds.includes(reminder.id)}
              press={presses[reminder.id]}
              onToggle={() => props.onToggle(reminder.id)}
              onPress={(act) => props.onPress(reminder, act)}
              onEdit={() => props.onEdit(reminder)}
            />
          ))}
        </ul>
      </Fragment>
    );
  });
}

export function rowOf(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-reminder-id="${id}"]`);
}

/**
 * A row that goes to another part takes the focus with it. The row that then stands in its place gets
 * it: the next one, or else the one before. Where only a button of a row goes, the focus stays in the
 * row. `ids` are the rows from top to bottom. No press has gone yet while a row is marked, so where a
 * read moves that one, the focus goes with it.
 */
function useFocusInPlace(ids: string[], markedId: string | undefined) {
  const drawnIdsRef = useRef(ids);
  const focusedRef = useRef<{ row: HTMLElement; id: string; showedRing: boolean }>(undefined);

  useLayoutEffect(() => {
    const before = drawnIdsRef.current;
    drawnIdsRef.current = ids;
    const focused = focusedRef.current;
    // A removed control leaves the focus on the body.
    if (!focused || document.activeElement !== document.body) return;
    focusedRef.current = undefined;
    if (focused.id === markedId && !focused.row.isConnected && ids.includes(markedId)) {
      rowOf(markedId)?.focus({ preventScroll: true, focusVisible: focused.showedRing });
      return;
    }
    const place = before.indexOf(focused.id);
    const nearest = [...before.slice(place + 1), ...before.slice(0, place).reverse(), focused.id];
    // React keeps the element of a row only within its part.
    const successor = focused.row.isConnected ? focused.id : nearest.find((id) => ids.includes(id));
    if (successor === undefined) return;
    const button = rowOf(successor)?.querySelector('button');
    button?.focus({ focusVisible: focused.showedRing });
  });

  function noteFocus({ target }: { target: Element }) {
    const row = target.closest<HTMLElement>('[data-reminder-id]');
    const id = row?.dataset.reminderId;
    if (!row || id === undefined) return;
    focusedRef.current = { row, id, showedRing: target.matches(':focus-visible') };
  }

  // React calls it for no control that it removes, so here the owner has left the control. One in a
  // window that loses the focus stays the active one.
  function forgetFocus({ target }: { target: Element }) {
    if (document.activeElement !== target) focusedRef.current = undefined;
  }

  return { onFocus: noteFocus, onBlur: forgetFocus };
}
