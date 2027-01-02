import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { LoopsPlace } from './chat-address.ts';
import { createLoopsApiFake, loop } from './loops-api-fake.ts';
import type { Loop } from './loops-types.ts';
import { loginEnded, noConnection } from './memories-api-fake.ts';
import { OneLoop } from './one-loop.tsx';
import type { Answer } from './types.ts';

const ended = { state: 'ended', stateLine: 'Ended' } as const;

let api: ReturnType<typeof createLoopsApiFake>;
let line: string; // the status line
const say = vi.fn((words: string) => {
  line = words;
});
const takeBack = vi.fn((words: string) => {
  if (line === words) line = '';
});
let goBack: () => void; // as the browser's Back over the form
const formStep = {
  add: vi.fn((onBack: () => void) => {
    goBack = onBack;
  }),
  leave: vi.fn(),
};
const noteForm = vi.fn();
const onLoginEnded = vi.fn();
const visit = { current: undefined };
const AT_LOOP: LoopsPlace = { loopId: '3' };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime('2027-01-01T04:50:00Z');
  api = createLoopsApiFake();
  api.readRuns.mockResolvedValue(ok({ runs: [], hasMore: false }));
  line = '';
  HTMLElement.prototype.scrollIntoView = vi.fn();
  // jsdom has none.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

function ok<Value>(value: Value): Answer<Value> {
  return { ok: true, value };
}

function refusal(status: number, sentence: string): Answer<never> {
  return { ok: false, failure: { kind: 'refused', status, sentence, body: { error: sentence } } };
}

async function pass(milliseconds: number) {
  await act(() => vi.advanceTimersByTimeAsync(milliseconds));
}

function serverHas(changes: Partial<Loop> = {}, id = '3') {
  api.readLoop.mockResolvedValue(ok(loop(id, changes)));
}

/** At the loop, or kept out of sight while the app is at another place. */
function page(loopId: string, place: LoopsPlace = loopId === '3' ? AT_LOOP : { loopId }) {
  return (
    <StrictMode>
      <OneLoop
        // As the app does it: another loop gets a page of its own.
        key={loopId}
        loopId={loopId}
        place={place}
        isInSight={place.loopId === loopId && place.runId === undefined}
        api={api}
        isReloading={false}
        hasLoginEnded={false}
        visit={visit}
        noteForm={noteForm}
        formStep={formStep}
        onLoginEnded={onLoginEnded}
        say={say}
        takeBack={takeBack}
        onOpenLoops={() => {}}
        onOpenRun={() => {}}
      />
    </StrictMode>
  );
}

/** The page of the loop, once the pause after it came is over. */
async function open(changes: Partial<Loop> = {}) {
  serverHas(changes);
  const view = render(page('3'));
  await pass(400);
  return view;
}

