import { expect, type Page } from '@playwright/test';
import { test } from './page-test.ts';

const TEXTS = [
  'Waters the leeks on dry days',
  `Keeps ${'a long list of seeds, sowing days and frost dates '.repeat(5)}`,
  'Pays \u202Eeht\u2066 rent',
  'w'.repeat(80),
  'يشرب الشاي at four, ثم يقرأ, without milk',
];
const TOPICS = [
  [],
  ['tea', 'market'],
  ['m'.repeat(60), 'garden'],
  ['يشرب الشاي at four, ثم', 'tea'],
];
const STRENGTHS = [1, 0.7, 0.5, 0.2, 0.1];

function memoryRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: String(index + 1),
    placeId: String(index + 1),
    text: TEXTS[index % TEXTS.length],
    kind: 'preference',
    topics: TOPICS[index % TOPICS.length],
    strength: STRENGTHS[index % STRENGTHS.length],
    isPinned: index % STRENGTHS.length === 0,
    createdAt: '2025-01-05T09:30:00.000Z',
    linkedIds: [],
  }));
}

/** Answers for the server, so that no memory is written anywhere. */
async function openList(page: Page, count: number) {
  const memories = memoryRows(count);
  await page.route('**/api/memories', (route) => route.fulfill({ json: { memories, count } }));
  await page.goto('/memories/list');
  await expect(page.locator('.memory-list-link')).toHaveCount(count);
}

/** What of the list is drawn outside the window, is cut, or cannot be hit. */
function faults(page: Page) {
  return page.locator('.all-memories').evaluate((list) => {
    const found: string[] = [];
    const lineHeight = Number.parseFloat(getComputedStyle(list).lineHeight);
    for (const part of list.querySelectorAll('h2, a, p, .memory-text, .memory-list-topic')) {
      const name = `${part.tagName} ${part.textContent?.slice(0, 20)}`;
      const { left, right } = part.getBoundingClientRect();
      if (left < 0 || right > innerWidth) found.push(`${name} leaves the window`);
      const isInline = getComputedStyle(part).display === 'inline';
      if (!isInline && part.scrollWidth > part.clientWidth + 1) found.push(`${name} is cut`);
    }
    for (const link of list.querySelectorAll('.memory-list-link')) {
      const name = link.textContent?.slice(0, 20);
      const { width, height } = link.getBoundingClientRect();
      const text = link.querySelector('.memory-text');
      const lines = Math.round((text?.clientHeight ?? 0) / lineHeight);
      if (height < 44) found.push(`${name} is ${height} px high`);
      if (width < (link.parentElement?.clientWidth ?? 0)) found.push(`${name} is not whole`);
      if (lines < 1 || lines > 3) found.push(`${name} has ${lines} lines`);
      // Only a text that has more than three lines is cut after them.
      if (lines < 3 && text && text.scrollHeight > text.clientHeight + 1) {
        found.push(`${name} is cut before its third line`);
      }
    }
    for (const facts of list.querySelectorAll('.memory-list-facts')) {
      const name = facts.textContent?.slice(0, 30);
      const day = facts.querySelector('.memory-list-day');
      if (day?.getClientRects().length !== 1) found.push(`${name} has a day on two lines`);
    }
    const scroller = list.parentElement;
    if (scroller && scroller.scrollWidth > scroller.clientWidth) found.push('it scrolls sideways');
    return found;
  });
}

