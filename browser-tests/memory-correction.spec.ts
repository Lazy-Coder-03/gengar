import { expect, type Locator, type Page } from '@playwright/test';
import { nextDrawnFrame, placeOf, test } from './page-test.ts';

const DAY = '2026-01-05T09:30:00.000Z';
const LONG_TEXT = `${'Keeps a list of seeds, sowing days and frost dates '.repeat(7).slice(0, 299)}.`;
const TYPED = 'Keeps a list of seeds';

function memory(id: string, text: string) {
  return {
    id,
    placeId: '7',
    text,
    kind: 'preference',
    topics: ['garden'],
    strength: 0.5,
    isPinned: false,
    createdAt: DAY,
    linkedIds: [],
    lastUsedAt: null,
    endsOn: null,
    state: 'current',
    newerId: null,
    olderVersions: 0,
    sources: [{ chatId: '1', addedAt: DAY }],
    sourcesGone: null,
    history: [{ what: 'learned', at: DAY, before: [] }],
    historyCount: 1,
  };
}

/** Answers for the server, so that nothing is written, and opens the field for memory 7. */
async function openField(page: Page, text: string, refusal?: { status: number; json: object }) {
  await page.route(/\/api\/memories\/\d+$/, (route) => {
    const id = route.request().url().split('/').at(-1) ?? '';
    return route.fulfill({ json: memory(id, id === '12' ? TYPED : text) });
  });
  await page.route(/\/api\/memories\/\d+\/text$/, (route) =>
    route.fulfill(refusal ?? { json: { id: '12' } }),
  );
  await page.goto('/memories/7');
}

function partsOf(page: Page) {
  return {
    correct: page.getByRole('button', { name: 'Correct' }),
    field: page.getByRole('textbox', { name: 'What Gengar should remember' }),
    count: page.locator('.memory-correction-count'),
    cancel: page.getByRole('button', { name: 'Cancel' }),
    save: page.locator('.memory-correction-button[data-act="save"]'),
    problem: page.locator('.memory-correction-problem'),
  };
}

async function pressCorrect(page: Page) {
  const { correct, field } = partsOf(page);
  await expect(correct).toBeVisible();
  // For this long after it came no press counts.
  await page.waitForTimeout(500);
  await correct.click();
  await expect(field).toBeFocused();
  await page.waitForTimeout(500);
}

function setTextSize(page: Page, textSize: number) {
  return page.addInitScript((size) => {
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.fontSize = `${size}%`;
    });
  }, textSize);
}

async function expectWhole(...parts: Locator[]) {
  for (const part of parts) {
    // The browser's own scroll if needed leaves a part that is cut by less than half a pixel.
    await part.evaluate((one) => one.scrollIntoView({ block: 'center' }));
    await expect(part).toBeInViewport({ ratio: 1 });
    expect(await part.evaluate((one) => one.scrollWidth <= one.clientWidth)).toBe(true);
  }
}

const CHANGED = {
  status: 409,
  json: {
    error: 'No',
    refused: 'changed',
    current: { id: '9', text: LONG_TEXT.toUpperCase(), isPinned: false },
  },
};

for (const [width, height, textSize] of [
  [390, 844, 100],
  [320, 640, 110],
  [320, 640, 200],
  [360, 740, 110],
  [360, 740, 200],
] as const) {
  test(`the field, the count and both buttons are whole: ${width} px, ${textSize} %`, async ({
    page,
  }) => {
    test.skip(test.info().project.name !== 'phone', 'The widths are those of a phone');
    await page.setViewportSize({ width, height });
    await setTextSize(page, textSize);
    await openField(page, LONG_TEXT, CHANGED);
    await pressCorrect(page);
    const { field, count, cancel, save, problem } = partsOf(page);
    await expect(count).toHaveText('300 of 300');
    expect((await placeOf(count)).right).toBeCloseTo((await placeOf(field)).right, 0);

    // A keyboard takes about 300 px away.
    await page.setViewportSize({ width, height: height - 300 });
    await nextDrawnFrame(page);
    const fieldBox = await field.boundingBox();
    expect(fieldBox?.height).toBeLessThanOrEqual(height - 300);
    await expect(field).toBeInViewport({ ratio: 1 });
    // The caret stands at the end.
    const below = (one: HTMLElement) => one.scrollHeight - one.clientHeight - one.scrollTop;
    expect(await field.evaluate(below)).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width, height });

    await field.fill(`${LONG_TEXT} and more`);
    await expect(count).toHaveText('9 characters too many.');
    await expectWhole(field, count, cancel, save);
    for (const button of [cancel, save]) {
      expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(48);
    }

    // What the memory now says is in sight before the next press counts.
    await field.fill(TYPED);
    await save.click();
    await expect(problem).toContainText('It now says');
    await expect(problem).toBeFocused();
    const region = await page.locator('.memories-page').boundingBox();
    const text = await problem.locator('.memory-text').boundingBox();
    if (!region || !text) throw new Error('The changed text is not drawn');
    // Its first line at least.
    expect(text.y).toBeGreaterThanOrEqual(region.y);
    expect(text.y + (24 * textSize) / 100).toBeLessThanOrEqual(region.y + region.height);
    const isWide = await page
      .locator('.memories-page')
      .evaluate((one) => one.scrollWidth > one.clientWidth);
    expect(isWide).toBe(false);
  });
}

