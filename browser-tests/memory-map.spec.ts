import { expect, type Locator, type Page } from '@playwright/test';
import { placeOf, topicDirections, topicOf, toScreen } from '../web/src/map-layout.ts';
import { nextDrawnFrame, test } from './page-test.ts';

const TOPICS = ['Tea', 'Garden', 'Work', 'Books', 'Balcony', 'm'.repeat(60), 'Pays \u202Eeht rent'];
const STRENGTHS = [1, 0.72, 0.5, 0.45, 0.3, 0.2, 0.1];

/** Invented, and the same at each call. */
function memoryRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: String(index + 1),
    placeId: String(index + 1),
    // Of one line, and of more than the strip shows.
    text: `Waters bed ${index + 1}${index % 2 === 0 ? '' : ' on dry days, and in the evening too'.repeat(7)}`,
    kind: 'preference',
    topics: index % 9 === 8 ? [] : [TOPICS[index % 7] ?? '', TOPICS[(index * 3 + 1) % 7] ?? ''],
    strength: STRENGTHS[(index * 5) % 7] ?? 0,
    isPinned: index % 14 === 0,
    createdAt: '2025-01-05T09:30:00.000Z',
    linkedIds: index % 10 === 0 && index > 0 ? [String(index)] : [],
  }));
}

/** Answers for the server, so that no memory is written anywhere. */
async function answerMemories(page: Page, count: number) {
  await page.route('**/api/memories', (route) =>
    route.fulfill({ json: { memories: memoryRows(count), count } }),
  );
}

async function openMap(page: Page, count: number, address = '/memories/map') {
  await answerMemories(page, count);
  await page.goto(address);
  await expect(page.getByRole('button', { name: 'Map', exact: true })).toBeVisible();
  await expect(page.locator('.memory-map-name').first()).toBeVisible();
  await stillPage(page);
}

/** As the browser's settings do it: every size of the page is in rem. */
function setTextSize(page: Page, textSize: number) {
  return page.addInitScript((size) => {
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.fontSize = `${size}%`;
    });
  }, textSize);
}

/** Once the page has faded in. */
async function stillPage(page: Page) {
  await page.evaluate(async () => {
    await Promise.all(document.getAnimations().map(({ finished }) => finished));
  });
  await nextDrawnFrame(page);
}

/** The names that leave the map, are wider than 7rem or lie over another one. */
function misplacedNames(page: Page) {
  return page.locator('.memory-map').evaluate((map) => {
    const whole = map.getBoundingClientRect();
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    const boxes = Array.from(map.querySelectorAll('button'), (name) =>
      name.getBoundingClientRect(),
    );
    const isMisplaced = (box: DOMRect) =>
      box.width > 7 * rem ||
      box.left < whole.left ||
      box.right > whole.right ||
      box.top < whole.top ||
      box.bottom > whole.bottom ||
      boxes.some(
        (other) =>
          other !== box &&
          other.left < box.right &&
          other.right > box.left &&
          other.top < box.bottom &&
          other.bottom > box.top,
      );
    return boxes.filter(isMisplaced).length;
  });
}

for (const count of [1, 5, 50, 500]) {
  test(`two visits with ${count} memories give the same picture`, async ({ page }) => {
    await openMap(page, count);
    await expect(page.getByRole('group', { name: /^Map of/ })).toHaveAccessibleName(
      count === 1 ? 'Map of 1 memory' : `Map of ${count} memories`,
    );
    expect(await misplacedNames(page)).toBe(0);
    const map = page.locator('.memory-map');
    const first = await map.screenshot();
    await page.reload();
    await expect(page.locator('.memory-map-name').first()).toBeVisible();
    await stillPage(page);
    expect((await map.screenshot()).equals(first)).toBe(true);
  });
}

