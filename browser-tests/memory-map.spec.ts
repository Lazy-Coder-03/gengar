import { expect, type Page } from '@playwright/test';
import { nextDrawnFrame, test } from './page-test.ts';

const TOPICS = ['Tea', 'Garden', 'Work', 'Books', 'Balcony', 'm'.repeat(60), 'Pays \u202Eeht rent'];
const STRENGTHS = [1, 0.72, 0.5, 0.45, 0.3, 0.2, 0.1];

/** Invented, and the same at each call. */
function memoryRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: String(index + 1),
    placeId: String(index + 1),
    text: `Waters bed ${index + 1} on dry days`,
    kind: 'preference',
    topics: index % 9 === 8 ? [] : [TOPICS[index % 7], TOPICS[(index * 3 + 1) % 7]],
    strength: STRENGTHS[(index * 5) % 7],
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
