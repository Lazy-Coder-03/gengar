// What a tap on the map chooses, and the row of memories that Previous and Next walk along. The same
// tap on the same map always chooses the same, so nothing here reads the clock, a random number or
// the page.
import type { MapDot } from './map-drawing.ts';
import type { Point } from './map-layout.ts';
import { distanceToBox, type ShownTopic } from './map-topics.ts';
import { withCodes } from './shown-characters.ts';

/** The ids of a row of memories, with the chosen one at `index`. */
export type Choice = { ids: string[]; index: number } & (
  | { from: 'all' }
  | { from: 'here' }
  | { from: 'topic'; topic: { key: string; name: string } }
);

/** How far a finger reaches, in pixels from the centre of a dot or from the box of a name. */
const REACH = 22;

/**
 * What a tap at `point` chooses, or nothing. `places` are the dots and `names` the names as they are
 * drawn at that moment, all in pixels of the view.
 */
export function chosenBy(point: Point, places: MapDot[], names: ShownTopic[]): Choice | undefined {
  const distanceToName = (name: ShownTopic) => distanceToBox(point, name);
  const nearestName = names.toSorted((a, b) => distanceToName(a) - distanceToName(b))[0];
  const nameDistance = nearestName === undefined ? Infinity : distanceToName(nearestName);
  if (nearestName !== undefined && nameDistance === 0) return choiceOfTopic(nearestName, places);

  const distanceToDot = ({ x, y }: MapDot) => Math.hypot(x - point.x, y - point.y);
  const all = strongestFirst(places);
  const here = all.filter((dot) => distanceToDot(dot) <= REACH);
  if (here.length > 1) {
    const nearestFirst = here.toSorted((a, b) => distanceToDot(a) - distanceToDot(b));
    return { from: 'here', ids: idsOf(nearestFirst), index: 0 };
  }
  const [only] = here;
  if (only !== undefined) return { from: 'all', ids: idsOf(all), index: all.indexOf(only) };

  if (nearestName === undefined || nameDistance > REACH) return undefined;
  return choiceOfTopic(nearestName, places);
}

/** The next of the row, round at its end. With nothing chosen the strongest of all. */
export function nextChoice(choice: Choice | undefined, places: MapDot[]): Choice | undefined {
  if (choice !== undefined) return { ...choice, index: (choice.index + 1) % choice.ids.length };
  if (places.length === 0) return undefined;
  return { from: 'all', ids: idsOf(strongestFirst(places)), index: 0 };
}

/** The one before in the row, round at its start. */
export function previousChoice(choice: Choice): Choice {
  const { ids, index } = choice;
  return { ...choice, index: (index - 1 + ids.length) % ids.length };
}

/** Such as `7 of 50`, `1 of 14 here` or `1 of 18 in Tea`. */
export function wordsOfPlace(choice: Choice): string {
  const place = `${choice.index + 1} of ${choice.ids.length}`;
  if (choice.from === 'here') return `${place} here`;
  if (choice.from === 'topic') return `${place} in ${withCodes(choice.topic.name)}`;
  return place;
}

function choiceOfTopic({ key, name }: ShownTopic, places: MapDot[]): Choice | undefined {
  const ids = idsOf(strongestFirst(places.filter(({ topic }) => topic === key)));
  if (ids.length === 0) return undefined;
  return { from: 'topic', ids, index: 0, topic: { key, name } };
}

/** Of equal ones the first stays first, as the server sends the newest before the older. */
function strongestFirst(places: MapDot[]): MapDot[] {
  return places.toSorted((one, other) => other.strength - one.strength);
}

function idsOf(places: MapDot[]): string[] {
  return places.map(({ id }) => id);
}
