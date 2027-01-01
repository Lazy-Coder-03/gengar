import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { repeatInWords, timeInWords } from './reminder-words.ts';
import type {
  Reminder,
  ReminderRefusal,
  Reminders,
  ReminderWish,
  SnoozeLength,
} from './reminders.ts';

/** How long one that has ended stays in the list. */
const KEPT_MILLISECONDS = 7 * 24 * 60 * 60 * 1000;
const SNOOZE_LENGTHS: SnoozeLength[] = ['30-minutes', '2-hours', 'tomorrow-morning'];

const idSchema = {
  type: 'object',
  properties: { id: { type: 'string', pattern: '^[0-9]{1,18}$' } },
};

// Only the types. What a text or a number may be, the store says with a sentence for each.
const wishMembers = {
  words: { type: 'string' },
  day: { type: 'string' },
  time: { type: 'string' },
  repeat: { type: 'string' },
  weekDays: { type: 'array', items: { type: 'number' } },
};

const changeSchema = {
  type: 'object',
  required: ['words', 'day', 'time', 'repeat'],
  additionalProperties: false,
  properties: wishMembers,
};

const makeSchema = {
  type: 'object',
  required: ['createId', 'words', 'day', 'time', 'repeat'],
  additionalProperties: false,
  properties: {
    ...wishMembers,
    createId: {
      type: 'string',
      pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
    },
  },
};

// The format refuses a day that does not exist. It takes the leap second 60, which no `Date` can hold.
const dueAtSchema = {
  type: 'string',
  format: 'date-time',
  pattern: ':[0-5][0-9][.][0-9]{3}Z$',
};

const doneSchema = {
  type: 'object',
  required: ['dueAt'],
  additionalProperties: false,
  properties: { dueAt: dueAtSchema },
};

const snoozeSchema = {
  type: 'object',
  required: ['dueAt', 'length'],
  additionalProperties: false,
  properties: { dueAt: dueAtSchema, length: { enum: SNOOZE_LENGTHS } },
};

const NOT_A_REMINDER =
  'A reminder must be { createId, words, day, time, repeat, weekDays? }: a createId that is a UUID, texts for words, day, time and repeat, and weekDays as a list of numbers';
const NOT_A_CHANGE =
  'A change must be { words, day, time, repeat, weekDays? }: texts for words, day, time and repeat, and weekDays as a list of numbers';
const NOT_A_DONE = 'Done must be { dueAt }: the time that is done, as the list gave it';
const NOT_A_SNOOZE =
  'A snooze must be { dueAt, length }: the time that is due, as the list gave it, and a length of 30-minutes, 2-hours or tomorrow-morning';

const REFUSAL_CODES: Record<ReminderRefusal['refused'], number> = {
  unknown_reminder: 404,
  wrong_field: 400,
  not_possible: 409,
};

type WithId = { Params: { id: string } };
type WishBody = Omit<ReminderWish, 'timeOfDay'> & { time: string };

