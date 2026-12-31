import { afterEach, expect, test, vi } from 'vitest';
import { type MapMemory, type MapView, topicDirections, toScreen } from './map-layout.ts';
import { type ShownTopic, shownTopics, topicLinks } from './map-topics.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type LinkedMemory = MapMemory & { id: string; linkedIds: string[] };

const REM = 16;
const WHOLE: MapView = { width: 300, height: 400, zoom: 1, middle: { x: 0, y: 0 } };
const HUGE: MapView = { ...WHOLE, width: 6000, height: 6000 };

function memory(id: string, topics: string[], linkedIds: string[] = []): LinkedMemory {
  return { id, placeId: id, topics, linkedIds, strength: 0.5 };
}

/** That many memories of one topic. Their ids start at `firstId`. */
function memoriesOf(topic: string, count: number, firstId: number): LinkedMemory[] {
  return Array.from({ length: count }, (_, index) => memory(String(firstId + index), [topic]));
}

/** `count` topics with one memory each, named `Topic 100` and on. */
function manyTopics(count: number): LinkedMemory[] {
  return Array.from({ length: count }, (_, index) =>
    memory(String(index + 1), [`Topic ${100 + index}`]),
  );
}

function shown(
  memories: LinkedMemory[],
  view: MapView = WHOLE,
  sizeOf = (_name: string) => ({ width: 40, height: 20 }),
  rem = REM,
  changes: Pick<Parameters<typeof shownTopics>[0], 'chosen' | 'focusedKey' | 'staysAtEdge'> = {},
): ShownTopic[] {
  const topics = topicDirections(memories);
  return shownTopics({ topics, links: topicLinks(memories), view, rem, sizeOf, ...changes });
}

function namesOf(topics: ShownTopic[]): string[] {
  return topics.map(({ name }) => name);
}

/** The keys of the topics that each topic is linked with. */
function linksOf(memories: LinkedMemory[]): Record<string, string[]> {
  const links = [...topicLinks(memories)];
  return Object.fromEntries(links.map(([key, others]) => [key, [...others].sort()]));
}

/** How far apart two boxes are on the axis on which they are farther apart. Below 0 they overlap. */
function gapBetween(one: ShownTopic, other: ShownTopic): number {
  const across = Math.abs(one.x - other.x) - (one.width + other.width) / 2;
  const down = Math.abs(one.y - other.y) - (one.height + other.height) / 2;
  return Math.max(across, down);
}

test('two topics are linked when one memory has both', () => {
  const memories = [memory('1', ['Tea', 'Books', 'Balcony']), memory('2', ['Goa'])];
  expect(linksOf(memories)).toEqual({
    tea: ['balcony', 'books'],
    books: ['balcony', 'tea'],
    balcony: ['books', 'tea'],
  });
});

test('two topics are linked when a memory of one is linked with a memory of the other', () => {
  const memories = [memory('1', ['Tea'], ['2']), memory('2', ['Books']), memory('3', ['Goa'])];
  expect(linksOf(memories)).toEqual({ tea: ['books'], books: ['tea'] });
  // A memory without a topic stands at No topic, which is linked as any other.
  expect(linksOf([memory('1', ['Tea']), memory('2', [], ['1'])])).toEqual({
    tea: ['no topic'],
    'no topic': ['tea'],
  });
});

test('a topic is not linked with itself, nor by a memory that is not there', () => {
  const memories = [memory('1', ['Tea', 'TEA'], ['2', '99']), memory('2', ['ｔｅａ'])];
  expect(linksOf(memories)).toEqual({});
});

test('the names with most memories come first, then by name', () => {
  const memories = [
    ...memoriesOf('Goa', 1, 1),
    ...memoriesOf('books', 2, 10),
    ...memoriesOf('Balcony', 2, 20),
    ...memoriesOf('Étude', 1, 30),
    ...memoriesOf('Film', 1, 40),
    ...memoriesOf('Tea', 3, 50),
  ];
  expect(namesOf(shown(memories, HUGE))).toEqual([
    'Tea',
    'Balcony',
    'books',
    'Étude',
    'Film',
    'Goa',
  ]);
});

