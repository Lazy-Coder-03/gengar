import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ReminderLine } from './reminder-line.tsx';
import type { ReminderOfStep } from './reminder-line-answer.ts';

const ELECTRICIAN: ReminderOfStep = {
  act: 'set',
  id: '7',
  words: 'Call the electrician',
  time: 'Fri 1 Jan 2027, 09:00',
  repeat: null,
  besideOtherText: false,
};
const BEFORE = { words: 'Water the plants', time: 'Mon 4 Jan 2027, 09:00', repeat: null };
const PLANTS: ReminderOfStep = {
  act: 'changed',
  id: '3',
  words: 'Water the plants',
  time: 'Mon 4 Jan 2027, 10:00',
  repeat: 'Every Monday at 10:00',
  isPaused: false,
  before: { ...BEFORE, repeat: 'Every Monday at 09:00' },
};
const LETTER: ReminderOfStep = {
  act: 'deleted',
  id: '5',
  words: 'Post the letter',
  time: 'Mon 4 Jan 2027, 09:00',
  repeat: null,
};
const NOT_SHOWN = 'Words not shown here. They were set in a chat with text that is not yours.';

const onOpen = vi.fn<(reminderId?: string) => void>();
/** Of each press, whether the browser was to follow the link. */
let leftToBrowser: boolean[];

function notePress(event: Event) {
  leftToBrowser.push(!event.defaultPrevented);
  // jsdom cannot follow it, and tells so on the console.
  event.preventDefault();
}

beforeEach(() => {
  onOpen.mockReset();
  leftToBrowser = [];
  window.addEventListener('click', notePress);
});

afterEach(() => window.removeEventListener('click', notePress));

/** What each line on the screen says, and then where its link leads. */
function shown(reminder: ReminderOfStep) {
  const { container, unmount } = render(<ReminderLine reminder={reminder} onOpen={onOpen} />);
  const sentences = Array.from(container.querySelectorAll('p'), ({ textContent }) =>
    textContent?.replaceAll('\u00a0', ' '),
  );
  const link = screen.getByRole('link');
  unmount();
  return [...sentences, `${link.textContent}: ${link.getAttribute('href')}`];
}

test('the three lines', () => {
  expect(shown(ELECTRICIAN)).toEqual([
    'Reminder set: Call the electrician',
    'Fri 1 Jan 2027, 09:00',
    'Show reminder: /reminders/7',
  ]);
  expect(shown({ ...ELECTRICIAN, repeat: 'Every day at 09:00' })).toEqual([
    'Reminder set: Call the electrician',
    'Fri 1 Jan 2027, 09:00',
    'Every day at 09:00',
    'Show reminder: /reminders/7',
  ]);
  expect(shown(PLANTS)).toEqual([
    'Reminder changed: Water the plants',
    'Mon 4 Jan 2027, 10:00',
    'Every Monday at 10:00',
    'Before: Mon 4 Jan 2027, 09:00, Every Monday at 09:00',
    'Show reminder: /reminders/3',
  ]);
  expect(shown(LETTER)).toEqual([
    'Reminder deleted: Post the letter',
    'Mon 4 Jan 2027, 09:00',
    'Show reminder: /reminders/5',
  ]);
});

test('a deleted series does not read as one date', () => {
  expect(shown({ ...LETTER, repeat: 'Every month on the 1st at 18:00' })).toEqual([
    'Reminder deleted: Post the letter',
    'Mon 4 Jan 2027, 09:00',
    'Every month on the 1st at 18:00',
    'Show reminder: /reminders/5',
  ]);
});

test('what happened is muted, the time has a line of its own, and no day is torn from its month', () => {
  render(<ReminderLine reminder={PLANTS} />);
  expect(screen.getByText('Reminder changed:').className).toBe('remembered-line-label');
  const time = document.querySelector('.reminder-line-time');
  expect(time?.textContent).toBe('Mon 4\u00a0Jan 2027, 10:00');
  const before = screen.getByText('Before:').closest('p');
  expect(before?.textContent).toContain('Mon 4\u00a0Jan 2027');
  const inTextColor = document.querySelectorAll('.remembered-line-in-text-color');
  expect(Array.from(inTextColor, ({ textContent }) => textContent)).toEqual([
    'Water the plants',
    'Mon 4\u00a0Jan 2027, 10:00',
    'Every Monday at 10:00',
  ]);
});