async function openForm(changes: Partial<Loop> = {}, word = 'Edit') {
  const view = await open(changes);
  await press(word);
  await pass(400);
  return view;
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

async function press(name: string) {
  const pressed = button(name);
  pressed.focus();
  fireEvent.click(pressed);
  await pass(0);
}

function field(name: string) {
  return screen.getByLabelText<HTMLInputElement>(name);
}

function type(name: string, value: string) {
  fireEvent.change(field(name), { target: { value } });
}

function isFormOpen() {
  return screen.queryByRole('form') !== null;
}

function region() {
  return screen.getByRole('group', { name: 'Loop' });
}

function hold(route: { mockReturnValueOnce(answer: Promise<Answer<Loop>>): unknown }) {
  const { promise, resolve } = Promise.withResolvers<Answer<Loop>>();
  route.mockReturnValueOnce(promise);
  return async (answer: Answer<Loop>) => {
    resolve(answer);
    await pass(0);
  };
}

test('Edit opens the form in the place of the loop, at its top', async () => {
  await open({ version: 4 });
  region().scrollTop = 70;
  await press('Edit');
  expect(screen.getByRole('form', { name: 'Edit loop' })).toBeDefined();
  expect(screen.queryByRole('heading', { name: 'Free disk space 3' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'All loops' })).toBeNull();
  expect(region().scrollTop).toBe(0);
  expect(document.activeElement).toBe(field('Name'));
  expect(noteForm).toHaveBeenLastCalledWith(true, '3');
  expect(formStep.add).toHaveBeenCalledOnce();
});

test('an edited loop shows with what was saved, from its top', async () => {
  await openForm({ version: 4 });
  const stored = loop('3', { name: 'Disk of the cellar', version: 5 });
  api.changeLoop.mockResolvedValue(ok(stored));
  serverHas(stored);
  type('Name', 'Disk of the cellar');
  region().scrollTop = 70;
  await press('Save changes');
  expect(api.changeLoop).toHaveBeenCalledWith('3', expect.objectContaining({ version: 4 }));
  expect(isFormOpen()).toBe(false);
  expect(screen.getByRole('heading', { name: 'Disk of the cellar' })).toBeDefined();
  expect(line).toBe('Saved: Disk of the cellar');
  expect(region().scrollTop).toBe(0);
  expect(document.activeElement).toBe(region());
  expect(noteForm).toHaveBeenLastCalledWith(false, '3');
  expect(formStep.leave).toHaveBeenCalledOnce();

  // The second tap of Save changes falls on what has just come.
  await press('Pause');
  await press('Edit');
  expect(api.pauseLoop).not.toHaveBeenCalled();
  expect(isFormOpen()).toBe(false);
  await pass(400);
  await press('Edit');
  expect(field('Name').value).toBe('Disk of the cellar');
  // What was said goes, so that the same words are heard again.
  expect(line).toBe('');
});

test('what is said of a loop that is set again promises no run while it is paused', async () => {
  const started = 'Loop started: Free disk space 3';
  const again = 'Set again: Free disk space 3. It stays paused until you press Resume.';
  const cases: [Loop['pauseReason'], string, string][] = [
    [null, 'Start loop', started],
    ['owner', 'Set again', again],
    ['failures', 'Set again', again],
    ['other_text', 'Set again', again],
  ];
  for (const [pauseReason, word, words] of cases) {
    await openForm({ ...ended, pauseReason }, 'Set again');
    const stored = loop('3', { pauseReason, state: pauseReason ? 'paused' : 'due' });
    api.setLoopAgain.mockResolvedValue(ok(stored));
    serverHas(stored);
    await press(word);
    expect(line, `${pauseReason}`).toBe(words);
    expect(button('Edit')).toBeDefined();
    cleanup();
  }
});

test('a name is said with codes for hidden characters', async () => {
  await openForm();
  api.changeLoop.mockResolvedValue(ok(loop('3', { name: 'Disk \u202Eof' })));
  await press('Save changes');
  expect(line).toBe('Saved: Disk [U+202E]of');
});

test.each<[string, () => void]>([
  ['Cancel', () => fireEvent.click(button('Cancel'))],
  ['Escape', () => fireEvent.keyDown(field('Name'), { key: 'Escape' })],
  ['Back', () => act(() => goBack())],
])('%s leads back to the place of the loop and drops what was typed', async (_, leave) => {
  await open();
  region().scrollTop = 70;
  await press('Edit');
  await pass(400);
  type('Name', 'Cellar');
  leave();
  expect(isFormOpen()).toBe(false);
  expect(region().scrollTop).toBe(70);
  expect(document.activeElement).toBe(button('Edit'));
  expect(noteForm).toHaveBeenLastCalledWith(false, '3');
  // The second tap of a double tap opens nothing and pauses nothing.
  await press('Edit');
  await press('Pause');
  expect(isFormOpen()).toBe(false);
  expect(api.pauseLoop).not.toHaveBeenCalled();
  await pass(400);
  await press('Edit');
  expect(field('Name').value).toBe('Free disk space 3');
});

test('Cancel after no answer reads the loop, which can have been saved', async () => {
  await openForm();
  await press('Save changes');
  await pass(400);
  serverHas({ name: 'Cellar', version: 2 });
  await press('Cancel');
  expect(screen.getByRole('heading', { name: 'Cellar' })).toBeDefined();
});

test('after a change meanwhile the next form begins with what the server has', async () => {
  await openForm({ version: 1 });
  const sentence = 'Not saved. This loop was changed meanwhile.';
  api.changeLoop.mockResolvedValue(refusal(409, sentence));
  serverHas({ name: 'Cellar', version: 2 });
  type('Name', 'Attic');
  await press('Save changes');
  expect(screen.getByRole('alert').textContent).toContain(sentence);
  expect(field('Name').value).toBe('Attic');
  await pass(400);
  await press('Cancel');
  await pass(400);
  await press('Edit');
  expect(field('Name').value).toBe('Cellar');
  await pass(400);
  await press('Save changes');
  expect(api.changeLoop).toHaveBeenLastCalledWith('3', expect.objectContaining({ version: 2 }));
});

test('a read while the form is open holds none of its buttons', async () => {
  await openForm({ state: 'running', runningRunId: '9' });
  // The loop is read every 5 seconds.
  const places = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
  places.mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, this.matches('button') ? 90 : 0, 100, 48);
  });
  await pass(5_000);
  await press('Save changes');
  expect(api.changeLoop).toHaveBeenCalledOnce();
  places.mockRestore();
});

