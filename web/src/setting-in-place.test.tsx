import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { loginEnded, noConnection } from './memories-api-fake.ts';
import { SettingInPlace } from './setting-in-place.tsx';
import type { Answer } from './types.ts';

const SENTENCE = 'Quiet from 22:00 to 07:00.';
const LOGIN = 'Your login has ended. Logging in again drops what you typed here.';
const saved: Answer<undefined> = { ok: true, value: undefined };
const refusedAnswer = (status: number, sentence: string): Answer<never> => ({
  ok: false,
  failure: { kind: 'refused', status, sentence, body: { error: sentence } },
});

const save = vi.fn<(values: FormData) => Promise<Answer<undefined>>>();
const readAgain = vi.fn(async () => {});
const onLoginEnded = vi.fn();
const noteForm = vi.fn();
const say = vi.fn();
const takeBack = vi.fn();
const reload = vi.fn();
const turnOff = vi.fn();
const showsSaved = vi.fn((_: FormData) => false);

beforeEach(() => {
  vi.useFakeTimers();
  save.mockResolvedValue(saved);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('location', { ...window.location, reload });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

async function pass(milliseconds: number) {
  await act(() => vi.advanceTimersByTimeAsync(milliseconds));
}

function Fields({ first, isSaving }: { first: string; isSaving: boolean }) {
  const [from, setFrom] = useState(first);
  return (
    <>
      <input
        aria-label="From"
        name="from"
        value={from}
        readOnly={isSaving}
        onChange={(event) => setFrom(event.target.value)}
      />
      <input aria-label="To" name="to" defaultValue="07:00" />
    </>
  );
}

type Shown = { sentence?: string; openWord?: string; first?: string; read?: object };

// What the page read last, until the test shows that another read came.
const READ = {};

/** The setting, once the pause after it came is over. */
async function show(shown: Shown = {}) {
  const setting = (shown: Shown) => {
    const { sentence = SENTENCE, openWord = 'Change', first = '22:00', read = READ } = shown;
    return (
      <StrictMode>
        <SettingInPlace
          name="Quiet hours"
          sentence={sentence}
          openWord={openWord}
          beside={
            <button type="button" onClick={turnOff}>
              Turn off
            </button>
          }
          fields={(isSaving) => <Fields first={first} isSaving={isSaving} />}
          save={save}
          showsSaved={showsSaved}
          lastRead={read}
          readAgain={readAgain}
          onLoginEnded={onLoginEnded}
          noteForm={noteForm}
          say={say}
          takeBack={takeBack}
        />
      </StrictMode>
    );
  };
  const view = render(setting(shown));
  await pass(400);
  return {
    unmount: view.unmount,
    draw: async (next: Shown) => {
      view.rerender(setting(next));
      await pass(0);
    },
  };
}

const button = (name: string) => screen.getByRole('button', { name });
const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const form = () => screen.queryByRole('form', { name: 'Quiet hours' });

async function press(name: string) {
  fireEvent.click(button(name));
  await pass(0);
}

async function open() {
  await press('Change');
  await pass(400);
}

function type(name: string, value: string) {
  fireEvent.change(field(name), { target: { value } });
}

/** Holds the next answer until the test gives it. */
function holdAnswer() {
  let give: (answer: Answer<undefined>) => void = () => {};
  save.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        give = resolve;
      }),
  );
  return async (answer: Answer<undefined>) => {
    give(answer);
    await pass(0);
  };
}

test('opens in place', async () => {
  await show();
  expect(screen.getByText(SENTENCE)).toBeTruthy();
  expect(button('Change').className).toBe('quiet-button');
  expect(button('Change').getAttribute('aria-describedby')).toBe(screen.getByText(SENTENCE).id);
  expect(form()).toBeNull();
  expect(noteForm).not.toHaveBeenCalledWith(true);

  await press('Change');

  expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull();
  expect(screen.getByText(SENTENCE)).toBeTruthy();
  expect(document.activeElement).toBe(field('From'));
  expect(button('Cancel')).toBeTruthy();
  expect(button('Save')).toBeTruthy();
  expect(noteForm).toHaveBeenLastCalledWith(true);
});

