import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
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

function page(loopId: string) {
  return (
    <StrictMode>
      <OneLoop
        // As the app does it: another loop gets a page of its own.
        key={loopId}
        loopId={loopId}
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
  expect(noteForm).toHaveBeenLastCalledWith(true);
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
  expect(noteForm).toHaveBeenLastCalledWith(false);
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
  expect(noteForm).toHaveBeenLastCalledWith(false);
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
  expect(screen.getByRole('alert').textContent).toBe(sentence);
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