for (const { width, height, textSize } of [
  { width: 390, height: 844, textSize: 100 },
  { width: 320, height: 640, textSize: 200 },
  { width: 320, height: 480, textSize: 200 }, // where the page scrolls
  { width: 1280, height: 800, textSize: 100 },
]) {
  test(`the map fits, and You stays as a slow load ends: ${width} x ${height}, ${textSize} %`, async ({
    page,
  }) => {
    test.skip(test.info().project.name !== (width < 900 ? 'phone' : 'desktop'), 'Another width');
    await page.setViewportSize({ width, height });
    await setTextSize(page, textSize);
    const loaded = Promise.withResolvers<void>();
    await page.route('**/api/memories', async (route) => {
      await loaded.promise;
      await route.fulfill({ json: { memories: memoryRows(50), count: 50 } });
    });
    await page.goto('/memories/map');
    const map = page.locator('.memory-map');
    await expect(map).toBeVisible();
    const place = await map.boundingBox();
    loaded.resolve();
    await expect(page.locator('.memory-map-name').first()).toBeVisible();
    expect(await map.boundingBox()).toEqual(place);

    expect(place?.height).toBeGreaterThanOrEqual(14 * 16 * (textSize / 100));
    expect(await misplacedNames(page)).toBe(0);
    for (const part of [page.locator('html'), page.locator('.memories-page')]) {
      expect(await part.evaluate((one) => one.scrollWidth <= one.clientWidth)).toBe(true);
    }
    for (const button of await page.locator('.all-memories-switch > button').all()) {
      await expect(button).toBeInViewport({ ratio: 1 });
      expect(await button.evaluate((one) => one.scrollWidth <= one.clientWidth)).toBe(true);
    }

    for (const button of await page.locator('.map-zoom-row > button').all()) {
      const box = await button.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect((box?.x ?? width) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    }

    // The strip is as high at rest, with a short text and with a long one.
    const strip = page.getByRole('group', { name: 'Chosen memory' });
    const stripHeight = (await strip.boundingBox())?.height;
    for (const _ of ['a pinned one', 'the next', 'and the next']) {
      await strip.getByRole('button', { name: 'Next' }).click();
      expect((await strip.boundingBox())?.height).toBe(stripHeight);
      expect((await map.boundingBox())?.height).toBe(place?.height);
    }
    const open = await strip.getByRole('link').boundingBox();
    expect((open?.x ?? width) + (open?.width ?? 0)).toBeLessThanOrEqual(width);

    // A pin that fails takes two lines on a phone, and the memory ends in a sign that it goes on.
    const memory = strip.locator('.map-strip-memory > .memory-text');
    await page.route('**/api/memories/*/pin', (route) => route.abort());
    await page.route('**/api/memories/*', (route) => route.abort());
    await strip.getByRole('button', { name: 'Previous' }).click();
    await page.waitForTimeout(450);
    await strip.getByRole('button', { name: /pin/i }).click();
    await expect(strip.getByText('The server’s answer did not come.')).toBeVisible();
    if (textSize === 100) {
      const room = await memory.locator('..').boundingBox();
      expect((await memory.boundingBox())?.height).toBeLessThanOrEqual(room?.height ?? 0);
      expect(await memory.evaluate((one) => one.scrollHeight > one.clientHeight)).toBe(true);
    }
    expect((await strip.boundingBox())?.height).toBe(stripHeight);

    // Also without its buttons.
    const json = { error: 'This memory does not exist' };
    await page.route('**/api/memories/*/pin', (route) => route.fulfill({ status: 404, json }));
    await page.route('**/api/memories/*', (route) => route.fulfill({ status: 404, json }));
    await page.waitForTimeout(450);
    await strip.getByRole('button', { name: /pin/i }).click();
    await expect(strip.getByText('This memory was deleted meanwhile.')).toBeVisible();
    expect((await strip.boundingBox())?.height).toBe(stripHeight);
  });
}

test('without a memory there is no choice and no map', async ({ page }) => {
  await answerMemories(page, 0);
  for (const address of ['/memories', '/memories/map']) {
    await page.goto(address);
    await expect(page.getByText('Nothing is remembered yet.')).toBeVisible();
    await expect(page.getByRole('group', { name: 'Show as' })).toHaveCount(0);
    await expect(page.locator('canvas')).toHaveCount(0);
  }
});

test('the choice stands still, and one Back leaves the page', async ({ page }) => {
  await page.goto('/');
  await openMap(page, 200);
  const map = page.getByRole('button', { name: 'Map', exact: true });
  const place = await map.boundingBox();
  expect(place?.height).toBe(44);
  // It takes no press as it comes.
  await page.waitForTimeout(450);
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await expect(page).toHaveURL('/memories/list');
  await expect(page.locator('.memory-list-link')).toHaveCount(100);
  expect(await map.boundingBox()).toEqual(place);
  const region = page.locator('.memories-page');
  await region.evaluate((element) => {
    element.scrollTop = 2000;
  });
  // Far down, where only a key or a screen reader reaches it.
  await map.evaluate((button) => (button as HTMLElement).click());
  await expect(page.locator('.memory-map')).toBeVisible();
  await expect(map).toBeFocused();
  await page.getByRole('button', { name: 'List', exact: true }).click();
  expect(await region.evaluate(({ scrollTop }) => scrollTop)).toBe(2000);
  await page.goBack();
  await expect(page).toHaveURL('/');
});

test('with forced colours a chosen name is whole, and Next alone looks pressable', async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await openMap(page, 50);
  const strip = page.getByRole('group', { name: 'Chosen memory' });
  const colours = await strip
    .getByRole('button')
    .evaluateAll((buttons) => buttons.map((button) => getComputedStyle(button).color));
  const [previous, next] = colours;
  expect(previous).not.toBe(next);
  expect(colours).toEqual([previous, next, previous, previous]);
  const tea = page.locator('.memory-map-name', { hasText: 'Tea' });
  await tea.click();
  await expect(tea).toHaveAttribute('aria-pressed', 'true');
  const isWhole = ({ scrollWidth, clientWidth }: Element) => scrollWidth <= clientWidth;
  expect(await tea.locator('.memory-text').evaluate(isWhole)).toBe(true);
});

