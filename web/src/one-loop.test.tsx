import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createLoopsApiFake, loop, runRow } from './loops-api-fake.ts';
import type { Loop, RunsList } from './loops-types.ts';
import { loginEnded, noConnection } from './memories-api-fake.ts';
import { OneLoop } from './one-loop.tsx';
import type { Answer } from './types.ts';

let api: ReturnType<typeof createLoopsApiFake>;
let isHidden: boolean;
const onLoginEnded = vi.fn();
const say = vi.fn();
const takeBack = vi.fn();
const onOpenRun = vi.fn();
const onOpenLoops = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  isHidden = false;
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

type Props = { hasLoginEnded?: boolean; isReloading?: boolean };

function page({ hasLoginEnded = false, isReloading = false }: Props = {}) {
  return (
    <StrictMode>
      <OneLoop
        loopId="3"
        api={api}
        isReloading={isReloading}
        hasLoginEnded={hasLoginEnded}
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

test('Show run while it runs, and no Stop yet', async () => {
  api.readLoop.mockResolvedValue(ok(loop('3', { state: 'running', runningRunId: '8' })));
  await open();

  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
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
