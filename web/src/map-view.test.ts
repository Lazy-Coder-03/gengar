import { describe, expect, test } from 'vitest';
import { chosenBy } from './map-choice.ts';
import {
  type MapView,
  type Point,
  placeOf,
  topicDirections,
  topicOf,
  toScreen,
} from './map-layout.ts';
import { distanceToBox, shownTopics } from './map-topics.ts';
import { broughtIntoView, dotGrowth, followedBy, movedBy, zoomedAround } from './map-view.ts';
import { memoryRow } from './memories-api-fake.ts';

const WHOLE: MapView = { width: 300, height: 400, zoom: 1, middle: { x: 0, y: 0 } };
const NEAR = { ...WHOLE, zoom: 4, middle: { x: 0.3, y: -0.2 } };
const PLACE = { angle: 40, distance: 0.6 };

function middleDistance({ middle }: MapView): number {
  return Math.hypot(middle.x, middle.y);
}

describe('zoomedAround', () => {
  test('keeps what lies at the point there, near and far', () => {
    for (const factor of [2, 1.1, 0.5]) {
      const point = toScreen(PLACE, NEAR);
      const zoomed = zoomedAround(NEAR, point, factor);
      expect(zoomed.zoom).toBe(4 * factor);
      expect(toScreen(PLACE, zoomed).x).toBeCloseTo(point.x);
      expect(toScreen(PLACE, zoomed).y).toBeCloseTo(point.y);
    }
  });

  test('goes from 1 to 16, and at a limit nothing changes', () => {
    const point = { x: 200, y: 150 };
    const nearest = zoomedAround(WHOLE, point, 40);
    expect(nearest.zoom).toBe(16);
    expect(zoomedAround(NEAR, point, 0.01).zoom).toBe(1);
    expect(zoomedAround(nearest, point, 1.5)).toBe(nearest);
    expect(zoomedAround(WHOLE, point, 0.5)).toBe(WHOLE);
    // A slow finger changes it by no more than this at a time.
    expect(zoomedAround(WHOLE, point, 1.0003).zoom).toBeGreaterThan(1);
  });

  test('ends at the whole map, which can still be moved', () => {
    expect(zoomedAround(NEAR, { x: 20, y: 30 }, 0.25)).toEqual(WHOLE);
    const moved = movedBy(WHOLE, 40, 0);
    expect(zoomedAround(moved, { x: 20, y: 30 }, 0.5)).toBe(moved);
    // Also by two fingers that go on.
    const near = { x: 60, y: 200 };
    expect(followedBy(NEAR, [near, { x: 260, y: 200 }], [near, { x: 70, y: 230 }])).toEqual(WHOLE);
  });

  test('zooming out comes back to the middle by degrees, from 1.5 times on', () => {
    let view: MapView = { ...WHOLE, zoom: 2, middle: { x: 0.6, y: -0.7 } };
    const ways: number[] = [];
    while (view.zoom > 1) {
      const before = toScreen(PLACE, view);
      view = zoomedAround(view, { x: 20, y: 380 }, 0.99);
      const after = toScreen(PLACE, view);
      ways.push(Math.hypot(after.x - before.x, after.y - before.y));
    }
    expect(view).toEqual(WHOLE);
    expect(ways.length).toBeGreaterThan(60);
    // In pixels, for one part in a hundred.
    expect(Math.max(...ways)).toBeLessThan(10);
    // Zooming in goes nowhere by itself.
    const near = { ...WHOLE, zoom: 1.2, middle: { x: 0.5, y: 0 } };
    expect(zoomedAround(near, { x: 150, y: 200 }, 1.1).middle.x).toBeCloseTo(0.5);
  });

  test('fingers that tremble at one place move nothing, also close to the whole map', () => {
    const start = { ...WHOLE, zoom: 1.3, middle: { x: 0.4, y: -0.3 } };
    const [left, near, far] = [80, 220, 221].map((x) => ({ x, y: 200 })) as [Point, Point, Point];
    let view: MapView = start;
    for (let wobble = 0; wobble < 30; wobble += 1) {
      view = followedBy(view, [left, far], [left, near]);
      view = followedBy(view, [left, near], [left, far]);
    }
    expect(view.middle.x).toBeCloseTo(start.middle.x);
    expect(view.middle.y).toBeCloseTo(start.middle.y);
  });

  test('never leaves the circle', () => {
    expect(middleDistance(zoomedAround(WHOLE, { x: 0, y: 0 }, 16))).toBeCloseTo(1);
  });
});