test('one changed while it is paused has no time at which it comes', () => {
  const paused = { ...PLANTS, isPaused: true };
  expect(shown(paused)).toEqual([
    'Reminder changed: Water the plants',
    'Paused',
    'Every Monday at 10:00',
    'It was paused, and comes again after Resume under Reminders.',
    'Before: Mon 4 Jan 2027, 09:00, Every Monday at 09:00',
    'Show reminder: /reminders/3',
  ]);
  render(<ReminderLine reminder={paused} />);
  expect(document.querySelector('.reminder-line-time')?.textContent).toBe('Paused');
  const sentence = screen.getByText(/^It was paused/);
  expect(sentence.className).toContain('remembered-line-in-text-color');
});

test('before a change', () => {
  const ferns = { ...BEFORE, words: 'Water the ferns' };
  expect(shown({ ...PLANTS, before: ferns }).slice(3)).toEqual([
    'Before: Water the ferns',
    'Mon 4 Jan 2027, 09:00',
    'Show reminder: /reminders/3',
  ]);
  const notShown = { ...ferns, words: undefined };
  // The owner has given it words of their own.
  expect(shown({ ...PLANTS, before: notShown }).slice(3)).toEqual([
    'Before: Mon 4 Jan 2027, 09:00',
    'Show reminder: /reminders/3',
  ]);
  expect(shown({ ...PLANTS, words: undefined, before: notShown })).toEqual([
    `Reminder changed: ${NOT_SHOWN}`,
    'Mon 4 Jan 2027, 10:00',
    'Every Monday at 10:00',
    'Before: Mon 4 Jan 2027, 09:00',
    'Show reminder: /reminders/3',
  ]);
});

test('set beside text that is not the owner’s', () => {
  expect(shown({ ...ELECTRICIAN, besideOtherText: true })).toEqual([
    'Reminder set: Call the electrician',
    'Fri 1 Jan 2027, 09:00',
    'This chat also holds text that is not yours. Check the words and the time.',
    'Show reminder: /reminders/7',
  ]);
});

test('words not shown', () => {
  expect(shown({ ...LETTER, words: undefined })).toEqual([
    `Reminder deleted: ${NOT_SHOWN}`,
    'Mon 4 Jan 2027, 09:00',
    'Show reminder: /reminders/5',
  ]);
  render(<ReminderLine reminder={{ ...LETTER, words: undefined }} />);
  // They are words of the page.
  expect(document.querySelector('bdi')).toBeNull();
});

test('cut off', () => {
  expect(shown('cut off')).toEqual(['This was cut off. Check Reminders.', 'Reminders: /reminders']);
});

test('the words of a reminder stand apart from those of the page, with codes for what turns them', () => {
  const words = 'Pays \u202Eeht rent';
  const before = { ...BEFORE, words: '<b>Old</b> \u2066rent' };
  render(<ReminderLine reminder={{ ...PLANTS, words, before }} />);
  const drawn = [...document.querySelectorAll('bdi')];
  expect(drawn.map(({ textContent }) => textContent)).toEqual([
    'Pays [U+202E]eht rent',
    '<b>Old</b> [U+2066]rent',
  ]);
  for (const one of drawn) {
    expect(one.getAttribute('translate')).toBe('no');
    // Each is clipped with its own sentence, and no time of the page stands in that.
    const sentence = one.closest('.remembered-line-sentence');
    expect(sentence?.textContent).not.toContain('2027');
  }
});

test('the link is described by the words', () => {
  render(<ReminderLine reminder={ELECTRICIAN} />);
  const link = screen.getByRole('link', { name: 'Show reminder' });
  const describedBy = document.getElementById(link.getAttribute('aria-describedby') ?? '');
  expect(describedBy?.textContent).toBe('Call the electrician');
});

test.each<[ReminderOfStep, string, unknown[]]>([
  [ELECTRICIAN, 'Show reminder', ['7']],
  ['cut off', 'Reminders', []],
])(
  'a press opens it within the page, and with a modifier key the browser does',
  (reminder, name, given) => {
    render(<ReminderLine reminder={reminder} onOpen={onOpen} />);
    const link = screen.getByRole('link', { name });
    for (const key of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey']) {
      fireEvent.click(link, { [key]: true });
    }
    expect(onOpen).not.toHaveBeenCalled();
    expect(leftToBrowser).toEqual([true, true, true, true]);
    fireEvent.click(link);
    expect(onOpen.mock.calls).toEqual([given]);
    expect(leftToBrowser.at(-1)).toBe(false);
  },
);

test('without a page that opens it the browser follows the link', () => {
  render(<ReminderLine reminder={ELECTRICIAN} />);
  fireEvent.click(screen.getByRole('link'));
  expect(leftToBrowser).toEqual([true]);
});
