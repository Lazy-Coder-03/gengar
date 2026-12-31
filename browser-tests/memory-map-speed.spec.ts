import { type CDPSession, expect, type Page } from '@playwright/test';
import { placeOf, topicDirections, topicOf, toScreen } from '../web/src/map-layout.ts';
import { nextDrawnFrame, test } from './page-test.ts';

const PROCESSOR_SLOWED = 4; // times, as a phone that is some years old
const TOPICS = ['Tea', 'Garden', 'Work', 'Books', 'Balcony', 'Music', 'Bus', 'Cooking', 'Health'];
const KINDS = ['preference', 'decision', 'project', 'person', 'plan'];

/** Invented, and the same at each call. Every 20th is pinned, and every 10th has no topic. */
function memoryRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: String(index + 1),
    placeId: String(index + 1),
    text: `Waters bed ${index + 1} on dry days${', and in the evening too'.repeat(index % 6)}`,
    kind: KINDS[index % 5] ?? '',
    topics:
      index % 10 === 9 ? [] : [TOPICS[index % 9] ?? '', TOPICS[(index * 5 + 1) % 9] ?? '', 'Home'],
    strength: index % 20 === 0 ? 1 : ((index * 37) % 97) / 100,
    isPinned: index % 20 === 0,
    createdAt: new Date(Date.UTC(2025, 0, 5) + index * 3_600_000).toISOString(),
    linkedIds: index % 4 === 0 && index > 4 ? [String(index), String(index - 3)] : [],
  }));
}

/** Notes when the memories are there, when the first rows are drawn, and each drawing of the map. */
function noteTimes() {
  const times = { answer: 0, rows: 0, dots: 0 };
  Object.assign(window, { times });
  const read = window.fetch;
  window.fetch = async (...request) => {
    const answer = await read(...request);
    if (answer.url.endsWith('/api/memories')) times.answer = performance.now();
    return answer;
  };
  const { clearRect, drawImage } = CanvasRenderingContext2D.prototype;
  CanvasRenderingContext2D.prototype.clearRect = function note(...area) {
    performance.mark('map drawn');
    clearRect.apply(this, area);
  };
  // Each dot at rest is the copy of a picture.
  CanvasRenderingContext2D.prototype.drawImage = function note(...picture: unknown[]) {
    times.dots += 1;
    Reflect.apply(drawImage, this, picture);
  };
  const rows = new MutationObserver(() => {
    if (!document.querySelector('.memory-list-link')) return;
    rows.disconnect();
    // The message comes once the frame of these rows is laid out and drawn.
    requestAnimationFrame(() => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        times.rows = performance.now();
      };
      port2.postMessage('drawn');
    });
  });
  rows.observe(document, { childList: true, subtree: true });
}

function readTimes(page: Page) {
  return page.evaluate(() => {
    return Reflect.get(window, 'times') as { answer: number; rows: number; dots: number };
  });
}

/** Answers for the server, so that no memory is written anywhere. */
async function openSlowed(page: Page, address: string, count: number) {
  await page.addInitScript(noteTimes);
  await page.route('**/api/memories', (route) =>
    route.fulfill({ json: { memories: memoryRows(count), count } }),
  );
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('Emulation.setCPUThrottlingRate', { rate: PROCESSOR_SLOWED });
  await page.goto(address);
  return devtools;
}

async function openMap(page: Page, count: number) {
  const devtools = await openSlowed(page, '/memories/map', count);
  await expect(page.locator('.memory-map-name').first()).toBeVisible();
  await page.evaluate(async () => {
    await Promise.all(document.getAnimations().map(({ finished }) => finished));
  });
  await nextDrawnFrame(page);
  const box = await page.locator('.memory-map').boundingBox();
  if (!box) throw new Error('No map');
  return { devtools, box };
}

type Finger = { x: number; y: number };
type TraceEvent = { name: string; ts: number; dur?: number }; // in microseconds
type Frame = { start: number; took: number; drawings: number }; // in milliseconds

/**
 * The frames that drew the map while fingers moved for 5 s along the way that `fingersAt` gives. The
 * browser itself tells how long the page worked for each: its script, the layout and the drawing.
 */
async function framesUnder(
  page: Page,
  devtools: CDPSession,
  fingersAt: (seconds: number) => Finger[],
): Promise<Frame[]> {
  const touch = (type: 'touchStart' | 'touchMove', fingers: Finger[]) =>
    devtools.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: fingers.map((finger, id) => ({ ...finger, id })),
    });
  const browser = page.context().browser();
  if (!browser) throw new Error('No browser');
  await touch('touchStart', fingersAt(0));
  await browser.startTracing(page, { categories: ['cc', 'blink.user_timing'] });
  const start = performance.now();
  const moves: Promise<unknown>[] = [];
  for (let seconds = 0; seconds < 5; seconds = (performance.now() - start) / 1000) {
    // Not awaited one by one, because a hand does not wait for the page.
    moves.push(touch('touchMove', fingersAt(seconds)));
    await new Promise((resolve) => setTimeout(resolve, 8));
  }
  await Promise.all(moves);
  const trace = await browser.stopTracing();
  await devtools.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

  const events: TraceEvent[] = JSON.parse(trace.toString()).traceEvents;
  const drawn = events.filter(({ name }) => name === 'map drawn').map(({ ts }) => ts);
  return events
    .filter(({ name }) => name === 'ProxyMain::BeginMainFrame')
    .map(({ ts, dur = 0 }) => ({
      start: ts / 1000,
      took: dur / 1000,
      drawings: drawn.filter((at) => at >= ts && at <= ts + dur).length,
    }))
    .filter(({ drawings }) => drawings > 0)
    .toSorted((one, other) => one.start - other.start);
}

