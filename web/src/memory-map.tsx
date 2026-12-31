import {
  memo,
  type PointerEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { type Choice, chosenBy, nextChoice, previousChoice, wordsOfPlace } from './map-choice.ts';
import { drawMap, type MapColours, type MapDot } from './map-drawing.ts';
import {
  type MapView,
  type Point,
  placeOf,
  topicDirections,
  topicOf,
  toScreen,
} from './map-layout.ts';
import { factsOf, MapStrip } from './map-strip.tsx';
import { type ShownTopic, type Size, shownTopics, topicLinks } from './map-topics.ts';
import type { MemoryRow } from './memories-types.ts';
import type { MemoryPins, Pinning } from './memory-pin.tsx';
import { MemoryText } from './memory-text.tsx';
import { withCodes } from './shown-characters.ts';
import './memory-map.css';

const FORCED_COLOURS = '(forced-colors: active)';
// A screen with three has no more to show with them, and the canvas would be more than twice as large.
const MOST_DEVICE_PIXELS = 2;

const WIDEST_NAME_REM = 7;
const NAME_LINE_REM = 1.125; // as `--font-small` has it
const NAME_FONT_REM = 0.8125;
const ROOM_IN_NAME = 4; // on each side of its text, as in the stylesheet

// The word You is then as wide as its disc has room for.
const LARGEST_YOU_FONT_PX = 20;

// In pixels. A finger that moves this far is no tap.
const LEAST_MOVE = 8;

const NO_TOPIC = topicOf({ topics: [] });

/**
 * What the map shows of a memory. It is chosen by `rowPlaceId`, the place in its row of the last read,
 * which a corrected version keeps.
 */
type DrawnMemory = Pick<
  MemoryRow,
  'id' | 'placeId' | 'topics' | 'strength' | 'isPinned' | 'linkedIds'
> & { rowPlaceId: string };

type Fonts = { rem: number; family: string };
type Picture = { view: MapView; dots: MapDot[]; names: ShownTopic[] };

type Chosen = {
  choice: Choice;
  row?: MemoryRow; // as it stood there last
  words?: string; // that the status line says of the choice
  isGone?: boolean; // and only its place is kept, from which Next goes on
};

export type MemoryMapProps = {
  memories: MemoryRow[]; // none while they load
  pinning: Pinning;
  cutSentence?: string; // where these are not all of them
  firstChoice?: Choice; // as the map was left
  onChoose(choice: Choice): void;
  onOpenMemory(memoryId: string): void;
};

/**
 * The memories around You, with the names of their topics over the drawing, and the strip that tells
 * which one is chosen. Held by `memo`, because the page is drawn again for every piece of a reply that
 * runs behind it.
 */
export const MemoryMap = memo(function MemoryMap(props: MemoryMapProps) {
  const { pinning } = props;
  const { pins, say, takeBack } = pinning;
  const mapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const colours = useColours(mapRef);
  const { view, fonts } = useRoom(mapRef);

  // Compared as a text, so that a read which brings the same again draws nothing.
  const newestText = useSyncExternalStore(pins.subscribe, () => {
    const drawn = props.memories.filter(({ id }) => !isFoundDeleted(pins, id));
    return JSON.stringify(drawn.map((memory) => drawnMemory(memory, pins)));
  });
  // No dot moves or goes under a finger.
  const { isHeld, ...press } = usePress(mapRef, tap);
  const [data, setData] = useState({ memories: props.memories, drawnText: newestText });
  const isNewer = data.memories !== props.memories || data.drawnText !== newestText;
  if (isNewer && !isHeld) setData({ memories: props.memories, drawnText: newestText });
  const { memories, drawnText } = data;

  const layout = useMemo(() => layoutOf(JSON.parse(drawnText)), [drawnText]);
  const sizeOf = useMemo(() => fonts && nameSizes(fonts), [fonts]);
  const picture = useMemo(() => {
    if (!view || !fonts || !sizeOf) return undefined;
    return pictureOf(layout, view, fonts.rem, sizeOf);
  }, [layout, view, fonts, sizeOf]);

  const [chosen, setChosen] = useState<Chosen | undefined>(() => {
    return props.firstChoice && { choice: props.firstChoice };
  });
  const kept = chosen?.choice;
  const isGone = chosen?.isGone;
  const choice = useMemo(() => {
    return kept && !isGone ? choiceByNow(kept, layout.memories) : undefined;
  }, [kept, isGone, layout]);
  const row = choice && rowOf(choice, memories);
  const chosenId = row?.placeId;
  // The strip says so until the next press. In every other case nothing is chosen any more.
  const isFoundGone = chosen?.row !== undefined && isFoundDeleted(pins, chosen.row.id);
  if (chosen && !row && !isFoundGone && !isGone) setChosen({ choice: chosen.choice, isGone: true });
  if (chosen && row && row !== chosen.row) {
    const isOtherText = chosen.row !== undefined && chosen.row.text !== row.text;
    setChosen({ ...chosen, row, words: isOtherText ? undefined : chosen.words });
  }
  const shownRow = row ?? (isFoundGone ? chosen?.row : undefined);
  const dots = picture?.dots ?? [];

  function choose(wanted: Choice | undefined) {
    const next = wanted && choiceByNow(wanted, layout.memories);
    const nextRow = next && rowOf(next, memories);
    if (!nextRow || isFoundDeleted(pins, nextRow.id)) return;
    const memory = { ...nextRow, ...pins.entryOf(nextRow.id)?.known };
    const words = `${factsOf(memory)} ${wordsOfPlace(next)}. ${withCodes(memory.text)}`;
    setChosen({ choice: next, row: nextRow, words });
    props.onChoose(next);
  }

  function tap(point: Point) {
    choose(chosenBy(point, dots, picture?.names ?? []));
  }

  function goOn(step: (from: Choice) => Choice | undefined) {
    if (choice) return choose(step(choice));
    // To the one beside it in the row that is still there, or else to the strongest of all.
    let next = kept && step(kept);
    while (next && next.index !== kept?.index && !choiceByNow(next, layout.memories)) {
      next = step(next);
    }
    const isThere = next && choiceByNow(next, layout.memories);
    choose(isThere ? next : nextChoice(undefined, dots));
  }

  // Taken back with the memory, or once it has another text.
  const said = chosen?.words;
  useEffect(() => {
    if (!said) return;
    say(said);
    return () => takeBack(said);
  }, [said, say, takeBack]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !picture || !colours || !fonts) return;
    draw(
      canvas,
      picture,
      chosenId,
      colours,
      `500 ${Math.min(fonts.rem, LARGEST_YOU_FONT_PX)}px ${fonts.family}`,
    );
  }, [picture, chosenId, colours, fonts]);

  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for the fields of a form */}
      <div
        ref={mapRef}
        className="memory-map"
        role="group"
        aria-label={memories.length === 0 ? undefined : mapName(layout.memories.length)}
        {...press}
      >
        {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: a canvas takes no focus */}
        <canvas ref={canvasRef} className="memory-map-canvas" aria-hidden="true" />
        {picture?.names.map((name) => (
          <TopicName
            key={name.key}
            topic={name}
            isChosen={choice?.from === 'topic' && choice.topic.key === name.key}
            onChoose={() => tap(name)}
          />
        ))}
      </div>
      <MapStrip
        shown={shownRow && { memory: shownRow, choice }}
        isLoading={memories.length === 0}
        cutSentence={props.cutSentence}
        pinning={pinning}
        onPrevious={() => goOn(previousChoice)}
        onNext={() => goOn((from) => nextChoice(from, dots))}
        onOpenMemory={props.onOpenMemory}
      />
    </>
  );
});

