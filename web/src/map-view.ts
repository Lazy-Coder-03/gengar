// How the view of the map moves and zooms. The same movement of the same view always gives the same
// view, so nothing here reads the clock or the page. Points and ways are in pixels of the view.
import { type MapView, type Point, toScreen } from './map-layout.ts';
import { RING_REACH } from './map-topics.ts';

/** What stays of a view when the map gets another size. */
export type ViewPlace = Pick<MapView, 'zoom' | 'middle'>;

export const WHOLE_MAP: ViewPlace = { zoom: 1, middle: { x: 0, y: 0 } };
export const MOST_ZOOM = 16;

const MOST_GROWTH = 1.6;

const INSIDE = 44;

// Zooming out comes back to You from here on, so that no leap is left at the whole map.
const TURN_BACK_ZOOM = 1.5;

// Less than this comes from rounding, and nobody sees it.
const LEAST_CHANGE = 1e-6;

/** How many pixels of the map something lies over, or the page has scrolled away. */
export type Covered = { head: number; foot: number };
export const NOT_COVERED: Covered = { head: 0, foot: 0 };

/** By how much a dot is larger than on the whole map. */
export function dotGrowth(zoom: number): number {
  return Math.min(zoom, MOST_GROWTH);
}

export function isWholeMap({ zoom, middle }: ViewPlace): boolean {
  return zoom === WHOLE_MAP.zoom && Math.hypot(middle.x, middle.y) < LEAST_CHANGE;
}

/**
 * What lies at `point` stays there, unless the middle of the view would leave the circle. Close to the
 * whole map, zooming out also keeps that middle within a circle around You that gets smaller, and
 * brings one from beyond it nearer. Within it nothing is pulled, so that fingers that tremble at one
 * place move nothing.
 */
export function zoomedAround(view: MapView, point: Point, factor: number): MapView {
  const zoom = withinLimits(view.zoom * factor);
  if (zoom === view.zoom) return view;
  if (zoom === WHOLE_MAP.zoom) return { ...view, ...WHOLE_MAP };
  const fromMiddle = { x: point.x - view.width / 2, y: point.y - view.height / 2 };
  const before = onCircle(view, fromMiddle);
  const after = onCircle({ ...view, zoom }, fromMiddle);
  const { x, y } = view.middle;
  const middle = insideCircle({ x: x + before.x - after.x, y: y + before.y - after.y });
  if (zoom > view.zoom) return { ...view, zoom, middle };
  const [reach, reachBefore] = [reachFromYou(zoom), reachFromYou(view.zoom)];
  const distance = Math.hypot(middle.x, middle.y);
  if (distance <= reach) return { ...view, zoom, middle };
  const share = Math.max(reach / distance, reach / reachBefore);
  return { ...view, zoom, middle: { x: middle.x * share, y: middle.y * share } };
}

/** How far from You the middle of the view stays when the map is zoomed out to `zoom`. */
function reachFromYou(zoom: number): number {
  return Math.min(1, (zoom - WHOLE_MAP.zoom) / (TURN_BACK_ZOOM - WHOLE_MAP.zoom));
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

/** The view in which the dot at `point` is well inside, or the same one where its ring is whole. */
export function broughtIntoView(view: MapView, point: Point, covered = NOT_COVERED): MapView {
  if (isRingInView(view, point, covered)) return view;
  const across = wayInside(point.x, 0, view.width);
  const down = wayInside(point.y, covered.head, view.height - covered.foot);
  return movedBy(view, across, down);
}

export function isRingInView(view: MapView, { x, y }: Point, covered = NOT_COVERED): boolean {
  const { head, foot } = covered;
  const nearestEdge = Math.min(x, y - head, view.width - x, view.height - foot - y);
  return nearestEdge >= RING_REACH;
}

/** To the middle where there is less room than for both margins. */
function wayInside(at: number, start: number, end: number): number {
  const margin = Math.min(INSIDE, (end - start) / 2);
  return Math.min(Math.max(at, start + margin), end - margin) - at;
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
