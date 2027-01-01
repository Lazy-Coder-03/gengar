import { vi } from 'vitest';
import { noConnection } from './memories-api-fake.ts';
import type { Reminder, RemindersApi, RemindersList } from './reminders-types.ts';

/** One that comes up once, unless the test says otherwise. */
export function reminder(id: string, changes: Partial<Reminder> = {}): Reminder {
  return {
    id,
    words: `Water bed ${id}`,
    day: '2027-01-04',
    time: '09:00',
    repeat: 'none',
    weekDays: null,
    repeatWords: null,
    nextWords: 'Mon 4 Jan 2027, 09:00',
    state: 'coming',
    dueAt: null,
    dueWords: null,
    isLate: false,
    sendResult: null,
    snoozedUntilWords: null,
    snoozeLengths: [],
    goneOnWords: null,
    madeBesideOtherText: false,
    ...changes,
  };
}

const DUE_TIME = { dueAt: '2026-12-31T12:30:00.000Z', dueWords: 'Thu 31 Dec 2026, 18:00' };

export const electrician = reminder('1', {
  words: 'Call the electrician',
  state: 'due',
  nextWords: null,
  ...DUE_TIME,
  sendResult: 'sent',
  snoozeLengths: ['30-minutes', '2-hours', 'tomorrow-morning'],
});
export const oven = reminder('2', {
  words: 'Look at the oven',
  state: 'snoozed',
  nextWords: null,
  ...DUE_TIME,
  snoozeLengths: ['30-minutes', '2-hours', 'tomorrow-morning'],
  snoozedUntilWords: 'Thu 31 Dec 2026, 18:34',
});
export const plants = reminder('3', {
  words: 'Water the plants',
  repeat: 'week',
  weekDays: [1],
  repeatWords: 'Every Monday at 09:00',
});
export const tablet = reminder('4', {
  words: 'Take the vitamin tablet',
  state: 'paused',
  nextWords: null,
  repeat: 'day',
  repeatWords: 'Every day at 09:00',
});
export const bulbs = reminder('5', {
  words: 'Buy light bulbs',
  state: 'done',
  nextWords: null,
  ...DUE_TIME,
  goneOnWords: 'Thu 7 Jan 2027, 17:20',
});
export const letter = reminder('6', {
  words: 'Post the letter',
  state: 'deleted',
  nextWords: null,
  goneOnWords: 'Wed 6 Jan 2027, 10:05',
});

export function remindersList(reminders: Reminder[]): { ok: true; value: RemindersList } {
  return { ok: true, value: { nowWords: 'Thu 31 Dec 2026, 18:04', reminders } };
}

/** The server without a reminder and out of reach of a press, until the test says what it answers. */
export function createRemindersApiFake() {
  return {
    readReminders: vi.fn<RemindersApi['readReminders']>(async () => remindersList([])),
    createReminder: vi.fn<RemindersApi['createReminder']>(async () => noConnection),
    changeReminder: vi.fn<RemindersApi['changeReminder']>(async () => noConnection),
    markReminderDone: vi.fn<RemindersApi['markReminderDone']>(async () => noConnection),
    snoozeReminder: vi.fn<RemindersApi['snoozeReminder']>(async () => noConnection),
    pauseReminder: vi.fn<RemindersApi['pauseReminder']>(async () => noConnection),
    resumeReminder: vi.fn<RemindersApi['resumeReminder']>(async () => noConnection),
    deleteReminder: vi.fn<RemindersApi['deleteReminder']>(async () => noConnection),
  };
}