function mapName(count: number): string {
  return count === 1 ? 'Map of 1 memory' : `Map of ${count.toLocaleString('en-US')} memories`;
}

type TopicNameProps = { topic: ShownTopic; isChosen: boolean; onChoose(): void };

function TopicName({ topic, isChosen, onChoose }: TopicNameProps) {
  const { x, y, width, height } = topic;
  return (
    <button
      type="button"
      className="memory-map-name"
      data-is-topic={topic.key !== NO_TOPIC}
      aria-label={topic.label}
      aria-pressed={isChosen}
      // A click that no pointer made. The map itself takes a tap, wherever it lands.
      onClick={(event) => event.detail === 0 && onChoose()}
      style={{ left: x - width / 2, top: y - height / 2, width, height }}
    >
      <MemoryText text={topic.name} />
    </button>
  );
}

/** With its pin as it stands by now. */
function drawnMemory(read: MemoryRow, pins: MemoryPins): DrawnMemory {
  const known = pins.entryOf(read.id)?.known;
  const memory = { ...read, ...known };
  const { id, placeId, topics, isPinned, linkedIds } = memory;
  // After a pin was removed the strength is not known before the next read.
  const strength = memory.strength ?? read.strength;
  return { id, placeId, rowPlaceId: read.placeId, topics, strength, isPinned, linkedIds };
}

