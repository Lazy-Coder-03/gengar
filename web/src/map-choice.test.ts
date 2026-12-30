import { afterEach, expect, test, vi } from 'vitest';
import { type Choice, chosenBy, nextChoice, previousChoice, wordsOfPlace } from './map-choice.ts';
import type { MapDot } from './map-drawing.ts';
import type { ShownTopic } from './map-topics.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function dot(id: string, x: number, y: number, strength = 0.5, topic = 'tea'): MapDot {
  return { id, topic, x, y, strength, isPinned: false };
}

/** A name of 60 by 20 px around a point. */
function name(key: string, x: number, y: number, drawnName = key): ShownTopic {
  const box = { x, y, width: 60, height: 20 };
  return { key, name: drawnName, ...box, memoryCount: 1, linkedKeys: [], label: key };
}

/** The chosen memory and the words for its place in the row. */
function told(choice: Choice | undefined): string {
  if (choice === undefined) return 'nothing';
  return `${choice.ids[choice.index]}: ${wordsOfPlace(choice)}`;
}

// Far from each other, so that a tap finds one alone.
const ALONE = [
  dot('strong', 0, 0, 0.9),
  dot('faint', 100, 0, 0.1),
  dot('clear', 200, 0, 0.5, 'books'),
  dot('fading', 300, 0, 0.3),
];

test('one dot within 22 px gives the row of all, strongest first, at this one', () => {
  const choice = chosenBy({ x: 100, y: 0 }, ALONE, []);
  expect(choice).toEqual({
    from: 'all',
    ids: ['strong', 'clear', 'fading', 'faint'],
    index: 3,
  });
  expect(told(choice)).toBe('faint: 4 of 4');
});

test('a tap reaches 22 px from the centre of a dot and no farther', () => {
  expect(told(chosenBy({ x: 122, y: 0 }, ALONE, []))).toBe('faint: 4 of 4');
  expect(told(chosenBy({ x: 122.01, y: 0 }, ALONE, []))).toBe('nothing');
  // 13.2 and 17.6 are 22 px away on the slant.
  expect(told(chosenBy({ x: 113.19, y: 17.59 }, ALONE, []))).toBe('faint: 4 of 4');
  expect(told(chosenBy({ x: 117, y: 17 }, ALONE, []))).toBe('nothing');
});

test('several dots within 22 px give those, nearest first', () => {
  const dots = [
    dot('far', 21, 0, 0.9),
    dot('near', 0, 5, 0.1),
    dot('middle', -10, 0, 0.5),
    dot('outside', 23, 0, 1),
  ];
  const choice = chosenBy({ x: 0, y: 0 }, dots, []);
  expect(choice).toEqual({ from: 'here', ids: ['near', 'middle', 'far'], index: 0 });
  expect(told(choice)).toBe('near: 1 of 3 here');
});

test('of dots equally near the strongest comes first', () => {
  const dots = [dot('weak', 5, 0, 0.1), dot('strong', -5, 0, 0.9)];
  expect(chosenBy({ x: 0, y: 0 }, dots, [])?.ids).toEqual(['strong', 'weak']);
});

test('a name gives the memories of its topic, strongest first', () => {
  const choice = chosenBy({ x: 500, y: 0 }, ALONE, [name('tea', 500, 0, 'Tea')]);
  expect(choice).toEqual({
    from: 'topic',
    ids: ['strong', 'fading', 'faint'],
    index: 0,
    topic: { key: 'tea', name: 'Tea' },
  });
  expect(told(choice)).toBe('strong: 1 of 3 in Tea');
});

test('a name under the point goes before a dot, and a dot before a name beside the point', () => {
  const names = [name('books', 100, 0, 'Books')];
  // The box of the name goes from 70 to 130 and from -10 to 10.
  expect(told(chosenBy({ x: 100, y: 0 }, ALONE, names))).toBe('clear: 1 of 1 in Books');
  expect(told(chosenBy({ x: 100, y: 10 }, ALONE, names))).toBe('clear: 1 of 1 in Books');
  expect(told(chosenBy({ x: 100, y: 10.01 }, ALONE, names))).toBe('faint: 4 of 4');
  expect(told(chosenBy({ x: 100, y: 23 }, ALONE, names))).toBe('clear: 1 of 1 in Books');
});

