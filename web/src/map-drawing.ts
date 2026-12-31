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
};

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

const LOOK_OF_WORD: Record<StrengthWord, { across: number; colour: keyof MapColours }> = {
  Pinned: { across: 14, colour: 'link' },
  Strong: { across: 14, colour: 'link' },
  Clear: { across: 10, colour: 'memoryClear' },
  Fading: { across: 8, colour: 'memoryFading' },
  Faint: { across: 6, colour: 'memoryFaint' },
};

const HOLE = 0.42;
const RIM = 1;
const GAP_AROUND_CHOSEN = 4;
const RING_OF_CHOSEN = 2;

// How far a link bends from the straight way towards You: 1 would lead it through the disc.
const BEND = 0.55;

/**
 * Draws the whole map anew. `dots` and `names` are placed for the same `view`. The context counts
 * in pixels of the view, so one with more device pixels is scaled before. `youFont` is a CSS font.
 */
export function drawMap(
  context: CanvasRenderingContext2D,
  {
    view,
    dots,
    names,
    chosenId,
    colours,
    youFont,
  }: {
    view: MapView;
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

  const growth = dotGrowth(view.zoom);
  for (const dot of dots.toSorted((one, other) => one.strength - other.strength)) {
    if (dot.id !== chosenId) drawDot(context, dot, growth, colours);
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

function radiusOf({ strength, isPinned }: MapDot, growth: number): number {
  return (LOOK_OF_WORD[strengthWord(strength, isPinned)].across / 2) * growth;
}

function drawDot(
  context: CanvasRenderingContext2D,
  dot: MapDot,
  growth: number,
  colours: MapColours,
): void {
  const radius = radiusOf(dot, growth);
  const { colour } = LOOK_OF_WORD[strengthWord(dot.strength, dot.isPinned)];
  // The rim lies around the dot. It covers the half pixel by which the disc is larger.
  fillDisc(context, dot, radius + RIM / 2, colours[colour]);
  context.strokeStyle = colours.page;
  context.lineWidth = RIM;
  context.stroke();
  if (dot.isPinned) fillDisc(context, dot, radius * HOLE, colours.page);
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

function fillDisc(
  context: CanvasRenderingContext2D,
  { x, y }: Point,
  radius: number,
  colour: string,
): void {
  context.beginPath();
  context.arc(x, y, radius, 0, 2 * Math.PI);
  context.fillStyle = colour;
  context.fill();
}
