import type { Answer } from './types.ts';

/** One row of the page. The server writes every time and repeat in words, and the page makes none. */
export type Reminder = {
  id: string;
  words: string;
  day: string; // such as `2027-01-31`
  time: string; // such as `09:00`
  repeat: 'none' | 'day' | 'week' | 'month' | 'year';
  weekDays: number[] | null; // from 1 for Monday to 7 for Sunday
  repeatWords: string | null; // null for one that does not repeat
  nextWords: string | null;
  state: 'due' | 'snoozed' | 'coming' | 'paused' | 'done' | 'deleted';
  dueAt: string | null; // the newest time that came due
  dueWords: string | null;
  isLate: boolean;
  sendResult: 'sent' | 'no_device' | 'not_delivered' | null;
  snoozedUntilWords: string | null;
  snoozeLengths: ('30-minutes' | '2-hours' | 'tomorrow-morning')[];
  goneOnWords: string | null; // when an ended one is removed
};

/** In the order of the page. */
export type RemindersList = { nowWords: string; reminders: Reminder[] };

export type RemindersApi = {
  readReminders(): Promise<Answer<RemindersList>>;
};