test('with dark forced colours a dot is as light as the text of the theme', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active', colorScheme: 'dark' });
  const [memory] = memoryRows(3).slice(2);
  if (!memory) throw new Error('No memory');
  await page.route('**/api/memories', (route) =>
    route.fulfill({ json: { memories: [memory], count: 1 } }),
  );
  await page.goto('/memories/map');
  await expect(page.locator('.memory-map-name').first()).toBeVisible();
  await stillPage(page);
  const box = await page.locator('.memory-map').boundingBox();
  if (!box) throw new Error('No map');
  const view = { width: box.width, height: box.height, zoom: 1, middle: { x: 0, y: 0 } };
  const { direction = 0 } = topicDirections([memory]).get(topicOf(memory)) ?? {};
  const dot = toScreen(placeOf(memory, direction, 1), view);
  const colour = await page.locator('canvas').evaluate((canvas, { x, y }) => {
    const context = (canvas as HTMLCanvasElement).getContext('2d');
    return Array.from(context?.getImageData(Math.round(x), Math.round(y), 1, 1).data ?? []);
  }, dot);
  expect(colour).toEqual([255, 255, 255, 255]);
});

test('among 500 memories each one can be chosen, and a tap opens none', async ({ page }) => {
  test.skip(test.info().project.name !== 'phone', 'The map of a phone');
  test.setTimeout(90_000);
  const memories = memoryRows(500);
  await openMap(page, 500);
  const box = await page.locator('.memory-map').boundingBox();
  if (!box) throw new Error('No map');
  const facts = page.locator('.map-strip-facts');
  const text = page.locator('.map-strip-memory');
  const tap = (x: number, y: number) => page.touchscreen.tap(box.x + x, box.y + y);
  const view = { width: box.width, height: box.height, zoom: 1, middle: { x: 0, y: 0 } };

  await expect(page.getByRole('link', { name: /^Open/ })).toHaveCount(0);
  const topics = topicDirections(memories);
  const dots = memories.map((memory) => {
    const { direction = 0, memoryCount = 0 } = topics.get(topicOf(memory)) ?? {};
    return { memory, ...toScreen(placeOf(memory, direction, memoryCount), view) };
  });
  const [pinned] = dots;
  if (!pinned) throw new Error('No dot');
  await tap(pinned.x, pinned.y);
  await expect(facts).toHaveText(/^Pinned, strong, preference\. 1 of \d+ here$/);
  await expect(text).toHaveText('Waters bed 1');
  await expect(page).toHaveURL('/memories/map');

  // At its centre, or beside a name that lies over it.
  const nearby = [0, 90, 180, 270].map((angle) => (angle * Math.PI) / 180);
  const missed: string[] = [];
  for (const { memory, x, y } of dots.filter(({ memory: { strength } }) => strength < 0.15)) {
    let isChosen = false;
    for (const away of [0, 10, 20]) {
      for (const angle of nearby) {
        if (isChosen) break;
        await tap(x + away * Math.cos(angle), y + away * Math.sin(angle));
        isChosen = (await text.textContent()) === memory.text;
      }
    }
    if (!isChosen) missed.push(memory.id);
  }
  expect(missed).toEqual([]);

  await page.reload();
  await expect(page.locator('.memory-map-name').first()).toBeVisible();
  const reached = await page.evaluate(async () => {
    const next = Array.from(document.querySelectorAll('button')).find(
      ({ textContent }) => textContent === 'Next',
    );
    const texts: unknown[] = [];
    for (let step = 0; step < 500; step += 1) {
      next?.click();
      // The page draws it after the click.
      await new Promise((resolve) => setTimeout(resolve));
      texts.push(document.querySelector('.map-strip-memory')?.textContent);
    }
    return texts;
  });
  expect(new Set(reached)).toEqual(new Set(memories.map((memory) => memory.text)));
});