test('a name stands at the end of its direction', () => {
  // A hash gives Tea the direction 51.
  const [tea] = shown([memory('1', ['Tea'])]);
  const rim = toScreen({ angle: 51, distance: 1 }, WHOLE);
  expect(tea).toEqual({
    key: 'tea',
    name: 'Tea',
    x: expect.closeTo(rim.x, 6),
    y: expect.closeTo(rim.y, 6),
    width: 40,
    height: 20,
    memoryCount: 1,
    linkedKeys: [],
    label: 'Tea, 1 memory',
  });
});

test('a name that is wider than the room at the rim moves in along its direction', () => {
  const size = { width: 180, height: 20 };
  const [tea] = shown([memory('1', ['Tea'])], WHOLE, () => size);
  // 4 px stay free beside it for the ring of a focused button.
  expect(tea?.x).toBeCloseTo(300 - 90 - 4, 6);
  const rim = toScreen({ angle: 51, distance: 1 }, WHOLE);
  const slope = (rim.y - 200) / (rim.x - 150);
  expect(((tea?.y ?? 0) - 200) / ((tea?.x ?? 0) - 150)).toBeCloseTo(slope, 6);
});

test('a zoomed map keeps a name at the edge of the view, and leaves out those outside', () => {
  const memories = [memory('1', ['Tea']), memory('2', ['foobar'])];
  // Tea goes to the lower right, and foobar with 120 to the lower left.
  expect(namesOf(shown(memories))).toEqual(['foobar', 'Tea']);
  const zoomed = { ...WHOLE, zoom: 4 };
  const lowest = shown(memories, zoomed).map(({ y }) => y);
  expect(lowest).toEqual([expect.closeTo(400 - 10 - 4, 6), expect.closeTo(400 - 10 - 4, 6)]);
  const right = { ...zoomed, middle: { x: 0.5, y: 0.6 } };
  expect(namesOf(shown(memories, right))).toEqual(['Tea']);
  // The rim itself is in sight here, and so the name stands on it.
  const atRim = { ...zoomed, middle: { x: 0.629, y: 0.777 } };
  const [tea] = shown(memories, atRim);
  expect(tea?.x).toBeCloseTo(toScreen({ angle: 51, distance: 1 }, atRim).x, 6);
  const above = { ...zoomed, middle: { x: 0, y: -0.9 } };
  expect(shown(memories, above)).toEqual([]);
});

test('a name that would touch another is left out, and a later one that fits is shown', () => {
  const memories = [
    ...memoriesOf('Tea', 3, 1),
    ...memoriesOf('foobar', 2, 10),
    ...memoriesOf('a', 1, 20),
  ];
  const tea = toScreen({ angle: 51, distance: 1 }, WHOLE);
  const foobar = toScreen({ angle: 120, distance: 1 }, WHOLE);
  const apart = tea.x - foobar.x;
  // Both boxes are as wide as the way between them, so they touch. A hair less, and they do not.
  const touching = shown(memories, WHOLE, () => ({ width: apart, height: 30 }));
  expect(namesOf(touching)).toEqual(['Tea', 'a']);
  const free = shown(memories, WHOLE, () => ({ width: apart - 0.01, height: 30 }));
  expect(namesOf(free)).toEqual(['Tea', 'foobar', 'a']);
  // These are wide enough to overlap, so what keeps them apart is their height.
  const down = foobar.y - tea.y;
  const above = shown(memories, WHOLE, () => ({ width: 120, height: down }));
  expect(namesOf(above)).toEqual(['Tea', 'a']);
  const apartDown = shown(memories, WHOLE, () => ({ width: 120, height: down - 0.01 }));
  expect(namesOf(apartDown)).toEqual(['Tea', 'foobar', 'a']);
});

test('a name that would touch You is left out', () => {
  const memories = [memory('1', ['foobar'])];
  const view = { ...WHOLE, height: 800 };
  const rim = toScreen({ angle: 120, distance: 1 }, view);
  // From the lower edge of the disc to the middle of the name.
  const free = rim.y - 400 - 20;
  const ofHeight = (height: number) => shown(memories, view, () => ({ width: 120, height }));
  expect(namesOf(ofHeight(2 * free - 0.01))).toEqual(['foobar']);
  expect(namesOf(ofHeight(2 * free))).toEqual([]);
});

