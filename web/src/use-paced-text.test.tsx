import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { type Flow, letOut, receive, startFlow, usePacedText } from './use-paced-text.ts';

const WORDS = 'The red kite glides over the hill, and nobody on the path looks up at it. ';

function textOf(characters: number): string {
  return WORDS.repeat(Math.ceil(characters / WORDS.length)).slice(0, characters);
}

type Drawing = { at: number; shown: string; newFrom: number[] };
type Group = { at: number; text: string };

// Lets the groups flow on a made-up clock that looks every 40 ms, as the page does at most.
function play(groups: Group[], input: { endAt?: number; until?: number } = {}): Drawing[] {
  const { endAt = Infinity, until = 6000 } = input;
  const drawings: Drawing[] = [];
  let flow: Flow = startFlow('');
  let text = '';
  for (let now = 0; now <= until; now += 10) {
    const arrived = groups.filter((group) => group.at === now).map((group) => group.text);
    text += arrived.join('');
    flow = receive(flow, { text, readLength: 0, isArriving: now < endAt }, now);
    if (now % 40 !== 0) continue;
    const before = flow.shownLength;
    flow = letOut(flow, now);
    if (flow.shownLength === before) continue;
    const newFrom = flow.fading.map((piece) => piece.from);
    drawings.push({ at: now, shown: text.slice(0, flow.shownLength), newFrom });
  }
  return drawings;
}

function steadyStream(charactersASecond: number, seconds: number): Group[] {
  const size = charactersASecond / 10;
  const text = textOf(charactersASecond * seconds);
  return Array.from({ length: seconds * 10 }, (_, index) => ({
    at: index * 100,
    text: text.slice(index * size, (index + 1) * size),
  }));
}

// When each length was on screen, counted from when it arrived.
function longestWait(groups: Group[], drawings: Drawing[]): number {
  let end = 0;
  let longest = 0;
  for (const group of groups) {
    end += group.text.length;
    const shownAt = drawings.find((drawing) => drawing.shown.length >= end)?.at ?? Infinity;
    longest = Math.max(longest, shownAt - group.at);
  }
  return longest;
}

function addedBy(drawings: Drawing[]): number[] {
  return drawings.map((drawing, index) => {
    return drawing.shown.length - (drawings[index - 1]?.shown.length ?? 0);
  });
}

describe('the pace', () => {
  test('a short reply in five groups comes in many small drawings', () => {
    const text = textOf(290);
    const groups = [0, 1, 2, 3, 4].map((index) => ({
      at: index * 150,
      text: text.slice(index * 58, (index + 1) * 58),
    }));
    const drawings = play(groups, { endAt: 610 });
    expect(drawings.length).toBeGreaterThan(18);
    expect(Math.max(...addedBy(drawings))).toBeLessThan(25);
    expect(drawings.at(-1)?.shown).toBe(text);
  });

  test.each([200, 400, 900])('a steady stream of %i characters a second is even', (speed) => {
    const drawings = play(steadyStream(speed, 6), { until: 6000 });
    // How much each fifth of a second adds, once the pace has found the stream's.
    const lengthAt = (at: number) => drawings.findLast((one) => one.at <= at)?.shown.length ?? 0;
    for (let at = 3000; at < 5800; at += 200) {
      const added = lengthAt(at + 200) - lengthAt(at);
      expect(added).toBeGreaterThan(speed / 5 - 20);
      expect(added).toBeLessThan(speed / 5 + 20);
    }
    const behind = (speed * 5.8 - lengthAt(5800)) / speed;
    expect(behind).toBeGreaterThan(0.4);
    expect(behind).toBeLessThan(0.75);
  });

  test('it starts at 240 characters a second', () => {
    const shown = play([{ at: 0, text: textOf(140) }]).findLast((one) => one.at <= 200)?.shown;
    expect(shown?.length).toBeGreaterThan(35);
    expect(shown?.length).toBeLessThan(55);
  });

  test('it never falls under 120 characters a second', () => {
    const drawings = play([{ at: 0, text: textOf(148) }]);
    expect(drawings.at(-1)?.shown).toHaveLength(148);
    expect(drawings.at(-1)?.at).toBeLessThanOrEqual(1000);
    expect(drawings.at(-1)?.at).toBeGreaterThan(600);
  });

  test.each([
    ['a steady stream', steadyStream(900, 3)],
    ['a burst of 2,000', [{ at: 0, text: textOf(2000) }]],
    ['a burst in the middle', [...steadyStream(100, 2), { at: 2000, text: textOf(2000) }]],
    ['one long word', [{ at: 0, text: 'a'.repeat(3000) }]],
    [
      'a word that never ends',
      Array.from({ length: 40 }, (_, at) => ({ at: at * 100, text: 'abc' })),
    ],
  ])('no character waits longer than 1 s: %s', (_, groups) => {
    expect(longestWait(groups, play(groups))).toBeLessThanOrEqual(1000);
  });

  test('when the reply ends by itself, the rest comes evenly within 500 ms', () => {
    const drawings = play([{ at: 0, text: textOf(600) }], { endAt: 100 });
    const last = drawings.at(-1);
    expect(last?.shown).toBe(textOf(600));
    expect(last?.at).toBeLessThanOrEqual(600);
    expect(last?.at).toBeGreaterThan(400);
    const added = addedBy(drawings.filter((one) => one.at > 120));
    expect(Math.max(...added.slice(1))).toBeLessThan(80);
  });

  test('when drawings take longer than the end may, the next look shows the rest', () => {
    const text = textOf(600);
    let flow = receive(startFlow(''), { text, readLength: 0, isArriving: true }, 0);
    flow = receive(flow, { text, readLength: 0, isArriving: false }, 10, 600);
    expect(letOut(flow, 20, 600).shownLength).toBe(600);
  });

  test('a pause of minutes does not let the next group out in one go', () => {
    const groups = [
      { at: 0, text: textOf(74) },
      { at: 180_000, text: textOf(74) },
    ];
    const drawings = play(groups, { until: 182_000 }).filter((one) => one.at >= 180_000);
    expect(drawings.length).toBeGreaterThan(6);
    expect(drawings.at(-1)?.shown).toBe(textOf(148));
  });
});