test('a pinch on the bar zooms the page, and one on the map the map', async ({ page }) => {
  test.skip(test.info().project.name !== 'phone', 'Needs touch');
  await openMap(page, 2000);
  const devtools = await page.context().newCDPSession(page);
  const scale = () => page.evaluate(() => window.visualViewport?.scale);
  /** Two fingers beside each other, whose distance goes from one number of pixels to the other. */
  const pinch = async (x: number, y: number, from: number, to: number) => {
    const touch = (type: 'touchStart' | 'touchMove', apart: number) =>
      devtools.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: [-1, 1].map((side, id) => ({ x: x + (side * apart) / 2, y, id })),
      });
    await touch('touchStart', from);
    for (const share of [0.2, 0.4, 0.6, 0.8, 1]) {
      await touch('touchMove', from + (to - from) * share);
      await nextDrawnFrame(page);
    }
    await devtools.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const map = page.locator('.memory-map');
  const box = await map.boundingBox();
  if (!box) throw new Error('No map');
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const zoomOut = page.getByRole('button', { name: 'Zoom out' });

  await pinch(middle.x, middle.y, 80, 240);
  await expect(zoomOut).toHaveAttribute('aria-disabled', 'false');
  expect(await scale()).toBe(1);
  await page.getByRole('button', { name: 'Whole map' }).click();
  await nextDrawnFrame(page);
  const whole = await map.screenshot();

  await pinch(200, 26, 80, 240);
  await expect.poll(scale).toBeGreaterThan(1.5);
  await expect(zoomOut).toHaveAttribute('aria-disabled', 'true');
  await expect(map).toHaveCSS('touch-action', 'auto');
  // Two fingers on the map lead out again, and leave it as it was.
  await pinch(middle.x, middle.y, 300, 40);
  await expect.poll(scale).toBe(1);
  await expect(map).toHaveCSS('touch-action', 'none');
  await nextDrawnFrame(page);
  expect((await map.screenshot()).equals(whole)).toBe(true);
});

