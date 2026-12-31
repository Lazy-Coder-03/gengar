import { expect, type Page } from '@playwright/test';
import { nextDrawnFrame, test } from './page-test.ts';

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
async function answerMemories(page: Page, count: number, memories = memoryRows(count)) {
  await page.route('**/api/memories', (route) => route.fulfill({ json: { memories, count } }));
  const rest = {
    lastUsedAt: null,
    endsOn: null,
    state: 'current',
    newerId: null,
    olderVersions: 0,
    sources: [],
    sourcesGone: 'chat_deleted',
    history: [],
    historyCount: 0,
  };
  await page.route(/\/api\/memories\/\d+$/, (route) => {
    const id = route.request().url().split('/').at(-1);
    return route.fulfill({ json: { ...memories.find((memory) => memory.id === id), ...rest } });
  });
  await page.route(/\/api\/memories\/\d+\/pin$/, (route) => {
    const id = route.request().url().split('/').at(-2);
    const memory = memories.find((one) => one.id === id);
    if (memory) memory.isPinned = route.request().postDataJSON().isPinned;
    return route.fulfill({ status: 204 });
  });
}

/** The first 100 rows at most, as they stand on arrival. */
async function openList(page: Page, count: number) {
  await answerMemories(page, count);
  await page.goto('/memories/list');
  await expect(page.locator('.memory-list-link')).toHaveCount(Math.min(count, 100));
}

async function open200Rows(page: Page) {
  await openList(page, 200);
  await page.getByRole('button', { name: 'Show 100 more' }).click();
  await expect(page.locator('.memory-list-link')).toHaveCount(200);
}

/** On a wide screen all memories open as a map. */
async function chooseList(page: Page) {
  await expect(page.locator('.memory-map-name').first()).toBeVisible();
  // Neither the choice nor a row takes a press in the 400 ms in which it comes.
  await page.waitForTimeout(450);
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await expect(page).toHaveURL('/memories/list');
  await expect(page.locator('.memory-list-link').first()).toBeVisible();
  await page.waitForTimeout(450);
}

function regionOf(page: Page) {
  return page.locator('.memories-page');
}

function scrollOf(page: Page) {
  return regionOf(page).evaluate(({ scrollTop }) => scrollTop);
}

/** Presses the key and waits until the scroll that it starts has ended. */
async function pressAndSettle(page: Page, key: string) {
  await page.keyboard.press(key);
  let before = Number.NaN;
  await expect
    .poll(async () => {
      const last = before;
      before = await scrollOf(page);
      return before === last;
    })
    .toBe(true);
}

