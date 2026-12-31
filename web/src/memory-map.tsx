import {
  memo,
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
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
import { type Glide, glideLater, glideTo, type PlacedDot, placesBetween } from './map-movement.ts';
import { factsOf, MapStrip } from './map-strip.tsx';
import { type ShownTopic, type Size, shownTopics, topicLinks } from './map-topics.ts';
import {
  broughtIntoView,
  type Covered,
  followedBy,
  isRingInView,
  isWholeMap,
  NOT_COVERED,
  type ViewPlace,
  WHOLE_MAP,
  zoomedAround,
} from './map-view.ts';
import { MapZoomRow } from './map-zoom-row.tsx';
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

// In pixels. With larger text the zoom buttons have no room beside Map, List and Export as md.
const LARGEST_REM_BESIDE_VIEWS = 17.6;

// In pixels. A finger that moves this far is no tap.
const LEAST_MOVE = 8;
// About two notches of a wheel.
const WHEEL_TO_DOUBLE = 200;

const NO_TOPIC = topicOf({ topics: [] });

/**
 * What the map shows of a memory. It is chosen by `readPlaceId`, the place in its row of the last read,
 * which a corrected version keeps.
 */
type DrawnMemory = Pick<
  MemoryRow,
  'id' | 'placeId' | 'topics' | 'strength' | 'isPinned' | 'linkedIds'
> & { readPlaceId: string };

type Fonts = { rem: number; family: string };
type Picture = { view: MapView; dots: MapDot[]; names: ShownTopic[] };

/** The name of a topic that has the focus, and whether the owner came to it by the keyboard. */
type FocusedName = { key: string; isByKeyboard: boolean };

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
  firstPlace?: ViewPlace; // the same
  onChoose(choice: Choice | undefined): void; // nothing once it is let go
  onPlace?(place: ViewPlace): void;
  onOpenMemory(memoryId: string): void;
};

/**
 * The memories around You, with the names of their topics over the drawing, and the strip that tells
 * which one is chosen. Held by `memo`, because the page is drawn again for every piece of a reply that
 * runs behind it.
 */
