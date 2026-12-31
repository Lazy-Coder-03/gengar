import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { drawMap, type MapColours, type MapDot } from './map-drawing.ts';
import { type MapView, placeOf, toScreen } from './map-layout.ts';
import type { ShownTopic } from './map-topics.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// The circle is 98 px across from its middle at 150, 200 and 147 px down.
const VIEW: MapView = { width: 300, height: 400, zoom: 1, middle: { x: 0, y: 0 } };

const COLOURS: MapColours = {
  page: 'page',
  selected: 'selected',
  line: 'line',
  sent: 'sent',
  text: 'text',
  link: 'link',
  memoryClear: 'memory-clear',
  memoryFading: 'memory-fading',
  memoryFaint: 'memory-faint',
};

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** A canvas that writes down each area it fills and each line it draws. */
class RecordedCanvas {
  drawn: string[] = [];
  fillStyle = '';
  strokeStyle = '';
  lineWidth = 1;
  globalAlpha = 1;
  font = '';
  textAlign = '';
  textBaseline = '';
  private shapes: string[] = [];

  clearRect(x: number, y: number, width: number, height: number) {
    this.drawn.push(`clear ${x},${y} ${width}x${height}`);
  }
  beginPath() {
    this.shapes = [];
  }
  arc(x: number, y: number, radius: number, start: number, end: number) {
    expect([start, end]).toEqual([0, 2 * Math.PI]);
    this.shapes.push(`disc ${round(x)},${round(y)} r${round(radius)}`);
  }
  ellipse(x: number, y: number, rx: number, ry: number, turn: number, start: number, end: number) {
    expect([turn, start, end]).toEqual([0, 0, 2 * Math.PI]);
    this.shapes.push(`ring ${round(x)},${round(y)} r${round(rx)},${round(ry)}`);
  }
  moveTo(x: number, y: number) {
    this.shapes.push(`from ${round(x)},${round(y)}`);
  }
  quadraticCurveTo(bendX: number, bendY: number, x: number, y: number) {
    this.shapes.push(`over ${round(bendX)},${round(bendY)} to ${round(x)},${round(y)}`);
  }
  scale() {}
  /** The picture of a dot, whose shapes then stand here. */
  drawImage({ drawn }: { drawn: string[] }, left: number, top: number) {
    for (const shape of drawn) {
      const [, x, y] = shape.match(/disc ([\d.]+),([\d.]+)/) ?? [];
      const place = `disc ${round(left + Number(x))},${round(top + Number(y))}`;
      this.drawn.push(shape.replace(/disc [\d.]+,[\d.]+/, place));
    }
  }
  fill() {
    const thin = this.globalAlpha === 1 ? '' : ` at ${this.globalAlpha}`;
    this.drawn.push(`fill ${this.shapes.join(' ')} ${this.fillStyle}${thin}`);
  }
  stroke() {
    // A line along an empty path draws nothing.
    if (this.shapes.length === 0) return;
    this.drawn.push(`line ${this.shapes.join(' ')} ${this.lineWidth}px ${this.strokeStyle}`);
  }
  fillText(text: string, x: number, y: number) {
    const place = `${this.textAlign} ${this.textBaseline}`;
    this.drawn.push(`text ${text} ${x},${y} ${place} ${this.font} ${this.fillStyle}`);
  }
}

/** How large the pictures of the dots are, each made once. */
let stamps: number[];

beforeEach(() => {
  stamps = [];
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      canvas = new RecordedCanvas();
      constructor(width: number, height: number) {
        expect(height).toBe(width);
        stamps.push(width);
      }
      getContext = () => this.canvas;
      transferToImageBitmap = () => this.canvas;
    },
  );
});

function drawing({
  dots = [],
  names = [],
  chosenId,
  view = VIEW,
  ratio = 1,
}: {
  dots?: MapDot[];
  names?: ShownTopic[];
  chosenId?: string;
  view?: MapView;
  ratio?: number;
} = {}): string[] {
  const canvas = new RecordedCanvas();
  const context = canvas as unknown as CanvasRenderingContext2D;
  // Each drawing makes its pictures anew, unless it has the colours of the one before.
  const colours = { ...COLOURS };
  drawMap(context, { view, ratio, dots, names, chosenId, colours, youFont: '500 16px sans' });
  return canvas.drawn;
}

/** What is drawn after the rings and You. */
function drawnDots(dots: MapDot[], chosenId?: string, view = VIEW): string[] {
  return drawing({ dots, chosenId, view }).slice(drawing({ view }).length);
}

function dot(id: string, strength: number, x = 0, isPinned = false): MapDot {
  return { id, topic: 'tea', x, y: 0, strength, isPinned };
}

function name(key: string, x: number, y: number, linkedKeys: string[] = []): ShownTopic {
  return { key, name: key, x, y, width: 40, height: 20, memoryCount: 1, linkedKeys, label: key };
}

test('an empty map has three rings and You', () => {
  expect(drawing()).toEqual([
    'clear 0,0 300x400',
    'line ring 150,200 r44.79,67.18 1px selected',
    'line ring 150,200 r59.98,89.96 1px selected',
    'line ring 150,200 r75.17,112.75 1px selected',
    'fill disc 150,200 r20 sent',
    'text You 150,200 center middle 500 16px sans text',
  ]);
});