describe('movedBy', () => {
  test('takes what is drawn along with it', () => {
    const [before, after] = [NEAR, movedBy(NEAR, 30, -12)].map((view) => toScreen(PLACE, view));
    expect((after?.x ?? 0) - (before?.x ?? 0)).toBeCloseTo(30);
    expect((after?.y ?? 0) - (before?.y ?? 0)).toBeCloseTo(-12);
    expect(movedBy(NEAR, 0, 0)).toBe(NEAR);
  });

  test('stops with the middle of the view at the rim, and turns back at once', () => {
    const atRim = movedBy(NEAR, -5000, 0);
    expect(middleDistance(atRim)).toBeCloseTo(1);
    expect(middleDistance(movedBy(atRim, -5, 0))).toBeCloseTo(1);
    expect(middleDistance(movedBy(atRim, 20, 0))).toBeLessThan(0.99);
    // Farther out nothing changes, whatever the direction, and so nothing is drawn.
    for (const [across, down] of [
      [-10, 0],
      [-7, -13],
    ] as const) {
      let rim = NEAR;
      for (let step = 0; step < 40; step += 1) rim = movedBy(rim, across * 200, down * 200);
      expect(movedBy(rim, across, down)).toBe(rim);
    }
    // Just inside it moves freely.
    const inside = movedBy({ ...WHOLE, middle: { x: 0.98, y: 0 } }, -1, 0);
    expect(inside.middle.x).toBeCloseTo(0.98 + 1 / 98);
  });
});

describe('followedBy', () => {
  const [one, other] = [
    { x: 100, y: 200 },
    { x: 200, y: 200 },
  ];

  test('one finger moves', () => {
    expect(followedBy(NEAR, [one], [{ x: 110, y: 190 }])).toEqual(movedBy(NEAR, 10, -10));
  });

  test('two zoom around the point between them, which they take along', () => {
    const between = { x: 150, y: 200 };
    const apart = followedBy(
      NEAR,
      [one, other],
      [
        { x: 50, y: 200 },
        { x: 250, y: 200 },
      ],
    );
    expect(apart).toEqual(zoomedAround(NEAR, between, 2));
    const along = followedBy(
      NEAR,
      [one, other],
      [
        { x: 107, y: 200 },
        { x: 207, y: 200 },
      ],
    );
    expect(along).toEqual(movedBy(NEAR, 7, 0));
    // Two at one point have no distance to compare with.
    expect(followedBy(NEAR, [one, one], [one, other]).zoom).toBe(16);
  });
});

describe('broughtIntoView', () => {
  test.each([
    [
      { x: 500, y: 200 },
      { x: 256, y: 200 },
    ],
    [
      { x: -9, y: 200 },
      { x: 44, y: 200 },
    ],
    [
      { x: 17, y: 399 },
      { x: 44, y: 356 },
    ],
    // Outside on one side, and near the edge on the other.
    [
      { x: 20, y: 500 },
      { x: 44, y: 356 },
    ],
  ])('a dot at %o comes to %o', (point, wanted) => {
    const [moved, before] = [broughtIntoView(NEAR, point), NEAR].map((v) => toScreen(PLACE, v));
    expect(point.x + (moved?.x ?? 0) - (before?.x ?? 0)).toBeCloseTo(wanted.x);
    expect(point.y + (moved?.y ?? 0) - (before?.y ?? 0)).toBeCloseTo(wanted.y);
  });

  test('one whose ring is in view moves nothing', () => {
    expect(broughtIntoView(NEAR, { x: 18, y: 382 })).toBe(NEAR);
    expect(broughtIntoView(NEAR, { x: 18, y: 282 }, { head: 264, foot: 100 })).toBe(NEAR);
  });

  test.each([
    { covered: { head: 100, foot: 0 }, y: 117, wanted: 144 },
    { covered: { head: 0, foot: 100 }, y: 283, wanted: 256 },
    // Less than 88 px are free: the middle of them.
    { covered: { head: 250, foot: 90 }, y: 20, wanted: 280 },
    { covered: { head: 250, foot: 90 }, y: 390, wanted: 280 },
  ])('beside what is covered: $covered', ({ covered, y, wanted }) => {
    const moved = broughtIntoView(NEAR, { x: 150, y }, covered);
    expect(y + toScreen(PLACE, moved).y - toScreen(PLACE, NEAR).y).toBeCloseTo(wanted);
  });
});

