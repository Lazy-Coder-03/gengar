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
  number: number; // the press after it has the next one
  act: ReminderAct;
  // Of its reminder at the press, or in the list that showed the change.
  dueAt: string | null;
  // `lost`: the server can have saved it. `changed`: refused, and not offered any more.
  state: 'saving' | 'lost' | 'refused' | 'changed';
};

/** By the id of the reminder. A press that was saved has none. */
export type RowPresses = Record<string, RowPress>;

/** What came of the last press, for whoever looks at the page. */
export type PressResult = {
  act?: string; // before the words, which are then those of the reminder
  words: string;
  isRefused?: boolean; // without an act, a row or the page has the alert for it
};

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

/** Of the last press at an address. The strip stays from the first result there. */
type LastPress = { number: number; hasStrip: boolean; result?: PressResult };

/** Sends each press once. What came of it is told only while the page is there. */
export function useRowPresses(props: RowPressesProps) {
  const { api, list, place, say, takeBack, readAgain, readAfterChange } = props;
  const [presses, setPresses] = useState<RowPresses>({});
  const [last, setLast] = useState<LastPress>();
  const [arrivedAt, setArrivedAt] = useState(place);
  let current = presses;
  if (arrivedAt !== place) {
    setArrivedAt(place);
    setLast(undefined);
    current = keptOf(presses, ({ state }) => state !== 'changed');
  }
  // While drawing, so that no frame has the words of an older list.
  if (list) current = judgedBy(list, current);
  if (current !== presses) setPresses(current);
  for (const [id, { number, state }] of Object.entries(current)) {
    if (state !== 'changed' || presses[id]?.state === 'changed') continue;
    // Its row can be out of sight.
    showInStrip(number, { words: NOT_SAVED_BUT_CHANGED, isRefused: true });
  }
  const pressCountRef = useRef(0);
  const placeRef = useRef(place);
  const isLeftRef = useRef(false);
  const saidRef = useRef('');

  useEffect(() => {
    isLeftRef.current = false;
    return () => {
      isLeftRef.current = true;
      takeBack(saidRef.current);
    };
  }, [takeBack]);

  useEffect(() => {
    placeRef.current = place;
  }, [place]);

  /** Nothing of an earlier press, or of one from another address. */
  function showInStrip(number: number, result: PressResult) {
    setLast((before) => (before?.number === number ? { number, hasStrip: true, result } : before));
  }

  function tell({ act, words }: PressResult) {
    saidRef.current = act ? `${act} ${withCodes(words)}` : words;
    say(saidRef.current);
  }

  /** For a form that was left by Back, unless another press or another address came since. */
  function tellLater(number: number, result: PressResult) {
    if (isLeftRef.current || placeRef.current !== place) return;
    if (pressCountRef.current !== number) return;
    showInStrip(number, result);
    if (!result.isRefused) tell(result);
  }

  function note(id: string, press: RowPress | undefined) {
    setPresses(({ [id]: _, ...others }) => (press ? { ...others, [id]: press } : others));
  }

  /** What an earlier press told goes, and an answer to it that is still to come writes no more. */
  function beginPress(): number {
    takeBack(saidRef.current);
    pressCountRef.current += 1;
    const number = pressCountRef.current;
    setLast((before) => ({ number, hasStrip: before?.hasStrip === true }));
    return number;
  }

  async function press(reminder: Reminder, act: ReminderAct) {
    const { id, dueAt } = reminder;
    const number = beginPress();
    note(id, { number, act, dueAt, state: 'saving' });
    const answer = await sendAct(api, reminder, act);

    if (answer.ok) {
      // Also for a page that was left: the owner can be back at the reminders by now.
      await readAfterChange(answer.value.reminder);
      if (isLeftRef.current) return;
      note(id, undefined);
      const result = resultOf(act, answer.value);
      showInStrip(number, result);
      tell(result);
      return;
    }

    // Without a connection a read fails too, and its notice would say no more than the row does.
    if (answer.failure.kind !== 'no-connection') await readAgain();
    if (isLeftRef.current) return;
    note(id, { number, act, dueAt, state: isSurelyNotSaved(answer.failure) ? 'refused' : 'lost' });
  }

  /** A saved change of the reminder ends what an earlier press had to say. */
  const forgetPress = (id: string) => note(id, undefined);

  return { presses: current, press, last, tell, tellLater, beginPress, forgetPress };
}

/** An error of something in front of the server does not tell whether the press was saved. */
export function isSurelyNotSaved(failure: Failure): boolean {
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

function resultOf(act: ReminderAct, { reminder, wasDoneAlready }: ReminderDone): PressResult {
  if (wasDoneAlready) return { words: 'It was done already.' };
  const { words, snoozedUntilWords } = reminder;
  switch (act) {
    case 'done':
      return { act: 'Done:', words };
    case 'pause':
      return { act: 'Paused:', words };
    case 'resume':
      return { act: 'Resumed:', words };
    case 'delete':
      return { act: 'Deleted:', words };
    default:
      return { words: `Snoozed until ${snoozedUntilWords}` };
  }
}
