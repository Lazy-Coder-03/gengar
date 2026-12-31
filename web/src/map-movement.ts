// How the dots of the map glide when their strength or their pin has changed: along their own
// direction, for only the distance from You follows from the strength. Where a topic gets another
// direction, its dots are there at once, as its name is. Distances count in the circle and not on the
// screen, so that a glide goes along with a view that moves meanwhile. Nothing here reads the clock.
import { type DotLook, lookOf, type MapDot } from './map-drawing.ts';
import type { Place } from './map-layout.ts';

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
const TRANSITION_MILLISECONDS = 280; // with its curve as `--motion-transition` has it

/** A dot in the circle, whatever the view. */
export type PlacedDot = Omit<MapDot, 'x' | 'y'> & { place: Place };

type Standing = DotLook & { distance: number };

export type Glide = {
  from: Map<string, Standing>; // by the id, of the dots that glide alone
  to: PlacedDot[];
  milliseconds: number; // since it began
};

/** From the dots as they stand now. Without motion, and where nobody sees it, they are there at once. */
export function glideTo(now: PlacedDot[], to: PlacedDot[]): Glide {
  const from: Glide['from'] = new Map();
  if (isMotionReduced() || document.hidden) return { from, to, milliseconds: 0 };
  const targets = new Map(to.map((dot) => [dot.id, dot]));
  for (const dot of now) {
    const target = targets.get(dot.id);
    if (target && !isAt(dot, target)) from.set(dot.id, standingOf(dot));
  }
  return { from, to, milliseconds: 0 };
}

/** The glide so much later. Without motion it is over at once. */
export function glideLater(glide: Glide, passed: number): Glide {
  if (passed <= 0) return glide;
  const milliseconds = glide.milliseconds + passed;
  const isOver = milliseconds >= TRANSITION_MILLISECONDS || isMotionReduced();
  return { ...glide, milliseconds, from: isOver ? new Map() : glide.from };
}

/** Each dot where it stands and as it looks at that time of the glide. */
export function placesBetween({ from, to, milliseconds }: Glide): PlacedDot[] {
  if (from.size === 0) return to;
  const share = shareAfter(milliseconds / TRANSITION_MILLISECONDS);
  return to.map((dot) => {
    const start = from.get(dot.id);
    if (!start) return dot;
    const end = standingOf(dot);
    const between = (what: keyof Standing) => start[what] + (end[what] - start[what]) * share;
    return {
      ...dot,
      place: { ...dot.place, distance: between('distance') },
      look: { step: between('step'), hole: between('hole') },
    };
  });
}

function standingOf(dot: PlacedDot): Standing {
  return { distance: dot.place.distance, ...(dot.look ?? lookOf(dot)) };
}

/** The step need not be asked for: it follows from the strength and the pin, as these two do. */
function isAt(dot: PlacedDot, target: PlacedDot): boolean {
  const [now, then] = [standingOf(dot), standingOf(target)];
  return now.distance === then.distance && now.hole === then.hole;
}

/** The share of the way after a share of the time, by `cubic-bezier(0.2, 0, 0, 1)`. */
function shareAfter(time: number): number {
  if (time === 0) return 0;
  // The curve gives a time and a way for each of its points. Halving finds the point of this time.
  let [low, high] = [0, 1];
  for (let halving = 0; halving < 20; halving += 1) {
    const middle = (low + high) / 2;
    if (onCurve(middle, 0.2, 0) < time) low = middle;
    else high = middle;
  }
  return onCurve(low, 0, 1);
}

/** Along a cubic Bézier curve from 0 to 1 with these two points between. */
function onCurve(at: number, first: number, second: number): number {
  const left = 1 - at;
  return 3 * left * left * at * first + 3 * left * at * at * second + at ** 3;
}

function isMotionReduced(): boolean {
  return window.matchMedia(REDUCED_MOTION).matches;
}