test('at 16 times each dot of a crowd is alone or one of those here', async ({ page }) => {
  test.skip(test.info().project.name !== 'phone', 'The map of a phone');
  test.setTimeout(90_000);
  const memories = memoryRows(2000).map((memory, index) =>
    index < 30
      ? { ...memory, text: `Crowd ${index}`, topics: ['Crowd'], strength: 1, isPinned: false }
      : { ...memory, strength: memory.strength * 0.9 },
  );
  await page.route('**/api/memories', (route) =>
    route.fulfill({ json: { memories, count: 2000 } }),
  );
  await page.goto('/memories/map');
  await expect(page.locator('.memory-map-name').first()).toBeVisible();
  await stillPage(page);
  const box = await page.locator('.memory-map').boundingBox();
  if (!box) throw new Error('No map');
  const view = { width: box.width, height: box.height, zoom: 1, middle: { x: 0, y: 0 } };
  const topic = topicDirections(memories).get('crowd');
  const text = page.locator('.map-strip-memory');
  const press = (name: string, times: number) =>
    page.getByRole('button', { name, exact: true }).evaluate(async (button, count) => {
      for (let time = 0; time < count; time += 1) {
        (button as HTMLElement).click();
        // The page draws it after the click.
        await new Promise((resolve) => setTimeout(resolve));
      }
    }, times);

  for (const [index, memory] of memories.slice(0, 30).entries()) {
    await press('Whole map', 1);
    await press('Next', index + 1);
    await expect(text).toHaveText(memory.text);
    // Around the chosen dot, which so stays where it is.
    await press('Zoom in', 4);
    const { x, y } = toScreen(
      placeOf(memory, topic?.direction ?? 0, topic?.memoryCount ?? 0),
      view,
    );
    await page.touchscreen.tap(box.x + x, box.y + y);
    const facts = (await page.locator('.map-strip-facts').textContent()) ?? '';
    const hereCount = Number(facts.match(/1 of (\d+) here$/)?.[1] ?? 1);
    if (hereCount === 1) expect(facts).toMatch(new RegExp(`\\D${index + 1} of 2000$`));
    // At equal distances another one can come first.
    for (let step = 1; step < hereCount; step += 1) {
      if ((await text.textContent()) === memory.text) break;
      await press('Next', 1);
    }
    await expect(text).toHaveText(memory.text);
  }
});

for (const { width, height, textSize } of [
  { width: 844, height: 390, textSize: 100 },
  { width: 320, height: 640, textSize: 200 },
]) {
  test(`a tap shows what it chose: ${width} x ${height}, ${textSize} %`, async ({ page }) => {
    test.skip(test.info().project.name !== 'phone', 'The map of a phone');
    await page.setViewportSize({ width, height });
    await setTextSize(page, textSize);
    await openMap(page, 50);
    const box = await page.locator('.memory-map-name').first().boundingBox();
    if (!box) throw new Error('No name');
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.locator('.map-strip-facts')).toBeInViewport({ ratio: 1 });
    if (textSize === 100) {
      await expect(page.getByRole('link', { name: /^Open/ })).toBeInViewport({ ratio: 1 });
    }
    // Each stop comes to stand over the strip.
    const strip = page.locator('.map-strip');
    for (const name of await page.locator('.memory-map-name, .map-zoom-row > button').all()) {
      await name.focus();
      const [stop, under] = [await name.boundingBox(), await strip.boundingBox()];
      expect((stop?.y ?? height) + (stop?.height ?? 0)).toBeLessThanOrEqual(under?.y ?? 0);
    }
  });
}

