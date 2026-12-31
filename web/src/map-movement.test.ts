import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type Glide, glideLater, glideTo, type PlacedDot, placesBetween } from './map-movement.ts';

const TRANSITION = 280; // milliseconds

let isMotionReduced: boolean;
let isHidden: boolean;

beforeEach(() => {
  isMotionReduced = false;
  isHidden = false;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(prefers-reduced-motion: reduce)' && isMotionReduced,
  }));
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => isHidden);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function dot(id: string, strength: number, distance: number, changes: Partial<PlacedDot> = {}) {
  const place = { angle: 90, distance };
  return { id, topic: 'tea', strength, isPinned: false, place, ...changes };
}

const TEA = dot('1', 0.1, 0.8);
const BOOKS = dot('2', 0.5, 0.55);
const STRONGER = dot('1', 0.7, 0.4);

/** The dots at that time of the glide, by a clock that each test sets. */
function dotsAfter(glide: Glide, milliseconds: number): PlacedDot[] {
  return placesBetween(glideLater(glide, milliseconds));
}

test('a dot with another strength glides over the transition of the tokens, and the others stand still', () => {
  const tokens = readFileSync(join(import.meta.dirname, 'tokens.css'), 'utf8');
  expect(tokens).toContain(`--motion-transition: ${TRANSITION}ms cubic-bezier(0.2, 0, 0, 1);`);
  const glide = glideTo([TEA, BOOKS], [STRONGER, BOOKS]);
  const [first] = dotsAfter(glide, 0);
  expect(first?.place).toEqual(TEA.place);

  // The curve is through half of its points at 0.2 of the time, where it has gone half of the way.
  expect(dotsAfter(glide, 0.2 * TRANSITION)[0]?.place.distance).toBeCloseTo(0.6);
  let before = 0.8;
  for (const time of [10, 60, 140, 220, 279]) {
    const [tea, books] = dotsAfter(glide, time);
    expect(tea?.place.angle).toBe(90);
    expect(tea?.place.distance).toBeLessThan(before);
    before = tea?.place.distance ?? 0;
    expect(books).toBe(BOOKS);
  }
  expect(before).toBeGreaterThan(0.4);
  for (const time of [TRANSITION, 5000]) {
    const over = glideLater(glide, time);
    expect(over.from.size).toBe(0);
    expect(placesBetween(over)).toEqual([STRONGER, BOOKS]);
  }
});

test('its size and colour go along, and so does the hole of a pinned one', () => {
  const lookAfter = (glide: Glide, time: number) => dotsAfter(glide, time)[0]?.look;
  const stronger = glideTo([TEA], [STRONGER]);
  // From faint, over fading and clear, to strong.
  expect(lookAfter(stronger, 0)).toEqual({ step: 0, hole: 0 });
  expect(lookAfter(stronger, 0.2 * TRANSITION)?.step).toBeCloseTo(1.5);
  const pinned = glideTo([STRONGER], [{ ...STRONGER, isPinned: true }]);
  expect(lookAfter(pinned, 0)).toEqual({ step: 3, hole: 0 });
  expect(lookAfter(pinned, 0.2 * TRANSITION)?.hole).toBeCloseTo(0.5);
});

test('also where the strength is still the same in words, or the pin alone has changed', () => {
  expect(glideTo([BOOKS], [dot('2', 0.45, 0.58)]).from.size).toBe(1);
  expect(glideTo([BOOKS], [{ ...BOOKS, isPinned: true }]).from.size).toBe(1);
});

test('a new dot and a deleted one show and go at once', () => {
  const added = glideTo([TEA], [TEA, BOOKS]);
  expect(added.from.size).toBe(0);
  expect(placesBetween(added)).toEqual([TEA, BOOKS]);
  expect(placesBetween(glideTo([TEA, BOOKS], [BOOKS]))).toEqual([BOOKS]);
  // Also while another one glides.
  const glide = glideTo([TEA, BOOKS], [STRONGER, dot('3', 0.2, 0.7)]);
  expect(dotsAfter(glide, 0).map(({ id, place }) => [id, place.distance])).toEqual([
    ['1', 0.8],
    ['3', 0.7],
  ]);
});

test('the first dots, and the same ones again, do not glide', () => {
  expect(glideTo([], [TEA, BOOKS]).from.size).toBe(0);
  const again = [TEA, BOOKS].map((one) => ({ ...one, place: { ...one.place } }));
  expect(glideTo([TEA, BOOKS], again).from.size).toBe(0);
});

test('reduced motion stands still', () => {
  isMotionReduced = true;
  const atOnce = glideTo([TEA, BOOKS], [STRONGER, BOOKS]);
  expect(atOnce.from.size).toBe(0);
  expect(placesBetween(atOnce)).toEqual([STRONGER, BOOKS]);

  // It is read at each change, and also in the middle of a glide.
  isMotionReduced = false;
  const glide = glideTo([TEA], [STRONGER]);
  expect(glide.from.size).toBe(1);
  isMotionReduced = true;
  expect(dotsAfter(glide, 10)).toEqual([STRONGER]);
});

test('in a hidden tab the dots are at their places at once', () => {
  isHidden = true;
  expect(glideTo([TEA], [STRONGER]).from.size).toBe(0);
});

test('a glide that another one interrupts goes on from where the dot is', () => {
  const [there] = dotsAfter(glideTo([TEA], [STRONGER]), 60);
  if (!there) throw new Error('No dot');
  const back = glideTo([there], [TEA]);
  const [start] = dotsAfter(back, 0);
  expect(start?.place).toEqual(there.place);
  expect(start?.look).toEqual(there.look);
  expect(dotsAfter(back, TRANSITION)).toEqual([TEA]);
});

test('with another direction of its topic a dot is there at once, and glides only outwards or inwards', () => {
  const turned = (one: PlacedDot) => ({ ...one, place: { ...one.place, angle: 200 } });
  expect(glideTo([TEA, BOOKS], [TEA, BOOKS].map(turned)).from.size).toBe(0);
  const [tea] = dotsAfter(glideTo([TEA], [turned(STRONGER)]), 0.2 * TRANSITION);
  expect(tea?.place.angle).toBe(200);
  expect(tea?.place.distance).toBeCloseTo(0.6);
});

test('a glide is as far after many frames as after one, and no time changes nothing', () => {
  const glide = glideTo([TEA], [STRONGER]);
  expect(glideLater(glide, 0)).toBe(glide);
  let later = glide;
  for (const _ of [1, 2, 3, 4]) later = glideLater(later, 25);
  expect(placesBetween(later)).toEqual(dotsAfter(glide, 100));
});
