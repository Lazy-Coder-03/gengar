// Draws the map on a canvas. The same dots in the same view always give the same picture, so
// nothing here reads the clock, a random number or the page.
import { type MapView, type Point, toScreen } from './map-layout.ts';
import { type ShownTopic, YOU_RADIUS } from './map-topics.ts';
import { dotGrowth } from './map-view.ts';
import { type StrengthWord, strengthWord } from './strength-words.ts';

/** A memory on the map. `x` and `y` are where `toScreen` puts it, in pixels of the view. */
export type MapDot = Point & {
  /** The place id of its row as it was read, by which it is chosen. */
  id: string;
  /** As `topicOf` gives it. */
  topic: string;
  strength: number;
  isPinned: boolean;
  /** On the way to another look. Else it looks as its strength and its pin have it. */
  look?: DotLook;
};

/** The step in `LOOKS`, between two of them on the way, and how far the hole is open, from 0 to 1. */
export type DotLook = { step: number; hole: number };

/** The colour tokens of the same names. */
export type MapColours = {
  page: string;
  selected: string;
  line: string;
  sent: string;
  text: string;
  link: string;
  memoryClear: string;
  memoryFading: string;
  memoryFaint: string;
};

const RING_STRENGTHS = [0.65, 0.4, 0.15];

const LOOKS: { across: number; colour: keyof MapColours }[] = [
  { across: 6, colour: 'memoryFaint' },
  { across: 8, colour: 'memoryFading' },
  { across: 10, colour: 'memoryClear' },
  { across: 14, colour: 'link' },
];
const STEP_OF_WORD: Record<StrengthWord, number> = {
  Pinned: 3,
  Strong: 3,
  Clear: 2,
  Fading: 1,
  Faint: 0,
};

const GROWTH_STEP = 0.05;
const HOLE = 0.42;
const RIM = 1;
const DOT_REACH = 14; // of the largest dot with its rim, zoomed in
const GAP_AROUND_CHOSEN = 4;
const RING_OF_CHOSEN = 2;

// How far a link bends from the straight way towards You: 1 would lead it through the disc.
const BEND = 0.55;

/**
 * Draws the whole map anew. `dots` and `names` are placed for the same `view`. The context counts
 * in pixels of the view, so one with more device pixels is scaled before, by `ratio`. `youFont` is a
 * CSS font.
 */
export function drawMap(
  context: CanvasRenderingContext2D,
  {
    view,
    ratio,
    dots,
    names,
    chosenId,
    colours,
    youFont,
  }: {
    view: MapView;
    ratio: number;
    dots: MapDot[];
    names: ShownTopic[];
    chosenId: string | undefined;
    colours: MapColours;
    youFont: string;
  },
): void {
  context.clearRect(0, 0, view.width, view.height);
  const you = toScreen({ angle: 0, distance: 0 }, view);
  const radiusAcross = toScreen({ angle: 0, distance: 1 }, view).x - you.x;
  const radiusDown = toScreen({ angle: 90, distance: 1 }, view).y - you.y;
  // A page that is not laid out yet has no width, and a canvas refuses a ring below 0.
  if (radiusAcross <= 0 || radiusDown <= 0) return;

  drawRings(context, you, radiusAcross, radiusDown, colours);
  drawLinks(context, names, you, colours);
  drawYou(context, you, colours, youFont);

  // In steps that nobody sees, so that the pictures of the dots serve for many a zoom.
  const growth = Math.round(dotGrowth(view.zoom) / GROWTH_STEP) * GROWTH_STEP;
  for (const dot of dots.toSorted((one, other) => one.strength - other.strength)) {
    if (dot.id === chosenId || isOutOfSight(dot, view)) continue;
    const { step, hole } = dot.look ?? lookOf(dot);
    if (step % 1 > 0 || hole % 1 > 0) {
      drawDot(context, dot, growth, colours);
      continue;
    }
    drawStamp(context, dot, stampOf(dot, growth, colours, ratio), ratio);
  }
  const chosen = dots.find(({ id }) => id === chosenId);
  if (chosen === undefined) return;
  drawRingOfChosen(context, chosen, growth, colours);
  drawDot(context, chosen, growth, colours);
}

function drawRings(
  context: CanvasRenderingContext2D,
  you: Point,
  radiusAcross: number,
  radiusDown: number,
  colours: MapColours,
): void {
  context.strokeStyle = colours.selected;
  context.lineWidth = 1;
  for (const strength of RING_STRENGTHS) {
    // Where `placeOf` puts this strength before the id moves it a little.
    const distance = 0.24 + (1 - strength) * 0.62;
    context.beginPath();
    context.ellipse(
      you.x,
      you.y,
      radiusAcross * distance,
      radiusDown * distance,
      0,
      0,
      2 * Math.PI,
    );
    context.stroke();
  }
}

function drawLinks(
  context: CanvasRenderingContext2D,
  names: ShownTopic[],
  you: Point,
  colours: MapColours,
): void {
  context.beginPath();
  for (const [index, one] of names.entries()) {
    // Both ends know of a link. The first of them draws it.
    const later = names.slice(index + 1);
    for (const other of later.filter(({ key }) => one.linkedKeys.includes(key))) {
      const between = { x: (one.x + other.x) / 2, y: (one.y + other.y) / 2 };
      const bendX = between.x + (you.x - between.x) * BEND;
      const bendY = between.y + (you.y - between.y) * BEND;
      context.moveTo(one.x, one.y);
      context.quadraticCurveTo(bendX, bendY, other.x, other.y);
    }
  }
  context.strokeStyle = colours.line;
  context.lineWidth = 1;
  context.stroke();
}