export const MemoryMap = memo(function MemoryMap(props: MemoryMapProps) {
  const { pinning } = props;
  const { pins } = pinning;
  const mapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const colours = useColours(mapRef);
  const devicePixels = useDevicePixels();
  const { size, fonts } = useRoom(mapRef);

  // Read once for each change, since a finger that moves the map draws it many times.
  const newest = useMemo(() => newestDrawnText(props.memories, pins), [props.memories, pins]);
  const newestText = useSyncExternalStore(newest.subscribe, newest.read);
  const isPageZoomed = useSyncExternalStore(onViewportResize, isPageZoomedNow);
  const isLoading = props.memories.length === 0;
  const canMove = !isLoading && !isPageZoomed;
  // No dot moves or goes under a finger, but by that finger.
  const { isHeld, ...press } = useFingers(mapRef, {
    onTap: tap,
    onMove(before, now) {
      if (canMove) follow((from) => followedBy(from, before, now));
    },
  });
  useWheel(mapRef, canMove, (point, factor) => follow((from) => zoomedAround(from, point, factor)));
  const [data, setData] = useState({ memories: props.memories, drawnText: newestText });
  const isNewer = data.memories !== props.memories || data.drawnText !== newestText;
  if (isNewer && !isHeld) setData({ memories: props.memories, drawnText: newestText });
  const { memories, drawnText } = data;

  const layout = useMemo(() => layoutOf(JSON.parse(drawnText)), [drawnText]);
  const isDrawnRef = useRef(false); // since the last frame
  const { view, standing, moveAtOnce, follow } = useMovement({
    placed: layout.placed,
    isHeld,
    isDrawnRef,
    size,
    firstPlace: props.firstPlace,
    onPlace: props.onPlace,
  });
  const sizeOf = useMemo(() => fonts && nameSizes(fonts), [fonts]);
  const dots = useMemo(() => (view ? dotsInView(standing, view) : []), [view, standing]);
  const { choice, chosenId, shownRow, ...choosing } = useChoice({
    memories,
    layout,
    dots,
    pinning,
    firstChoice: props.firstChoice,
    onChoose: props.onChoose,
  });
  const leftPinWords = useLeftPins(pinning, shownRow, choosing.hasChoice);

  const chosenDot = chosenId === undefined ? undefined : placedOf(layout.placed, chosenId);
  const [focused, setFocused] = useState<FocusedName>();
  // Apart from the dots, since the names stand still while a dot glides.
  const names = useMemo(() => {
    if (!view || !fonts || !sizeOf) return undefined;
    const { topics, links } = layout;
    const chosen = chosenDot && toScreen(chosenDot.place, view);
    return shownTopics({
      topics,
      links,
      view,
      rem: fonts.rem,
      sizeOf,
      chosen,
      focusedKey: focused?.key,
      // A finger leaves the focus on a name that it then moves out of view.
      staysAtEdge: focused?.isByKeyboard,
    });
  }, [layout, view, fonts, sizeOf, chosenDot, focused]);
  // The browser tells of no blur when the button itself goes.
  useLayoutEffect(() => {
    const isThere = !focused || !names || names.some(({ key }) => key === focused.key);
    if (!isThere) setFocused(undefined);
  }, [focused, names]);
  const picture = useMemo(() => view && names && { view, dots, names }, [view, names, dots]);
  const pin = shownRow && pins.entryOf(shownRow.id);
  const chosenInView = chosenDot && view && { dot: chosenDot, view, pin };
  useKeptInView(chosenInView, isHeld, (before, now) => {
    const { width, height } = now.view;
    const isResized = before.view.width !== width || before.view.height !== height;
    // A change from elsewhere moves nothing but its dot.
    if (!isResized && !(isOwnPin(before, now) && isElsewhere(before.dot, now.dot))) return;
    const covered = coveredPart(mapRef.current);
    // What was covered in the other size is not known any more.
    const coveredBefore = isResized ? NOT_COVERED : covered;
    if (!isRingInView(before.view, toScreen(before.dot.place, before.view), coveredBefore)) return;
    moveAtOnce((from) => broughtIntoView(from, toScreen(now.dot.place, from), covered));
  });

  function tap(point: Point) {
    const wanted = chosenBy(point, dots, picture?.names ?? []);
    const id = choosing.choose(wanted);
    // A dot is under the finger, and that of a topic can be anywhere.
    if (wanted?.from === 'topic') show(id);
  }

  function show(id: string | undefined) {
    const dot = dots.find((one) => one.id === id);
    if (dot) moveAtOnce((from) => broughtIntoView(from, dot, coveredPart(mapRef.current)));
  }

  function goOn(step: (from: Choice) => Choice | undefined) {
    show(choosing.goOn(step));
  }

  function zoomBy(factor: number) {
    moveAtOnce((from) => {
      const middle = { x: from.width / 2, y: from.height / 2 };
      const chosenDot = dots.find(({ id }) => id === chosenId);
      // One that was moved out of view would take along what the owner looks at.
      const covered = coveredPart(mapRef.current);
      const isSeen = chosenDot && isRingInView(from, chosenDot, covered);
      return zoomedAround(from, isSeen ? chosenDot : middle, factor);
    });
  }

  function showWhole() {
    choosing.letGo();
    moveAtOnce((from) => ({ ...from, ...WHOLE_MAP }));
  }

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !picture || !colours || !fonts) return;
    draw(
      canvas,
      picture,
      chosenId,
      colours,
      `500 ${Math.min(fonts.rem, LARGEST_YOU_FONT_PX)}px ${fonts.family}`,
      devicePixels,
    );
    isDrawnRef.current = true;
  }, [picture, chosenId, colours, fonts, devicePixels]);

  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for the fields of a form */}
      <div
        ref={mapRef}
        className="memory-map"
        role="group"
        aria-label={isLoading ? undefined : mapName(layout.memories.length)}
        data-is-page-zoomed={isPageZoomed}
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
            onFocus={(isByKeyboard) => setFocused({ key: name.key, isByKeyboard })}
            onBlur={() => setFocused(undefined)}
          />
        ))}
      </div>
      <MapZoomRow
        zoom={view?.zoom ?? WHOLE_MAP.zoom}
        isWhole={!choosing.hasChoice && (!view || isWholeMap(view))}
        isLoading={isLoading}
        isTextLarge={fonts !== undefined && fonts.rem > LARGEST_REM_BESIDE_VIEWS}
        onZoom={zoomBy}
        onWhole={showWhole}
      />
      <MapStrip
        shown={shownRow && { memory: shownRow, choice }}
        isLoading={isLoading}
        cutSentence={props.cutSentence}
        leftPinWords={leftPinWords}
        pinning={pinning}
        onPrevious={() => goOn(previousChoice)}
        onNext={() => goOn((from) => nextChoice(from, dots))}
        onOpenMemory={props.onOpenMemory}
      />
    </>
  );
});

