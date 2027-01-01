import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { LoopRunsList } from './loop-runs-list.tsx';
import { runRow } from './loops-api-fake.ts';
import type { RunResult, RunRow } from './loops-types.ts';

const TURNED = 'Pays \u202Eeht rent';
const noop = () => {};

afterEach(cleanup);

function show(runs: RunRow[], onOpen: (runId: string) => void = noop) {
  const list = { runs, hasMore: false };
  render(
    <LoopRunsList
      loopId="3"
      runs={list}
      isReadingMore={false}
      hasFailedToReadMore={false}
      onReadMore={noop}
      onOpen={onOpen}
    />,
  );
}

test('a row a run', () => {
  const onOpen = vi.fn();
  show(
    [
      runRow('9', { timeLine: 'Fri 1 Jan 2027, 12:00' }),
      runRow('8', { timeLine: 'Fri 1 Jan 2027, 09:00', costLine: null }),
    ],
    onOpen,
  );

  const rows = screen.getAllByRole('listitem');
  expect(rows.map((row) => row.textContent)).toEqual([
    'Fri 1 Jan 2027, 12:00$0.01Nothing to say',
    'Fri 1 Jan 2027, 09:00Nothing to say',
  ]);
  const link = screen.getByRole('link', { name: 'Fri 1 Jan 2027, 12:00' });
  expect(link.getAttribute('href')).toBe('/loops/3/9');
  const described = (link.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent);
  expect(described).toEqual(['$0.01', 'Nothing to say']);

  expect(fireEvent.click(link)).toBe(false);
  expect(onOpen).toHaveBeenCalledWith('9');
});

test('a press that asks the browser for a new tab is left to it', () => {
  const onOpen = vi.fn();
  show([runRow('9')], onOpen);

  // jsdom would say that it cannot leave the page.
  document.addEventListener('click', (event) => event.preventDefault(), { once: true });
  fireEvent.click(screen.getByRole('link'), { ctrlKey: true });
  expect(onOpen).not.toHaveBeenCalled();
});

test('no row answers a press just after rows came', () => {
  const onOpen = vi.fn();
  const list = (ids: string[]) => (
    <LoopRunsList
      loopId="3"
      runs={{ runs: ids.map((id) => runRow(id)), hasMore: false }}
      isReadingMore={false}
      hasFailedToReadMore={false}
      onReadMore={noop}
      onOpen={onOpen}
    />
  );
  const { rerender } = render(list(['9']));
  rerender(list(['10', '9']));

  fireEvent.click(screen.getAllByRole('link')[0] as HTMLElement);
  expect(onOpen).not.toHaveBeenCalled();
});

/** The list as it is drawn again with each read and each press. */
function drawnList() {
  const list = (ids: string[], hasMore: boolean) => (
    <LoopRunsList
      loopId="3"
      runs={{ runs: ids.map((id) => runRow(id)), hasMore }}
      isReadingMore={false}
      hasFailedToReadMore={false}
      onReadMore={noop}
      onOpen={noop}
    />
  );
  const { rerender } = render(list(['9'], true));
  return {
    draw: (ids: string[], hasMore: boolean) => rerender(list(ids, hasMore)),
    pressMore: () => fireEvent.click(screen.getByRole('button', { name: 'Show 100 more' })),
  };
}

function focusedAddress() {
  return document.activeElement?.getAttribute('href');
}

function leaveFocus() {
  (document.activeElement as HTMLElement).blur();
}

test('after the last older runs the first of them has the focus, and a new run takes none', () => {
  const { draw, pressMore } = drawnList();

  pressMore();
  draw(['9', '8'], false);
  expect(focusedAddress()).toBe('/loops/3/8');
  leaveFocus();
  draw(['10', '9', '8'], false);
  expect(document.activeElement).toBe(document.body);
});

test('the older runs take no focus from another control', () => {
  const { draw, pressMore } = drawnList();
  const elsewhere = document.body.appendChild(document.createElement('button'));
  onTestFinished(() => elsewhere.remove());

  pressMore();
  elsewhere.focus();
  draw(['9', '8'], false);
  expect(document.activeElement).toBe(elsewhere);
});

test('a run that is new before the answer does not move the focus off the first older one', () => {
  const { draw, pressMore } = drawnList();

  pressMore();
  draw(['10', '9'], true);
  draw(['10', '9', '8'], false);
  expect(focusedAddress()).toBe('/loops/3/8');
});

test('older runs with more behind them leave no focus for a later read to take', () => {
  const { draw, pressMore } = drawnList();

  pressMore();
  draw(['9', '8'], true);
  draw(['10', '9', '8'], false);
  expect(document.activeElement).toBe(document.body);
});

const RESULTS: [RunResult | null, string][] = [
  ['said', TURNED],
  ['nothing', 'Nothing to say'],
  ['no_result', 'Ended without a result'],
  ['denied', 'You denied its command'],
  ['stopped', 'Stopped by you'],
  ['limit', 'Reached its limit'],
  ['failed', 'Failed'],
  ['server_stopped', 'The server stopped'],
  ['closed', 'Closed'],
  [null, 'Running'],
  [null, 'A command waits for your answer'],
];

function stateOf(result: RunResult | null, resultLine: string): RunRow['state'] {
  if (result) return 'ended';
  return resultLine === 'Running' ? 'running' : 'waiting';
}

test('each result', () => {
  show(
    RESULTS.map(([result, resultLine], place) =>
      runRow(String(place), { result, resultLine, state: stateOf(result, resultLine) }),
    ),
  );

  // Only the run that needs an answer carries the mark.
  const marked = screen.getAllByRole('listitem').filter((row) => row.querySelector('svg'));
  expect(marked.map((row) => row.querySelector('[data-is-waiting] bdi')?.textContent)).toEqual([
    'A command waits for your answer',
  ]);

  const shown = screen.getAllByRole('listitem').map((row) => row.querySelector('bdi'));
  // The words of a run are the agent's: drawn with their codes, and no browser translates them.
  expect(shown.map((words) => words?.textContent)).toEqual([
    'Pays [U+202E]eht rent',
    ...RESULTS.slice(1).map(([, line]) => line),
  ]);
  for (const words of shown) expect(words?.getAttribute('translate')).toBe('no');
});
