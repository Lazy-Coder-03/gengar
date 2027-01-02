import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { RemindersPlace } from './chat-address.ts';
import { loginEnded, noConnection } from './memories-api-fake.ts';
import {
  createRemindersApiFake,
  electrician,
  plants,
  reminder,
  remindersList,
  tablet,
} from './reminders-api-fake.ts';
import { RemindersPage } from './reminders-page.tsx';
import type { Reminder } from './reminders-types.ts';
import type { Answer } from './types.ts';
import { useReminders } from './use-reminders.ts';

const LOST = 'Whether it was saved is not known. Press Set reminder again; it is not set twice.';
const PASSED = 'Not saved: this time has passed.';
const LOGIN = 'Your login has ended. Logging in again drops what you typed here.';
const fern = reminder('9', {
  words: 'Repot the fern',
  day: '2026-12-31',
  time: '19:00',
  nextWords: 'Thu 31 Dec 2026, 19:00',
});

let api: ReturnType<typeof createRemindersApiFake>;
let line: string; // the status line
const say = vi.fn((words: string) => {
  line = words;
});
const takeBack = vi.fn((words: string) => {
  if (line === words) line = '';
});
const noteForm = vi.fn();
let closeForm: () => void;
const formStep = {
  add: vi.fn((onBack: () => void) => {
    closeForm = onBack;
  }),
  leave: vi.fn(),
};
const onLoginEnded = vi.fn();
const reload = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  // 18:04 in Kolkata.
  vi.setSystemTime('2026-12-31T12:34:00Z');
  api = createRemindersApiFake();
  line = '';
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('location', { ...window.location, reload });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

function Reminders({ place }: { place: RemindersPlace | undefined }) {
  const { retry, ...reminders } = useReminders(api, place, onLoginEnded);
  if (!place) return <button type="button">Elsewhere</button>;
  return (
    <RemindersPage
      isInSight={true}
      isSwitched={false}
      onOpenView={() => {}}
      {...reminders}
      place={place}
      api={api}
      isReloading={false}
      onRetry={retry}
      say={say}
      takeBack={takeBack}
      noteForm={noteForm}
      noteSetting={() => {}}
      hasLoginEnded={false}
      formStep={formStep}
    />
  );
}

async function pass(milliseconds: number) {
  await act(() => vi.advanceTimersByTimeAsync(milliseconds));
}

function serverHas(...reminders: Reminder[]) {
  api.readReminders.mockResolvedValue(remindersList(reminders));
}

/** At the reminders, once the pause after the list came is over. */
async function open(reminders: Reminder[] = []) {
  serverHas(...reminders);
  const app = (at: RemindersPlace | undefined) => (
    <StrictMode>
      <Reminders place={at} />
    </StrictMode>
  );
  const view = render(app({}));
  await pass(0);
  await pass(400);
  return {
    async goTo(at: RemindersPlace | undefined) {
      view.rerender(app(at));
      await pass(0);
    },
  };
}