/**
 * Where the page scrolls, its edge or a notice that stays there covers the head of the map, and the
 * strip lies over the foot.
 */
function coveredPart(map: HTMLElement | null): Covered {
  const page = map?.closest('.memories-page');
  const notices = page?.querySelectorAll('.all-memories-notice') ?? [];
  const strip = map?.parentElement?.querySelector('.map-strip');
  if (!map || !strip) return NOT_COVERED;
  const { top, bottom } = map.getBoundingClientRect();
  const ends = Array.from(notices, (notice) => notice.getBoundingClientRect().bottom);
  return {
    head: Math.max(
      0,
      (page?.getBoundingClientRect().top ?? top) - top,
      ...ends.map((y) => y - top),
    ),
    foot: Math.max(0, bottom - strip.getBoundingClientRect().top),
  };
}

function placedOf(placed: PlacedDot[], id: string): PlacedDot | undefined {
  return placed.find((dot) => dot.id === id);
}

function isElsewhere({ place: one }: PlacedDot, { place: other }: PlacedDot): boolean {
  return one.angle !== other.angle || one.distance !== other.distance;
}

type ChosenInView = { dot: PlacedDot; view: MapView; pin: ReturnType<MemoryPins['entryOf']> };

/** Whether the owner's press has moved the dot. A pin does it at once, a removal with the next read. */
function isOwnPin({ pin: before }: ChosenInView, { pin }: ChosenInView): boolean {
  if (before?.known && before.known.strength === undefined) return true;
  return pin?.outcome?.kind === 'done' && pin.outcome !== before?.outcome;
}

/** Tells when the chosen dot gets another place or the map another size, but on the whole map. */
function useKeptInView(
  now: ChosenInView | undefined,
  isHeld: boolean,
  onChange: (before: ChosenInView, now: ChosenInView) => void,
) {
  const beforeRef = useRef<ChosenInView>(undefined);
  const tell = useEffectEvent(onChange);
  const { dot, view, pin } = now ?? {};
  // biome-ignore lint/correctness/useExhaustiveDependencies: `now` is a new object at each drawing
  useLayoutEffect(() => {
    const before = beforeRef.current;
    beforeRef.current = now;
    if (!before || !now || isHeld || before.dot.id !== now.dot.id) return;
    if (before.view.zoom > WHOLE_MAP.zoom) tell(before, now);
  }, [dot, view, pin, isHeld]);
}

function mapName(count: number): string {
  return count === 1 ? 'Map of 1 memory' : `Map of ${count.toLocaleString('en-US')} memories`;
}

