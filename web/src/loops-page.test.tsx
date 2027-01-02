import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode, useRef, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { LoopsPlace } from './chat-address.ts';
import { createLoopsApiFake, loop, loopRow, loopsList } from './loops-api-fake.ts';
import { LoopsPage, type LoopsVisit } from './loops-page.tsx';
import type { LoopRow } from './loops-types.ts';
import { loginEnded, noConnection } from './memories-api-fake.ts';
import { createPushApiFake } from './push-api-fake.ts';
import { installPushBrowser, removePushBrowser } from './push-device-fake.ts';
import { type Push, usePush } from './push-device-state.ts';
import { useLoops } from './use-loops.ts';

let api: ReturnType<typeof createLoopsApiFake>;
// None where the page has nothing about notifications.
let pushApi: ReturnType<typeof createPushApiFake> | undefined;
let givenPush: Push | undefined; // in the place of one that the api answers for
let isReloading = false;
const say = vi.fn();
const takeBack = vi.fn();
const noteForm = vi.fn();
const formStep = { add: vi.fn(), leave: vi.fn() };
const onOpenLoop = vi.fn();
const onOpenNewLoop = vi.fn();
const onOpenView = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  api = createLoopsApiFake();
  pushApi = undefined;
  givenPush = undefined;
  isReloading = false;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

async function pass(milliseconds: number) {
  await act(() => vi.advanceTimersByTimeAsync(milliseconds));
}

const place: LoopsPlace = {};

const noPushApi = createPushApiFake();

function Harness({ isShown, hasLoginEnded }: { isShown: boolean; hasLoginEnded: boolean }) {
  const loops = useLoops(api, place, () => {});
  const [at, setAt] = useState({ place, isInSight: true });
  goTo = setAt;
  const push = usePush(pushApi ?? noPushApi, place, () => {});
  const visit = useRef<LoopsVisit>(undefined);
  if (!isShown) return null;
  return (
    <LoopsPage
      isInSight={at.isInSight}
      isSwitched={false}
      place={at.place}
      list={loops.list}
      problem={loops.problem}
      onRetry={loops.retry}
      readAgain={loops.readAgain}
      api={api}
      creditUsd={100}
      push={givenPush ?? (pushApi && push)}
      isReloading={isReloading}
      hasLoginEnded={hasLoginEnded}
      visit={visit}
      noteForm={noteForm}
      noteNewLoopForm={noteForm}
      formStep={formStep}
      say={say}
      takeBack={takeBack}
      onLoginEnded={() => {}}
      onOpenLoop={onOpenLoop}
      onOpenNewLoop={onOpenNewLoop}
      onOpenView={onOpenView}
    />
  );
}

let setShown: (isShown: boolean) => void;
let goTo: (at: { place: LoopsPlace; isInSight: boolean }) => void;

function Page({ hasLoginEnded = false }) {
  const [isShown, setIsShown] = useState(true);
  setShown = setIsShown;
  return <Harness isShown={isShown} hasLoginEnded={hasLoginEnded} />;
}

async function show(loops?: LoopRow[], hasLoginEnded = false) {
  if (loops) api.readLoops.mockResolvedValue(loopsList(loops));
  render(
    <StrictMode>
      <Page hasLoginEnded={hasLoginEnded} />
    </StrictMode>,
  );
  await pass(400);
}

function region() {
  return screen.getByRole('group', { name: 'Loops' });
}

function headings() {
  return screen.queryAllByRole('heading', { level: 2 }).map((one) => one.textContent);
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

async function press(name: string) {
  fireEvent.click(button(name));
  await pass(0);
}

async function fillAndStart(name: string) {
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: name } });
  fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'Look at the disk.' } });
  await pass(400);
  await press('Start loop');
}

test('the parts in their order, each under its heading, and the limit at the foot', async () => {
  await show([
    loopRow('1', { part: 'for_you', name: 'One' }),
    loopRow('2', { part: 'coming_up', name: 'Two' }),
    loopRow('3', { part: 'paused', name: 'Three' }),
    loopRow('4', { part: 'ended', name: 'Four' }),
    loopRow('5', { part: 'deleted', name: 'Five' }),
    loopRow('6', { part: 'coming_up', name: 'Six' }),
  ]);
  expect(headings()).toEqual([
    'For you',
    'Coming up',
    'Paused',
    'Ended',
    'Deleted in the last 7 days',
    'Limit for all loops',
  ]);
  const links = within(region()).getAllByRole('link');
  expect(links.map((one) => one.getAttribute('href'))).toEqual([
    '/reminders',
    '/loops',
    ...['1', '2', '6', '3', '4', '5'].map((id) => `/loops/${id}`),
  ]);
  expect(screen.getAllByRole('list')).toHaveLength(5);
});