/** As the browser's Back over the form. */
function goBack() {
  act(() => closeForm());
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

async function press(pressed: HTMLElement) {
  pressed.focus();
  fireEvent.click(pressed);
  await pass(0);
}

async function openForm(reminders: Reminder[] = []) {
  const page = await open(reminders);
  await press(button('New reminder'));
  await pass(400);
  return page;
}

function field(name: string) {
  return screen.getByLabelText<HTMLInputElement | HTMLSelectElement>(name);
}

function type(name: string, value: string) {
  fireEvent.change(field(name), { target: { value } });
}

function values() {
  return ['What', 'Day', 'Time', 'Repeat'].map((name) => field(name).value);
}

function chosenDays() {
  const group = screen.queryByRole('group', { name: 'On' });
  if (!group) return undefined;
  const boxes = within(group).getAllByRole<HTMLInputElement>('checkbox');
  return boxes.filter(({ checked }) => checked).map((box) => box.getAttribute('aria-label'));
}

function isFormOpen() {
  return screen.queryByRole('form') !== null;
}

function region() {
  return screen.getByRole('group', { name: 'Reminders' });
}

function hold<Value>(route: { mockReturnValueOnce(answer: Promise<Answer<Value>>): unknown }) {
  const { promise, resolve } = Promise.withResolvers<Answer<Value>>();
  route.mockReturnValueOnce(promise);
  return async (answer: Answer<Value>) => {
    resolve(answer);
    await pass(0);
  };
}

function refusal(status: number, sentence: string, body?: object): Answer<never> {
  return { ok: false, failure: { kind: 'refused', status, sentence, body } };
}

const passed = refusal(400, PASSED, { error: PASSED });

test('the fields at first', async () => {
  await open([plants]);
  await press(button('New reminder'));
  expect(screen.getByRole('form', { name: 'New reminder' })).toBeDefined();
  expect(screen.queryByText('Water the plants')).toBeNull();
  expect(values()).toEqual(['', '2026-12-31', '19:00', 'none']);
  expect(document.activeElement).toBe(field('What'));
  expect(field('What')).toMatchObject({ required: true, maxLength: 200, type: 'text' });
  expect(field('Day')).toMatchObject({ required: true, type: 'date' });
  expect(field('Time')).toMatchObject({ required: true, type: 'time' });
  const choices = Array.from(field('Repeat').querySelectorAll('option'), (one) => one.text);
  expect(choices).toEqual([
    'Does not repeat',
    'Every day',
    'Every week',
    'Every month',
    'Every year',
  ]);
  expect(chosenDays()).toBeUndefined();
  const buttons = screen.getAllByRole('button').map(({ textContent }) => textContent);
  expect(buttons).toEqual(['Cancel', 'Set reminder']);
  // The list that said it is not there.
  expect(screen.getByText('Times are Kolkata time.')).toBeDefined();
});

test.each([
  ['2026-12-31T13:00:00Z', '2026-12-31', '19:00'],
  ['2026-12-31T13:00:01Z', '2026-12-31', '20:00'],
  ['2026-12-31T17:45:00Z', '2027-01-01', '00:00'],
])('at %s the next full hour half an hour away is %s, %s', async (now, day, time) => {
  await open();
  vi.setSystemTime(now);
  await press(button('New reminder'));
  expect(values().slice(1, 3)).toEqual([day, time]);
});

test.each<[string, Partial<Reminder>, string, string]>([
  ['Edit', {}, 'Edit', 'Save changes'],
  ['Set again', { state: 'deleted', goneOnWords: 'Soon' }, 'Set again', 'Set reminder'],
])('the form says what saving does to the mark: %s', async (_name, changes, act, saveWord) => {
  const words = `Water the plants ${'by the far window '.repeat(9)}\u202Etoday`;
  await open([{ ...plants, ...changes, words, madeBesideOtherText: true }]);
  await press(button(words.replace('\u202E', '[U+202E]')));
  await pass(400);
  await press(button(act));
  const hint = document.getElementById(field('What').getAttribute('aria-describedby') ?? '');
  expect(Array.from(hint?.children ?? [], ({ textContent }) => textContent)).toEqual([
    'Set beside text that is not yours. Its words are:',
    words.replace('\u202E', '[U+202E]'),
    `${saveWord} says that the words are right.`,
  ]);
});

test('a form of words that are the owner’s has no such line', async () => {
  await open([plants]);
  await press(button('Water the plants'));
  await pass(400);
  await press(button('Edit'));
  expect(field('What').hasAttribute('aria-describedby')).toBe(false);
  expect(screen.queryByText(/not yours/)).toBeNull();
});

test('On comes with Every week', async () => {
  await openForm();
  type('Repeat', 'week');
  expect(chosenDays()).toEqual(['Thursday']);
  const names = screen.getAllByRole('checkbox').map((box) => box.parentElement?.textContent);
  expect(names).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);

  // It goes with the day until the owner chooses.
  type('Day', '2027-01-03');
  expect(chosenDays()).toEqual(['Sunday']);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Monday' }));
  type('Day', '2027-01-05');
  expect(chosenDays()).toEqual(['Monday', 'Sunday']);
  type('Repeat', 'day');
  expect(chosenDays()).toBeUndefined();
  type('Repeat', 'week');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Sunday' }));

  type('What', 'Repot the fern');
  await press(button('Set reminder'));
  const wish = { words: 'Repot the fern', day: '2027-01-05', time: '19:00', repeat: 'week' };
  const createId = expect.stringMatching(/^[0-9a-f-]{36}$/);
  expect(api.createReminder).toHaveBeenCalledWith({ ...wish, weekDays: [1], createId });
});