for (const { width, height, textSize, isBeside } of [
  { width: 844, height: 390, textSize: 100, isBeside: true },
  { width: 640, height: 360, textSize: 100, isBeside: true },
  { width: 844, height: 440, textSize: 110, isBeside: true },
  { width: 844, height: 440, textSize: 120, isBeside: false },
  { width: 640, height: 507, textSize: 150, isBeside: false },
]) {
  test(`the zoom buttons cover nothing: ${width} x ${height}, ${textSize} %`, async ({ page }) => {
    test.skip(test.info().project.name !== 'phone', 'The map of a phone');
    await page.setViewportSize({ width, height });
    await setTextSize(page, textSize);
    await openMap(page, 50);
    const zoomIn = page.getByRole('button', { name: 'Zoom in' });
    const strip = page.locator('.map-strip');
    const topOf = async (part: Locator) => (await part.boundingBox())?.y ?? 0;
    expect((await topOf(zoomIn)) + 44 <= (await topOf(strip))).toBe(isBeside);
    const overlaps = await page.locator('.memories-page').evaluate((region) => {
      const buttons = region.querySelectorAll('.all-memories-row button, .map-zoom-row button');
      const map = region.querySelector('.memory-map');
      const boxes = [...buttons, ...(map ? [map] : [])].map((one) => one.getBoundingClientRect());
      return boxes.flatMap((one, index) =>
        boxes.slice(index + 1).filter((other) => {
          const isAcross = one.left < other.right && other.left < one.right;
          return isAcross && one.top < other.bottom && other.top < one.bottom;
        }),
      ).length;
    });
    expect(overlaps).toBe(0);
    if (!isBeside) return;
    await zoomIn.tap();
    await expect(page.getByRole('button', { name: 'Zoom out' })).toHaveAttribute(
      'aria-disabled',
      'false',
    );
  });
}

test('Tab goes once through the names and on to the buttons', async ({ page }) => {
  await openMap(page, 50);
  const names = page.locator('.memory-map-name');
  const labels = await names.evaluateAll((all) => all.map((name) => name.ariaLabel));
  expect(labels.length).toBeGreaterThan(3);
  await names.first().focus();
  for (const label of labels) {
    await expect(page.locator(':focus')).toHaveAccessibleName(label ?? '');
    await page.keyboard.press('Tab');
  }
  await expect(page.getByRole('button', { name: 'Zoom in' })).toBeFocused();
});

test('Next shows its dot over the strip on a phone held sideways', async ({ page }) => {
  test.skip(test.info().project.name !== 'phone', 'The map of a phone');
  await page.setViewportSize({ width: 844, height: 390 });
  // Notes the ring of the chosen dot, the only circle with a line of 2 px.
  await page.addInitScript(() => {
    const { arc, stroke } = CanvasRenderingContext2D.prototype;
    let last = { y: 0, radius: 0 };
    CanvasRenderingContext2D.prototype.arc = function note(...circle) {
      last = { y: circle[1], radius: circle[2] };
      arc.apply(this, circle);
    };
    CanvasRenderingContext2D.prototype.stroke = function note() {
      if (this.lineWidth === 2) Object.assign(window, { ring: last });
      Reflect.apply(stroke, this, []);
    };
  });
  await openMap(page, 50);
  const hidden = await page.evaluate(async () => {
    const press = async (word: string) => {
      const buttons = Array.from(document.querySelectorAll('button'));
      buttons.find(({ textContent }) => textContent === word)?.click();
      // The page draws it after the click.
      await new Promise((resolve) => setTimeout(resolve));
    };
    const topOf = (part: string) => document.querySelector(part)?.getBoundingClientRect().top ?? 0;
    const strip = topOf('.map-strip') - topOf('.memory-map');
    const found: string[] = [];
    for (const zoom of [1, 2, 4]) {
      for (let step = 1; step <= 50; step += 1) {
        await press('Next');
        const { y, radius } = (window as unknown as { ring: { y: number; radius: number } }).ring;
        if (y - radius - 1 < 0 || y + radius + 1 > strip)
          found.push(`${zoom} times, ${step}: ${y}`);
      }
      await press('Zoom in');
    }
    return found;
  });
  expect(hidden).toEqual([]);
});
