import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { buildApp } from './app.ts';
import { applyMigrations } from './migrate.ts';
import { createReminders, type Reminders } from './reminders.ts';
import type { Replies } from './replies.ts';
import { addChatRoutes } from './routes.ts';
import type { Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const kolkata = (dayAndTime: string) => new Date(`${dayAndTime}:00+05:30`);

const once = { words: 'Call the electrician', day: '2027-01-01', time: '09:00', repeat: 'none' };
const weekly = { ...once, words: 'Bins out', repeat: 'week', weekDays: [1] };

const NO_SUCH_ID = 'An id must be a number of 1 to 18 digits';
const UNKNOWN = 'This reminder does not exist.';
const NOT_A_REMINDER =
  'A reminder must be { createId, words, day, time, repeat, weekDays? }: a createId that is a UUID, texts for words, day, time and repeat, and weekDays as a list of numbers';
const NOT_A_CHANGE =
  'A change must be { words, day, time, repeat, weekDays? }: texts for words, day, time and repeat, and weekDays as a list of numbers';
const NOT_A_DONE = 'Done must be { dueAt }: the time that is done, as the list gave it';
const NOT_A_SNOOZE =
  'A snooze must be { dueAt, length }: the time that is due, as the list gave it, and a length of 30-minutes, 2-hours or tomorrow-morning';
const NOT_DONE = 'Not marked as done: this time of the reminder is no longer due.';
const NOT_SNOOZED = 'Not snoozed: this time of the reminder is no longer due.';

let pool: Pool;
let dropSchema: () => Promise<void>;
let clock: Date;
let page: FastifyInstance;

beforeEach(async () => {
  // Thursday.
  clock = kolkata('2026-12-31T18:04');
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  page = open(createReminders({ pool, now: () => clock }));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await page?.close();
  if (url === undefined) return;
  await dropSchema();
});

function open(reminders: Reminders): FastifyInstance {
  const app = buildApp({ mode: 'development' });
  addChatRoutes(app, {
    store: {} as Store,
    replies: { stopAll: async () => {} } as Replies,
    credit: {
      read: () => Promise.reject(new Error('Not read in this test')),
      whyUsedUp: async () => undefined,
    },
    explanations: {
      explain: () => Promise.reject(new Error('No explanation is asked for here')),
      stopAll: async () => {},
    },
    sessionFiles: { removeLeft: async () => {} },
    whyAgentCannotSend: () => undefined,
    reminders,
  });
  return app;
}

type Method = 'POST' | 'PUT' | 'DELETE';

async function ask(method: Method, path: string, payload?: object) {
  const headers = { origin: 'http://localhost' };
  const answer = await page.inject({ method, url: `/api/reminders${path}`, headers, payload });
  return { status: answer.statusCode, body: answer.json() };
}

async function make(wish: object): Promise<string> {
  const { status, body } = await ask('POST', '', { createId: randomUUID(), ...wish });
  expect(status).toBe(201);
  return body.reminder.id;
}

const list = async () => (await page.inject('/api/reminders')).json();

async function readRow(id: string) {
  const { rows } = await pool.query('select * from reminders where id = $1', [id]);
  return rows[0];
}

/** Makes this time due, as the schedule does, and moves the clock a minute past it. */
async function claim(id: string, dueAt: Date, nextDueAt: Date | null): Promise<void> {
  clock = new Date(dueAt.getTime() + 60_000);
  await pool.query(
    `update reminders set due_at = $2, next_due_at = $3, is_due = true, notify_at = $2,
       done_at = null
     where id = $1`,
    [id, dueAt, nextDueAt],
  );
}

databaseTest('each route and its refusals', async () => {
  expect(await list()).toEqual({ nowWords: 'Thu 31 Dec 2026, 18:04', reminders: [] });

  const wish = { createId: randomUUID(), ...once };
  const made = await ask('POST', '', wish);
  const { id } = made.body.reminder;
  const coming = {
    id: expect.stringMatching(/^\d+$/),
    ...once,
    weekDays: null,
    repeatWords: null,
    nextWords: 'Fri 1 Jan 2027, 09:00',
    state: 'coming',
    dueAt: null,
    dueWords: null,
    isLate: false,
    sendResult: null,
    snoozedUntilWords: null,
    snoozeLengths: [],
    goneOnWords: null,
    madeBesideOtherText: false,
  };
  expect(made).toEqual({ status: 201, body: { reminder: coming } });
  expect(await ask('POST', '', wish)).toEqual({ status: 200, body: made.body });
  expect((await list()).reminders).toEqual([made.body.reminder]);

  const everyMonday = { ...weekly, words: 'Bins' };
  const changed = await ask('PUT', `/${id}`, everyMonday);
  const repeating = {
    ...coming,
    ...everyMonday,
    id,
    repeatWords: 'Every Monday at 09:00',
    nextWords: 'Mon 4 Jan 2027, 09:00',
  };
  expect(changed).toEqual({ status: 200, body: { reminder: repeating } });

  const paused = { ...repeating, state: 'paused', nextWords: null };
  expect(await ask('POST', `/${id}/pause`)).toEqual({ status: 200, body: { reminder: paused } });
  expect(await ask('POST', `/${id}/resume`)).toEqual({
    status: 200,
    body: { reminder: repeating },
  });

  await claim(id, kolkata('2027-01-04T09:00'), kolkata('2027-01-11T09:00'));
  await pool.query("update reminders set is_late = true, send_result = 'no_device'");
  const due = {
    ...repeating,
    state: 'due',
    dueAt: '2027-01-04T03:30:00.000Z',
    dueWords: 'Mon 4 Jan 2027, 09:00',
    nextWords: 'Mon 11 Jan 2027, 09:00',
    isLate: true,
    sendResult: 'no_device',
    snoozeLengths: ['30-minutes', '2-hours', 'tomorrow-morning'],
  };
  expect((await list()).reminders).toEqual([due]);

  const { dueAt } = due;
  const snoozed = {
    ...due,
    state: 'snoozed',
    sendResult: null,
    snoozedUntilWords: 'Mon 4 Jan 2027, 09:31',
  };
  expect(await ask('POST', `/${id}/snooze`, { dueAt, length: '30-minutes' })).toEqual({
    status: 200,
    body: { reminder: snoozed },
  });
  const done = { ...snoozed, state: 'coming', snoozedUntilWords: null, snoozeLengths: [] };
  expect(await ask('POST', `/${id}/done`, { dueAt })).toEqual({
    status: 200,
    body: { reminder: done, wasDoneAlready: false },
  });

  const deleted = {
    ...done,
    state: 'deleted',
    nextWords: null,
    goneOnWords: 'Mon 11 Jan 2027, 09:01',
  };
  expect(await ask('DELETE', `/${id}`)).toEqual({ status: 200, body: { reminder: deleted } });
  expect((await list()).reminders).toEqual([deleted]);
  const back = await ask('PUT', `/${id}`, everyMonday);
  expect(back).toMatchObject({ status: 200, body: { reminder: { state: 'coming' } } });

  const { reminders } = await list();
  const isPast = {
    error: 'Not saved: this time has passed. Choose one after Mon 4 Jan 2027, 09:01.',
  };
  const isNoDay = { error: 'Not saved: this day does not exist.' };
  for (const [wrong, body] of [
    [{ time: '08:00' }, isPast],
    [{ day: '2027-02-30' }, isNoDay],
  ] as const) {
    const wrongWish = { ...once, ...wrong };
    const wrongMake = { createId: randomUUID(), ...wrongWish };
    expect(await ask('POST', '', wrongMake)).toEqual({ status: 400, body });
    expect(await ask('PUT', `/${id}`, wrongWish)).toEqual({ status: 400, body });
  }

  await pool.query('delete from reminders where id = $1', [id]);
  const acts = [
    ['PUT', '', everyMonday],
    ['DELETE', '', undefined],
    ['POST', '/done', { dueAt }],
    ['POST', '/snooze', { dueAt, length: '2-hours' }],
    ['POST', '/pause', undefined],
    ['POST', '/resume', undefined],
  ] as const;
  for (const [method, act, payload] of acts) {
    const removed = await ask(method, `/${id}${act}`, payload);
    expect(removed, `${method} ${act}`).toEqual({ status: 404, body: { error: UNKNOWN } });
    const malformed = await ask(method, `/7a${act}`, payload);
    expect(malformed, `${method} ${act}`).toEqual({ status: 400, body: { error: NO_SUCH_ID } });
  }
  expect(reminders).toHaveLength(1);
  expect((await list()).reminders).toEqual([]);
});

databaseTest('a body with a wrong, a missing or a further member is refused', async () => {
  const id = await make(once);
  const dueAt = '2027-01-01T03:30:00.000Z';
  await claim(id, new Date(dueAt), null);
  const row = await readRow(id);

  const wrongWishes = [
    undefined,
    { ...once, words: undefined },
    { ...once, words: 7 },
    { ...once, day: null },
    { ...once, time: 9 },
    { ...once, repeat: ['none'] },
    { ...weekly, weekDays: null },
    { ...weekly, weekDays: '1' },
    { ...weekly, weekDays: ['1'] },
    { ...once, timeZone: 'Europe/Berlin' },
    { ...once, madeBesideOtherText: false },
  ];
  const wrongMakes = [
    ...wrongWishes.map((wish) => wish && { createId: randomUUID(), ...wish }),
    once,
    { ...once, createId: 7 },
    { ...once, createId: 'send-1' },
    { ...once, createId: `urn:uuid:${randomUUID()}` },
  ];
  const wrongTimes = [
    undefined,
    null,
    1,
    '',
    'today',
    '2027-01-01',
    '2027-01-01T09:00:00.000+05:30',
    '2027-02-30T03:30:00.000Z',
    '2027-01-01T23:59:60.000Z',
  ];
  const wrongDones = [undefined, ...wrongTimes.map((time) => ({ dueAt: time })), { dueAt, id }];
  const wrongSnoozes = [
    undefined,
    ...wrongTimes.map((time) => ({ dueAt: time, length: '2-hours' })),
    { dueAt },
    { dueAt, length: 30 },
    { dueAt, length: '1-hour' },
    { dueAt, length: '2-hours', until: dueAt },
  ];
  const refusals = [
    ['POST', '', wrongMakes, NOT_A_REMINDER],
    ['PUT', `/${id}`, [...wrongWishes, { createId: randomUUID(), ...once }], NOT_A_CHANGE],
    ['POST', `/${id}/done`, wrongDones, NOT_A_DONE],
    ['POST', `/${id}/snooze`, wrongSnoozes, NOT_A_SNOOZE],
  ] as const;
  for (const [method, path, payloads, error] of refusals) {
    for (const payload of payloads) {
      const answer = await ask(method, path, payload);
      expect(answer, `${path} ${JSON.stringify(payload)}`).toEqual({
        status: 400,
        body: { error },
      });
    }
  }
  expect((await list()).reminders).toHaveLength(1);
  expect(await readRow(id)).toEqual(row);
});

databaseTest("a write needs the page's Origin", async () => {
  const id = await make(weekly);
  const dueAt = '2027-01-04T03:30:00.000Z';
  await claim(id, new Date(dueAt), kolkata('2027-01-11T09:00'));
  const row = await readRow(id);
  const writes = [
    ['POST', '', { createId: randomUUID(), ...once, day: '2027-02-01' }],
    ['PUT', `/${id}`, once],
    ['DELETE', `/${id}`, undefined],
    ['POST', `/${id}/done`, { dueAt }],
    ['POST', `/${id}/snooze`, { dueAt, length: '2-hours' }],
    ['POST', `/${id}/pause`, undefined],
    ['POST', `/${id}/resume`, undefined],
  ] as const;
  const otherPages: Record<string, string>[] = [{}, { origin: 'https://other.example.com' }];
  for (const headers of otherPages) {
    for (const [method, path, payload] of writes) {
      const address = `/api/reminders${path}`;
      const answer = await page.inject({ method, url: address, headers, payload });
      expect(answer.statusCode, `${method} ${path}`).toBe(403);
    }
  }
  expect((await list()).reminders).toHaveLength(1);
  expect(await readRow(id)).toEqual(row);
});

databaseTest('a time that is no longer due changes nothing', async () => {
  const oldTime = '2027-01-04T03:30:00.000Z';
  const dueAt = '2027-01-11T03:30:00.000Z';
  async function expectRefused(id: string, time: string) {
    const row = await readRow(id);
    const done = await ask('POST', `/${id}/done`, { dueAt: time });
    expect(done).toEqual({ status: 409, body: { error: NOT_DONE } });
    const snoozed = await ask('POST', `/${id}/snooze`, { dueAt: time, length: '2-hours' });
    expect(snoozed).toEqual({ status: 409, body: { error: NOT_SNOOZED } });
    expect(await readRow(id)).toEqual(row);
  }

  const id = await make(weekly);
  await claim(id, new Date(dueAt), kolkata('2027-01-18T09:00'));
  await expectRefused(id, oldTime);
  await ask('PUT', `/${id}`, { ...weekly, time: '10:00' });
  await expectRefused(id, dueAt);

  await claim(id, new Date(dueAt), kolkata('2027-01-18T10:00'));
  await ask('DELETE', `/${id}`);
  await expectRefused(id, dueAt);
});

databaseTest('the page is told of words set beside other text, until they are new', async () => {
  const id = await make(once);
  await pool.query('update reminders set made_beside_other_text = true where id = $1', [id]);
  expect((await list()).reminders).toMatchObject([{ id, madeBesideOtherText: true }]);
  const later = await ask('PUT', `/${id}`, { ...once, time: '10:00' });
  expect(later.body.reminder.madeBesideOtherText).toBe(true);
  const renamed = await ask('PUT', `/${id}`, { ...once, words: 'Call the plumber' });
  expect(renamed.body.reminder.madeBesideOtherText).toBe(false);
});

databaseTest('what cannot be done now is refused with its sentence', async () => {
  const daily = await make({ ...once, repeat: 'day' });
  const dueAt = '2027-01-01T03:30:00.000Z';
  await claim(daily, new Date(dueAt), kolkata('2027-01-02T09:00'));
  expect(await ask('POST', `/${daily}/snooze`, { dueAt, length: 'tomorrow-morning' })).toEqual({
    status: 409,
    body: { error: 'Not snoozed: the reminder comes again before that.' },
  });
  const single = await make({ ...once, day: '2027-02-01' });
  expect(await ask('POST', `/${single}/pause`)).toEqual({
    status: 409,
    body: { error: 'Not paused: only a reminder that repeats and has not ended can be paused.' },
  });
  await ask('DELETE', `/${single}`);
  expect(await ask('POST', `/${single}/resume`)).toEqual({
    status: 409,
    body: { error: 'Not resumed: this reminder is done or deleted.' },
  });
});

databaseTest('done twice is no refusal', async () => {
  const id = await make(once);
  const dueAt = '2027-01-01T03:30:00.000Z';
  await claim(id, new Date(dueAt), null);
  const done = await ask('POST', `/${id}/done`, { dueAt });
  expect(done).toMatchObject({
    status: 200,
    body: {
      reminder: { state: 'done', nextWords: null, dueAt, goneOnWords: 'Fri 8 Jan 2027, 09:01' },
      wasDoneAlready: false,
    },
  });
  clock = kolkata('2027-01-01T10:00');
  const again = await ask('POST', `/${id}/done`, { dueAt });
  expect(again).toEqual({ status: 200, body: { ...done.body, wasDoneAlready: true } });
});

databaseTest('a due one that is paused has no next time', async () => {
  const id = await make(weekly);
  await claim(id, kolkata('2027-01-04T09:00'), kolkata('2027-01-11T09:00'));
  const { body } = await ask('POST', `/${id}/pause`);
  expect(body.reminder).toMatchObject({ state: 'due', nextWords: null });
});

databaseTest('a weekday given twice counts once', async () => {
  const id = await make({ ...weekly, weekDays: [4, 1, 1] });
  const readWeekDays = async () => (await list()).reminders[0].weekDays;
  expect(await readWeekDays()).toEqual([1, 4]);
  await ask('PUT', `/${id}`, { ...weekly, weekDays: [2] });
  const changed = await ask('PUT', `/${id}`, { ...weekly, weekDays: [4, 1, 1] });
  expect(changed.body.reminder.weekDays).toEqual([1, 4]);
  expect(await readWeekDays()).toEqual([1, 4]);
});

databaseTest('nothing of the words is logged', async () => {
  const methods = ['debug', 'error', 'info', 'log', 'warn'] as const;
  const logs = methods.map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
  const outputs = [process.stdout, process.stderr].map((stream) =>
    vi.spyOn(stream, 'write').mockImplementation(() => true),
  );

  const words = 'Collect the walnut parcel';
  const wish = { createId: randomUUID(), ...once, words };
  expect((await ask('POST', '', wish)).status).toBe(201);
  expect((await ask('POST', '', { ...wish, time: '25:00' })).status).toBe(400);
  expect((await ask('POST', '', { ...wish, [words]: words })).status).toBe(400);

  // Postgres names the whole row in the detail of a check that fails.
  await pool.query('alter table reminders add check (time_of_day < $$12:00$$)');
  const failed = await ask('POST', '', { ...wish, createId: randomUUID(), time: '13:00' });
  expect(failed).toEqual({
    status: 500,
    body: { error: 'Something went wrong on the server' },
  });

  const [, errors] = logs;
  expect(errors?.mock.calls).toEqual([['A chat request failed (23514)']]);
  const everything = [...logs, ...outputs].flatMap((spy) => spy.mock.calls.flat()).map(String);
  for (const word of words.split(' ')) expect(everything.join(' ')).not.toContain(word);
});
