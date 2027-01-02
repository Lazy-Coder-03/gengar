import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LoopForm } from './loop-form.tsx';
import { startsRunAtOnce } from './loop-form-fields.ts';
import { createLoopsApiFake, loop, loopsList } from './loops-api-fake.ts';
import type { Loop, LoopWish } from './loops-types.ts';
import { loginEnded, noConnection } from './memories-api-fake.ts';
import type { Answer } from './types.ts';

const TASK_HINT =
  'It can read your code and run commands, as a chat can. It cannot look at web pages, mail or a calendar.';
const LOGIN = 'Your login has ended. Logging in again drops what you typed here.';
const CHANGED = 'Not saved. This loop was changed meanwhile.';
const FIRST_RUN = 'The first run starts when you save.';
const NEXT_RUN = 'A run starts when you save.';
const RLO = '\u202E';

// What the form of a new loop sends once it has a name and a task.
const WISH: LoopWish = {
  name: 'Free disk space',
  task: 'Say how full the disk is.',
  when: { kind: 'interval', minutes: 180 },
  model: 'haiku',
  monthLimitUsd: 5,
  lastDay: '2027-01-31',
};
const made = loop('7', { ...WISH });
const ended = loop('3', { state: 'ended', lastDay: '2026-12-31' });

let api: ReturnType<typeof createLoopsApiFake>;
const readAgain = vi.fn(async () => {});
const onSaved = vi.fn();
const onSavedAfterLeaving = vi.fn();
const onFailedAfterLeaving = vi.fn();
const onCancel = vi.fn();
const reload = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  // Friday 1 January in Kolkata, where a new day has begun.
  vi.setSystemTime('2026-12-31T19:00:00Z');
  api = createLoopsApiFake();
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

type Props = { loop?: Loop; hasLoginEnded?: boolean };

/** The form, once the pause after it came is over. */
async function open(props: Props = {}) {
  const form = ({ loop: edited, hasLoginEnded = false }: Props) => (
    <StrictMode>
      <LoopForm
        loop={edited}
        api={api}
        hasLoginEnded={hasLoginEnded}
        readAgain={readAgain}
        onTouched={() => {}}
        onSaved={onSaved}
        onSavedAfterLeaving={onSavedAfterLeaving}
        onFailedAfterLeaving={onFailedAfterLeaving}
        onCancel={onCancel}
      />
    </StrictMode>
  );
  const view = render(form(props));
  await pass(400);
  return {
    unmount: view.unmount,
    async draw(next: Props) {
      view.rerender(form(next));
      await pass(0);
    },
  };
}

async function openFilled() {
  const view = await open();
  type('Name', WISH.name);
  type('Task', WISH.task);
  return view;
}

function field(name: string) {
  return screen.getByLabelText<HTMLInputElement>(name);
}

function type(name: string, value: string) {
  fireEvent.change(field(name), { target: { value } });
}

/** By the words that the owner reads. */
function choose(name: string, words: string) {
  const options = Array.from(field(name).querySelectorAll('option'));
  type(name, options.find(({ text }) => text === words)?.value ?? '');
}

function choices(name: string) {
  return Array.from(field(name).querySelectorAll('option'), ({ text }) => text);
}

function chosen(name: string) {
  return field(name).querySelector<HTMLOptionElement>('option:checked')?.text;
}

function hintOf(name: string) {
  const ids = field(name).getAttribute('aria-describedby')?.split(' ') ?? [];
  return ids.map((id) => document.getElementById(id)?.textContent).join(' ');
}

