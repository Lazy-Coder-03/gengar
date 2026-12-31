import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { RemindersPlace } from './chat-address.ts';
import { loginEnded, noConnection } from './memories-api-fake.ts';
import {
  bulbs,
  createRemindersApiFake,
  electrician,
  letter,
  oven,
  plants,
  reminder,
  remindersList,
  tablet,
} from './reminders-api-fake.ts';
import { RemindersPage } from './reminders-page.tsx';
import type { Reminder } from './reminders-types.ts';
import type { Answer } from './types.ts';
import { useReminders } from './use-reminders.ts';

const DUE_AT = '2026-12-31T12:30:00.000Z';
const tap = reminder('8', { ...electrician, id: '8', words: 'Close the tap' });
const doneElectrician: Reminder = { ...electrician, state: 'done', goneOnWords: bulbs.goneOnWords };
const place: RemindersPlace = { reminderId: '4' };
const refused: Answer<never> = {
  ok: false,
  failure: { kind: 'refused', status: 409, sentence: 'Not done: it is no longer due.' },
};

let api: ReturnType<typeof createRemindersApiFake>;
let line: string; // the status line
const say = vi.fn((words: string) => {
  line = words;
});
const takeBack = vi.fn((words: string) => {
  if (line === words) line = '';
});
const onLoginEnded = vi.fn();
const scrollIntoView = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  api = createRemindersApiFake();
  line = '';
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

function Reminders({ place }: { place: RemindersPlace | undefined }) {
  const { retry, ...reminders } = useReminders(api, place, onLoginEnded);
  if (!place) return <button type="button">Elsewhere</button>;
  return (
    <RemindersPage
      {...reminders}
      place={place}
      api={api}
      isReloading={false}
      onRetry={retry}
      say={say}
      takeBack={takeBack}
    />
  );
}

async function pass(milliseconds: number) {
  await act(() => vi.advanceTimersByTimeAsync(milliseconds));
}

function serverHas(...reminders: Reminder[]) {
  api.readReminders.mockResolvedValue(remindersList(reminders));
}

/** At a place of the page, once the pause after the list came is over. */
async function open(reminders: Reminder[], place: RemindersPlace = {}) {
  serverHas(...reminders);
  const app = (at: RemindersPlace | undefined) => (
    <StrictMode>
      <Reminders place={at} />
    </StrictMode>
  );
  const view = render(app(place));
  await pass(0);
  await pass(400);
  return {
    async goTo(at: RemindersPlace | undefined) {
      view.rerender(app(at));
      await pass(0);
    },
  };
}

function hold<Value>(route: { mockReturnValueOnce(answer: Promise<Answer<Value>>): unknown }) {
  const { promise, resolve } = Promise.withResolvers<Answer<Value>>();
  route.mockReturnValueOnce(promise);
  return async (answer: Answer<Value>) => {
    resolve(answer);
    await pass(0);
  };
}

function row(words: string) {
  const found = screen.getAllByRole('listitem').find((one) => one.textContent?.includes(words));
  if (!found) throw new Error(`No row has the words ${words}`);
  return found;
}

function opener(words: string) {
  return within(row(words)).getByRole('button', { name: words });
}

function button(words: string, name: string) {
  return within(row(words)).getByRole('button', { name });
}

/** What the open part of a row offers, as its buttons say it. */
function offers(words: string) {
  const buttons = row(words).querySelectorAll('button:not([aria-expanded])');
  return Array.from(buttons, ({ textContent }) => textContent);
}

/** The owner looks at the page again, and the server then has these. */
async function look(reminders: Reminder[]) {
  serverHas(...reminders);
  act(() => void window.dispatchEvent(new Event('focus')));
  await pass(0);
}

/** The words of the rows under a heading. */
function rowsUnder(heading: string) {
  const list = screen.getByRole('heading', { level: 2, name: heading }).nextElementSibling;
  return Array.from(list?.querySelectorAll('bdi') ?? [], ({ textContent }) => textContent);
}

async function press(pressed: HTMLElement) {
  pressed.focus();
  fireEvent.click(pressed);
  await pass(0);
}

