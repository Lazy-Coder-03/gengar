import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { LoopsPlace } from './chat-address.ts';
import { createLoopsApiFake, loop, runRow } from './loops-api-fake.ts';
import type { Loop, RunsList } from './loops-types.ts';
import { loginEnded, noConnection } from './memories-api-fake.ts';
import { OneLoop } from './one-loop.tsx';
import type { LoopVisit } from './one-loop-visit.ts';
import type { Answer } from './types.ts';

let api: ReturnType<typeof createLoopsApiFake>;
let isHidden: boolean;
const onLoginEnded = vi.fn();
const say = vi.fn();
const takeBack = vi.fn();
const onOpenRun = vi.fn();
const onOpenLoops = vi.fn();
const place: LoopsPlace = { loopId: '3' };
const visit: { current: LoopVisit | undefined } = { current: undefined };

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom has none.
  Element.prototype.scrollIntoView = vi.fn();
  isHidden = false;
  visit.current = undefined;
  api = createLoopsApiFake();
  api.readLoop.mockResolvedValue(ok(loop('3')));
  api.readRuns.mockResolvedValue(ok(runs('9')));
  for (const mock of [onLoginEnded, say, takeBack, onOpenRun, onOpenLoops]) mock.mockClear();
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() =>
    isHidden ? 'hidden' : 'visible',
  );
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function ok<Value>(value: Value): Answer<Value> {
  return { ok: true, value };
}

function runs(...ids: string[]): RunsList {
  return { runs: ids.map((id) => runRow(id, { timeLine: `Run ${id}` })), hasMore: false };
}

const gone: Answer<never> = {
  ok: false,
  failure: { kind: 'refused', status: 404, sentence: 'This loop does not exist.' },
};

function later(milliseconds: number) {
  return act(() => vi.advanceTimersByTimeAsync(milliseconds));
}

type Props = { loopId?: string; hasLoginEnded?: boolean; isReloading?: boolean };

function page({ loopId = '3', hasLoginEnded = false, isReloading = false }: Props = {}) {
  return (
    <StrictMode>
      <OneLoop
        // As the app does it: another loop gets a page of its own.
        key={loopId}
        loopId={loopId}
        place={place}
        isInSight={true}
        api={api}
        isReloading={isReloading}
        hasLoginEnded={hasLoginEnded}
        visit={visit}
        noteForm={() => {}}
        formStep={{ add: () => {}, leave: () => {} }}
        onLoginEnded={onLoginEnded}
        say={say}
        takeBack={takeBack}
        onOpenLoops={onOpenLoops}
        onOpenRun={onOpenRun}
      />
    </StrictMode>
  );
}

async function open(props?: Props) {
  const view = render(page(props));
  await later(0);
  return view;
}

function press(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
  return later(0);
}

function text() {
  return document.body.textContent ?? '';
}

test('no run yet', async () => {
  api.readRuns.mockResolvedValue(ok(runs()));
  await open();

  expect(screen.getByRole('heading', { name: 'Runs' })).toBeDefined();
  expect(screen.getByText('No run yet.')).toBeDefined();
  expect(screen.queryByRole('list')).toBeNull();
});

test('loading: All loops and grey rows, told once a load is no quick one', async () => {
  api.readLoop.mockReturnValue(new Promise(() => {}));
  const view = await open();

  expect(screen.getByRole('button', { name: 'All loops' })).toBeDefined();
  expect(say).not.toHaveBeenCalled();
  await later(300);
  expect(view.container.querySelectorAll('.skeleton').length).toBeGreaterThan(0);
  expect(say).toHaveBeenLastCalledWith('Loading the loop');
});

test('failed, with Try again', async () => {
  api.readLoop.mockResolvedValue(noConnection);
  await open();

  expect(screen.getByRole('alert').textContent).toBe('This loop did not load.');
  api.readLoop.mockResolvedValue(ok(loop('3')));
  await press('Try again');
  expect(screen.getByRole('heading', { name: 'Free disk space 3' })).toBeDefined();
  expect(screen.queryByRole('alert')).toBeNull();
  // Try again is gone, and the focus would go with it.
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'All loops' }));
});

test('a first read that failed is tried again by itself', async () => {
  api.readLoop.mockResolvedValue(noConnection);
  await open();
  api.readLoop.mockResolvedValue(ok(loop('3')));

  await later(60_000);
  expect(screen.getByRole('heading', { name: 'Free disk space 3' })).toBeDefined();
});

test('this loop is gone', async () => {
  api.readLoop.mockResolvedValue(gone);
  api.readRuns.mockResolvedValue(gone);
  await open();

  expect(screen.getByRole('alert').textContent).toBe('This loop is gone.');
  expect(screen.getByRole('button', { name: 'All loops' })).toBeDefined();
  expect(screen.queryByRole('heading')).toBeNull();
  api.readLoop.mockClear();
  await later(120_000);
  expect(api.readLoop).not.toHaveBeenCalled();
});

test('another 404 proves nothing', async () => {
  api.readLoop.mockResolvedValue({
    ok: false,
    failure: { kind: 'refused', status: 404, sentence: 'Not found' },
  });
  await open();

  expect(screen.getByRole('alert').textContent).toBe('This loop did not load.');
});

test('the runs failed alone', async () => {
  api.readRuns.mockResolvedValue(noConnection);
  await open();

  expect(screen.getByRole('heading', { name: 'Free disk space 3' })).toBeDefined();
  expect(screen.getByRole('alert').textContent).toBe('The runs did not load.');
  api.readRuns.mockResolvedValue(ok(runs('9')));
  await press('Try again');
  expect(screen.getByRole('link', { name: 'Run 9' })).toBeDefined();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Runs' }));
});