test('a name is reached from 22 px around it, the nearest of two first', () => {
  const names = [name('tea', 500, 0, 'Tea'), name('books', 500, 40, 'Books')];
  expect(told(chosenBy({ x: 552, y: 0 }, ALONE, names))).toBe('strong: 1 of 3 in Tea');
  expect(told(chosenBy({ x: 552.01, y: 0 }, ALONE, names))).toBe('nothing');
  expect(told(chosenBy({ x: 500, y: 19 }, ALONE, names))).toBe('strong: 1 of 3 in Tea');
  expect(told(chosenBy({ x: 500, y: 21 }, ALONE, names))).toBe('clear: 1 of 1 in Books');
  // The buttons take their order from the same array.
  expect(names.map(({ key }) => key)).toEqual(['tea', 'books']);
});

test('a point on nothing gives no choice', () => {
  expect(chosenBy({ x: 50, y: 0 }, ALONE, [name('tea', 500, 0)])).toBeUndefined();
  expect(chosenBy({ x: 0, y: 0 }, [], [])).toBeUndefined();
});

test('a name without a dot gives no choice', () => {
  expect(chosenBy({ x: 500, y: 0 }, ALONE, [name('goa', 500, 0)])).toBeUndefined();
});

test('Next with nothing chosen gives all, strongest first', () => {
  const choice = nextChoice(undefined, ALONE);
  expect(choice?.ids).toEqual(['strong', 'clear', 'fading', 'faint']);
  expect(told(choice)).toBe('strong: 1 of 4');
  expect(nextChoice(undefined, [])).toBeUndefined();
});

test('dots of the same strength keep the order they are given in', () => {
  const dots = [dot('newest', 0, 0), dot('older', 100, 0), dot('oldest', 200, 0)];
  expect(nextChoice(undefined, dots)?.ids).toEqual(['newest', 'older', 'oldest']);
});

test('Next and Previous walk along the row and go round at its ends', () => {
  let choice = nextChoice(undefined, ALONE);
  const forward = ALONE.map(() => {
    choice = nextChoice(choice, ALONE);
    return told(choice);
  });
  expect(forward).toEqual(['clear: 2 of 4', 'fading: 3 of 4', 'faint: 4 of 4', 'strong: 1 of 4']);
  const start = chosenBy({ x: 500, y: 0 }, ALONE, [name('tea', 500, 0, 'Tea')]) as Choice;
  const last = previousChoice(start);
  expect(told(last)).toBe('faint: 3 of 3 in Tea');
  expect(told(previousChoice(last))).toBe('fading: 2 of 3 in Tea');
  expect(told(nextChoice(last, ALONE))).toBe('strong: 1 of 3 in Tea');
});

test('the words name a topic as it is drawn', () => {
  const choice = chosenBy({ x: 500, y: 0 }, ALONE, [name('tea', 500, 0, 'Tea\u202E')]);
  expect(told(choice)).toBe('strong: 1 of 3 in Tea[U+202E]');
});

test('the same input gives the same calls', () => {
  const dots = Array.from({ length: 2000 }, (_, index) =>
    dot(String(index), (index * 37) % 300, (index * 91) % 400, (index % 100) / 100),
  );
  const names = [name('tea', 150, 390)];
  const choices = () => {
    const taps = [40, 150, 260].map((x) => chosenBy({ x, y: 200 }, dots, names));
    return [...taps, chosenBy({ x: 150, y: 390 }, dots, names), nextChoice(undefined, dots)];
  };
  const first = choices();
  expect(first.map((choice) => choice?.from)).toEqual(['here', 'here', 'here', 'topic', 'all']);
  const refuse = () => {
    throw new Error('A choice read the clock, Math.random or the document');
  };
  vi.spyOn(Math, 'random').mockImplementation(refuse);
  vi.spyOn(performance, 'now').mockImplementation(refuse);
  vi.stubGlobal('Date', Object.assign(refuse, { now: refuse }));
  vi.stubGlobal('document', undefined);
  const second = choices();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  expect(second).toEqual(first);
});