type TopicNameProps = {
  topic: ShownTopic;
  isChosen: boolean;
  onChoose(): void;
  onFocus(isByKeyboard: boolean): void;
  onBlur(): void;
};

function TopicName({ topic, isChosen, onChoose, onFocus, onBlur }: TopicNameProps) {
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
      onFocus={({ currentTarget }) => onFocus(currentTarget.matches(':focus-visible'))}
      // While the owner is at another window, the button keeps the focus for the return.
      onBlur={({ currentTarget }) => document.activeElement !== currentTarget && onBlur()}
      style={{ left: x - width / 2, top: y - height / 2, width, height }}
    >
      <MemoryText text={topic.name} />
    </button>
  );
}

type ChoiceProps = Pick<MemoryMapProps, 'memories' | 'pinning' | 'firstChoice' | 'onChoose'> & {
  layout: ReturnType<typeof layoutOf>;
  dots: MapDot[];
};

/** Which memory is chosen, also after the memories have changed, and the words that say it. */
function useChoice({ memories, layout, dots, pinning, firstChoice, onChoose }: ChoiceProps) {
  const { pins, say, takeBack } = pinning;
  const [chosen, setChosen] = useState<Chosen | undefined>(() => {
    return firstChoice && { choice: firstChoice };
  });
  const kept = chosen?.choice;
  const isGone = chosen?.isGone;
  const choice = useMemo(() => {
    return kept && !isGone ? choiceByNow(kept, layout.memories) : undefined;
  }, [kept, isGone, layout]);
  const row = choice && rowOf(choice, memories);
  // The strip says so until the next press. In every other case nothing is chosen any more.
  const isFoundGone = chosen?.row !== undefined && isFoundDeleted(pins, chosen.row.id);
  if (chosen && !row && !isFoundGone && !isGone) setChosen({ choice: chosen.choice, isGone: true });
  if (chosen && row && row !== chosen.row) {
    const isOtherText = chosen.row !== undefined && chosen.row.text !== row.text;
    setChosen({ ...chosen, row, words: isOtherText ? undefined : chosen.words });
  }
  const shownRow = row ?? (isFoundGone ? chosen?.row : undefined);

  /** Gives the id of the dot that is chosen then, or nothing where nothing changes. */
  function choose(wanted: Choice | undefined): string | undefined {
    const next = wanted && choiceByNow(wanted, layout.memories);
    const nextRow = next && rowOf(next, memories);
    if (!nextRow || isFoundDeleted(pins, nextRow.id)) return undefined;
    const memory = { ...nextRow, ...pins.entryOf(nextRow.id)?.known };
    const words = `${factsOf(memory)} ${wordsOfPlace(next)}. ${withCodes(memory.text)}`;
    setChosen({ choice: next, row: nextRow, words });
    onChoose(next);
    return nextRow.placeId;
  }

  function goOn(step: (from: Choice) => Choice | undefined): string | undefined {
    if (choice) return choose(step(choice));
    // To the one beside it in the row that is still there, or else to the strongest of all.
    let next = kept && step(kept);
    while (next && next.index !== kept?.index && !choiceByNow(next, layout.memories)) {
      next = step(next);
    }
    const isThere = next && choiceByNow(next, layout.memories);
    return choose(isThere ? next : nextChoice(undefined, dots));
  }

  function letGo() {
    setChosen(undefined);
    onChoose(undefined);
  }

  // Taken back with the memory, or once it has another text.
  const said = chosen?.words;
  useEffect(() => {
    if (!said) return;
    say(said);
    return () => takeBack(said);
  }, [said, say, takeBack]);

  const hasChoice = chosen !== undefined;
  return { choice, chosenId: row?.placeId, shownRow, hasChoice, choose, goOn, letGo };
}

/**
 * Says in the status line what came of a pin whose memory was left before the answer, and gives the
 * strip the same words until the next choice.
 */
