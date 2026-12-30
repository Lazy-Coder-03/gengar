import { afterEach, expect, test, vi } from 'vitest';
import {
  type MapMemory,
  type MapView,
  type Place,
  placeOf,
  topicDirections,
  topicOf,
  toScreen,
} from './map-layout.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function memory(placeId: string, ...topics: string[]): MapMemory {
  return { placeId, topics, strength: 0.5 };
}

/** The directions in the order in which the memories name the topics. */
function directionsOf(memories: MapMemory[]): (number | undefined)[] {
  const directions = topicDirections(memories);
  return memories.map((one) => directions.get(topicOf(one))?.direction);
}

/** Different topics that all want the direction 0. */
function topicsWantingZero(count: number): string[] {
  const names: string[] = [];
  for (let number = 0; names.length < count; number += 1) {
    const name = `topic ${number}`;
    if (directionsOf([memory('1', name)])[0] === 0) names.push(name);
  }
  return names;
}

test('a topic alone gets the direction of FNV-1a over the UTF-8 of its name', () => {
  // The hashes are 0xe40c292c and 0xbf9cf968, as the authors of FNV publish them.
  expect(directionsOf([memory('1', 'a')])).toEqual([300]);
  expect(directionsOf([memory('1', 'foobar')])).toEqual([120]);
  // Two, three and four bytes in UTF-8.
  expect(directionsOf([memory('1', 'café')])).toEqual([147]);
  expect(directionsOf([memory('1', 'চা')])).toEqual([243]);
  expect(directionsOf([memory('1', '🍵')])).toEqual([258]);
});

test('topics that differ only in case or width are one, named as the oldest memory writes it', () => {
  const directions = topicDirections([
    memory('12', 'TEA'),
    memory('9', 'Tea'),
    memory('10', 'ｔｅａ'),
  ]);
  expect([...directions]).toEqual([['tea', { name: 'Tea', direction: 51, memoryCount: 3 }]]);
});

test('only the first topic of a memory counts', () => {
  const directions = topicDirections([memory('1', 'Tea', 'Books'), memory('2', 'Tea', 'Balcony')]);
  expect([...directions.keys()]).toEqual(['tea']);
});

test('memories without a topic share No topic', () => {
  const directions = topicDirections([memory('1'), memory('2')]);
  expect([...directions.values()]).toEqual([{ name: 'No topic', direction: 243, memoryCount: 2 }]);
});

test('topics keep 24° apart, then 12°, 6° and 3°, and then take what they want', () => {
  const names = topicsWantingZero(122);
  const directions = directionsOf(names.map((name, index) => memory(String(index + 1), name)));
  expect(directions.slice(0, 15)).toEqual([
    0, 24, 336, 48, 312, 72, 288, 96, 264, 120, 240, 144, 216, 168, 192,
  ]);
  expect(directions.slice(15, 19)).toEqual([12, 348, 36, 324]);
  expect(directions.slice(30, 34)).toEqual([6, 354, 18, 342]);
  expect(directions.slice(60, 64)).toEqual([3, 357, 9, 351]);
  expect(new Set(directions.slice(0, 30)).size).toBe(30);
  expect(directions.slice(0, 30).every((direction) => Number(direction) % 12 === 0)).toBe(true);
  expect(new Set(directions.slice(0, 60)).size).toBe(60);
  expect(directions.slice(0, 60).every((direction) => Number(direction) % 6 === 0)).toBe(true);
  expect(new Set(directions.slice(0, 120)).size).toBe(120);
  expect(directions.slice(120)).toEqual([0, 0]);
});

test('a topic near a taken direction moves only as far as it must', () => {
  // foobar wants 120. The other wants 126, so 144 is nearer to it than 96.
  const wanting126 = Array.from({ length: 2000 }, (_, number) => `topic ${number}`).find(
    (name) => directionsOf([memory('1', name)])[0] === 126,
  );
  expect(directionsOf([memory('1', 'foobar'), memory('2', String(wanting126))])).toEqual([
    120, 144,
  ]);
});

test('topics choose in the order of their oldest placeId, read as a number', () => {
  const [first = '', second = ''] = topicsWantingZero(2);
  expect(directionsOf([memory('10', second), memory('9', first)])).toEqual([24, 0]);
  // Not the first memory of a topic in the list, but its oldest, decides.
  expect(directionsOf([memory('30', first), memory('20', second), memory('10', first)])).toEqual([
    0, 24, 0,
  ]);
  // These two are the same number once they are read as a double.
  expect(
    directionsOf([memory('900000000000000002', second), memory('900000000000000001', first)]),
  ).toEqual([24, 0]);
});

