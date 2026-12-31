import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { drawMap } from './map-drawing.ts';
import { type Point, placeOf, toScreen } from './map-layout.ts';
import { distanceToBox } from './map-topics.ts';
import { movedBy, WHOLE_MAP, zoomedAround } from './map-view.ts';
import {
  createMemoriesApiFake,
  loginEnded,
  memoryMissing,
  memoryRow,
  noConnection,
  oneMemory,
  pinRefused,
} from './memories-api-fake.ts';
import type { MemoryRow, OneMemory } from './memories-types.ts';
import { MemoryMap, type MemoryMapProps } from './memory-map.tsx';
import { createMemoryPins } from './memory-pin.tsx';
import type { Answer } from './types.ts';

vi.mock('./map-drawing.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./map-drawing.ts')>()),
  drawMap: vi.fn(),
}));
const drawn = vi.mocked(drawMap);

const TEA = memoryRow('1', { topics: ['Tea', 'Books'], strength: 0.7 });
const BOOKS = memoryRow('2', { topics: ['Books'], strength: 0.2 });
const BARE = memoryRow('3');
const VIEW = { width: 300, height: 400, zoom: 1, middle: { x: 0, y: 0 } };
const [MAP_LEFT, MAP_TOP] = [50, 90]; // in the window
const LETTER = 7; // the width of each letter in this canvas

let room: { width: number; height: number };
let tellOfSize: () => void;
let isForced: boolean;
let colourOnPage: string;
let isMotionReduced: boolean;
let forcedColours: EventTarget;
let devicePixels: EventTarget & { query?: string };
let viewport: EventTarget & { scale: number };
let frames: Map<number, FrameRequestCallback>;
let rem: number;
let stripTop: number; // in the window
let pageTop: number; // the same, of what scrolls
let noticeEnd: number; // the same
let pins: ReturnType<typeof createMemoryPins>;
let api: ReturnType<typeof createMemoriesApiFake>;
let pinning: MemoryMapProps['pinning'];
const say = vi.fn();
const takeBack = vi.fn();
const onChoose = vi.fn();
const onOpenMemory = vi.fn();
const setTransform = vi.fn();
const disconnect = vi.fn();
const readToken = vi.fn((name: string) => `${isForced ? 'forced' : 'token'} ${name}`);

beforeEach(() => {
  vi.clearAllMocks();
  room = { width: VIEW.width, height: VIEW.height };
  rem = 16;
  isForced = false;
  isMotionReduced = false;
  forcedColours = new EventTarget();
  pins = createMemoryPins({ onRead() {}, onGone() {} });
  api = createMemoriesApiFake();
  pinning = { pins, api, say, takeBack };
  vi.stubGlobal('devicePixelRatio', 3);
  devicePixels = new EventTarget();
  viewport = Object.assign(new EventTarget(), { scale: 1 });
  vi.stubGlobal('visualViewport', viewport);
  frames = new Map();
  let frameCount = 0;
  vi.stubGlobal('requestAnimationFrame', (draw: FrameRequestCallback) => {
    frameCount += 1;
    frames.set(frameCount, draw);
    return frameCount;
  });
  vi.stubGlobal('cancelAnimationFrame', (frame: number) => frames.delete(frame));
  // jsdom has no layout, no canvas and none of these.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(tell: () => void) {
        tellOfSize = tell;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  vi.stubGlobal('matchMedia', (query: string) => {
    if (query === '(forced-colors: active)') return forcedColours;
    if (query === '(prefers-reduced-motion: reduce)') return { matches: isMotionReduced };
    return Object.assign(devicePixels, { query });
  });
  vi.stubGlobal('getComputedStyle', () => ({
    fontSize: `${rem}px`,
    fontFamily: 'Test',
    fontWeight: '400',
    getPropertyValue: readToken,
  }));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => room.width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => room.height);
  const place = new DOMRect(MAP_LEFT, MAP_TOP, VIEW.width, VIEW.height);
  stripTop = place.bottom + 44;
  pageTop = MAP_TOP;
  noticeEnd = 0;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(
    this: HTMLElement,
  ) {
    if (this.matches('.memories-page')) return new DOMRect(MAP_LEFT, pageTop, VIEW.width, 500);
    if (this.matches('.all-memories-notice')) return new DOMRect(MAP_LEFT, noticeEnd - 80, 300, 80);
    return this.matches('.map-strip') ? new DOMRect(MAP_LEFT, stripTop, VIEW.width, 132) : place;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    setTransform,
    measureText: (text: string) => ({ width: text.length * LETTER }),
    // As a canvas of the page gives back the colour that it makes of a name.
    set fillStyle(name: string) {
      colourOnPage = `seen ${name}`;
    },
    get fillStyle() {
      return colourOnPage;
    },
  } as unknown as null);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function map(memories: MemoryRow[], changes: Partial<MemoryMapProps> = {}) {
  const handlers = { onChoose, onOpenMemory };
  return <MemoryMap memories={memories} pinning={pinning} {...handlers} {...changes} />;
}

/** Those over the canvas. */
function names() {
  return Array.from(document.querySelectorAll<HTMLElement>('.memory-map-name'));
}

function canvas() {
  const found = document.querySelectorAll('canvas');
  expect(found).toHaveLength(1);
  return found[0] as HTMLCanvasElement;
}

function lastDrawing() {
  const [, picture] = drawn.mock.lastCall ?? [];
  if (!picture) throw new Error('Nothing was drawn');
  return picture;
}

function resize(width: number, height: number) {
  room = { width, height };
  act(() => tellOfSize());
}

test('the map is one canvas that no screen reader meets, with a dot for each memory', () => {
  render(map([TEA, BOOKS, BARE]));
  expect(screen.getByRole('group', { name: 'Map of 3 memories' })).toBeDefined();
  expect(canvas().getAttribute('aria-hidden')).toBe('true');
  const { view, dots, names, chosenId, youFont } = lastDrawing();
  expect(view).toEqual(VIEW);
  expect(chosenId).toBeUndefined();
  expect(youFont).toBe('500 16px Test');
  expect(dots.map(({ id, topic }) => `${id} ${topic}`)).toEqual(['1 tea', '2 books', '3 no topic']);
  expect(dots.map(({ strength }) => strength)).toEqual([0.7, 0.2, 0.5]);
  expect(names).toHaveLength(3);
});

test('at twice the text size the word You still fits its disc of 40 px', () => {
  rem = 32;
  render(map([TEA]));
  expect(lastDrawing().youFont).toBe('500 20px Test');
});

test('a dot stands where the layout puts it', () => {
  render(map([TEA]));
  const [dot] = lastDrawing().dots;
  const places = Array.from({ length: 120 }, (_, index) =>
    toScreen(placeOf(TEA, index * 3, 1), VIEW),
  );
  expect(places).toContainEqual({ x: dot?.x, y: dot?.y });
});

test('the topics stand over the canvas as buttons that say what they are linked with', () => {
  render(map([TEA, BOOKS, BARE]));
  expect(names().map((name) => name.getAttribute('aria-label'))).toEqual([
    'Books, 1 memory, linked with Tea',
    'No topic, 1 memory',
    'Tea, 1 memory, linked with Books',
  ]);
  const [books, noTopic] = names();
  expect(books?.textContent).toBe('Books');
  expect(books?.querySelector('bdi.memory-text[translate="no"]')).not.toBeNull();
  expect(books?.dataset.isTopic).toBe('true');
  expect(noTopic?.dataset.isTopic).toBe('false');
  // The box is the one that was kept free, around its middle.
  const box = lastDrawing().names[0];
  if (!box) throw new Error('No name was drawn');
  expect(books?.style.width).toBe(`${box.width}px`);
  expect(books?.style.height).toBe(`${box.height}px`);
  expect(Number.parseFloat(books?.style.left ?? '')).toBeCloseTo(box.x - box.width / 2);
  expect(Number.parseFloat(books?.style.top ?? '')).toBeCloseTo(box.y - box.height / 2);
});

test('a long topic is at most 7rem wide, and what hides or turns text is drawn as its code', () => {
  render(map([memoryRow('1', { topics: [`\u202E${'m'.repeat(60)}`] }), TEA]));
  const [long, tea] = lastDrawing().names;
  expect(long?.width).toBe(7 * 16);
  expect(tea?.width).toBeLessThan(7 * 16);
  const button = screen.getByRole('button', { name: /^\[U\+202E\]m{60}, 1 memory$/ });
  expect(button.textContent).toBe(`[U+202E]${'m'.repeat(60)}`);
});

test('a topic is no markup, whatever it says', () => {
  render(map([memoryRow('1', { topics: ['<img src=x>'] })]));
  expect(document.querySelector('img')).toBeNull();
  expect(names()[0]?.textContent).toBe('<img src=x>');
});

test.each([
  [3, 2],
  [1, 1],
])('of %s device pixels for one of the page, %s are drawn', (ratio, counted) => {
  vi.stubGlobal('devicePixelRatio', ratio);
  render(map([TEA]));
  expect([canvas().width, canvas().height]).toEqual([300 * counted, 400 * counted]);
  expect([canvas().style.width, canvas().style.height]).toEqual(['300px', '400px']);
  expect(setTransform).toHaveBeenLastCalledWith(counted, 0, 0, counted, 0, 0);
});

