import {
  memo,
  type RefObject,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { drawMap, type MapColours, type MapDot } from './map-drawing.ts';
import { type MapView, placeOf, topicDirections, topicOf, toScreen } from './map-layout.ts';
import { type ShownTopic, type Size, shownTopics, topicLinks } from './map-topics.ts';
import type { MemoryRow } from './memories-types.ts';
import type { MemoryPins } from './memory-pin.tsx';
import { MemoryText } from './memory-text.tsx';
import './memory-map.css';

const FORCED_COLOURS = '(forced-colors: active)';
// A screen with three has no more to show with them, and the canvas would be more than twice as large.
const MOST_DEVICE_PIXELS = 2;

const WIDEST_NAME_REM = 7;
const NAME_LINE_REM = 1.125; // as `--font-small` has it
const NAME_FONT_REM = 0.8125;
const ROOM_IN_NAME = 4; // on each side of its text, as in the stylesheet

// The word You is then as wide as its disc has room for.
const LARGEST_YOU = 20;

const NO_TOPIC = topicOf({ topics: [] });

/** What the map shows of a memory. */
type DrawnMemory = Pick<
  MemoryRow,
  'id' | 'placeId' | 'topics' | 'strength' | 'isPinned' | 'linkedIds'
>;

type Fonts = { rem: number; family: string };
type Picture = { view: MapView; dots: MapDot[]; names: ShownTopic[] };

type MemoryMapProps = {
  memories: MemoryRow[]; // none while they load
  pins: MemoryPins;
};

/**
 * The memories around You, with the names of their topics over the drawing. Held by `memo`, because
 * the page is drawn again for every piece of a reply that runs behind it.
 */
export const MemoryMap = memo(function MemoryMap({ memories, pins }: MemoryMapProps) {
  const mapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const colours = useColours(mapRef);
  const { view, fonts } = useRoom(mapRef);

  // Compared as a text, so that a read which brings the same again draws nothing.
  const drawnText = useSyncExternalStore(pins.subscribe, () => {
    return JSON.stringify(memories.map((memory) => drawnMemory(memory, pins)));
  });
  const layout = useMemo(() => layoutOf(JSON.parse(drawnText)), [drawnText]);
  const sizeOf = useMemo(() => fonts && nameSizes(fonts), [fonts]);
  const picture = useMemo(() => {
    if (!view || !fonts || !sizeOf) return undefined;
    return pictureOf(layout, view, fonts.rem, sizeOf);
  }, [layout, view, fonts, sizeOf]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !picture || !colours || !fonts) return;
    draw(canvas, picture, colours, `500 ${Math.min(fonts.rem, LARGEST_YOU)}px ${fonts.family}`);
  }, [picture, colours, fonts]);

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for the fields of a form
    <div
      ref={mapRef}
      className="memory-map"
      role="group"
      aria-label={memories.length === 0 ? undefined : mapName(memories.length)}
    >
      {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: a canvas takes no focus */}
      <canvas ref={canvasRef} className="memory-map-canvas" aria-hidden="true" />
      {picture?.names.map((name) => (
        <TopicName key={name.key} topic={name} />
      ))}
    </div>
  );
});

function mapName(count: number): string {
  return count === 1 ? 'Map of 1 memory' : `Map of ${count.toLocaleString('en-US')} memories`;
}

function TopicName({ topic }: { topic: ShownTopic }) {
  const { x, y, width, height } = topic;
  return (
    <button
      type="button"
      className="memory-map-name"
      data-is-topic={topic.key !== NO_TOPIC}
      aria-label={topic.label}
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
  return { id, placeId, topics, strength, isPinned, linkedIds };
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
    const { id, strength, isPinned } = memory;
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
  drawMap(context, { view, dots, names, chosenId: undefined, colours, youFont });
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