test('a login that ended at the runs alone leaves no grey rows', async () => {
  api.readRuns.mockResolvedValue(loginEnded);
  await open();
  await later(300);

  expect(screen.getByRole('button', { name: 'Log in again' })).toBeDefined();
  expect(document.querySelector('.skeleton')).toBeNull();
  expect(screen.queryByText('The runs did not load.')).toBeNull();
});

test('login ended', async () => {
  api.readLoop.mockResolvedValue(loginEnded);
  api.readRuns.mockResolvedValue(loginEnded);
  await open();

  expect(screen.getByRole('alert').textContent).toBe('Your login has ended.');
  expect(screen.getByRole('button', { name: 'Log in again' })).toBeDefined();
  expect(onLoginEnded).toHaveBeenCalled();
  api.readLoop.mockClear();
  await later(120_000);
  expect(api.readLoop).not.toHaveBeenCalled();
});

test('a login that ends while the loop is shown stops the reads until the next look', async () => {
  await open();
  api.readLoop.mockResolvedValue(loginEnded);
  await later(60_000);

  expect(screen.getByRole('button', { name: 'Log in again' })).toBeDefined();
  expect(screen.getByRole('heading', { name: 'Free disk space 3' })).toBeDefined();
  api.readLoop.mockClear();
  await later(120_000);
  expect(api.readLoop).not.toHaveBeenCalled();

  api.readLoop.mockResolvedValue(ok(loop('3')));
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(screen.queryByRole('button', { name: 'Log in again' })).toBeNull();
});

test('a login that ended elsewhere stops the reads too', async () => {
  const view = await open();
  view.rerender(page({ hasLoginEnded: true }));
  api.readLoop.mockClear();

  await later(120_000);
  expect(api.readLoop).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Log in again' })).toBeDefined();
});

test('while the page loads anew for a login, no failure is told', async () => {
  api.readLoop.mockResolvedValue(loginEnded);
  await open({ isReloading: true, hasLoginEnded: true });
  await later(300);

  expect(screen.queryByRole('alert')).toBeNull();
  expect(document.querySelector('.skeleton')).not.toBeNull();
});

test('a loop that runs is read every 5 seconds, and not while the page is hidden', async () => {
  api.readLoop.mockResolvedValue(ok(loop('3', { state: 'running', runningRunId: '9' })));
  await open();
  api.readLoop.mockClear();

  await later(5_000);
  expect(api.readLoop).toHaveBeenCalledTimes(1);
  isHidden = true;
  await later(20_000);
  expect(api.readLoop).toHaveBeenCalledTimes(1);
});

test('a loop that is due is read every 5 seconds until its run shows, for a minute at most', async () => {
  const readsIn = async (milliseconds: number) => {
    const before = api.readLoop.mock.calls.length;
    // In steps, since what a timer changes is drawn only at the end of each.
    for (let passed = 0; passed < milliseconds; passed += 1_000) await later(1_000);
    return api.readLoop.mock.calls.length - before;
  };
  api.readLoop.mockResolvedValue(ok(loop('3', { state: 'due' })));
  await open();
  expect(await readsIn(20_000)).toBe(4);
  // Its run came and went between two reads.
  api.readLoop.mockResolvedValue(ok(loop('3', { state: 'coming_up' })));
  expect(await readsIn(5_000)).toBe(1);
  expect(await readsIn(55_000)).toBe(0);

  // Due anew, with another run that holds the place or a server that starts none.
  api.readLoop.mockResolvedValue(ok(loop('3', { state: 'due' })));
  expect(await readsIn(5_000)).toBe(1);
  expect(await readsIn(59_000)).toBe(11);
  expect(await readsIn(600_000)).toBe(10);
  // A look reads once, and does not begin anew.
  act(() => void window.dispatchEvent(new Event('focus')));
  await later(0);
  expect(await readsIn(50_000)).toBeLessThanOrEqual(1);
  api.readLoop.mockResolvedValue(ok(loop('3', { state: 'running', runningRunId: '9' })));
  await later(60_000);
  expect(await readsIn(20_000)).toBe(4);
  // The next time that it is due has a minute of its own.
  api.readLoop.mockResolvedValue(ok(loop('3', { state: 'due' })));
  await later(5_000);
  expect(await readsIn(50_000)).toBe(10);
});

test('a loop that is due is not read while the page is hidden', async () => {
  api.readLoop.mockResolvedValue(ok(loop('3', { state: 'due' })));
  await open();
  isHidden = true;
  const before = api.readLoop.mock.calls.length;
  await later(300_000);
  expect(api.readLoop).toHaveBeenCalledTimes(before);
});

test('an answer slower than the wait between reads still counts', async () => {
  const slow = (value: Loop) =>
    new Promise<Answer<Loop>>((resolve) => setTimeout(() => resolve(ok(value)), 8_000));
  api.readLoop.mockResolvedValue(ok(loop('3', { state: 'running', runningRunId: '9' })));
  await open();
  api.readLoop.mockImplementation(() => slow(loop('3', { stateLine: 'Next run later' })));

  await later(5_000 + 8_000);
  expect(text()).toContain('Next run later');
});

