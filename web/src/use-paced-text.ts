import { useLayoutEffect, useRef, useState } from 'react';

// Characters a second.
const FIRST_PACE = 240;
const SLOWEST_PACE = 120;

const SECONDS_BEHIND = 0.6;
const SECONDS_TO_SPEED_UP = 0.25;
const SECONDS_TO_SLOW_DOWN = 0.6;

const DRAWING_EVERY_MILLISECONDS = 40;
const LONGEST_WAIT_MILLISECONDS = 1000;
const END_MILLISECONDS = 500;
// A word gets this long to become whole, however slow the drawings are: the server's groups come
// more than 100 ms apart.
const LAST_WORD_MILLISECONDS = 260;

const QUICK_MILLISECONDS = 50;

/** As long as `--motion-word`. */
export const FADE_MILLISECONDS = 240;

// Older browsers have no segmenter.
const segmenter =
  Intl.Segmenter === undefined ? undefined : new Intl.Segmenter(undefined, { granularity: 'word' });

/** An arriving text and how much of it was let out. Times are in milliseconds. */
export type Flow = {
  text: string;
  isArriving: boolean;
  shownLength: number;
  /** A place at or before the end of what is shown where a word begins. */
  wordStart: number;
  /** How far the pace has come. Words are let out up to here. */
  place: number;
  pace: number;
  /** When `place` and `pace` were worked out. */
  at?: number;
  /** The groups that are not all shown: where each ends in the text, and when it came. */
  groups: { end: number; at: number }[];
  /** What each drawing added: where its first word starts. */
  fading: { from: number; at: number }[];
};

export type PacedInput = {
  /** How much of the text was read from the server: it is whole at once. */
  readLength: number;
  isArriving: boolean;
};

export function startFlow(shown: string): Flow {
  const flow: Flow = {
    text: shown,
    isArriving: true,
    shownLength: 0,
    wordStart: 0,
    place: 0,
    pace: FIRST_PACE,
    groups: [],
    fading: [],
  };
  return showUpTo(flow, shown.length);
}

/**
 * Takes in the text as it is now. Shows only what does not flow. The text is looked at only every
 * `lookEvery` milliseconds, so what has a limit is due before it.
 */
export function receive(
  flow: Flow,
  input: PacedInput & { text: string },
  now: number,
  lookEvery = DRAWING_EVERY_MILLISECONDS,
): Flow {
  const { readLength, isArriving } = input;
  const text = isArriving ? withoutHalfCharacter(input.text) : input.text;
  if (!text.startsWith(flow.text)) return showUpTo({ ...flow, text, isArriving }, text.length);

  const hasGrown = text.length > flow.text.length;
  let next = flow;
  if (hasGrown || isArriving !== flow.isArriving) {
    const group = { end: text.length, at: now };
    const groups = hasGrown ? [...flow.groups, group] : flow.groups;
    next = { ...advanceTo(flow, now), text, isArriving, groups };
    if (!isArriving) {
      const milliseconds = Math.max(1, END_MILLISECONDS - 2 * lookEvery);
      const paceToEnd = ((text.length - next.place) / milliseconds) * 1000;
      next.pace = Math.max(next.pace, paceToEnd);
    }
  }
  const readEnd = Math.min(readLength, text.length);
  return readEnd > next.shownLength ? showUpTo(next, readEnd) : next;
}