test('the field grows with its text, and the new text stands where it was', async ({ page }) => {
  await openField(page, 'Keeps a list');
  await pressCorrect(page);
  const { field, save, correct } = partsOf(page);
  const oneLine = (await field.boundingBox())?.height ?? 0;
  await field.fill(LONG_TEXT);
  expect((await field.boundingBox())?.height).toBeGreaterThan(oneLine + 20);
  expect(await field.evaluate((one) => one.scrollHeight <= one.clientHeight)).toBe(true);
  // A pasted text of two lines, and the key that saves.
  await field.fill('Keeps a list\nof seeds');
  await expect(field).toHaveValue(TYPED);
  await field.press('Enter');
  await expect(page).toHaveURL('/memories/12');
  const text = page.getByRole('heading', { name: TYPED });
  await expect(text).toBeFocused();
  await expect(text).toBeInViewport({ ratio: 1 });
  await expect(save).toHaveCount(0);
  await expect(page.locator('.frame > [role="status"]')).toHaveText('Corrected.');
  await page.waitForTimeout(500);
  await correct.click();
  await page.keyboard.press('Escape');
  await expect(correct).toBeFocused();
});

/** The server stores the correction of memory 7, and its answer is cut off. */
async function loseAnswer(page: Page, isReadLostToo: boolean) {
  const history = [{ what: 'corrected', at: '2026-06-09T14:05:00.000Z', before: ['Keeps a list'] }];
  let isStored = false;
  await page.route(/\/api\/memories\/\d+$/, (route) => {
    const id = route.request().url().split('/').at(-1);
    if (id === '12') return route.fulfill({ json: { ...memory('12', TYPED), history } });
    const older = { ...memory('7', 'Keeps a list'), state: 'older', newerId: '12', history };
    if (!isStored) return route.fulfill({ json: memory('7', 'Keeps a list') });
    return isReadLostToo ? route.abort() : route.fulfill({ json: older });
  });
  await page.route(/\/api\/memories\/\d+\/text$/, (route) => {
    isStored = true;
    return route.abort();
  });
}

test('a correction whose answer is cut off ends on the new version', async ({ page }) => {
  await loseAnswer(page, false);
  await page.goto('/memories/7');
  await pressCorrect(page);
  const { field, save } = partsOf(page);
  await field.fill(TYPED);
  await save.click();
  await expect(page).toHaveURL('/memories/12');
  await expect(page.getByRole('heading', { name: TYPED })).toBeFocused();
  await expect(page.locator('.frame > [role="status"]')).toHaveText('Corrected.');
});

for (const [width, height, textSize] of [
  [390, 844, 100],
  [320, 640, 200],
] as const) {
  test(`what is not known of a correction is whole: ${width} px, ${textSize} %`, async ({
    page,
  }) => {
    test.skip(test.info().project.name !== 'phone', 'The widths are those of a phone');
    await page.setViewportSize({ width, height });
    await setTextSize(page, textSize);
    await loseAnswer(page, true);
    await page.goto('/memories/7');
    await pressCorrect(page);
    const { field, cancel, save, problem } = partsOf(page);
    await field.fill(TYPED);
    await save.click();
    await expect(problem).toHaveText('Whether it was saved is not known.');
    await expect(save).toHaveText('Save correction');
    await expect(field).toHaveValue(TYPED);
    await expectWhole(problem, cancel, save);
  });
}