test('the weekdays go in their order, and an empty day has none', async () => {
  await openForm();
  type('What', 'Repot the fern');
  type('Repeat', 'week');
  type('Day', '');
  expect(chosenDays()).toEqual([]);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Thursday' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Monday' }));
  type('Day', '2027-01-05');
  await press(button('Set reminder'));
  expect(api.createReminder.mock.calls[0]?.[0]).toMatchObject({ weekDays: [1, 4] });
});

test('weekdays are left out of any other repeat', async () => {
  await openForm();
  type('What', 'Repot the fern');
  type('Repeat', 'week');
  type('Repeat', 'month');
  await press(button('Set reminder'));
  expect(api.createReminder.mock.calls[0]?.[0]).toMatchObject({ repeat: 'month' });
  expect(api.createReminder.mock.calls[0]?.[0].weekDays).toBeUndefined();
});

test.each(['What', 'Day', 'Time'])('nothing is sent while %s is empty', async (name) => {
  await openForm();
  type('What', 'Repot the fern');
  type(name, '');
  await press(button('Set reminder'));
  expect(api.createReminder).not.toHaveBeenCalled();
  expect(button('Set reminder').getAttribute('aria-disabled')).toBe('false');
});

test('saved', async () => {
  await openForm([plants]);
  expect(noteForm).toHaveBeenLastCalledWith(true);
  type('What', 'Repot the fern');
  api.createReminder.mockResolvedValue({ ok: true, value: fern });
  serverHas(plants, fern);
  await press(button('Set reminder'));
  expect(isFormOpen()).toBe(false);
  expect(line).toBe('Reminder set: Repot the fern, Thu 31 Dec 2026, 19:00');
  const row = button('Repot the fern');
  expect(row.getAttribute('aria-expanded')).toBe('true');
  expect(button('Water the plants').getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(row);
  expect(document.querySelector('.reminders-page-strip')).toBeNull();
  expect(noteForm).toHaveBeenLastCalledWith(false);

  // A second tap of the same press closes nothing.
  await press(row);
  expect(row.getAttribute('aria-expanded')).toBe('true');
  // What was said goes, so that the same words are heard again.
  await pass(400);
  await press(button('New reminder'));
  expect(line).toBe('');
});

test('a saved one shows also when the list cannot be read', async () => {
  await openForm([plants]);
  type('What', 'Repot the fern');
  api.createReminder.mockResolvedValue({ ok: true, value: fern });
  api.readReminders.mockResolvedValue(noConnection);
  await press(button('Set reminder'));
  expect(button('Repot the fern').getAttribute('aria-expanded')).toBe('true');
  expect(button('Water the plants')).toBeDefined();
});

test.each([
  [electrician, 'Call the electrician, Thu 31 Dec 2026, 18:00'],
  [tablet, 'Take the vitamin tablet, Every day at 09:00'],
])('what is said has the time that the row shows: $words', async (stored, said) => {
  await openForm();
  type('What', stored.words);
  api.createReminder.mockResolvedValue({ ok: true, value: stored });
  serverHas(stored);
  await press(button('Set reminder'));
  expect(line).toBe(`Reminder set: ${said}`);
});

test("the server's sentence", async () => {
  await openForm();
  type('What', 'Repot the fern');
  type('Day', '2026-12-30');
  type('Repeat', 'week');
  api.createReminder.mockResolvedValue(passed);
  await press(button('Set reminder'));
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toBe(PASSED);
  expect(alert.querySelector('svg')).not.toBeNull();
  const order = alert.compareDocumentPosition(button('Cancel'));
  expect(order).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(alert.scrollIntoView).toHaveBeenCalled();
  expect(values()).toEqual(['Repot the fern', '2026-12-30', '19:00', 'week']);
  expect(chosenDays()).toEqual(['Wednesday']);
  expect(document.activeElement).toBe(button('Set reminder'));

  // The buttons have moved, so a double tap does nothing more.
  await press(button('Cancel'));
  await press(button('Set reminder'));
  expect(api.createReminder).toHaveBeenCalledOnce();
  expect(isFormOpen()).toBe(true);
  // The same sentence once more is a new alert.
  await pass(400);
  await press(button('Set reminder'));
  expect(api.createReminder).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('alert')).not.toBe(alert);
});