function labels() {
  const named = screen.getByRole('form').querySelectorAll('label, legend, h2');
  return Array.from(named, ({ textContent }) => textContent);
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

/** Once more, after the sentence of the press before has moved the buttons. */
async function pressAgain(name: string) {
  await pass(400);
  await press(name);
}

function hold<Value>(route: { mockReturnValueOnce(answer: Promise<Answer<Value>>): unknown }) {
  const { promise, resolve } = Promise.withResolvers<Answer<Value>>();
  route.mockReturnValueOnce(promise);
  return async (answer: Answer<Value>) => {
    resolve(answer);
    await pass(0);
  };
}

function ok<Value>(value: Value): Answer<Value> {
  return { ok: true, value };
}

function refusal(status: number, sentence: string): Answer<never> {
  return { ok: false, failure: { kind: 'refused', status, sentence, body: { error: sentence } } };
}

test('first values', async () => {
  await open();
  expect(screen.getByRole('form', { name: 'New loop' })).toBeDefined();
  expect(labels()).toEqual([
    'Name',
    'Task',
    'When',
    'Every',
    'Limits',
    'Model',
    'Dollars a month',
    'Last day',
  ]);
  expect(field('Name')).toMatchObject({ value: '', required: true });
  expect(field('Task')).toMatchObject({ value: '', required: true });
  expect(hintOf('Task')).toBe(TASK_HINT);
  expect(chosen('When')).toBe('At an interval');
  expect(choices('When')).toEqual(['At an interval', 'At a set time', 'Gengar decides']);
  expect(chosen('Every')).toBe('3 hours');
  expect(choices('Every')).toEqual([
    '15 minutes',
    '30 minutes',
    '1 hour',
    '2 hours',
    '3 hours',
    '6 hours',
    '12 hours',
  ]);
  expect(hintOf('Every')).toBe(FIRST_RUN);
  expect(chosen('Model')).toBe('Haiku');
  expect(choices('Model')).toEqual(['Haiku', 'Sonnet', 'Opus', 'Fable']);
  expect(hintOf('Model')).toBe(
    'Haiku costs least. With the others a few runs can reach the limit.',
  );
  expect(field('Dollars a month')).toMatchObject({ value: '5', required: true, type: 'number' });
  expect(hintOf('Dollars a month')).toBe(
    'At the limit it stops until the next month. At most $50, the limit for all loops.',
  );
  expect(field('Last day')).toMatchObject({ value: '2027-01-31', required: true, type: 'date' });
  expect(hintOf('Last day')).toBe('It ends after this day.');
  expect(screen.getAllByRole('button').map(({ textContent }) => textContent)).toEqual([
    'Cancel',
    'Start loop',
  ]);
  expect(document.activeElement).toBe(field('Name'));
});

test('first values of Edit are those of the loop', async () => {
  const when = { kind: 'times', timeOfDay: '07:30', repeat: 'month', monthDay: 31 } as const;
  await open({
    loop: loop('3', { when, model: 'opus', monthLimitUsd: 12, lastDay: '2027-03-01' }),
  });
  expect(screen.getByRole('form', { name: 'Edit loop' })).toBeDefined();
  expect(field('Name').value).toBe('Free disk space 3');
  expect(field('Task').value).toBe('Say how full the disk is when it is over 80 %.');
  expect(chosen('When')).toBe('At a set time');
  expect(field('Time').value).toBe('07:30');
  expect(chosen('Repeat')).toBe('Every month');
  expect(chosen('Day of the month')).toBe('31');
  expect(chosen('Model')).toBe('Opus');
  expect(field('Dollars a month').value).toBe('12');
  expect(field('Last day').value).toBe('2027-03-01');
  expect(button('Save changes')).toBeDefined();
});

test('first values of Set again are those of the loop, with 30 days from today', async () => {
  await open({ loop: ended });
  expect(screen.getByRole('form', { name: 'Set loop again' })).toBeDefined();
  expect(field('Name').value).toBe('Free disk space 3');
  expect(field('Last day').value).toBe('2027-01-31');
});

test('each when', async () => {
  await open();
  const between = () => labels().slice(3, labels().indexOf('Limits'));
  choose('When', 'At a set time');
  expect(between()).toEqual(['Time', 'Repeat']);
  expect(field('Time')).toMatchObject({ value: '09:00', required: true, type: 'time' });
  expect(hintOf('Time')).toBe('Times are Kolkata time.');
  expect(chosen('Repeat')).toBe('Every day');
  expect(choices('Repeat')).toEqual(['Every day', 'Every week', 'Every month']);

  choose('Repeat', 'Every week');
  const days = within(screen.getByRole('group', { name: 'On' })).getAllByRole('checkbox');
  expect(days).toHaveLength(7);
  // The day of today until the owner chooses.
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Friday' }).checked).toBe(true);
  expect(screen.getAllByRole('checkbox', { checked: true })).toHaveLength(1);

  choose('Repeat', 'Every month');
  expect(screen.queryByRole('group', { name: 'On' })).toBeNull();
  expect(chosen('Day of the month')).toBe('1');
  expect(choices('Day of the month')).toHaveLength(31);

  choose('When', 'Gengar decides');
  expect(between()).toEqual([]);
  expect(
    screen.getByText('After each run it sets the next one, from 15 minutes to 7 days ahead.'),
  ).toBeDefined();
  choose('When', 'At an interval');
  expect(between()).toEqual(['Every']);
});

test('each when: the buttons under it wait 400 ms', async () => {
  await openFilled();
  const changes: [string, string][] = [
    ['When', 'At a set time'],
    ['Repeat', 'Every week'],
    ['When', 'Gengar decides'],
  ];
  for (const [name, words] of changes) {
    choose(name, words);
    await pass(399);
    await press('Start loop');
    await press('Cancel');
    await pass(400);
  }
  expect(api.createLoop).not.toHaveBeenCalled();
  expect(onCancel).not.toHaveBeenCalled();
  await press('Start loop');
  expect(api.createLoop).toHaveBeenCalledOnce();
});

test('what is sent: the first values', async () => {
  await openFilled();
  api.createLoop.mockResolvedValue(ok(made));
  await press('Start loop');
  const createId = expect.stringMatching(/^[0-9a-f-]{36}$/);
  expect(api.createLoop).toHaveBeenCalledExactlyOnceWith({ ...WISH, createId });
  expect(onSaved).toHaveBeenCalledExactlyOnceWith(made);
});

test.each<[string, () => void, LoopWish['when']]>([
  ['an interval', () => choose('Every', '15 minutes'), { kind: 'interval', minutes: 15 }],
  ['Gengar decides', () => choose('When', 'Gengar decides'), { kind: 'self' }],
  [
    'every day',
    () => {
      choose('When', 'At a set time');
      type('Time', '21:15');
    },
    { kind: 'times', timeOfDay: '21:15', repeat: 'day' },
  ],
  [
    'every week, its days in their order',
    () => {
      choose('When', 'At a set time');
      choose('Repeat', 'Every week');
      for (const name of ['Sunday', 'Friday', 'Monday']) {
        fireEvent.click(screen.getByRole('checkbox', { name }));
      }
    },
    { kind: 'times', timeOfDay: '09:00', repeat: 'week', weekDays: [1, 7] },
  ],
  [
    'every month',
    () => {
      choose('When', 'At a set time');
      choose('Repeat', 'Every month');
      choose('Day of the month', '31');
    },
    { kind: 'times', timeOfDay: '09:00', repeat: 'month', monthDay: 31 },
  ],
])('what is sent: %s', async (_, change, when) => {
  await openFilled();
  change();
  choose('Model', 'Opus');
  type('Dollars a month', '12');
  type('Last day', '2027-02-14');
  await pressAgain('Start loop');
  const shown = { ...WISH, when, model: 'opus', monthLimitUsd: 12, lastDay: '2027-02-14' };
  const createId = expect.any(String);
  expect(api.createLoop).toHaveBeenCalledExactlyOnceWith({ ...shown, createId });
});

test('what is sent: a change with the version that the form began with', async () => {
  const view = await open({ loop: loop('3', { ...WISH, version: 4 }) });
  type('Task', 'Say it in one line.');
  // Another device has changed it meanwhile, and the page has read that.
  await view.draw({ loop: loop('3', { ...WISH, name: 'Disk', monthLimitUsd: 9, version: 5 }) });
  expect(field('Name').value).toBe(WISH.name);
  await press('Save changes');
  const shown = { ...WISH, task: 'Say it in one line.', version: 4 };
  expect(api.changeLoop).toHaveBeenCalledExactlyOnceWith('3', shown);
});

test('what is sent: a loop that is set again', async () => {
  await open({ loop: loop('3', { ...WISH, state: 'deleted', lastDay: '2027-01-02' }) });
  type('Dollars a month', '8');
  await press('Start loop');
  expect(api.setLoopAgain).toHaveBeenCalledExactlyOnceWith('3', { ...WISH, monthLimitUsd: 8 });
});

test('limits of the fields', async () => {
  api.readLoops.mockResolvedValue(loopsList([]));
  await openFilled();
  expect(field('Dollars a month')).toMatchObject({ min: '1', max: '50', step: '1' });
  expect(field('Last day')).toMatchObject({ min: '2027-01-01', max: '2028-01-01' });

  const outside: [string, string[], string][] = [
    ['Dollars a month', ['', '0', '51', '5.5'], '50'],
    ['Last day', ['', '2026-12-31', '2028-01-02'], '2028-01-01'],
  ];
  for (const [name, values, inside] of outside) {
    for (const value of values) {
      type(name, value);
      await press('Start loop');
      expect(api.createLoop, `${name} ${value}`).not.toHaveBeenCalled();
    }
    type(name, inside);
  }
  await press('Start loop');
  const atTheEdge = { monthLimitUsd: 50, lastDay: '2028-01-01' };
  expect(api.createLoop).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(atTheEdge));
});