/**
 * The same choice among the memories that are there by now, or nothing when its own is gone. The row
 * keeps its order, so that a pin or a read does not lead a walk along it somewhere else. What has come
 * since stands at its end.
 */
function choiceByNow(choice: Choice, memories: DrawnMemory[]): Choice | undefined {
  const there = new Set(memories.map(({ rowPlaceId }) => rowPlaceId));
  const ids = choice.ids.filter((id) => there.has(id));
  if (choice.from !== 'here') {
    const known = new Set(choice.ids);
    for (const memory of memories) {
      const isOfRow = choice.from === 'all' || topicOf(memory) === choice.topic.key;
      if (isOfRow && !known.has(memory.rowPlaceId)) ids.push(memory.rowPlaceId);
    }
  }
  const index = ids.indexOf(choice.ids[choice.index] ?? '');
  return index === -1 ? undefined : { ...choice, ids, index };
}

function rowOf({ ids, index }: Choice, memories: MemoryRow[]): MemoryRow | undefined {
  return memories.find(({ placeId }) => placeId === ids[index]);
}

/** What stays the same in every size of the map. */
function layoutOf(memories: DrawnMemory[]) {
  return { memories, topics: topicDirections(memories), links: topicLinks(memories) };
}

function pictureOf(
  { memories, topics, links }: ReturnType<typeof layoutOf>,
  view: MapView,
  rem: number,
  sizeOf: (drawnName: string) => Size,
): Picture {
  const dots = memories.flatMap((memory) => {
    const topic = topicOf(memory);
    const direction = topics.get(topic);
    if (!direction) return [];
    const place = placeOf(memory, direction.direction, direction.memoryCount);
    const { rowPlaceId: id, strength, isPinned } = memory;
    return { id, topic, strength, isPinned, ...toScreen(place, view) };
  });
  return { view, dots, names: shownTopics({ topics, links, view, rem, sizeOf }) };
}

/** The box of a name, measured without the page, which would be laid out anew for each of them. */
function nameSizes({ rem, family }: Fonts): (drawnName: string) => Size {
  const widest = WIDEST_NAME_REM * rem;
  const height = NAME_LINE_REM * rem + 2 * ROOM_IN_NAME;
  const context = document.createElement('canvas').getContext('2d');
  // A browser that gives no canvas still shows the names.
  if (!context) return () => ({ width: widest, height });
  context.font = `400 ${NAME_FONT_REM * rem}px ${family}`;
  const measured = new Map<string, Size>();
  return (drawnName) => {
    const known = measured.get(drawnName);
    if (known) return known;
    // One pixel more than the text, since the page can round it up.
    const needed = Math.ceil(context.measureText(drawnName).width) + 1 + 2 * ROOM_IN_NAME;
    const size = { width: Math.min(needed, widest), height };
    measured.set(drawnName, size);
    return size;
  };
}

function draw(
  canvas: HTMLCanvasElement,
  { view, dots, names }: Picture,
  chosenId: string | undefined,
  colours: MapColours,
  youFont: string,
) {
  const context = canvas.getContext('2d');
  if (!context) return;
  const ratio = Math.min(window.devicePixelRatio, MOST_DEVICE_PIXELS);
  canvas.width = Math.round(view.width * ratio);
  canvas.height = Math.round(view.height * ratio);
  canvas.style.width = `${view.width}px`;
  canvas.style.height = `${view.height}px`;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  drawMap(context, { view, dots, names, chosenId, colours, youFont });
}

/**
 * Tells of each press of one finger that stays at its place, as it is lifted, and whether a finger is
 * on the map.
 */
