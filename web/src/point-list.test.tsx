import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { type ComponentProps, StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { meetingPoint } from './meeting-api-fake.ts';
import type { MeetingPoint } from './meeting-types.ts';
import {
  PointList,
  PointsNotLoaded,
  pointListWords,
  SavedLine,
  savedWords,
} from './point-list.tsx';
import { NOT_KNOWN } from './use-meeting.ts';

const name = meetingPoint('a', 'Call me Robin');
const place = meetingPoint('b', 'Works from home on Mondays', ['Works from home on Fridays']);
const onToggle = vi.fn();
const onSave = vi.fn();
const linesChangedAt = { current: Number.NEGATIVE_INFINITY };
const latestGoneAt = { current: Number.NEGATIVE_INFINITY };

beforeEach(() => {
  vi.useFakeTimers();
  onToggle.mockClear();
  onSave.mockClear();
  linesChangedAt.current = Number.NEGATIVE_INFINITY;
  latestGoneAt.current = Number.NEGATIVE_INFINITY;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function drawn(
  points: MeetingPoint[],
  leftOut: string[] = [],
  state: Partial<ComponentProps<typeof PointList>> = {},
) {
  return (
    <StrictMode>
      <div className="message-list" tabIndex={-1}>
        <PointList
          points={points}
          leftOutIds={new Set(leftOut)}
          isSaving={false}
          isReplyUnderWay={false}
          onToggle={onToggle}
          onSave={onSave}
          linesChangedAt={linesChangedAt}
          latestGoneAt={latestGoneAt}
          {...state}
        />
      </div>
    </StrictMode>
  );
}

function list() {
  return screen.getByRole('region', { name: 'What Gengar understood' });
}

function switchOf(words: string) {
  return within(list()).getByRole('button', { name: words });
}

test('the list says what Gengar understood, what to do about it and what it means', () => {
  render(drawn([name, place]));
  const parts = Array.from(list().children, ({ tagName, textContent }) => [tagName, textContent]);
  expect(parts.slice(0, 5)).toEqual([
    ['H2', 'What Gengar understood'],
    ['P', 'Leave out what is wrong. Nothing is saved until you press Save.'],
    ['P', 'Something wrong? Say it below, and a new list comes.'],
    [
      'UL',
      'Call me RobinKeptWorks from home on MondaysIn place of: “Works from home on Fridays”Kept',
    ],
    ['P', 'What you say about doing things alone is kept as a wish. Commands still ask as before.'],
  ]);
  const texts = Array.from(list().querySelectorAll('bdi'), ({ textContent }) => textContent);
  expect(texts).toEqual([
    'Call me Robin',
    'Works from home on Mondays',
    'Works from home on Fridays',
  ]);
});

test('each memory that a point would replace is named', () => {
  const replaced = ['Likes tea', 'Likes green tea'];
  render(drawn([meetingPoint('a', 'Likes coffee', replaced)]));
  const words = Array.from(list().querySelectorAll('.point-list-replaced'), (line) => {
    return line.textContent;
  });
  expect(words).toEqual(['In place of: “Likes tea”', 'In place of: “Likes green tea”']);
});

test('a text is drawn as text, and what turns or hides is drawn as its code', () => {
  render(drawn([meetingPoint('a', '<b>Bold</b> **tea** \u202Eaet', ['<i>Old</i>'])]));
  expect(list().querySelector('b, i, strong')).toBeNull();
  const texts = Array.from(list().querySelectorAll('bdi'), ({ textContent }) => textContent);
  expect(texts).toEqual(['<b>Bold</b> **tea** [U+202E]aet', '<i>Old</i>']);
});

test('a switch is named with its point and tells whether it is kept', () => {
  onToggle.mockClear();
  const view = render(drawn([name, place]));
  const kept = switchOf('Kept: Call me Robin');
  expect(kept.getAttribute('aria-pressed')).toBe('true');
  expect(kept.textContent).toBe('Kept');
  fireEvent.click(kept);
  expect(onToggle.mock.calls).toEqual([['a']]);

  view.rerender(drawn([name, place], ['a']));
  expect(switchOf('Keep: Call me Robin')).toBe(kept);
  expect(kept.getAttribute('aria-pressed')).toBe('false');
  expect(kept.textContent).toBe('Keep');
  const rows = Array.from(list().querySelectorAll('li'), ({ dataset }) => dataset.leftOut);
  expect(rows).toEqual(['true', undefined]);
});

test('a switch takes no press right after the list has moved', () => {
  onToggle.mockClear();
  render(drawn([name]));
  const now = vi.spyOn(performance, 'now').mockReturnValue(5000);
  linesChangedAt.current = 4601;
  fireEvent.click(switchOf('Kept: Call me Robin'));
  expect(onToggle).not.toHaveBeenCalled();
  linesChangedAt.current = 4600;
  fireEvent.click(switchOf('Kept: Call me Robin'));
  expect(onToggle).toHaveBeenCalledOnce();
  now.mockRestore();
  linesChangedAt.current = Number.NEGATIVE_INFINITY;
});

test('a held key presses a switch once', () => {
  onToggle.mockClear();
  render(drawn([name]));
  const pressed = fireEvent.keyDown(switchOf('Kept: Call me Robin'), { key: 'Enter' });
  const repeated = fireEvent.keyDown(switchOf('Kept: Call me Robin'), {
    key: 'Enter',
    repeat: true,
  });
  // The browser clicks for each key that nothing has stopped.
  expect([pressed, repeated]).toEqual([true, false]);
});

/** The one under the points, whatever its word is now. */
function saveButton() {
  return within(list()).getByRole('button', { name: /^(Save \d|Saving|Finish the meeting$)/ });
}

/** The sentence that a screen reader hears with it. */
function reason() {
  const id = saveButton().getAttribute('aria-describedby');
  return id === null ? undefined : document.getElementById(id)?.textContent;
}

function waitPause() {
  act(() => void vi.advanceTimersByTime(400));
}

test.each<[string[], string, string | undefined]>([
  [['a', 'b'], 'Save 2 points', undefined],
  [['a'], 'Save 1 point', undefined],
  [[], 'Finish the meeting', 'No point is kept, so nothing is saved.'],
])('with %j kept the button is %s', (kept, word, sentence) => {
  const leftOut = ['a', 'b'].filter((id) => !kept.includes(id));
  render(drawn([name, place], leftOut));
  expect(saveButton().textContent).toBe(word);
  expect(saveButton().getAttribute('aria-disabled')).toBe('false');
  expect(reason()).toBe(sentence);
  expect(within(list()).getAllByRole('button').at(-1)).toBe(saveButton());
  waitPause();
  fireEvent.click(saveButton());
  expect(onSave).toHaveBeenCalledOnce();
});

test('without points the button finishes the meeting, and one sentence stands over it', () => {
  render(drawn([]));
  expect(list().textContent).toBe(
    'What Gengar understoodThere is nothing to save. Say more below, or finish the meeting.Finish the meeting',
  );
  expect(reason()).toBeUndefined();
});

test('while a reply runs the button is off, says why and keeps the focus', () => {
  const view = render(drawn([name]));
  waitPause();
  saveButton().focus();
  view.rerender(drawn([name], [], { isReplyUnderWay: true, notSaved: NOT_KNOWN }));
  expect(saveButton().getAttribute('aria-disabled')).toBe('true');
  expect(reason()).toBe('Save waits until the reply has ended.');
  // The reply that the server named stays named.
  const notSaved = 'Not saved: a reply is running in this chat. Wait for its end.';
  view.rerender(drawn([name], [], { isReplyUnderWay: true, notSaved }));
  expect(reason()).toBe(notSaved);
  expect(document.activeElement).toBe(saveButton());
  fireEvent.click(saveButton());
  expect(onSave).not.toHaveBeenCalled();
  // The switches go on.
  expect(switchOf('Kept: Call me Robin').getAttribute('aria-disabled')).toBe('false');
});

test('the button takes no press right after it came, came on again or moved', () => {
  const view = render(drawn([name]));
  const pressTooSoonThenLater = () => {
    act(() => void vi.advanceTimersByTime(399));
    fireEvent.click(saveButton());
    expect(onSave).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    fireEvent.click(saveButton());
    expect(onSave).toHaveBeenCalledOnce();
    onSave.mockClear();
  };
  pressTooSoonThenLater();
  view.rerender(drawn([name], [], { isSaving: true }));
  waitPause();
  view.rerender(drawn([name]));
  pressTooSoonThenLater();
  linesChangedAt.current = performance.now();
  pressTooSoonThenLater();
});

test('while it saves every button is off, and the button says so after 200 ms', () => {
  render(drawn([name, place], ['a'], { isSaving: true, notSaved: NOT_KNOWN }));
  const buttons = within(list()).getAllByRole('button');
  expect(buttons.map((button) => button.getAttribute('aria-disabled'))).toEqual([
    'true',
    'true',
    'true',
  ]);
  act(() => void vi.advanceTimersByTime(199));
  expect(saveButton().textContent).toBe('Save 1 point');
  act(() => void vi.advanceTimersByTime(1));
  expect(saveButton().textContent).toBe('Saving');
  expect(reason()).toBeUndefined();
  waitPause();
  for (const button of buttons) fireEvent.click(button);
  expect(onSave).not.toHaveBeenCalled();
  expect(onToggle).not.toHaveBeenCalled();
});

test('why nothing was saved stands over the button with the alert mark, and is no alert', () => {
  render(drawn([name], ['a'], { notSaved: NOT_KNOWN }));
  expect(reason()).toBe(NOT_KNOWN);
  const describedBy = saveButton().getAttribute('aria-describedby') ?? '';
  expect(document.getElementById(describedBy)?.querySelector('svg')).not.toBeNull();
  // The status line says it.
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a refused point has the reason under its own text alone, as an alert', () => {
  const sentence = 'Not saved: this point reads as a secret.';
  render(drawn([name, place], [], { refused: { pointId: 'b', sentence } }));
  const [first, second] = within(list()).getAllByRole('listitem');
  if (!first || !second) throw new Error('A point is missing');
  expect(within(first).queryByRole('alert')).toBeNull();
  expect(within(second).getByRole('alert').textContent).toBe(sentence);
  expect(saveButton().getAttribute('aria-disabled')).toBe('false');
});

test.each([
  [7, false, 7, '7 points saved.'],
  [1, false, 1, '1 point saved.'],
  [7, true, 3, 'This list was saved before, with 7 points.'],
  [1, true, 0, 'This list was saved before, with 1 point.'],
  // Another tab has finished the meeting, and what was kept here is not saved.
  [0, true, 3, 'This list was saved before, with 0 points.'],
  [0, true, 0, 'The meeting is finished.'],
  [0, false, 0, 'The meeting is finished.'],
])('%d saved, a repeat: %s, with %d kept here: %s', (savedCount, isRepeat, keptCount, words) => {
  expect(savedWords({ listId: '4', savedCount, isRepeat, keptCount })).toBe(words);
});

test('the line after a save leads to the memories, but not by the second tap on Save', () => {
  const onOpenMemories = vi.fn();
  const saved = { listId: '4', savedCount: 7, isRepeat: false, keptCount: 7 };
  const { container } = render(<SavedLine saved={saved} onOpenMemories={onOpenMemories} />);
  expect(container.textContent).toBe('7 points saved. Memories');
  const link = screen.getByRole('link', { name: 'Memories' });
  expect(link.getAttribute('href')).toBe('/memories');
  expect(fireEvent.click(link)).toBe(false);
  expect(onOpenMemories).not.toHaveBeenCalled();
  waitPause();
  expect(fireEvent.click(link)).toBe(false);
  expect(onOpenMemories).toHaveBeenCalledOnce();
  // The browser opens another tab for it.
  expect(fireEvent.click(link, { ctrlKey: true })).toBe(true);
  expect(onOpenMemories).toHaveBeenCalledOnce();
});

test('the line of a finished meeting leads nowhere', () => {
  const saved = { listId: '4', savedCount: 0, isRepeat: false, keptCount: 0 };
  render(<SavedLine saved={saved} onOpenMemories={vi.fn()} />);
  expect(screen.queryByRole('link')).toBeNull();
});

test('in a new list the focus stays at the same point', () => {
  const view = render(drawn([name, place]));
  switchOf(`Kept: ${place.text}`).focus();
  view.rerender(drawn([meetingPoint('c', 'Has a dog'), place]));
  expect(document.activeElement).toBe(switchOf(`Kept: ${place.text}`));
});

test('in a new list without the point the focus goes to the heading, and else it stays', () => {
  const view = render(drawn([name, place]));
  switchOf('Kept: Call me Robin').focus();
  view.rerender(drawn([place]));
  expect(document.activeElement).toBe(within(list()).getByRole('heading'));

  view.rerender(drawn([name, place]));
  act(() => (document.activeElement as HTMLElement).blur());
  view.rerender(drawn([place]));
  expect(document.activeElement).toBe(document.body);
});

test('a list that goes leaves its focus to the messages', () => {
  const view = render(drawn([name]));
  const messages = document.querySelector('.message-list');
  switchOf('Kept: Call me Robin').focus();
  view.rerender(
    <StrictMode>
      <div className="message-list" tabIndex={-1} />
    </StrictMode>,
  );
  expect(document.activeElement).toBe(messages);
});

test('a list that did not load says so, and its button leaves the focus to the messages', () => {
  const onRetry = vi.fn();
  render(
    <div className="message-list" tabIndex={-1}>
      <PointsNotLoaded onRetry={onRetry} />
    </div>,
  );
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toBe('The points did not load.');
  expect(alert.querySelector('svg')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(onRetry).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(document.querySelector('.message-list'));
});

test.each([
  [9, 'What Gengar understood: 9 points.'],
  [1, 'What Gengar understood: 1 point.'],
])('the status line tells of %d points', (count, words) => {
  expect(pointListWords(count)).toBe(words);
});

test('right after "Go to latest" has gone from there the button takes no press, but a switch does', () => {
  render(drawn([name, place]));
  act(() => vi.advanceTimersByTime(1000));
  latestGoneAt.current = performance.now();
  act(() => vi.advanceTimersByTime(399));
  fireEvent.click(switchOf('Save 2 points'));
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.click(switchOf('Kept: Call me Robin'));
  expect(onToggle).toHaveBeenCalledOnce();
  act(() => vi.advanceTimersByTime(1));
  fireEvent.click(switchOf('Save 2 points'));
  expect(onSave).toHaveBeenCalledOnce();
});