test('a sharper screen at the same size draws anew, up to two device pixels', () => {
  vi.stubGlobal('devicePixelRatio', 1);
  render(map([TEA]));
  expect(devicePixels.query).toBe('(resolution: 1dppx)');
  for (const [ratio, count] of [
    [2, 2],
    [3, 2],
  ]) {
    vi.stubGlobal('devicePixelRatio', ratio);
    act(() => void devicePixels.dispatchEvent(new Event('change')));
    expect(devicePixels.query).toBe(`(resolution: ${ratio}dppx)`);
    expect(drawn).toHaveBeenCalledTimes(count ?? 0);
    expect(canvas().width).toBe(600);
  }
});

test('the colours are read once, and again when forced colours or their theme change', () => {
  const { rerender, unmount } = render(map([TEA]));
  expect(lastDrawing().colours).toEqual({
    page: 'seen token --map-page',
    selected: 'seen token --map-selected',
    line: 'seen token --map-line',
    sent: 'seen token --map-sent',
    text: 'seen token --map-text',
    link: 'seen token --map-link',
    memoryClear: 'seen token --map-memory-clear',
    memoryFading: 'seen token --map-memory-fading',
    memoryFaint: 'seen token --map-memory-faint',
  });
  rerender(map([TEA, BOOKS]));
  resize(500, 400);
  expect(readToken).toHaveBeenCalledTimes(9);

  isForced = true;
  act(() => void forcedColours.dispatchEvent(new Event('change')));
  expect(lastDrawing().colours.link).toBe('seen forced --map-link');
  expect(readToken).toHaveBeenCalledTimes(18);

  // A return to the window with the same theme draws nothing, and one with another theme does.
  const count = drawn.mock.calls.length;
  act(() => void window.dispatchEvent(new Event('focus')));
  expect(drawn).toHaveBeenCalledTimes(count);
  readToken.mockImplementation((name) => `other ${name}`);
  act(() => void window.dispatchEvent(new Event('focus')));
  expect(drawn).toHaveBeenCalledTimes(count + 1);
  expect(lastDrawing().colours.link).toBe('seen other --map-link');

  readToken.mockReset(); // Back to what it gave at first.
  const stops = [
    { type: 'change', stop: vi.spyOn(forcedColours, 'removeEventListener') },
    { type: 'focus', stop: vi.spyOn(window, 'removeEventListener') },
  ];
  unmount();
  for (const { type, stop } of stops) {
    expect(stop).toHaveBeenCalledWith(type, expect.any(Function));
  }
  expect(disconnect).toHaveBeenCalledOnce();
});

describe('the map is drawn', () => {
  beforeEach(() => {
    render(map([TEA, BOOKS])).unmount();
    drawn.mockClear();
  });

  test('once as it opens, and not again while nothing changed', () => {
    const { rerender } = render(map([TEA, BOOKS]));
    expect(drawn).toHaveBeenCalledOnce();
    // A later read brings the same in new objects, and the browser tells of the same size.
    rerender(map([{ ...TEA, topics: [...TEA.topics] }, { ...BOOKS }]));
    resize(300, 400);
    // The text of a memory does not stand on the map.
    rerender(map([{ ...TEA, text: 'Drinks tea with lemon' }, BOOKS]));
    expect(drawn).toHaveBeenCalledOnce();
  });

  test('anew for another strength, another memory and another size', () => {
    const { rerender } = render(map([TEA, BOOKS]));
    rerender(map([{ ...TEA, strength: 0.3 }, BOOKS]));
    expect(drawn).toHaveBeenCalledTimes(2);
    expect(lastDrawing().dots[0]?.strength).toBe(0.3);
    rerender(map([BOOKS]));
    expect(drawn).toHaveBeenCalledTimes(3);
    expect(lastDrawing().dots.map(({ id }) => id)).toEqual(['2']);
    expect(names()).toHaveLength(1);
    resize(700, 300);
    expect(drawn).toHaveBeenCalledTimes(4);
    expect(lastDrawing().view).toEqual({ ...VIEW, width: 700, height: 300 });
  });

  test('with the pins that were pressed since the read', async () => {
    render(map([TEA, BOOKS]));
    await act(() => pins.press(api, BOOKS, true));
    expect(lastDrawing().dots.map(({ isPinned }) => isPinned)).toEqual([false, true]);
    // The strength without the pin is not known before the next read, so the one of the list counts.
    await act(() => pins.press(api, { ...BOOKS, isPinned: true }, false));
    expect(lastDrawing().dots[1]).toMatchObject({ isPinned: false, strength: BOOKS.strength });
  });

  test('not at all without room, and what was drawn stays when the room goes', () => {
    room = { width: 0, height: 0 };
    render(map([TEA]));
    expect(drawn).not.toHaveBeenCalled();
    expect(names()).toHaveLength(0);
    resize(300, 400);
    expect(drawn).toHaveBeenCalledOnce();
    resize(0, 400);
    expect(drawn).toHaveBeenCalledOnce();
    expect(names()).toHaveLength(1);
  });
});

test('without a memory the rings and You are drawn, and nothing has a name', () => {
  render(map([]));
  expect(lastDrawing()).toMatchObject({ dots: [], names: [] });
  const [group, strip] = screen.getAllByRole('group');
  expect(group?.getAttribute('aria-label')).toBeNull();
  // It keeps its room, and nothing in it can be pressed.
  expect(strip?.hasAttribute('inert')).toBe(true);
  expect(document.querySelector('.map-zoom-row')?.hasAttribute('inert')).toBe(true);
  drawn.mockClear();
  drag({ x: 50, y: 50 }, { x: 90, y: 50 });
  turnWheel({ x: 50, y: 50 }, -100);
  expect(frames.size).toBe(0);
});

type Finger = { x: number; y: number; pointerId?: number; isPrimary?: boolean; button?: number };

function mapGroup() {
  return document.querySelector('.memory-map') as HTMLElement;
}

function touch(kind: 'Down' | 'Move' | 'Up' | 'Cancel', finger: Finger, on: Element = mapGroup()) {
  const { x, y, pointerId = 1, isPrimary = true, button = 0 } = finger;
  const place = { clientX: x + MAP_LEFT, clientY: y + MAP_TOP };
  fireEvent[`pointer${kind}`](on, { ...place, pointerId, isPrimary, button });
}

/** On what stands there: a name, else the map. The browser makes a click of it. */
function tap(point: Finger, on?: Element) {
  touch('Down', point, on);
  touch('Up', point, on);
  if (on) fireEvent.click(on, { detail: 1 });
}

function nextFrame(now = 0) {
  const due = [...frames.values()];
  frames.clear();
  act(() => {
    for (const draw of due) draw(now);
  });
}

/** Until nothing asks for a frame any more. */
function endGlide() {
  for (const now of [10_000, 20_000]) nextFrame(now);
  expect(frames.size).toBe(0);
}

/** Past the limit of a tap, unless it is shorter, and lifted there. */
function drag(from: Point, to: Point, on?: Element) {
  touch('Down', from, on);
  touch('Move', to, on);
  touch('Up', to, on);
}

/** Whether the browser may still scroll or zoom the page with it. */
function turnWheel({ x, y }: Point, deltaY: number, keys = {}) {
  const place = { clientX: x + MAP_LEFT, clientY: y + MAP_TOP };
  return fireEvent.wheel(mapGroup(), { ...place, deltaY, ...keys });
}

function dotOf(placeId: string) {
  const dot = lastDrawing().dots.find(({ id }) => id === placeId);
  if (!dot) throw new Error(`No dot ${placeId}`);
  return dot;
}