test('a read that fails leaves what is shown', async () => {
  await open();
  api.readLoop.mockResolvedValue(noConnection);
  api.readRuns.mockResolvedValue(noConnection);
  await later(60_000);

  expect(screen.getByRole('heading', { name: 'Free disk space 3' })).toBeDefined();
  expect(screen.getByRole('link', { name: 'Run 9' })).toBeDefined();
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a command that begins to wait is told once', async () => {
  await open();
  expect(say).not.toHaveBeenCalled();
  const stateLine = 'A command waits for your answer. No run starts before that.';
  // Each read of the server's gives another object.
  api.readLoop.mockImplementation(async () =>
    ok(loop('3', { state: 'waiting', waitingRunId: '9', stateLine })),
  );
  await later(60_000);
  await later(60_000);

  expect(say.mock.calls).toEqual([[stateLine]]);
});

test('a loop that already waits on arrival is not told', async () => {
  api.readLoop.mockResolvedValue(ok(loop('3', { state: 'waiting', waitingRunId: '9' })));
  await open();

  expect(say).not.toHaveBeenCalled();
});

test('an older answer that comes after a newer one changes nothing', async () => {
  await open();
  let answerFirst = (_: Answer<Loop>) => {};
  api.readLoop.mockReturnValueOnce(
    new Promise((resolve) => {
      answerFirst = resolve;
    }),
  );
  await later(60_000);
  api.readLoop.mockResolvedValue(ok(loop('3', { stateLine: 'Next run later' })));
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  await act(async () => answerFirst(ok(loop('3', { stateLine: 'Next run sooner' }))));

  expect(text()).toContain('Next run later');
});

test('Show command while one waits, and what a paused loop says under its state', async () => {
  const stateLine = 'A command waits for your answer. No run starts before that.';
  api.readLoop.mockResolvedValue(
    ok(loop('3', { state: 'waiting', waitingRunId: '9', stateLine, pausedLine: 'Paused by you' })),
  );
  await open();

  expect(text()).toContain(`${stateLine}Paused by youShow command`);
  expect(screen.queryByRole('button', { name: 'Show run' })).toBeNull();
  expect(screen.getByText(stateLine).closest('.one-loop-danger')).not.toBeNull();
  await press('Show command');
  expect(onOpenRun).toHaveBeenCalledWith('9');
});

test('Show run while it runs', async () => {
  api.readLoop.mockResolvedValue(ok(loop('3', { state: 'running', runningRunId: '8' })));
  await open();

  await press('Show run');
  expect(onOpenRun).toHaveBeenCalledWith('8');
});

test('amber only for a command that waits and a pause after failures', async () => {
  api.readLoop.mockResolvedValue(
    ok(loop('3', { state: 'paused', pauseReason: 'failures', stateLine: 'Paused: 3 failed.' })),
  );
  await open();
  expect(screen.getByText('Paused: 3 failed.').closest('.one-loop-danger')).not.toBeNull();

  cleanup();
  api.readLoop.mockResolvedValue(
    ok(loop('3', { state: 'paused', pauseReason: 'owner', stateLine: 'Paused by you' })),
  );
  await open();
  expect(document.querySelector('.one-loop-danger')).toBeNull();
});

test('what it said last, and the facts', async () => {
  const saidLast = { runId: '7', timeLine: 'Thu 31 Dec 2026, 09:00', words: 'Disk \u202Eeht' };
  api.readLoop.mockResolvedValue(ok(loop('3', { saidLast })));
  await open();

  expect(screen.getByRole('heading', { name: 'What it said last' })).toBeDefined();
  expect(text()).toContain('Thu 31 Dec 2026, 09:00Disk [U+202E]ehtRead it');
  await press('Read it');
  expect(onOpenRun).toHaveBeenCalledWith('7');
  const facts = [...document.querySelectorAll('dl > div')].map((one) => one.textContent);
  expect(facts).toEqual([
    'WhenEvery 3 hours',
    'ModelHaiku',
    'This month$0.00 of $5.00',
    'In all$0.00',
    'Last daySun 31 Jan 2027',
  ]);
});

test('without words said there is no part for them', async () => {
  await open();

  expect(screen.queryByRole('heading', { name: 'What it said last' })).toBeNull();
  await press('All loops');
  expect(onOpenLoops).toHaveBeenCalled();
});

test('no browser translates the name, the words or the task', async () => {
  const saidLast = { runId: '7', timeLine: 'Thu', words: 'The disk is full' };
  api.readLoop.mockResolvedValue(ok(loop('3', { saidLast })));
  await open();

  for (const words of ['Free disk space 3', 'The disk is full', loop('3').task]) {
    expect(screen.getByText(words).closest('[translate="no"]')).not.toBeNull();
  }
});

test('the warning over the task only while it is paused for text of others', async () => {
  const warning = /Read it before you press Resume/;
  const other = { state: 'paused', pauseReason: 'other_text', madeBesideOtherText: true } as const;
  api.readLoop.mockResolvedValue(ok(loop('3', other)));
  await open();
  expect(screen.getByText(warning).textContent).toBe(
    'This task was set beside text that is not yours. Read it before you press Resume.',
  );

  cleanup();
  api.readLoop.mockResolvedValue(ok(loop('3', { ...other, madeBesideOtherText: false })));
  await open();
  expect(screen.queryByText(warning)).toBeNull();
});

test('no warning on a loop that is deleted or ended, and one while a run of it goes on', async () => {
  const other = { pauseReason: 'other_text', madeBesideOtherText: true } as const;
  for (const state of ['deleted', 'ended', 'waiting', 'running'] as const) {
    api.readLoop.mockResolvedValue(ok(loop('3', { ...other, state })));
    await open();
    const warning = screen.queryByText(/Read it before you press Resume/);
    expect(warning === null, state).toBe(state === 'deleted' || state === 'ended');
    cleanup();
  }
});

