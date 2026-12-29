import { useCallback, useEffect, useState } from 'react';
import { formattedDate } from './formatted-date.ts';
import { useReadAtEachLook } from './loaded-chats.ts';
import type { Api, LastBackup } from './types.ts';
import { answerOrLost } from './use-chat-deletion.ts';

const DAY = { day: 'numeric', month: 'long', year: 'numeric' } as const;

/** The sentence to show while the nightly backup is late. Read at the start and at each look. */
export function useLateBackup(api: Pick<Api, 'readLastBackup'>): string | undefined {
  const [lastBackup, setLastBackup] = useState<LastBackup>();

  const read = useCallback(async () => {
    const answer = await answerOrLost(api.readLastBackup());
    // The chat list is read at the same moments and tells why nothing can be read.
    if (answer.ok) setLastBackup(answer.value);
  }, [api]);
  useEffect(() => void read(), [read]);
  useReadAtEachLook(read);

  if (!lastBackup?.isLate) return undefined;
  if (lastBackup.lastGoodAt === null) return 'No backup of your chats is known.';
  const day = formattedDate(new Date(lastBackup.lastGoodAt), DAY);
  return `The nightly backup fails. The last good one is from ${day}.`;
}
