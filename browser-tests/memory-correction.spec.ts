import { expect, type Page } from '@playwright/test';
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
    await page.addInitScript((size) => {
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = `${size}%`;
      });
    }, textSize);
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
    for (const part of [field, count, cancel, save]) {
      // The browser's own scroll if needed leaves a part that is cut by less than half a pixel.
      await part.evaluate((one) => one.scrollIntoView({ block: 'center' }));
      await expect(part).toBeInViewport({ ratio: 1 });
      expect(await part.evaluate((one) => one.scrollWidth <= one.clientWidth)).toBe(true);
    }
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