/** What of the list is drawn outside the window, is cut, or cannot be hit. */
function faults(page: Page) {
  return page.locator('.all-memories').evaluate((list) => {
    const found: string[] = [];
    const lineHeight = Number.parseFloat(getComputedStyle(list).lineHeight);
    for (const part of list.querySelectorAll(
      'h2, a, p, button, .memory-text, .memory-list-topic',
    )) {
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
    for (const pin of list.querySelectorAll('.memory-list-pin')) {
      const name = pin.ariaLabel?.slice(0, 30);
      const { left, top, width, height } = pin.getBoundingClientRect();
      if (width < 44 || height < 44) found.push(`${name} is ${width} x ${height}`);
      const row = pin.closest('li');
      const rowBox = row?.getBoundingClientRect();
      if (!rowBox || top < rowBox.top || top + height > rowBox.bottom) {
        found.push(`${name} leaves its row`);
      }
      const facts = row?.querySelector('.memory-list-facts');
      const words = [
        row?.querySelector('.memory-list-link .memory-text'),
        ...(facts?.children ?? []),
      ];
      for (const place of words.map((part) => part?.getBoundingClientRect())) {
        // The room of its fill may reach over the start of a line.
        const isBelow = place && place.top + 2 >= top + (height + lineHeight) / 2;
        const isAbove = place && place.bottom - 2 <= top + (height - lineHeight) / 2;
        if (place && place.right > left && !isBelow && !isAbove) {
          found.push(`${name} lies over the words`);
        }
      }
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
    await open200Rows(page);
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
        - button "Show 100 more"
        - paragraph: 100 of 200 are shown
  `);
  await expect(page.getByRole('heading', { level: 1, name: 'Memories' })).toBeVisible();
  const region = page.getByRole('group', { name: 'Memories', exact: true });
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
  // A row takes no press in the first moment after a memory has made way for the list.
  await page.waitForTimeout(450);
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
    await open200Rows(page);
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
  await open200Rows(page);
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

test('Memories leads to the list, and All memories back to a row far down it', async ({ page }) => {
  await answerMemories(page, 80);
  await page.goto('/');
  const isPhone = test.info().project.name === 'phone';
  if (isPhone) await page.getByRole('button', { name: 'Open the chat list' }).click();
  await page.getByRole('link', { name: 'Memories', exact: true }).click();
  await expect(page).toHaveURL('/memories');
  await expect(page.getByRole('dialog', { name: 'Chat list' })).toBeHidden();
  await expect(regionOf(page)).toBeFocused();
  if (!isPhone) await chooseList(page);

  const row = page.locator('.memory-list-link').nth(60);
  await row.evaluate((link) => link.scrollIntoView({ block: 'center' }));
  const place = await row.boundingBox();
  const scrolled = await scrollOf(page);
  expect(scrolled).toBeGreaterThan(1000);
  // Its text is there before the server has answered for it.
  await page.route(/\/api\/memories\/\d+$/, () => {});
  await row.click();
  await expect(page).toHaveURL(/\/memories\/\d+$/);
  await expect(page.locator('.one-memory-text')).toBeVisible();
  expect(await scrollOf(page)).toBe(0);

  await page.getByRole('button', { name: 'All memories' }).click();
  await expect(page).toHaveURL(isPhone ? '/memories' : '/memories/list');
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport({ ratio: 1 });
  expect(await scrollOf(page)).toBe(scrolled);
  expect(await row.boundingBox()).toEqual(place);
});

test('back at another width, the list scrolls to the row that was opened', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openList(page, 100);
  const row = page.locator('.memory-list-link').nth(80);
  await row.click();
  await expect(page.locator('.one-memory-text')).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 844 });
  await page.goBack();
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport({ ratio: 1 });
});

async function failLaterReads(page: Page) {
  await page.route('**/api/memories', (route) => route.fulfill({ status: 500, json: {} }));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('alert')).toBeAttached();
}

for (const isLeftWithNotice of [true, false]) {
  const how = isLeftWithNotice ? 'left with the notice' : 'left without it';
  test(`back while the reads fail, the row stands whole below the notice: ${how}`, async ({
    page,
  }) => {
    await openList(page, 100);
    const row = page.locator('.memory-list-link').nth(60);
    if (isLeftWithNotice) await failLaterReads(page);
    // The row stands 4 px below the notice, or below the upper edge without one.
    await row.evaluate((link) => {
      const region = link.closest('.memories-page');
      if (!region) throw new Error('There is no region');
      const notice = region.querySelector('.all-memories-notice');
      const top = (notice ?? region).getBoundingClientRect();
      const edge = notice ? top.bottom : top.top;
      region.scrollTop += link.getBoundingClientRect().top - edge - 4;
    });
    // Rows take no press just after a notice has come.
    await page.waitForTimeout(450);
    await row.click();
    await expect(page.locator('.one-memory-text')).toBeVisible();
    await page.route('**/api/memories', (route) => route.fulfill({ status: 500, json: {} }));
    await page.goBack();
    await expect(page.getByRole('alert')).toBeAttached();
    await expect(row).toBeFocused();
    await nextDrawnFrame(page);
    await nextDrawnFrame(page);
    const { above, below } = await focusedPlace(page);
    expect(above).toBeGreaterThanOrEqual(0);
    expect(below).toBeGreaterThanOrEqual(0);
  });
}

test('a list left with the notice returns with its rows where they were', async ({ page }) => {
  await openList(page, 100);
  await failLaterReads(page);
  const row = page.locator('.memory-list-link').nth(60);
  await row.evaluate((link) => link.scrollIntoView({ block: 'center' }));
  await nextDrawnFrame(page);
  const before = await row.boundingBox();
  // No row is opened, so only the scroll tells the place.
  await page.getByRole('button', { name: 'Back to chat' }).click();
  await expect(regionOf(page)).toHaveCount(0);
  await page.goBack();
  await expect(page.getByRole('alert')).toBeAttached();
  await nextDrawnFrame(page);
  await nextDrawnFrame(page);
  expect((await row.boundingBox())?.y).toBeCloseTo(before?.y ?? Number.NaN, 0);
});

test('the row that was opened keeps its place when the rows over it are others', async ({
  page,
}) => {
  await openList(page, 90);
  const row = page.locator('.memory-list-link[href="/memories/60"]');
  await row.evaluate((link) => link.scrollIntoView({ block: 'center' }));
  const place = await row.boundingBox();
  await row.click();
  await expect(page.locator('.one-memory-text')).toBeVisible();
  // A newer list, without 20 of the rows that stood over it.
  const memories = memoryRows(90).filter(({ id }) => Number(id) > 20);
  const newer = { memories, count: memories.length };
  await page.route('**/api/memories', (route) => route.fulfill({ json: newer }));
  if (test.info().project.name === 'phone') {
    await page.getByRole('button', { name: 'Open the chat list' }).click();
  }
  await page.getByRole('link', { name: 'Memories', exact: true }).click();
  if (test.info().project.name === 'desktop') await chooseList(page);
  await expect(page.locator('.memory-list-link')).toHaveCount(70);
  await page.evaluate(() => history.go(-2));
  await expect(page).toHaveURL('/memories/list');
  await expect(row).toBeFocused();
  expect((await row.boundingBox())?.y).toBeCloseTo(place?.y ?? Number.NaN, 0);
});

for (const [where, pastRow] of [
  ['in the middle of the view', -400],
  ['scrolled out of view', 1000],
] as const) {
  test(`a notice that comes leaves a focused row where it is: ${where}`, async ({ page }) => {
    await openList(page, 100);
    const row = page.locator('.memory-list-link').nth(60);
    await row.focus();
    await row.evaluate((link, past) => {
      const region = link.closest('.memories-page');
      if (!region) throw new Error('There is no region');
      const { top } = region.getBoundingClientRect();
      region.scrollTop += link.getBoundingClientRect().top - top + past;
    }, pastRow);
    await nextDrawnFrame(page);
    const before = await row.boundingBox();
    await failLaterReads(page);
    await nextDrawnFrame(page);
    await nextDrawnFrame(page);
    expect((await row.boundingBox())?.y).toBeCloseTo(before?.y ?? Number.NaN, 0);
  });
}

test('a notice that comes does not cover a pin with the focus', async ({ page }) => {
  await openList(page, 100);
  const pin = page.locator('.memory-list-pin').nth(60);
  await pin.focus();
  await pin.evaluate((button) => {
    const region = button.closest('.memories-page');
    if (!region) throw new Error('There is no region');
    region.scrollTop += button.getBoundingClientRect().top - region.getBoundingClientRect().top - 4;
  });
  await nextDrawnFrame(page);
  await failLaterReads(page);
  await expect.poll(async () => (await noticePlace(page)).covered).toBeLessThanOrEqual(0);
});

test('Show 100 more puts the focus on the first new row, in view', async ({ page }) => {
  await openList(page, 200);
  await page.getByRole('button', { name: 'Show 100 more' }).click();
  const firstNew = page.locator('.memory-list-link').nth(100);
  await expect(firstNew).toBeFocused();
  await expect(firstNew).toBeInViewport({ ratio: 1 });
});

/** The link with the focus, and what of the region its row has to stand in. */
function focusedPlace(page: Page) {
  return regionOf(page).evaluate((region) => {
    const link = document.activeElement;
    if (!link?.matches('.memory-list-link')) throw new Error('No row has the focus');
    const notice = region.querySelector('.all-memories-notice');
    const regionPlace = region.getBoundingClientRect();
    const place = link.getBoundingClientRect();
    const top = Math.max(regionPlace.top, notice?.getBoundingClientRect().bottom ?? 0);
    return { above: place.top - top, below: regionPlace.bottom - place.bottom };
  });
}

for (const width of [390, 1440]) {
  test(`Tab goes on from where the page keys led: ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openList(page, 200);
    await expect(regionOf(page)).toBeFocused();
    for (let press = 0; press < 5; press += 1) await pressAndSettle(page, 'PageDown');
    const scrolled = await scrollOf(page);
    expect(scrolled).toBeGreaterThan(2000);
    await page.keyboard.press('Tab');
    const { above, below } = await focusedPlace(page);
    expect(above).toBeGreaterThanOrEqual(0);
    expect(below).toBeGreaterThanOrEqual(0);
    await nextDrawnFrame(page);
    expect(await scrollOf(page)).toBe(scrolled);
  });

  test(`Tab goes on from what is in view when what has the focus is not: ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await openList(page, 200);
    async function expectTabToKeepPlace(pageKey: string) {
      for (let press = 0; press < 3; press += 1) await pressAndSettle(page, pageKey);
      const scrolled = await scrollOf(page);
      await page.keyboard.press('Tab');
      const { above, below } = await focusedPlace(page);
      expect(above).toBeGreaterThanOrEqual(0);
      expect(below).toBeGreaterThanOrEqual(0);
      await nextDrawnFrame(page);
      expect(await scrollOf(page)).toBe(scrolled);
    }
    const button = page.getByRole('button', { name: 'Show 100 more' });
    await button.focus();
    await expectTabToKeepPlace('PageUp');
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.memory-list-link').nth(100)).toBeFocused();
    await expectTabToKeepPlace('PageDown');

    // From a row in view it is the browser's: the pin of the row, then the next row.
    const next = await page.evaluate(() => {
      const links = Array.from(document.querySelectorAll('.memory-list-link'));
      const { activeElement } = document;
      return activeElement ? links.indexOf(activeElement) + 1 : -1;
    });
    await page.keyboard.press('Tab');
    await expect(page.locator('.memory-list-pin').nth(next - 1)).toBeFocused();
    await page.keyboard.press('Tab');
    const row = page.locator('.memory-list-link').nth(next);
    await expect(row).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(page.locator('.one-memory-text')).toBeVisible();
    await page.goBack();
    await expect(row).toBeFocused();
    await expectTabToKeepPlace('PageUp');
  });

  test(`Try again and the page keys keep the place in the list: ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openList(page, 200);
    for (let press = 0; press < 3; press += 1) await pressAndSettle(page, 'PageDown');
    await page.route('**/api/memories', (route) => route.fulfill({ status: 500, json: {} }));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByRole('alert')).toBeAttached();
    const visible = await regionOf(page).evaluate((region) => {
      const notice = region.querySelector('.all-memories-notice');
      return region.clientHeight - (notice?.getBoundingClientRect().height ?? 0);
    });
    for (const key of ['PageDown', 'PageUp', 'Space']) {
      const before = await scrollOf(page);
      await pressAndSettle(page, key);
      const moved = Math.abs((await scrollOf(page)) - before);
      expect(moved, key).toBeGreaterThan(visible / 2);
      // No line is skipped, and one that was cut at the edge is whole now.
      expect(moved, key).toBeLessThanOrEqual(visible - 24);
    }

    const scrolled = await scrollOf(page);
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeFocused();
    await page.keyboard.press('Tab');
    const { above, below } = await focusedPlace(page);
    expect(above).toBeGreaterThanOrEqual(0);
    expect(below).toBeGreaterThanOrEqual(0);
    await nextDrawnFrame(page);
    expect(await scrollOf(page)).toBe(scrolled);
  });
}