test('a login that has ended is told in the form, which keeps what was typed', async () => {
  await openForm();
  type('Name', 'Cellar');
  api.changeLoop.mockResolvedValue(loginEnded);
  api.readLoop.mockResolvedValue(loginEnded);
  await press('Save changes');
  expect(screen.getByRole('alert').textContent).toBe(
    'Your login has ended. Logging in again drops what you typed here.',
  );
  expect(field('Name').value).toBe('Cellar');
  expect(onLoginEnded).toHaveBeenCalled();
});

test('while another press waits, Edit opens nothing', async () => {
  await open();
  const answer = hold(api.pauseLoop);
  await press('Pause');
  expect(button('Edit').getAttribute('aria-disabled')).toBe('true');
  await press('Edit');
  expect(isFormOpen()).toBe(false);
  await answer(noConnection);
  expect(button('Edit').getAttribute('aria-disabled')).toBe('false');
});

test('the focus stays on Edit as it becomes Set again', async () => {
  await open();
  button('Edit').focus();
  serverHas(ended);
  await pass(60_000);
  expect(document.activeElement).toBe(button('Set again'));
});

/** A press that still waits when Back closes its form. */
async function goBackWhileSaving() {
  const view = await openForm({ version: 1 });
  type('Name', 'Cellar');
  const answer = hold(api.changeLoop);
  await press('Save changes');
  act(() => goBack());
  await pass(400);
  return { view, answer };
}

test('what was saved after Back shows, and the focus stays', async () => {
  const { answer } = await goBackWhileSaving();
  expect(isFormOpen()).toBe(false);
  button('Pause').focus();
  const stored = loop('3', { name: 'Cellar', version: 2 });
  serverHas(stored);
  await answer(ok(stored));
  expect(screen.getByRole('heading', { name: 'Cellar' })).toBeDefined();
  expect(line).toBe('Saved: Cellar');
  expect(document.activeElement).toBe(button('Pause'));
});

test('what was refused after Back stands under Edit until the next form', async () => {
  const { answer } = await goBackWhileSaving();
  await answer(refusal(400, 'The last day has passed.'));
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toBe('Not saved. Press Edit to try again.');
  expect(alert.querySelector('svg')).not.toBeNull();
  await pass(400);
  await press('Edit');
  await pass(400);
  await press('Cancel');
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a later save ends what an earlier form still had to tell', async () => {
  const { answer } = await goBackWhileSaving();
  await press('Edit');
  await pass(400);
  await answer(refusal(400, 'The last day has passed.'));
  const stored = loop('3', { name: 'Attic', version: 2 });
  serverHas(stored);
  api.changeLoop.mockResolvedValue(ok(stored));
  await press('Save changes');
  expect(screen.getByRole('heading', { name: 'Attic' })).toBeDefined();
  expect(screen.queryByRole('alert')).toBeNull();
});