test('limits of the fields: without the limit for all loops the server alone holds it', async () => {
  api.readLoops.mockResolvedValue(noConnection);
  await openFilled();
  expect(field('Dollars a month').max).toBe('');
  type('Dollars a month', '60');
  await press('Start loop');
  expect(api.createLoop).toHaveBeenCalledWith(expect.objectContaining({ monthLimitUsd: 60 }));
});

test('what is too long stays whole in its field, and the server refuses it', async () => {
  await open();
  const tooLong: [string, string, string][] = [
    ['Name', 'N'.repeat(90), 'The name is longer than 80 characters. Shorten it.'],
    ['Task', 'T'.repeat(2_300), 'The task is longer than 2,000 characters. Shorten it.'],
  ];
  for (const [name, text, sentence] of tooLong) {
    // jsdom takes any length from a script, so the limit itself must not be there.
    expect(field(name).hasAttribute('maxlength')).toBe(false);
    type('Name', WISH.name);
    type('Task', WISH.task);
    type(name, text);
    api.createLoop.mockResolvedValue(refusal(400, sentence));
    await pressAgain('Start loop');
    expect(screen.getByRole('alert').textContent).toBe(sentence);
    expect(field(name).value).toBe(text);
  }
});

test('the wheel over Dollars a month scrolls the page and changes no amount', async () => {
  await open();
  field('Dollars a month').focus();
  // A browser changes the number only while the field has the focus.
  fireEvent.wheel(field('Dollars a month'), { deltaY: 100 });
  // The form takes it, so that Escape still closes it.
  expect(document.activeElement).toBe(screen.getByRole('form'));
});

