import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { drawMap } from './map-drawing.ts';
import { placeOf, toScreen } from './map-layout.ts';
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

vi.mock('./map-drawing.ts', () => ({ drawMap: vi.fn() }));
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
let forcedColours: EventTarget;
let rem: number;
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
  forcedColours = new EventTarget();
  pins = createMemoryPins({ onRead() {}, onGone() {} });
  api = createMemoriesApiFake();
  pinning = { pins, api, say, takeBack };
  vi.stubGlobal('devicePixelRatio', 3);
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
    expect(query).toBe('(forced-colors: active)');
    return forcedColours;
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
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(place);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    setTransform,
    measureText: (text: string) => ({ width: text.length * LETTER }),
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

test('the colours are read from the tokens once, and again when forced colours change', () => {
  const { rerender, unmount } = render(map([TEA]));
  expect(lastDrawing().colours).toEqual({
    page: 'token --map-page',
    selected: 'token --map-selected',
    line: 'token --map-line',
    sent: 'token --map-sent',
    text: 'token --map-text',
    link: 'token --map-link',
    memoryClear: 'token --map-memory-clear',
    memoryFading: 'token --map-memory-fading',
    memoryFaint: 'token --map-memory-faint',
  });
  rerender(map([TEA, BOOKS]));
  resize(500, 400);
  expect(readToken).toHaveBeenCalledTimes(9);

  isForced = true;
  act(() => void forcedColours.dispatchEvent(new Event('change')));
  expect(lastDrawing().colours.link).toBe('forced --map-link');
  expect(readToken).toHaveBeenCalledTimes(18);

  const stopListening = vi.spyOn(forcedColours, 'removeEventListener');
  unmount();
  expect(stopListening).toHaveBeenCalledExactlyOnceWith('change', expect.any(Function));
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
    // The strength without the pin is not known before the next read, so the dot stays where it is.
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

// jsdom has no layout and no forced colours, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'memory-map.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

test('the map is never lower than 14rem, and nothing in it gives it its size', () => {
  expect(stylesheet).toMatch(/\.memory-map \{[^}]*flex: 1 0 14rem;/);
  expect(stylesheet).toMatch(/\.memory-map-canvas \{[^}]*position: absolute;/);
  expect(stylesheet).toMatch(/\.memory-map-name \{[^}]*position: absolute;/);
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