test('at most 12 names below 48rem of width, and 24 from there', () => {
  const memories = manyTopics(30);
  const tiny = () => ({ width: 1, height: 1 });
  const at = (width: number, rem: number) =>
    shown(memories, { ...WHOLE, width, height: 900 }, tiny, rem);
  expect(at(767, 16)).toHaveLength(12);
  expect(at(768, 16)).toHaveLength(24);
  // With text at 200 % the same room holds fewer.
  expect(at(1535, 32)).toHaveLength(12);
  expect(at(1536, 32)).toHaveLength(24);
  expect(namesOf(at(767, 16))[0]).toBe('Topic 100');
});

test('of many names none touches another, You or the edge of the view', () => {
  const memories = manyTopics(200);
  for (const zoom of [1, 2, 4, 16]) {
    const view = { ...WHOLE, zoom, middle: { x: 0.3, y: 0.2 } };
    const names = shown(memories, view, (name) => ({ width: name.length * 7, height: 22 }));
    const you = { ...toScreen({ angle: 0, distance: 0 }, view), width: 28, height: 28 };
    expect(names.length).toBeGreaterThan(0);
    for (const [index, one] of names.entries()) {
      for (const other of names.slice(index + 1)) expect(gapBetween(one, other)).toBeGreaterThan(0);
      // The largest square inside the disc.
      expect(gapBetween(one, you as ShownTopic)).toBeGreaterThan(0);
      expect(one.x - one.width / 2).toBeGreaterThanOrEqual(4 - 1e-6);
      expect(one.x + one.width / 2).toBeLessThanOrEqual(296 + 1e-6);
      expect(one.y - one.height / 2).toBeGreaterThanOrEqual(4 - 1e-6);
      expect(one.y + one.height / 2).toBeLessThanOrEqual(396 + 1e-6);
    }
  }
});

test('the label of a name says how many memories it has and which shown ones it is linked with', () => {
  const memories = [
    ...memoriesOf('Tea', 17, 1),
    memory('30', ['Tea', 'Balcony', 'Paint']),
    memory('31', ['Balcony']),
    memory('32', ['Books'], ['1']),
    memory('33', ['Goa']),
  ];
  const labels = shown(memories, HUGE).map(({ label }) => label);
  // Paint is the first topic of no memory, and so it has no name on the map.
  expect(labels).toEqual([
    'Tea, 18 memories, linked with Balcony and Books',
    'Balcony, 1 memory, linked with Tea',
    'Books, 1 memory, linked with Tea',
    'Goa, 1 memory',
  ]);
  const three = shown([memory('0', ['Goa', 'Tea', 'Books', 'Balcony']), ...memories], HUGE);
  expect(three.find(({ name }) => name === 'Goa')?.label).toBe(
    'Goa, 2 memories, linked with Tea, Balcony and Books',
  );
});

test('a link to a name that is left out is neither in the label nor among the keys', () => {
  const memories = [...memoriesOf('Tea', 2, 1), memory('9', ['foobar', 'Tea'])];
  const [tea, ...others] = shown(memories, WHOLE, () => ({ width: 200, height: 60 }));
  expect(others).toEqual([]);
  expect(tea?.label).toBe('Tea, 2 memories');
  expect(tea?.linkedKeys).toEqual([]);
  expect(shown(memories).map(({ linkedKeys }) => linkedKeys)).toEqual([['foobar'], ['tea']]);
});

test('a name is measured and told as it is drawn', () => {
  const measured: string[] = [];
  const [only] = shown([memory('1', ['Tea\u202E'])], WHOLE, (name) => {
    measured.push(name);
    return { width: 40, height: 20 };
  });
  expect(measured).toEqual(['Tea[U+202E]']);
  expect(only?.name).toBe('Tea\u202E');
  expect(only?.label).toBe('Tea[U+202E], 1 memory');
});

test('without memories or without room there is no name', () => {
  expect(shown([])).toEqual([]);
  expect(shown([memory('1', ['Tea'])], { ...WHOLE, width: 0, height: 0 })).toEqual([]);
  const zoomed = { ...WHOLE, zoom: 4 };
  const wider = () => ({ width: 400, height: 20 });
  expect(shown([memory('1', ['foobar'])], zoomed, wider)).toEqual([]);
});