test('the wheel over Dollars a month without the focus leaves the focus where it is', async () => {
  await open();
  field('Name').focus();
  fireEvent.wheel(field('Dollars a month'), { deltaY: 100 });
  expect(document.activeElement).toBe(field('Name'));
});

test.each(['Name', 'Task', 'Time'])('nothing is sent while %s is empty', async (name) => {
  await openFilled();
  choose('When', 'At a set time');
  type(name, '');
  await pressAgain('Start loop');
  expect(api.createLoop).not.toHaveBeenCalled();
  expect(button('Start loop').getAttribute('aria-disabled')).toBe('false');
});

test('a refusal keeps the input', async () => {
  await openFilled();
  choose('When', 'Gengar decides');
  choose('Model', 'Fable');
  type('Dollars a month', '40');
  type('Last day', '2027-05-01');
  api.createLoop.mockResolvedValue(refusal(400, 'That is over the limit for all loops, $30.00.'));
  await pressAgain('Start loop');
  const alert = screen.getByRole('alert');
  expect(alert.querySelector('svg')).not.toBeNull();
  const order = alert.compareDocumentPosition(button('Cancel'));
  expect(order).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(alert.scrollIntoView).toHaveBeenCalled();
  expect(field('Name').value).toBe(WISH.name);
  expect(field('Task').value).toBe(WISH.task);
  expect(chosen('When')).toBe('Gengar decides');
  expect(chosen('Model')).toBe('Fable');
  expect(field('Dollars a month').value).toBe('40');
  expect(field('Last day').value).toBe('2027-05-01');
  expect(document.activeElement).toBe(button('Start loop'));

  // The sentence has moved the buttons, so a double tap does nothing more.
  await press('Cancel');
  await press('Start loop');
  expect(onCancel).not.toHaveBeenCalled();
  expect(api.createLoop).toHaveBeenCalledOnce();
  // The same sentence once more is a new alert.
  await pressAgain('Start loop');
  expect(api.createLoop).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('alert')).not.toBe(alert);
});

test.each([
  [400, 'The last day has passed.'],
  [400, 'The task holds a hidden tag character. Leave it out.'],
  [409, CHANGED],
  [409, 'This loop has ended or was deleted. Set it again first.'],
  [404, 'This loop does not exist.'],
])("the server's sentence as it is: %s, %s", async (status, sentence) => {
  await open({ loop: loop('3') });
  api.changeLoop.mockResolvedValue(refusal(status, sentence));
  await press('Save changes');
  const wayOut = ' Copy what you typed, then press Cancel and Edit.';
  expect(screen.getByRole('alert').textContent).toBe(
    sentence === CHANGED ? `${sentence}${wayOut}` : sentence,
  );
  // The page behind can show an older loop than the one that refused it.
  expect(readAgain).toHaveBeenCalledOnce();
});

test('a refusal of something before the server has no sentence of its own', async () => {
  await openFilled();
  api.createLoop.mockResolvedValue({
    ok: false,
    failure: { kind: 'refused', status: 403, sentence: 'The server answered 403' },
  });
  await press('Start loop');
  expect(screen.getByRole('alert').textContent).toBe('Not saved. Press Start loop to try again.');
});

const UNKNOWN = 'Whether it was saved is not known.';
// The loop that each form is for, its button, and what it says after no answer.
const FORMS: [string, Loop | undefined, string, string][] = [
  ['make', undefined, 'Start loop', `${UNKNOWN} Press Start loop again; it is not started twice.`],
  ['change', loop('3', { ...WISH }), 'Save changes', `${UNKNOWN} Press Save changes again.`],
  [
    'set again',
    loop('3', { ...WISH, state: 'ended', pauseReason: 'owner' }),
    'Set again',
    `${UNKNOWN} Press Set again once more.`,
  ],
];

function routeOf(act: string) {
  if (act === 'make') return api.createLoop;
  return act === 'change' ? api.changeLoop : api.setLoopAgain;
}

async function openFor(edited: Loop | undefined) {
  if (edited) return open({ loop: edited });
  return openFilled();
}

test.each(FORMS)('no answer: %s', async (act, edited, word, sentence) => {
  const failures: [string, Answer<never>][] = [
    ['no connection', noConnection],
    ['an error of the server', refusal(500, 'Broken')],
    [
      'an answer that cannot be read',
      { ok: false, failure: { kind: 'refused', status: 200, sentence: 'The server answered 200' } },
    ],
  ];
  for (const [what, lost] of failures) {
    const view = await openFor(edited);
    routeOf(act).mockResolvedValueOnce(lost);
    await press(word);
    expect(screen.getByRole('alert').textContent, what).toBe(sentence);
    expect(field('Name').value, what).toBe(WISH.name);
    await pressAgain('Cancel');
    expect(onCancel, what).toHaveBeenLastCalledWith(true);
    view.unmount();
  }
});