test('escape gives the focus back', async () => {
  await show();
  await open();
  type('From', '23:00');

  fireEvent.keyDown(field('From'), { key: 'Escape' });
  await pass(0);

  expect(form()).toBeNull();
  expect(document.activeElement).toBe(button('Change'));
  expect(noteForm).toHaveBeenLastCalledWith(false);
  expect(save).not.toHaveBeenCalled();

  await pass(400);
  await open();
  // What was typed before is gone with the setting.
  expect(field('From').value).toBe('22:00');
});

test('Cancel closes the setting with the focus back on the button', async () => {
  await show();
  await open();

  await press('Cancel');

  expect(form()).toBeNull();
  expect(document.activeElement).toBe(button('Change'));
});

test('the Escape that ends the word of an input method leaves the setting open', async () => {
  await show();
  await open();

  fireEvent.keyDown(field('From'), { key: 'Escape', isComposing: true });
  fireEvent.keyDown(field('From'), { key: 'Escape', keyCode: 229 });
  await pass(0);

  expect(form()).toBeTruthy();
});

test('a held Enter does not open the setting and send it at once', async () => {
  await show();
  const isTaken = !fireEvent.keyDown(button('Change'), { key: 'Enter', repeat: true });
  expect(isTaken).toBe(true);
  await open();
  expect(fireEvent.keyDown(field('From'), { key: 'Enter', repeat: true })).toBe(false);
});

test('a second tap does not fall on what came under the finger', async () => {
  await show();
  await press('Change');

  await press('Cancel');
  await press('Save');
  expect(form()).toBeTruthy();
  expect(save).not.toHaveBeenCalled();

  await pass(400);
  await press('Cancel');
  await press('Change');
  expect(form()).toBeNull();

  await pass(400);
  await press('Change');
  expect(form()).toBeTruthy();
});

test('the button beside takes no second tap meant for what closed the setting', async () => {
  await show();
  await open();

  await press('Cancel');
  await press('Turn off');
  expect(turnOff).not.toHaveBeenCalled();

  await pass(400);
  await press('Turn off');
  expect(turnOff).toHaveBeenCalledTimes(1);
});

test('the button takes no press at once when it gets another word', async () => {
  const view = await show();
  await view.draw({ openWord: 'Set quiet hours' });

  await press('Set quiet hours');
  expect(form()).toBeNull();

  await pass(400);
  await press('Set quiet hours');
  expect(form()).toBeTruthy();
});

test('Save sends what the fields hold, and reads anew before it closes', async () => {
  const view = await show();
  await open();
  type('From', '23:00');
  let giveRead = () => {};
  readAgain.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        giveRead = resolve;
      }),
  );

  await press('Save');

  const values = save.mock.calls[0]?.[0];
  expect(values?.get('from')).toBe('23:00');
  expect(values?.get('to')).toBe('07:00');
  expect(form()).toBeTruthy();
  await view.draw({ sentence: 'Quiet from 23:00 to 07:00.' });
  await act(async () => giveRead());

  expect(form()).toBeNull();
  expect(screen.getByText('Quiet from 23:00 to 07:00.')).toBeTruthy();
  expect(document.activeElement).toBe(button('Change'));
  expect(say).toHaveBeenLastCalledWith('Saved.');
});

test('Save leaves the focus where the owner has put it meanwhile', async () => {
  render(<input aria-label="Elsewhere" />);
  await show();
  await open();
  const answer = holdAnswer();
  await press('Save');
  field('Elsewhere').focus();

  await answer(saved);

  expect(form()).toBeNull();
  expect(document.activeElement).toBe(field('Elsewhere'));
});

test('Save says Saving after 200 ms, and no press does anything while it waits', async () => {
  await show();
  await open();
  const answer = holdAnswer();
  button('Save').focus();
  await press('Save');
  await pass(199);
  expect(button('Save').getAttribute('aria-disabled')).toBe('false');

  await pass(1);

  expect(button('Saving').getAttribute('aria-disabled')).toBe('true');
  expect(button('Cancel').getAttribute('aria-disabled')).toBe('true');
  expect(field('From').readOnly).toBe(true);
  expect(document.activeElement).toBe(button('Saving'));
  await pass(400);
  await press('Saving');
  await press('Cancel');
  fireEvent.keyDown(field('From'), { key: 'Escape' });
  await pass(0);
  expect(save).toHaveBeenCalledTimes(1);
  expect(form()).toBeTruthy();

  await answer(saved);
  expect(form()).toBeNull();
});