function useLeftPins(
  { pins, say, takeBack }: Pinning,
  shown: MemoryRow | undefined,
  hasChoice: boolean,
): string | undefined {
  const leftRef = useRef(new Map<string, string>()); // the id of each, by its place id
  const [words, setWords] = useState<string>();
  const { id, placeId } = shown ?? {};
  // biome-ignore lint/correctness/useExhaustiveDependencies: each choice takes them away
  useLayoutEffect(() => setWords(undefined), [placeId, hasChoice]);
  useEffect(() => {
    if (id === undefined || placeId === undefined) return;
    const left = leftRef.current;
    left.delete(placeId);
    return () => {
      if (pins.entryOf(id)?.isSaving) left.set(placeId, id);
    };
  }, [pins, id, placeId]);

  useEffect(() => {
    let said = '';
    const stop = pins.subscribe(() => {
      for (const [place, memoryId] of leftRef.current) {
        const { isSaving, outcome } = pins.entryOf(memoryId) ?? {};
        if (isSaving) continue;
        leftRef.current.delete(place);
        if (!outcome || outcome.kind === 'done') continue;
        // A press would now be for the memory that is chosen since.
        said = `About the memory you left: ${outcome.sentence.replace(/ Press .*/, '')}`;
        say(said);
        setWords(said);
      }
    });
    return () => {
      stop();
      if (said) takeBack(said);
    };
  }, [pins, say, takeBack]);
  return words;
}

/**
 * What the map shows of the memories by now, compared as a text, so that a read which brings the same
 * again draws nothing.
 */
function newestDrawnText(memories: MemoryRow[], pins: MemoryPins) {
  let text: string | undefined;
  return {
    subscribe(listener: () => void) {
      // A pin can have changed before this listens.
      text = undefined;
      return pins.subscribe(() => {
        text = undefined;
        listener();
      });
    },
    read(): string {
      if (text === undefined) {
        const drawn = memories.filter(({ id }) => !isFoundDeleted(pins, id));
        text = JSON.stringify(drawn.map((memory) => drawnMemory(memory, pins)));
      }
      return text;
    },
  };
}

/** With its pin as it stands by now. */
function drawnMemory(read: MemoryRow, pins: MemoryPins): DrawnMemory {
  const known = pins.entryOf(read.id)?.known;
  const memory = { ...read, ...known };
  const { id, placeId, topics, isPinned, linkedIds } = memory;
  // The server gives every pinned one the strength 1, and the answer to a pin does not tell it. Once a
  // pin was removed, the strength is not known before the next read, and the one of the list counts.
  const strength = isPinned ? 1 : (memory.strength ?? read.strength);
  return { id, placeId, readPlaceId: read.placeId, topics, strength, isPinned, linkedIds };
}

/**
 * The same choice among the memories that are there by now, or nothing when its own is gone. The row
 * keeps its order, so that a pin or a read does not lead a walk along it somewhere else. What has come
 * since stands at its end.
 */
function choiceByNow(choice: Choice, memories: DrawnMemory[]): Choice | undefined {
  const there = new Set(memories.map(({ readPlaceId }) => readPlaceId));
  const ids = choice.ids.filter((id) => there.has(id));
  if (choice.from !== 'here') {
    const known = new Set(choice.ids);
    for (const memory of memories) {
      const isOfRow = choice.from === 'all' || topicOf(memory) === choice.topic.key;
      if (isOfRow && !known.has(memory.readPlaceId)) ids.push(memory.readPlaceId);
    }
  }
  const index = ids.indexOf(choice.ids[choice.index] ?? '');
  return index === -1 ? undefined : { ...choice, ids, index };
}

function rowOf({ ids, index }: Choice, memories: MemoryRow[]): MemoryRow | undefined {
  return memories.find(({ placeId }) => placeId === ids[index]);
}

