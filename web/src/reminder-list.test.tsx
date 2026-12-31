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
  return Array.from(row.children, ({ textContent }) => textContent?.replaceAll('\u00a0', ' '));
}

function show(reminders: Reminder[]) {
  return render(<ReminderList reminders={reminders} />);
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

test('a due one that repeats shows the time that came due, not its next', () => {
  show([{ ...plants, state: 'due', dueWords: 'Mon 28 Dec 2026, 09:00' }]);
  expect(shownParts()).toEqual([['Due', ['Water the plants', 'Mon 28 Dec 2026, 09:00']]]);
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

test('a row offers nothing to press', () => {
  const { container } = show([electrician, oven, plants, tablet, bulbs, letter]);
  expect(container.querySelector('a, button, [tabindex]')).toBeNull();
});