async function searchFor(page: Page, words: string) {
  await page.route('**/api/memories/search', (route) =>
    route.fulfill({ json: { memories: memoryRows(20).toReversed() } }),
  );
  const field = page.getByRole('searchbox', { name: 'Search all memories' });
  await field.fill(words);
  await field.press('Enter');
  await expect(page.getByRole('heading', { name: `Closest to “${words}”: 20` })).toBeVisible();
}

test('the field keeps the focus after a search, unless a finger works the page', async ({
  page,
}) => {
  await openList(page, 100);
  await searchFor(page, 'tea');
  const field = page.getByRole('searchbox');
  const isTouch = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
  expect(isTouch).toBe(test.info().project.name === 'phone');
  if (isTouch) await expect(field).not.toBeFocused();
  else await expect(field).toBeFocused();
  await expect(field).toHaveValue('tea');
});

test('a memory opened from a search leads back to its row, and Clear to the groups', async ({
  page,
}) => {
  await openList(page, 100);
  const addresses: string[] = [];
  page.on('request', (request) => addresses.push(request.url()));
  await regionOf(page).evaluate((region) => region.scrollTo(0, 20));
  await searchFor(page, 'tea');
  expect(await scrollOf(page)).toBe(0);
  const row = page.locator('.memory-list-link').nth(15);
  await row.evaluate((link) => link.scrollIntoView({ block: 'center' }));
  // Rows take no press just after they have come.
  await page.waitForTimeout(450);
  const place = await row.boundingBox();
  await row.click();
  await expect(page.locator('.one-memory-text')).toBeVisible();
  await page.goBack();
  await expect(row).toBeFocused();
  expect((await row.boundingBox())?.y).toBeCloseTo(place?.y ?? Number.NaN, 0);

  await page.waitForTimeout(450);
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(page.locator('.memory-list-link')).toHaveCount(100);
  expect(await scrollOf(page)).toBe(20);
  // The keyboard of a phone would come with the focus and cover the list.
  const isPhone = test.info().project.name === 'phone';
  await expect(isPhone ? regionOf(page) : page.getByRole('searchbox')).toBeFocused();
  expect(addresses.filter((address) => address.includes('tea'))).toEqual([]);
});