test('Times are Kolkata time.', async () => {
  await show([loopRow('1')]);
  expect(screen.getByText('Times are Kolkata time.')).toBeDefined();
});

test('empty has its sentences and a quiet New loop, and no New loop over the list', async () => {
  await show([]);
  expect(screen.getByText('No loops yet.').className).toBe('all-memories-lead');
  expect(
    screen.getByText(
      'A loop repeats a task by itself and tells you only when there is something to say.',
    ),
  ).toBeDefined();
  expect(screen.getAllByRole('button', { name: 'New loop' })).toHaveLength(1);
  expect(button('New loop').classList.contains('quiet-button')).toBe(true);
  expect(headings()).toEqual(['Limit for all loops']);
});

test('the first read shows the row and no list, sentence or failure', async () => {
  api.readLoops.mockReturnValue(new Promise(() => {}));
  await show();
  expect(button('New loop').classList.contains('quiet-button')).toBe(false);
  expect(screen.queryByText('No loops yet.')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(headings()).toEqual([]);
});

test('a failed read says so over the kept list, and Try again reads again', async () => {
  await show([loopRow('1', { name: 'One' })]);
  api.readLoops.mockResolvedValue(noConnection);
  await pass(60_000);
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toBe('The loops did not load.');
  const link = screen.getByRole('link', { name: 'One' });
  expect(alert.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  api.readLoops.mockResolvedValue(loopsList([loopRow('1', { name: 'Two' })]));
  await press('Try again');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('link', { name: 'Two' })).toBeDefined();
  // The button went with the notice.
  expect(document.activeElement).toBe(region());
});

test('the focus of Try again goes to the page once the loops are there', async () => {
  api.readLoops.mockResolvedValue(noConnection);
  await show();
  const tryAgain = button('Try again');
  tryAgain.focus();
  expect(document.activeElement).toBe(tryAgain);
  api.readLoops.mockResolvedValue(loopsList([loopRow('1')]));
  await press('Try again');
  expect(tryAgain.isConnected).toBe(false);
  expect(document.activeElement).toBe(region());
});

test('the focus of the last loop goes to New loop once that loop is gone', async () => {
  await show([loopRow('1', { name: 'One' })]);
  const row = screen.getByRole('link', { name: 'One' });
  row.focus();
  expect(document.activeElement).toBe(row);
  api.readLoops.mockResolvedValue(loopsList([]));
  await pass(60_000);
  expect(row.isConnected).toBe(false);
  expect(document.activeElement).toBe(button('New loop'));
});

test('while the page loads anew for a login, no failure is told', async () => {
  isReloading = true;
  api.readLoops.mockResolvedValue(noConnection);
  await show();
  expect(screen.queryByText('The loops did not load.')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

test('no device gets notifications, and the line says what that means for loops', async () => {
  givenPush = {
    device: 'off',
    settings: { devicesOn: 0, hideWords: false, quietHours: null },
    isOffUnasked: false,
    canBeCounted: false,
    leaveOff: vi.fn(),
    turnOn: vi.fn(),
    turnOff: vi.fn(),
    turnOffOthers: vi.fn(),
    setHideWords: vi.fn(),
  } as unknown as Push;
  await show([loopRow('3')]);
  const line = 'No device gets notifications. What loops say shows only here.';
  expect(screen.getByText(line)).toBeTruthy();
});

test('a login that ended is told over the list, with the way back in', async () => {
  api.readLoops.mockResolvedValue(loginEnded);
  await show();
  expect(screen.getByRole('alert').textContent).toBe('Your login has ended.');
  expect(button('Log in again')).toBeDefined();
  expect(screen.queryByText('The loops did not load.')).toBeNull();
});

test('a login that ended elsewhere is told here as well', async () => {
  await show([loopRow('1')], true);
  expect(screen.getByRole('alert').textContent).toBe('Your login has ended.');
  // The notice has room under it and stays in sight, as that of a failed read.
  expect(screen.getByRole('alert').closest('.all-memories-notice')).not.toBeNull();
});

test('a form counts once as open and once as closed, also when the page goes with it', async () => {
  await show([]);
  await press('New loop');
  await pass(400);
  await press('Cancel');
  expect(noteForm.mock.calls).toEqual([[true], [false]]);
  noteForm.mockClear();
  await pass(400);
  await press('New loop');
  act(() => setShown(false));
  expect(noteForm.mock.calls).toEqual([[true], [false]]);
});

test('New loop opens the form in the place of the list, and notes it', async () => {
  await show([loopRow('1', { name: 'One' })]);
  await press('New loop');
  expect(screen.getByRole('form', { name: 'New loop' })).toBeDefined();
  expect(screen.queryByRole('link', { name: 'One' })).toBeNull();
  expect(noteForm).toHaveBeenLastCalledWith(true);
  expect(formStep.add).toHaveBeenCalledOnce();
});

test('Cancel brings the list back, with the focus on New loop', async () => {
  await show([loopRow('1')]);
  await press('New loop');
  await pass(400);
  await press('Cancel');
  expect(screen.queryByRole('form')).toBeNull();
  expect(document.activeElement).toBe(button('New loop'));
  expect(noteForm).toHaveBeenLastCalledWith(false);
  expect(formStep.leave).toHaveBeenCalledOnce();
});

test('the form opens at its top, and Cancel puts the list back where it stood', async () => {
  await show([loopRow('1')]);
  region().scrollTop = 240;
  await press('New loop');
  expect(region().scrollTop).toBe(0);
  region().scrollTop = 90;
  await pass(400);
  await press('Cancel');
  expect(region().scrollTop).toBe(240);
});

test('Cancel reads the list again only after a press that can have been saved', async () => {
  await show([]);
  await press('New loop');
  await pass(400);
  api.readLoops.mockClear();
  await press('Cancel');
  expect(api.readLoops).not.toHaveBeenCalled();

  api.createLoop.mockResolvedValue(noConnection as never);
  await pass(400);
  await press('New loop');
  await fillAndStart('Disk');
  await pass(400);
  api.readLoops.mockClear();
  api.readLoops.mockResolvedValue(loopsList([loopRow('9', { name: 'Disk' })]));
  await press('Cancel');
  expect(api.readLoops).toHaveBeenCalledOnce();
  expect(screen.getByRole('link', { name: 'Disk' })).toBeDefined();
});

test('the Back of the browser closes the form', async () => {
  await show([]);
  await press('New loop');
  await act(async () => formStep.add.mock.calls[0]?.[0]());
  expect(screen.queryByRole('form')).toBeNull();
  expect(document.activeElement).toBe(button('New loop'));
});

test('Start loop says that it started, and opens the page of the new loop', async () => {
  await show([]);
  api.createLoop.mockResolvedValue({ ok: true, value: loop('9', { name: 'Disk' }) });
  await press('New loop');
  await fillAndStart('Disk');
  expect(say).toHaveBeenCalledWith('Loop started: Disk');
  expect(onOpenNewLoop).toHaveBeenCalledExactlyOnceWith('9');
  expect(formStep.leave).not.toHaveBeenCalled();
});

test('a loop made after Back closed the form is told and read, and opens nothing', async () => {
  await show([]);
  let answer: (value: unknown) => void = () => {};
  api.createLoop.mockReturnValue(new Promise((resolve) => (answer = resolve)) as never);
  await press('New loop');
  await fillAndStart('Disk');
  await act(async () => formStep.add.mock.calls[0]?.[0]());
  api.readLoops.mockResolvedValue(loopsList([loopRow('9', { name: 'Disk' })]));
  await act(async () => answer({ ok: true, value: loop('9', { name: 'Disk' }) }));
  expect(say).toHaveBeenCalledWith('Loop started: Disk');
  expect(onOpenNewLoop).not.toHaveBeenCalled();
  expect(screen.getByRole('link', { name: 'Disk' })).toBeDefined();
});

test.each([
  ['in the chat', false, 0],
  ['at the list again', true, 1],
])(
  'a loop of a form that is laid aside, saved while the owner is %s',
  async (_, isInSight, told) => {
    await show([]);
    let answer: (value: unknown) => void = () => {};
    api.createLoop.mockReturnValue(new Promise((resolve) => (answer = resolve)) as never);
    await press('New loop');
    await fillAndStart('Disk');
    act(() => goTo({ place: {}, isInSight: false }));
    if (isInSight) act(() => goTo({ place: {}, isInSight }));
    await act(async () => answer({ ok: true, value: loop('9', { name: 'Disk' }) }));
    expect(say).toHaveBeenCalledTimes(told);
    expect(onOpenNewLoop).not.toHaveBeenCalled();
  },
);

test.each([
  [
    'a refusal',
    { ok: false, failure: { kind: 'refused', status: 400, sentence: 'No.', body: {} } },
  ],
  ['no answer', noConnection],
])('%s after Back closed the form is told over the list', async (kind, failed) => {
  await show([]);
  let answer: (value: unknown) => void = () => {};
  api.createLoop.mockReturnValue(new Promise((resolve) => (answer = resolve)) as never);
  await press('New loop');
  await fillAndStart('Disk');
  await act(async () => formStep.add.mock.calls[0]?.[0]());
  api.readLoops.mockClear();
  await act(async () => answer(failed));
  // A press without an answer can have been saved, so the list is read anew.
  expect(api.readLoops).toHaveBeenCalledTimes(kind === 'no answer' ? 1 : 0);
  expect(screen.getByRole('alert').textContent).toBe(
    kind === 'a refusal'
      ? 'Not saved. Press New loop to try again.'
      : 'Whether it was saved is not known. Check the list.',
  );
  await pass(400);
  await press('New loop');
  await act(async () => formStep.add.mock.calls[1]?.[0]());
  expect(screen.queryByRole('alert')).toBeNull();
});

test.each([
  ['a saved loop', { ok: true, value: loop('9') }],
  ['no answer', noConnection],
])('%s after the page was left reads the list, and tells nothing', async (_, answered) => {
  await show([]);
  let answer: (value: unknown) => void = () => {};
  api.createLoop.mockReturnValue(new Promise((resolve) => (answer = resolve)) as never);
  await press('New loop');
  await fillAndStart('Disk');
  act(() => setShown(false));
  say.mockClear();
  api.readLoops.mockClear();
  await act(async () => answer(answered));
  expect(say).not.toHaveBeenCalled();
  expect(onOpenNewLoop).not.toHaveBeenCalled();
  expect(api.readLoops).toHaveBeenCalledOnce();
});

test('the row of the views stands over every state of the list', async () => {
  const views = () => within(region()).getAllByRole('link').slice(0, 2);
  const rowIsFirst = () =>
    document
      .querySelector('.all-memories:not([hidden])')
      ?.firstElementChild?.contains(views()[0] as Node);
  api.readLoops.mockReturnValue(new Promise(() => {}));
  await show();
  expect(rowIsFirst()).toBe(true);
  cleanup();
  await show([]);
  expect(rowIsFirst()).toBe(true);
  cleanup();
  api.readLoops.mockResolvedValue(noConnection);
  await show();
  expect(rowIsFirst()).toBe(true);
  fireEvent.click(views()[0] as HTMLElement);
  expect(onOpenView).toHaveBeenCalledExactlyOnceWith('reminders');
});

test('a press on a row notes the place and opens the loop', async () => {
  await show([loopRow('1', { name: 'One' })]);
  fireEvent.click(screen.getByRole('link', { name: 'One' }));
  expect(onOpenLoop).toHaveBeenCalledExactlyOnceWith('1');
});

test('back from a loop the row has the focus and the page stands where it stood', async () => {
  await show([loopRow('1', { name: 'One' }), loopRow('2', { name: 'Two' })]);
  region().scrollTop = 30;
  fireEvent.click(screen.getByRole('link', { name: 'Two' }));
  act(() => setShown(false));
  act(() => setShown(true));
  expect(region().scrollTop).toBe(30);
  expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Two' }));
});

test.each([
  ['goes to another part', 'paused', 'Two'],
  ['goes', undefined, 'Three'],
] as const)('a focused row that %s leaves the focus in the list', async (_, part, focused) => {
  const rows = [
    loopRow('1', { name: 'One' }),
    loopRow('2', { name: 'Two' }),
    loopRow('3', { name: 'Three' }),
  ];
  await show(rows);
  act(() => screen.getByRole('link', { name: 'Two' }).focus());
  const next = part ? [rows[0], loopRow('2', { name: 'Two', part }), rows[2]] : [rows[0], rows[2]];
  api.readLoops.mockResolvedValue(loopsList(next as LoopRow[]));
  await pass(60_000);
  expect(document.activeElement).toBe(screen.getByRole('link', { name: focused }));
});

/** Each link and button stands where its turn in the page puts it. */
async function withPlaces(check: () => Promise<void>) {
  Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: function top(this: HTMLElement) {
      const all = [...document.querySelectorAll('a, button')];
      return { top: all.indexOf(this) * 10 } as DOMRect;
    },
  });
  try {
    await check();
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect');
  }
}

test('a press on what has just moved does nothing', async () => {
  await show([]);
  await withPlaces(async () => {
    api.readLoops.mockResolvedValue(loopsList([loopRow('1'), loopRow('2')]));
    await pass(60_000);
    await press('Change');
    expect(screen.queryByRole('form')).toBeNull();
    await pass(400);
    await press('Change');
    expect(screen.getByRole('form', { name: 'Limit for all loops' })).toBeDefined();
  });
});

test('steady taps on a row that moved are held anew each time', async () => {
  const one = loopRow('1', { name: 'One' });
  const two = loopRow('2', { name: 'Two' });
  await show([one, two]);
  const tap = () => {
    onOpenLoop.mockClear();
    fireEvent.click(screen.getByRole('link', { name: 'Two' }));
    return onOpenLoop.mock.calls.length;
  };
  await withPlaces(async () => {
    // The places are noted before the read that moves the rows.
    api.readLoops.mockResolvedValue(loopsList([one, two]));
    await pass(60_000);
    api.readLoops.mockResolvedValue(loopsList([two, one]));
    await pass(60_000);
    await pass(200);
    expect(tap()).toBe(0);
    await pass(190);
    expect(tap()).toBe(0);
    await pass(30);
    expect(tap()).toBe(0);
    await pass(400);
    expect(tap()).toBe(1);
  });
});

/** How often the app was told of an open setting or form, less how often of a closed one. */
function openCount() {
  return noteForm.mock.calls.reduce((count, [isOpen]) => count + (isOpen ? 1 : -1), 0);
}

test('with two settings open, closing one leaves the other noted', async () => {
  pushApi = createPushApiFake();
  installPushBrowser();
  try {
    await show([]);
    await pass(400);
    await press('Change');
    await pass(400);
    await press('Set quiet hours');
    expect(openCount()).toBe(2);
    await pass(400);
    const form = screen.getByRole('form', { name: 'Quiet hours' });
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    expect(openCount()).toBe(1);
    expect(screen.getByRole('form', { name: 'Limit for all loops' })).toBeDefined();
  } finally {
    removePushBrowser();
  }
});

test('a read of the limit from before a lost save does not close the setting', async () => {
  await show([]);
  await pass(400);
  await press('Change');
  await pass(400);
  // The read of the minute is under way as Save is pressed, and it brings the amount that is sent.
  let answerOld: (value: unknown) => void = () => {};
  api.readLoops.mockReturnValueOnce(new Promise((resolve) => (answerOld = resolve)) as never);
  await pass(60_000);
  api.readLoops.mockResolvedValue(noConnection);
  api.setLimitForAll.mockResolvedValue(noConnection);
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '30' } });
  await press('Save');
  const old = loopsList([]);
  if (old.ok) old.value.all = { ...old.value.all, limitUsd: 30 };
  await act(async () => answerOld(old));
  await pass(0);
  expect(screen.getByRole('form', { name: 'Limit for all loops' })).toBeDefined();
});

