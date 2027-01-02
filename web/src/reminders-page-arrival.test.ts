import { renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { expect, test } from 'vitest';
import type { LoopsPlace } from './chat-address.ts';
import { useTopOfList } from './reminders-page-arrival.ts';

const LIST: LoopsPlace = {};
const ELSEWHERE: LoopsPlace = {};

/** What scrolls stands at 300 before the last step, and each step is the place and what is in sight. */
function scrollTopAfter(...steps: [place: LoopsPlace, isListInSight: boolean][]) {
  const region = document.createElement('div');
  const regionRef = { current: region };
  const [first, ...later] = steps;
  const { rerender } = renderHook(([place, isIn]) => useTopOfList(regionRef, place, isIn), {
    initialProps: first as [LoopsPlace, boolean],
    wrapper: StrictMode,
  });
  for (const step of later) {
    region.scrollTop = 300;
    rerender(step);
  }
  return region.scrollTop;
}

test('a list that comes back from another place starts at its top', () => {
  expect(scrollTopAfter([LIST, true], [ELSEWHERE, false], [{}, true])).toBe(0);
});

test('a list that comes in the place of a form that was laid aside starts at its top', () => {
  expect(scrollTopAfter([LIST, true], [LIST, false], [{}, true])).toBe(0);
});

test('a list whose form is closed is left where the form puts it', () => {
  expect(scrollTopAfter([LIST, true], [LIST, false], [LIST, true])).toBe(300);
});

test('a list in sight stays where it stands, also at a step to itself', () => {
  expect(scrollTopAfter([LIST, true], [LIST, true])).toBe(300);
  expect(scrollTopAfter([LIST, true], [{}, true])).toBe(300);
});