test('the field draws no cross, and Escape in it brings the groups back', async ({ page }) => {
  await openList(page, 100);
  await searchFor(page, 'tea');
  const field = page.getByRole('searchbox');
  const box = await field.boundingBox();
  if (!box) throw new Error('The field is not drawn');
  for (const fromEdge of [8, 14, 20, 26]) {
    await field.click({ position: { x: box.width - fromEdge, y: box.height / 2 } });
    await expect(field).toHaveValue('tea');
  }
  await field.press('Escape');
  await expect(page.locator('.memory-list-link')).toHaveCount(100);
  await expect(field).toHaveValue('');
});

for (const { width, textSize, isOneLine } of [
  { width: 390, textSize: '100%', isOneLine: true },
  { width: 320, textSize: '100%', isOneLine: true },
  { width: 320, textSize: '200%', isOneLine: false },
  { width: 1440, textSize: '100%', isOneLine: true },
]) {
  test(`the search stands whole over what it finds: ${width} px, ${textSize}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openList(page, 100);
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    const field = page.getByRole('searchbox');
    const button = page.getByRole('button', { name: 'Search' });
    const [fieldBox, buttonBox] = [await field.boundingBox(), await button.boundingBox()];
    if (!fieldBox || !buttonBox) throw new Error('The search is not drawn');
    expect(fieldBox.height).toBeGreaterThanOrEqual(44);
    expect(buttonBox.height).toBeGreaterThanOrEqual(44);
    expect(buttonBox.y < fieldBox.y + fieldBox.height).toBe(isOneLine);

    let answer = () => {};
    const isAnswered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await page.route('**/api/memories/search', async (route) => {
      await isAnswered;
      await route.fulfill({ json: { memories: memoryRows(20) } });
    });
    await field.fill('tea '.repeat(75));
    await button.click();
    const busy = page.getByRole('button', { name: 'Searching' });
    await expect(busy).toBeVisible();
    expect(await busy.boundingBox()).toEqual(buttonBox);
    answer();
    await expect(page.getByRole('button', { name: 'Clear' })).toBeVisible();
    expect(await faults(page)).toEqual([]);
  });
}

for (const { width, textSize } of [
  { width: 390, textSize: '100%' },
  { width: 320, textSize: '200%' },
]) {
  test(`a pin that fails at the foot says so in sight: ${width} px, ${textSize}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await openList(page, 20);
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    await page.route(/\/pin$/, (route) => route.fulfill({ status: 500, json: {} }));
    const row = page.locator('.memory-list-rows > li').nth(8);
    // The button is just whole in sight.
    await row.locator('.memory-list-pin').evaluate((pin) => pin.scrollIntoView({ block: 'end' }));
    await page.waitForTimeout(450);
    const pressed = await scrollOf(page);
    await row.locator('.memory-list-pin').click();
    const notice = row.locator('.memory-pin-notice');
    await expect(notice).toBeInViewport({ ratio: 1 });
    expect(await scrollOf(page)).toBeGreaterThan(pressed);

    // The next failure stands in sight, and moves nothing.
    const before = await scrollOf(page);
    await page.waitForTimeout(450);
    const isRead = page.waitForResponse(/\/api\/memories\/\d+$/);
    await row.locator('.memory-list-pin').click();
    await isRead;
    await nextDrawnFrame(page);
    await expect(notice).toBeInViewport({ ratio: 1 });
    expect(await scrollOf(page)).toBe(before);
  });
}