test('each ring stands where a memory of its strength stands', () => {
  const rings = drawing()
    .filter((line) => line.startsWith('line ring'))
    .map((line) => Number(line.match(/r([\d.]+),/)?.[1]) / 98);
  for (const [index, strength] of [0.65, 0.4, 0.15].entries()) {
    // The id moves a dot by at most 0.04 to each side.
    const { distance } = placeOf({ placeId: '0', strength }, 0, 1);
    expect(rings[index]).toBeCloseTo(distance + 0.04, 3);
  }
});

test('a zoomed and moved map moves the rings and You, which keeps its size', () => {
  const view = { ...VIEW, zoom: 2, middle: { x: 0.5, y: -0.5 } };
  expect(drawing({ view }).slice(1, 6)).toEqual([
    'line ring 52,347 r89.57,134.36 1px selected',
    'line ring 52,347 r119.95,179.93 1px selected',
    'line ring 52,347 r150.33,225.5 1px selected',
    'fill disc 52,347 r20 sent',
    'text You 52,347 center middle 500 16px sans text',
  ]);
});

test('linked topics have one line, bent towards the middle, under You', () => {
  const names = [
    name('tea', 250, 200, ['books', 'goa']),
    name('books', 150, 300, ['tea']),
    name('goa', 50, 200, ['tea']),
  ];
  const drawn = drawing({ names });
  // The middle between the first two is 200, 250, and 55 % of the way to 150, 200 is 172.5, 222.5.
  expect(drawn[4]).toBe(
    'line from 250,200 over 172.5,222.5 to 150,300 from 250,200 over 150,200 to 50,200 1px line',
  );
  expect(drawn[5]).toBe('fill disc 150,200 r20 sent');
  expect(drawn).toHaveLength(7);
});

test('a dot has the size and colour of its word and a rim of 1 px around it', () => {
  // The rim is drawn on the edge of the disc, so half a pixel of it lies inside.
  expect(drawnDots([dot('1', 0.65)])).toEqual([
    'fill disc 0,0 r7.5 link',
    'line disc 0,0 r7.5 1px page',
  ]);
  const fills = [0.64, 0.4, 0.39, 0.15, 0.14, 0].map(
    (strength) => drawnDots([dot('1', strength)])[0],
  );
  expect(fills).toEqual([
    'fill disc 0,0 r5.5 memory-clear',
    'fill disc 0,0 r5.5 memory-clear',
    'fill disc 0,0 r4.5 memory-fading',
    'fill disc 0,0 r4.5 memory-fading',
    'fill disc 0,0 r3.5 memory-faint',
    'fill disc 0,0 r3.5 memory-faint',
  ]);
});

test('a pinned dot has a hole of 0.42 of its radius', () => {
  expect(drawnDots([dot('1', 1, 0, true)])).toEqual([
    'fill disc 0,0 r7.5 link',
    'line disc 0,0 r7.5 1px page',
    'fill disc 0,0 r2.94 page',
  ]);
});

test('a dot on the way to another look has a size, a colour and a hole between the two', () => {
  const at = (step: number, hole: number) =>
    drawnDots([{ ...dot('1', 1, 0, true), look: { step, hole } }]);
  expect(at(2.25, 0.5)).toEqual([
    // From 10 to 14 px across, and a quarter of the later colour over the earlier one.
    'fill disc 0,0 r6 memory-clear',
    'fill disc 0,0 r6 link at 0.25',
    'line disc 0,0 r6 1px page',
    'fill disc 0,0 r1.16 page',
  ]);
  expect(at(3, 1)).toEqual(drawnDots([dot('1', 1, 0, true)]));
  // Each has its own, also where only one of the two is on the way.
  stamps = [];
  expect(at(2.5, 0)).toHaveLength(3);
  expect(at(3, 0.5).at(-1)).toBe('fill disc 0,0 r1.47 page');
  expect(stamps).toEqual([]);
  // Nothing after it is drawn thin.
  const two = [{ ...dot('1', 0.1), look: { step: 0.5, hole: 0 } }, dot('2', 0.9)];
  expect(drawnDots(two).at(-2)).toBe('fill disc 0,0 r7.5 link');
});

test('dots that look the same are copies of one picture, at whole device pixels', () => {
  const dots = [dot('1', 0.7, 10.3), dot('2', 0.8, 20.6), dot('3', 0.1, 30), dot('4', 1, 40, true)];
  const fills = (ratio: number) =>
    drawing({ dots, ratio })
      .filter((line) => /^fill .*(link|faint|page)$/.test(line))
      .map((line) => line.split(' ')[2]);
  // The last one is a hole.
  expect(fills(1)).toEqual(['30,0', '10,0', '21,0', '40,0', '40,0']);
  // Of the faint one, the two strong ones and the pinned one, each with its rim.
  expect(stamps).toEqual([8, 16, 16]);
  stamps = [];
  expect(fills(2)).toEqual(['30,0', '10.5,0', '20.5,0', '40,0', '40,0']);
  expect(stamps).toEqual([16, 32, 32]);
});

