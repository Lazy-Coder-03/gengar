import { act, fireEvent, render, screen } from '@testing-library/react';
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
} from './reminders-api-fake.ts';
import { RemindersPage } from './reminders-page.tsx';
import type { Reminder } from './reminders-types.ts';
import { useReminders } from './use-reminders.ts';

const fern = reminder('9', { words: 'Repot the fern' });
const TAP: RemindersPlace = { reminderId: '1', isFromTap: true };

let api: ReturnType<typeof createRemindersApiFake>;
const say = vi.fn();
const noteForm = vi.fn();
const formStep = { add: vi.fn(), leave: vi.fn() };

beforeEach(() => {
  vi.useFakeTimers();
  api = createRemindersApiFake();
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

function Reminders({ place }: { place: RemindersPlace | undefined }) {
  const { retry, ...reminders } = useReminders(api, place, () => {});
  if (!place) return null;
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
      takeBack={() => {}}
      noteForm={noteForm}
      noteSetting={() => {}}
      hasLoginEnded={false}
      formStep={formStep}
    />
  );
}

/** What has changed is drawn first, since the pause of the page runs from there. */
async function passPause() {
  await act(() => vi.advanceTimersByTimeAsync(0));
  await act(() => vi.advanceTimersByTimeAsync(400));
}

function serverHas(...reminders: Reminder[]) {
  api.readReminders.mockResolvedValue(remindersList(reminders));
}

/** At the list, with a way to another place, after which the pause of the page is over. */
async function open() {
  serverHas(electrician, plants);
  const app = (at: RemindersPlace | undefined) => (
    <StrictMode>
      <Reminders place={at} />
    </StrictMode>
  );
  const view = render(app({}));
  await passPause();
  return async function goTo(at: RemindersPlace | undefined) {
    view.rerender(app(at));
    await passPause();
  };
}

async function press(name: string) {
  const button = screen.getByRole('button', { name });
  button.focus();
  fireEvent.click(button);
  await passPause();
}

function form() {
  return screen.queryByRole('form');
}

function words() {
  return screen.getByRole<HTMLInputElement>('textbox', { name: 'What' });
}

function type(text: string) {
  fireEvent.change(words(), { target: { value: text } });
}

/** Until the test gives the answer. */
function hold(route: 'createReminder' | 'changeReminder') {
  const { promise, resolve } =
    Promise.withResolvers<Awaited<ReturnType<(typeof api)['createReminder']>>>();
  api[route].mockReturnValueOnce(promise);
  return async (answer: Awaited<typeof promise>) => {
    resolve(answer);
    await passPause();
  };
}

test('a tap over a form shows the row, and its button brings back what was typed', async () => {
  const goTo = await open();
  await press('New reminder');
  type('Repot the fern');
  await goTo({ ...TAP });
  expect(form()).toBeNull();
  const row = screen.getByText('Call the electrician').closest('li');
  expect(row?.dataset.isMarked).toBe('true');
  expect(document.activeElement).toBe(row);
  // A login that ends now would still drop the text.
  expect(noteForm).toHaveBeenLastCalledWith(true);

  // Also after the way back to the list.
  await goTo({});
  expect(screen.queryByRole('button', { name: 'New reminder' })).toBeNull();
  const button = screen.getByRole('button', { name: 'Go on with the new reminder' });
  expect(button.closest<HTMLElement>('.page-views-row')?.dataset.stays).toBe('true');
  await press('Go on with the new reminder');
  expect(words().value).toBe('Repot the fern');
  expect(document.activeElement).toBe(words());
  expect(formStep.add).toHaveBeenCalledTimes(2);

  api.createReminder.mockResolvedValue({ ok: true, value: fern });
  serverHas(electrician, plants, fern);
  await press('Set reminder');
  expect(api.createReminder).toHaveBeenCalledOnce();
  expect(form()).toBeNull();
  expect(say).toHaveBeenLastCalledWith('Reminder set: Repot the fern, Mon 4 Jan 2027, 09:00');
  expect(noteForm).toHaveBeenLastCalledWith(false);
  await press('New reminder');
  expect(words().value).toBe('');
});

test('each form that a tap laid aside is kept, whatever form is opened meanwhile', async () => {
  const goTo = await open();
  await press('Water the plants');
  const edits = () => screen.getAllByRole('button', { name: 'Edit' });
  fireEvent.click(edits()[1] as HTMLElement);
  await passPause();
  type('Water the fern');
  await goTo({ ...TAP });

  // The due row of the tap has its own.
  fireEvent.click(edits()[0] as HTMLElement);
  await passPause();
  expect(words().value).toBe('Call the electrician');
  type('Call the plumber');
  await press('Cancel');
  fireEvent.click(edits()[0] as HTMLElement);
  await passPause();
  // Cancel drops what was typed, as always.
  expect(words().value).toBe('Call the electrician');
  await press('Cancel');

  await press('Water the plants');
  // Only its own row says so.
  expect(edits()).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'New reminder' })).toBeDefined();
  await press('Go on with Edit');
  expect(words().value).toBe('Water the fern');
  await press('Cancel');
  expect(edits()).toHaveLength(2);
});

