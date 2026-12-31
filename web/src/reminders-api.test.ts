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