/** Shows the words that are due by now. */
export function letOut(flow: Flow, now: number, lookEvery = DRAWING_EVERY_MILLISECONDS): Flow {
  const next = advanceTo(flow, now);
  const { text, shownLength, place, groups } = next;
  const longestWait = Math.max(LAST_WORD_MILLISECONDS, LONGEST_WAIT_MILLISECONDS - 2 * lookEvery);
  const overdue = groups.findLast((group) => now - group.at >= longestWait);
  const overdueEnd = overdue?.end ?? 0;

  const starts = [next.wordStart];
  let lastStart = next.wordStart;
  let isAtLastStart = true;
  for (const start of wordStarts(text, next.wordStart)) {
    if (start > place && lastStart >= overdueEnd) {
      isAtLastStart = false;
      break;
    }
    starts.push(start);
    lastStart = start;
  }

  const lastCameAt = groups.at(-1)?.at ?? now;
  const isWordOver = !next.isArriving || now - lastCameAt >= LAST_WORD_MILLISECONDS;
  const isLastWordDue = (place >= text.length && isWordOver) || lastStart < overdueEnd;
  const dueEnd = isAtLastStart && isLastWordDue ? text.length : lastStart;

  const stillFading = next.fading.filter((piece) => now - piece.at < FADE_MILLISECONDS);
  if (dueEnd <= shownLength) {
    // Each drawing costs, so without new words the fades end together.
    return stillFading.length === 0 ? { ...next, fading: [] } : next;
  }
  // What only ends a word that is already on screen does not fade.
  const from = starts.find((start) => start >= shownLength && start < dueEnd);
  return {
    ...next,
    shownLength: dueEnd,
    wordStart: lastStart,
    place: Math.max(place, dueEnd),
    groups: groups.filter((group) => group.end > dueEnd),
    fading: from === undefined ? stillFading : [...stillFading, { from, at: now }],
  };
}

function showUpTo(flow: Flow, end: number): Flow {
  const lastWordLength = /\S*$/.exec(flow.text.slice(Math.max(0, end - 100), end))?.[0].length ?? 0;
  return {
    ...flow,
    shownLength: end,
    wordStart: end - lastWordLength,
    place: Math.max(end, Math.min(flow.place, flow.text.length)),
    groups: flow.groups.filter((group) => group.end > end),
    fading: [],
  };
}

function advanceTo(flow: Flow, now: number): Flow {
  const seconds = (now - (flow.at ?? now)) / 1000;
  let pace = flow.pace;
  // The end has one even pace.
  if (flow.isArriving) {
    const waiting = flow.text.length - flow.place;
    const goal = Math.max(SLOWEST_PACE, waiting / SECONDS_BEHIND);
    const secondsToChange = goal > pace ? SECONDS_TO_SPEED_UP : SECONDS_TO_SLOW_DOWN;
    pace = goal + (pace - goal) * Math.exp(-seconds / secondsToChange);
  }
  const place = Math.min(flow.text.length, flow.place + pace * seconds);
  return { ...flow, pace, place, at: now };
}

// A group can end between the two halves of an emoji.
function withoutHalfCharacter(text: string): string {
  return /[\uD800-\uDBFF]$/.test(text) ? text.slice(0, -1) : text;
}

/**
 * Where the words after the one at `from` start. Marks and blanks belong to the word before them,
 * but marks after a blank, as in `**bold**`, to the word they open. The end counts after a blank.
 */