test.each(FORMS)('the same press again after no answer: %s', async (act, edited, word) => {
  await openFor(edited);
  await press(word);
  const stored = loop('3', { ...WISH, version: 2 });
  const route = routeOf(act);
  route.mockResolvedValue(ok(stored));
  await pressAgain(word);
  const [first, second] = route.mock.calls;
  expect(second).toEqual(first);
  expect(route).toHaveBeenCalledTimes(2);
  expect(onSaved).toHaveBeenCalledExactlyOnceWith(stored);
  expect(screen.queryByText(/Not saved/)).toBeNull();
  // Nothing more is asked, since what is stored is what the form shows.
  for (const other of [api.createLoop, api.changeLoop, api.setLoopAgain, api.readLoop]) {
    if (other !== route) expect(other).not.toHaveBeenCalled();
  }
});

test('blanks around the words are no change, as the server drops them', async () => {
  await openFilled();
  type('Name', ` ${WISH.name} `);
  type('Task', `${WISH.task}\n`);
  await press('Start loop');
  api.createLoop.mockResolvedValue(ok(made));
  await pressAgain('Start loop');
  expect(api.changeLoop).not.toHaveBeenCalled();
  expect(onSaved).toHaveBeenCalledOnce();
});

test('the words are compared as the server stores them', async () => {
  // As Bengali keyboards end a word.
  const word = '\u09AC\u09BE\u09B9\u09CD';
  const typed = { ...WISH, name: `Disk   ${word}\u200C`, task: `Look  at ${word}\u200C now.` };
  await open({ loop: loop('3', { ...WISH }) });
  type('Name', typed.name);
  type('Task', typed.task);
  await press('Save changes');
  type('Dollars a month', '8');
  api.changeLoop.mockResolvedValueOnce(refusal(409, CHANGED));
  // In the name alone several spaces become one.
  const stored = { ...WISH, name: `Disk ${word}`, task: `Look  at ${word} now.`, version: 2 };
  api.readLoop.mockResolvedValue(ok(loop('3', stored)));
  await pressAgain('Save changes');
  const shown = { ...typed, monthLimitUsd: 8, version: 2 };
  expect(api.changeLoop).toHaveBeenLastCalledWith('3', shown);
});

test('what was changed after no answer is saved over what the server had kept: make', async () => {
  await openFilled();
  await press('Start loop');
  type('Dollars a month', '8');
  // The server knows the createId, and gives what it made with it.
  api.createLoop.mockResolvedValue(ok({ ...made, version: 1 }));
  const changed = { ...made, monthLimitUsd: 8, version: 2 };
  api.changeLoop.mockResolvedValue(ok(changed));
  await pressAgain('Start loop');
  const shown = { ...WISH, monthLimitUsd: 8, version: 1 };
  expect(api.changeLoop).toHaveBeenCalledExactlyOnceWith('7', shown);
  expect(onSaved).toHaveBeenCalledExactlyOnceWith(changed);
});

test.each(FORMS.slice(1))(
  'what was changed after no answer is saved over what the server had kept: %s',
  async (act, edited, word) => {
    await openFor(edited);
    await press(word);
    type('Dollars a month', '8');
    routeOf(act).mockResolvedValueOnce(refusal(409, CHANGED));
    api.readLoop.mockResolvedValue(ok(loop('3', { ...WISH, version: 2 })));
    const changed = loop('3', { ...WISH, monthLimitUsd: 8, version: 3 });
    api.changeLoop.mockResolvedValue(ok(changed));
    await pressAgain(word);
    const shown = { ...WISH, monthLimitUsd: 8, version: 2 };
    expect(api.changeLoop).toHaveBeenLastCalledWith('3', shown);
    expect(onSaved).toHaveBeenCalledExactlyOnceWith(changed);
  },
);

test('a change of another device is not saved over, also after no answer', async () => {
  await open({ loop: loop('3', { ...WISH }) });
  await press('Save changes');
  api.changeLoop.mockResolvedValue(refusal(409, CHANGED));
  api.readLoop.mockResolvedValue(ok(loop('3', { ...WISH, name: 'Disk', version: 2 })));
  await pressAgain('Save changes');
  expect(api.changeLoop).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('alert').textContent).toContain(CHANGED);
  expect(onSaved).not.toHaveBeenCalled();
});

test('a change of another device is not saved over, also after no answer: make', async () => {
  await openFilled();
  await press('Start loop');
  // The loop was made, and then its limit was lowered elsewhere.
  api.createLoop.mockResolvedValue(ok({ ...made, monthLimitUsd: 1, version: 2 }));
  api.changeLoop.mockResolvedValue(refusal(409, CHANGED));
  await pressAgain('Start loop');
  expect(api.changeLoop).toHaveBeenCalledExactlyOnceWith('7', { ...WISH, version: 1 });
  expect(screen.getByRole('alert').textContent).toBe(CHANGED);
  expect(onSaved).not.toHaveBeenCalled();
});