/** The form with its press on the way, over which a tap then opens the row. */
async function tapOverPress() {
  const goTo = await open();
  await press('New reminder');
  type('Repot the fern');
  const answer = hold('createReminder');
  await press('Set reminder');
  await goTo({ ...TAP });
  return { goTo, answer };
}

/** What the strip says, with its blanks as they are read. */
function strip() {
  return document.querySelector('.reminders-page-strip')?.textContent?.replaceAll('\u00a0', ' ');
}

/** With a body where the server itself gave it. */
function refusal(body: object | undefined) {
  const sentence = 'Not saved: the time has passed.';
  return { ok: false, failure: { kind: 'refused', status: 400, sentence, body } } as const;
}

const LOST = 'It is not known whether this was saved: Repot the fern';
const SET = 'Reminder set: Repot the fern, Mon 4 Jan 2027, 09:00';

test.each(['at the row', 'at the list'])(
  'a save that is answered after the tap is told %s, as after Back',
  async (where) => {
    const { goTo, answer } = await tapOverPress();
    if (where === 'at the list') await goTo({});
    const before = document.activeElement;
    serverHas(electrician, plants, fern);
    await answer({ ok: true, value: fern });
    expect(strip()).toBe(SET);
    expect(say.mock.calls).toEqual([[SET]]);
    expect(document.activeElement).toBe(before);
    expect(formStep.leave).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Repot the fern' })).toBeDefined();
    expect(noteForm).toHaveBeenLastCalledWith(false);
    await press('New reminder');
    expect(words().value).toBe('');
  },
);

test('the button of a laid aside reminder keeps the focus once its save is answered', async () => {
  const { answer } = await tapOverPress();
  const button = screen.getByRole('button', { name: 'Go on with the new reminder' });
  button.focus();
  serverHas(electrician, plants, fern);
  await answer({ ok: true, value: fern });
  expect(screen.getByRole('button', { name: 'New reminder' })).toBe(button);
  expect(document.activeElement).toBe(button);
});

test.each(['at the row', 'at the list'])(
  'a save that fails after the tap is told %s, and the form keeps the text',
  async (where) => {
    const { goTo, answer } = await tapOverPress();
    if (where === 'at the list') await goTo({});
    const readsBefore = api.readReminders.mock.calls.length;
    await answer(noConnection);
    const alert = screen.getByRole('alert');
    expect(alert.closest('.reminders-page-strip')).not.toBeNull();
    expect(strip()).toBe(LOST);
    // The list then shows whether it was saved.
    expect(api.readReminders).toHaveBeenCalledTimes(readsBefore + 1);
    await press('Go on with the new reminder');
    expect(words().value).toBe('Repot the fern');
    expect(screen.getByRole('alert').textContent).toContain('Whether it was saved is not known.');
    expect(strip()).toBeUndefined();

    // The same one, so that it is not set twice.
    api.createReminder.mockResolvedValue({ ok: true, value: fern });
    await press('Set reminder');
    const [first, second] = api.createReminder.mock.calls.map(([wish]) => wish.createId);
    expect(second).toBe(first);
  },
);

test('a change that the server refused after the tap is told with its new words', async () => {
  const goTo = await open();
  await press('Water the plants');
  fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1] as HTMLElement);
  await passPause();
  type('Water the fern');
  const answer = hold('changeReminder');
  await press('Save changes');
  await goTo({ ...TAP });
  await answer(refusal({}));
  expect(strip()).toBe('Not saved: Water the fern');
});