function line(name: 'facts' | 'memory') {
  return document.querySelector(`.map-strip-${name}`)?.textContent;
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

/** Three that stand apart, and two at one place. */
const APART = ['1', '2', '3'].map((id, index) =>
  memoryRow(id, { topics: [['Tea', 'Books', 'Work'][index] ?? ''], strength: 0.3 + index / 10 }),
);
const CROWD = [
  memoryRow('5', { topics: ['Garden'], strength: 0.6 }),
  memoryRow('1000005', { topics: ['Garden'], strength: 0.59 }),
];

describe('a tap only chooses', () => {
  test('what lies at its point: one dot, several, a name or nothing', () => {
    render(map([...APART, ...CROWD]));
    tap(dotOf('2'));
    expect(line('facts')).toBe('Clear, preference. 4 of 5');
    expect(line('memory')).toBe('Waters bed 2 on dry days');
    expect(lastDrawing().chosenId).toBe('2');

    // On nothing, nothing changes.
    tap({ x: 299, y: 1 });
    expect(lastDrawing().chosenId).toBe('2');

    tap(dotOf('5'));
    expect(line('facts')).toBe('Clear, preference. 1 of 2 here');

    const tea = lastDrawing().names.find(({ key }) => key === 'tea');
    if (!tea) throw new Error('No name');
    tap(
      tea,
      names().find(({ textContent }) => textContent === 'Tea'),
    );
    expect(line('facts')).toBe('Fading, preference. 1 of 1 in Tea');
    expect(onOpenMemory).not.toHaveBeenCalled();
    expect(api.setMemoryPinned).not.toHaveBeenCalled();
    expect(onChoose).toHaveBeenCalledTimes(3);
  });

  test.each([
    ['7.9 px away', 7.9, '2'],
    ['8 px away', 8, undefined],
  ])('a finger that is lifted %s', (_, away, chosenId) => {
    render(map(APART));
    const { x, y } = dotOf('2');
    touch('Down', { x, y });
    touch('Move', { x: x + away, y });
    touch('Up', { x: x + away, y });
    expect(lastDrawing().chosenId).toBe(chosenId);
  });

  test.each<[string, (at: Finger) => void]>([
    ['was away and came back', (at) => touch('Move', { ...at, y: at.y + 60 })],
    [
      'got a second one beside it',
      (at) => touch('Down', { ...at, pointerId: 2, isPrimary: false }),
    ],
    ['was taken over by the browser', (at) => touch('Cancel', at)],
    ['was lifted outside of the map', (at) => touch('Up', at, document.body)],
  ])('a finger that %s is no tap', (_, between) => {
    render(map(APART));
    const at = dotOf('2');
    touch('Down', at);
    between(at);
    touch('Up', at);
    expect(lastDrawing().chosenId).toBeUndefined();
    tap(at);
    expect(lastDrawing().chosenId).toBe('2');
  });

  test('another button of a mouse chooses nothing', () => {
    render(map(APART));
    tap({ ...dotOf('2'), button: 2 });
    expect(lastDrawing().chosenId).toBeUndefined();
  });

  test('a drag that starts on a name chooses nothing, and Enter on it the topic', () => {
    render(map(APART));
    const books = names().find(({ textContent }) => textContent === 'Books') as HTMLElement;
    touch('Down', { x: 10, y: 10 }, books);
    touch('Move', { x: 30, y: 10 }, books);
    touch('Up', { x: 30, y: 10 }, books);
    fireEvent.click(books, { detail: 1 });
    expect(line('facts')).toBeUndefined();
    fireEvent.click(books, { detail: 0 });
    expect(line('facts')).toBe('Clear, preference. 1 of 1 in Books');
  });
});

/** Two fingers on the map, far from its names. */
const LEFT = { x: 100, y: 200, pointerId: 1 };
const RIGHT = { x: 200, y: 200, pointerId: 2, isPrimary: false };
const THIRD = { x: 150, y: 260, pointerId: 3, isPrimary: false };

function expectView(view: typeof VIEW) {
  const { width, height, zoom, middle } = lastDrawing().view;
  expect([width, height]).toEqual([view.width, view.height]);
  expect(zoom).toBeCloseTo(view.zoom);
  expect(middle.x).toBeCloseTo(view.middle.x);
  expect(middle.y).toBeCloseTo(view.middle.y);
}

describe('moving and zooming', () => {
  beforeEach(() => {
    render(map([...APART, ...CROWD]));
  });

  test('one finger moves the map, once a frame, and chooses nothing where it ends', () => {
    const from = dotOf('2');
    const to = dotOf('1');
    drawn.mockClear();
    touch('Down', from);
    touch('Move', { x: from.x + 7, y: from.y });
    expect(frames.size).toBe(0);
    for (const share of [0.3, 0.7, 1]) {
      touch('Move', {
        x: from.x + (to.x - from.x) * share,
        y: from.y + (to.y - from.y) * share,
      });
    }
    expect(drawn).not.toHaveBeenCalled();
    expect(frames.size).toBe(1);
    nextFrame();
    expect(drawn).toHaveBeenCalledOnce();
    // From where it was last before it was no tap any more.
    expectView(movedBy(VIEW, to.x - from.x - 7, to.y - from.y));
    touch('Up', dotOf('2'));
    nextFrame();
    expect(drawn).toHaveBeenCalledOnce();
    expect(lastDrawing().chosenId).toBeUndefined();
    // It is chosen where it now stands.
    tap(dotOf('2'));
    expect(lastDrawing().chosenId).toBe('2');
  });

  test('two fingers zoom around the point between them, and one that is lifted leaves the other', () => {
    drawn.mockClear();
    touch('Down', LEFT);
    touch('Down', RIGHT);
    touch('Move', { ...LEFT, x: 50 });
    touch('Move', { ...RIGHT, x: 250 });
    nextFrame();
    expect(drawn).toHaveBeenCalledOnce();
    const zoomed = zoomedAround(VIEW, { x: 150, y: 200 }, 2);
    expect(lastDrawing().view.zoom).toBeCloseTo(2);
    expectView(zoomed);
    touch('Up', { ...LEFT, x: 50 });
    nextFrame();
    expectView(zoomed);
    touch('Move', { ...RIGHT, x: 240, y: 190 });
    nextFrame();
    expectView(movedBy(zoomed, -10, -10));
    touch('Up', { ...RIGHT, x: 240, y: 190 });
    expect(line('facts')).toBeUndefined();
  });

  test.each<'Up' | 'Cancel'>(['Up', 'Cancel'])(
    'a third finger changes nothing, until it takes the place of one that ends with %s',
    (end) => {
      for (const finger of [LEFT, RIGHT, THIRD]) touch('Down', finger);
      touch('Move', { ...THIRD, y: 390 });
      expect(frames.size).toBe(0);
      touch(end, LEFT);
      expect(frames.size).toBe(0);
      touch('Move', { ...THIRD, y: 380 });
      nextFrame();
      expect(lastDrawing().view.zoom).toBeLessThan(1.001);
      touch('Move', { ...RIGHT, y: 100 });
      nextFrame();
      expect(lastDrawing().view.zoom).toBeGreaterThan(1.2);
    },
  );

  test('a new size in the middle of a pinch keeps the zoom and the place', () => {
    touch('Down', LEFT);
    touch('Down', RIGHT);
    touch('Move', { ...RIGHT, x: 300 });
    nextFrame();
    const { zoom, middle } = lastDrawing().view;
    expect(zoom).toBeCloseTo(2);
    resize(400, 300);
    expect(lastDrawing().view).toEqual({ width: 400, height: 300, zoom, middle });
    touch('Move', { ...RIGHT, x: 310 });
    nextFrame();
    expect(lastDrawing().view.zoom).toBeCloseTo(2.1);
  });

  test('a new press moves the map, also when the end of the one before was missed', () => {
    touch('Down', LEFT);
    touch('Down', { ...RIGHT, isPrimary: true });
    touch('Move', { ...RIGHT, x: RIGHT.x + 30 });
    nextFrame();
    expectView(movedBy(VIEW, 30, 0));
  });

  test('a mouse drags also beyond the map, on a name too, and not once it is let go', () => {
    const books = names().find(({ textContent }) => textContent === 'Books') as HTMLElement;
    touch('Down', { x: 100, y: 100 }, books);
    touch('Move', { x: 120, y: 90 }, document.body);
    nextFrame();
    expectView(movedBy(VIEW, 20, -10));
    touch('Up', { x: 120, y: 90 }, document.body);
    touch('Move', { x: 200, y: 90 });
    expect(frames.size).toBe(0);
    drag({ x: 100, y: 100, ...{ button: 2 } }, { x: 150, y: 100 });
    expect(frames.size).toBe(0);
  });

  test('a long press of a finger can still move, where the browser has no menu for it', () => {
    touch('Down', LEFT);
    fireEvent(mapGroup(), new PointerEvent('contextmenu', { bubbles: true, pointerType: 'touch' }));
    touch('Move', { ...LEFT, x: 130 });
    nextFrame();
    expectView(movedBy(VIEW, 30, 0));
  });

  test('a wheel zooms around the pointer, and with Ctrl or Meta it is left to the browser', () => {
    drawn.mockClear();
    const point = { x: 200, y: 150 };
    expect(turnWheel(point, -100)).toBe(false);
    expect(turnWheel(point, -100)).toBe(false);
    nextFrame();
    expect(drawn).toHaveBeenCalledOnce();
    expectView(zoomedAround(VIEW, point, 2));
    for (const keys of [{ ctrlKey: true }, { metaKey: true }]) {
      expect(turnWheel(point, -100, keys)).toBe(true);
    }
    expect(frames.size).toBe(0);
    // Nothing is left to zoom out of, and the page still does not scroll under the pointer.
    for (const _ of [1, 2, 3]) turnWheel(point, 200);
    nextFrame();
    expect(turnWheel(point, 200)).toBe(false);
    expect(frames.size).toBe(0);
  });

  test('a wheel that is turned back by as much leaves the whole map', () => {
    const isDisabled = (name: string) => button(name).getAttribute('aria-disabled');
    for (const point of [
      { x: 150, y: 200 },
      { x: 61, y: 133 },
    ]) {
      for (const delta of [-100, -33, -7]) turnWheel(point, delta);
      nextFrame();
      expect(isDisabled('Zoom out')).toBe('false');
      for (const delta of [100, 33, 7]) turnWheel(point, delta);
      nextFrame();
      expect([isDisabled('Zoom out'), isDisabled('Whole map')]).toEqual(['true', 'true']);
    }
  });

  test('a finger that goes on past the rim draws nothing', () => {
    touch('Down', { x: 290, y: 200 });
    touch('Move', { x: 10, y: 200 });
    nextFrame();
    expect(frames.size).toBe(0);
    touch('Move', { x: 5, y: 200 });
    expect(frames.size).toBe(0);
  });

  test('a zoomed page is not caught', () => {
    expect(stylesheet).toMatch(/\.memory-map \{[^}]*touch-action: none;/);
    expect(stylesheet).toMatch(
      /\.memory-map\[data-is-page-zoomed="true"\] \{ touch-action: auto; \}/,
    );
    expect(mapGroup().dataset.isPageZoomed).toBe('false');
    const zoomPage = (scale: number) => {
      viewport.scale = scale;
      act(() => void viewport.dispatchEvent(new Event('resize')));
    };
    zoomPage(1.5);
    expect(mapGroup().dataset.isPageZoomed).toBe('true');
    drag({ x: 50, y: 50 }, { x: 90, y: 50 });
    expect(turnWheel(LEFT, -100)).toBe(true);
    expect(frames.size).toBe(0);
    tap(dotOf('2'));
    expect(lastDrawing().chosenId).toBe('2');
    zoomPage(1);
    drag({ x: 50, y: 50 }, { x: 90, y: 50 });
    expect(frames.size).toBe(1);
  });

  test('new data waits for the last of two fingers, and the view stays', () => {
    touch('Down', LEFT);
    touch('Down', RIGHT);
    touch('Move', { ...RIGHT, x: 300 });
    nextFrame();
    const { view } = lastDrawing();
    act(() => void pins.press(api, APART[1] as MemoryRow, true));
    touch('Up', RIGHT);
    expect(lastDrawing().view).toBe(view);
    touch('Up', LEFT);
    expect(lastDrawing().view).toBe(view);
  });
});

describe('the zoom row', () => {
  function isDisabled(name: string) {
    return button(name).getAttribute('aria-disabled') === 'true';
  }

  test('zooms at once by 2 around the middle, up to a limit at each end', () => {
    render(map(APART));
    expect(['Zoom in', 'Zoom out', 'Whole map'].map(isDisabled)).toEqual([false, true, true]);
    fireEvent.click(button('Zoom in'));
    expectView({ ...VIEW, zoom: 2 });
    for (const _ of [4, 8, 16]) fireEvent.click(button('Zoom in'));
    expect(['Zoom in', 'Zoom out', 'Whole map'].map(isDisabled)).toEqual([true, false, false]);
    drawn.mockClear();
    fireEvent.click(button('Zoom in'));
    expect(drawn).not.toHaveBeenCalled();
    fireEvent.click(button('Zoom out'));
    expectView({ ...VIEW, zoom: 8 });
    fireEvent.click(button('Whole map'));
    expectView(VIEW);
  });

  test('zooms around the chosen dot, and around the middle once that is out of view', () => {
    render(map(APART));
    const at = dotOf('2');
    tap(at);
    fireEvent.click(button('Zoom in'));
    expect(dotOf('2').x).toBeCloseTo(at.x);
    expect(dotOf('2').y).toBeCloseTo(at.y);
    drag({ x: 150, y: 200 }, { x: 150 + (at.x < 150 ? -300 : 300), y: 200 });
    nextFrame();
    const { middle } = lastDrawing().view;
    fireEvent.click(button('Zoom in'));
    expectView({ ...VIEW, zoom: 4, middle });
  });

  test('Whole map lets the choice go, and Next starts with all of them', () => {
    render(map([...APART, ...CROWD]));
    tap(dotOf('5'));
    expect(line('facts')).toMatch(/1 of 2 here$/);
    expect(isDisabled('Whole map')).toBe(false);
    fireEvent.click(button('Whole map'));
    expect(line('facts')).toBeUndefined();
    expect(lastDrawing().chosenId).toBeUndefined();
    expect(onChoose).toHaveBeenLastCalledWith(undefined);
    expect(takeBack).toHaveBeenLastCalledWith(expect.stringContaining('bed 5'));
    expect(isDisabled('Whole map')).toBe(true);
    fireEvent.click(button('Next'));
    expect(line('facts')).toMatch(/1 of 5$/);
  });

  test('a press takes the place of what a finger moved in the same frame', () => {
    render(map(APART));
    fireEvent.click(button('Zoom in'));
    drag({ x: 150, y: 200 }, { x: 180, y: 200 });
    fireEvent.click(button('Whole map'));
    expect(frames.size).toBe(0);
    expectView(VIEW);
  });
});

test('the stops are the names, the zoom row and then the strip', () => {
  render(map(APART));
  const stops = [...document.querySelectorAll('button, a')].map(({ textContent }) => textContent);
  expect(stops.slice(0, 3).toSorted()).toEqual(['Books', 'Tea', 'Work']);
  const rest = ['Zoom in', 'Zoom out', 'Whole map', 'Previous', 'Next', 'Pin', 'Open'];
  expect(stops.slice(3)).toEqual(rest);
  expect(mapGroup().tabIndex).toBe(-1);
});

describe('Next brings a dot into view', () => {
  /** Around the strongest, which the first press of Next chooses. */
  function zoomIn() {
    fireEvent.click(button('Next'));
    expect(lastDrawing().chosenId).toBe('3');
    for (const _ of [2, 4, 8]) fireEvent.click(button('Zoom in'));
  }

  function distanceFromEdge(placeId: string) {
    const { x, y } = dotOf(placeId);
    return Math.min(x, y, VIEW.width - x, VIEW.height - y);
  }

  test('at once, 44 px inside, and leaves the view where the next one is in it', () => {
    render(map(APART));
    zoomIn();
    expect(distanceFromEdge('2')).toBeLessThan(0);
    drawn.mockClear();
    fireEvent.click(button('Next'));
    expect(lastDrawing().chosenId).toBe('2');
    expect(drawn).toHaveBeenCalledOnce();
    expect(distanceFromEdge('2')).toBeCloseTo(44);
    fireEvent.click(button('Whole map'));
    for (const _ of APART) fireEvent.click(button('Next'));
    expect(lastDrawing().view).toMatchObject(WHOLE_MAP);
  });

  test('44 px from every edge, also where it was near another one', () => {
    render(
      map(
        Array.from({ length: 50 }, (_, index) => {
          const topics = [['Tea', 'Books', 'Work', 'Garden', 'Health'][index % 5] ?? ''];
          return memoryRow(String(index + 1), { topics, strength: ((index * 3) % 50) / 50 });
        }),
      ),
    );
    for (const name of ['Next', 'Zoom in', 'Zoom in']) fireEvent.click(button(name));
    let moves = 0;
    for (let step = 0; step < 50; step += 1) {
      const { view } = lastDrawing();
      fireEvent.click(button('Next'));
      if (lastDrawing().view === view) continue;
      moves += 1;
      expect(distanceFromEdge(lastDrawing().chosenId ?? '')).toBeGreaterThan(43.9);
    }
    expect(moves).toBeGreaterThan(10);
  });

  test('a name that is pressed brings its dot into view, and a tap on a dot moves nothing', () => {
    render(map(APART));
    zoomIn();
    for (let press = 0; press < 6; press += 1) {
      const { names: shown } = lastDrawing();
      const index = press % shown.length;
      const name = names()[index] as HTMLElement;
      if (press % 2 === 0) fireEvent.click(name, { detail: 0 });
      else tap(shown[index] as Point, name);
      expect(distanceFromEdge(lastDrawing().chosenId ?? '')).toBeGreaterThan(43.9);
    }
    // To 5 px from the edge.
    drag({ x: 150, y: 200 }, { x: 150, y: 595 - dotOf('3').y });
    nextFrame();
    const { view } = lastDrawing();
    expect(dotOf('3').y).toBeCloseTo(395);
    tap(dotOf('3'));
    expect(lastDrawing().chosenId).toBe('3');
    expect(lastDrawing().view).toBe(view);
  });

  test('over the strip, where that covers the foot of the map', () => {
    render(map(APART));
    zoomIn();
    drag({ x: 150, y: 200 }, { x: 150, y: 550 - dotOf('3').y });
    nextFrame();
    stripTop = MAP_TOP + 320;
    // The middle, since the chosen dot is not in view.
    const { middle } = lastDrawing().view;
    fireEvent.click(button('Zoom out'));
    expectView({ ...VIEW, zoom: 4, middle });
    for (const _ of APART) {
      fireEvent.click(button('Next'));
      expect(dotOf(lastDrawing().chosenId ?? '').y).toBeLessThan(320 - 17.9);
    }
  });

  test.each(['edge of a page', 'notice'])('under the %s that covers its head', (what) => {
    render(
      <div className="memories-page">
        <div className="all-memories-notice" />
        {map(APART)}
      </div>,
    );
    zoomIn();
    if (what === 'notice') noticeEnd = MAP_TOP + 120;
    else pageTop = MAP_TOP + 120;
    for (const _ of APART) {
      fireEvent.click(button('Next'));
      expect(dotOf(lastDrawing().chosenId ?? '').y).toBeGreaterThan(120 + 17.9);
    }
  });

  test('also beside one that is gone, and one that a pin has moved', () => {
    const { rerender } = render(map(APART));
    zoomIn();
    rerender(map(APART.slice(0, 2)));
    fireEvent.click(button('Next'));
    expect(lastDrawing().chosenId).toBe('2');
    expect(distanceFromEdge('2')).toBeCloseTo(44);
    const before = dotOf('1');
    rerender(
      map([{ ...(APART[0] as MemoryRow), isPinned: true, strength: 1 }, APART[1]] as MemoryRow[]),
    );
    endGlide();
    expect(dotOf('1')).not.toMatchObject({ x: before.x, y: before.y });
    fireEvent.click(button('Next'));
    expect(lastDrawing().chosenId).toBe('1');
    expect(distanceFromEdge('1')).toBeGreaterThanOrEqual(43.9);
  });
});

describe('a chosen dot that was in view stays in it', () => {
  const [FAINT, ...OTHERS] = [
    memoryRow('1', { topics: ['Tea'], strength: 0.1 }),
    memoryRow('2', { topics: ['Books'], strength: 0.4 }),
    memoryRow('3', { topics: ['Work'], strength: 0.5 }),
  ] as [MemoryRow, ...MemoryRow[]];
  const PINNED = { ...FAINT, isPinned: true, strength: 1 };

  function chooseNear() {
    const shown = render(map([FAINT, ...OTHERS]));
    tap(dotOf('1'));
    for (const _ of [2, 4, 8]) fireEvent.click(button('Zoom in'));
    return shown;
  }

  function distanceFromEdge() {
    const { x, y } = dotOf('1');
    const { width, height } = lastDrawing().view;
    return Math.min(x, y, width - x, height - y);
  }

  async function pressPin(isPinned: boolean) {
    api.readMemory.mockReturnValue(new Promise(() => {}));
    const memory = isPinned ? FAINT : PINNED;
    await act(async () => void pins.press(api, memory, isPinned));
    endGlide();
  }

  test('when the owner pins it, and takes the pin off', async () => {
    const { rerender } = chooseNear();
    await pressPin(true);
    expect(lastDrawing().chosenId).toBe('1');
    expect(distanceFromEdge()).toBeCloseTo(44);
    rerender(map([PINNED, ...OTHERS]));
    await pressPin(false);
    rerender(map([FAINT, ...OTHERS]));
    endGlide();
    expect(distanceFromEdge()).toBeCloseTo(44);
  });

  test('but not when the change came from elsewhere, nor where it was out of view', async () => {
    const { rerender } = chooseNear();
    const { middle } = lastDrawing().view;
    rerender(map([PINNED, ...OTHERS]));
    endGlide();
    expect(distanceFromEdge()).toBeLessThan(0);
    expect(lastDrawing().view.middle).toEqual(middle);
    await pressPin(false);
    rerender(map([FAINT, ...OTHERS]));
    endGlide();
    expect(lastDrawing().view.middle).toEqual(middle);
  });

  test('but not when the pin is taken off elsewhere after it', async () => {
    const { rerender } = chooseNear();
    await pressPin(true);
    rerender(map([PINNED, ...OTHERS]));
    const { middle } = lastDrawing().view;
    rerender(map([FAINT, ...OTHERS]));
    endGlide();
    // The pin that is known here goes over the read, until a read of its own tells otherwise.
    await act(async () => {
      api.readMemories.mockResolvedValue({ ok: true, value: { memories: [FAINT], count: 1 } });
      await pins.watch(api).readMemories();
    });
    endGlide();
    expect(dotOf('1').isPinned).toBe(false);
    expect(distanceFromEdge()).toBeLessThan(0);
    expect(lastDrawing().view.middle).toEqual(middle);
  });

  test('when the phone is turned', () => {
    chooseNear();
    drag({ x: 150, y: 200 }, { x: 150, y: 570 - dotOf('1').y });
    nextFrame();
    expect(dotOf('1').y).toBeCloseTo(370);
    resize(400, 300);
    expect(distanceFromEdge()).toBeGreaterThan(43.9);
    const { view } = lastDrawing();
    resize(410, 300);
    expect(lastDrawing().view.middle).toEqual(view.middle);
  });

  test('but not one that was moved out of view', async () => {
    chooseNear();
    drag({ x: 150, y: 200 }, { x: 150, y: 640 - dotOf('1').y });
    nextFrame();
    expect(distanceFromEdge()).toBeLessThan(0);
    const { middle } = lastDrawing().view;
    await pressPin(true);
    resize(400, 300);
    expect(lastDrawing().view.middle).toEqual(middle);
  });

  test('but not under a finger', () => {
    chooseNear();
    drag({ x: 150, y: 200 }, { x: 150, y: 570 - dotOf('1').y });
    nextFrame();
    const { middle } = lastDrawing().view;
    touch('Down', { x: 150, y: 200 });
    resize(400, 300);
    expect(distanceFromEdge()).toBeLessThan(18);
    expect(lastDrawing().view.middle).toEqual(middle);
  });

  test('and a tap on another one that the owner has pinned moves nothing', async () => {
    const [second] = OTHERS as [MemoryRow, MemoryRow];
    render(map([FAINT, ...OTHERS]));
    api.readMemory.mockReturnValue(new Promise(() => {}));
    await act(async () => void pins.press(api, second, true));
    endGlide();
    tap(dotOf('1'));
    fireEvent.click(button('Zoom in'));
    // To 5 px from the edge, where its ring is cut.
    const { x, y } = dotOf('2');
    const edge = y > dotOf('1').y ? VIEW.height - 5 : 5;
    drag({ x: 150, y: 200 }, { x: 150, y: 200 + edge - y });
    nextFrame();
    expect(distanceFromEdge()).toBeGreaterThan(18);
    const { view } = lastDrawing();
    tap({ x, y: edge });
    expect(lastDrawing().chosenId).toBe('2');
    expect(lastDrawing().view).toBe(view);
  });

  test('and the whole map stays whole', async () => {
    render(map([FAINT, ...OTHERS]));
    tap(dotOf('1'));
    stripTop = MAP_TOP + 60;
    await pressPin(true);
    resize(400, 300);
    expect(lastDrawing().view).toMatchObject(WHOLE_MAP);
  });
});

test('the place is kept until the page is left', () => {
  const onPlace = vi.fn();
  const { unmount } = render(map(APART, { onPlace }));
  drag({ x: 150, y: 200 }, { x: 170, y: 200 });
  // Left before the next frame.
  unmount();
  expect(frames.size).toBe(0);
  const [place] = onPlace.mock.lastCall ?? [];
  expect(place.middle.x).toBeCloseTo(-20 / 98);
  drawn.mockClear();
  render(map(APART, { firstPlace: place })).unmount();
  expect(drawn).toHaveBeenCalledOnce();
  expect(lastDrawing().view).toEqual({ ...VIEW, ...place });
  render(map(APART));
  expect(lastDrawing().view).toEqual(VIEW);
});

describe('a name of a topic', () => {
  function setKeyboard(isByKeyboard: boolean) {
    const matches = vi.spyOn(HTMLElement.prototype, 'matches');
    const usual = matches.getMockImplementation() ?? Element.prototype.matches;
    matches.mockImplementation(function match(this: HTMLElement, selector: string) {
      return selector === ':focus-visible' ? isByKeyboard : usual.call(this, selector);
    });
  }

  const nameOf = (topic: string) => names().find(({ textContent }) => textContent === topic);

  test('goes while it covers the chosen dot, and comes back after it', () => {
    render(map(APART));
    for (const _ of [2, 4]) fireEvent.click(button('Zoom in'));
    const tea = lastDrawing().names.find((one) => one.name === 'Tea');
    if (!tea) throw new Error('No name');
    const dot = dotOf('1');
    // One finger brings the dot under its name, which stays at the edge.
    drag({ x: 150, y: 200 }, { x: 150 + tea.x - dot.x, y: 200 + tea.y - dot.y });
    nextFrame();
    const isCovered = () => lastDrawing().names.some((one) => distanceToBox(dotOf('1'), one) < 18);
    expect(isCovered()).toBe(true);
    const at = lastDrawing().names.find((one) => one.name === 'Tea');
    tap(at as Point);
    expect(lastDrawing().chosenId).toBe('1');
    expect(isCovered()).toBe(false);
    expect(nameOf('Tea')).toBeUndefined();
    fireEvent.click(button('Whole map'));
    expect(nameOf('Tea')).toBeDefined();
  });

  test('stays while it has the focus by the keyboard', () => {
    render(map(APART));
    for (const topic of ['Tea', 'Books', 'Work']) {
      act(() => nameOf(topic)?.focus());
      for (const _ of [2, 4, 8, 16]) fireEvent.click(button('Zoom in'));
      for (const _ of APART) {
        fireEvent.click(button('Next'));
        expect(document.activeElement).toBe(nameOf(topic));
      }
      act(() => nameOf(topic)?.blur());
      fireEvent.click(button('Whole map'));
    }
  });

  test.each([true, false])('that the focus leaves can go. By keyboard: %s', (isByKeyboard) => {
    render(map(APART));
    setKeyboard(isByKeyboard);
    act(() => nameOf('Tea')?.focus());
    const { x, y } = dotOf('1');
    for (const _ of [2, 4, 8, 16]) fireEvent.click(button('Zoom in'));
    // Away from its side of the map.
    drag({ x: 150, y: 200 }, { x: 150 + (x - 150) * 9, y: 200 + (y - 200) * 9 });
    nextFrame();
    expect(nameOf('Tea') !== undefined).toBe(isByKeyboard);
    // Another window, which leaves the focus where it was.
    const tea = nameOf('Tea');
    if (tea) fireEvent.blur(tea);
    expect(nameOf('Tea') !== undefined).toBe(isByKeyboard);
    act(() => tea?.blur());
    expect(nameOf('Tea')).toBeUndefined();
  });

  test('that went with the focus of a finger covers no chosen dot when it is back', () => {
    render(map(APART));
    setKeyboard(false);
    act(() => nameOf('Tea')?.focus());
    const { x, y } = dotOf('1');
    for (const _ of [2, 4, 8, 16]) fireEvent.click(button('Zoom in'));
    drag({ x: 150, y: 200 }, { x: 150 + (x - 150) * 9, y: 200 + (y - 200) * 9 });
    nextFrame();
    expect(nameOf('Tea')).toBeUndefined();
    fireEvent.click(button('Whole map'));
    for (const _ of [2, 4]) fireEvent.click(button('Zoom in'));
    const name = lastDrawing().names.find((one) => one.name === 'Tea') as Point;
    const dot = dotOf('1');
    drag({ x: 150, y: 200 }, { x: 150 + name.x - dot.x, y: 200 + name.y - dot.y });
    nextFrame();
    tap(lastDrawing().names.find((one) => one.name === 'Tea') as Point);
    expect(lastDrawing().chosenId).toBe('1');
    expect(nameOf('Tea')).toBeUndefined();
  });
});

test('a pin that changed before the map listens is drawn', () => {
  const { subscribe } = pins;
  vi.spyOn(pins, 'subscribe').mockImplementation((listener) => {
    const known = { isPinned: true, strength: 1 };
    vi.spyOn(pins, 'entryOf').mockReturnValue({ order: 1, known });
    return subscribe(listener);
  });
  render(map([TEA]));
  expect(dotOf('1').isPinned).toBe(true);
});

test('2,000 memories are read once for a movement, not for each of its frames', () => {
  const entryOf = vi.spyOn(pins, 'entryOf');
  render(map(Array.from({ length: 2000 }, (_, index) => memoryRow(String(index + 1)))));
  entryOf.mockClear();
  touch('Down', LEFT);
  for (const x of [120, 140, 160]) {
    touch('Move', { ...LEFT, x });
    nextFrame();
  }
  expect(entryOf.mock.calls.length).toBeLessThan(100);
});

test('the chosen dot is drawn last', () => {
  render(map(APART));
  const at = dotOf('2');
  drawn.mockClear();
  tap(at);
  // `drawMap` draws the one it is told of over all others.
  expect(drawn).toHaveBeenCalledOnce();
  expect(lastDrawing().chosenId).toBe('2');
  tap(at);
  expect(drawn).toHaveBeenCalledOnce();
});

test('a chosen topic is filled', () => {
  render(map([...APART, ...CROWD]));
  const pressed = () => names().filter((name) => name.getAttribute('aria-pressed') === 'true');
  const garden = names().find(({ textContent }) => textContent === 'Garden') as HTMLElement;
  fireEvent.click(garden, { detail: 0 });
  expect(pressed()).toEqual([garden]);
  fireEvent.click(button('Next'));
  expect(line('facts')).toBe('Clear, preference. 2 of 2 in Garden');
  expect(pressed()).toEqual([garden]);
  tap(dotOf('1'));
  expect(pressed()).toEqual([]);
  expect(stylesheet).toMatch(
    /\.memory-map-name\[aria-pressed="true"\] \{ background: var\(--color-selected\);/,
  );
});

test('Next goes through all, the strongest first, and Previous back, round at the ends', () => {
  render(map(APART));
  const seen = Array.from({ length: 4 }, () => {
    fireEvent.click(button('Next'));
    return `${line('facts')?.replace(/.*\. /, '')} ${lastDrawing().chosenId}`;
  });
  expect(seen).toEqual(['1 of 3 3', '2 of 3 2', '3 of 3 1', '1 of 3 3']);
  fireEvent.click(button('Previous'));
  expect(lastDrawing().chosenId).toBe('1');
});

test('each step through 2,000 memories draws once', () => {
  const many = Array.from({ length: 2000 }, (_, index) => memoryRow(String(index + 1)));
  render(map(many));
  drawn.mockClear();
  for (let step = 1; step <= 5; step += 1) {
    fireEvent.click(button('Next'));
    expect(drawn).toHaveBeenCalledTimes(step);
    expect(line('facts')).toBe(`Clear, preference. ${step} of 2000`);
  }
});

test('the status line says line 1 and the text once for each choice, and takes it back', () => {
  const { rerender, unmount } = render(map([{ ...TEA, isPinned: true, text: 'Tea\u202E' }, BOOKS]));
  tap(dotOf('1'));
  const first = 'Pinned, strong, preference. 1 of 2. Tea[U+202E]';
  expect(say).toHaveBeenCalledExactlyOnceWith(first);
  tap(dotOf('1'));
  rerender(map([{ ...TEA, isPinned: true, text: 'Tea\u202E' }, BOOKS, BARE]));
  expect(say).toHaveBeenCalledOnce();
  fireEvent.click(button('Next'));
  expect(takeBack).toHaveBeenLastCalledWith(first);
  const second = 'Fading, preference. 2 of 3. Waters bed 2 on dry days';
  expect(say).toHaveBeenLastCalledWith(second);
  unmount();
  expect(takeBack).toHaveBeenLastCalledWith(second);
});

describe('a choice after the memories changed', () => {
  function chooseSecond() {
    const view = render(map(APART));
    tap(dotOf('2'));
    return view;
  }

  test('goes with its memory, and does not come back', () => {
    const { rerender } = chooseSecond();
    rerender(map(APART.filter(({ id }) => id !== '2')));
    expect(line('memory')).toBeUndefined();
    expect(screen.queryByRole('link')).toBeNull();
    expect(lastDrawing().chosenId).toBeUndefined();
    expect(takeBack).toHaveBeenLastCalledWith(expect.stringContaining('bed 2'));
    rerender(map(APART));
    expect(line('memory')).toBeUndefined();
    expect(button('Previous').getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button('Next'));
    expect(line('facts')).toBe('Fading, preference. 3 of 3');
  });

  test('that is gone leads on in its row, and to the strongest of all once that is empty', () => {
    const topic = ['5', '6', '7'].map((id) => memoryRow(id, { topics: ['Garden'] }));
    const { rerender } = render(map([...APART, ...topic]));
    const garden = names().find(({ textContent }) => textContent === 'Garden') as HTMLElement;
    fireEvent.click(garden, { detail: 0 });
    fireEvent.click(button('Next'));
    rerender(map([...APART, ...topic.filter(({ id }) => id !== '6')]));
    expect(line('facts')).toBeUndefined();
    fireEvent.click(button('Next'));
    expect(line('facts')).toBe('Clear, preference. 2 of 2 in Garden');
    expect(line('memory')).toBe('Waters bed 7 on dry days');
    rerender(map(APART));
    fireEvent.click(button('Next'));
    expect(line('facts')).toBe('Clear, preference. 1 of 3');
  });

  test('stays at a corrected one, which has another id', () => {
    const { rerender } = chooseSecond();
    const newer = { ...(APART[1] as MemoryRow), id: '9', text: 'Waters no bed' };
    rerender(map([APART[0], newer, APART[2]] as MemoryRow[]));
    expect(line('memory')).toBe('Waters no bed');
    expect(screen.getByRole('link').getAttribute('href')).toBe('/memories/9');
    expect(lastDrawing().chosenId).toBe('2');
    // What was said has the old text.
    expect(takeBack).toHaveBeenLastCalledWith(expect.stringContaining('bed 2'));
  });

  test('has a row without those that went, and with the new ones at its end', () => {
    const { rerender } = chooseSecond();
    const strongNew = memoryRow('9', { strength: 0.9 });
    rerender(map([strongNew, ...APART.slice(0, 2)]));
    expect(line('facts')).toBe('Clear, preference. 1 of 3');
    fireEvent.click(button('Next'));
    fireEvent.click(button('Next'));
    expect(line('memory')).toBe('Waters bed 9 on dry days');
  });

  test('keeps its row at one place, but for those that went', () => {
    const { rerender } = render(map([...APART, ...CROWD]));
    tap(dotOf('5'));
    rerender(map([...APART, CROWD[0] as MemoryRow, memoryRow('9')]));
    expect(line('facts')).toBe('Clear, preference. 1 of 1 here');
  });
});

describe('a pin from the strip', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // jsdom has none.
    HTMLElement.prototype.scrollIntoView = () => {};
    onTestFinished(() => {
      vi.useRealTimers();
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    });
  });

  async function pressPin(name = 'Pin Waters bed 2 on dry days') {
    await act(() => vi.advanceTimersByTimeAsync(400));
    fireEvent.click(button(name));
    await act(() => vi.advanceTimersByTimeAsync(0));
  }

  function notice() {
    return document.querySelector('.map-strip > .memory-pin-notice')?.textContent;
  }

  test('shows in line 1 and on the map, and the walk goes on from there', async () => {
    const { rerender } = render(map(APART));
    tap(dotOf('2'));
    await pressPin();
    expect(api.setMemoryPinned).toHaveBeenCalledExactlyOnceWith('2', true);
    expect(line('facts')).toBe('Pinned, strong, preference. 2 of 3');
    expect(button('Remove pin from Waters bed 2 on dry days')).toBeDefined();
    expect(dotOf('2').isPinned).toBe(true);
    expect(say).toHaveBeenLastCalledWith('Pinned.');
    // The next read has it as the strongest.
    const pinned = { ...(APART[1] as MemoryRow), isPinned: true, strength: 1 };
    rerender(map([pinned, APART[2], APART[0]] as MemoryRow[]));
    fireEvent.click(button('Next'));
    expect(line('memory')).toBe('Waters bed 1 on dry days');
  });

  const BED_2 = 'Waters bed 2 on dry days';
  const found = (id: string, changes = {}) =>
    ({ ok: true, value: oneMemory(id, changes) }) as const;

  test.each<[string, Answer<OneMemory>, string, string?]>([
    ['refused', found('2'), 'Not pinned. Press Pin to try again.', BED_2],
    ['lost', noConnection, 'The server’s answer did not come. Press Pin to try again.', BED_2],
    ['late', found('8', { text: 'New' }), 'This memory was changed meanwhile.', 'New'],
    ['too late', memoryMissing, 'This memory was deleted meanwhile.'],
    ['sent without a login', loginEnded, 'Your login has ended.Log in again'],
  ])('that was %s is told in the place of line 1', async (_, read, sentence, text) => {
    render(map(APART));
    tap(dotOf('2'));
    api.setMemoryPinned.mockResolvedValue(read === noConnection ? noConnection : pinRefused);
    api.readMemory.mockResolvedValue(read);
    await pressPin();
    expect(notice()).toBe(sentence);
    expect(line('facts')).toBeUndefined();
    expect(line('memory')).toBe(text);
    // It goes with the choice.
    fireEvent.click(button('Next'));
    fireEvent.click(button('Previous'));
    expect(notice()).toBeUndefined();
    expect(line('facts')).toBeDefined();
  });

  test('whose removal failed says that it is still there', async () => {
    render(map([{ ...(APART[1] as MemoryRow), isPinned: true }]));
    tap(dotOf('2'));
    api.setMemoryPinned.mockResolvedValue(pinRefused);
    api.readMemory.mockResolvedValue(found('2', { isPinned: true }));
    await pressPin(`Remove pin from ${BED_2}`);
    expect(notice()).toBe('The pin is still there. Press Remove pin to try again.');
  });

  test.each<[string, Answer<OneMemory>, string]>([
    ['refused', found('2'), 'Not pinned.'],
    ['lost', noConnection, 'The server’s answer did not come.'],
    ['late', found('8', { text: 'New' }), 'This memory was changed meanwhile.'],
    ['too late', memoryMissing, 'This memory was deleted meanwhile.'],
    ['sent without a login', loginEnded, 'Your login has ended.'],
  ])('that was %s after Next is said in the status line, once', async (_, read, sentence) => {
    const { unmount } = render(map(APART));
    tap(dotOf('2'));
    const answer = Promise.withResolvers<typeof pinRefused>();
    api.setMemoryPinned.mockReturnValue(answer.promise);
    api.readMemory.mockResolvedValue(read);
    await pressPin();
    fireEvent.click(button('Next'));
    say.mockClear();
    answer.resolve(read === noConnection ? noConnection : pinRefused);
    await act(() => vi.advanceTimersByTimeAsync(0));
    const said = `About the memory you left: ${sentence}`;
    expect(say).toHaveBeenCalledExactlyOnceWith(said);
    expect(line('memory')).toBe('Waters bed 1 on dry days');
    // The strip shows it in the place of line 1, until the next choice.
    expect(notice()).toBe(said);
    expect(line('facts')).toBeUndefined();
    fireEvent.click(button('Next'));
    expect(notice()).toBeUndefined();
    expect(line('facts')).toBeDefined();
    unmount();
    expect(takeBack).toHaveBeenCalledWith(said);
  });

  test('that ends after a return to its memory, or well, is not said as one that was left', async () => {
    render(map(APART));
    tap(dotOf('2'));
    const answers = [1, 2].map(() => Promise.withResolvers<Answer<undefined>>());
    for (const { promise } of answers) api.setMemoryPinned.mockReturnValueOnce(promise as never);
    api.readMemory.mockResolvedValue(found('2'));
    await pressPin();
    fireEvent.click(button('Next'));
    fireEvent.click(button('Previous'));
    answers[0]?.resolve(pinRefused);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(notice()).toBe('Not pinned. Press Pin to try again.');
    await pressPin();
    fireEvent.click(button('Next'));
    answers[1]?.resolve({ ok: true, value: undefined });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(say).not.toHaveBeenCalledWith(expect.stringContaining('you left'));
  });

  test('that finds it deleted leaves only the words, until the next press goes on beside it', async () => {
    const { rerender } = render(map(APART));
    tap(dotOf('2'));
    api.setMemoryPinned.mockResolvedValue(pinRefused);
    await pressPin();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('button', { name: /pin/i })).toBeNull();
    expect(document.body.textContent).not.toContain('bed 2');
    expect(lastDrawing().dots.map(({ id }) => id)).toEqual(['1', '3']);
    expect(lastDrawing().chosenId).toBeUndefined();
    expect(screen.getByRole('group', { name: 'Map of 2 memories' })).toBeDefined();
    // Also after a read without it.
    rerender(map([APART[2], APART[0]] as MemoryRow[]));
    expect(notice()).toBe('This memory was deleted meanwhile.');
    fireEvent.click(button('Next'));
    expect(line('facts')).toBe('Fading, preference. 2 of 2');
    expect(line('memory')).toBe('Waters bed 1 on dry days');
  });

  test.each([
    ['before', APART],
    ['after', [APART[0], APART[2]] as MemoryRow[]],
  ])(
    'that finds it deleted keeps it off when a chat is deleted %s the next read',
    async (_, read) => {
      const { rerender } = render(map(APART));
      tap(dotOf('2'));
      api.setMemoryPinned.mockResolvedValue(pinRefused);
      await pressPin();
      rerender(map(read));
      act(() => pins.forget());
      expect(notice()).toBe('This memory was deleted meanwhile.');
      expect(screen.queryByRole('button', { name: /bed 2/ })).toBeNull();
      expect(lastDrawing().dots.map(({ id }) => id)).toEqual(['1', '3']);
    },
  );

  test.each(['Previous', 'Next'])(
    'that finds the only one of its topic deleted lets %s start at the strongest of all',
    async (step) => {
      render(map(APART));
      fireEvent.click(button('Books, 1 memory'), { detail: 0 });
      api.setMemoryPinned.mockResolvedValue(pinRefused);
      await pressPin();
      fireEvent.click(button(step));
      expect(line('facts')).toBe('Clear, preference. 1 of 2');
    },
  );
});