test('what the quiet hours did is not told over the form of a new loop', async () => {
  pushApi = createPushApiFake();
  const quietHours = { from: '22:00', to: '07:00' };
  pushApi.readPush.mockResolvedValue({
    ok: true,
    value: { publicKey: 'BAEC', hideWords: false, devicesOn: 1, quietHours },
  });
  const { promise, resolve } = Promise.withResolvers<{ ok: true; value: undefined }>();
  pushApi.setQuietHours.mockReturnValueOnce(promise);
  installPushBrowser();
  try {
    await show([]);
    await pass(400);
    await press('Turn off, quiet hours');
    await pass(400);
    await press('New loop');
    say.mockClear();
    await act(async () => resolve({ ok: true, value: undefined }));
    await pass(400);
    expect(say).not.toHaveBeenCalled();
  } finally {
    removePushBrowser();
  }
});

test('what the limit for all loops did is not told over the form of a new loop', async () => {
  await show([]);
  await pass(400);
  await press('Change');
  await pass(400);
  const { promise, resolve } = Promise.withResolvers<{ ok: true; value: undefined }>();
  api.setLimitForAll.mockReturnValueOnce(promise);
  await press('Save');
  await pass(400);
  await press('New loop');
  say.mockClear();
  await act(async () => resolve({ ok: true, value: undefined }));
  await pass(400);
  expect(say).not.toHaveBeenCalled();
});