function* wordStarts(text: string, from: number): Generator<number> {
  const rest = text.slice(from);
  let isFirst = true;
  let isAfterBlank = true;
  let isAfterOpening = false;
  // The marks since the last word.
  let marks = '';
  for (const { segment, index, isWordLike } of segmentsOf(rest)) {
    if (/^\s/.test(segment)) {
      isAfterBlank = true;
      continue;
    }
    // Only Markdown stands between the two parts of `**bold**ly`, and it will not show.
    const goesOn = isAfterOpening || /^[\\*_~`]+$/.test(marks);
    if (!isFirst && (isAfterBlank || (isWordLike && !goesOn))) yield from + index;
    isAfterOpening = !isWordLike && (isAfterBlank || isAfterOpening);
    marks = isWordLike ? '' : marks + segment;
    isFirst = false;
    isAfterBlank = false;
  }
  const hasNoBlanks = segmenter === undefined && !/\s/.test(text);
  if (!isFirst && (isAfterBlank || hasNoBlanks)) yield text.length;
}

function segmentsOf(
  text: string,
): Iterable<{ segment: string; index: number; isWordLike?: boolean | undefined }> {
  if (segmenter) return segmenter.segment(text);
  const parts = Array.from(text.matchAll(/\s+|\S+/g));
  return parts.map((part) => ({ segment: part[0], index: part.index, isWordLike: true }));
}

type Drawn = { shown: string; newFrom: number[] };

/**
 * Lets an arriving text out word by word at an even pace. `newFrom` is where each piece that still
 * fades starts. After each drawing the next one waits for the longer of 40 ms and twice the time it
 * took, so the page can answer to a press in between. Text that does not flow is shown at once, and
 * waits only after a slow drawing.
 */
export function usePacedText(text: string, input: PacedInput & { endsAtOnce: boolean }): Drawn {
  const { readLength, isArriving, endsAtOnce } = input;
  const [drawn, setDrawn] = useState<Drawn>(() => {
    return { shown: endsAtOnce ? text : text.slice(0, readLength), newFrom: [] };
  });
  const flowNow = useRef<Flow>(undefined);
  const drawing = useRef<{ startedAt?: number; milliseconds: number; endedAt: number }>({
    milliseconds: 0,
    endedAt: -Infinity,
  });
  const wasAtOnce = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs when a new text was drawn.
  useLayoutEffect(() => {
    const { startedAt } = drawing.current;
    if (startedAt === undefined) return;
    const endedAt = performance.now();
    drawing.current = { milliseconds: endedAt - startedAt, endedAt };
  }, [drawn]);

  useLayoutEffect(() => {
    const now = performance.now();
    const arrived = { text, readLength, isArriving };
    const { milliseconds, endedAt } = drawing.current;
    const waitAfterDrawing = Math.max(DRAWING_EVERY_MILLISECONDS, 2 * milliseconds);
    const lookEvery = waitAfterDrawing + milliseconds;
    let flow = receive(flowNow.current ?? startFlow(drawn.shown), arrived, now, lookEvery);
    const isAtOnce = endsAtOnce || document.visibilityState === 'hidden';
    const beginsAtOnce = isAtOnce && !wasAtOnce.current;
    wasAtOnce.current = isAtOnce;
    if (isAtOnce) flow = showUpTo(flow, flow.text.length);
    flowNow.current = flow;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const hasToDraw = () => {
      const isShown = flow.text.slice(0, flow.shownLength) === drawn.shown;
      return !isShown || flow.fading.length !== drawn.newFrom.length;
    };
    const draw = () => {
      drawing.current.startedAt = performance.now();
      setDrawn({
        shown: flow.text.slice(0, flow.shownLength),
        newFrom: flow.fading.map((piece) => piece.from),
      });
    };
    const letOutAfter = (wait: number) => {
      timer = setTimeout(() => {
        flow = letOut(flow, performance.now(), lookEvery);
        flowNow.current = flow;
        if (hasToDraw()) draw();
        else letOutAfter(DRAWING_EVERY_MILLISECONDS);
      }, wait);
    };
    const showAll = () => {
      flow = showUpTo(flow, flow.text.length);
      flowNow.current = flow;
      if (hasToDraw()) draw();
    };

    const slowWait = milliseconds < QUICK_MILLISECONDS ? 0 : endedAt + 2 * milliseconds - now;
    const isFlowing = flow.shownLength < flow.text.length || flow.fading.length > 0;
    if (hasToDraw()) {
      if (beginsAtOnce || slowWait <= 0) draw();
      else letOutAfter(slowWait);
    } else if (isFlowing) {
      letOutAfter(Math.max(0, endedAt + waitAfterDrawing - now));
    }

    // A hidden tab can hold a timer back for a minute.
    document.addEventListener('visibilitychange', showAll);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', showAll);
    };
  }, [text, readLength, isArriving, endsAtOnce, drawn]);

  return drawn;
}