/** What stays the same in every view of the map. */
function layoutOf(memories: DrawnMemory[]) {
  const topics = topicDirections(memories);
  const placed = memories.flatMap((memory): PlacedDot[] => {
    const topic = topicOf(memory);
    const direction = topics.get(topic);
    if (!direction) return [];
    const place = placeOf(memory, direction.direction, direction.memoryCount);
    const { readPlaceId: id, strength, isPinned } = memory;
    return [{ id, topic, strength, isPinned, place }];
  });
  return { memories, topics, links: topicLinks(memories), placed };
}

function dotsInView(placed: PlacedDot[], view: MapView): MapDot[] {
  // Each by its name, since copying whatever is there takes much longer, and this runs at each frame.
  return placed.map(({ id, topic, strength, isPinned, look, place }) => {
    const { x, y } = toScreen(place, view);
    return { id, topic, strength, isPinned, look, x, y };
  });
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
  ratio: number,
) {
  const context = canvas.getContext('2d');
  if (!context) return;
  const [width, height] = [Math.round(view.width * ratio), Math.round(view.height * ratio)];
  // Each time that it is set, also to the same, the browser throws away what it has made ready.
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  canvas.style.width = `${view.width}px`;
  canvas.style.height = `${view.height}px`;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  drawMap(context, { view, ratio, dots, names, chosenId, colours, youFont });
}

type MovementProps = Pick<MemoryMapProps, 'firstPlace' | 'onPlace'> & {
  placed: PlacedDot[]; // where the dots belong
  isHeld: boolean;
  isDrawnRef: RefObject<boolean>;
  size: Size | undefined;
};

/**
 * The view of the map and the two ways to change it, and where the dots stand by now. A press on a
 * button is drawn at once. What comes from a finger or a wheel, and a glide of the dots, are drawn
 * with the next frame, both in one.
 */
function useMovement(props: MovementProps) {
  const { placed, isHeld, isDrawnRef, size, onPlace } = props;
  const [place, setPlace] = useState(props.firstPlace ?? WHOLE_MAP);
  const newestRef = useRef(place); // ahead of what is drawn, until the next frame
  const frameRef = useRef<number>(undefined);
  const view = useMemo(() => size && { ...size, ...place }, [size, place]);
  const [glide, setGlide] = useState<Glide>({ from: new Map(), to: placed, milliseconds: 0 });
  const standing = useMemo(() => placesBetween(glide), [glide]);
  const isGliding = glide.from.size > 0;
  if (glide.to !== placed) setGlide(glideTo(standing, placed));
  // Under a finger the dots stand still, and then they go on from there.
  const canGlide = isGliding && !isHeld;

  // Its time counts from its first frame, so that a busy page does not skip the start of it.
  const countedToRef = useRef<number>(undefined);
  const { from } = glide;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each glide and each finger begin it anew
  useLayoutEffect(() => {
    countedToRef.current = undefined;
  }, [from, isHeld]);

  const drawFrame = useEffectEvent((now: number) => {
    const isDrawn = isDrawnRef.current;
    isDrawnRef.current = false;
    let next = glide;
    if (canGlide) countedToRef.current ??= now;
    // Where a press has drawn in this frame, the glide goes on in the next one.
    if (canGlide && !isDrawn) {
      next = glideLater(glide, now - (countedToRef.current ?? now));
      countedToRef.current = now;
    }
    const isMoved = newestRef.current !== place;
    if (!isMoved && next === glide) {
      if (canGlide) askForFrame();
      return;
    }
    flushSync(() => {
      if (isMoved) setPlace(newestRef.current);
      if (next !== glide) setGlide(next);
    });
    isDrawnRef.current = false;
  });

  function askForFrame() {
    frameRef.current ??= requestAnimationFrame((now) => {
      frameRef.current = undefined;
      drawFrame(now);
    });
  }

  const stopFrame = useCallback(() => {
    if (frameRef.current !== undefined) cancelAnimationFrame(frameRef.current);
    frameRef.current = undefined;
  }, []);
  useEffect(() => stopFrame, [stopFrame]);
  // After every drawing, also one that a press has stopped the frame for.
  useEffect(() => {
    if (canGlide) askForFrame();
  });

  function note({ zoom, middle }: MapView) {
    newestRef.current = { zoom, middle };
    onPlace?.(newestRef.current);
  }

  function follow(step: (from: MapView) => MapView) {
    if (!size) return;
    const before = { ...size, ...newestRef.current };
    const next = step(before);
    if (next === before) return;
    note(next);
    askForFrame();
  }

  function moveAtOnce(step: (from: MapView) => MapView) {
    if (!view) return;
    const next = step(view);
    if (next === view) return;
    stopFrame();
    note(next);
    setPlace(newestRef.current);
  }

  return { view, standing, moveAtOnce, follow };
}

