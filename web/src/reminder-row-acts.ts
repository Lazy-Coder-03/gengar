import type { Reminder, ReminderDone, RemindersApi, SnoozeLength } from './reminders-types.ts';
import type { Answer } from './types.ts';

/** What a button of an open row asks of the server at once. */
export type ReminderAct = 'done' | SnoozeLength | 'pause' | 'resume' | 'delete';

export const WORDS_OF_ACT: Record<ReminderAct, string> = {
  done: 'Done',
  '30-minutes': '30 minutes',
  '2-hours': '2 hours',
  'tomorrow-morning': 'Tomorrow, 09:00',
  pause: 'Pause',
  resume: 'Resume',
  delete: 'Delete',
};

/** In the order of the row. */
export function actsOf(reminder: Reminder): ReminderAct[] {
  const { state, repeat, snoozeLengths } = reminder;
  if (isEnded(reminder)) return [];
  const acts: ReminderAct[] = [];
  if (state === 'due' || state === 'snoozed') acts.push('done', ...snoozeLengths);
  if (repeat !== 'none') acts.push(isPaused(reminder) ? 'resume' : 'pause');
  return [...acts, 'delete'];
}

/** It comes no more unless it is set again. */
export function isEnded({ state }: Reminder): boolean {
  return state === 'done' || state === 'deleted';
}

/** A repeating one that is due tells it only by having no next time. */
export function isPaused({ state, nextWords }: Reminder): boolean {
  return state === 'paused' || nextWords === null;
}

export async function sendAct(
  api: RemindersApi,
  { id, dueAt }: Reminder,
  act: ReminderAct,
): Promise<Answer<ReminderDone>> {
  switch (act) {
    case 'done':
      return api.markReminderDone(id, timeOfDue(dueAt));
    case 'pause':
      return withoutDone(await api.pauseReminder(id));
    case 'resume':
      return withoutDone(await api.resumeReminder(id));
    case 'delete': {
      const answer = await api.deleteReminder(id);
      if (!answer.ok) return answer;
      // The server leaves one that had ended as it is.
      const wasDoneAlready = answer.value.state === 'done';
      return { ok: true, value: { reminder: answer.value, wasDoneAlready } };
    }
    default:
      return withoutDone(await api.snoozeReminder(id, timeOfDue(dueAt), act));
  }
}

function timeOfDue(dueAt: string | null): string {
  if (dueAt === null) throw new Error('A due reminder has no time');
  return dueAt;
}

function withoutDone(answer: Answer<Reminder>): Answer<ReminderDone> {
  if (!answer.ok) return answer;
  return { ok: true, value: { reminder: answer.value, wasDoneAlready: false } };
}