test.each<[string, Awaited<ReturnType<(typeof api)['createReminder']>>, string]>([
  ['a login that ended', loginEnded, LOST],
  ['a refusal by something in front of the server', refusal(undefined), LOST],
  ['a refusal by the server', refusal({}), 'Not saved: Repot the fern'],
])('after a lost answer, %s is told as the form tells it', async (_name, failed, told) => {
  const goTo = await open();
  await press('New reminder');
  type('Repot the fern');
  api.createReminder.mockResolvedValueOnce(noConnection);
  await press('Set reminder');
  const answer = hold('createReminder');
  await press('Set reminder');
  await goTo({ ...TAP });
  await answer(failed);
  expect(strip()).toBe(told);
});

test('what the strip told of a form goes with the next press and at another address', async () => {
  const { goTo, answer } = await tapOverPress();
  await answer(noConnection);
  expect(strip()).toBe(LOST);
  const done = { reminder: electrician, wasDoneAlready: false };
  api.markReminderDone.mockResolvedValue({ ok: true, value: done });
  await press('Done, Call the electrician');
  expect(strip()).toBe('Done: Call the electrician');

  await goTo({});
  expect(strip()).toBeUndefined();
});

test.each([
  ['failed', noConnection, LOST],
  ['saved', { ok: true, value: fern } as const, SET],
])('a form that Back closed after a tap is told of once, %s', async (_name, given, told) => {
  const { answer } = await tapOverPress();
  await press('Go on with the new reminder');
  // As Back does it.
  act(() => formStep.add.mock.lastCall?.[0]());
  serverHas(electrician, plants, fern);
  await answer(given);
  expect(strip()).toBe(told);
});

test('what failed in sight is told in the form alone, also after Cancel', async () => {
  const { answer } = await tapOverPress();
  await press('Go on with the new reminder');
  await answer(noConnection);
  expect(screen.getByRole('alert').textContent).toContain('Whether it was saved is not known.');
  await press('Cancel');
  expect(strip()).toBeUndefined();
});

test('once the page is left nothing is told of a form', async () => {
  const { goTo, answer } = await tapOverPress();
  await goTo(undefined);
  serverHas(electrician, plants, fern);
  await answer({ ok: true, value: fern });
  expect(say).not.toHaveBeenCalled();
});

test('a form that is brought back while its press waits ends as any other', async () => {
  const goTo = await open();
  await press('New reminder');
  type('Repot the fern');
  const answer = hold('createReminder');
  await press('Set reminder');
  await goTo({ ...TAP });
  await press('Go on with the new reminder');
  serverHas(electrician, plants, fern);
  await answer({ ok: true, value: fern });
  expect(form()).toBeNull();
  expect(formStep.leave).toHaveBeenCalledOnce();
  const row = screen.getByRole('button', { name: 'Repot the fern' });
  expect(row.getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement).toBe(row);
});

test('any other step lays the form aside too, and drops one in which nothing was changed', async () => {
  const goTo = await open();
  await press('New reminder');
  type('Repot the fern');
  await goTo({ ...TAP });
  await goTo({ reminderId: '3' });
  await press('Go on with the new reminder');
  expect(words().value).toBe('Repot the fern');
  await goTo({});
  expect(noteForm).toHaveBeenLastCalledWith(true);
  await press('Go on with the new reminder');
  expect(words().value).toBe('Repot the fern');
  type('');
  await goTo({});
  expect(noteForm).toHaveBeenLastCalledWith(false);
  expect(screen.getByRole('button', { name: 'New reminder' })).toBeDefined();
});

test('a form that was sent without a change is kept for what came of it', async () => {
  const goTo = await open();
  serverHas(plants);
  await goTo({ reminderId: '3' });
  await press('Edit');
  const answer = hold('changeReminder');
  await press('Save changes');
  await goTo({ ...TAP });
  await answer(noConnection);
  expect(noteForm).toHaveBeenLastCalledWith(true);
  await goTo({ reminderId: '3' });
  await press('Go on with Edit');
  expect(form()).not.toBeNull();
});

test('a second tap keeps the form too, and ends with the page', async () => {
  const goTo = await open();
  await press('New reminder');
  type('Repot the fern');
  await goTo({ ...TAP });
  await goTo({ ...TAP });
  expect(noteForm).toHaveBeenLastCalledWith(true);
  await goTo(undefined);
  expect(noteForm).toHaveBeenLastCalledWith(false);
});

test('where the row of a tap is gone, what scrolls takes the focus from the form', async () => {
  const goTo = await open();
  await press('New reminder');
  type('Repot the fern');
  await goTo({ reminderId: '8', isFromTap: true });
  expect(screen.getByRole('alert').textContent).toBe('This reminder is gone.');
  // A browser takes it from the unseen field only a frame later, and then to nothing.
  expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Reminders' }));
});