test('a refusal of something before the server has no sentence of its own', async () => {
  await openForm();
  type('What', 'Repot the fern');
  api.createReminder.mockResolvedValue(refusal(403, 'The server answered 403'));
  await press(button('Set reminder'));
  expect(screen.getByRole('alert').textContent).toBe('Not saved. Press Set reminder to try again.');
});

test.each([
  ['no answer', noConnection],
  ['an error of the server', refusal(500, 'Broken', { error: 'Broken' })],
  ['an answer that cannot be read', refusal(201, 'The server answered 201')],
])('a second press after a lost answer: %s', async (_, lost) => {
  await openForm();
  type('What', 'Repot the fern');
  api.createReminder.mockResolvedValueOnce(lost);
  await press(button('Set reminder'));
  expect(screen.getByRole('alert').textContent).toBe(LOST);
  await pass(400);
  api.createReminder.mockResolvedValue({ ok: true, value: fern });
  await press(button('Set reminder'));
  const [first, second] = api.createReminder.mock.calls;
  expect(second).toEqual(first);
  expect(api.changeReminder).not.toHaveBeenCalled();
  expect(isFormOpen()).toBe(false);
});

test('what was changed after a lost answer is saved over what the server had kept', async () => {
  await openForm();
  type('What', 'Repot the fern');
  await press(button('Set reminder'));
  await pass(400);
  type('What', ' Repot the palm ');
  type('Time', '20:00');
  // The server knows the createId, and gives what it made with it.
  api.createReminder.mockResolvedValue({ ok: true, value: fern });
  const palm = { ...fern, words: 'Repot the palm', nextWords: 'Thu 31 Dec 2026, 20:00' };
  api.changeReminder.mockResolvedValue({ ok: true, value: palm });
  serverHas(palm);
  await press(button('Set reminder'));
  const [first, second] = api.createReminder.mock.calls;
  expect(second?.[0].createId).toBe(first?.[0].createId);
  const wish = { words: ' Repot the palm ', day: '2026-12-31', time: '20:00', repeat: 'none' };
  expect(api.changeReminder).toHaveBeenCalledExactlyOnceWith('9', wish);
  expect(line).toBe('Reminder set: Repot the palm, Thu 31 Dec 2026, 20:00');
});

test('one that was deleted after a lost answer is set again', async () => {
  await openForm();
  type('What', 'Repot the fern');
  await press(button('Set reminder'));
  await pass(400);
  const deleted: Reminder = { ...fern, state: 'deleted', goneOnWords: 'Thu 7 Jan 2027, 18:04' };
  api.createReminder.mockResolvedValue({ ok: true, value: deleted });
  api.changeReminder.mockResolvedValue({ ok: true, value: fern });
  await press(button('Set reminder'));
  expect(api.changeReminder).toHaveBeenCalledOnce();
  expect(line).toBe('Reminder set: Repot the fern, Thu 31 Dec 2026, 19:00');
});

test.each<[string, Reminder['repeat'], () => void]>([
  ['the time', 'none', () => type('Time', '20:00')],
  ['the day', 'none', () => type('Day', '2027-01-04')],
  ['the repeat', 'none', () => type('Repeat', 'day')],
  ['a weekday', 'week', () => fireEvent.click(screen.getByRole('checkbox', { name: 'Monday' }))],
])('%s alone that was changed after a lost answer is saved too', async (_, repeat, change) => {
  await openForm();
  type('What', 'Repot the fern');
  type('Repeat', repeat);
  await press(button('Set reminder'));
  await pass(400);
  change();
  const kept: Reminder = { ...fern, repeat, weekDays: repeat === 'week' ? [4] : null };
  api.createReminder.mockResolvedValue({ ok: true, value: kept });
  await press(button('Set reminder'));
  expect(api.changeReminder).toHaveBeenCalledOnce();
  expect(isFormOpen()).toBe(true);
});

