import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { expect, test, vi } from 'vitest';
import { meetingPoint } from './meeting-api-fake.ts';
import type { MeetingPoint } from './meeting-types.ts';
import { PointList, PointsNotLoaded, pointListWords } from './point-list.tsx';

const name = meetingPoint('a', 'Call me Robin');
const place = meetingPoint('b', 'Works from home on Mondays', ['Works from home on Fridays']);
const onToggle = vi.fn();
const linesChangedAt = { current: Number.NEGATIVE_INFINITY };

function drawn(points: MeetingPoint[], leftOut: string[] = []) {
  return (
    <StrictMode>
      <div className="message-list" tabIndex={-1}>
        <PointList
          points={points}
          leftOutIds={new Set(leftOut)}
          onToggle={onToggle}
          linesChangedAt={linesChangedAt}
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
  expect(parts).toEqual([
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

test('a list without points is its heading alone', () => {
  render(drawn([]));
  expect(list().children).toHaveLength(1);
  expect(list().textContent).toBe('What Gengar understood');
});

test('it has no button but its switches yet, and ends with the sentence on wishes', () => {
  render(drawn([name, place]));
  const names = within(list()).getAllByRole('button');
  expect(names.map((button) => button.textContent)).toEqual(['Kept', 'Kept']);
  expect(screen.queryByRole('button', { name: /^(Save|Saving|Finish)/ })).toBeNull();
  expect(list().lastElementChild?.textContent).toMatch(/^What you say about doing things alone/);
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