test('the place of a memory with 8, 9, 32 and 33 in its topic', () => {
  // For 7: a = 0.2841436634 and b = 0.9888820370.
  const seven = { placeId: '7', strength: 0.5 };
  const distance = 0.24 + 0.5 * 0.62 + 0.488882037 * 0.08;
  for (const [count, halfWidth] of [
    [1, 11],
    [8, 11],
    [9, 18],
    [32, 18],
    [33, 29],
    [2000, 29],
  ] as const) {
    const place = placeOf(seven, 90, count);
    expect(place.angle).toBeCloseTo(90 + (2 * 0.2841436634 - 1) * halfWidth, 6);
    expect(place.distance).toBeCloseTo(distance, 6);
  }
});

test('the strongest stands near the middle and the weakest far out', () => {
  // For 123456: b = 0.202965696.
  const spread = (0.202965696 - 0.5) * 0.08;
  expect(placeOf({ placeId: '123456', strength: 1 }, 0, 1).distance).toBeCloseTo(0.24 + spread, 6);
  expect(placeOf({ placeId: '123456', strength: 0 }, 0, 1).distance).toBeCloseTo(0.86 + spread, 6);
});

test('only the last six digits of a placeId count, also of the longest', () => {
  const short = placeOf({ placeId: '123457', strength: 0.5 }, 0, 1);
  expect(placeOf({ placeId: '987654321012123457', strength: 0.5 }, 0, 1)).toEqual(short);
  expect(placeOf({ placeId: '1123457', strength: 0.5 }, 0, 1)).toEqual(short);
});

function screenPoint(place: Place, view: Partial<MapView>) {
  const { x, y } = toScreen(place, {
    width: 300,
    height: 400,
    zoom: 1,
    middle: { x: 0, y: 0 },
    ...view,
  });
  return [x, y].map((value) => Math.round(value * 1000) / 1000);
}

test('the circle is stretched to the room', () => {
  const right = { angle: 0, distance: 1 };
  const down = { angle: 90, distance: 1 };
  // 300 / 2 − 52 = 98 across, and 1.5 × 98 = 147 down, which is under 400 / 2 − 20.
  expect(screenPoint({ angle: 0, distance: 0 }, {})).toEqual([150, 200]);
  expect(screenPoint(right, {})).toEqual([248, 200]);
  expect(screenPoint(down, {})).toEqual([150, 347]);
  expect(screenPoint({ angle: 180, distance: 0.5 }, {})).toEqual([101, 200]);
  // 0.8 × 400 = 320 across, which is under 1000 / 2 − 52, and 400 / 2 − 20 = 180 down.
  expect(screenPoint(right, { width: 1000 })).toEqual([820, 200]);
  expect(screenPoint(down, { width: 1000 })).toEqual([500, 380]);
});

test('the zoom grows the map around the middle of the view', () => {
  const place = { angle: 0, distance: 0.5 };
  expect(screenPoint(place, { zoom: 4 })).toEqual([346, 200]);
  expect(screenPoint(place, { zoom: 4, middle: { x: 0.5, y: 0 } })).toEqual([150, 200]);
  expect(screenPoint(place, { zoom: 4, middle: { x: 0.25, y: -0.5 } })).toEqual([248, 494]);
});

/** Always the same numbers from 0 to 1, spread as if by chance. */
function inventedNumbers(): () => number {
  let state = 1;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
}

/** 2,000 memories. The first topics are large, the last ones hold a few, and some have none. */
function inventedMemories(): MapMemory[] {
  const next = inventedNumbers();
  return Array.from({ length: 2000 }, (_, index) => {
    const topic = Math.floor(next() ** 3 * 60);
    const topics = topic === 7 ? [] : [`Topic ${topic}`, 'Also this'];
    return { placeId: String(index * 3 + 1), topics, strength: next() };
  });
}

const NEWEST = '7000';

function placesOf(memories: MapMemory[]): Map<string, Place> {
  const directions = topicDirections(memories);
  const places = new Map<string, Place>();
  for (const one of memories) {
    const topic = directions.get(topicOf(one));
    if (topic === undefined) throw new Error(`No direction for memory ${one.placeId}`);
    places.set(one.placeId, placeOf(one, topic.direction, topic.memoryCount));
  }
  return places;
}

