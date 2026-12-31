import { useEffect, useRef, useState } from 'react';
import type { RemindersPlace } from './chat-address.ts';
import type { StatusLineWords } from './one-memory.tsx';
import { actsOf, type ReminderAct, sendAct } from './reminder-row-acts.ts';
import type { Reminder, ReminderDone, RemindersApi, RemindersList } from './reminders-types.ts';
import { withCodes } from './shown-characters.ts';
import type { Failure } from './types.ts';

export const NOT_SAVED_BUT_CHANGED = 'Not saved. This reminder was changed meanwhile.';

/** The last press in a row, while it waits for its answer or was not saved. */
export type RowPress = {
  act: ReminderAct;
  // Of its reminder at the press, or in the list that showed the change.
  dueAt: string | null;
  // `lost`: the server can have saved it. `changed`: refused, and not offered any more.
  state: 'saving' | 'lost' | 'refused' | 'changed';
};

/** By the id of the reminder. A press that was saved has none. */
export type RowPresses = Record<string, RowPress>;

export type RemindersReads = {
  readAgain(): Promise<void>;
  /** Afterwards the list has the change, also when the read failed. */
  readAfterChange(changed: Reminder): Promise<void>;
};

type RowPressesProps = StatusLineWords &
  RemindersReads & {
    api: RemindersApi;
    list?: RemindersList;
    place: RemindersPlace; // a new object at each arrival
  };

/** Sends each press once. What came of it is told only while the page is there. */
export function useRowPresses(props: RowPressesProps) {
  const { api, list, place, say, takeBack, readAgain, readAfterChange } = props;
  const [presses, setPresses] = useState<RowPresses>({});
  const [arrivedAt, setArrivedAt] = useState(place);
  let current = presses;
  if (arrivedAt !== place) {
    setArrivedAt(place);
    current = keptOf(presses, ({ state }) => state !== 'changed');
  }
  // While drawing, so that no frame has the words of an older list.
  if (list) current = judgedBy(list, current);
  if (current !== presses) setPresses(current);
  const isLeftRef = useRef(false);
  const saidRef = useRef('');

  useEffect(() => {
    isLeftRef.current = false;
    return () => {
      isLeftRef.current = true;
      takeBack(saidRef.current);
    };
  }, [takeBack]);

  function tell(words: string) {
    saidRef.current = words;
    say(words);
  }

  function note(id: string, press: RowPress | undefined) {
    setPresses(({ [id]: _, ...others }) => (press ? { ...others, [id]: press } : others));
  }

  async function press(reminder: Reminder, act: ReminderAct) {
    const { id, dueAt } = reminder;
    // So that the same words are said anew.
    takeBack(saidRef.current);
    note(id, { act, dueAt, state: 'saving' });
    const answer = await sendAct(api, reminder, act);

    if (answer.ok) {
      // Also for a page that was left: the owner can be back at the reminders by now.
      await readAfterChange(answer.value.reminder);
      if (isLeftRef.current) return;
      note(id, undefined);
      tell(wordsAfter(act, answer.value));
      return;
    }

    // Without a connection a read fails too, and its notice would say no more than the row does.
    if (answer.failure.kind !== 'no-connection') await readAgain();
    if (isLeftRef.current) return;
    note(id, { act, dueAt, state: isSurelyNotSaved(answer.failure) ? 'refused' : 'lost' });
  }

  return { presses: current, press };
}

/** An error of something in front of the server does not tell whether the press was saved. */
function isSurelyNotSaved(failure: Failure): boolean {
  if (failure.kind === 'login-ended') return true;
  return failure.kind === 'refused' && failure.status >= 400 && failure.status < 500;
}

export function keptOf(presses: RowPresses, isKept: (press: RowPress) => boolean): RowPresses {
  return Object.fromEntries(Object.entries(presses).filter(([, press]) => isKept(press)));
}

/** The presses as they stand by this list. The same object when it changes none. */
function judgedBy({ reminders }: RemindersList, presses: RowPresses): RowPresses {
  const judged: RowPresses = {};
  let isSame = true;
  for (const [id, press] of Object.entries(presses)) {
    const now = pressBy(
      reminders.find((one) => one.id === id),
      press,
    );
    if (now) judged[id] = now;
    if (now !== press) isSame = false;
  }
  return isSame ? presses : judged;
}

/** Nothing once there is nothing more to say of the press. */
function pressBy(reminder: Reminder | undefined, press: RowPress): RowPress | undefined {
  const dueAt = reminder?.dueAt ?? null;
  // The newest due time never goes back, so another one is a later one.
  const isSameTime = dueAt === press.dueAt;
  switch (press.state) {
    case 'saving':
      return press;
    case 'changed':
      return isSameTime || dueAt === null ? press : undefined;
    default:
      if (reminder && isSameTime && actsOf(reminder).includes(press.act)) return press;
      return press.state === 'refused' ? { ...press, dueAt, state: 'changed' } : undefined;
  }
}

function wordsAfter(act: ReminderAct, { reminder, wasDoneAlready }: ReminderDone): string {
  if (wasDoneAlready) return 'It was done already.';
  const words = withCodes(reminder.words);
  switch (act) {
    case 'done':
      return `Done: ${words}`;
    case 'pause':
      return `Paused: ${words}`;
    case 'resume':
      return `Resumed: ${words}`;
    case 'delete':
      return `Deleted: ${words}`;
    default:
      return `Snoozed until ${reminder.snoozedUntilWords}`;
  }
}