test('blanks around the words are no change, as the server drops them', async () => {
  await openForm();
  type('What', ' Repot the fern ');
  await press(button('Set reminder'));
  await pass(400);
  api.createReminder.mockResolvedValue({ ok: true, value: fern });
  await press(button('Set reminder'));
  expect(api.changeReminder).not.toHaveBeenCalled();
  expect(isFormOpen()).toBe(false);
});

test('Cancel after a lost answer and a refusal still reads the list', async () => {
  await openForm();
  type('What', 'Repot the fern');
  await press(button('Set reminder'));
  await pass(400);
  api.createReminder.mockResolvedValue(passed);
  await press(button('Set reminder'));
  await pass(400);
  const readsBefore = api.readReminders.mock.calls.length;
  await press(button('Cancel'));
  expect(api.readReminders).toHaveBeenCalledTimes(readsBefore + 1);
});

test('a login that ends after a lost answer leaves open whether it was saved', async () => {
  await openForm();
  type('What', 'Repot the fern');
  await press(button('Set reminder'));
  await pass(400);
  api.createReminder.mockResolvedValue(loginEnded);
  await press(button('Set reminder'));
  expect(screen.getByRole('alert').textContent).toBe(LOST);
});

test('while the next press waits the sentence keeps its room, and no field changes', async () => {
  await openForm();
  type('What', 'Repot the fern');
  type('Repeat', 'week');
  api.createReminder.mockResolvedValueOnce(passed);
  await press(button('Set reminder'));
  await pass(400);
  const answer = hold(api.createReminder);
  await press(button('Set reminder'));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText(PASSED).closest('[data-waiting]')).not.toBeNull();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Monday' }));
  expect(chosenDays()).toEqual(['Thursday']);
  type('Repeat', 'day');
  expect(field('Repeat').value).toBe('week');
  await answer(passed);
  expect(screen.getByRole('alert').hasAttribute('data-waiting')).toBe(false);
});

test('an ended login says what logging in drops, until it is back', async () => {
  await openForm([plants]);
  type('What', 'Repot the fern');
  api.createReminder.mockResolvedValue(loginEnded);
  api.readReminders.mockResolvedValue(loginEnded);
  await press(button('Set reminder'));
  expect(screen.getByRole('alert').textContent).toBe(LOGIN);
  expect(field('What').value).toBe('Repot the fern');
  expect(onLoginEnded).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
  fireEvent.click(button('Log in again'));
  expect(reload).toHaveBeenCalledOnce();

  serverHas(plants);
  act(() => void window.dispatchEvent(new Event('focus')));
  await pass(0);
  expect(screen.getByRole('alert').textContent).toBe('Not saved. Press Set reminder to try again.');
  expect(screen.queryByRole('button', { name: 'Log in again' })).toBeNull();
});

test('a read that finds the login ended says so in the form, and one that fails does not', async () => {
  await openForm([plants]);
  type('What', 'Repot the fern');
  api.readReminders.mockResolvedValue(noConnection);
  act(() => void window.dispatchEvent(new Event('focus')));
  await pass(0);
  expect(screen.queryByRole('alert')).toBeNull();
  api.readReminders.mockResolvedValue(loginEnded);
  act(() => void window.dispatchEvent(new Event('focus')));
  await pass(0);
  expect(screen.getByRole('alert').textContent).toBe(LOGIN);
});

test.each<[string, () => Promise<void>]>([
  ['Cancel', () => press(button('Cancel'))],
  [
    'Escape',
    async () => {
      fireEvent.keyDown(field('What'), { key: 'Escape' });
    },
  ],
])('%s leads back to the list and drops what was typed', async (_, leave) => {
  await openForm([plants]);
  const readsBefore = api.readReminders.mock.calls.length;
  type('What', 'Repot the fern');
  await leave();
  expect(isFormOpen()).toBe(false);
  expect(button('Water the plants')).toBeDefined();
  expect(document.activeElement).toBe(button('New reminder'));
  expect(noteForm).toHaveBeenLastCalledWith(false);
  expect(api.readReminders).toHaveBeenCalledTimes(readsBefore);
  // The second tap of a double tap opens nothing.
  await press(button('New reminder'));
  expect(isFormOpen()).toBe(false);
  await pass(400);
  await press(button('New reminder'));
  expect(field('What').value).toBe('');
});