test('the words of a command that waits go with it, so that the next one is told', async () => {
  await open();
  const stateLine = 'A command waits for your answer. No run starts before that.';
  api.readLoop.mockImplementation(async () =>
    ok(loop('3', { state: 'waiting', waitingRunId: '9', stateLine })),
  );
  await later(60_000);
  expect(takeBack).not.toHaveBeenCalledWith(stateLine);
  api.readLoop.mockImplementation(async () => ok(loop('3')));
  await later(60_000);

  expect(takeBack).toHaveBeenCalledWith(stateLine);
});

test('Show run keeps the focus as it becomes Show command', async () => {
  api.readLoop.mockResolvedValue(ok(loop('3', { state: 'running', runningRunId: '9' })));
  await open();
  screen.getByRole('button', { name: 'Show run' }).focus();
  api.readLoop.mockResolvedValue(ok(loop('3', { state: 'waiting', waitingRunId: '9' })));
  await later(5_000);

  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show command' }));
});

test('what scrolls takes the focus of a button that is gone', async () => {
  api.readLoop.mockResolvedValue(ok(loop('3', { state: 'running', runningRunId: '9' })));
  await open();
  screen.getByRole('button', { name: 'Show run' }).focus();
  api.readLoop.mockResolvedValue(ok(loop('3')));
  await later(5_000);

  expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Loop' }));
});

test('what scrolls takes the focus of a Try again that a timed read removed', async () => {
  api.readRuns.mockResolvedValue(noConnection);
  await open();
  screen.getByRole('button', { name: 'Try again' }).focus();
  api.readRuns.mockResolvedValue(ok(runs('9')));
  await later(60_000);

  expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Loop' }));
});

test('what scrolls takes the focus of Log in again once the login is back', async () => {
  await open();
  api.readLoop.mockResolvedValue(loginEnded);
  await later(60_000);
  screen.getByRole('button', { name: 'Log in again' }).focus();
  api.readLoop.mockResolvedValue(ok(loop('3')));
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });

  expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Loop' }));
});

test('a drop on the page does not open the file in the browser', async () => {
  await open();
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.assign(event, { dataTransfer: { types: ['Files'], items: [] } });

  document.body.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
});

test('Show 100 more adds the runs before the last one', async () => {
  api.readRuns.mockImplementation(async (_, before) =>
    ok(before === undefined ? { ...runs('9'), hasMore: true } : runs('8')),
  );
  await open();

  await press('Show 100 more');
  expect(api.readRuns).toHaveBeenLastCalledWith('3', '9');
  expect(screen.getAllByRole('link').map((one) => one.getAttribute('href'))).toEqual([
    '/loops/3/9',
    '/loops/3/8',
  ]);
  expect(screen.queryByRole('button', { name: 'Show 100 more' })).toBeNull();

  // A later read of the newest keeps the older ones.
  await later(60_000);
  expect(screen.getAllByRole('link')).toHaveLength(2);
  expect(screen.queryByRole('button', { name: 'Show 100 more' })).toBeNull();
});

test('a second press of Show 100 more asks nothing while the first is answered', async () => {
  api.readRuns.mockImplementation((_, before) =>
    before === undefined
      ? Promise.resolve(ok({ ...runs('9'), hasMore: true }))
      : new Promise(() => {}),
  );
  await open();

  const more = screen.getByRole('button', { name: 'Show 100 more' });
  fireEvent.click(more);
  await later(0);
  fireEvent.click(more);
  await later(0);
  expect(api.readRuns.mock.calls.filter(([, before]) => before !== undefined)).toHaveLength(1);
});

test('older runs that did not come are asked for again by the same button', async () => {
  api.readRuns.mockImplementation(async (_, before) =>
    before === undefined ? ok({ ...runs('9'), hasMore: true }) : noConnection,
  );
  await open();

  await press('Show 100 more');
  expect(screen.getByRole('alert').textContent).toBe('The older runs did not load.');
  expect(screen.getByRole('button', { name: 'Show 100 more' })).toBeDefined();
});

// The acts of a loop: Pause, Resume, Delete and Stop.

/** An answer that comes when the test gives it. */
function held<Value>() {
  let give = (_: Answer<Value>) => {};
  const answer = new Promise<Answer<Value>>((resolve) => {
    give = resolve;
  });
  return { answer, give: (value: Answer<Value>) => act(async () => give(value)) };
}

const done: Answer<undefined> = { ok: true, value: undefined };
const conflict: Answer<never> = {
  ok: false,
  failure: { kind: 'refused', status: 409, sentence: 'This loop has ended or was deleted.' },
};
const paused = { state: 'paused', pauseReason: 'owner', stateLine: 'Paused by you' } as const;
const running = { state: 'running', runningRunId: '8' } as const;

function button(name: string) {
  return screen.getByRole('button', { name });
}

function names() {
  return [...document.querySelectorAll('button')]
    .map((one) => one.querySelector('[aria-hidden]')?.textContent ?? one.textContent)
    .filter((name) => name !== 'All loops');
}

