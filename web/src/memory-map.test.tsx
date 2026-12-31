import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { drawMap } from './map-drawing.ts';
import { placeOf, toScreen } from './map-layout.ts';
import { createMemoriesApiFake, memoryRow } from './memories-api-fake.ts';
import type { MemoryRow } from './memories-types.ts';
import { MemoryMap } from './memory-map.tsx';
import { createMemoryPins } from './memory-pin.tsx';

vi.mock('./map-drawing.ts', () => ({ drawMap: vi.fn() }));
const drawn = vi.mocked(drawMap);

const TEA = memoryRow('1', { topics: ['Tea', 'Books'], strength: 0.7 });
const BOOKS = memoryRow('2', { topics: ['Books'], strength: 0.2 });
const BARE = memoryRow('3');
const VIEW = { width: 300, height: 400, zoom: 1, middle: { x: 0, y: 0 } };
const LETTER = 7; // the width of each letter in this canvas

let room: { width: number; height: number };
let tellOfSize: () => void;
let isForced: boolean;
let forcedColours: EventTarget;
let rem: number;
let pins: ReturnType<typeof createMemoryPins>;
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
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    setTransform,
    measureText: (text: string) => ({ width: text.length * LETTER }),
  } as unknown as null);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function map(memories: MemoryRow[]) {
  return <MemoryMap memories={memories} pins={pins} />;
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
  const names = screen.getAllByRole('button');
  expect(names.map((name) => name.ariaLabel ?? name.getAttribute('aria-label'))).toEqual([
    'Books, 1 memory, linked with Tea',
    'No topic, 1 memory',
    'Tea, 1 memory, linked with Books',
  ]);
  const [books, noTopic] = names;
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
  expect(screen.getByRole('button').textContent).toBe('<img src=x>');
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
    expect(screen.getAllByRole('button')).toHaveLength(1);
    resize(700, 300);
    expect(drawn).toHaveBeenCalledTimes(4);
    expect(lastDrawing().view).toEqual({ ...VIEW, width: 700, height: 300 });
  });

  test('with the pins that were pressed since the read', async () => {
    const api = createMemoriesApiFake();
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
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    resize(300, 400);
    expect(drawn).toHaveBeenCalledOnce();
    resize(0, 400);
    expect(drawn).toHaveBeenCalledOnce();
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });
});

test('without a memory the rings and You are drawn, and nothing has a name', () => {
  render(map([]));
  expect(lastDrawing()).toMatchObject({ dots: [], names: [] });
  expect(screen.getByRole('group').getAttribute('aria-label')).toBeNull();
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