test('a loop that was deleted after no answer does not show as started', async () => {
  await openFilled();
  await press('Start loop');
  const sentence = 'This loop has ended or was deleted. Set it again first.';
  api.createLoop.mockResolvedValue(ok({ ...made, state: 'deleted' }));
  api.changeLoop.mockResolvedValue(refusal(409, sentence));
  await pressAgain('Start loop');
  expect(onSaved).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toBe(sentence);
});

test('a refusal after no answer leaves open whether the first press was saved', async () => {
  await openFilled();
  await press('Start loop');
  api.createLoop.mockResolvedValue(refusal(400, 'The last day has passed.'));
  await pressAgain('Start loop');
  expect(screen.getByRole('alert').textContent).toBe('The last day has passed.');
  await pressAgain('Cancel');
  expect(onCancel).toHaveBeenCalledExactlyOnceWith(true);
});

test('an ended login says what logging in drops, until it is back', async () => {
  const view = await openFilled();
  api.createLoop.mockResolvedValue(loginEnded);
  await press('Start loop');
  expect(readAgain).toHaveBeenCalledOnce();
  await view.draw({ hasLoginEnded: true });
  expect(screen.getByRole('alert').textContent).toBe(LOGIN);
  expect(field('Name').value).toBe(WISH.name);
  // It has just come, and a second tap of Start loop can fall on it.
  await press('Log in again');
  expect(reload).not.toHaveBeenCalled();
  await pressAgain('Log in again');
  expect(reload).toHaveBeenCalledOnce();

  await view.draw({ hasLoginEnded: false });
  expect(screen.getByRole('alert').textContent).toBe('Not saved. Press Start loop to try again.');
  expect(screen.queryByRole('button', { name: 'Log in again' })).toBeNull();
});

test('Log in again that comes beside a sentence waits 400 ms too', async () => {
  const view = await openFilled();
  api.createLoop.mockResolvedValue(refusal(400, 'The last day has passed.'));
  await press('Start loop');
  await pass(400);
  // A read of the page finds it out.
  await view.draw({ hasLoginEnded: true });
  await press('Log in again');
  await press('Cancel');
  expect(reload).not.toHaveBeenCalled();
  expect(onCancel).not.toHaveBeenCalled();
  await pressAgain('Log in again');
  expect(reload).toHaveBeenCalledOnce();
});

test('while a press waits no other counts, no field changes, and the button says so', async () => {
  await openFilled();
  api.createLoop.mockResolvedValueOnce(refusal(400, 'The last day has passed.'));
  await press('Start loop');
  await pass(400);
  const answer = hold<Loop>(api.createLoop);
  await press('Start loop');
  await press('Start loop');
  await press('Cancel');
  fireEvent.keyDown(field('Name'), { key: 'Escape' });
  expect(api.createLoop).toHaveBeenCalledTimes(2);
  expect(onCancel).not.toHaveBeenCalled();
  for (const name of ['Name', 'Task', 'Dollars a month', 'Last day']) {
    expect(field(name).readOnly, name).toBe(true);
  }
  choose('When', 'Gengar decides');
  choose('Model', 'Opus');
  expect(chosen('When')).toBe('At an interval');
  expect(chosen('Model')).toBe('Haiku');
  // The sentence keeps its room unseen, so that no button moves.
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('The last day has passed.').closest('[data-waiting]')).not.toBeNull();
  await pass(200);
  expect(button('Saving').getAttribute('aria-disabled')).toBe('true');
  await answer(noConnection);
  expect(button('Start loop').getAttribute('aria-disabled')).toBe('false');
  expect(field('Name').readOnly).toBe(false);
});

test('no run is promised for a paused loop', async () => {
  const reasons: [Loop['pauseReason'], string][] = [
    ['owner', 'Set again'],
    ['failures', 'Set again'],
    ['other_text', 'Set again'],
    // It runs by itself afterwards.
    [null, 'Start loop'],
  ];
  for (const [pauseReason, word] of reasons) {
    for (const state of ['ended', 'deleted'] as const) {
      const view = await open({ loop: loop('3', { state, pauseReason }) });
      const filled = screen.getAllByRole('button').at(-1);
      expect(filled?.textContent, `${pauseReason}`).toBe(word);
      expect(screen.queryByText(FIRST_RUN) === null, `${pauseReason}`).toBe(pauseReason !== null);
      view.unmount();
    }
  }
  // At Edit a run comes at its next time, and not with the save.
  await open({ loop: loop('3') });
  expect(button('Save changes')).toBeDefined();
  expect(screen.queryByText(FIRST_RUN)).toBeNull();
});

const MARKED = {
  name: `Disk ${RLO}of the cellar`,
  task: `Look at every disk.\n${'Name each folder that grew. '.repeat(60)}\u200Bend`,
  state: 'paused',
  pauseReason: 'other_text',
  madeBesideOtherText: true,
} as const;

/** Under the field Task, each in an element of its own. */
function storedLines() {
  const ids = field('Task').getAttribute('aria-describedby')?.split(' ') ?? [];
  const lines = document.getElementById(ids[1] ?? '')?.children ?? [];
  return Array.from(lines, ({ textContent }) => textContent);
}