/** Errors go to the handler of the group that these routes are added to. */
export function addReminderRoutes(routes: FastifyInstance, reminders: Reminders) {
  routes.get('/api/reminders', async () => {
    const { nowWords, reminders: listed } = await reminders.list();
    return { nowWords, reminders: listed.map(answerOf) };
  });

  routes.post<{ Body: WishBody & { createId: string } }>(
    '/api/reminders',
    { schema: { body: makeSchema }, errorHandler: refuseBody(NOT_A_REMINDER) },
    async (request, reply) => {
      const { createId } = request.body;
      const outcome = await reminders.make({ ...wishOf(request.body), createId });
      if ('refused' in outcome) return sendRefusal(outcome, reply);
      return reply.code(outcome.isNew ? 201 : 200).send({ reminder: answerOf(outcome.reminder) });
    },
  );

  routes.put<WithId & { Body: WishBody }>(
    '/api/reminders/:id',
    { schema: { params: idSchema, body: changeSchema }, errorHandler: refuseBody(NOT_A_CHANGE) },
    async (request, reply) =>
      sendOutcome(await reminders.change(request.params.id, wishOf(request.body)), reply),
  );

  routes.delete<WithId>(
    '/api/reminders/:id',
    { schema: { params: idSchema } },
    async (request, reply) => sendOutcome(await reminders.delete(request.params.id), reply),
  );

  routes.post<WithId & { Body: { dueAt: string } }>(
    '/api/reminders/:id/done',
    { schema: { params: idSchema, body: doneSchema }, errorHandler: refuseBody(NOT_A_DONE) },
    async (request, reply) => {
      const outcome = await reminders.markDone(request.params.id, new Date(request.body.dueAt));
      if ('refused' in outcome) return sendRefusal(outcome, reply);
      const { reminder, wasDoneAlready } = outcome;
      return { reminder: answerOf(reminder), wasDoneAlready };
    },
  );

  routes.post<WithId & { Body: { dueAt: string; length: SnoozeLength } }>(
    '/api/reminders/:id/snooze',
    { schema: { params: idSchema, body: snoozeSchema }, errorHandler: refuseBody(NOT_A_SNOOZE) },
    async (request, reply) => {
      const { dueAt, length } = request.body;
      const wish = { dueAt: new Date(dueAt), length };
      return sendOutcome(await reminders.snooze(request.params.id, wish), reply);
    },
  );

  routes.post<WithId>(
    '/api/reminders/:id/pause',
    { schema: { params: idSchema } },
    async (request, reply) => sendOutcome(await reminders.pause(request.params.id), reply),
  );

  routes.post<WithId>(
    '/api/reminders/:id/resume',
    { schema: { params: idSchema } },
    async (request, reply) => sendOutcome(await reminders.resume(request.params.id), reply),
  );
}

function wishOf({ words, day, time, repeat, weekDays }: WishBody): ReminderWish {
  return { words, day, timeOfDay: time, repeat, weekDays };
}

/** What the page gets of a reminder, with every time in words that it shows. */
function answerOf(reminder: Reminder) {
  const { timeZone, nextDueAt, dueAt, notifyAt, pausedAt, endedAt, state } = reminder;
  const inWords = (time: Date) => timeInWords(time, timeZone);
  // The time that stays in the row of a paused or an ended one can be long past.
  const isComing = nextDueAt !== null && pausedAt === null && endedAt === null;
  return {
    id: reminder.id,
    words: reminder.words,
    day: reminder.day,
    time: reminder.timeOfDay,
    repeat: reminder.repeat,
    weekDays: reminder.weekDays,
    repeatWords: repeatInWords(reminder),
    nextWords: isComing ? inWords(nextDueAt) : null,
    state,
    dueAt,
    dueWords: dueAt && inWords(dueAt),
    isLate: reminder.isLate,
    sendResult: reminder.sendResult,
    snoozedUntilWords: state === 'snoozed' && notifyAt ? inWords(notifyAt) : null,
    snoozeLengths: reminder.snoozeLengths,
    goneOnWords: endedAt && inWords(new Date(endedAt.getTime() + KEPT_MILLISECONDS)),
    madeBesideOtherText: reminder.madeBesideOtherText,
  };
}

function sendOutcome(outcome: Reminder | ReminderRefusal, reply: FastifyReply) {
  if ('refused' in outcome) return sendRefusal(outcome, reply);
  return reply.send({ reminder: answerOf(outcome) });
}

function sendRefusal({ refused, sentence }: ReminderRefusal, reply: FastifyReply) {
  return reply.code(REFUSAL_CODES[refused]).send({ error: sentence });
}

function refuseBody(sentence: string) {
  return (error: FastifyError, _request: FastifyRequest, reply: FastifyReply) => {
    if (error.validationContext === 'body') return reply.code(400).send({ error: sentence });
    // Goes on to the handler of the group.
    throw error;
  };
}