test('Escape that ends the word of an input method keeps the form', async () => {
  await openForm();
  fireEvent.keyDown(field('What'), { key: 'Escape', isComposing: true });
  fireEvent.keyDown(field('What'), { key: 'Escape', keyCode: 229 });
  expect(isFormOpen()).toBe(true);
});

test('Cancel after a lost answer reads the list, and the next form is a new reminder', async () => {
  await openForm();
  type('What', 'Repot the fern');
  await press(button('Set reminder'));
  await pass(400);
  serverHas(fern);
  await press(button('Cancel'));
  expect(button('Repot the fern')).toBeDefined();
  await pass(400);
  await press(button('New reminder'));
  await pass(400);
  type('What', 'Repot the fern');
  await press(button('Set reminder'));
  const [first, second] = api.createReminder.mock.calls;
  expect(second?.[0].createId).not.toBe(first?.[0].createId);
});

test('the focus goes to New reminder over the list when the one in an empty list goes', async () => {
  await openForm();
  type('What', 'Repot the fern');
  await press(button('Set reminder'));
  await pass(400);
  const answer = hold(api.readReminders);
  await press(button('Cancel'));
  expect(document.activeElement).toBe(button('New reminder'));
  await answer(remindersList([fern]));
  expect(document.activeElement).toBe(button('New reminder'));
});

test("the browser's Back leads from the form to the place in the list", async () => {
  await open([plants]);
  await press(button('Water the plants'));
  await pass(400);
  region().scrollTop = 70;
  await press(button('New reminder'));
  type('What', 'Repot the fern');
  const readsBefore = api.readReminders.mock.calls.length;
  goBack();
  await pass(0);
  expect(isFormOpen()).toBe(false);
  expect(region().scrollTop).toBe(70);
  expect(document.activeElement).toBe(button('New reminder'));
  expect(button('Water the plants').getAttribute('aria-expanded')).toBe('true');
  // A press that was sent can have been saved.
  expect(api.readReminders).toHaveBeenCalledTimes(readsBefore + 1);
});

test('Cancel, Escape and saving leave the step of the form', async () => {
  await openForm([plants]);
  expect(formStep.add).toHaveBeenCalledOnce();
  expect(formStep.leave).not.toHaveBeenCalled();
  await press(button('Cancel'));
  expect(formStep.leave).toHaveBeenCalledTimes(1);
  await pass(400);
  await press(button('New reminder'));
  fireEvent.keyDown(field('What'), { key: 'Escape' });
  expect(formStep.leave).toHaveBeenCalledTimes(2);
  await pass(400);
  await press(button('New reminder'));
  await pass(400);
  type('What', 'Repot the fern');
  api.createReminder.mockResolvedValue({ ok: true, value: fern });
  await press(button('Set reminder'));
  expect(formStep.leave).toHaveBeenCalledTimes(3);
});

/** The strip holds the first word of the reminder on the line of what comes before it. */
function withPlainBlanks(shown: Element | null) {
  return shown?.textContent?.replaceAll('\u00a0', ' ');
}

/** A press that still waits when Back closes its form. */
async function goBackWhileSaving() {
  const page = await openForm([plants]);
  type('What', 'Repot the fern');
  const answer = hold(api.createReminder);
  await press(button('Set reminder'));
  goBack();
  await pass(0);
  return { ...page, answer };
}

test.each<[string, Answer<Reminder>, string]>([
  ['refused', passed, 'Not saved: Repot the fern'],
  ['lost', noConnection, 'It is not known whether this was saved: Repot the fern'],
])('a press that was %s after Back is told in the strip', async (_, failure, sentence) => {
  const { answer } = await goBackWhileSaving();
  expect(screen.queryByRole('alert')).toBeNull();
  const before = document.activeElement;
  await answer(failure);
  const alert = screen.getByRole('alert');
  expect(withPlainBlanks(alert)).toBe(sentence);
  expect(alert.querySelector('svg')).not.toBeNull();
  expect(alert.closest('.reminders-page-strip')).not.toBeNull();
  expect(line).toBe('');
  expect(document.activeElement).toBe(before);
  // It goes with the next press.
  await pass(400);
  await press(button('New reminder'));
  await pass(400);
  await press(button('Cancel'));
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a press with a lost answer after Back reads the list, which can have it', async () => {
  const { answer } = await goBackWhileSaving();
  serverHas(plants, fern);
  await answer(noConnection);
  expect(button('Repot the fern')).toBeDefined();
});