describe('data waits for the finger', () => {
  const later = [memoryRow('2', { topics: ['Books'], strength: 0.9 })];

  test('a tap chooses what was drawn as it went down, and then the new data comes', () => {
    const { rerender } = render(map(APART));
    const at = dotOf('2');
    touch('Down', at);
    drawn.mockClear();
    rerender(map(later));
    expect(drawn).not.toHaveBeenCalled();
    touch('Up', at);
    expect(lastDrawing().dots).toHaveLength(1);
    expect(line('facts')).toBe('Strong, preference. 1 of 1');
  });

  test.each<[string, (at: Finger) => void]>([
    ['lifted outside of the map', (at) => touch('Up', at, document.body)],
    ['taken over by the browser', (at) => touch('Cancel', at)],
    ['taken over by the menu of the browser', () => fireEvent.contextMenu(mapGroup())],
  ])('until the last one is %s', (_, end) => {
    const { rerender } = render(map(APART));
    const at = dotOf('2');
    touch('Down', at);
    touch('Down', { ...at, pointerId: 2, isPrimary: false });
    rerender(map(later));
    touch('Up', { ...at, pointerId: 2, isPrimary: false });
    expect(lastDrawing().dots).toHaveLength(3);
    end(at);
    expect(lastDrawing().dots).toHaveLength(1);
  });

  test('also what came of a pin, but for the words of a deleted one', async () => {
    render(map(APART));
    tap(dotOf('3'));
    touch('Down', dotOf('1'));
    api.setMemoryPinned.mockResolvedValueOnce(pinRefused);
    await act(() => pins.press(api, APART[2] as MemoryRow, true));
    expect(lastDrawing().chosenId).toBe('3');
    expect(document.body.textContent).not.toContain('bed 3');
    expect(screen.queryByRole('link')).toBeNull();
    await act(() => pins.press(api, APART[1] as MemoryRow, true));
    expect(dotOf('2').isPinned).toBe(false);
    touch('Up', { x: 299, y: 1 });
    expect(dotOf('2').isPinned).toBe(true);
  });

  test('a tap does not choose a memory that a pin found deleted under the finger', async () => {
    render(map(APART));
    tap(dotOf('2'));
    const gone = dotOf('3');
    touch('Down', gone);
    api.setMemoryPinned.mockResolvedValue(pinRefused);
    await act(() => pins.press(api, APART[2] as MemoryRow, true));
    touch('Up', gone);
    expect(line('memory')).toBe('Waters bed 2 on dry days');
    expect(say).toHaveBeenCalledOnce();
  });
});

