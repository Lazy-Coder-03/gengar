import { expect, type Page } from '@playwright/test';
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