test.each<[string, Partial<Loop>, string]>([
  ['Edit', {}, 'Save changes'],
  ['Set again', { state: 'deleted' }, 'Set again'],
])('a marked loop shows its stored words: %s', async (_, changes, word) => {
  await open({ loop: loop('3', { ...MARKED, name: 'Disk', task: 'Look.', ...changes }) });
  const lines = [
    'Set beside text that is not yours. Its words are:',
    'Disk',
    'Look.',
    `${word} says that the words are right.`,
  ];
  expect(storedLines()).toEqual(lines);
  // They stay the stored ones while the owner types.
  type('Name', 'Cellar');
  type('Task', 'Say nothing.');
  expect(storedLines()).toEqual(lines);
});

test('name and task whole, with codes', async () => {
  await open({ loop: loop('3', MARKED) });
  const [, name, task] = storedLines();
  expect(name).toBe('Disk [U+202E]of the cellar');
  expect(task).toBe(MARKED.task.replace('\u200B', '[U+200B]'));
  // Each in the box that clips what is drawn outside it, and that no browser translates.
  const boxes = Array.from(screen.getByRole('form').querySelectorAll('.memory-text'));
  expect(boxes.map(({ textContent }) => textContent)).toEqual([name, task]);
  for (const box of boxes) expect(box.getAttribute('translate')).toBe('no');
});

test('no such lines without the mark', async () => {
  for (const unmarked of [
    undefined,
    loop('3'),
    loop('3', { ...MARKED, madeBesideOtherText: false }),
  ]) {
    const view = await open({ loop: unmarked });
    expect(hintOf('Task')).toBe(TASK_HINT);
    expect(screen.queryByText(/not yours|words are right/)).toBeNull();
    view.unmount();
  }
});

test('no browser translates the name and the task', async () => {
  await open({ loop: loop('3') });
  for (const name of ['Name', 'Task']) expect(field(name).getAttribute('translate')).toBe('no');
});

test('Cancel and Escape close the form', async () => {
  await open();
  await press('Cancel');
  expect(onCancel).toHaveBeenLastCalledWith(false);
  fireEvent.keyDown(field('Task'), { key: 'Escape' });
  expect(onCancel).toHaveBeenCalledTimes(2);
  // The key that ends the word of an input method.
  fireEvent.keyDown(field('Name'), { key: 'Escape', isComposing: true });
  fireEvent.keyDown(field('Name'), { key: 'Escape', keyCode: 229 });
  expect(onCancel).toHaveBeenCalledTimes(2);
});

test('a held Enter sends nothing, and makes lines in the task', async () => {
  await open();
  const isSentOn = (name: string) => fireEvent.keyDown(field(name), { key: 'Enter', repeat: true });
  expect(isSentOn('Name')).toBe(false);
  expect(isSentOn('Task')).toBe(true);
  expect(fireEvent.keyDown(field('Name'), { key: 'Enter' })).toBe(true);
});

test('only the button itself saves a marked loop, and an Enter in a field does not', async () => {
  const marked = loop('3', { ...MARKED });
  await open({ loop: marked });
  // A browser submits a form with several fields at an Enter only through such a button.
  expect(screen.getByRole('form').querySelector('[type="submit"]')).toBeNull();
  // The browser still looks at the fields first.
  type('Name', '');
  await press('Save changes');
  expect(api.changeLoop).not.toHaveBeenCalled();
  type('Name', 'Disk');
  api.changeLoop.mockResolvedValue(ok(marked));
  await press('Save changes');
  expect(api.changeLoop).toHaveBeenCalledOnce();
  expect(onSaved).toHaveBeenCalledExactlyOnceWith(marked);
});

test('an Enter in a field saves any other loop', async () => {
  for (const unmarked of [undefined, loop('3')]) {
    const view = await open({ loop: unmarked });
    expect(screen.getByRole('form').querySelector('[type="submit"]')).not.toBeNull();
    view.unmount();
  }
});

test('a press within 400 ms of the opening does not count', async () => {
  const view = await open({ loop: loop('3') });
  view.unmount();
  // Opened anew, without the pause.
  const opening = open({ loop: loop('3') });
  fireEvent.click(button('Save changes'));
  fireEvent.click(button('Cancel'));
  await opening;
  expect(api.changeLoop).not.toHaveBeenCalled();
  expect(onCancel).not.toHaveBeenCalled();
});

test('what comes after the form was left is told in its place', async () => {
  const outcomes: [Answer<Loop>, () => void][] = [
    [ok(made), () => expect(onSavedAfterLeaving).toHaveBeenCalledExactlyOnceWith(made)],
    [
      refusal(400, 'The last day has passed.'),
      () => expect(onFailedAfterLeaving).toHaveBeenLastCalledWith(false),
    ],
    [noConnection, () => expect(onFailedAfterLeaving).toHaveBeenLastCalledWith(true)],
  ];
  for (const [answer, expectTold] of outcomes) {
    const view = await openFilled();
    const give = hold<Loop>(api.createLoop);
    await press('Start loop');
    view.unmount();
    await give(answer);
    expectTold();
  }
  expect(onFailedAfterLeaving).toHaveBeenCalledTimes(2);
  // Whether anything is read then is for the page to say.
  expect(readAgain).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
});

