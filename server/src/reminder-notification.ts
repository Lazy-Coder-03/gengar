import { createHash } from 'node:crypto';
import { timeInWords } from './reminder-words.ts';

const SHORTEST_KEEP_SECONDS = 60;
// Push services take no longer one.
const LONGEST_KEEP_SECONDS = 28 * 24 * 60 * 60;
/** The mark by which a browser knows a push that it can show without the page's worker. */
const DECLARATIVE_PUSH = 8030;

/** A reminder whose notification is being sent, as it stands in the database. */
export type DueReminder = {
  id: string;
  words: string;
  timeZone: string;
  dueAt: Date;
  nextDueAt: Date | null;
  pausedAt: Date | null;
  isLate: boolean;
  sendStartedAt: Date;
};

export type ReminderNotification = {
  payload: string;
  /** How long a push service keeps it for a device that is off. */
  ttlSeconds: number;
  /** A push service lets a newer message with the same topic take the place of one it still has. */
  topic: string;
};

export function notificationFor(
  reminder: DueReminder,
  { hideWords }: { hideWords: boolean },
  publicAddress: string,
): ReminderNotification {
  const { id, words, timeZone, dueAt, isLate } = reminder;
  const dueWords = timeInWords(dueAt, timeZone);
  const tag = createHash('sha256').update(id).digest('base64url').slice(0, 32);
  const notification = {
    title: isLate ? `Late, was due ${dueWords}` : `Due ${dueWords}`,
    body: hideWords ? 'Open Gengar to read it.' : words,
    navigate: `${publicAddress}/reminders/${id}`,
    tag,
    data: { reminderId: id, dueAt },
  };
  return {
    payload: JSON.stringify({ web_push: DECLARATIVE_PUSH, notification }),
    ttlSeconds: secondsToKeep(reminder),
    topic: tag,
  };
}

/** Until the reminder comes again, since that notification takes the place of this one. */
function secondsToKeep({ nextDueAt, pausedAt, sendStartedAt }: DueReminder): number {
  if (nextDueAt === null || pausedAt !== null) return LONGEST_KEEP_SECONDS;
  const seconds = Math.floor((nextDueAt.getTime() - sendStartedAt.getTime()) / 1000);
  return Math.min(Math.max(seconds, SHORTEST_KEEP_SECONDS), LONGEST_KEEP_SECONDS);
}