type FingerHandlers = {
  onTap(point: Point): void;
  onMove(before: Point[], now: Point[]): void;
};

/**
 * Tells of each press of one finger that stays at its place, as it is lifted, of the way of those
 * that move, and whether a finger is on the map. A mouse with its button down is a finger too.
 */
function useFingers(mapRef: RefObject<HTMLElement | null>, { onTap, onMove }: FingerHandlers) {
  const [isHeld, setIsHeld] = useState(false);
  const fingersRef = useRef(new Map<number, Point>()); // in the window
  const startRef = useRef<Point>(undefined); // of a press that can still be a tap

  const move = useEffectEvent(({ pointerId, clientX, clientY }: globalThis.PointerEvent) => {
    const start = startRef.current;
    const isTap = start && Math.hypot(clientX - start.x, clientY - start.y) < LEAST_MOVE;
    if (!isTap) startRef.current = undefined;
    const fingers = fingersRef.current;
    if (!fingers.has(pointerId)) return;
    const before = pointsOnMap(fingers);
    fingers.set(pointerId, { x: clientX, y: clientY });
    if (!isTap) onMove(before, pointsOnMap(fingers));
  });

  function pointsOnMap(fingers: Map<number, Point>): Point[] {
    const { left = 0, top = 0 } = mapRef.current?.getBoundingClientRect() ?? {};
    return [...fingers.values()].map(({ x, y }) => ({ x: x - left, y: y - top }));
  }

  // It can move and be lifted outside of the map.
  useEffect(() => {
    const fingers = fingersRef.current;
    const lift = ({ pointerId }: globalThis.PointerEvent) => {
      startRef.current = undefined;
      if (fingers.delete(pointerId) && fingers.size === 0) setIsHeld(false);
    };
    // The browser's own menu takes a press over, and tells of no end. A touch goes on where there is
    // no menu for it, and else it is cancelled.
    const liftAll = (event: MouseEvent) => {
      if (fingers.size === 0 || ('pointerType' in event && event.pointerType === 'touch')) return;
      fingers.clear();
      setIsHeld(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', lift);
    window.addEventListener('pointercancel', lift);
    window.addEventListener('contextmenu', liftAll);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', lift);
      window.removeEventListener('pointercancel', lift);
      window.removeEventListener('contextmenu', liftAll);
    };
  }, []);

  function onPointerDown({ pointerId, isPrimary, button, clientX, clientY }: PointerEvent) {
    const point = { x: clientX, y: clientY };
    startRef.current = isPrimary && button === 0 ? point : undefined;
    if (button !== 0) return;
    // The first finger of a new press: whatever was missed of the one before is over.
    if (isPrimary) fingersRef.current.clear();
    fingersRef.current.set(pointerId, point);
    setIsHeld(true);
  }

  function onPointerUp({ clientX, clientY }: PointerEvent) {
    const start = startRef.current;
    const map = mapRef.current;
    startRef.current = undefined;
    if (!start || !map) return;
    if (Math.hypot(clientX - start.x, clientY - start.y) >= LEAST_MOVE) return;
    const { left, top } = map.getBoundingClientRect();
    onTap({ x: clientX - left, y: clientY - top });
  }

  return { isHeld, onPointerDown, onPointerUp };
}

/** Tells where the wheel is turned over the map, and by how much it zooms. */
function useWheel(
  mapRef: RefObject<HTMLElement | null>,
  isOn: boolean,
  onZoom: (point: Point, factor: number) => void,
) {
  const turn = useEffectEvent((event: WheelEvent) => {
    // With one of these the browser zooms the page.
    if (!isOn || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const { left = 0, top = 0 } = mapRef.current?.getBoundingClientRect() ?? {};
    const point = { x: event.clientX - left, y: event.clientY - top };
    onZoom(point, 2 ** (-event.deltaY / WHEEL_TO_DOUBLE));
  });
  useEffect(() => {
    const map = mapRef.current;
    // React listens in a way that cannot keep the page from scrolling.
    map?.addEventListener('wheel', turn, { passive: false });
    return () => map?.removeEventListener('wheel', turn);
  }, [mapRef]);
}

function onViewportResize(listener: () => void) {
  window.visualViewport?.addEventListener('resize', listener);
  return () => window.visualViewport?.removeEventListener('resize', listener);
}

/** With the fingers, which then move the page. A browser can give a scale a little beside 1. */
function isPageZoomedNow(): boolean {
  return Math.round((window.visualViewport?.scale ?? 1) * 100) !== 100;
}

/** How many the canvas has for one of the page, which are others on another screen. */
function useDevicePixels(): number {
  const [ratio, setRatio] = useState(window.devicePixelRatio);
  useEffect(() => {
    const sameRatio = window.matchMedia(`(resolution: ${ratio}dppx)`);
    const read = () => setRatio(window.devicePixelRatio);
    sameRatio.addEventListener('change', read);
    return () => sameRatio.removeEventListener('change', read);
  }, [ratio]);
  return Math.min(ratio, MOST_DEVICE_PIXELS);
}

/** The size of the map and of its text, for as long as it stands on the page. */
function useRoom(mapRef: RefObject<HTMLElement | null>): { size?: Size; fonts?: Fonts } {
  const [size, setSize] = useState<Size>();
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
      setSize((before) => {
        return before?.width === width && before.height === height ? before : { width, height };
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
  return { size, fonts };
}

/**
 * Read once, again when the owner turns forced colours on or off, and at each return to the window:
 * the owner leaves it to take another theme, and nothing else tells of one.
 */
function useColours(mapRef: RefObject<HTMLElement | null>): MapColours | undefined {
  const [colours, setColours] = useState<MapColours>();
  useLayoutEffect(() => {
    const read = () => {
      if (!mapRef.current) return;
      const now = coloursOf(mapRef.current);
      // The same object draws nothing anew.
      setColours((before) => (JSON.stringify(before) === JSON.stringify(now) ? before : now));
    };
    read();
    const forced = window.matchMedia(FORCED_COLOURS);
    forced.addEventListener('change', read);
    window.addEventListener('focus', read);
    return () => {
      forced.removeEventListener('change', read);
      window.removeEventListener('focus', read);
    };
  }, [mapRef]);
  return colours;
}

/** A canvas knows no `var(…)`, so the stylesheet names the tokens and this reads their values. */
function coloursOf(map: HTMLElement): MapColours {
  const style = getComputedStyle(map);
  const context = document.createElement('canvas').getContext('2d');
  // Forced colours are names such as `CanvasText`. Only a canvas of the page knows them as the theme
  // has them: the pictures of the dots are made on one that belongs to no page, where dark is light.
  const colour = (name: string) => {
    const value = style.getPropertyValue(`--map-${name}`);
    // The map is then not drawn either, so nothing uses it.
    if (!context) return value;
    context.fillStyle = value;
    return context.fillStyle;
  };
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