test('the pictures serve the next drawings, in which a dot out of sight is not drawn', () => {
  const context = new RecordedCanvas();
  const draw = (zoom: number, x: number, ratio = 1) => {
    context.drawn = [];
    const [view, dots] = [{ ...VIEW, zoom }, [dot('1', 0.9, x)]];
    const rest = { names: [], chosenId: undefined, colours: COLOURS, youFont: '' };
    drawMap(context as unknown as CanvasRenderingContext2D, { view, ratio, dots, ...rest });
    return context.drawn.filter((line) => line.endsWith('link')).length;
  };
  expect([draw(1, 9), draw(1, 200), draw(1.51, 9), draw(1.52, 9), draw(1.6, 9)]).toEqual([
    1, 1, 1, 1, 1,
  ]);
  // For growths of 1, 1.5 and 1.6, and then for a sharper screen.
  expect(stamps).toHaveLength(3);
  draw(1, 9, 2);
  expect(stamps).toHaveLength(4);
  expect([-14, 314].map((x) => draw(16, x))).toEqual([1, 1]);
  expect([-14.1, 314.1].map((x) => draw(16, x))).toEqual([0, 0]);
});

test('the dots are drawn over You, the weakest first', () => {
  const dots = [dot('1', 0.9, 1), dot('2', 0.1, 2), dot('3', 0.5, 3), dot('4', 0.2, 4)];
  const fills = drawnDots(dots).filter((line) => line.startsWith('fill'));
  expect(fills).toEqual([
    'fill disc 2,0 r3.5 memory-faint',
    'fill disc 4,0 r4.5 memory-fading',
    'fill disc 3,0 r5.5 memory-clear',
    'fill disc 1,0 r7.5 link',
  ]);
  expect(dots.map(({ id }) => id)).toEqual(['1', '2', '3', '4']);
});

test('the chosen dot is drawn last, with a gap of 4 px and a ring of 2 px', () => {
  expect(drawnDots([dot('1', 0.1, 1), dot('2', 0.9, 2)], '1')).toEqual([
    'fill disc 2,0 r7.5 link',
    'line disc 2,0 r7.5 1px page',
    // From 3 to 7 px the gap, and from 7 to 9 px the ring.
    'fill disc 1,0 r8 page',
    'line disc 1,0 r8 2px text',
    'fill disc 1,0 r3.5 memory-faint',
    'line disc 1,0 r3.5 1px page',
  ]);
});

test('a chosen pinned dot keeps its hole', () => {
  expect(drawnDots([dot('1', 1, 0, true)], '1')).toEqual([
    'fill disc 0,0 r12 page',
    'line disc 0,0 r12 2px text',
    'fill disc 0,0 r7.5 link',
    'line disc 0,0 r7.5 1px page',
    'fill disc 0,0 r2.94 page',
  ]);
});

test('a dot grows with the zoom, at most by 1.6, and its rim and gap do not', () => {
  const at = (zoom: number) => drawnDots([dot('1', 1, 0, true)], '1', { ...VIEW, zoom });
  expect(at(1.5)).toEqual([
    'fill disc 0,0 r15.5 page',
    'line disc 0,0 r15.5 2px text',
    'fill disc 0,0 r11 link',
    'line disc 0,0 r11 1px page',
    'fill disc 0,0 r4.41 page',
  ]);
  expect(at(1.6)[2]).toBe('fill disc 0,0 r11.7 link');
  expect(at(16)).toEqual(at(1.6));
});

test('a map without room is only cleared', () => {
  const view = { ...VIEW, width: 104 };
  expect(drawing({ view, dots: [dot('1', 1)] })).toEqual(['clear 0,0 104x400']);
  expect(drawing({ view: { ...VIEW, width: 0, height: 0 } })).toEqual(['clear 0,0 0x0']);
});

/** The most memories a map has, at places that differ from each other. */
function manyDots(): MapDot[] {
  return Array.from({ length: 2000 }, (_, index) => {
    const strength = ((index * 37) % 1000) / 1000;
    const place = placeOf({ placeId: String(index), strength }, (index % 30) * 12, 60);
    return { id: String(index), topic: 'tea', ...toScreen(place, VIEW), strength, isPinned: false };
  });
}

test('the same input gives the same calls', () => {
  const input = {
    dots: manyDots(),
    names: [name('tea', 250, 200, ['books']), name('books', 150, 300, ['tea'])],
    chosenId: '7',
  };
  const first = drawing(input);
  const refuse = () => {
    throw new Error('The drawing read the clock, Math.random or the document');
  };
  vi.spyOn(Math, 'random').mockImplementation(refuse);
  vi.spyOn(performance, 'now').mockImplementation(refuse);
  vi.stubGlobal('Date', Object.assign(refuse, { now: refuse }));
  vi.stubGlobal('document', undefined);
  const second = drawing(input);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  expect(second).toEqual(first);
  expect(first.length).toBeGreaterThan(4000);
});