test('each state offers its acts', async () => {
  const states: [Partial<Loop>, string[]][] = [
    [{}, ['Edit', 'Pause', 'Delete']],
    [{ state: 'due' }, ['Edit', 'Pause', 'Delete']],
    [{ state: 'at_limit' }, ['Edit', 'Pause', 'Delete']],
    [{ state: 'waiting', waitingRunId: '9' }, ['Show command', 'Edit', 'Pause', 'Delete']],
    [running, ['Stop', 'Show run', 'Edit', 'Pause', 'Delete']],
    [{ ...running, pauseReason: 'owner' }, ['Stop', 'Show run', 'Edit', 'Resume', 'Delete']],
    [paused, ['Edit', 'Resume', 'Delete']],
    [{ state: 'ended' }, ['Set again', 'Delete']],
    // A paused loop that ended has no Resume.
    [{ state: 'ended', pauseReason: 'owner' }, ['Set again', 'Delete']],
    [{ state: 'deleted' }, ['Set again']],
  ];
  for (const [changes, offered] of states) {
    api.readLoop.mockResolvedValue(ok(loop('3', changes)));
    await open();
    expect(names(), JSON.stringify(changes)).toEqual(offered);
    cleanup();
  }
});

test('Stop is named with its loop', async () => {
  api.readLoop.mockResolvedValue(ok(loop('3', running)));
  await open();

  expect(button('Stop, Free disk space 3')).toBeDefined();
});

test('saving', async () => {
  const pause = held<Loop>();
  api.pauseLoop.mockReturnValue(pause.answer);
  await open();

  await press('Pause');
  expect(button('Pause').getAttribute('aria-disabled')).toBe('true');
  expect(button('Delete').getAttribute('aria-disabled')).toBe('true');
  await later(199);
  expect(screen.queryByRole('button', { name: 'Saving' })).toBeNull();
  await later(1);
  expect(button('Saving').getAttribute('aria-disabled')).toBe('true');

  api.readLoop.mockResolvedValue(ok(loop('3', paused)));
  await pause.give(ok(loop('3', paused)));
  expect(button('Resume').getAttribute('aria-disabled')).toBe('false');
  expect(button('Delete').getAttribute('aria-disabled')).toBe('false');
  expect(text()).toContain('Paused by you');
});

test('saving: a read that began before the press does not bring the old loop back', async () => {
  await open();
  const slow = held<Loop>();
  api.readLoop.mockReturnValueOnce(slow.answer);
  await later(60_000);
  api.pauseLoop.mockResolvedValue(ok(loop('3', paused)));
  api.readLoop.mockReturnValue(new Promise(() => {}));
  await press('Pause');
  await slow.give(ok(loop('3')));

  expect(button('Resume')).toBeDefined();
});

test('an answer that was lost: not known, and read again a few seconds later', async () => {
  api.pauseLoop.mockResolvedValue(noConnection);
  api.deleteLoop.mockResolvedValue({
    ok: false,
    failure: { kind: 'refused', status: 502, sentence: 'Bad gateway' },
  });
  await open();
  api.readLoop.mockClear();

  await press('Pause');
  expect(screen.getByRole('alert').textContent).toBe(
    'Whether it was saved is not known. Press Pause again.',
  );
  expect(screen.getByRole('alert').querySelector('svg')).not.toBeNull();
  expect(button('Pause').getAttribute('aria-disabled')).toBe('false');
  // Without a connection a read would fail as well, and soon after it can be back.
  await later(2_999);
  expect(api.readLoop).not.toHaveBeenCalled();
  await later(1);
  expect(api.readLoop).toHaveBeenCalledTimes(1);
  await later(10_000);
  expect(api.readLoop).toHaveBeenCalledTimes(1);

  await press('Delete');
  expect(screen.getByRole('alert').textContent).toBe(
    'Whether it was saved is not known. Press Delete again.',
  );
  // At once, and once more for what the server had not ended by then.
  expect(api.readLoop).toHaveBeenCalledTimes(2);
  await later(3_000);
  expect(api.readLoop).toHaveBeenCalledTimes(3);
});

test('what a failed press came to is brought into view once for each press', async () => {
  const shown = () =>
    vi
      .mocked(Element.prototype.scrollIntoView)
      .mock.contexts.filter((one) => (one as Element).matches('.one-loop-failure')).length;
  api.pauseLoop.mockResolvedValue(noConnection);
  await open();
  await press('Pause');
  expect(shown()).toBe(1);
  // A later read draws the page again, and the owner can have scrolled on.
  await later(65_000);
  expect(screen.getByRole('alert')).toBeDefined();
  expect(shown()).toBe(1);

  const answer = held<Loop>();
  api.pauseLoop.mockReturnValue(answer.answer);
  await press('Pause');
  expect(shown()).toBe(1);
  await answer.give(noConnection);
  expect(shown()).toBe(2);
});

test('a refused press is not saved', async () => {
  const refused: Answer<never> = {
    ok: false,
    failure: { kind: 'refused', status: 400, sentence: 'No.', body: {} },
  };
  api.pauseLoop.mockResolvedValue(refused);
  await open();
  await press('Pause');
  expect(screen.getByRole('alert').textContent).toBe('Not saved. Press Pause to try again.');
  // It is known, so the one read at once is enough.
  api.readLoop.mockClear();
  await later(10_000);
  expect(api.readLoop).not.toHaveBeenCalled();
});

test('the read after a lost answer comes with no other press and at no other page', async () => {
  api.pauseLoop.mockResolvedValue(noConnection);
  const view = await open();
  await press('Pause');
  view.unmount();
  api.readLoop.mockClear();
  await later(10_000);
  expect(api.readLoop).not.toHaveBeenCalled();
});

