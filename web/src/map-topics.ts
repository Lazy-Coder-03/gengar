// Which topics are linked, and which of their names stand on the map. The same memories in the same
// view always give the same names, so nothing here reads the clock, a random number or the page.
import { type MapTopic, type MapView, type Point, topicOf, toScreen } from './map-layout.ts';
import type { MemoryRow } from './memories-types.ts';
import { withCodes } from './shown-characters.ts';

/** How far the ring around a chosen dot reaches at most, in pixels from its centre. */
export const RING_REACH = 18;

/** The disc with You in the middle of the map, in pixels at every zoom. */
export const YOU_RADIUS = 20;

/** For each topic that is linked, the topics it is linked with, all as `topicOf` gives them. */
export type TopicLinks = Map<string, Set<string>>;

export type Size = { width: number; height: number };

/** The middle of a box and its size, in pixels of the view. */
export type Box = Point & Size;

/** The name of a topic on the map. */
export type ShownTopic = Box & {
  /** As `topicOf` gives it. */
  key: string;
  /** As the memory has it, to be drawn through `MemoryText`. */
  name: string;
  memoryCount: number;
  /** The keys of the shown topics it is linked with. */
  linkedKeys: string[];
  /** What a screen reader calls it. */
  label: string;
};

// The focus ring of a button reaches this far out of it, and the map cuts what passes its edge.
const FREE_AT_EDGE = 4;

const byName = new Intl.Collator('en').compare;
const listOfNames = new Intl.ListFormat('en-GB');

/**
 * Two topics are linked when one memory has both, or when a memory of one is linked with a memory
 * of the other. There a memory counts for its first topic, where its dot stands.
 */
export function topicLinks(memories: Pick<MemoryRow, 'id' | 'topics' | 'linkedIds'>[]): TopicLinks {
  const links: TopicLinks = new Map();
  const topicOfId = new Map(memories.map((memory) => [memory.id, topicOf(memory)]));
  for (const memory of memories) {
    const own = memory.topics.map((topic) => topicOf({ topics: [topic] }));
    for (const [index, one] of own.entries()) {
      for (const other of own.slice(index + 1)) link(one, other, links);
    }
    for (const id of memory.linkedIds) {
      const other = topicOfId.get(id);
      if (other !== undefined) link(topicOf(memory), other, links);
    }
  }
  return links;
}

function link(one: string, other: string, links: TopicLinks): void {
  if (one === other) return;
  links.set(one, (links.get(one) ?? new Set()).add(other));
  links.set(other, (links.get(other) ?? new Set()).add(one));
}

/**
 * The names on the map, those with most memories first. `topics` comes from `topicDirections`.
 * `sizeOf` gives the box of a name as the page draws it, and `rem` the pixels of one rem. A name that
 * covers the ring around `chosen` is left out, and its place stays empty, so that no other name moves.
 * The one at `focusedKey` always stands there, since the focus would go with it. Where it has no room,
 * it stands at the edge if `staysAtEdge`.
 */
export function shownTopics({
  topics,
  links,
  view,
  rem,
  sizeOf,
  chosen,
  focusedKey,
  staysAtEdge = false,
}: {
  topics: Map<string, MapTopic>;
  links: TopicLinks;
  view: MapView;
  rem: number;
  sizeOf: (drawnName: string) => Size;
  chosen?: Point;
  focusedKey?: string;
  staysAtEdge?: boolean;
}): ShownTopic[] {
  const most = view.width < 48 * rem ? 12 : 24;
  const edgeKey = staysAtEdge ? focusedKey : undefined;
  const placed = placedNames(topics, view, most, sizeOf, edgeKey).filter((name) => {
    return name.key === focusedKey || !chosen || distanceToBox(chosen, name) >= RING_REACH;
  });
  return placed.map((topic) => {
    const linkedKeys = links.get(topic.key);
    const linked = placed.filter(({ key }) => linkedKeys?.has(key));
    return {
      ...topic,
      linkedKeys: linked.map(({ key }) => key),
      label: labelOf(topic, linked),
    };
  });
}

type PlacedName = Omit<ShownTopic, 'linkedKeys' | 'label'>;