/** So long at most took 95 % of them. */
function percentile95(times: number[]): number {
  const inOrder = times.toSorted((one, other) => one - other);
  return inOrder[Math.ceil(inOrder.length * 0.95) - 1] ?? Number.POSITIVE_INFINITY;
}

// What else runs on the machine can only lengthen a time, so the page may show anew what it can do.
test.describe.configure({ retries: 2 });

test.beforeEach(() => {
  test.skip(test.info().project.name !== 'phone', 'The speed of a phone');
});

test('500 memories move smoothly on a slow phone', async ({ page }) => {
  const { devtools, box } = await openMap(page, 500);
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const ways = {
    // Round in a circle, twice a second about as fast as a hand goes.
    moving: (seconds: number) => [
      { x: middle.x + 90 * Math.cos(seconds * 6), y: middle.y + 90 * Math.sin(seconds * 6) },
    ],
    // From the whole map to six times and back, about once in two seconds.
    zooming: (seconds: number) => {
      const apart = 25 * 6 ** ((1 - Math.cos(seconds * 3)) / 2);
      return [-1, 1].map((side) => ({ x: middle.x + side * apart, y: middle.y }));
    },
  };
  for (const [name, way] of Object.entries(ways)) {
    const dotsBefore = (await readTimes(page)).dots;
    const frames = await framesUnder(page, devtools, way);
    const dots = (await readTimes(page)).dots - dotsBefore;
    const took = frames.map((frame) => frame.took);
    const percentile = percentile95(took);
    const apart = percentile95(
      frames.slice(1).map(({ start }, index) => start - (frames[index]?.start ?? start)),
    );
    console.log(
      `500 memories, ${name}: 95th percentile ${percentile.toFixed(1)} ms, slowest ${Math.max(...took).toFixed(1)} ms of ${frames.length} frames in 5 s, 95 % within ${apart.toFixed(1)} ms after the one before`,
    );
    // The map followed the fingers, and drew no frame twice.
    expect(frames.length).toBeGreaterThan(50);
    expect(frames.filter(({ drawings }) => drawings > 1)).toEqual([]);
    console.log(`500 memories, ${name}: ${Math.round(dots / frames.length)} dots in a drawing`);
    // Zoomed in, most of them are out of sight.
    expect(dots / frames.length).toBeGreaterThan(name === 'moving' ? 400 : 150);
    // Any other computer can be slower than the limit allows, and only prints its time.
    if (process.env.CI) expect(percentile).toBeLessThan(33);
  }
});

async function timeToRows(page: Page, count: number): Promise<number> {
  await openSlowed(page, '/memories/list', count);
  await expect.poll(async () => (await readTimes(page)).rows, { timeout: 15_000 }).not.toBe(0);
  const { answer, rows } = await readTimes(page);
  expect(answer).toBeGreaterThan(0);
  console.log(`${count} memories, the list: first rows after ${(rows - answer).toFixed(0)} ms`);
  return rows - answer;
}

test('the list on a slow phone', async ({ page }) => {
  expect(await timeToRows(page, 500)).toBeLessThan(1000);
});

test('2,000 memories stay usable', async ({ page, context }) => {
  const { box } = await openMap(page, 2000);
  await page.evaluate(() => {
    // From the touch itself until the frame that tells of the choice is drawn.
    const taps: number[] = [];
    Object.assign(window, { taps });
    window.addEventListener('pointerup', ({ timeStamp }) => {
      requestAnimationFrame(() => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => taps.push(performance.now() - timeStamp);
        port2.postMessage('drawn');
      });
    });
  });
  const memories = memoryRows(2000);
  const topics = topicDirections(memories);
  const view = { width: box.width, height: box.height, zoom: 1, middle: { x: 0, y: 0 } };
  const facts = page.locator('.map-strip-facts');
  for (const memory of memories.slice(100, 110)) {
    const { direction = 0, memoryCount = 0 } = topics.get(topicOf(memory)) ?? {};
    const { x, y } = toScreen(placeOf(memory, direction, memoryCount), view);
    const before = await facts.or(page.locator('.map-strip-resting')).first().textContent();
    await page.touchscreen.tap(box.x + x, box.y + y);
    await expect(facts).not.toHaveText(before ?? '');
  }
  const taps = await page.evaluate(() => Reflect.get(window, 'taps') as number[]);
  expect(taps).toHaveLength(10);
  const slowest = Math.max(...taps);
  console.log(`2,000 memories, a tap: chosen after at most ${slowest.toFixed(0)} ms`);
  expect(slowest).toBeLessThan(500);

  expect(await timeToRows(await context.newPage(), 2000)).toBeLessThan(3000);
});