test('what Pause and Resume did stands under them until the next press or state', async () => {
  const under = () => document.querySelector('.one-loop-done')?.textContent;
  api.readLoop.mockResolvedValue(ok(loop('3', running)));
  await open();
  const pausedLater = { ...running, pauseReason: 'owner' } as const;
  api.pauseLoop.mockResolvedValue(ok(loop('3', pausedLater)));
  api.readLoop.mockResolvedValue(ok(loop('3', pausedLater)));
  await press('Pause');
  expect(under()).toBe('Paused. The run under way goes on.');
  expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts.at(-1)).toBe(
    document.querySelector('.one-loop-done'),
  );
  await later(5_000);
  expect(under()).toBe('Paused. The run under way goes on.');
  // The run has ended.
  api.readLoop.mockResolvedValue(ok(loop('3', paused)));
  await later(5_000);
  expect(under()).toBeUndefined();

  api.resumeLoop.mockResolvedValue(ok(loop('3')));
  api.readLoop.mockResolvedValue(ok(loop('3')));
  await press('Resume');
  expect(under()).toBe('Resumed.');
  await later(400);
  api.pauseLoop.mockReturnValue(held<Loop>().answer);
  await press('Pause');
  expect(under()).toBeUndefined();
});

/** A run that the page names over the facts, with its button. */
function lastRun() {
  const heading = screen.queryByRole('heading', { name: 'Last run' });
  const words = [heading?.nextElementSibling, heading?.nextElementSibling?.nextElementSibling];
  return heading && words.map((one) => one?.textContent);
}