/** The topics whose memories stand elsewhere after `added` has come. */
function topicsMovedBy(added: MapMemory, memories: MapMemory[]): string[] {
  const before = placesOf(memories);
  const after = placesOf([added, ...memories]);
  const moved = memories.filter((one) => {
    const [old, now] = [before.get(one.placeId), after.get(one.placeId)];
    return old?.angle !== now?.angle || old?.distance !== now?.distance;
  });
  return [...new Set(moved.map(topicOf))];
}

test('the same input in any order gives the same places', () => {
  const memories = inventedMemories();
  const places = placesOf(memories);
  const next = inventedNumbers();
  const shuffled = memories
    .map((one) => ({ one, rank: next() }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ one }) => one);
  expect(shuffled).not.toEqual(memories);
  expect(placesOf(shuffled)).toEqual(places);
  expect(placesOf(memories.toReversed())).toEqual(places);
});

test('a memory added to a topic that stays within its limit moves nothing', () => {
  const memories = inventedMemories();
  const topics = [...topicDirections(memories).values()];
  const within = topics.filter(({ memoryCount }) => memoryCount !== 8 && memoryCount !== 32);
  // Topics of each of the three widths are among them.
  expect(within.some(({ memoryCount }) => memoryCount < 8)).toBe(true);
  expect(within.some(({ memoryCount }) => memoryCount > 8 && memoryCount < 32)).toBe(true);
  expect(within.some(({ memoryCount }) => memoryCount > 32)).toBe(true);
  for (const { name } of within) {
    expect(topicsMovedBy(memory(NEWEST, name), memories)).toEqual([]);
  }
});

test('a memory that takes a topic over its limit moves only that topic', () => {
  const small = Array.from({ length: 8 }, (_, index) => memory(String(6001 + index), 'Tea'));
  const middle = Array.from({ length: 32 }, (_, index) => memory(String(6101 + index), 'Books'));
  const memories = [...inventedMemories(), ...small, ...middle];
  expect(topicsMovedBy(memory(NEWEST, 'Tea'), memories)).toEqual(['tea']);
  expect(topicsMovedBy(memory(NEWEST, 'Books'), memories)).toEqual(['books']);
});

test('a new topic moves nothing', () => {
  const memories = inventedMemories();
  for (let number = 0; number < 100; number += 1) {
    expect(topicsMovedBy(memory(NEWEST, `New topic ${number}`), memories)).toEqual([]);
  }
});

test('a change of strength moves a dot only along its direction', () => {
  const memories = inventedMemories();
  const before = placesOf(memories);
  const after = placesOf(memories.map((one) => ({ ...one, strength: 1 - one.strength })));
  const view = { width: 390, height: 500, zoom: 2, middle: { x: 0, y: 0 } };
  for (const one of memories) {
    const old = before.get(one.placeId) as Place;
    const now = after.get(one.placeId) as Place;
    expect(now.angle).toBe(old.angle);
    expect(now.distance - old.distance).toBeCloseTo((2 * one.strength - 1) * 0.62, 9);
    // On the screen both stand on one line through the middle, on the same side of it.
    const [from, to] = [toScreen(old, view), toScreen(now, view)];
    expect(to.x - 195).toBeCloseTo(((from.x - 195) * now.distance) / old.distance, 6);
    expect(to.y - 250).toBeCloseTo(((from.y - 250) * now.distance) / old.distance, 6);
  }
});

test('two strengths more than 0.13 apart are never in the wrong order', () => {
  const memories = inventedMemories();
  const places = placesOf(memories);
  const dots = memories.map((one) => ({
    strength: one.strength,
    distance: places.get(one.placeId)?.distance ?? Number.NaN,
  }));
  let compared = 0;
  let inOrder = 0;
  for (const strong of dots) {
    for (const weak of dots) {
      if (strong.strength - weak.strength <= 0.13) continue;
      compared += 1;
      if (strong.distance < weak.distance) inOrder += 1;
    }
  }
  expect(compared).toBeGreaterThan(1_000_000);
  expect(inOrder).toBe(compared);
});

test('none of it reads the clock or Math.random', () => {
  const memories = inventedMemories();
  const refuse = () => {
    throw new Error('The map read the clock or Math.random');
  };
  vi.spyOn(Math, 'random').mockImplementation(refuse);
  vi.spyOn(performance, 'now').mockImplementation(refuse);
  vi.stubGlobal('Date', Object.assign(refuse, { now: refuse }));
  const places = [...placesOf(memories).values()];
  const view = { width: 390, height: 500, zoom: 1, middle: { x: 0, y: 0 } };
  const points = places.map((place) => toScreen(place, view));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  expect(points).toHaveLength(2000);
});