/** Opens memory 7 from a list, below these rows and above one more. */
async function openFromList(page: Page, text: string, rowsAbove: object[] = []) {
  const memories = [...rowsAbove, memory('7', text), memory('8', LONG_TEXT)];
  await page.route('**/api/memories', (route) =>
    route.fulfill({ json: { memories, count: memories.length } }),
  );
  await openField(page, text);
  await page.goto('/memories/list');
  await page.waitForTimeout(500);
  await page.getByRole('link', { name: text, exact: true }).click();
  await expect(page).toHaveURL('/memories/7');
}

test('Correct opens after Back and Forward with a half-typed text', async ({ page }) => {
  await openFromList(page, 'Keeps a list');
  const { field, save, correct } = partsOf(page);
  await pressCorrect(page);
  await field.fill('Keeps a list of se');
  await page.goBack();
  await expect(page).toHaveURL('/memories/list');
  await page.goForward();
  await expect(correct).toBeVisible();
  await expect(field).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Keeps a list' })).toBeVisible();
  await pressCorrect(page);
  await expect(field).toHaveValue('Keeps a list of se');
  await page.keyboard.type('eds');
  await expect(field).toHaveValue(TYPED);
  await expect(save).toHaveAttribute('aria-disabled', 'false');
});

const TWO_LINES = 'Drinks green tea without milk, and with a slice of lemon in the late afternoon';

/** Has the answer to a correction of memory 7 lost once the list is back, far down it. */
async function failFarDown(page: Page) {
  const rowsAbove = Array.from({ length: 60 }, (_, index) =>
    memory(String(100 + index), `Waters bed ${index} on dry days`),
  );
  await openFromList(page, TWO_LINES, rowsAbove);
  const answer = Promise.withResolvers<void>();
  await page.route(/\/api\/memories\/\d+\/text$/, async (route) => {
    await answer.promise;
    // The read after it is lost as well, which gives the longest words.
    await page.route(/\/api\/memories\/7$/, (read) => read.abort());
    await route.abort();
  });
  await pressCorrect(page);
  const { field, save } = partsOf(page);
  await field.fill(TYPED);
  await save.click();
  await page.goBack();
  const row = page.getByRole('link', { name: TWO_LINES, exact: true });
  await expect(row).toBeFocused();
  await page.waitForTimeout(500);
  return { row, answer };
}

/** How the line stands at the top of what scrolls, and how far it covers what has the focus. */
function placeOfWords(page: Page) {
  return page.locator('.memories-page').evaluate((region) => {
    const notice = region.querySelector('.all-memories-notice');
    const focused = document.activeElement;
    if (!notice || !focused) throw new Error('There is no line, or no focus');
    const { top, bottom, height } = notice.getBoundingClientRect();
    const place = region.getBoundingClientRect();
    return {
      fromTop: top - place.top,
      share: height / place.height,
      covered: bottom - focused.getBoundingClientRect().top,
      ground: getComputedStyle(notice).backgroundColor,
      scrolled: region.scrollTop,
    };
  });
}

// At the top the line stands under the 52 px of Map and List. In little room the page scrolls them
// away for the field.
for (const [width, height, textSize, share, atTop] of [
  [390, 844, 100, 0.1, 52],
  [1440, 900, 100, 0.1, 52],
  [390, 480, 100, 0.2, 52],
  [320, 640, 100, 0.16, 52],
  [320, 640, 200, 0.5, 0],
] as const) {
  test(`the line stays in sight far down the list: ${width} x ${height}, ${textSize} %`, async ({
    page,
  }) => {
    test.skip(test.info().project.name !== (width < 900 ? 'phone' : 'desktop'), 'Another width');
    await page.setViewportSize({ width, height });
    await setTextSize(page, textSize);
    const { row, answer } = await failFarDown(page);
    const before = await row.boundingBox();
    answer.resolve();
    const words = page.locator('.memory-deleted-words');
    await expect(words).toHaveText(`Not known whether this was corrected: “${TWO_LINES}”.`);
    await nextDrawnFrame(page);
    await nextDrawnFrame(page);
    await expect(words).toBeInViewport({ ratio: 1 });
    for (const part of [words, row]) {
      expect(await part.evaluate((one) => one.scrollWidth <= one.clientWidth)).toBe(true);
    }
    // No row moves as it comes, unless it would cover the one that has the focus.
    const { bottom } = await placeOf(page.locator('.all-memories-notice'));
    const expected = Math.max(before?.y ?? Number.NaN, bottom);
    expect((await row.boundingBox())?.y).toBeCloseTo(expected, 0);
    const placed = await placeOfWords(page);
    expect(placed.scrolled).toBeGreaterThan(2000);
    expect(placed.fromTop).toBe(0);
    expect(placed.share).toBeLessThan(share);
    expect(placed.covered).toBeLessThanOrEqual(0);
    expect(placed.ground).toBe('rgb(17, 12, 25)');
    for (let step = 0; step < 16; step += 1) {
      await page.keyboard.press('Shift+Tab');
      expect((await placeOfWords(page)).covered).toBeLessThanOrEqual(0);
    }
    // At the top it stands over the field, which then has the focus whole.
    await page.locator('.memories-page').evaluate((region) => region.scrollTo(0, 300));
    await page.getByRole('searchbox').focus();
    const atField = await placeOfWords(page);
    expect(atField.fromTop).toBe(atTop);
    expect(atField.covered).toBeLessThanOrEqual(0);
  });
}