test('a dot grows with the zoom, at most by 1.6', () => {
  expect([1, 1.3, 1.6, 1.7, 16].map(dotGrowth)).toEqual([1, 1.3, 1.6, 1.6, 1.6]);
});

/** Of 50 invented memories, how often a name covers the ring at its dot in every one of the views. */
function neverFree(size: { width: number; height: number; rem: number }, viewsOf: ViewsOf) {
  const names = ['Tea', 'Garden', 'Work', 'Books', 'Balcony', 'm'.repeat(60), 'Pays the rent'];
  const strengths = [1, 0.72, 0.5, 0.45, 0.3, 0.2, 0.1];
  const memories = Array.from({ length: 50 }, (_, index) =>
    memoryRow(String(index + 1), {
      topics: index % 9 === 8 ? [] : [names[index % 7] ?? ''],
      strength: strengths[(index * 5) % 7] ?? 0,
    }),
  );
  const topics = topicDirections(memories);
  const { rem } = size;
  // About as wide as the letters of the page.
  const sizeOf = (name: string) => ({
    width: Math.min(name.length * 0.41 * rem + 9, 7 * rem),
    height: 1.125 * rem + 8,
  });
  const dotsIn = (view: MapView) =>
    memories.map((memory) => {
      const { direction = 0, memoryCount = 0 } = topics.get(topicOf(memory)) ?? {};
      const place = toScreen(placeOf(memory, direction, memoryCount), view);
      return { ...memory, topic: topicOf(memory), ...place };
    });
  const isFree = (view: MapView, id: string) => {
    const dots = dotsIn(view);
    const dot = dots.find((one) => one.id === id);
    if (!dot) throw new Error('No dot');
    const shown = shownTopics({ topics, links: new Map(), view, rem, sizeOf });
    const chosen = chosenBy(dot, dots, shown);
    if (shown.some((name) => distanceToBox(dot, name) < 18)) return false;
    // Alone, or among those that Next goes through.
    expect(chosen?.from === 'here' ? chosen.ids : [chosen?.ids[chosen.index]]).toContain(id);
    return true;
  };
  const whole: MapView = { ...WHOLE, width: size.width, height: size.height };
  return memories.filter(({ id }) => {
    const placeIn = (view: MapView) => dotsIn(view).find((dot) => dot.id === id) ?? { x: 0, y: 0 };
    return !viewsOf(whole, placeIn).some((view) => isFree(view, id));
  }).length;
}

type ViewsOf = (whole: MapView, placeIn: (view: MapView) => { x: number; y: number }) => MapView[];

/** As four presses of Zoom in give them around a chosen dot. */
const zoomedIn: ViewsOf = (whole, placeIn) => {
  const views = [whole];
  for (const _ of [2, 4, 8, 16]) {
    const last = views.at(-1) ?? whole;
    views.push(zoomedAround(last, placeIn(last), 2));
  }
  return views;
};

test.each([
  { width: 390, height: 470, rem: 16 },
  { width: 320, height: 480, rem: 16 },
])('a ring that a name covers at $width px is free after Zoom in', (size) => {
  expect(neverFree(size, (whole) => [whole])).toBeGreaterThan(0);
  expect(neverFree(size, zoomedIn)).toBe(0);
});

test('at 320 px with text at 200 %, Zoom in and a finger free every dot of 50', () => {
  const size = { width: 320, height: 448, rem: 32 };
  expect(neverFree(size, (whole) => [whole])).toBeGreaterThan(10);
  expect(neverFree(size, zoomedIn)).toBeLessThanOrEqual(2);
  const free = neverFree(size, (whole, placeIn) => {
    const views = zoomedIn(whole, placeIn);
    const last = views.at(-1) ?? whole;
    const { x, y } = placeIn(last);
    return [...views, movedBy(last, whole.width / 2 - x, whole.height / 2 - y)];
  });
  expect(free).toBe(0);
});