test('a press that was saved after Back is told in the strip and the status line', async () => {
  const { answer } = await goBackWhileSaving();
  const before = document.activeElement;
  serverHas(plants, fern);
  await answer({ ok: true, value: fern });
  const told = 'Reminder set: Repot the fern, Thu 31 Dec 2026, 19:00';
  expect(line).toBe(told);
  const strip = document.querySelector('.reminders-page-strip');
  expect(withPlainBlanks(strip)).toBe(told);
  expect(button('Repot the fern')).toBeDefined();
  expect(document.activeElement).toBe(before);
});

test.each<[string, RemindersPlace | undefined]>([
  ['another page', undefined],
  ['another address of the reminders', { reminderId: '3' }],
])('what comes of it after Back is not told at %s', async (_, to) => {
  const { answer, goTo } = await goBackWhileSaving();
  await goTo(to);
  await answer(passed);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(say).not.toHaveBeenCalled();
});

test('a new form ends what an earlier one still had to tell', async () => {
  const { answer } = await goBackWhileSaving();
  await pass(400);
  await press(button('New reminder'));
  await pass(400);
  await answer({ ok: true, value: fern });
  await press(button('Cancel'));
  expect(line).toBe('');
  expect(document.querySelector('.reminders-page-strip')).toBeNull();
});

test('while the first press waits no other counts, and after 200 ms the button says so', async () => {
  await openForm();
  type('What', 'Repot the fern');
  const answer = hold(api.createReminder);
  await press(button('Set reminder'));
  await press(button('Set reminder'));
  await press(button('Cancel'));
  fireEvent.keyDown(field('What'), { key: 'Escape' });
  expect(api.createReminder).toHaveBeenCalledOnce();
  expect(isFormOpen()).toBe(true);
  expect(field('What')).toMatchObject({ readOnly: true });
  await pass(200);
  expect(button('Saving').getAttribute('aria-disabled')).toBe('true');
  await answer(passed);
  expect(button('Set reminder')).toBeDefined();
  expect(field('What')).toMatchObject({ readOnly: false });
});

test('an answer that comes after the page is gone says nothing and moves no focus', async () => {
  const page = await openForm([plants]);
  type('What', 'Repot the fern');
  const answer = hold(api.createReminder);
  await press(button('Set reminder'));
  await page.goTo(undefined);
  expect(isFormOpen()).toBe(false);
  expect(noteForm).toHaveBeenLastCalledWith(false);
  const before = document.activeElement;
  const readsBefore = api.readReminders.mock.calls.length;
  serverHas(plants, fern);
  await answer({ ok: true, value: fern });
  expect(say).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(before);
  // The list has it all the same.
  expect(api.readReminders).toHaveBeenCalledTimes(readsBefore + 1);
});

test('an answer that comes after a step to another address is told there and moves no focus', async () => {
  const page = await openForm([plants]);
  type('What', 'Repot the fern');
  const answer = hold(api.createReminder);
  await press(button('Set reminder'));
  await page.goTo({ reminderId: '3' });
  expect(isFormOpen()).toBe(false);
  const before = document.activeElement;
  serverHas(plants, fern);
  await answer({ ok: true, value: fern });
  expect(noteForm).toHaveBeenLastCalledWith(false);
  expect(say).toHaveBeenLastCalledWith('Reminder set: Repot the fern, Thu 31 Dec 2026, 19:00');
  expect(document.activeElement).toBe(before);
  expect(button('Repot the fern').getAttribute('aria-expanded')).toBe('false');
});

test('a refusal that comes after a step to another address is told there, and the form has it', async () => {
  const page = await openForm([plants]);
  type('What', 'Repot the fern');
  const answer = hold(api.createReminder);
  await press(button('Set reminder'));
  await page.goTo({});
  await answer(passed);
  expect(screen.getByRole('alert').textContent?.replaceAll('\u00a0', ' ')).toBe(
    'Not saved: Repot the fern',
  );
  await pass(400);
  await press(button('Go on with the new reminder'));
  expect(screen.getByRole('alert').textContent).toBe(PASSED);
});