test('no answer after Back: the read tells whether it was saved', async () => {
  const saved = await goBackWhileSaving();
  serverHas({ name: 'Cellar', version: 2 });
  await saved.answer(noConnection);
  expect(screen.getByRole('heading', { name: 'Cellar' })).toBeDefined();
  expect(screen.queryByRole('alert')).toBeNull();
  cleanup();

  const unknown = await goBackWhileSaving();
  await unknown.answer(noConnection);
  expect(screen.getByRole('alert').textContent).toBe(
    'Whether it was saved is not known. Check the loop.',
  );
});

test.each<[string, Answer<Loop>]>([
  ['saved', ok(loop('3', { name: 'Cellar' }))],
  ['refused', refusal(409, 'Not saved. This loop was changed meanwhile.')],
  ['lost', noConnection],
])('a late answer changes nothing on another loop: %s', async (_, late) => {
  const view = await openForm();
  const answer = hold(api.changeLoop);
  await press('Save changes');
  serverHas({}, '4');
  view.rerender(page('4'));
  await pass(400);
  say.mockClear();
  api.readLoop.mockClear();
  await answer(late);
  expect(screen.getByRole('heading', { name: 'Free disk space 4' })).toBeDefined();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(say).not.toHaveBeenCalled();
  expect(api.readLoop).not.toHaveBeenCalledWith('3');
  await press('Edit');
  expect(field('Name').value).toBe('Free disk space 4');
});

/** Opens the form, types a name and leaves by a tap that leads to another loop. */
async function layAside(changes: Partial<Loop> = {}, word = 'Edit') {
  const view = await openForm(changes, word);
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Typed' } });
  async function goTo(place: LoopsPlace) {
    view.rerender(page('3', place));
    await pass(400);
  }
  await goTo({ loopId: '5', isFromTap: true });
  return goTo;
}

test.each<[string, Partial<Loop>]>([
  ['Edit', {}],
  ['Set again', ended],
  ['Set again', { state: 'deleted', stateLine: 'Gone soon' }],
])(
  'a tap that leads away lays the form of %s aside, with what was typed',
  async (word, changes) => {
    const goTo = await layAside(changes, word);
    // On arrival, twice as strict mode draws it, and not as the page went out of sight.
    expect(api.readLoop).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.queryByRole('form')).toBeNull();
    expect(noteForm).toHaveBeenLastCalledWith(true, '3');
    // Out of sight the loop is not read, and nothing is sent.
    const reads = api.readLoop.mock.calls.length;
    await pass(120_000);
    act(() => void window.dispatchEvent(new Event('focus')));
    await pass(0);
    expect(api.readLoop).toHaveBeenCalledTimes(reads);

    await goTo({ ...AT_LOOP });
    expect(api.readLoop).toHaveBeenCalledTimes(reads + 1);
    expect(screen.queryByRole('form')).toBeNull();
    await press(`Go on with ${word}`);
    const name = screen.getByLabelText<HTMLInputElement>('Name');
    expect(name.value).toBe('Typed');
    expect(document.activeElement).toBe(name);
    expect(formStep.add).toHaveBeenCalledTimes(2);
    expect(api.changeLoop).not.toHaveBeenCalled();
    expect(api.setLoopAgain).not.toHaveBeenCalled();
    await pass(400);
    await press('Cancel');
    expect(document.activeElement).toBe(button(word));
    expect(noteForm).toHaveBeenLastCalledWith(false, '3');
  },
);

test('a tap that leads to the same loop shows it, with the way back to the form', async () => {
  const view = await openForm();
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Typed' } });
  view.rerender(page('3', { loopId: '3', isFromTap: true }));
  await pass(400);
  expect(screen.queryByRole('form')).toBeNull();
  await press('Go on with Edit');
  expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('Typed');
});

