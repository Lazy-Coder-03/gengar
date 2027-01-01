import type { Answer } from './types.ts';

export type SnoozeLength = '30-minutes' | '2-hours' | 'tomorrow-morning';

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
  snoozeLengths: SnoozeLength[]; // those that end before it comes again by itself
  goneOnWords: string | null; // when an ended one is removed
  madeBesideOtherText: boolean; // in a chat that held text that is not the owner's
};

/** In the order of the page. */
export type RemindersList = { nowWords: string; reminders: Reminder[] };

/** What the owner asks for with the form. The server takes the day and the time for those of Kolkata. */
export type ReminderWish = Pick<Reminder, 'words' | 'day' | 'time' | 'repeat'> & {
  weekDays?: number[]; // only for a week
};

/** What a press asks of a reminder. `dueAt` is the time that it is about, as the list gave it. */
export type RemindersApi = {
  readReminders(): Promise<Answer<RemindersList>>;
  /** With a `createId` that is known it gives what was made with it. */
  createReminder(wish: ReminderWish & { createId: string }): Promise<Answer<Reminder>>;
  /** Also brings back one that has ended. */
  changeReminder(id: string, wish: ReminderWish): Promise<Answer<Reminder>>;
  markReminderDone(id: string, dueAt: string): Promise<Answer<ReminderDone>>;
  snoozeReminder(id: string, dueAt: string, length: SnoozeLength): Promise<Answer<Reminder>>;
  pauseReminder(id: string): Promise<Answer<Reminder>>;
  resumeReminder(id: string): Promise<Answer<Reminder>>;
  deleteReminder(id: string): Promise<Answer<Reminder>>;
};

/** `wasDoneAlready` when another device was first. */
export type ReminderDone = { reminder: Reminder; wasDoneAlready: boolean };