/** Each name at the end of its direction, without those that have no room there, but for `edgeKey`. */
function placedNames(
  topics: Map<string, MapTopic>,
  view: MapView,
  most: number,
  sizeOf: (drawnName: string) => Size,
  edgeKey?: string,
): PlacedName[] {
  const you = toScreen({ angle: 0, distance: 0 }, view);
  const placed: PlacedName[] = [];
  const inOrder = [...topics].sort(byCountThenName);
  // First, so that no other name takes its place.
  const edgeFirst = inOrder.toSorted(([one], [other]) => {
    return Number(other === edgeKey) - Number(one === edgeKey);
  });
  for (const [key, { name, direction, memoryCount }] of edgeFirst) {
    if (placed.length === most) break;
    const size = sizeOf(withCodes(name));
    const rim = toScreen({ angle: direction, distance: 1 }, view);
    const middle =
      lastPlaceInView(you, rim, size, view) ??
      (key === edgeKey ? nearestPlaceInView(rim, size, view) : undefined);
    if (middle === undefined) continue;
    const box = { ...middle, ...size };
    if (key !== edgeKey && distanceToBox(you, box) <= YOU_RADIUS) continue;
    if (placed.some((other) => doTouch(box, other))) continue;
    placed.push({ key, name, memoryCount, ...box });
  }
  // The keyboard goes through them in this order, which the focus must not change.
  const orderOf = new Map(inOrder.map(([key], index) => [key, index]));
  return placed.sort((one, other) => (orderOf.get(one.key) ?? 0) - (orderOf.get(other.key) ?? 0));
}

function byCountThenName([, one]: [string, MapTopic], [, other]: [string, MapTopic]): number {
  return other.memoryCount - one.memoryCount || byName(one.name, other.name);
}

function labelOf({ name, memoryCount }: PlacedName, linked: PlacedName[]): string {
  const count = `${memoryCount} ${memoryCount === 1 ? 'memory' : 'memories'}`;
  const label = `${withCodes(name)}, ${count}`;
  if (linked.length === 0) return label;
  return `${label}, linked with ${listOfNames.format(linked.map((other) => withCodes(other.name)))}`;
}

/** The last point on the way from You to the rim at which a box of this size is whole in the view. */
function lastPlaceInView(you: Point, rim: Point, size: Size, view: MapView): Point | undefined {
  const across = partInside(you.x, rim.x, size.width / 2 + FREE_AT_EDGE, view.width);
  const down = partInside(you.y, rim.y, size.height / 2 + FREE_AT_EDGE, view.height);
  if (across === undefined || down === undefined) return undefined;
  const end = Math.min(across.end, down.end);
  if (end < Math.max(across.start, down.start)) return undefined;
  return { x: you.x + (rim.x - you.x) * end, y: you.y + (rim.y - you.y) * end };
}

/** Also where the way from You to `point` does not come through the view. */
function nearestPlaceInView(point: Point, size: Size, view: MapView): Point {
  const inside = (at: number, half: number, length: number) =>
    Math.min(Math.max(at, half + FREE_AT_EDGE), length - half - FREE_AT_EDGE);
  return {
    x: inside(point.x, size.width / 2, view.width),
    y: inside(point.y, size.height / 2, view.height),
  };
}

/**
 * The part of a way, from 0 to 1, that keeps `margin` from both ends of a line of that length. It
 * starts after its end when the way passes the line by.
 */
function partInside(
  from: number,
  to: number,
  margin: number,
  length: number,
): { start: number; end: number } | undefined {
  const [low, high] = [margin, length - margin];
  if (low > high) return undefined;
  if (from === to) return from >= low && from <= high ? { start: 0, end: 1 } : undefined;
  const atLow = (low - from) / (to - from);
  const atHigh = (high - from) / (to - from);
  const start = Math.max(0, Math.min(atLow, atHigh));
  const end = Math.min(1, Math.max(atLow, atHigh));
  return { start, end };
}

/** 0 for a point in the box. */
export function distanceToBox(point: Point, box: Box): number {
  const across = Math.max(0, Math.abs(point.x - box.x) - box.width / 2);
  const down = Math.max(0, Math.abs(point.y - box.y) - box.height / 2);
  return Math.hypot(across, down);
}

function doTouch(one: Box, other: Box): boolean {
  return (
    Math.abs(one.x - other.x) <= (one.width + other.width) / 2 &&
    Math.abs(one.y - other.y) <= (one.height + other.height) / 2
  );
}