test('a refusal keeps the input', async () => {
  const view = await show();
  await open();
  type('From', '07:00');
  const sentence = 'From and To are the same. Choose two different times.';
  save.mockResolvedValueOnce(refusedAnswer(400, sentence));
  button('Save').focus();

  await press('Save');

  const alert = screen.getByRole('alert');
  expect(alert.textContent).toBe(sentence);
  expect(alert.querySelector('svg')).toBeTruthy();
  // It stands over the buttons.
  expect(alert.compareDocumentPosition(button('Cancel'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(field('From').value).toBe('07:00');
  expect(field('From').readOnly).toBe(false);
  expect(document.activeElement).toBe(button('Save'));
  expect(readAgain).toHaveBeenCalledTimes(1);

  // A read with another value leaves what was typed.
  await view.draw({ first: '21:00' });
  expect(field('From').value).toBe('07:00');
});

test('what was read anew while the setting is open does not change an untouched field', async () => {
  const view = await show();
  await open();

  await view.draw({ first: '21:00' });

  expect(field('From').value).toBe('22:00');
});

test('a sentence that came takes no second tap at the buttons it moved', async () => {
  await show();
  await open();
  save.mockResolvedValueOnce(refusedAnswer(400, 'No.'));
  await press('Save');

  await press('Cancel');
  expect(form()).toBeTruthy();

  await pass(400);
  await press('Cancel');
  expect(form()).toBeNull();
});

test('the sentence of an earlier look is gone when the setting opens again', async () => {
  await show();
  await open();
  save.mockResolvedValueOnce(refusedAnswer(400, 'No.'));
  await press('Save');
  await pass(400);
  await press('Cancel');

  await pass(400);
  await open();

  expect(screen.queryByText('No.')).toBeNull();
});

test('while the next press waits the sentence keeps its room unseen', async () => {
  await show();
  await open();
  save.mockResolvedValueOnce(refusedAnswer(400, 'No.'));
  await press('Save');
  await pass(400);
  const answer = holdAnswer();

  await press('Save');

  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('No.').closest('[data-waiting]')).toBeTruthy();
  await answer(refusedAnswer(400, 'Still no.'));
  expect(screen.getByRole('alert').textContent).toBe('Still no.');
});

test.each<[string, Answer<never>, string]>([
  ['no connection', noConnection, 'Whether it was saved is not known. Press Save again.'],
  [
    'a server error',
    refusedAnswer(503, 'Down'),
    'Whether it was saved is not known. Press Save again.',
  ],
  [
    'a refusal without a sentence',
    { ok: false, failure: { kind: 'refused', status: 403, sentence: '', body: undefined } },
    'Not saved. Press Save to try again.',
  ],
])('after %s the setting stays, and Save can be pressed again', async (_, answer, sentence) => {
  await show();
  await open();
  save.mockResolvedValueOnce(answer);

  await press('Save');

  expect(screen.getByRole('alert').textContent).toBe(sentence);
  expect(button('Save').getAttribute('aria-disabled')).toBe('false');
  await pass(400);
  await press('Save');
  expect(form()).toBeNull();
});

test('an ended login is told with a way to log in, and the input stays', async () => {
  await show();
  await open();
  type('From', '23:00');
  save.mockResolvedValueOnce(loginEnded);

  await press('Save');

  expect(onLoginEnded).toHaveBeenCalledTimes(1);
  expect(readAgain).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toBe(LOGIN);
  expect(field('From').value).toBe('23:00');
  await pass(400);
  await press('Log in again');
  expect(reload).toHaveBeenCalledTimes(1);
});

test('an answer that comes after the page was left changes nothing', async () => {
  const view = await show();
  await open();
  const answer = holdAnswer();
  await press('Save');
  view.unmount();
  say.mockClear();

  await answer(loginEnded);

  expect(onLoginEnded).not.toHaveBeenCalled();
  expect(readAgain).not.toHaveBeenCalled();
  expect(say).not.toHaveBeenCalled();
  expect(noteForm).toHaveBeenLastCalledWith(false);
});

/** Holds the next read until the test ends it. */
function holdRead() {
  let end = () => {};
  readAgain.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        end = resolve;
      }),
  );
  return async () => {
    end();
    await pass(0);
  };
}