test('six pins one after the other are all sent', async ({ page }) => {
  // Each keeps its height as Strong becomes Pinned.
  const short = { text: 'Waters the leeks', topics: [], strength: 0.7, isPinned: false };
  const rows = memoryRows(6).map((memory) => ({ ...memory, ...short }));
  await answerMemories(page, 6, rows);
  await page.route(/\/pin$/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.fallback();
  });
  await page.goto('/memories/list');
  const pins = page.locator('.memory-list-pin');
  await expect(pins).toHaveCount(6);
  for (let row = 0; row < 6; row += 1) {
    await page.waitForTimeout(600);
    await pins.nth(row).click();
  }
  await expect(page.locator('.memory-list-facts strong')).toHaveCount(6);
});

test('a pin that fails late leaves the list where the owner has scrolled to', async ({ page }) => {
  await openList(page, 100);
  let fail = () => {};
  await page.route(/\/pin$/, (route) => {
    fail = () => void route.fulfill({ status: 500, json: {} });
  });
  await page.waitForTimeout(450);
  const row = page.locator('.memory-list-rows > li').nth(1);
  await row.locator('.memory-list-pin').click();
  await expect(row.getByText('Saving')).toBeVisible();
  await regionOf(page).evaluate((region) => region.scrollTo(0, 3000));
  const place = page.locator('.memory-list-link').nth(40);
  const before = await place.boundingBox();
  fail();
  await expect(row.locator('.memory-pin-notice')).toBeAttached();
  await nextDrawnFrame(page);
  await nextDrawnFrame(page);
  expect((await place.boundingBox())?.y).toBeCloseTo(before?.y ?? Number.NaN, 0);
});