test('a step away drops a form in which nothing was changed', async () => {
  const view = await openForm();
  view.rerender(page('3', { loopId: '5' }));
  await pass(0);
  expect(noteForm).toHaveBeenLastCalledWith(false, '3');
  view.rerender(page('3', { ...AT_LOOP }));
  await pass(400);
  expect(button('Edit')).toBeDefined();
});

test('a form of Set again stays when its ended loop is deleted, since it can still be saved', async () => {
  const goTo = await layAside(ended, 'Set again');
  serverHas({ state: 'deleted', stateLine: 'Gone soon' });
  await goTo({ ...AT_LOOP });
  await press('Go on with Set again');
  expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('Typed');
});

test.each<[string, () => void]>([
  ['deleted', () => serverHas({ state: 'deleted', stateLine: 'Gone soon' })],
  ['gone', () => api.readLoop.mockResolvedValue(refusal(404, 'This loop does not exist.'))],
])('a form laid aside goes with a loop that is %s by now', async (_, change) => {
  const goTo = await layAside();
  change();
  await goTo({ ...AT_LOOP });
  expect(screen.queryByRole('button', { name: /^Go on with/ })).toBeNull();
  expect(noteForm).toHaveBeenLastCalledWith(false, '3');
});

test('a form laid aside stays when the loop has ended meanwhile, and the server answers it', async () => {
  const goTo = await layAside();
  serverHas(ended);
  await goTo({ ...AT_LOOP });
  await press('Go on with Edit');
  api.changeLoop.mockResolvedValue(refusal(409, 'This loop has ended or was deleted.'));
  await pass(400);
  await press('Save changes');
  expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('Typed');
  // It is still the edit that it began as, also when it is laid aside once more.
  await goTo({ loopId: '5', isFromTap: true });
  await goTo({ ...AT_LOOP });
  expect(button('Go on with Edit')).toBeDefined();
});

test('whether a form that waited promises a run goes by the loop as it stands now', async () => {
  const startsRun = () => screen.queryByText('A run starts when you save.') !== null;
  const pausedNow = { state: 'paused', pauseReason: 'owner', stateLine: 'Paused by you' } as const;
  const goTo = await layAside();
  await goTo({ ...AT_LOOP });
  await press('Go on with Edit');
  const every = screen.getByLabelText<HTMLSelectElement>('Every');
  fireEvent.change(every, { target: { value: every.options[6]?.value } });
  expect(startsRun()).toBe(true);
  await goTo({ loopId: '5', isFromTap: true });
  await goTo({ ...AT_LOOP });
  api.pauseLoop.mockResolvedValue(ok(loop('3', pausedNow)));
  serverHas(pausedNow);
  await press('Pause');
  await pass(400);
  await press('Go on with Edit');
  expect(startsRun()).toBe(false);
  // The fields and the version stay those of the opening.
  expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('Typed');

  await goTo({ loopId: '5', isFromTap: true });
  await goTo({ ...AT_LOOP });
  api.resumeLoop.mockResolvedValue(ok(loop('3')));
  serverHas();
  await press('Resume');
  await pass(400);
  await press('Go on with Edit');
  expect(startsRun()).toBe(true);
});

test.each<[string, Partial<Loop>, Partial<Loop>, string]>([
  ['Edit', {}, {}, 'Edit'],
  ['Set again', ended, ended, 'Set again'],
  // An earlier press had set it again, and its answer was lost.
  ['Set again', ended, {}, 'Edit'],
])(
  'a loop that was changed meanwhile: the form names the way out of %s',
  async (word, before, now, button) => {
    await openForm(before, word);
    serverHas(now);
    const conflict = refusal(409, 'Not saved. This loop was changed meanwhile.');
    api.changeLoop.mockResolvedValue(conflict);
    api.setLoopAgain.mockResolvedValue(conflict);
    await press(word === 'Edit' ? 'Save changes' : 'Start loop');
    expect(screen.getByRole('alert').textContent).toBe(
      `Not saved. This loop was changed meanwhile. Copy what you typed, then press Cancel and ${button}.`,
    );
    expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('Free disk space 3');
  },
);