describe('a dot whose strength changed glides', () => {
  const STRONGER = { ...(APART[0] as MemoryRow), strength: 0.9 };
  const [, SECOND, THIRD_ROW] = APART as [MemoryRow, MemoryRow, MemoryRow];

  /** The places before and after, and the map in the middle of the glide between them. */
  function glideHalfway() {
    const shown = render(map(APART));
    const start = dotOf('1');
    drawn.mockClear();
    shown.rerender(map([STRONGER, SECOND, THIRD_ROW]));
    // The first frame starts the clock, and draws nothing again.
    nextFrame(1000);
    expect(drawn).toHaveBeenCalledOnce();
    expect(dotOf('1')).toMatchObject({ x: start.x, y: start.y });
    nextFrame(1060);
    expect(drawn).toHaveBeenCalledTimes(2);
    return { ...shown, start, halfway: dotOf('1') };
  }

  function distance(one: Point, other: Point) {
    return Math.hypot(one.x - other.x, one.y - other.y);
  }

  test('once a frame until it is there, while the others stand still, and then nothing is drawn', () => {
    const { start, halfway } = glideHalfway();
    const others = ['2', '3'].map(dotOf);
    for (const now of [1100, 1200, 1280]) nextFrame(now);
    expect(drawn).toHaveBeenCalledTimes(5);
    expect(frames.size).toBe(0);
    const end = dotOf('1');
    expect(end.look).toBeUndefined();
    expect(distance(start, halfway) + distance(halfway, end)).toBeCloseTo(distance(start, end));
    expect(distance(halfway, end)).toBeGreaterThan(5);
    expect(['2', '3'].map(dotOf)).toEqual(others);
  });

  test('but not as the map opens, nor for a new or a deleted memory, whatever that moves', () => {
    const { rerender } = render(map([]));
    rerender(map(APART));
    rerender(map([...APART, ...CROWD]));
    rerender(map([SECOND, THIRD_ROW]));
    expect(lastDrawing().dots).toHaveLength(2);
    expect(frames.size).toBe(0);
    expect(drawn).toHaveBeenCalledTimes(4);
  });

  test('not under reduced motion, also when that is turned on on the way', () => {
    glideHalfway();
    isMotionReduced = true;
    nextFrame(1070);
    expect(frames.size).toBe(0);
    expect(dotOf('1').look).toBeUndefined();
    cleanup();
    const { rerender } = render(map(APART));
    rerender(map([STRONGER, SECOND, THIRD_ROW]));
    expect(frames.size).toBe(0);
    expect(dotOf('1').look).toBeUndefined();
  });

  test('a press during a glide', () => {
    const { start, halfway } = glideHalfway();
    // It stands still under the finger, and the frame that is due moves it no further.
    touch('Down', halfway);
    nextFrame(1100);
    nextFrame(1120);
    expect(frames.size).toBe(0);
    expect(drawn).toHaveBeenCalledTimes(2);
    expect(dotOf('1')).toEqual(halfway);
    touch('Up', halfway);
    expect(lastDrawing().chosenId).toBe('1');
    // Then it goes on from there, however long the finger was down.
    nextFrame(9000);
    expect(dotOf('1')).toMatchObject({ x: halfway.x, y: halfway.y });
    nextFrame(9030);
    nextFrame(9060);
    expect(distance(dotOf('1'), start)).toBeGreaterThan(distance(halfway, start));
    expect(dotOf('1').look).toBeDefined();
    endGlide();
  });

  test('a second change during a glide', () => {
    const { rerender, start, halfway } = glideHalfway();
    rerender(map(APART));
    expect(dotOf('1')).toMatchObject({ x: halfway.x, y: halfway.y });
    expect(dotOf('1').look).toEqual(halfway.look);
    nextFrame(1070);
    expect(dotOf('1')).toMatchObject({ x: halfway.x, y: halfway.y });
    nextFrame(1100);
    expect(distance(dotOf('1'), start)).toBeLessThan(distance(halfway, start));
    nextFrame(1350);
    expect(dotOf('1')).toEqual(start);
    expect(frames.size).toBe(0);
  });

  test('with the answer to its pin, before the read after it, and back once that is removed', async () => {
    const [faint] = APART as [MemoryRow];
    render(map([{ ...faint, isPinned: true, strength: 1 }, SECOND, THIRD_ROW]));
    const pinnedPlace = dotOf('1');
    cleanup();
    render(map(APART));
    const start = dotOf('1');
    // The reads do not come.
    api.readMemory.mockReturnValue(new Promise(() => {}));
    const press = (isPinned: boolean) =>
      act(async () => void pins.press(api, { ...faint, isPinned: !isPinned }, isPinned));
    await press(true);
    expect(dotOf('1')).toMatchObject({ x: start.x, y: start.y });
    endGlide();
    expect(dotOf('1')).toEqual(pinnedPlace);
    await press(false);
    endGlide();
    expect(dotOf('1')).toEqual(start);
  });

  test('of a removed pin stays until the next read tells its strength, where the list has it pinned', async () => {
    const [faint] = APART as [MemoryRow];
    const pinned = { ...faint, isPinned: true, strength: 1 };
    const { rerender } = render(map([pinned, SECOND, THIRD_ROW]));
    const start = dotOf('1');
    api.readMemory.mockReturnValue(new Promise(() => {}));
    await act(async () => void pins.press(api, pinned, false));
    endGlide();
    expect(dotOf('1')).toMatchObject({ x: start.x, y: start.y, isPinned: false });
    rerender(map(APART));
    endGlide();
    const end = dotOf('1');
    cleanup();
    render(map(APART));
    expect(end).toEqual(dotOf('1'));
  });

  test('a change long after a glide glides as well', () => {
    const { rerender, halfway } = glideHalfway();
    endGlide();
    rerender(map(APART));
    nextFrame(90_000);
    nextFrame(90_016);
    expect(dotOf('1').look?.step).toBeGreaterThan(halfway.look?.step ?? 3);
    endGlide();
  });

  test('a memory that is deleted on the way goes at once, and the glide with it', () => {
    const { rerender } = glideHalfway();
    rerender(map([SECOND, THIRD_ROW]));
    expect(lastDrawing().dots.map(({ id }) => id)).toEqual(['2', '3']);
    endGlide();
  });

  test('no frame after leaving', () => {
    const { unmount } = glideHalfway();
    expect(frames.size).toBe(1);
    unmount();
    expect(frames.size).toBe(0);
  });

  test('together with a wheel, in one drawing for each frame', () => {
    const { halfway } = glideHalfway();
    drawn.mockClear();
    turnWheel({ x: 100, y: 100 }, -100);
    expect(frames.size).toBe(1);
    nextFrame(1100);
    expect(drawn).toHaveBeenCalledOnce();
    expect(lastDrawing().view.zoom).toBeGreaterThan(1.4);
    expect(dotOf('1').look?.step).toBeGreaterThan(halfway.look?.step ?? 3);
    nextFrame(1280);
    expect(lastDrawing().view.zoom).toBeGreaterThan(1.4);
    expect(drawn).toHaveBeenCalledTimes(2);
    expect(frames.size).toBe(0);
  });

  test('a finger moves the map while the dots wait for it', () => {
    const { halfway } = glideHalfway();
    touch('Down', { x: 100, y: 390 });
    touch('Move', { x: 130, y: 390 });
    nextFrame(1100);
    expect(dotOf('1').x).toBeCloseTo(halfway.x + 30);
    expect(dotOf('1').y).toBeCloseTo(halfway.y);
    expect(frames.size).toBe(0);
    touch('Up', { x: 130, y: 390 });
    endGlide();
    expect(dotOf('1').look).toBeUndefined();
    expectView(movedBy(VIEW, 30, 0));
  });

  test('beside a press on a button, which is drawn at once and alone in its frame', () => {
    const { halfway } = glideHalfway();
    drawn.mockClear();
    fireEvent.click(button('Zoom in'));
    expect(drawn).toHaveBeenCalledOnce();
    expect(dotOf('1').x - 150).toBeCloseTo((halfway.x - 150) * 2);
    nextFrame(1100);
    expect(drawn).toHaveBeenCalledOnce();
    nextFrame(1116);
    expect(drawn).toHaveBeenCalledTimes(2);
    endGlide();
    expect(lastDrawing().view.zoom).toBe(2);
  });

  test('to its place in the new size, when that changes on the way', () => {
    glideHalfway();
    resize(700, 300);
    endGlide();
    const end = dotOf('1');
    cleanup();
    render(map([STRONGER, SECOND, THIRD_ROW]));
    expect(end).toEqual(dotOf('1'));
  });
});

// jsdom has no layout and no forced colours, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'memory-map.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

test('the map is never lower than 14rem, its pointer is a hand, and nothing in it gives it its size', () => {
  expect(stylesheet).toMatch(
    /\.memory-map \{[^}]*cursor: grab;[^}]*\} \.memory-map:active \{ cursor: grabbing; \}/,
  );
  expect(stylesheet).toMatch(/\.memory-map \{[^}]*flex: 1 0 14rem;/);
  expect(stylesheet).toMatch(/\.memory-map-canvas \{[^}]*position: absolute;/);
  expect(stylesheet).toMatch(/\.memory-map-name \{[^}]*position: absolute;[^}]*cursor: pointer;/);
});

test('the colours are the tokens, and with forced colours those of the system', () => {
  const [usual, forced = ''] = stylesheet.split('@media (forced-colors: active)');
  for (const name of ['clear', 'fading', 'faint']) {
    expect(usual).toContain(`--map-memory-${name}: var(--color-memory-${name});`);
    expect(forced).toContain(`--map-memory-${name}: CanvasText;`);
  }
  expect(forced).toContain('--map-link: CanvasText;');
  expect(forced).toContain('--map-line: CanvasText;');
  expect(forced).toContain('--map-page: Canvas;');
});