test('the same input gives the same calls', () => {
  const memories = manyTopics(60).map((one, index) => ({
    ...one,
    linkedIds: [String(((index * 7) % 60) + 1)],
  }));
  const first = shown(memories);
  expect(first).toHaveLength(12);
  const refuse = () => {
    throw new Error('The names read the clock, Math.random or the document');
  };
  vi.spyOn(Math, 'random').mockImplementation(refuse);
  vi.spyOn(performance, 'now').mockImplementation(refuse);
  vi.stubGlobal('Date', Object.assign(refuse, { now: refuse }));
  vi.stubGlobal('document', undefined);
  const second = shown(memories);
  const reversed = shown(memories.toReversed());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  expect(second).toEqual(first);
  expect(reversed).toEqual(first);
});

test('a name over the ring of the chosen dot is left out, and no other moves', () => {
  const memories = [...manyTopics(8), memory('20', ['Topic 100', 'Topic 101'])];
  const all = shown(memories);
  const [covering] = all as [ShownTopic];
  const linked = all.filter(({ linkedKeys }) => linkedKeys.includes(covering.key));
  expect(linked).not.toHaveLength(0);
  // To the edge of the ring, and beside it.
  const chosen = { x: covering.x + covering.width / 2 + 17, y: covering.y };
  const left = shown(memories, WHOLE, undefined, REM, { chosen });
  expect(left.map(({ key, x, y }) => ({ key, x, y }))).toEqual(
    all.filter(({ key }) => key !== covering.key).map(({ key, x, y }) => ({ key, x, y })),
  );
  // And no other says that it is linked with it.
  expect(left.some(({ linkedKeys }) => linkedKeys.includes(covering.key))).toBe(false);
  const beside = { ...chosen, x: chosen.x + 2 };
  expect(shown(memories, WHOLE, undefined, REM, { chosen: beside })).toEqual(all);
  const focusedKey = covering.key;
  expect(shown(memories, WHOLE, undefined, REM, { chosen, focusedKey })).toEqual(all);
});

test('a name with the focus stays at the edge where it has no room', () => {
  const memories = manyTopics(8);
  const near = { ...WHOLE, zoom: 16, middle: { x: 0, y: 0.9 } };
  const without = shown(memories, near);
  const gone = shown(memories).filter(({ key }) => !without.some((name) => name.key === key));
  expect(gone.length).toBeGreaterThan(3);
  for (const { key: focusedKey } of gone) {
    expect(shown(memories, near, undefined, REM, { focusedKey })).toEqual(without);
    const names = shown(memories, near, undefined, REM, { focusedKey, staysAtEdge: true });
    const kept = names.find(({ key }) => key === focusedKey);
    if (!kept) throw new Error('It is gone');
    expect(Math.min(kept.x - 20, 300 - kept.x - 20)).toBeGreaterThanOrEqual(4);
    expect(Math.min(kept.y - 10, 400 - kept.y - 10)).toBeGreaterThanOrEqual(4);
    for (const other of names)
      if (other !== kept) expect(gapBetween(kept, other)).toBeGreaterThan(0);
  }
  // Also where another one with more memories would take its place.
  const crowd = [...memories, ...memoriesOf('Topic 101', 3, 50), ...memoriesOf('Topic 104', 3, 60)];
  const wide = () => ({ width: 110, height: 30 });
  for (const { key: focusedKey } of shown(crowd, HUGE)) {
    for (const [x, y] of [
      [0, 0.9],
      [0.9, 0],
      [0, -0.9],
      [-0.9, 0],
      [0.6, 0.6],
    ] as const) {
      const view = { ...WHOLE, zoom: 3, middle: { x, y } };
      const names = shown(crowd, view, wide, REM, { focusedKey, staysAtEdge: true });
      expect(names.map(({ key }) => key)).toContain(focusedKey);
    }
  }
  // Where it has room, nothing changes.
  for (const { key: focusedKey } of shown(memories)) {
    const names = shown(memories, WHOLE, undefined, REM, { focusedKey, staysAtEdge: true });
    expect(names).toEqual(shown(memories));
  }
});