describe('where it is cut', () => {
  // The places a reader would call the start of a word, by the same rules as the browser's.
  function boundaries(text: string): Set<number> {
    const segments = new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text);
    return new Set([...Array.from(segments, (segment) => segment.index), text.length]);
  }

  test.each([
    ['English', "Don't cut 3.14, e-mail or it's late. "],
    ['emoji', 'A family 👨‍👩‍👧‍👦 and a flag 🇮🇳 and 👍🏽 thumbs up. '],
    ['combined letters', 'Cafe\u0301 au lait, nai\u0308ve re\u0301sume\u0301 here. '],
    ['Thai', 'ภาษาไทยไม่มีช่องว่างระหว่างคำแต่ก็ยังอ่านได้ง่ายมาก'],
    ['Chinese', '红色的风筝在山上滑翔，路上没有人抬头看它。'],
  ])('never inside a word, an emoji or a combined letter: %s', (_, sentence) => {
    const text = sentence.repeat(6);
    const drawings = play([{ at: 0, text }], { endAt: 0 });
    const allowed = boundaries(text);
    expect(drawings.length).toBeGreaterThan(5);
    for (const { shown, newFrom } of drawings) {
      expect(text.startsWith(shown)).toBe(true);
      expect(allowed.has(shown.length), JSON.stringify(shown)).toBe(true);
      for (const from of newFrom) expect(allowed.has(from)).toBe(true);
    }
    expect(drawings.at(-1)?.shown).toBe(text);
  });

  test('a word that arrives in two groups is shown once it is whole', () => {
    const drawings = play([
      { at: 0, text: 'Lee' },
      { at: 100, text: 'ks are gre' },
      { at: 200, text: 'en.' },
    ]);
    for (const { shown } of drawings) {
      expect(['Leeks ', 'Leeks are ', 'Leeks are green.']).toContain(shown);
    }
    expect(drawings.at(-1)?.shown).toBe('Leeks are green.');
  });

  test('an apostrophe or a point at the end can still belong to the word', () => {
    const drawings = play([
      { at: 0, text: "I don'" },
      { at: 100, text: 't pay 3.' },
      { at: 200, text: '14 now' },
    ]);
    const shown = drawings.map((drawing) => drawing.shown);
    expect(shown).not.toContain("I don'");
    expect(shown).not.toContain("I don't pay 3.");
  });

  test('the last word waits at most 300 ms, and what is added to it later does not fade', () => {
    const drawings = play([
      { at: 0, text: 'one Lee' },
      { at: 1000, text: 'ks two' },
    ]);
    const partial = drawings.find((drawing) => drawing.shown === 'one Lee');
    expect(partial?.at).toBeGreaterThan(200);
    expect(partial?.at).toBeLessThanOrEqual(300);
    const later = drawings.filter((drawing) => drawing.at >= 1000);
    expect(later[0]?.newFrom).toEqual([]);
    expect(later.at(-1)?.newFrom).toEqual(['one Leeks '.length]);
  });

  // Looks so often that every place where the text can be cut is seen.
  function everyCut(text: string): string[] {
    let flow = receive(startFlow(''), { text, readLength: 0, isArriving: true }, 0);
    const shown = new Set<string>();
    for (let now = 0; now < 1000; now += 1) {
      const before = flow.shownLength;
      flow = letOut(flow, now);
      shown.add(text.slice(before, flow.shownLength));
    }
    shown.delete('');
    return [...shown];
  }

  test('marks before a word come with it, and Markdown inside one does not cut it', () => {
    const text = 'so **bold**ly said ("yes") - a\\_b *c/d* now';
    const cuts = ['so ', '**bold**ly ', 'said ', '("yes") ', '- ', 'a\\_b ', '*c/', 'd* ', 'now'];
    expect(everyCut(text)).toEqual(cuts);
  });

  test('blank lines come with a word, never alone', () => {
    const drawings = play([
      { at: 0, text: 'one ' },
      { at: 100, text: '\n\ntwo ' },
    ]);
    const shown = drawings.map((drawing) => drawing.shown);
    expect(shown).toEqual(['one ', 'one \n\ntwo ']);
  });

  test('the last word of a reply that has ended is not held back', () => {
    expect(play([{ at: 0, text: 'Yes.' }], { endAt: 0 })[0]).toMatchObject({ at: 40 });
  });

  test('a reply that ends when only its last word waits shows it at the next look', () => {
    let flow = receive(startFlow(''), { text: 'Leeks', readLength: 0, isArriving: true }, 0);
    flow = receive(flow, { text: 'Leeks', readLength: 0, isArriving: false }, 80, 2100);
    expect(letOut(flow, 90, 2100).shownLength).toBe(5);
  });

  test('a long last word keeps to the pace too', () => {
    const drawings = play([{ at: 0, text: `one ${'a'.repeat(150)}` }]);
    expect(drawings.at(-1)?.at).toBeGreaterThan(500);
  });

  test('what was shown before its word was whole does not hurry what comes later', () => {
    const later = { at: 1000, text: 'k'.repeat(60) };
    const drawings = play([{ at: 0, text: 'one Lee' }, later]);
    expect(drawings.find((drawing) => drawing.at >= 1000)?.at).toBeGreaterThanOrEqual(1240);

    let flow = receive(startFlow(''), { text: 'Lee', readLength: 0, isArriving: true }, 0);
    flow = receive(flow, { text: 'Lee', readLength: 3, isArriving: true }, 100);
    const text = `Lee${later.text}`;
    flow = receive(flow, { text, readLength: 3, isArriving: true }, 1000);
    expect(letOut(flow, 1040).shownLength).toBe(3);
  });

  test('after a long word was let out at once, the next words flow on', () => {
    const drawings = play([
      { at: 0, text: 'a'.repeat(800) },
      { at: 930, text: ' and more ' },
    ]);
    expect(drawings.at(-1)?.at).toBeLessThanOrEqual(1000);
  });

  test('half of a character at the end of a group is not shown', () => {
    const drawings = play([
      { at: 0, text: 'one \ud83d' },
      { at: 1000, text: '\ude00' },
    ]);
    expect(drawings.map((drawing) => drawing.shown)).toEqual(['one ', 'one 😀']);
  });

  test('random groups lose, double and reorder nothing', () => {
    const pick = numbersFrom(109);
    const parts = [
      'word ',
      'an',
      "'t ",
      '  \n\n',
      '👨‍👩‍👧 ',
      '**',
      '- ',
      'ไทยไม่มี',
      '山上没有',
      'e\u0301',
      '3.1',
    ];
    for (let count = 0; count < 100; count += 1) {
      const groups: Group[] = [];
      let at = 0;
      for (let left = 1 + pick(12); left > 0; left -= 1) {
        const pieces = Array.from({ length: 1 + pick(6) }, () => parts[pick(parts.length)]);
        groups.push({ at, text: pieces.join('') });
        at += pick(60) * 10;
      }
      const text = groups.map((group) => group.text).join('');
      const drawings = play(groups, { endAt: at, until: at + 600 });
      let before = 0;
      for (const { shown, newFrom } of drawings) {
        expect(text.startsWith(shown)).toBe(true);
        expect(shown.length).toBeGreaterThan(before);
        expect(newFrom).toEqual([...new Set(newFrom)].sort((one, other) => one - other));
        before = shown.length;
      }
      expect(drawings.at(-1)?.shown).toBe(text);
      expect(longestWait(groups, drawings)).toBeLessThanOrEqual(1000);
    }
  });

  test('without Intl.Segmenter it is cut after a blank, and a text without blanks flows', async () => {
    vi.resetModules();
    vi.stubGlobal('Intl', Object.create(Intl, { Segmenter: { value: undefined } }));
    const plain = await import('./use-paced-text.ts');
    vi.unstubAllGlobals();
    const shownOf = (text: string) => {
      let flow = plain.receive(plain.startFlow(''), { text, readLength: 0, isArriving: true }, 0);
      const shown: string[] = [];
      for (let now = 40; now <= 200; now += 40) {
        flow = plain.letOut(flow, now);
        shown.push(text.slice(0, flow.shownLength));
      }
      return shown;
    };
    for (const shown of shownOf('one-two three, four five')) expect(shown).toMatch(/^$| $/);
    expect(shownOf('one-two three, four five').at(-1)).toBe('one-two three, four ');
    expect(shownOf('ภาษาไทยไม่มีช่องว่าง').at(-1)).toBe('ภาษาไทยไม่มีช่องว่าง');
  });
});