test.each([
  ['no_result', 'Ended without a result. Read the run.'],
  ['failed', 'Failed. The reply broke off.'],
  ['limit', 'Cut off at the limit of $5.00'],
  ['server_stopped', 'Cut off when the server stopped'],
  ['denied', 'Ended after you denied a command'],
  ['stopped', 'Stopped by you'],
] as const)(
  'the newest run that ended is named over an older one that said words: %s',
  async (result, resultLine) => {
    const saidLast = { runId: '7', timeLine: 'Run 7', words: 'The disk is full.' };
    api.readLoop.mockResolvedValue(ok(loop('3', { saidLast })));
    const newest = runRow('9', { timeLine: 'Fri 1 Jan 2027, 10:00', result, resultLine });
    const open9 = {
      ...runRow('10'),
      state: 'running',
      result: null,
      resultLine: 'Running',
    } as const;
    api.readRuns.mockResolvedValue(ok({ runs: [open9, newest, runRow('7')], hasMore: false }));
    await open();
    expect(lastRun()).toEqual(['Fri 1 Jan 2027, 10:00', resultLine]);
    const said = screen.getByRole('heading', { name: 'What it said last' });
    expect(screen.getByRole('heading', { name: 'Last run' }).compareDocumentPosition(said)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    await press('Read the run');
    expect(onOpenRun).toHaveBeenCalledExactlyOnceWith('9');
  },
);

test.each(['said', 'nothing'] as const)(
  'a newest run that %s needs no place of its own',
  async (result) => {
    api.readRuns.mockResolvedValue(
      ok({ runs: [runRow('9', { result }), runRow('7', { result: 'failed' })], hasMore: false }),
    );
    await open();
    expect(lastRun()).toBeNull();
  },
);

test('not saved: the words go with the button that they name', async () => {
  api.pauseLoop.mockResolvedValue(noConnection);
  await open();
  await press('Pause');

  // It was saved after all, which the next read finds out.
  api.readLoop.mockResolvedValue(ok(loop('3', paused)));
  await later(60_000);
  expect(screen.queryByRole('alert')).toBeNull();
  api.readLoop.mockResolvedValue(ok(loop('3')));
  await later(60_000);
  expect(screen.queryByRole('alert')).toBeNull();
});

test('not saved: words that are out of date keep their room while the next press waits', async () => {
  await open();
  await press('Pause');
  const remove = held<Loop>();
  api.deleteLoop.mockReturnValue(remove.answer);
  await press('Delete');
  // The read shows that the first press was saved after all.
  api.readLoop.mockResolvedValue(ok(loop('3', paused)));
  await later(60_000);
  expect(button('Resume')).toBeDefined();
  expect(
    screen.getByText('Whether it was saved is not known. Press Pause again.').parentElement,
  ).toMatchObject({
    dataset: { waiting: 'true' },
  });

  await remove.give(ok(loop('3', paused)));
  expect(screen.queryByText(/not known/)).toBeNull();
});

test('not saved: words that are still true stay after the next read', async () => {
  await open();
  await press('Pause');
  await later(60_000);
  expect(screen.getByRole('alert').textContent).toBe(
    'Whether it was saved is not known. Press Pause again.',
  );

  // Once the loop offers Pause no more, they go.
  api.readLoop.mockResolvedValue(ok(loop('3', paused)));
  await later(60_000);
  expect(screen.queryByText(/not known/)).toBeNull();
});

test('not saved: after the login has ended nothing more is read', async () => {
  api.pauseLoop.mockResolvedValue(loginEnded);
  await open();
  api.readLoop.mockClear();
  await press('Pause');

  expect(onLoginEnded).toHaveBeenCalled();
  expect(api.readLoop).not.toHaveBeenCalled();
});

test('changed meanwhile', async () => {
  api.pauseLoop.mockResolvedValue(conflict);
  await open();
  api.readLoop.mockResolvedValue(ok(loop('3', { state: 'deleted' })));
  await press('Pause');

  // The button is gone, and what came of the press is still told.
  expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
  expect(screen.getByRole('alert').textContent).toBe('Not saved. This loop was changed meanwhile.');
  expect(say).not.toHaveBeenCalled();
});

test('told once', async () => {
  const deleted = { state: 'deleted', stateLine: 'Gone with its runs on Fri' } as const;
  const cases: [string, Partial<Loop>, Partial<Loop>, string][] = [
    ['Pause', {}, paused, 'Paused.'],
    ['Pause', running, { ...running, pauseReason: 'owner' }, 'Paused. The run under way goes on.'],
    ['Resume', paused, {}, 'Resumed.'],
    ['Delete', {}, deleted, 'Deleted.'],
  ];
  for (const [name, before, after, words] of cases) {
    say.mockClear();
    api.readLoop.mockResolvedValue(ok(loop('3', before)));
    for (const ask of [api.pauseLoop, api.resumeLoop, api.deleteLoop]) {
      ask.mockResolvedValue(ok(loop('3', after)));
    }
    await open();
    api.readLoop.mockResolvedValue(ok(loop('3', after)));
    await press(name);
    await later(60_000);
    await later(60_000);
    expect(say.mock.calls, words).toEqual([[words]]);
    cleanup();
  }
});

test('told once: the words of an earlier press go at the next one', async () => {
  api.pauseLoop.mockResolvedValue(ok(loop('3', paused)));
  api.resumeLoop.mockResolvedValue(ok(loop('3')));
  await open();
  api.readLoop.mockResolvedValue(ok(loop('3', paused)));
  await press('Pause');
  await later(400);
  takeBack.mockClear();
  await press('Resume');

  expect(takeBack).toHaveBeenCalledWith('Paused.');
});

test('the focus stays on Pause as it becomes Resume, and goes to what scrolls with Delete', async () => {
  api.pauseLoop.mockResolvedValue(ok(loop('3', paused)));
  api.deleteLoop.mockResolvedValue(ok(loop('3', { state: 'deleted' })));
  await open();
  api.readLoop.mockResolvedValue(ok(loop('3', paused)));
  button('Pause').focus();
  await press('Pause');
  expect(document.activeElement).toBe(button('Resume'));

  await later(400);
  api.readLoop.mockResolvedValue(ok(loop('3', { state: 'deleted' })));
  button('Delete').focus();
  await press('Delete');
  expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Loop' }));
});

test('Stop says Stopping until the run is over', async () => {
  api.readLoop.mockResolvedValue(ok(loop('3', running)));
  api.stopRun.mockResolvedValue(done);
  await open();

  await press('Stop, Free disk space 3');
  expect(api.stopRun).toHaveBeenCalledWith('3', '8');
  await later(200);
  const stopping = button('Stopping, Free disk space 3');
  expect(stopping.getAttribute('aria-disabled')).toBe('true');
  // The other acts take a press again, and the run is still read as it runs.
  expect(button('Pause').getAttribute('aria-disabled')).toBe('false');
  fireEvent.click(stopping);
  await later(5_000);
  expect(button('Stopping, Free disk space 3')).toBeDefined();
  expect(api.stopRun).toHaveBeenCalledTimes(1);
  expect(say.mock.calls).toEqual([['Stopped.']]);

  api.readLoop.mockResolvedValue(ok(loop('3')));
  await later(5_000);
  expect(screen.queryByRole('button', { name: /^Stop/ })).toBeNull();
});

test('a run that goes on after a command can be stopped anew', async () => {
  api.readLoop.mockResolvedValue(ok(loop('3', running)));
  api.stopRun.mockResolvedValue(done);
  await open();
  await press('Stop, Free disk space 3');
  api.readLoop.mockResolvedValue(ok(loop('3', { state: 'waiting', waitingRunId: '8' })));
  await later(5_000);
  api.readLoop.mockResolvedValue(ok(loop('3', running)));
  await later(60_000);

  expect(button('Stop, Free disk space 3').getAttribute('aria-disabled')).toBe('false');
});

test('a Stop that failed stands under Stop, and one that was too late says nothing', async () => {
  api.readLoop.mockResolvedValue(ok(loop('3', running)));
  api.stopRun.mockResolvedValue(noConnection);
  await open();
  await press('Stop, Free disk space 3');
  expect(screen.getByRole('alert').textContent).toBe(
    'Whether it was stopped is not known. Press Stop again.',
  );
  expect(button('Stop, Free disk space 3').getAttribute('aria-disabled')).toBe('false');

  await later(400);
  api.stopRun.mockResolvedValue(conflict);
  api.readLoop.mockClear();
  await press('Stop, Free disk space 3');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(api.readLoop).toHaveBeenCalled();
  expect(say).not.toHaveBeenCalled();
});

test('a Stop that failed says nothing under the Stop of a later run', async () => {
  api.readLoop.mockResolvedValue(ok(loop('3', running)));
  api.stopRun.mockResolvedValue(noConnection);
  await open();
  await press('Stop, Free disk space 3');
  api.readLoop.mockResolvedValue(ok(loop('3', { state: 'running', runningRunId: '10' })));
  await later(5_000);

  expect(screen.queryByRole('alert')).toBeNull();
});

test('left before the answer', async () => {
  const pause = held<Loop>();
  api.pauseLoop.mockReturnValue(pause.answer);
  const view = await open();
  await press('Pause');
  view.unmount();
  api.readLoop.mockClear();

  await pause.give(ok(loop('3', paused)));
  expect(say).not.toHaveBeenCalled();
  expect(api.readLoop).not.toHaveBeenCalled();
});

test('left before the answer: another loop is neither changed nor held', async () => {
  const remove = held<Loop>();
  api.deleteLoop.mockReturnValueOnce(remove.answer);
  const view = await open();
  await press('Delete');
  api.readLoop.mockResolvedValue(ok(loop('4')));
  view.rerender(page({ loopId: '4' }));
  await later(0);
  await remove.give(ok(loop('3', { state: 'deleted' })));

  expect(screen.getByRole('heading', { name: 'Free disk space 4' })).toBeDefined();
  expect(button('Delete').getAttribute('aria-disabled')).toBe('false');
  expect(say).not.toHaveBeenCalled();
});

test('back before the answer', async () => {
  const pause = held<Loop>();
  api.pauseLoop.mockReturnValue(pause.answer);
  const first = await open();
  await press('Pause');
  first.unmount();
  await open();

  await pause.give(noConnection);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(button('Pause').getAttribute('aria-disabled')).toBe('false');
});

test('a second press', async () => {
  const pause = held<Loop>();
  api.pauseLoop.mockReturnValue(pause.answer);
  api.readLoop.mockResolvedValue(ok(loop('3', running)));
  await open();
  await press('Pause');
  await later(400);

  // Pause says Saving by now.
  for (const name of ['Saving', 'Delete', 'Stop, Free disk space 3']) await press(name);
  expect(api.pauseLoop).toHaveBeenCalledTimes(1);
  expect(api.deleteLoop).not.toHaveBeenCalled();
  expect(api.stopRun).not.toHaveBeenCalled();
});

test('a second press takes the failure of the first', async () => {
  api.pauseLoop.mockResolvedValue(noConnection);
  api.deleteLoop.mockReturnValue(new Promise(() => {}));
  await open();
  await press('Pause');
  await later(400);
  await press('Delete');

  expect(screen.queryByRole('alert')).toBeNull();
});

/** As it is kept when the run 9 of this loop was opened. */
function keptVisit(): LoopVisit {
  const keptPress = { runId: '9', rowTop: 0, showsRing: false };
  return { loopId: '3', isTaskWhole: false, runs: runs('9'), leftRunId: '9', press: keptPress };
}

test('the way back: the row of the run gets the focus, once the loop is there', async () => {
  // jsdom has none.
  visit.current = keptVisit();
  await open();
  await later(100);

  expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Run 9' }));
  // For the next way back, as by the browser's Back and Forward.
  expect(visit.current?.leftRunId).toBe('9');
});

test('the way back: after a failed load, Try again leads on to the row', async () => {
  visit.current = { loopId: '3', isTaskWhole: false, leftRunId: '9' };
  api.readLoop.mockResolvedValue(noConnection);
  await open();
  api.readLoop.mockResolvedValue(ok(loop('3')));
  button('Try again').focus();
  await press('Try again');
  await later(100);

  expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Run 9' }));
});

test('the way back takes no focus from another part', async () => {
  visit.current = keptVisit();
  const slow = held<Loop>();
  api.readLoop.mockReturnValue(slow.answer);
  await open();
  button('All loops').focus();
  await slow.give(ok(loop('3')));
  await later(100);

  expect(document.activeElement).toBe(button('All loops'));
});

test('the way back of another loop changes nothing here', async () => {
  visit.current = { ...keptVisit(), loopId: '4' };
  await open();
  await later(100);

  expect(document.activeElement).not.toBe(screen.getByRole('link', { name: 'Run 9' }));
});

test('the sentence of a failed press keeps its room, unread, until the next one is answered', async () => {
  api.pauseLoop.mockResolvedValue(noConnection);
  const remove = held<Loop>();
  api.deleteLoop.mockReturnValue(remove.answer);
  await open();
  await press('Pause');
  const told = screen.getByRole('alert');
  await later(400);
  await press('Delete');

  expect(screen.queryByRole('alert')).toBeNull();
  const room = document.querySelector('.one-loop-failure');
  expect(room?.textContent).toBe('Whether it was saved is not known. Press Pause again.');
  expect(room?.hasAttribute('data-waiting')).toBe(true);
  await remove.give(noConnection);
  // A new element, which a screen reader reads out.
  expect(screen.getByRole('alert')).not.toBe(told);
  expect(screen.getByRole('alert').textContent).toBe(
    'Whether it was saved is not known. Press Delete again.',
  );
  expect(document.querySelectorAll('.one-loop-failure')).toHaveLength(1);
});

test('the way back takes the place of a press only for the run that was pressed', async () => {
  const moved = vi.spyOn(Element.prototype, 'scrollTop', 'set');
  const keptPress = { runId: '7', rowTop: 300, showsRing: false };
  visit.current = { ...keptVisit(), press: keptPress };
  await open();
  await later(100);

  expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Run 9' }));
  expect(moved).not.toHaveBeenCalled();
});

test('the same sentence after a second failure is told anew', async () => {
  api.pauseLoop.mockResolvedValue(noConnection);
  await open();
  await press('Pause');
  const told = screen.getByRole('alert');
  await later(400);
  await press('Pause');

  expect(screen.getByRole('alert')).not.toBe(told);
});

test('the sentence of a failed press goes with the next answer that is saved', async () => {
  api.pauseLoop.mockResolvedValue(noConnection);
  api.deleteLoop.mockResolvedValue(ok(loop('3')));
  await open();
  await press('Pause');
  await later(400);
  await press('Delete');

  expect(document.querySelector('.one-loop-failure')).toBeNull();
});
