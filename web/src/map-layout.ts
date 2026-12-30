// Where each memory stands on the map. The same memories always give the same map, so nothing here
// reads the clock, a random number or the page.

/** What the map needs of a memory to place it. */
export type MapMemory = {
  /** The id of the oldest version, a whole number in digits. */
  placeId: string;
  topics: string[];
  /** From 0 to 1. */
  strength: number;
};

export type MapTopic = {
  /** As its oldest memory writes it. */
  name: string;
  /** In degrees, clockwise from the right. */
  direction: number;
  memoryCount: number;
};

/** A point of the circle: the angle in degrees, clockwise from the right, and 1 at the rim. */
export type Place = { angle: number; distance: number };

export type Point = { x: number; y: number };

export type MapView = {
  width: number;
  height: number;
  /** 1 shows the whole map. */
  zoom: number;
  /** What stands in the middle of the view: 0, 0 is the middle of the circle, 1 its rim. */
  middle: Point;
};

const NO_TOPIC = 'No topic';

const DIRECTIONS = 120;
const DEGREES_APART = 360 / DIRECTIONS;
// How far a topic keeps from the others, in directions: 24°, else 12°, 6° or 3°.
const GAPS = [8, 4, 2, 1];

/** The topic a memory stands at, as topics are compared: the key in `topicDirections`. */
export function topicOf(memory: Pick<MapMemory, 'topics'>): string {
  // The server compares topics in the same way.
  return nameOfTopic(memory).normalize('NFKC').toLowerCase();
}

function nameOfTopic({ topics }: Pick<MapMemory, 'topics'>): string {
  return topics[0] ?? NO_TOPIC;
}

/** The topics on the map by `topicOf`, those with the oldest memories first. */
export function topicDirections(
  memories: Pick<MapMemory, 'placeId' | 'topics'>[],
): Map<string, MapTopic> {
  const topics = new Map<string, MapTopic>();
  const taken = new Set<number>();
  // A new topic has the newest memory. It chooses last, and so it moves no other.
  for (const memory of memories.toSorted(byPlaceId)) {
    const compared = topicOf(memory);
    const known = topics.get(compared);
    if (known !== undefined) {
      known.memoryCount += 1;
      continue;
    }
    const chosen = freeDirection(hashOf(compared) % DIRECTIONS, taken);
    taken.add(chosen);
    const direction = chosen * DEGREES_APART;
    topics.set(compared, { name: nameOfTopic(memory), direction, memoryCount: 1 });
  }
  return topics;
}

function byPlaceId(a: { placeId: string }, b: { placeId: string }): number {
  // An id can be larger than the whole numbers that a double holds.
  const [first, second] = [BigInt(a.placeId), BigInt(b.placeId)];
  if (first === second) return 0;
  return first < second ? -1 : 1;
}

/** The free direction nearest to the wanted one. Of two as near, the one clockwise from it. */
function freeDirection(wanted: number, taken: Set<number>): number {
  if (taken.size === DIRECTIONS) return wanted;
  for (const gap of GAPS) {
    for (let away = 0; away <= DIRECTIONS / 2; away += 1) {
      const clockwise = (wanted + away) % DIRECTIONS;
      if (isFree(clockwise, gap, taken)) return clockwise;
      const anticlockwise = (wanted - away + DIRECTIONS) % DIRECTIONS;
      if (isFree(anticlockwise, gap, taken)) return anticlockwise;
    }
  }
  throw new Error('No direction is free, though not all are taken');
}

function isFree(direction: number, gap: number, taken: Set<number>): boolean {
  for (const other of taken) {
    const between = Math.abs(direction - other);
    if (Math.min(between, DIRECTIONS - between) < gap) return false;
  }
  return true;
}

/** FNV-1a in 32 bits over the UTF-8 of a text. */
function hashOf(text: string): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    hash = Math.imul(hash ^ byte, 0x01000193);
  }
  return hash >>> 0;
}

/** Strong memories stand near the middle. The id spreads those of a topic beside its direction. */
export function placeOf(
  { placeId, strength }: Pick<MapMemory, 'placeId' | 'strength'>,
  direction: number,
  countInTopic: number,
): Place {
  // The last six digits are the rest after a division by a million.
  const number = Number(placeId.slice(-6));
  // These two factors spread the points evenly without looking at each other.
  const aside = (number * 0.7548776662) % 1;
  const outward = (number * 0.569840291) % 1;
  return {
    angle: direction + (2 * aside - 1) * halfWidthOf(countInTopic),
    distance: 0.24 + (1 - strength) * 0.62 + (outward - 0.5) * 0.08,
  };
}

/** How far to each side of its direction a topic reaches, in degrees. */
function halfWidthOf(countInTopic: number): number {
  if (countInTopic <= 8) return 11;
  if (countInTopic <= 32) return 18;
  return 29;
}

/** The circle is stretched to the room, so a dot on the way from the middle to the rim stays on it. */
export function toScreen(place: Place, view: MapView): Point {
  const { width, height, zoom, middle } = view;
  const radiusAcross = Math.min(width / 2 - 52, 0.8 * height);
  const radiusDown = Math.min(height / 2 - 20, 1.5 * radiusAcross);
  const radians = (place.angle * Math.PI) / 180;
  return {
    x: width / 2 + (Math.cos(radians) * place.distance - middle.x) * radiusAcross * zoom,
    y: height / 2 + (Math.sin(radians) * place.distance - middle.y) * radiusDown * zoom,
  };
}
