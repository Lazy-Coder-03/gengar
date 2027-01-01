import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { LedgeNotice } from './ledge.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import type { Reminder } from './reminders-types.ts';
import type { RemindersRead } from './use-reminders.ts';
import { useSteady } from './use-steady.ts';

/** What the message box says while due reminders have reached no device. */
export function failedRemindersNotice(count: number, onShow: () => void): LedgeNotice | undefined {
  if (count === 0) return undefined;
  const reminders = count === 1 ? 'A reminder is' : `${count} reminders are`;
  const action = { label: 'Show reminders', onPress: onShow };
  return { text: `${reminders} due and did not reach you.`, stays: true, action };
}

/** One that is done or snoozed is told no more, and a read that failed tells of none. */
export function failedRemindersCount({ list, problem }: RemindersRead): number {
  if (problem || !list) return 0;
  return list.reminders.filter(hasReachedNoDevice).length;
}

function hasReachedNoDevice({ state, sendResult }: Reminder): boolean {
  return state === 'due' && (sendResult === 'no_device' || sendResult === 'not_delivered');
}

type InItsWay = {
  isHeldBack: boolean; // another notice comes first
  isCovered: boolean; // something lies over the message box, where nothing new is told
};

export function useFailedRemindersNotice(
  read: RemindersRead,
  { isHeldBack, isCovered }: InItsWay,
  onShow: () => void,
): LedgeNotice | undefined {
  const [shownCount, setShownCount] = useState(0);
  const failed = isHeldBack ? 0 : failedRemindersCount(read);
  const count = isCovered ? Math.min(failed, shownCount) : failed;
  if (count !== shownCount) setShownCount(count);
  const cameAt = useRef(Number.NEGATIVE_INFINITY);
  const { show } = useSteady({
    show() {
      // Its button can stand where Undo or Try again of another notice was.
      if (!isPressTooSoonAfter(cameAt.current)) onShow();
    },
  });
  // One object until its words change, because the message box tells notices apart by identity.
  const notice = useMemo(() => failedRemindersNotice(count, show), [count, show]);
  useLayoutEffect(() => {
    if (notice) cameAt.current = performance.now();
  }, [notice]);
  return notice;
}