test('the Enter that opened the form and is still held sends nothing', async () => {
  await openForm();
  const isSentOn = fireEvent.keyDown(field('What'), { key: 'Enter', repeat: true });
  expect(isSentOn).toBe(false);
  expect(fireEvent.keyDown(field('What'), { key: 'Enter' })).toBe(true);
});

test('a press within 400 ms of the opening does not count', async () => {
  await open();
  await press(button('New reminder'));
  type('What', 'Repot the fern');
  // Steady taps are all meant for what stood there before.
  for (let taps = 0; taps < 3; taps += 1) {
    await press(button('Set reminder'));
    await pass(300);
  }
  expect(api.createReminder).not.toHaveBeenCalled();
});

test('the form begins at its top, and Cancel leads back to the place in the list', async () => {
  await open([plants]);
  region().scrollTop = 70;
  await press(button('New reminder'));
  expect(region().scrollTop).toBe(0);
  await pass(400);
  await press(button('Cancel'));
  expect(region().scrollTop).toBe(70);
});

test('New reminder ends the mark of the row that the address led to', async () => {
  const page = await open([plants]);
  await page.goTo({ reminderId: '3' });
  await pass(400);
  const isMarked = () => screen.getByRole('listitem').dataset.isMarked;
  expect(isMarked()).toBe('true');
  await press(button('New reminder'));
  await pass(400);
  await press(button('Cancel'));
  expect(isMarked()).toBe('false');
});

test('where the row is gone by then, what scrolls takes the focus', async () => {
  await openForm([plants]);
  type('What', 'Repot the fern');
  api.createReminder.mockResolvedValue({ ok: true, value: fern });
  await press(button('Set reminder'));
  expect(document.activeElement).toBe(region());

  await pass(400);
  await press(button('Water the plants'));
  await pass(400);
  await press(button('Edit'));
  serverHas(electrician);
  act(() => void window.dispatchEvent(new Event('focus')));
  await pass(400);
  await press(button('Cancel'));
  expect(document.activeElement).toBe(region());
});

test('without a reminder the quiet button stands under the sentence, and none in the row over it', async () => {
  await open();
  expect(region().textContent).toBe('RemindersLoopsNo reminders yet.New reminder');
  expect(button('New reminder').className).toContain('quiet-button');
});

test('over a list New reminder stands first', async () => {
  await open([plants]);
  expect(within(region()).getAllByRole('button')[0]).toBe(button('New reminder'));
  expect(button('New reminder').className).not.toContain('quiet-button');
});

test('the strip goes with the form, and its room is there again on return', async () => {
  await open([electrician, plants]);
  const done: Reminder = { ...electrician, state: 'done', goneOnWords: 'Thu 7 Jan 2027, 18:04' };
  api.markReminderDone.mockResolvedValue({
    ok: true,
    value: { reminder: done, wasDoneAlready: false },
  });
  serverHas(plants, done);
  await press(button('Done, Call the electrician'));
  const strip = () => document.querySelector('.reminders-page-strip');
  expect(strip()?.textContent).toContain('Call the electrician');
  await pass(400);
  await press(button('New reminder'));
  expect(strip()).toBeNull();
  expect(line).toBe('');
  await pass(400);
  await press(button('Cancel'));
  expect(strip()?.textContent).toBe('');
});

test('a press that is answered while the form is open writes nothing into the strip', async () => {
  await open([electrician, plants]);
  const answer = hold(api.markReminderDone);
  await press(button('Done, Call the electrician'));
  await press(button('New reminder'));
  await pass(400);
  const done: Reminder = { ...electrician, state: 'done', goneOnWords: 'Thu 7 Jan 2027, 18:04' };
  serverHas(plants, done);
  await answer({ ok: true, value: { reminder: done, wasDoneAlready: false } });
  expect(document.activeElement).toBe(field('What'));
  await pass(400);
  await press(button('Cancel'));
  expect(document.querySelector('.reminders-page-strip')).toBeNull();
});