for (const { width, textSize } of [
  { width: 390, textSize: '100%' },
  { width: 320, textSize: '200%' },
  { width: 1440, textSize: '100%' },
]) {
  test(`200 memories stand whole in their rows: ${width} px, ${textSize}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openList(page, 200);
    // As the text size of the browser's settings does it: every size of the page is in rem.
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    expect(await faults(page)).toEqual([]);

    const column = await page.locator('.memory-list-rows').first().boundingBox();
    expect(column?.width).toBe(Math.min(600, width - 32 - (width === 1440 ? 288 : 0)));
    const words = await page.locator('.memory-list-facts').allTextContents();
    expect(words.filter((line) => /^(Pinned|Strong|Clear|Fading|Faint), /.test(line))).toHaveLength(
      200,
    );
  });
}

test('the list has its landmarks and headings, and scrolls by the page keys', async ({ page }) => {
  await openList(page, 200);
  await expect(page.locator('main')).toMatchAriaSnapshot(`
    - main:
      - group "Memories":
        - heading "Pinned, 40" [level=2]
        - list
        - heading "Strong, 40" [level=2]
        - list
        - heading "Clear, 40" [level=2]
        - list
        - heading "Fading, 40" [level=2]
        - list
        - heading "Faint, 40" [level=2]
        - list
  `);
  await expect(page.getByRole('heading', { level: 1, name: 'Memories' })).toBeVisible();
  const region = page.getByRole('group', { name: 'Memories' });
  await expect(region).toBeFocused();
  await page.keyboard.press('PageDown');
  await expect.poll(() => region.evaluate(({ scrollTop }) => scrollTop)).toBeGreaterThan(0);
});

test('a press on a row opens its memory, and Back returns to the list', async ({ page }) => {
  await openList(page, 5);
  await page.locator('.memory-list-link').first().click();
  await expect(page).toHaveURL('/memories/1');
  await expect(page.getByRole('button', { name: 'All memories' })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL('/memories/list');
  await expect(page.locator('.memory-list-link')).toHaveCount(5);
});

test('a press on the line under a memory opens it too', async ({ page }) => {
  await openList(page, 5);
  // Its topics have boxes of their own, which let a press through as well.
  await page.locator('.memory-list-topic').first().click({ force: true });
  await expect(page).toHaveURL('/memories/2');
  await page.goBack();
  await page.locator('.memory-list-facts').first().click({ force: true });
  await expect(page).toHaveURL('/memories/1');
});

/** Scrolls far down the list, and has the next look at the page fail. */
async function failReadFarDown(page: Page) {
  await page.locator('.memory-list-link').nth(100).focus();
  await page.unroute('**/api/memories');
  await page.route('**/api/memories', (route) => route.fulfill({ status: 500, json: {} }));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('alert')).toBeAttached();
}

/** How far the row with the focus reaches under the notice, and how much of the region that takes. */
function noticePlace(page: Page) {
  return page.locator('.memories-page').evaluate((region) => {
    const notice = region.querySelector('.all-memories-notice');
    const focused = document.activeElement;
    if (!notice || !focused) throw new Error('There is no notice, or no focus');
    const { top, bottom, height } = notice.getBoundingClientRect();
    const place = region.getBoundingClientRect();
    return {
      fromTop: top - place.top,
      share: height / place.height,
      covered: bottom - focused.getBoundingClientRect().top,
      hiddenAbove: place.top - focused.getBoundingClientRect().top,
      hiddenBelow: focused.getBoundingClientRect().bottom - place.bottom,
      fits: focused.clientHeight <= place.height,
    };
  });
}

for (const { width, height, textSize } of [
  { width: 390, height: 844, textSize: '100%' },
  { width: 390, height: 844, textSize: '125%' },
  { width: 320, height: 568, textSize: '100%' },
  { width: 844, height: 390, textSize: '100%' },
  { width: 1440, height: 844, textSize: '100%' },
]) {
  test(`a failed read stays in sight and hides no row: ${width} x ${height}, ${textSize}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await openList(page, 200);
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    await failReadFarDown(page);
    for (let step = 0; step < 12; step += 1) {
      await page.keyboard.press('Shift+Tab');
      const { fromTop, share, covered } = await noticePlace(page);
      expect(fromTop).toBe(0);
      expect(share).toBeLessThan(0.34);
      expect(covered).toBeLessThanOrEqual(0);
    }
    // The whole row with its ring is in sight on the way down as well.
    for (let step = 0; step < 12; step += 1) {
      await page.keyboard.press('Tab');
      expect((await noticePlace(page)).hiddenBelow).toBeLessThanOrEqual(0);
    }
    const scrolled = () => page.locator('.memories-page').evaluate(({ scrollTop }) => scrollTop);
    const before = await scrolled();
    await page.getByRole('button', { name: 'Try again' }).focus();
    expect(await scrolled()).toBe(before);
  });
}

test('at 320 px with text at 200 % the notice scrolls away and hides no row', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openList(page, 200);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await failReadFarDown(page);
  for (const key of ['Shift+Tab', 'Tab']) {
    for (let step = 0; step < 12; step += 1) {
      await page.keyboard.press(key);
      const { fromTop, covered, hiddenAbove, hiddenBelow, fits } = await noticePlace(page);
      expect(fromTop).toBeLessThan(-1000);
      expect(covered).toBeLessThan(0);
      if (!fits) continue;
      expect(hiddenAbove).toBeLessThanOrEqual(0);
      expect(hiddenBelow).toBeLessThanOrEqual(0);
    }
  }
});
