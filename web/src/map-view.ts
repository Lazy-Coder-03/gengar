// How the view of the map moves and zooms. The same movement of the same view always gives the same
// view, so nothing here reads the clock or the page. Points and ways are in pixels of the view.
import { type MapView, type Point, toScreen } from './map-layout.ts';

/** What stays of a view when the map gets another size. */
export type ViewPlace = Pick<MapView, 'zoom' | 'middle'>;

export const WHOLE_MAP: ViewPlace = { zoom: 1, middle: { x: 0, y: 0 } };
export const MOST_ZOOM = 16;

const MOST_GROWTH = 1.6;

// As far as the ring around the largest dot reaches from its centre.
const RING_REACH = 18;
const INSIDE = 44;

// Less than this comes from rounding, and nobody sees it.
const LEAST_CHANGE = 1e-6;

/** By how much a dot is larger than on the whole map. */
export function dotGrowth(zoom: number): number {
  return Math.min(zoom, MOST_GROWTH);
}

export function isWholeMap({ zoom, middle }: ViewPlace): boolean {
  return zoom === WHOLE_MAP.zoom && Math.hypot(middle.x, middle.y) < LEAST_CHANGE;
}

/** What lies at `point` stays there, unless the middle of the view would leave the circle. */
export function zoomedAround(view: MapView, point: Point, factor: number): MapView {
  const zoom = withinLimits(view.zoom * factor);
  if (zoom === view.zoom) return view;
  if (zoom === WHOLE_MAP.zoom) return { ...view, ...WHOLE_MAP };
  const fromMiddle = { x: point.x - view.width / 2, y: point.y - view.height / 2 };
  const before = onCircle(view, fromMiddle);
  const after = onCircle({ ...view, zoom }, fromMiddle);
  const { x, y } = view.middle;
  return {
    ...view,
    zoom,
    middle: insideCircle({ x: x + before.x - after.x, y: y + before.y - after.y }),
  };
}

function withinLimits(zoom: number): number {
  if (zoom < WHOLE_MAP.zoom + LEAST_CHANGE) return WHOLE_MAP.zoom;
  return zoom > MOST_ZOOM - LEAST_CHANGE ? MOST_ZOOM : zoom;
}

/** What is drawn goes that far across and down, until the middle of the view is at the rim. */
export function movedBy(view: MapView, across: number, down: number): MapView {
  const way = onCircle(view, { x: across, y: down });
  const middle = insideCircle({ x: view.middle.x - way.x, y: view.middle.y - way.y });
  // At the rim a finger can go on outwards.
  const change = Math.hypot(middle.x - view.middle.x, middle.y - view.middle.y);
  return change < LEAST_CHANGE ? view : { ...view, middle };
}

/** After the fingers have gone from `before` to `now`. From the third on they count for nothing. */
export function followedBy(view: MapView, before: Point[], now: Point[]): MapView {
  const [from, to] = [middleOf(before), middleOf(now)];
  const factor = distanceBetween(now) / distanceBetween(before);
  const zoomed = zoomedAround(view, from, factor);
  // Two that go on together would lead away from the whole map again.
  if (now.length > 1 && zoomed.zoom === WHOLE_MAP.zoom) return zoomed;
  return movedBy(zoomed, to.x - from.x, to.y - from.y);
}

/**
 * The view in which the dot at `point` is well inside, or the same one where its ring is whole.
 * `covered` is how much of the foot of the map something lies over.
 */
export function broughtIntoView(view: MapView, point: Point, covered = 0): MapView {
  if (isRingInView(view, point, covered)) return view;
  const across = wayInside(point.x, view.width);
  const down = wayInside(point.y, view.height - covered);
  return movedBy(view, across, down);
}

export function isRingInView({ width, height }: MapView, { x, y }: Point, covered = 0): boolean {
  const nearestEdge = Math.min(x, y, width - x, height - covered - y);
  return nearestEdge >= RING_REACH;
}

function wayInside(at: number, length: number): number {
  return Math.min(Math.max(at, INSIDE), length - INSIDE) - at;
}

/** A way on the screen as a way in the circle, whose rim is 1 from its middle. */
function onCircle(view: MapView, way: Point): Point {
  const you = toScreen({ angle: 0, distance: 0 }, view);
  const radiusAcross = toScreen({ angle: 0, distance: 1 }, view).x - you.x;
  const radiusDown = toScreen({ angle: 90, distance: 1 }, view).y - you.y;
  return { x: way.x / radiusAcross, y: way.y / radiusDown };
}

function insideCircle(middle: Point): Point {
  const distance = Math.hypot(middle.x, middle.y);
  if (distance <= 1) return middle;
  return { x: middle.x / distance, y: middle.y / distance };
}

function middleOf([one, other = one]: Point[]): Point {
  if (!one || !other) throw new Error('No finger is on the map');
  return { x: (one.x + other.x) / 2, y: (one.y + other.y) / 2 };
}

/** At least 1, so that a distance can be divided by it. */
function distanceBetween([one, other = one]: Point[]): number {
  if (!one || !other) return 1;
  return Math.max(1, Math.hypot(one.x - other.x, one.y - other.y));
}
