import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LoopLine } from './loop-line.tsx';
import { type LoopOfStep, loopOfStep } from './loop-line-answer.ts';
import { changedAnswer, deletedAnswer, loopStep, madeAnswer } from './loop-line-test-answers.ts';

const TOOL_OF = { made: 'make', changed: 'change', deleted: 'delete' } as const;
const NOT_SHOWN = 'Words not shown here. They were set in a chat with text that is not yours.';

/** What the line gets of an answer that a tool stored. */
function loopOf(answer: { kind: string; [member: string]: unknown }): LoopOfStep {
  const tool = TOOL_OF[answer.kind as keyof typeof TOOL_OF];
  const loop = loopOfStep(loopStep(tool, answer));
  if (loop === undefined || loop === 'cut off') throw new Error('The answer cannot be read');
  return loop;
}

const onOpen = vi.fn<(loopId?: string) => void>();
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
function shown(loop: LoopOfStep) {
  const { container, unmount } = render(<LoopLine loop={loop} onOpen={onOpen} />);
  const sentences = Array.from(container.querySelectorAll('p'), ({ textContent }) =>
    textContent?.replaceAll('\u00a0', ' '),
  );
  const link = screen.getByRole('link');
  unmount();
  return [...sentences, `${link.textContent}: ${link.getAttribute('href')}`];
}

/** What stands at 700. */
function bold(loop: LoopOfStep) {
  const { container, unmount } = render(<LoopLine loop={loop} />);
  const words = Array.from(
    container.querySelectorAll('.reminder-line-time'),
    ({ textContent }) => textContent,
  );
  unmount();
  return words;
}

test('made', () => {
  const loop = loopOf(madeAnswer);
  expect(shown(loop)).toEqual([
    'Loop made: Free disk space',
    'Every 3 hours',
    'First run Fri 1 Jan 2027, 10:20',
    'Haiku, at most $5.00 a month, last day Sun 31 Jan 2027',
    'Task: Look how full the disk is.',
    'Show loop: /loops/7',
  ]);
  expect(bold(loop)).toEqual(['Every 3 hours']);
});

test('made beside text that is not the owner’s', () => {
  const loop = loopOf({ ...madeAnswer, paused: true });
  expect(shown(loop)).toEqual([
    'Loop made: Free disk space',
    'Paused',
    'Every 3 hours',
    'This chat also holds text that is not yours. Read the task, then press Resume under Loops.',
    'Haiku, at most $5.00 a month, last day Sun 31 Jan 2027',
    'Task: Look how full the disk is.',
    'Show loop: /loops/7',
  ]);
  expect(bold(loop)).toEqual(['Paused', 'Every 3 hours']);
});

test('changed', () => {
  const loop = loopOf(changedAnswer);
  expect(shown(loop)).toEqual([
    'Loop changed: Free disk space',
    'Every Monday at 09:00',
    'Next run Mon 4 Jan 2027, 09:00',
    'Task: Name the largest folder.',
    'Before: Disk',
    'Every 3 hours',
    'Look how full the disk is.',
    'Show loop: /loops/3',
  ]);
  expect(bold(loop)).toEqual(['Every Monday at 09:00']);
});

test.each([
  [{ name: 'Disk' }, ['Before: Disk']],
  [{ whenLine: 'Every 3 hours' }, ['Before: Every 3 hours']],
  [{ task: 'Look.' }, ['Task: Name the largest folder.', 'Before: Look.']],
  [{ name: 'Disk', task: 'Look.' }, ['Task: Name the largest folder.', 'Before: Disk', 'Look.']],
  [{}, []],
])('changed, and before it only what changed: %j', (before, sentences) => {
  expect(shown(loopOf({ ...changedAnswer, before }))).toEqual([
    'Loop changed: Free disk space',
    'Every Monday at 09:00',
    'Next run Mon 4 Jan 2027, 09:00',
    ...sentences,
    'Show loop: /loops/3',
  ]);
});

test('changed while it is paused', () => {
  const before = { name: 'Disk' };
  const loop = loopOf({ ...changedAnswer, before, paused: true });
  expect(shown(loop)).toEqual([
    'Loop changed: Free disk space',
    'Every Monday at 09:00',
    'Paused',
    'It was paused, and runs again after Resume under Loops.',
    'Before: Disk',
    'Show loop: /loops/3',
  ]);
  expect(bold(loop)).toEqual(['Every Monday at 09:00', 'Paused']);
});