for (const width of [320, 390, 1440]) {
  test(`the lines of a row stay when its memory was deleted: ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openList(page, 20);
    const row = page.locator('.memory-list-rows > li').nth(8);
    await row.locator('.memory-list-pin').evaluate((pin) => pin.scrollIntoView({ block: 'end' }));
    const widths = () =>
      row.evaluate((item) =>
        ['.memory-text', '.memory-list-facts'].map((part) => item.querySelector(part)?.clientWidth),
      );
    const before = await widths();
    // The facts stand under the button, and have the whole row.
    expect(before[1]).toBe(await row.evaluate(({ clientWidth }) => clientWidth));
    const json = { error: 'This memory does not exist' };
    await page.route(/\/api\/memories\/\d+(\/pin)?$/, (route) =>
      route.fulfill({ status: 404, json }),
    );
    await page.waitForTimeout(450);
    await row.locator('.memory-list-pin').click();
    await expect(row.getByText('This memory was deleted meanwhile.')).toBeInViewport({ ratio: 1 });
    await expect(row.getByRole('button')).toHaveCount(0);
    expect(await widths()).toEqual(before);
  });
}

for (const { width, isBeside } of [
  { width: 320, isBeside: false },
  { width: 360, isBeside: true },
  { width: 375, isBeside: true },
]) {
  test(`the pin stands beside the words where both fit, else below: ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await openList(page, 20);
    expect(await faults(page)).toEqual([]);
    // Its word is level with the first line of the text, or stands under all the words.
    const areLevel = await page.locator('.memory-list-rows > li').evaluateAll((rows) =>
      rows.map((row) => {
        const text = row.querySelector('.memory-text')?.getBoundingClientRect();
        const pin = row.querySelector('.memory-list-pin')?.getBoundingClientRect();
        if (!text || !pin) throw new Error('A row has no text or no pin');
        return Math.abs(text.top + 12 - (pin.top + pin.bottom) / 2) <= 1;
      }),
    );
    expect(new Set(areLevel)).toEqual(new Set([isBeside]));
    // Pin and Remove pin take the same room.
    const widths = await page
      .locator('.memory-list-pin')
      .evaluateAll((pins) => pins.map((pin) => pin.clientWidth));
    expect(new Set(widths).size).toBe(1);
  });

  for (const { how, pause, isRefused } of [
    { how: 'quick', pause: 120, isRefused: false },
    { how: 'slow', pause: 330, isRefused: false },
    { how: 'refused', pause: 330, isRefused: true },
  ]) {
    test(`steady taps on a pin stay with its row: ${width} px, ${how}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await openList(page, 20);
      const pressed: string[] = [];
      page.on('request', (request) => {
        if (request.url().endsWith('/pin')) pressed.push(request.url().split('/').at(-2) ?? '');
      });
      if (isRefused) await page.route(/\/pin$/, (route) => route.abort());
      const rows = page.locator('.memory-list-rows > li');
      // A pinned one with a short text, and one of three lines without a pin.
      for (const index of [0, 5]) {
        const row = rows.nth(index);
        await row.scrollIntoViewIfNeeded();
        const id = (await row.locator('a').getAttribute('href'))?.split('/').at(-1) ?? '';
        const box = await row.locator('.memory-list-pin').boundingBox();
        if (!box) throw new Error('The row has no pin');
        await page.waitForTimeout(450);
        pressed.length = 0;
        for (let tap = 0; tap < 6; tap += 1) {
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
          await page.waitForTimeout(pause);
        }
        expect(pressed).toEqual([id]);
        await expect(page).toHaveURL('/memories/list');
      }
    });
  }
}