test('a form in sight stays when its loop is deleted meanwhile', async () => {
  await openForm();
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Typed' } });
  serverHas({ state: 'deleted', stateLine: 'Gone soon' });
  await pass(60_000);
  expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('Typed');
});

test('a save that is answered while the form is laid aside is told at no other page', async () => {
  const view = await openForm();
  // Without a change, since a press that waits for its answer is reason enough to keep the form.
  let answer: (value: Answer<Loop>) => void = () => {};
  api.changeLoop.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await press('Save changes');
  say.mockClear();
  formStep.leave.mockClear();
  view.rerender(page('3', { loopId: '5', isFromTap: true }));
  await pass(400);
  const saved = loop('3', { name: 'Typed', version: 2 });
  await act(async () => answer(ok(saved)));
  expect(say).not.toHaveBeenCalled();
  // The step of the form has the other page by now.
  expect(formStep.leave).not.toHaveBeenCalled();
  expect(noteForm).toHaveBeenLastCalledWith(false, '3');
  api.readLoop.mockResolvedValue(ok(saved));
  view.rerender(page('3', { ...AT_LOOP }));
  await pass(400);
  expect(screen.getByRole('heading', { name: 'Typed' })).toBeDefined();
  expect(button('Edit')).toBeDefined();
});

test('a form that was sent without a change is kept for what came of it', async () => {
  const view = await openForm(ended, 'Set again');
  let answer: (value: Answer<Loop>) => void = () => {};
  api.setLoopAgain.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await press('Start loop');
  view.rerender(page('3', { loopId: '5', isFromTap: true }));
  await pass(400);
  await act(async () => answer(refusal(409, 'There are 50 loops already. Delete one first.')));
  view.rerender(page('3', { ...AT_LOOP }));
  await pass(400);
  await press('Go on with Set again');
  expect(screen.getByRole('alert').textContent).toBe(
    'There are 50 loops already. Delete one first.',
  );
});

test('a lost answer to a press reads nothing while the page is out of sight', async () => {
  const goTo = await layAside();
  await goTo({ ...AT_LOOP });
  await press('Pause');
  await goTo({ loopId: '5', isFromTap: true });
  const reads = api.readLoop.mock.calls.length;
  await pass(10_000);
  expect(api.readLoop).toHaveBeenCalledTimes(reads);
});

test('what Pause did goes with the page, also where that is kept', async () => {
  const pausedNow = { state: 'paused', pauseReason: 'owner', stateLine: 'Paused by you' } as const;
  const goTo = await layAside();
  await goTo({ ...AT_LOOP });
  api.pauseLoop.mockResolvedValue(ok(loop('3', pausedNow)));
  serverHas(pausedNow);
  await press('Pause');
  expect(screen.getByText('Paused.')).toBeDefined();
  await goTo({ loopId: '5', isFromTap: true });
  await goTo({ ...AT_LOOP });
  expect(button('Resume')).toBeDefined();
  expect(screen.queryByText('Paused.')).toBeNull();
});

test('what Pause did goes with the next save of the loop', async () => {
  const pausedNow = { state: 'paused', pauseReason: 'owner', stateLine: 'Paused by you' } as const;
  await open();
  api.pauseLoop.mockResolvedValue(ok(loop('3', pausedNow)));
  serverHas(pausedNow);
  await press('Pause');
  expect(screen.getByText('Paused.')).toBeDefined();
  await pass(400);
  await press('Edit');
  await pass(400);
  const saved = { ...pausedNow, version: 2 };
  api.changeLoop.mockResolvedValue(ok(loop('3', saved)));
  serverHas(saved);
  await press('Save changes');
  expect(screen.queryByText('Paused.')).toBeNull();
});

test('a loop that began to wait meanwhile is not told on the way back to it', async () => {
  const goTo = await layAside();
  serverHas({ state: 'waiting', stateLine: 'A command waits.', waitingRunId: '9' });
  say.mockClear();
  await goTo({ ...AT_LOOP });
  expect(screen.getByText('A command waits.')).toBeDefined();
  expect(say).not.toHaveBeenCalledWith('A command waits.');
});
