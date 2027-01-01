import {
  ask,
  isBoolean,
  isDate,
  isListOf,
  isString,
  isStringOrNull,
  type Unchecked,
} from './api.ts';
import type { Reminder, ReminderDone, RemindersApi, RemindersList } from './reminders-types.ts';

const REPEATS: unknown[] = ['none', 'day', 'week', 'month', 'year'] satisfies Reminder['repeat'][];
const SEND_RESULTS: unknown[] = [
  'sent',
  'no_device',
  'not_delivered',
  null,
] satisfies Reminder['sendResult'][];
const SNOOZE_LENGTHS: unknown[] = [
  '30-minutes',
  '2-hours',
  'tomorrow-morning',
] satisfies Reminder['snoozeLengths'];
// What a row of each state shows. Without it the row would mislead.
const WORDS_OF_STATE = {
  due: 'dueWords',
  snoozed: 'snoozedUntilWords',
  coming: 'nextWords',
  paused: 'repeatWords',
  done: 'goneOnWords',
  deleted: 'goneOnWords',
} satisfies Record<Reminder['state'], keyof Reminder>;

export function createRemindersApi(): RemindersApi {
  return {
    readReminders: () => ask('GET', '/api/reminders', remindersList),
    createReminder: (wish) => ask('POST', '/api/reminders', changedReminder, wish),
    changeReminder: (id, wish) => ask('PUT', `/api/reminders/${id}`, changedReminder, wish),
    markReminderDone: (id, dueAt) =>
      ask('POST', `/api/reminders/${id}/done`, reminderDone, { dueAt }),
    snoozeReminder: (id, dueAt, length) =>
      ask('POST', `/api/reminders/${id}/snooze`, changedReminder, { dueAt, length }),
    pauseReminder: (id) => ask('POST', `/api/reminders/${id}/pause`, changedReminder),
    resumeReminder: (id) => ask('POST', `/api/reminders/${id}/resume`, changedReminder),
    deleteReminder: (id) => ask('DELETE', `/api/reminders/${id}`, changedReminder),
  };
}

/** One reminder that is not as it should be fails the whole answer: a part of a list would mislead. */
function remindersList(text: string): RemindersList {
  const answer = JSON.parse(text);
  if (!isString(answer.nowWords) || !isListOf(answer.reminders, isReminder)) {
    throw new Error('The answer has no reminders');
  }
  return answer;
}

function changedReminder(text: string): Reminder {
  const { reminder } = JSON.parse(text);
  if (!isReminder(reminder)) throw new Error('The answer has no reminder');
  return reminder;
}

function reminderDone(text: string): ReminderDone {
  const { wasDoneAlready } = JSON.parse(text);
  if (!isBoolean(wasDoneAlready)) throw new Error('The answer does not say what was done');
  return { reminder: changedReminder(text), wasDoneAlready };
}

function isReminder(reminder: Unchecked<Reminder>): boolean {
  return (
    isString(reminder?.id) &&
    isString(reminder.words) &&
    isString(reminder.day) &&
    isString(reminder.time) &&
    REPEATS.includes(reminder.repeat) &&
    (reminder.weekDays === null || isListOf(reminder.weekDays, Number.isInteger)) &&
    isStringOrNull(reminder.repeatWords) &&
    isStringOrNull(reminder.nextWords) &&
    // An unknown state has no such words, and fails too.
    isString(reminder[WORDS_OF_STATE[reminder.state as Reminder['state']]]) &&
    (reminder.dueAt === null || isDate(reminder.dueAt)) &&
    isStringOrNull(reminder.dueWords) &&
    isBoolean(reminder.isLate) &&
    SEND_RESULTS.includes(reminder.sendResult) &&
    isStringOrNull(reminder.snoozedUntilWords) &&
    isListOf(reminder.snoozeLengths, (length) => SNOOZE_LENGTHS.includes(length)) &&
    isStringOrNull(reminder.goneOnWords)
  );
}