function usePress(mapRef: RefObject<HTMLElement | null>, onTap: (point: Point) => void) {
  const [isHeld, setIsHeld] = useState(false);
  const fingersRef = useRef(new Set<number>());
  const startRef = useRef<Point>(undefined); // of a press that can still be a tap

  // It can be lifted outside of the map.
  useEffect(() => {
    const fingers = fingersRef.current;
    const lift = ({ pointerId }: globalThis.PointerEvent) => {
      startRef.current = undefined;
      if (fingers.delete(pointerId) && fingers.size === 0) setIsHeld(false);
    };
    // The browser's own menu takes a press over, and tells of no end.
    const liftAll = () => {
      if (fingers.size === 0) return;
      fingers.clear();
      setIsHeld(false);
    };
    window.addEventListener('pointerup', lift);
    window.addEventListener('pointercancel', lift);
    window.addEventListener('contextmenu', liftAll);
    return () => {
      window.removeEventListener('pointerup', lift);
      window.removeEventListener('pointercancel', lift);
      window.removeEventListener('contextmenu', liftAll);
    };
  }, []);

  function onPointerDown({ pointerId, isPrimary, button, clientX, clientY }: PointerEvent) {
    startRef.current = isPrimary && button === 0 ? { x: clientX, y: clientY } : undefined;
    if (button !== 0) return;
    // The first finger of a new press: whatever was missed of the one before is over.
    if (isPrimary) fingersRef.current.clear();
    fingersRef.current.add(pointerId);
    setIsHeld(true);
  }

  function onPointerMove({ clientX, clientY }: PointerEvent) {
    const start = startRef.current;
    if (!start) return;
    if (Math.hypot(clientX - start.x, clientY - start.y) >= LEAST_MOVE)
      startRef.current = undefined;
  }

  function onPointerUp(event: PointerEvent) {
    onPointerMove(event);
    const map = mapRef.current;
    if (!startRef.current || !map) return;
    startRef.current = undefined;
    const { left, top } = map.getBoundingClientRect();
    onTap({ x: event.clientX - left, y: event.clientY - top });
  }

  return { isHeld, onPointerDown, onPointerMove, onPointerUp };
}

/** The size of the map and of its text, for as long as it stands on the page. */
function useRoom(mapRef: RefObject<HTMLElement | null>): { view?: MapView; fonts?: Fonts } {
  const [view, setView] = useState<MapView>();
  const [fonts, setFonts] = useState<Fonts>();
  useLayoutEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = map;
      // Out of sight it has no room, and what is drawn stays for the return.
      if (width === 0 || height === 0) return;
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      const family = getComputedStyle(map).fontFamily;
      setView((before) => {
        if (before?.width === width && before.height === height) return before;
        return { width, height, zoom: 1, middle: { x: 0, y: 0 } };
      });
      setFonts((before) => {
        return before?.rem === rem && before.family === family ? before : { rem, family };
      });
    };
    measure();
    // Nothing in the map gives it its size, so what is drawn never calls this again.
    const sizes = new ResizeObserver(measure);
    sizes.observe(map);
    return () => sizes.disconnect();
  }, [mapRef]);
  return { view, fonts };
}

/** Read once, and again when the owner turns forced colours on or off. */
function useColours(mapRef: RefObject<HTMLElement | null>): MapColours | undefined {
  const [colours, setColours] = useState<MapColours>();
  useLayoutEffect(() => {
    const read = () => {
      if (mapRef.current) setColours(coloursOf(mapRef.current));
    };
    read();
    const forced = window.matchMedia(FORCED_COLOURS);
    forced.addEventListener('change', read);
    return () => forced.removeEventListener('change', read);
  }, [mapRef]);
  return colours;
}

/** A canvas knows no `var(…)`, so the stylesheet names the tokens and this reads their values. */
function coloursOf(map: HTMLElement): MapColours {
  const style = getComputedStyle(map);
  const colour = (name: string) => style.getPropertyValue(`--map-${name}`);
  return {
    page: colour('page'),
    selected: colour('selected'),
    line: colour('line'),
    sent: colour('sent'),
    text: colour('text'),
    link: colour('link'),
    memoryClear: colour('memory-clear'),
    memoryFading: colour('memory-fading'),
    memoryFaint: colour('memory-faint'),
  };
}

/** Whether a press on its pin has found the memory deleted. No list tells of it before the next read. */
export function isFoundDeleted(pins: MemoryPins, memoryId: string): boolean {
  return pins.entryOf(memoryId)?.outcome?.kind === 'deleted';
}
