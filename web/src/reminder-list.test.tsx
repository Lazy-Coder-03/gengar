import { render, screen, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import { ReminderList } from './reminder-list.tsx';
import {
  bulbs,
  electrician,
  letter,
  oven,
  plants,
  reminder,
  tablet,
} from './reminders-api-fake.ts';
import type { Reminder } from './reminders-types.ts';

/** Each heading with the rows under it, a row as its words and the lines under them. */
function shownParts() {
  return screen.getAllByRole('heading', { level: 2 }).map((heading) => {
    const rows = within(heading.nextElementSibling as HTMLElement).getAllByRole('listitem');
    return [heading.textContent, ...rows.map(linesOf)];
  });
}

function linesOf(row: HTMLElement) {
  // A day and its month are held together by a blank that does not break.
  return Array.from(row.querySelectorAll('bdi, li > p'), ({ textContent }) =>
    textContent?.replaceAll('\u00a0', ' '),
  );
}

function show(reminders: Reminder[]) {
  return render(
    <ReminderList
      reminders={reminders}
      openId={undefined}
      markedId={undefined}
      presses={{}}
      onToggle={() => {}}
      onPress={() => {}}
      laidAsideIds={[]}
      onEdit={() => {}}
    />,
  );
}

test('each part and its order', () => {
  show([electrician, oven, plants, reminder('7'), tablet, bulbs, letter]);
  expect(shownParts()).toEqual([
    ['Due', ['Call the electrician', 'Thu 31 Dec 2026, 18:00']],
    [
      'Coming up',
      ['Look at the oven', 'Snoozed until Thu 31 Dec 2026, 18:34'],
      ['Water the plants', 'Mon 4 Jan 2027, 09:00', 'Every Monday at 09:00'],
      ['Water bed 7', 'Mon 4 Jan 2027, 09:00'],
    ],
    ['Paused', ['Take the vitamin tablet', 'Every day at 09:00']],
    [
      'Done or deleted in the last 7 days',
      ['Buy light bulbs', 'Done', 'Gone on Thu 7 Jan 2027, 17:20'],
      ['Post the letter', 'Deleted', 'Gone on Wed 6 Jan 2027, 10:05'],
    ],
  ]);
});

test('a due one that repeats shows the time that came due, then its repeat, and that it is paused', () => {
  const due: Reminder = { ...plants, state: 'due', dueWords: 'Mon 28 Dec 2026, 09:00' };
  show([due, { ...due, id: '7', nextWords: null }]);
  const lines = ['Water the plants', 'Mon 28 Dec 2026, 09:00', 'Every Monday at 09:00'];
  expect(shownParts()).toEqual([['Due', lines, [...lines, 'Paused']]]);
});

test('a heading without rows is left out', () => {
  show([tablet]);
  expect(shownParts()).toEqual([['Paused', ['Take the vitamin tablet', 'Every day at 09:00']]]);
});

test('the words stand apart from the text around them, with codes for what turns it', () => {
  show([reminder('7', { words: 'Pays \u202Eeht rent' })]);
  const words = screen.getByText('Pays [U+202E]eht rent');
  expect(words.tagName).toBe('BDI');
  expect(words.translate).toBe(false);
});

test('a day stays with its month, and nothing else is held together', () => {
  const repeatWords = 'Every year on 29 February, or 28 February in other years, at 09:00';
  show([{ ...plants, repeatWords }]);
  expect(screen.getByRole('listitem').textContent).toBe(
    'Water the plantsMon 4\u00a0Jan 2027, 09:00' +
      'Every year on 29\u00a0February, or 28\u00a0February in other years, at 09:00',
  );
});

test('the lines describe the button that opens their row', () => {
  show([plants]);
  const opener = screen.getByRole('button', { name: 'Water the plants', expanded: false });
  const described = opener.getAttribute('aria-describedby')?.split(' ') ?? [];
  expect(described.map((id) => document.getElementById(id)?.textContent)).toEqual([
    'Mon 4\u00a0Jan 2027, 09:00',
    'Every Monday at 09:00',
  ]);
});

test('a due one that was sent late says so after its time, and no other does', () => {
  const late = { ...electrician, isLate: true };
  show([late, { ...oven, isLate: true }, { ...bulbs, isLate: true }]);
  expect(shownParts()[0]).toEqual([
    'Due',
    ['Call the electrician', 'Thu 31 Dec 2026, 18:00, sent late'],
  ]);
  expect(screen.getAllByText(/sent late/)).toHaveLength(1);
});

const RESULT_WORDS = {
  no_device: 'No device had notifications on.',
  not_delivered: 'Its notification could not be delivered.',
};
const everyState = [electrician, oven, plants, tablet, bulbs, letter].flatMap((one) =>
  ([null, 'sent', 'no_device', 'not_delivered'] as const).map(
    (sendResult) => [one.state, sendResult, one] as const,
  ),
);

test.each(everyState)('why no device took it: %s, %s', (state, sendResult, one) => {
  show([{ ...one, sendResult }]);
  const isTold = state === 'due' && (sendResult === 'no_device' || sendResult === 'not_delivered');
  const alert = screen.queryByRole('alert');
  expect(alert?.textContent).toBe(isTold ? RESULT_WORDS[sendResult] : undefined);
  if (alert) expect(alert.querySelector('svg')).not.toBeNull();
});