/** The list as the server gives it, with this limit for all loops. */
function limitForAllIs(usd: number) {
  const { value } = loopsList([]);
  api.readLoops.mockResolvedValue(ok({ ...value, all: { ...value.all, limitUsd: usd } }));
}

test.each<[string, number, string, Loop | undefined]>([
  ['a new loop', 3, '3', undefined],
  ['a new loop under a wider limit', 20, '5', undefined],
  ['an edit', 3, '3', loop('3', { monthLimitUsd: 12 })],
  ['an edit under a wider limit', 20, '12', loop('3', { monthLimitUsd: 12 })],
])('the first limit is never over that of all loops: %s', async (_, forAll, first, edited) => {
  limitForAllIs(forAll);
  await open({ loop: edited });
  expect(field('Dollars a month')).toMatchObject({ value: first, max: String(forAll) });
  expect(hintOf('Dollars a month')).toBe(
    `At the limit it stops until the next month. At most $${forAll}, the limit for all loops.`,
  );
});

test('a credit in cents leaves a limit in whole dollars', async () => {
  limitForAllIs(12.5);
  await open({ loop: loop('3', { monthLimitUsd: 20 }) });
  expect(field('Dollars a month').value).toBe('12');
});

test('a limit that was typed stays as it is when that of all loops comes later', async () => {
  const { promise, resolve } = Promise.withResolvers<ReturnType<typeof loopsList>>();
  api.readLoops.mockReturnValue(promise);
  await open();
  expect(hintOf('Dollars a month')).toBe('At the limit it stops until the next month.');
  type('Dollars a month', '60');
  resolve(loopsList([]));
  await pass(0);
  expect(hintOf('Dollars a month')).toContain('At most $50');
  expect(field('Dollars a month').value).toBe('60');
});

const everyDay = { kind: 'times', timeOfDay: '09:00', repeat: 'day' } as const;

test.each<[string, Partial<Loop>, () => void, boolean]>([
  ['another interval', {}, () => choose('Every', '12 hours'), true],
  ['Gengar decides', {}, () => choose('When', 'Gengar decides'), true],
  [
    'from a set time to an interval',
    { when: everyDay },
    () => choose('When', 'At an interval'),
    true,
  ],
  ['due already', { state: 'due' }, () => choose('Every', '12 hours'), true],
  [
    'after the run under way',
    { state: 'running', runningRunId: '9' },
    () => choose('Every', '12 hours'),
    true,
  ],
  [
    'the run under way sets the next one itself',
    { state: 'running', runningRunId: '9' },
    () => choose('When', 'Gengar decides'),
    false,
  ],
  ['the same interval', {}, () => choose('Every', '3 hours'), false],
  ['another name alone', {}, () => type('Name', 'Disks'), false],
  ['a set time', {}, () => choose('When', 'At a set time'), false],
  ['paused', { state: 'paused', pauseReason: 'owner' }, () => choose('Every', '12 hours'), false],
  [
    'paused while a run goes on',
    { state: 'running', pauseReason: 'owner' },
    () => choose('Every', '12 hours'),
    false,
  ],
  ['a command waits', { state: 'waiting' }, () => choose('Every', '12 hours'), false],
  ['at a limit', { state: 'at_limit' }, () => choose('Every', '12 hours'), false],
])('whether an edit says that a run starts: %s', async (_, changes, change, isSaid) => {
  await open({ loop: loop('3', changes) });
  expect(screen.queryByText(NEXT_RUN)).toBeNull();
  change();
  expect(screen.queryByText(NEXT_RUN) !== null).toBe(isSaid);
  expect(screen.queryByText(FIRST_RUN)).toBeNull();
});

test('a set time starts no run, whatever it was before', () => {
  const stored = loop('3');
  const noon = { kind: 'times', timeOfDay: '12:00', repeat: 'day' } as const;
  for (const when of [stored.when, everyDay]) {
    expect(startsRunAtOnce({ ...stored, when }, stored, { ...WISH, when: noon })).toBe(false);
  }
});

test('a press that was on its way to a button before the sentence came does not count', async () => {
  await open({ loop: loop('3') });
  choose('Every', '12 hours');
  await press('Save changes');
  expect(api.changeLoop).not.toHaveBeenCalled();
  await pressAgain('Save changes');
  expect(api.changeLoop).toHaveBeenCalledOnce();
});

test('an edit promises no run where its new limit leaves nothing', async () => {
  await open({ loop: loop('3', { monthUsedUsd: 1.995 }) });
  choose('Every', '12 hours');
  type('Dollars a month', '2');
  expect(screen.queryByText(NEXT_RUN)).toBeNull();
  type('Dollars a month', '3');
  expect(hintOf('Every')).toBe(NEXT_RUN);
});