function drawYou(
  context: CanvasRenderingContext2D,
  you: Point,
  colours: MapColours,
  youFont: string,
): void {
  fillDisc(context, you, YOU_RADIUS, colours.sent);
  context.fillStyle = colours.text;
  context.font = youFont;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText('You', you.x, you.y);
}

/** On a zoomed map most of them are. */
function isOutOfSight({ x, y }: Point, { width, height }: MapView): boolean {
  return x < -DOT_REACH || y < -DOT_REACH || x > width + DOT_REACH || y > height + DOT_REACH;
}

type DotContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** At rest, with the look of its word. */
export function lookOf({ strength, isPinned }: Pick<MapDot, 'strength' | 'isPinned'>): DotLook {
  return { step: STEP_OF_WORD[strengthWord(strength, isPinned)], hole: isPinned ? 1 : 0 };
}

/** The looks before and after a step, which are one where it is whole, and how far it is between them. */
function looksAround(step: number) {
  const before = LOOKS[Math.floor(step)];
  const after = LOOKS[Math.ceil(step)];
  if (!before || !after) throw new Error(`No dot looks like step ${step}`);
  return { before, after, share: step % 1 };
}

function radiusOf(dot: MapDot, growth: number): number {
  const { before, after, share } = looksAround((dot.look ?? lookOf(dot)).step);
  return ((before.across + (after.across - before.across) * share) / 2) * growth;
}

function drawDot(context: DotContext, dot: MapDot, growth: number, colours: MapColours): void {
  const radius = radiusOf(dot, growth);
  const { step, hole } = dot.look ?? lookOf(dot);
  const { before, after, share } = looksAround(step);
  // The rim lies around the dot. It covers the half pixel by which the disc is larger.
  fillDisc(context, dot, radius + RIM / 2, colours[before.colour]);
  if (share > 0) {
    // The later colour over the earlier one, as thick as the way that is gone.
    context.globalAlpha = share;
    fillDisc(context, dot, radius + RIM / 2, colours[after.colour]);
    context.globalAlpha = 1;
  }
  context.strokeStyle = colours.page;
  context.lineWidth = RIM;
  context.stroke();
  if (hole > 0) fillDisc(context, dot, radius * HOLE * hole, colours.page);
}

type Stamp = { picture: ImageBitmap; across: number }; // in device pixels

/** By look, growth and ratio. They go with the colours, which each visit of the map reads anew. */
const keptStamps = new WeakMap<MapColours, Map<string, Stamp>>();

/**
 * The picture of a dot, from which all that look the same are copied. A canvas without a graphics card
 * takes four times as long to draw the circles of each one.
 */
function stampOf(dot: MapDot, growth: number, colours: MapColours, ratio: number): Stamp {
  const { step, hole } = dot.look ?? lookOf(dot);
  const look = `${step} ${hole} ${growth} ${ratio}`;
  const stamps = keptStamps.get(colours) ?? new Map<string, Stamp>();
  keptStamps.set(colours, stamps);
  const stamp = stamps.get(look) ?? newStamp(dot, growth, colours, ratio);
  stamps.set(look, stamp);
  return stamp;
}

function newStamp(dot: MapDot, growth: number, colours: MapColours, ratio: number): Stamp {
  const reach = Math.ceil((radiusOf(dot, growth) + RIM) * ratio);
  const canvas = new OffscreenCanvas(2 * reach, 2 * reach);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('The browser gives no canvas for the dots of the map');
  context.scale(ratio, ratio);
  drawDot(context, { ...dot, x: reach / ratio, y: reach / ratio }, growth, colours);
  return { picture: canvas.transferToImageBitmap(), across: 2 * reach };
}

/** At whole device pixels, where the browser copies it and blends nothing. */
function drawStamp(
  context: CanvasRenderingContext2D,
  { x, y }: Point,
  { picture, across }: Stamp,
  ratio: number,
): void {
  const left = Math.round(x * ratio - across / 2) / ratio;
  const top = Math.round(y * ratio - across / 2) / ratio;
  context.drawImage(picture, left, top, across / ratio, across / ratio);
}

/** The disc under the ring keeps the gap free of the dots around. */
function drawRingOfChosen(
  context: CanvasRenderingContext2D,
  dot: MapDot,
  growth: number,
  colours: MapColours,
): void {
  const radius = radiusOf(dot, growth) + GAP_AROUND_CHOSEN + RING_OF_CHOSEN / 2;
  fillDisc(context, dot, radius, colours.page);
  context.strokeStyle = colours.text;
  context.lineWidth = RING_OF_CHOSEN;
  context.stroke();
}

function fillDisc(context: DotContext, { x, y }: Point, radius: number, colour: string): void {
  context.beginPath();
  context.arc(x, y, radius, 0, 2 * Math.PI);
  context.fillStyle = colour;
  context.fill();
}