test.each(['Cancel', 'Escape'])('%s after a save without an answer reads anew', async (way) => {
  await show();
  await open();
  save.mockResolvedValueOnce(noConnection);
  await press('Save');
  // Read at the loss as well, so that what was under way before counts for nothing.
  expect(readAgain).toHaveBeenCalledTimes(1);
  readAgain.mockClear();
  await pass(400);

  if (way === 'Cancel') await press('Cancel');
  else {
    fireEvent.keyDown(field('From'), { key: 'Escape' });
    await pass(0);
  }
  expect(readAgain).toHaveBeenCalledTimes(1);

  // The next opening has lost no answer.
  await pass(400);
  await open();
  await press('Cancel');
  expect(readAgain).toHaveBeenCalledTimes(1);
});

test('a save that worked is read also when the page was left', async () => {
  const view = await show();
  await open();
  const answer = holdAnswer();
  await press('Save');
  view.unmount();
  say.mockClear();

  await answer(saved);

  expect(readAgain).toHaveBeenCalledTimes(1);
  expect(say).not.toHaveBeenCalled();
});

test('nothing is told where the page was left while it was read', async () => {
  const view = await show();
  await open();
  const endRead = holdRead();
  await press('Save');
  view.unmount();

  await endRead();

  expect(say).not.toHaveBeenCalled();
});

test.each(['Cancel', 'Escape'])('%s closes a saved setting whose read goes on', async (way) => {
  await show();
  await open();
  const endRead = holdRead();
  await press('Save');
  await pass(200);
  expect(button('Saving').getAttribute('aria-disabled')).toBe('true');
  expect(button('Cancel').getAttribute('aria-disabled')).toBe('false');
  await pass(200);

  if (way === 'Cancel') await press('Cancel');
  else {
    fireEvent.keyDown(field('From'), { key: 'Escape' });
    await pass(0);
  }

  expect(form()).toBeNull();
  expect(document.activeElement).toBe(button('Change'));
  expect(say.mock.calls).toEqual([['Saved.']]);
  button('Change').blur();
  await endRead();
  expect(say).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(document.body);
});

test('the read of an earlier save leaves a setting that was opened again', async () => {
  const view = await show();
  await open();
  const endRead = holdRead();
  await press('Save');
  await pass(400);
  await press('Cancel');
  await pass(400);
  say.mockClear();
  await open();
  type('From', '20:00');

  await view.draw({ first: '23:00', sentence: 'Quiet from 23:00 to 07:00.' });
  await endRead();

  expect(form()).toBeTruthy();
  expect(field('From').value).toBe('20:00');
  expect(button('Save').getAttribute('aria-disabled')).toBe('false');
  expect(say).not.toHaveBeenCalled();
});

test('the second of two settings is told as saved too', async () => {
  let line = '';
  const told: string[] = [];
  const statusLine = {
    say(words: string) {
      // The same words again are no change in the page, and nothing reads them out.
      if (words !== line) told.push(words);
      line = words;
    },
    takeBack(words: string) {
      if (line === words) line = '';
    },
  };
  const setting = (name: string) => (
    <SettingInPlace
      name={name}
      sentence={SENTENCE}
      openWord={`Change ${name}`}
      fields={() => <input aria-label={name} name={name} />}
      save={save}
      readAgain={readAgain}
      showsSaved={showsSaved}
      lastRead={READ}
      onLoginEnded={onLoginEnded}
      noteForm={noteForm}
      {...statusLine}
    />
  );
  render(
    <>
      {setting('one')}
      {setting('two')}
    </>,
  );
  await pass(400);

  for (const name of ['one', 'two']) {
    await press(`Change ${name}`);
    await pass(400);
    await press('Save');
    await pass(400);
  }

  expect(told).toEqual(['Saved.', 'Saved.']);
});

