import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { LoopRow } from './loop-row.tsx';
import { loopRow } from './loops-api-fake.ts';
import type { LoopRow as Row } from './loops-types.ts';

const ON = 'Goes on Mon 1 Feb 2027.';
const NO_MORE = 'No more runs before its last day, Sun 31 Jan 2027.';

// Each row of the state table of the design, with whether it is drawn as something to answer.
const STATES: [string, Partial<Row>, boolean][] = [
  ['coming up', { stateLine: 'Next run Fri 1 Jan 2027, 12:00' }, false],
  [
    'coming up after its last day',
    { stateLine: 'No more runs. Its last day is Sun 31 Jan 2027.' },
    false,
  ],
  ['due', { state: 'due', stateLine: 'Due since Fri 1 Jan 2027, 10:00' }, false],
  [
    'due and held',
    {
      state: 'due',
      stateLine: 'Due since Fri 1 Jan 2027, 10:00. It starts once what is under way has ended.',
    },
    false,
  ],
  ['running', { state: 'running', stateLine: 'Running since Fri 1 Jan 2027, 10:18' }, false],
  [
    'waiting',
    {
      state: 'waiting',
      stateLine: 'A command waits for your answer. No run starts before that.',
    },
    true,
  ],
  ['at its limit', { state: 'at_limit', stateLine: `At its limit of $5.00. ${ON}` }, false],
  [
    'all loops at theirs',
    { state: 'at_limit', stateLine: `All loops are at their limit of $50.00. ${ON}` },
    false,
  ],
  [
    'credit used up',
    { state: 'at_limit', stateLine: `The month’s credit is used up. ${ON}` },
    false,
  ],
  [
    'at a limit with no run after it',
    { state: 'at_limit', stateLine: `At its limit of $5.00. ${NO_MORE}` },
    false,
  ],
  ['paused by you', { state: 'paused', pauseReason: 'owner', stateLine: 'Paused by you' }, false],
  [
    'paused after failures',
    { state: 'paused', pauseReason: 'failures', stateLine: 'Paused: 3 runs in a row failed.' },
    true,
  ],
  [
    'paused beside text of others',
    {
      state: 'paused',
      pauseReason: 'other_text',
      stateLine:
        'Paused until you press Resume. It was made in a chat with text that is not yours.',
    },
    false,
  ],
  [
    'ended',
    // It keeps why it was paused.
    {
      state: 'ended',
      pauseReason: 'failures',
      stateLine: 'Ended, its last day was Sun 31 Jan 2027',
    },
    false,
  ],
  [
    'deleted',
    { state: 'deleted', stateLine: 'Deleted. Gone with its runs on Fri 8 Jan 2027, 10:20' },
    false,
  ],
];

function show(changes: Partial<Row> = {}, onOpen = vi.fn()) {
  render(<LoopRow loop={loopRow('3', changes)} onOpen={onOpen} />);
  return { link: screen.getByRole('link'), onOpen };
}

function describedBy(link: HTMLElement) {
  const ids = link.getAttribute('aria-describedby')?.split(' ') ?? [];
  return ids.map((id) => document.getElementById(id)?.textContent);
}

test.each(STATES)('%s', (_, changes, isDanger) => {
  show(changes);
  const state = screen.getByText(changes.stateLine ?? '').closest('.loop-row-state') as HTMLElement;
  expect(state.hasAttribute('data-danger')).toBe(isDanger);
  expect(state.querySelector('svg') !== null).toBe(isDanger);
});

test('one link, named by the name and described by its lines in their order', () => {
  const { link } = show({
    name: 'Free disk space',
    lastLine: 'Fri 1 Jan 2027, 09:00: nothing to say',
    pausedLine: 'Paused by you',
  });
  expect(link.getAttribute('href')).toBe('/loops/3');
  expect(screen.getByRole('link', { name: 'Free disk space' })).toBe(link);
  expect(describedBy(link)).toEqual([
    'Next run Fri 1 Jan 2027, 12:00',
    'Paused by you',
    'Fri 1 Jan 2027, 09:00: nothing to say',
    '$0.00 of $5.00 this month',
  ]);
});

test('a first run under way has no last result, neither seen nor named', () => {
  const { link } = show({ state: 'waiting', stateLine: 'A command waits.', lastLine: null });
  expect(describedBy(link)).toEqual(['A command waits.', '$0.00 of $5.00 this month']);
  expect(document.querySelector('.loop-row-last')).toBeNull();
});

test('words of the loop show hidden characters as codes, and are not translated', () => {
  const { link } = show({ name: 'Disk \u202Eecaps', lastLine: 'Done \u202E' });
  const words = [...link.querySelectorAll('bdi[translate="no"]')].map((one) => one.textContent);
  expect(words).toEqual(['Disk [U+202E]ecaps', 'Done [U+202E]']);
});

test('only words not read yet are in the colour of the text', () => {
  const last = () => document.querySelector('.loop-row-last') as HTMLElement;
  show({ isLastLineUnread: true, unreadRunId: '7' });
  expect(last().hasAttribute('data-unread')).toBe(true);
});

test('a later run with nothing to say stays muted while earlier words are unread', () => {
  show({ isLastLineUnread: false, unreadRunId: '7' });
  expect(document.querySelector('.loop-row-last')?.hasAttribute('data-unread')).toBe(false);
});

test('a press opens within the page, and one with a modifier key follows the link', () => {
  const { link, onOpen } = show();
  // jsdom would say that it cannot follow the link.
  const noteDefault = vi.fn((event: Event) => {
    const isPrevented = event.defaultPrevented;
    event.preventDefault();
    return isPrevented;
  });
  document.addEventListener('click', noteDefault);
  fireEvent.click(link);
  fireEvent.click(link, { ctrlKey: true });
  fireEvent.click(link, { metaKey: true });
  document.removeEventListener('click', noteDefault);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith('3');
  expect(noteDefault.mock.results.map(({ value }) => value)).toEqual([true, false, false]);
});