test('a due row is open, and one other row beside it', async () => {
  await open([electrician, tap, plants, reminder('7')]);
  const all = ['Done', '30 minutes', '2 hours', 'Tomorrow, 09:00', 'Delete'];
  expect(offers('Call the electrician')).toEqual(all);
  expect(offers('Close the tap')).toEqual(all);
  expect(row('Close the tap').querySelector('[aria-expanded]')).toBeNull();
  expect(offers('Water the plants')).toEqual([]);

  await press(opener('Water the plants'));
  expect(opener('Water the plants').getAttribute('aria-expanded')).toBe('true');
  expect(offers('Water the plants')).toEqual(['Pause', 'Delete']);
  await pass(400);
  await press(opener('Water bed 7'));
  expect(offers('Water bed 7')).toEqual(['Delete']);
  expect(offers('Water the plants')).toEqual([]);
  expect(opener('Water the plants').getAttribute('aria-expanded')).toBe('false');
  expect(offers('Close the tap')).toEqual(all);

  await pass(400);
  await press(opener('Water bed 7'));
  expect(offers('Water bed 7')).toEqual([]);
});

test('Done names its reminder, and the lengths of a snooze are a group', async () => {
  const words = 'Pays \u202Eeht rent';
  await open([{ ...electrician, words }]);
  expect(screen.getByRole('button', { name: 'Done, Pays [U+202E]eht rent' })).toBeDefined();
  const group = screen.getByRole('group', { name: 'Snooze for' });
  expect(within(group).getAllByRole('button')).toHaveLength(3);
  const remove = screen.getByRole('button', { name: 'Delete' });
  expect(document.getElementById(remove.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
    'Pays [U+202E]eht rent',
  );
});

test('only the lengths the server gives', async () => {
  const hourly: Reminder = { ...electrician, snoozeLengths: ['30-minutes'] };
  await open([hourly, { ...tap, snoozeLengths: [] }]);
  expect(offers('Call the electrician')).toEqual(['Done', '30 minutes', 'Delete']);
  expect(offers('Close the tap')).toEqual(['Done', 'Delete']);
  expect(screen.getAllByText('Snooze for')).toHaveLength(1);
});

test.each<[string, Reminder, string[]]>([
  ['snoozed', oven, ['Done', '30 minutes', '2 hours', 'Tomorrow, 09:00', 'Delete']],
  ['paused', tablet, ['Resume', 'Delete']],
  ['coming once', reminder('7', { snoozeLengths: ['2-hours'] }), ['Delete']],
])('what an open row offers: %s', async (_, one, offered) => {
  await open([one]);
  await press(opener(one.words));
  expect(offers(one.words)).toEqual(offered);
});

test('a due one that repeats can be paused, and resumed once it is', async () => {
  const due: Reminder = { ...tablet, ...electrician, repeat: 'day', snoozeLengths: [] };
  await open([
    { ...due, id: '1', nextWords: 'Fri 1 Jan 2027, 09:00' },
    { ...due, id: '2', words: 'Feed the cat', nextWords: null },
  ]);
  expect(offers('Call the electrician')).toEqual(['Done', 'Pause', 'Delete']);
  expect(offers('Feed the cat')).toEqual(['Done', 'Resume', 'Delete']);
});

test('an ended row opens and has no button there', async () => {
  await open([bulbs, letter]);
  await press(opener('Buy light bulbs'));
  expect(opener('Buy light bulbs').getAttribute('aria-expanded')).toBe('true');
  expect(offers('Buy light bulbs')).toEqual([]);
  await pass(400);
  await press(opener('Post the letter'));
  expect(offers('Post the letter')).toEqual([]);
});

test('the address opens its row and brings it into view', async () => {
  const { goTo } = await open([electrician, plants, tablet], { reminderId: '3' });
  expect(offers('Water the plants')).toEqual(['Pause', 'Delete']);
  expect(scrollIntoView.mock.contexts.at(-1)).toBe(row('Water the plants'));
  expect(screen.queryByText('This reminder is gone.')).toBeNull();

  await goTo({ reminderId: '4' });
  expect(offers('Water the plants')).toEqual([]);
  expect(offers('Take the vitamin tablet')).toEqual(['Resume', 'Delete']);
  expect(scrollIntoView.mock.contexts.at(-1)).toBe(row('Take the vitamin tablet'));

  scrollIntoView.mockClear();
  await goTo({ reminderId: '1' });
  expect(scrollIntoView.mock.contexts.at(-1)).toBe(row('Call the electrician'));

  // The same address once more, as a second tap on its notification leads there.
  scrollIntoView.mockClear();
  await goTo({ reminderId: '1' });
  expect(scrollIntoView).toHaveBeenCalled();
  scrollIntoView.mockClear();
  await goTo({});
  expect(scrollIntoView).not.toHaveBeenCalled();
});

test('the row of the address stays in view where the newer list moves it', async () => {
  const { goTo } = await open([plants, tablet]);
  const answer = hold(api.readReminders);
  await goTo({ reminderId: '4' });
  expect(scrollIntoView.mock.contexts.at(-1)).toBe(row('Take the vitamin tablet'));
  scrollIntoView.mockClear();
  await answer(remindersList([{ ...electrician, ...{ id: '4', words: 'Due now' } }, plants]));
  expect(scrollIntoView.mock.contexts.at(-1)).toBe(row('Due now'));
});

test('an address without its reminder says so, once a list asked for there has come', async () => {
  const { goTo } = await open([electrician]);
  const answer = hold(api.readReminders);
  await goTo({ reminderId: '9' });
  // It can have been set since the list that is there.
  expect(screen.queryByRole('alert')).toBeNull();
  await answer(remindersList([electrician]));
  const gone = screen.getByRole('alert');
  expect(gone.textContent).toBe('This reminder is gone.');
  expect(gone.compareDocumentPosition(row('Call the electrician'))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  await goTo({});
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a read that failed does not say that a reminder is gone', async () => {
  const { goTo } = await open([electrician]);
  api.readReminders.mockResolvedValue(noConnection);
  await goTo({ reminderId: '9' });
  expect(screen.getByRole('alert').textContent).toBe('The reminders did not load.');
});

test('done moves the row, tells it once, and the focus goes to the row in its place', async () => {
  await open([electrician, tap, plants]);
  api.markReminderDone.mockResolvedValue({
    ok: true,
    value: { reminder: doneElectrician, wasDoneAlready: false },
  });
  serverHas(tap, plants, doneElectrician);
  await press(button('Call the electrician', 'Done, Call the electrician'));
  expect(api.markReminderDone).toHaveBeenCalledExactlyOnceWith('1', DUE_AT);
  expect(rowsUnder('Due')).toEqual(['Close the tap']);
  expect(rowsUnder('Done or deleted in the last 7 days')).toEqual(['Call the electrician']);
  expect(say.mock.calls).toEqual([['Done: Call the electrician']]);
  expect(document.activeElement).toBe(button('Close the tap', 'Done, Close the tap'));
});

test('the last row of the page leaves the focus to the one before it', async () => {
  await open([electrician, tap]);
  const reminderDeleted: Reminder = { ...tap, state: 'deleted', goneOnWords: 'Thu 7 Jan 2027' };
  api.deleteReminder.mockResolvedValue({ ok: true, value: reminderDeleted });
  serverHas(electrician, reminderDeleted);
  await press(button('Close the tap', 'Delete'));
  expect(document.activeElement).toBe(button('Call the electrician', 'Done, Call the electrician'));
});

test('a list that comes leaves the focus where the owner has put it', async () => {
  await open([electrician, tap]);
  const answer = hold(api.markReminderDone);
  await press(button('Call the electrician', 'Done, Call the electrician'));
  const other = button('Close the tap', '2 hours');
  other.focus();
  serverHas(tap, doneElectrician);
  await answer({ ok: true, value: { reminder: doneElectrician, wasDoneAlready: false } });
  expect(document.activeElement).toBe(button('Close the tap', '2 hours'));
});

test.each<[string, Reminder, string, keyof typeof api, unknown[], Reminder, string]>([
  [
    'a snooze',
    electrician,
    '2 hours',
    'snoozeReminder',
    ['1', DUE_AT, '2-hours'],
    { ...electrician, state: 'snoozed', snoozedUntilWords: 'Thu 31 Dec 2026, 20:04' },
    'Snoozed until Thu 31 Dec 2026, 20:04',
  ],
  [
    'a pause',
    plants,
    'Pause',
    'pauseReminder',
    ['3'],
    { ...plants, state: 'paused', nextWords: null },
    'Paused: Water the plants',
  ],
  [
    'a resume',
    tablet,
    'Resume',
    'resumeReminder',
    ['4'],
    { ...tablet, state: 'coming', nextWords: 'Fri 1 Jan 2027, 09:00' },
    'Resumed: Take the vitamin tablet',
  ],
  [
    'a delete',
    plants,
    'Delete',
    'deleteReminder',
    ['3'],
    { ...plants, state: 'deleted', goneOnWords: 'Thu 7 Jan 2027, 18:04' },
    'Deleted: Water the plants',
  ],
])('%s acts at once, and the list is read again', async (...given) => {
  const [, before, name, route, asked, after, told] = given;
  await open([before], { reminderId: before.id });
  api[route].mockResolvedValue({ ok: true, value: after } as never);
  serverHas(after);
  const reads = api.readReminders.mock.calls.length;
  await press(button(before.words, name));
  expect(api[route]).toHaveBeenCalledExactlyOnceWith(...asked);
  expect(api.readReminders).toHaveBeenCalledTimes(reads + 1);
  expect(say.mock.calls).toEqual([[told]]);
});

test('done already, when another device was first', async () => {
  await open([electrician]);
  serverHas(doneElectrician);
  api.markReminderDone.mockResolvedValue({
    ok: true,
    value: { reminder: doneElectrician, wasDoneAlready: true },
  });
  await press(button('Call the electrician', 'Done, Call the electrician'));
  expect(say.mock.calls).toEqual([['It was done already.']]);
});

test('a delete of one that is done elsewhere does not say that it was deleted', async () => {
  await open([electrician]);
  serverHas(doneElectrician);
  api.deleteReminder.mockResolvedValue({ ok: true, value: doneElectrician });
  await press(button('Call the electrician', 'Delete'));
  expect(say.mock.calls).toEqual([['It was done already.']]);
});

test('a press that waits says Saving after 200 ms, and its row takes no other press', async () => {
  await open([electrician, tap]);
  const answer = hold(api.markReminderDone);
  await press(button('Call the electrician', 'Done, Call the electrician'));
  await pass(199);
  const waiting = ['Done', '30 minutes', '2 hours', 'Tomorrow, 09:00', 'Delete'];
  expect(offers('Call the electrician')).toEqual(waiting);
  await pass(1);
  expect(offers('Call the electrician')).toEqual(waiting.with(0, 'Saving'));
  expect(button('Call the electrician', 'Saving, Call the electrician')).toBeDefined();
  await press(button('Call the electrician', 'Saving, Call the electrician'));
  await press(button('Call the electrician', 'Delete'));
  expect(button('Call the electrician', 'Delete').getAttribute('aria-disabled')).toBe('true');
  expect(api.markReminderDone).toHaveBeenCalledOnce();
  expect(api.deleteReminder).not.toHaveBeenCalled();
  // Another row does.
  expect(offers('Close the tap')).toEqual(waiting);
  await press(button('Close the tap', 'Delete'));
  expect(api.deleteReminder).toHaveBeenCalledOnce();

  // Until the list has the change, the row waits on.
  const list = hold(api.readReminders);
  await answer({ ok: true, value: { reminder: doneElectrician, wasDoneAlready: false } });
  expect(offers('Call the electrician')).toEqual(waiting.with(0, 'Saving'));
  await list(remindersList([tap, doneElectrician]));
  expect(rowsUnder('Due')).toEqual(['Close the tap']);
});

test('a change shows also when the list does not load after it', async () => {
  await open([electrician, tap]);
  api.markReminderDone.mockResolvedValue({
    ok: true,
    value: { reminder: doneElectrician, wasDoneAlready: false },
  });
  api.readReminders.mockResolvedValue(noConnection);
  await press(button('Call the electrician', 'Done, Call the electrician'));
  expect(rowsUnder('Due')).toEqual(['Close the tap']);
  expect(rowsUnder('Done or deleted in the last 7 days')).toEqual(['Call the electrician']);
  expect(screen.getByRole('alert').textContent).toBe('The reminders did not load.');
});

test.each([
  ['no answer', noConnection],
  ['a refusal', refused],
])('%s stands in the row with the button to press again', async (_, failure) => {
  await open([electrician, tap]);
  api.snoozeReminder.mockResolvedValue(failure);
  await press(button('Call the electrician', '30 minutes'));
  const alert = within(row('Call the electrician')).getByRole('alert');
  expect(alert.textContent).toBe('Not saved. Press 30 minutes to try again.');
  expect(alert.querySelector('svg')).not.toBeNull();
  // It has moved what stands under it.
  await press(button('Call the electrician', 'Delete'));
  expect(api.deleteReminder).not.toHaveBeenCalled();
  button('Call the electrician', '30 minutes').focus();
  expect(within(row('Close the tap')).queryByRole('alert')).toBeNull();
  expect(say).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(button('Call the electrician', '30 minutes'));

  // It goes with the next press.
  await pass(400);
  hold(api.snoozeReminder);
  await press(button('Call the electrician', '30 minutes'));
  expect(screen.queryByRole('alert')).toBeNull();
});

const CHANGED = 'Not saved. This reminder was changed meanwhile.';
const LATER = { dueAt: '2027-01-01T12:30:00.000Z', dueWords: 'Fri 1 Jan 2027, 18:00' };
const comingElectrician = reminder('1', {
  words: 'Call the electrician',
  dueAt: DUE_AT,
  dueWords: electrician.dueWords,
});

function alerts() {
  return screen.queryAllByRole('alert').map(({ textContent }) => textContent);
}

/** Done of the electrician is refused, and the server then has these. */
async function refuseDone(...reminders: Reminder[]) {
  await open([electrician, tap]);
  api.markReminderDone.mockResolvedValueOnce(refused);
  serverHas(...reminders);
  await press(button('Call the electrician', 'Done, Call the electrician'));
}

test('a refusal of a press that is offered no more stands in the closed row of the change', async () => {
  await refuseDone(tap, comingElectrician);
  expect(rowsUnder('Coming up')).toEqual(['Call the electrician']);
  expect(offers('Call the electrician')).toEqual([]);
  const alert = within(row('Call the electrician')).getByRole('alert');
  expect(alert.textContent).toBe(CHANGED);
  expect(alert.querySelector('svg')).not.toBeNull();
  expect(alerts()).toEqual([CHANGED]);
  expect(say).not.toHaveBeenCalled();

  // A look that brings nothing new leaves it, and the next press in the row takes it away.
  await look([tap, comingElectrician]);
  expect(alerts()).toEqual([CHANGED]);
  await pass(400);
  await press(opener('Call the electrician'));
  expect(alerts()).toEqual([CHANGED]);
  await pass(400);
  hold(api.deleteReminder);
  await press(button('Call the electrician', 'Delete'));
  expect(alerts()).toEqual([]);
});

test('a refusal for a time that is no longer the due one names no button', async () => {
  await refuseDone({ ...electrician, ...LATER }, tap);
  expect(alerts()).toEqual([CHANGED]);
});

test('that a reminder was changed goes once it is due for a later time', async () => {
  await refuseDone(tap, comingElectrician);
  await look([{ ...electrician, ...LATER }, tap]);
  expect(alerts()).toEqual([]);
});

test('that a reminder was changed goes with the next arrival', async () => {
  const { goTo } = await open([electrician]);
  api.markReminderDone.mockResolvedValue(refused);
  serverHas(comingElectrician);
  await press(button('Call the electrician', 'Done, Call the electrician'));
  expect(alerts()).toEqual([CHANGED]);
  await goTo({});
  expect(alerts()).toEqual([]);
});

test('a refusal for a reminder that is no longer in the list stands over it', async () => {
  const { goTo } = await open([electrician, tap], { reminderId: '1' });
  api.markReminderDone.mockResolvedValue(refused);
  serverHas(tap);
  await press(button('Call the electrician', 'Done, Call the electrician'));
  // In the place of the sentence that it is gone.
  expect(alerts()).toEqual([CHANGED]);
  expect(screen.getByRole('alert').compareDocumentPosition(row('Close the tap'))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  await goTo({});
  expect(alerts()).toEqual([]);
});

test('a refusal is judged by the newest list, also where that is not of its own read', async () => {
  await open([electrician, tap]);
  api.markReminderDone.mockResolvedValue(refused);
  const own = hold(api.readReminders);
  await press(button('Call the electrician', 'Done, Call the electrician'));
  await look([tap, comingElectrician]);
  await own(remindersList([electrician, tap]));
  expect(alerts()).toEqual([CHANGED]);
});

test('a refusal whose own read failed is judged by the next list', async () => {
  await open([electrician]);
  api.markReminderDone.mockResolvedValue(refused);
  api.readReminders.mockResolvedValue(noConnection);
  await press(button('Call the electrician', 'Done, Call the electrician'));
  expect(alerts()).toEqual(['The reminders did not load.', 'Not saved. Press Done to try again.']);
  await look([comingElectrician]);
  expect(alerts()).toEqual([CHANGED]);
});

test.each<[string, Answer<never>]>([
  ['no answer', noConnection],
  [
    'an error in front of the server',
    { ok: false, failure: { kind: 'refused', status: 502, sentence: '' } },
  ],
  [
    'an answer that cannot be read',
    { ok: false, failure: { kind: 'refused', status: 200, sentence: '' } },
  ],
])('%s does not say that nothing was saved once the list has a change', async (_, failure) => {
  await open([electrician]);
  api.markReminderDone.mockResolvedValue(failure);
  await press(button('Call the electrician', 'Done, Call the electrician'));
  expect(alerts()).toEqual(['Not saved. Press Done to try again.']);
  await look([comingElectrician]);
  expect(alerts()).toEqual([]);
  // The next time is not the one that was pressed.
  await look([{ ...electrician, ...LATER }]);
  expect(alerts()).toEqual([]);
});

test('a failure for an earlier due time does not stand at the next one', async () => {
  await open([electrician]);
  await press(button('Call the electrician', 'Done, Call the electrician'));
  expect(alerts()).toEqual(['Not saved. Press Done to try again.']);
  await look([{ ...electrician, ...LATER }]);
  expect(alerts()).toEqual([]);
});

test('a control that the owner left does not get the focus back from a new list', async () => {
  await open([electrician, plants]);
  await press(opener('Water the plants'));
  act(() => opener('Water the plants').blur());
  await look([electrician, plants, reminder('7')]);
  expect(document.activeElement).toBe(document.body);
  // Nor when its row goes.
  await look([electrician, reminder('7')]);
  expect(document.activeElement).toBe(document.body);
});

test('a button that goes leaves the focus in its row', async () => {
  await open([electrician, tap]);
  button('Call the electrician', 'Tomorrow, 09:00').focus();
  await look([{ ...electrician, snoozeLengths: ['30-minutes'] }, tap]);
  expect(document.activeElement).toBe(button('Call the electrician', 'Done, Call the electrician'));
});

test('a control keeps the focus while the window has none', async () => {
  await open([electrician, tap]);
  const done = button('Call the electrician', 'Done, Call the electrician');
  done.focus();
  // The browser tells it so, and the control stays the active one.
  fireEvent.blur(done);
  await look([tap, doneElectrician]);
  expect(document.activeElement).toBe(button('Close the tap', 'Done, Close the tap'));
});

test('a login that ended at a press is told over the list alone', async () => {
  await open([electrician]);
  api.markReminderDone.mockResolvedValue(loginEnded);
  api.readReminders.mockResolvedValue(loginEnded);
  await press(button('Call the electrician', 'Done, Call the electrician'));
  expect(onLoginEnded).toHaveBeenCalled();
  expect(screen.getAllByRole('alert').map(({ textContent }) => textContent)).toEqual([
    'Your login has ended.',
  ]);
  // It came back in another tab, and the press never reached the server.
  await look([comingElectrician]);
  expect(alerts()).toEqual([CHANGED]);
});

test('a press during the rest does nothing, and starts the rest anew', async () => {
  await open([electrician, tap]);
  serverHas(tap, doneElectrician);
  api.markReminderDone.mockResolvedValue({
    ok: true,
    value: { reminder: doneElectrician, wasDoneAlready: false },
  });
  await press(button('Call the electrician', 'Done, Call the electrician'));
  for (let taps = 0; taps < 5; taps += 1) {
    await pass(399);
    await press(button('Close the tap', 'Done, Close the tap'));
    await press(opener('Call the electrician'));
  }
  expect(api.markReminderDone).toHaveBeenCalledOnce();
  expect(opener('Call the electrician').getAttribute('aria-expanded')).toBe('false');
  await pass(400);
  await press(button('Close the tap', 'Done, Close the tap'));
  expect(api.markReminderDone).toHaveBeenCalledTimes(2);
});

test('no press counts right after the list came, after a notice over it, or after a row opened', async () => {
  await open([electrician, plants]);
  await press(opener('Water the plants'));
  await press(button('Water the plants', 'Delete'));
  await pass(400);
  api.readReminders.mockResolvedValue(noConnection);
  act(() => void window.dispatchEvent(new Event('focus')));
  await pass(0);
  await press(button('Water the plants', 'Delete'));
  expect(api.deleteReminder).not.toHaveBeenCalled();
});

test('right after the first list no press counts', async () => {
  serverHas(electrician);
  render(<Reminders place={{}} />);
  await pass(0);
  await press(button('Call the electrician', 'Done, Call the electrician'));
  expect(api.markReminderDone).not.toHaveBeenCalled();
});

test('a list that is as before holds back no press', async () => {
  await open([electrician]);
  // The tap that brings the window back can be the press.
  act(() => void window.dispatchEvent(new Event('focus')));
  await pass(0);
  await press(button('Call the electrician', 'Done, Call the electrician'));
  expect(api.markReminderDone).toHaveBeenCalledOnce();
});

test.each<[string, Answer<{ reminder: Reminder; wasDoneAlready: boolean }>]>([
  ['done', { ok: true, value: { reminder: doneElectrician, wasDoneAlready: false } }],
  ['refused', refused],
  ['lost', noConnection],
])('left before the answer, nothing shows: %s', async (_, late) => {
  const { goTo } = await open([electrician]);
  const answer = hold(api.markReminderDone);
  await press(button('Call the electrician', 'Done, Call the electrician'));
  await goTo(undefined);
  const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
  elsewhere.focus();
  serverHas();
  await answer(late);
  expect(say).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(elsewhere);
});

test('back before the answer, the list there gets the change', async () => {
  const { goTo } = await open([electrician]);
  const answer = hold(api.markReminderDone);
  await press(button('Call the electrician', 'Done, Call the electrician'));
  await goTo(undefined);
  await goTo({});
  expect(rowsUnder('Due')).toEqual(['Call the electrician']);
  serverHas(doneElectrician);
  await answer({ ok: true, value: { reminder: doneElectrician, wasDoneAlready: false } });
  expect(screen.queryByRole('heading', { name: 'Due' })).toBeNull();
  expect(say).not.toHaveBeenCalled();
});

test('what was told goes with the next press and with the page', async () => {
  const { goTo } = await open([plants], { reminderId: '3' });
  const paused: Reminder = { ...plants, state: 'paused', nextWords: null };
  api.pauseReminder.mockResolvedValue({ ok: true, value: paused });
  api.resumeReminder.mockResolvedValue({ ok: true, value: plants });
  serverHas(paused);
  await press(button('Water the plants', 'Pause'));
  expect(line).toBe('Paused: Water the plants');
  await pass(400);
  const answer = hold(api.resumeReminder);
  await press(button('Water the plants', 'Resume'));
  expect(line).toBe('');
  await answer({ ok: true, value: plants });
  expect(line).toBe('Resumed: Water the plants');
  await goTo(undefined);
  expect(line).toBe('');
});

test('a held Enter presses nothing again', async () => {
  await open([electrician, plants]);
  const done = button('Call the electrician', 'Done, Call the electrician');
  expect(fireEvent.keyDown(done, { key: 'Enter', repeat: true })).toBe(false);
  expect(fireEvent.keyDown(done, { key: 'Enter' })).toBe(true);
  const closed = opener('Water the plants');
  expect(fireEvent.keyDown(closed, { key: 'Enter', repeat: true })).toBe(false);
});

test('a lost answer brings no notice of the list, and goes once a look shows the change', async () => {
  await open([plants], { reminderId: '3' });
  api.readReminders.mockResolvedValue(noConnection);
  await press(button('Water the plants', 'Pause'));
  expect(screen.getAllByRole('alert').map(({ textContent }) => textContent)).toEqual([
    'Not saved. Press Pause to try again.',
  ]);
  serverHas({ ...plants, state: 'paused', nextWords: null });
  act(() => void window.dispatchEvent(new Event('focus')));
  await pass(0);
  expect(offers('Water the plants')).toEqual(['Resume', 'Delete']);
  expect(screen.queryByRole('alert')).toBeNull();
});

test('the status line has codes for what turns the words', async () => {
  const words = 'Pays \u202Eeht rent';
  const paused: Reminder = { ...plants, words, state: 'paused', nextWords: null };
  await open([{ ...plants, words }], { reminderId: '3' });
  api.pauseReminder.mockResolvedValue({ ok: true, value: paused });
  serverHas(paused);
  await press(screen.getByRole('button', { name: 'Pause' }));
  expect(line).toBe('Paused: Pays [U+202E]eht rent');
});

test('Resume in the place of Pause keeps the focus', async () => {
  const due: Reminder = { ...electrician, repeat: 'day', nextWords: 'Fri 1 Jan 2027, 18:00' };
  await open([due, tap]);
  api.pauseReminder.mockResolvedValue({ ok: true, value: { ...due, nextWords: null } });
  serverHas({ ...due, nextWords: null }, tap);
  await press(button('Call the electrician', 'Pause'));
  expect(document.activeElement).toBe(button('Call the electrician', 'Resume'));
});

test('the focus goes to the nearest row that is left, act after act', async () => {
  const deleted = (one: Reminder): Reminder => ({ ...one, state: 'deleted', goneOnWords: 'Soon' });
  await open([electrician, tap, plants], { reminderId: '3' });
  for (const one of [plants, electrician, tap]) {
    api.deleteReminder.mockResolvedValueOnce({ ok: true, value: deleted(one) });
  }
  serverHas(electrician, tap);
  await press(button('Water the plants', 'Delete'));
  expect(document.activeElement).toBe(button('Close the tap', 'Done, Close the tap'));
  await pass(400);
  serverHas(tap, deleted(electrician));
  await press(button('Call the electrician', 'Delete'));
  expect(document.activeElement).toBe(button('Close the tap', 'Done, Close the tap'));
  await pass(400);
  // Now over the ended one, which it was not at first.
  serverHas(deleted(electrician), deleted(tap));
  await press(button('Close the tap', 'Delete'));
  expect(document.activeElement).toBe(opener('Call the electrician'));
});

test('the only row takes its focus along', async () => {
  await open([electrician]);
  api.markReminderDone.mockResolvedValue({
    ok: true,
    value: { reminder: doneElectrician, wasDoneAlready: false },
  });
  serverHas(doneElectrician);
  await press(button('Call the electrician', 'Done, Call the electrician'));
  expect(document.activeElement).toBe(opener('Call the electrician'));
});

test('no press counts right after the page says that a reminder is gone', async () => {
  const { goTo } = await open([electrician]);
  const answer = hold(api.readReminders);
  await goTo({ reminderId: '9' });
  await pass(400);
  await answer(remindersList([electrician]));
  await press(button('Call the electrician', 'Done, Call the electrician'));
  expect(api.markReminderDone).not.toHaveBeenCalled();
});

test('the first list brings the row of the address into view, and no later one does', async () => {
  const answer = hold(api.readReminders);
  // Without StrictMode, which would read a second time.
  render(<Reminders place={place} />);
  await answer(remindersList([plants, tablet]));
  expect(scrollIntoView.mock.contexts).toEqual([row('Take the vitamin tablet')]);
  scrollIntoView.mockClear();
  await look([plants, { ...tablet, words: 'Later' }]);
  await look([plants]);
  await look([plants, tablet]);
  expect(scrollIntoView).not.toHaveBeenCalled();
});

test('after an arrival whose read failed no later read moves the list', async () => {
  const { goTo } = await open([plants, tablet]);
  api.readReminders.mockResolvedValue(noConnection);
  await goTo(place);
  expect(scrollIntoView.mock.contexts.at(-1)).toBe(row('Take the vitamin tablet'));
  scrollIntoView.mockClear();
  await look([plants, tablet]);
  expect(scrollIntoView).not.toHaveBeenCalled();
});

test('the place of a row counts in the list as it is by then', async () => {
  const deleted: Reminder = { ...plants, state: 'deleted', goneOnWords: 'Soon' };
  await open([electrician, tap, plants], { reminderId: '3' });
  serverHas(tap, plants, doneElectrician);
  act(() => void window.dispatchEvent(new Event('focus')));
  await pass(400);
  await pass(400);
  api.deleteReminder.mockResolvedValue({ ok: true, value: deleted });
  serverHas(tap, doneElectrician, deleted);
  await press(button('Water the plants', 'Delete'));
  // It stood under this one as the page came.
  expect(document.activeElement).toBe(opener('Call the electrician'));
});

test('a row that the owner opened meanwhile keeps the list of the arrival where it is', async () => {
  const { goTo } = await open([plants, tablet]);
  const answer = hold(api.readReminders);
  await goTo(place);
  await pass(400);
  await press(opener('Water the plants'));
  scrollIntoView.mockClear();
  await answer(remindersList([plants, tablet]));
  expect(scrollIntoView).not.toHaveBeenCalled();
});