test('the next save holds Cancel again until its own answer', async () => {
  await show();
  await open();
  await press('Save');
  await pass(400);
  await open();
  holdAnswer();
  await press('Save');
  await pass(400);

  await press('Cancel');

  expect(button('Cancel').getAttribute('aria-disabled')).toBe('true');
  expect(form()).toBeTruthy();
});

/** A setting that was saved, closed while the page is read, and opened again. */
async function openAgainDuringRead() {
  const view = await show();
  await open();
  const endRead = holdRead();
  await press('Save');
  await pass(400);
  await press('Cancel');
  await pass(400);
  await open();
  return { view, endRead };
}

test('an untouched setting takes what the read of the earlier save brings', async () => {
  const { view, endRead } = await openAgainDuringRead();
  expect(field('From').value).toBe('22:00');

  await view.draw({ first: '23:00' });
  await endRead();

  expect(field('From').value).toBe('23:00');
  expect(document.activeElement).toBe(field('From'));
});

test('new values do not take the focus from outside the setting', async () => {
  render(<input aria-label="Elsewhere" />);
  const { view, endRead } = await openAgainDuringRead();
  field('Elsewhere').focus();

  await view.draw({ first: '23:00' });
  await endRead();

  expect(field('From').value).toBe('23:00');
  expect(document.activeElement).toBe(field('Elsewhere'));
});

test('fields that were sent are not drawn anew', async () => {
  const { view, endRead } = await openAgainDuringRead();
  holdAnswer();
  await press('Save');

  await view.draw({ first: '23:00' });
  await endRead();

  expect(field('From').value).toBe('22:00');
});

test('new values leave the focus on Cancel, whose Enter must not save', async () => {
  const { view, endRead } = await openAgainDuringRead();
  button('Cancel').focus();

  await view.draw({ first: '23:00' });
  await endRead();

  expect(document.activeElement).toBe(button('Cancel'));
});

test('new values leave the focus in the field of the same name', async () => {
  const { view, endRead } = await openAgainDuringRead();
  const before = field('To');
  before.focus();

  await view.draw({ first: '23:00' });
  await endRead();

  expect(field('To')).not.toBe(before);
  expect(document.activeElement).toBe(field('To'));
});

test('opened, the buttons are brought into view before the field takes the focus', async () => {
  const order: string[] = [];
  vi.mocked(HTMLElement.prototype.scrollIntoView).mockImplementation(function note(this: Element) {
    order.push(this.className);
  });
  const focus = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function note(
    this: HTMLElement,
  ) {
    order.push(this.getAttribute('name') ?? '');
  });
  await show();
  await press('Change');
  focus.mockRestore();
  expect(order.slice(-2)).toEqual(['memory-correction-buttons', 'from']);
});

test('after a save the sentence is brought into view', async () => {
  await show();
  await open();
  vi.mocked(HTMLElement.prototype.scrollIntoView).mockClear();
  await press('Save');
  const shown = vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts;
  expect(shown).toContain(screen.getByText(SENTENCE));
});

test('a lost answer closes the setting once what was sent shows as saved', async () => {
  save.mockResolvedValueOnce(noConnection);
  const view = await show();
  await open();
  await press('Save');
  expect(form()).not.toBeNull();
  showsSaved.mockReturnValue(true);
  // A later look brings it.
  await view.draw({ sentence: 'Quiet from 22:00 to 06:00.' });
  // Nothing was read since the answer was lost.
  expect(form()).not.toBeNull();
  await view.draw({ sentence: 'Quiet from 22:00 to 06:00.', read: {} });
  expect(form()).toBeNull();
  expect(say).toHaveBeenLastCalledWith('Saved.');
  showsSaved.mockReturnValue(false);
});

test('fields that were changed after a lost answer are not taken away', async () => {
  save.mockResolvedValueOnce(noConnection);
  const view = await show();
  await open();
  await press('Save');
  type('From', '23:45');
  showsSaved.mockReturnValue(true);
  await view.draw({ sentence: 'Quiet from 22:00 to 06:00.', read: {} });
  expect(form()).not.toBeNull();
  expect(say).not.toHaveBeenCalled();
  showsSaved.mockReturnValue(false);
});