test('deleted', () => {
  const loop = loopOf(deletedAnswer);
  expect(shown(loop)).toEqual([
    'Loop deleted: Free disk space',
    'Every 3 hours',
    'Its runs go with it on Fri 8 Jan 2027, 10:20.',
    'Show loop: /loops/5',
  ]);
  expect(bold(loop)).toEqual(['Every 3 hours']);
});

test('words not shown', () => {
  expect(shown(loopOf({ ...changedAnswer, wordsNotShown: true }))).toEqual([
    `Loop changed: ${NOT_SHOWN}`,
    'Every Monday at 09:00',
    'Next run Mon 4 Jan 2027, 09:00',
    'Show loop: /loops/3',
  ]);
  expect(shown(loopOf({ ...deletedAnswer, wordsNotShown: true }))).toEqual([
    `Loop deleted: ${NOT_SHOWN}`,
    'Every 3 hours',
    'Its runs go with it on Fri 8 Jan 2027, 10:20.',
    'Show loop: /loops/5',
  ]);
  render(<LoopLine loop={loopOf({ ...changedAnswer, wordsNotShown: true })} />);
  // They are words of the page.
  expect(document.querySelector('bdi')).toBeNull();
});

test('cut off', () => {
  expect(shown('cut off')).toEqual(['This was cut off. Check Loops.', 'Loops: /loops']);
});

test('what happened is muted, and no day is torn from its month', () => {
  render(<LoopLine loop={loopOf(madeAnswer)} />);
  for (const words of ['Loop made:', 'Task:']) {
    expect(screen.getByText(words).className).toBe('remembered-line-label');
  }
  const inTextColor = document.querySelectorAll('.remembered-line-in-text-color');
  expect(Array.from(inTextColor, ({ textContent }) => textContent)).toEqual([
    'Free disk space',
    'Every 3 hours',
    'First run Fri 1\u00a0Jan 2027, 10:20',
    'Haiku, at most $5.00 a month, last day Sun 31\u00a0Jan 2027',
    'Look how full the disk is.',
  ]);
});

test('what was before a change is muted', () => {
  render(<LoopLine loop={loopOf(changedAnswer)} />);
  for (const words of ['Disk', 'Every 3 hours', 'Look how full the disk is.']) {
    expect(screen.getByText(words).closest('.remembered-line-in-text-color')).toBeNull();
  }
});

test('name and task are text, with codes for what turns them', () => {
  const answer = {
    ...changedAnswer,
    name: '<b>Disk</b> \u202Eecaps',
    task: '<a href="/x">Look</a> \u2066here',
    before: { name: '<i>Old</i> \u202Eeman', task: '<img src="x"> \u2066old' },
  };
  render(<LoopLine loop={loopOf(answer)} />);
  const drawn = [...document.querySelectorAll('bdi')];
  expect(drawn.map(({ textContent }) => textContent)).toEqual([
    '<b>Disk</b> [U+202E]ecaps',
    '<a href="/x">Look</a> [U+2066]here',
    '<i>Old</i> [U+202E]eman',
    '<img src="x"> [U+2066]old',
  ]);
  for (const one of drawn) {
    expect(one.getAttribute('translate')).toBe('no');
    expect(one.children).toHaveLength(0);
  }
  // Each is clipped with its own sentence.
  const sentences = drawn.map((one) => one.closest('.remembered-line-sentence'));
  expect(new Set(sentences).size).toBe(4);
});

test('a task, also the one before, is cut after six lines, and a name is whole', () => {
  render(<LoopLine loop={loopOf(changedAnswer)} />);
  const cut = Array.from(
    document.querySelectorAll('.loop-line-task'),
    ({ textContent }) => textContent,
  );
  expect(cut).toEqual(['Task: Name the largest folder.', 'Look how full the disk is.']);
});

test('the link is described by the name', () => {
  render(<LoopLine loop={loopOf(madeAnswer)} />);
  const link = screen.getByRole('link', { name: 'Show loop' });
  const describedBy = document.getElementById(link.getAttribute('aria-describedby') ?? '');
  expect(describedBy?.textContent).toBe('Free disk space');
});

test.each<[LoopOfStep, string, unknown[]]>([
  [loopOf(madeAnswer), 'Show loop', ['7']],
  ['cut off', 'Loops', []],
])(
  'a press opens it within the page, and with a modifier key the browser does',
  (loop, name, given) => {
    render(<LoopLine loop={loop} onOpen={onOpen} />);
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
  render(<LoopLine loop={loopOf(madeAnswer)} />);
  fireEvent.click(screen.getByRole('link'));
  expect(leftToBrowser).toEqual([true]);
});
