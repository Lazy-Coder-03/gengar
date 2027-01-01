import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createRemindersApi } from './reminders-api.ts';
import {
  bulbs,
  electrician,
  letter,
  oven,
  plants,
  reminder,
  tablet,
} from './reminders-api-fake.ts';

const fetchFake = vi.fn<typeof fetch>();
const nowWords = 'Thu 31 Dec 2026, 18:04';
const notAsPromised = { ok: false, failure: { kind: 'refused', status: 200 } };
const { readReminders } = createRemindersApi();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchFake);
});

afterEach(() => {
  fetchFake.mockReset();
  vi.unstubAllGlobals();
});

function answerWith(body: unknown) {
  fetchFake.mockResolvedValueOnce(new Response(JSON.stringify(body)));
}

test('the reminders are read, in every state and in the order of the server', async () => {
  const value = { nowWords, reminders: [electrician, oven, plants, tablet, bulbs, letter] };
  answerWith(value);
  expect(await readReminders()).toEqual({ ok: true, value });
  const [address, options] = fetchFake.mock.calls[0] ?? [];
  expect(address).toBe('/api/reminders');
  expect(options).toMatchObject({ method: 'GET', redirect: 'manual' });
});

test('a list without a reminder is a list', async () => {
  answerWith({ nowWords, reminders: [] });
  expect(await readReminders()).toEqual({ ok: true, value: { nowWords, reminders: [] } });
});

test.each([
  null,
  {},
  { reminders: [] },
  { nowWords: 7, reminders: [] },
  { nowWords, reminders: null },
  { nowWords, reminders: [null] },
])('an answer that is no list is refused: %j', async (body) => {
  answerWith(body);
  expect(await readReminders()).toMatchObject(notAsPromised);
});

test.each([
  ['id', 7],
  ['words', null],
  ['day', null],
  ['time', 9],
  ['repeat', 'hour'],
  ['weekDays', ['Monday']],
  ['weekDays', 1],
  ['repeatWords', 7],
  ['nextWords', 7],
  ['state', 'late'],
  ['dueAt', 'yesterday'],
  ['dueWords', 7],
  ['isLate', null],
  ['sendResult', 'lost'],
  ['snoozedUntilWords', 7],
  ['snoozeLengths', ['1-hour']],
  ['snoozeLengths', null],
  ['goneOnWords', 7],
])('one reminder whose %s is %j fails the whole list', async (field, wrong) => {
  // A field that is left out is as wrong as one of another kind.
  for (const value of [wrong, undefined]) {
    // Paused, so that only its repeat has to be there in words.
    const broken = { ...tablet, [field]: value };
    answerWith({ nowWords, reminders: [plants, broken] });
    expect(await readReminders(), String(value)).toMatchObject(notAsPromised);
  }
});

test.each([
  ['dueWords', electrician],
  ['snoozedUntilWords', oven],
  ['nextWords', plants],
  ['repeatWords', tablet],
  ['goneOnWords', bulbs],
  ['goneOnWords', letter],
])('a row without the %s that it would show fails the whole list', async (field, whole) => {
  answerWith({ nowWords, reminders: [reminder('9'), { ...whole, [field]: null }] });
  expect(await readReminders()).toMatchObject(notAsPromised);
});

const api = createRemindersApi();
const dueAt = '2026-12-31T12:30:00.000Z';
const wish = {
  words: 'Water the plants',
  day: '2027-01-04',
  time: '09:00',
  repeat: 'none',
} as const;
const createId = '5b6f3c1e-8d0a-4c55-9b1f-2f6f0c1d7a10';

test.each<[string, () => Promise<unknown>, string, string, unknown]>([
  [
    'Snooze',
    () => api.snoozeReminder('2', dueAt, '2-hours'),
    'POST',
    '/api/reminders/2/snooze',
    { dueAt, length: '2-hours' },
  ],
  [
    'Set reminder',
    () => api.createReminder({ ...wish, createId }),
    'POST',
    '/api/reminders',
    { ...wish, createId },
  ],
  ['Save changes', () => api.changeReminder('2', wish), 'PUT', '/api/reminders/2', wish],
  ['Pause', () => api.pauseReminder('2'), 'POST', '/api/reminders/2/pause', undefined],
  ['Resume', () => api.resumeReminder('2'), 'POST', '/api/reminders/2/resume', undefined],
  ['Delete', () => api.deleteReminder('2'), 'DELETE', '/api/reminders/2', undefined],
])('%s sends one request and gives the reminder', async (_, send, method, address, body) => {
  answerWith({ reminder: oven });
  expect(await send()).toEqual({ ok: true, value: oven });
  expect(fetchFake).toHaveBeenCalledOnce();
  const [sentTo, options] = fetchFake.mock.calls[0] ?? [];
  expect(sentTo).toBe(address);
  expect(options?.method).toBe(method);
  expect(options?.body && JSON.parse(String(options.body))).toEqual(body);

  answerWith({ reminder: { ...oven, words: null } });
  expect(await send()).toMatchObject(notAsPromised);
  answerWith({});
  expect(await send()).toMatchObject(notAsPromised);
});

test('Done sends the time that is done, and tells whether it was done before', async () => {
  answerWith({ reminder: bulbs, wasDoneAlready: true });
  const value = { reminder: bulbs, wasDoneAlready: true };
  expect(await api.markReminderDone('5', dueAt)).toEqual({ ok: true, value });
  const [address, options] = fetchFake.mock.calls[0] ?? [];
  expect(address).toBe('/api/reminders/5/done');
  expect(options).toMatchObject({ method: 'POST', body: JSON.stringify({ dueAt }) });

  for (const wrong of [{ reminder: bulbs }, { reminder: null, wasDoneAlready: false }]) {
    answerWith(wrong);
    expect(await api.markReminderDone('5', dueAt)).toMatchObject(notAsPromised);
  }
});