// The same numbers in every run (mulberry32).
function numbersFrom(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
}

describe('on the page', () => {
  type Input = { text: string; readLength: number; isArriving: boolean; endsAtOnce: boolean };
  type Shown = { startedAt: number; endedAt: number; shown: string };

  const flowing = { readLength: 0, isArriving: true, endsAtOnce: false };
  let drawingMilliseconds = 0;
  let visibility: DocumentVisibilityState = 'visible';

  beforeEach(() => {
    drawingMilliseconds = 0;
    visibility = 'visible';
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function show(input: Input) {
    const drawings: Shown[] = [];
    let drawn: string | undefined;
    const hook = renderHook(
      ({ text, ...rest }: Input) => {
        const result = usePacedText(text, rest);
        if (result.shown !== drawn) {
          const startedAt = performance.now();
          if (drawn !== undefined) vi.advanceTimersByTime(drawingMilliseconds);
          drawings.push({ startedAt, endedAt: performance.now(), shown: result.shown });
          drawn = result.shown;
        }
        return result;
      },
      { initialProps: input },
    );
    return { ...hook, drawings };
  }

  function pass(milliseconds: number) {
    for (let passed = 0; passed < milliseconds; passed += 5) {
      act(() => vi.advanceTimersByTime(5));
    }
  }

  function changeVisibility(state: DocumentVisibilityState) {
    visibility = state;
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
  }

  test.each([5, 45, 700])('after a drawing of %i ms the next waits long enough', (milliseconds) => {
    drawingMilliseconds = milliseconds;
    const text = textOf(6000);
    const { drawings, rerender } = show({ ...flowing, text: '' });
    for (let length = 60; length <= text.length; length += 60) {
      rerender({ ...flowing, text: text.slice(0, length) });
      pass(100);
    }
    // The end does not shorten the wait.
    rerender({ ...flowing, text, isArriving: false });
    pass(2500);
    expect(drawings.length).toBeGreaterThan(4);
    // The first one is the empty reply.
    for (const [index, drawing] of drawings.slice(2).entries()) {
      const wait = drawing.startedAt - (drawings[index + 1]?.endedAt ?? Infinity);
      expect(wait).toBeGreaterThanOrEqual(Math.max(40, 2 * milliseconds));
    }
    expect(drawings.at(-1)?.shown).toBe(text);
  });

  test.each([5, 30, 45])('drawings of %i ms keep the limits of 1 s and 500 ms', (milliseconds) => {
    drawingMilliseconds = milliseconds;
    const text = textOf(6000);
    const { drawings, rerender } = show({ ...flowing, text: '' });
    const groups: { end: number; at: number }[] = [];
    // A little at first, then much at once: the pace has to catch up.
    for (let end = 10; end < text.length; end += groups.length < 10 ? 10 : 390) {
      groups.push({ end, at: performance.now() });
      rerender({ ...flowing, text: text.slice(0, end) });
      pass(100);
    }
    const endedAt = performance.now();
    rerender({ ...flowing, text, isArriving: false });
    pass(1500);

    const shownAt = (end: number) => {
      return drawings.find((drawing) => drawing.shown.length >= end)?.endedAt ?? Infinity;
    };
    expect(Math.max(...groups.map(({ end, at }) => shownAt(end) - at))).toBeLessThanOrEqual(1000);
    expect(shownAt(text.length) - endedAt).toBeLessThanOrEqual(500);
  });

  test.each([5, 30, 45])('drawings of %i ms let a burst out within 1 s', (milliseconds) => {
    drawingMilliseconds = milliseconds;
    const text = textOf(4000);
    for (let offset = 0; offset < 150; offset += 25) {
      const { drawings, rerender, unmount } = show({ ...flowing, text: textOf(60) });
      pass(300 + offset);
      const cameAt = performance.now();
      rerender({ ...flowing, text });
      pass(1500);
      const last = drawings.at(-1);
      expect(last?.shown).toBe(text);
      expect((last?.endedAt ?? Infinity) - cameAt).toBeLessThanOrEqual(1000);
      unmount();
    }
  });

  test.each([45, 200])('drawings of %i ms cut no word that is arriving', (milliseconds) => {
    drawingMilliseconds = milliseconds;
    for (let offset = 0; offset < 700; offset += 50) {
      const { drawings, rerender, unmount } = show({ ...flowing, text: '' });
      rerender({ ...flowing, text: 'one two ' });
      pass(offset);
      rerender({ ...flowing, text: 'one two thr' });
      pass(150);
      rerender({ ...flowing, text: 'one two three' });
      pass(offset);
      rerender({ ...flowing, text: 'one two three', isArriving: false });
      pass(1500);
      expect(drawings.map((drawing) => drawing.shown)).not.toContain('one two thr');
      expect(drawings.at(-1)?.shown).toBe('one two three');
      unmount();
    }
  });

  test('a quick drawing is followed by the next after 40 ms', () => {
    drawingMilliseconds = 5;
    const { drawings } = show({ ...flowing, text: textOf(400) });
    pass(500);
    const waits = drawings.slice(2).map((drawing, index) => {
      return drawing.startedAt - (drawings[index + 1]?.endedAt ?? 0);
    });
    expect(Math.min(...waits)).toBeGreaterThanOrEqual(40);
    expect(Math.min(...waits)).toBeLessThanOrEqual(45);
  });

  test('groups that come faster than drawings do not hold the text back', () => {
    const text = textOf(200);
    const { result, rerender } = show({ ...flowing, text: '' });
    for (let length = 1; length <= text.length; length += 1) {
      rerender({ ...flowing, text: text.slice(0, length) });
      pass(10);
    }
    expect(result.current.shown.length).toBeGreaterThan(80);
  });

  test.each([5, 700])('Stop, a failure and a lost connection show all at once: %i ms', (each) => {
    const text = textOf(900);
    const { result, rerender } = show({ ...flowing, text });
    pass(200);
    drawingMilliseconds = each;
    pass(100);
    expect(result.current.shown).not.toBe(text);
    rerender({ ...flowing, text, endsAtOnce: true });
    expect(result.current).toEqual({ shown: text, newFrom: [] });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('text that comes while the connection is lost is there at once', () => {
    const { result, rerender } = show({ ...flowing, text: 'one two', endsAtOnce: true });
    expect(result.current.shown).toBe('one two');
    rerender({ ...flowing, text: 'one two thr', endsAtOnce: true });
    expect(result.current).toEqual({ shown: 'one two thr', newFrom: [] });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a tab that gets hidden shows all at once, and then what comes, with no timer', () => {
    const text = textOf(900);
    const { result, rerender } = show({ ...flowing, text });
    pass(200);
    expect(result.current.shown).not.toBe(text);
    changeVisibility('hidden');
    expect(result.current).toEqual({ shown: text, newFrom: [] });
    expect(vi.getTimerCount()).toBe(0);
    rerender({ ...flowing, text: `${text} and more` });
    expect(result.current).toEqual({ shown: `${text} and more`, newFrom: [] });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a tab that is seen again shows what waited, and only new text flows', () => {
    visibility = 'hidden';
    drawingMilliseconds = 700;
    const { result, rerender } = show({ ...flowing, text: 'one' });
    rerender({ ...flowing, text: 'one two' });
    drawingMilliseconds = 0;
    changeVisibility('visible');
    expect(result.current).toEqual({ shown: 'one two', newFrom: [] });
    rerender({ ...flowing, text: `one two ${textOf(300)}` });
    expect(result.current.shown).toBe('one two');
    pass(200);
    expect(result.current.newFrom[0]).toBe('one two '.length);
  });

  test('text read from the server is whole at once, and only new text flows', () => {
    const read = textOf(500);
    const { result, rerender } = show({ ...flowing, text: read, readLength: read.length });
    expect(result.current).toEqual({ shown: read, newFrom: [] });
    const text = `${read}New words come now.`;
    rerender({ ...flowing, text, readLength: read.length });
    expect(result.current.shown).toBe(read);
    pass(60);
    expect(result.current.shown).not.toBe(text);
    pass(400);
    expect(result.current.shown).toBe(text);
  });

  test('after a reconnect the text read again is whole at once, and only new text flows', () => {
    const { result, rerender } = show({ ...flowing, text: textOf(300) });
    pass(300);
    const read = textOf(900);
    rerender({ ...flowing, text: `${read}and more`, readLength: read.length });
    expect(result.current).toEqual({ shown: read, newFrom: [] });
    pass(400);
    expect(result.current.shown).toBe(`${read}and more`);
  });

  test.each([
    ['gets shorter than what is shown', textOf(20)],
    ['gets shorter than what arrived', textOf(200)],
    ['changes before its end', `${textOf(200)}something else`],
  ])('a text that %s shows whole at once with no fade', (_, changed) => {
    const { result, rerender } = show({ ...flowing, text: textOf(300) });
    pass(300);
    expect(result.current.shown.length).toBeGreaterThan(20);
    expect(result.current.shown.length).toBeLessThan(200);
    expect(result.current.newFrom).not.toEqual([]);
    rerender({ ...flowing, text: changed });
    expect(result.current).toEqual({ shown: changed, newFrom: [] });
  });

  test('new words fade for 240 ms, then nothing is left running', () => {
    const text = 'one two three ';
    const { result } = show({ ...flowing, text });
    pass(100);
    expect(result.current).toEqual({ shown: text, newFrom: [0, 8] });
    // The first fade is over by now, and ends together with the second.
    pass(200);
    expect(result.current.newFrom).toEqual([0, 8]);
    pass(50);
    expect(result.current).toEqual({ shown: text, newFrom: [] });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('leaving the page ends it, also when React runs effects twice', () => {
    const removed = vi.spyOn(document, 'removeEventListener');
    const added = vi.spyOn(document, 'addEventListener');
    const input = { ...flowing, text: textOf(300) };
    const page = renderHook(({ text, ...rest }: Input) => usePacedText(text, rest), {
      initialProps: input,
      reactStrictMode: true,
    });
    pass(200);
    expect(page.result.current.shown.length).toBeGreaterThan(30);
    expect(page.result.current.shown.length).toBeLessThan(70);
    expect(vi.getTimerCount()).toBe(1);
    page.unmount();
    expect(vi.getTimerCount()).toBe(0);
    const ofPage = (call: unknown[]) => call[0] === 'visibilitychange';
    expect(removed.mock.calls.filter(ofPage)).toHaveLength(added.mock.calls.filter(ofPage).length);
  });

  describe('a text that is whole at once', () => {
    const whole = (text: string): Input => {
      return { text, readLength: text.length, isArriving: false, endsAtOnce: false };
    };

    test('is shown at once when it is quick to draw', () => {
      drawingMilliseconds = 49;
      const { result, rerender } = show(whole('one'));
      for (const text of ['one two', 'one two three']) {
        rerender(whole(text));
        expect(result.current).toEqual({ shown: text, newFrom: [] });
      }
    });

    test('waits twice as long as a slow drawing took, and then shows the newest text', () => {
      drawingMilliseconds = 100;
      const { result, rerender } = show(whole('one'));
      rerender(whole('two'));
      expect(result.current.shown).toBe('two');
      rerender(whole('three'));
      pass(150);
      rerender(whole('four'));
      act(() => vi.advanceTimersByTime(49));
      expect(result.current.shown).toBe('two');
      act(() => vi.advanceTimersByTime(1));
      expect(result.current.shown).toBe('four');
    });
  });
});