test('the line does not cover the row that has the focus as it comes', async ({ page }) => {
  const { row, answer } = await failFarDown(page);
  await row.evaluate((link) => {
    const region = link.closest('.memories-page');
    if (!region) throw new Error('There is no region');
    region.scrollTop += link.getBoundingClientRect().top - region.getBoundingClientRect().top - 4;
  });
  await nextDrawnFrame(page);
  answer.resolve();
  await expect(page.locator('.memory-deleted-words')).toBeInViewport({ ratio: 1 });
  await expect.poll(async () => (await placeOfWords(page)).covered).toBeLessThanOrEqual(0);
});

for (const [width, height] of [
  [390, 844],
  [375, 553],
] as const) {
  test(`a read that fails stands under the line: ${width} x ${height}`, async ({ page }) => {
    test.skip(test.info().project.name !== 'phone', 'The widths are those of a phone');
    await page.setViewportSize({ width, height });
    const { answer } = await failFarDown(page);
    answer.resolve();
    const words = page.locator('.memory-deleted-words');
    await expect(words).toBeInViewport({ ratio: 1 });
    await page.route('**/api/memories', (route) => route.fulfill({ status: 500, json: {} }));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const again = page.getByRole('button', { name: 'Try again' });
    await expect(again).toBeInViewport({ ratio: 1 });
    await expect(words).toBeInViewport({ ratio: 1 });
    expect((await placeOf(words)).bottom).toBeLessThanOrEqual((await again.boundingBox())?.y ?? 0);
    await nextDrawnFrame(page);
    expect((await placeOfWords(page)).share).toBeLessThan(0.36);
    for (let step = 0; step < 12; step += 1) {
      await page.keyboard.press('Shift+Tab');
      expect((await placeOfWords(page)).covered).toBeLessThanOrEqual(0);
    }
  });
}

test('a kept text is told as not saved, in as many lines as the usual words', async ({ page }) => {
  await openFromList(page, 'Keeps a list');
  await pressCorrect(page);
  const { field, save } = partsOf(page);
  await field.fill(TYPED);
  await page.goBack();
  await page.goForward();
  await pressCorrect(page);
  await expect(field).toHaveAccessibleDescription(
    /^Not saved yet\. This is what you typed before\./,
  );
  const widths = test.info().project.name === 'phone' ? [320, 360, 375, 390, 412, 430] : [1440];
  const places = async () => {
    const tops: number[] = [];
    for (const width of widths) {
      for (const textSize of [100, 200]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate((size) => {
          document.documentElement.style.fontSize = `${size}%`;
        }, textSize);
        tops.push((await save.boundingBox())?.y ?? Number.NaN);
      }
    }
    return tops;
  };
  const kept = await places();
  await field.press('x');
  await expect(field).toHaveAccessibleDescription(
    /^One line\. The old text stays in the history\./,
  );
  await field.press('Backspace');
  // The buttons stand still under a finger.
  expect(await places()).toEqual(kept);
});

test('a list that returns with the line has its rows where they were', async ({ page }) => {
  const { row, answer } = await failFarDown(page);
  const before = await row.boundingBox();
  // No row is opened, so only the scroll tells the place.
  await page.getByRole('button', { name: 'Back to chat' }).click();
  await expect(page.locator('.memories-page')).toHaveCount(0);
  answer.resolve();
  await expect(page.locator('.frame > [role="status"]')).toContainText('Not known whether');
  await page.goBack();
  await expect(page.locator('.memory-deleted-words')).toBeInViewport({ ratio: 1 });
  await nextDrawnFrame(page);
  await nextDrawnFrame(page);
  expect((await row.boundingBox())?.y).toBeCloseTo(before?.y ?? Number.NaN, 0);
});
