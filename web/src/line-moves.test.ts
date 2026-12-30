import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { haveLinesMoved, type LinePlaces, leaveOutScroll } from './line-moves.ts';

const VIEW = new DOMRect(0, 100, 390, 400);

let places: LinePlaces;
let list: HTMLElement;
let line: HTMLElement;
let top: number;

beforeEach(() => {
  vi.useFakeTimers();
  places = new Map();
  list = document.createElement('div');
  line = document.createElement('div');
  line.className = 'remembered-line';
  list.append(line);
  top = 300;
  list.getBoundingClientRect = () => VIEW;
  line.getBoundingClientRect = () => new DOMRect(0, top, 358, 48);
});

afterEach(() => {
  vi.useRealTimers();
});

function moveBy(pixels: number) {
  top += pixels;
  return haveLinesMoved(places, list);
}

test('a line that comes has not moved', () => {
  expect(moveBy(0)).toBe(false);
});

test.each([
  [22, true],
  [-22, true],
  [21, false],
])('a line moved by %i px', (pixels, hasMoved) => {
  moveBy(0);
  expect(moveBy(pixels)).toBe(hasMoved);
  expect(moveBy(0)).toBe(false);
});

test('small moves add up within 400 ms, and not after that', () => {
  moveBy(0);
  expect(moveBy(11)).toBe(false);
  expect(moveBy(11)).toBe(true);
  expect(moveBy(11)).toBe(false);
  vi.advanceTimersByTime(400);
  expect(moveBy(11)).toBe(false);
  expect(moveBy(11)).toBe(true);
});

test('what the owner scrolls does not count, and a move beside it does', () => {
  moveBy(0);
  leaveOutScroll(places, 50);
  expect(moveBy(-50)).toBe(false);
  leaveOutScroll(places, 50);
  expect(moveBy(-20)).toBe(true);
});

test.each([
  ['above the view', -100, true],
  ['below the view', 700, true],
  ['within the view', 400, false],
])('a line that moves %s', (_, to, isOutOfSight) => {
  moveBy(0);
  expect(moveBy(to - top)).toBe(!isOutOfSight);
});
