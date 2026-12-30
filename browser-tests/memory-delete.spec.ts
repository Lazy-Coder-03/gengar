import { expect, type Page } from '@playwright/test';
import { nextDrawnFrame, test } from './page-test.ts';

const DAY = '2026-01-05T09:30:00.000Z';
// For this long after a dialog or a page came no press counts.
const PAGE_PAUSE_MILLISECONDS = 500;
const LONG_TEXT = `Keeps ${'a list of seeds, sowing days and frost dates '.repeat(6)}`.slice(
  0,
  300,
);

function memory(id: number, text = `Waters bed ${id} on dry days`) {
  return {
    id: String(id),
    placeId: String(id),
    text,
    kind: 'preference',
    topics: [],
    strength: 0.5,
    isPinned: true,
    createdAt: DAY,
    linkedIds: [],
    lastUsedAt: null,
    endsOn: null,
    state: 'current',
    newerId: null,
    olderVersions: 2,
    sources: [{ chatId: '1', addedAt: DAY }],
    sourcesGone: null,
    history: [{ what: 'learned', at: DAY, before: [] }],
    historyCount: 1,
  };
}

/** Answers for the server, so that nothing is written. A delete gets this status. */
async function answerMemories(page: Page, memories = [memory(7, LONG_TEXT)], deleteStatus = 204) {
  const server = { memories, deletes: 0 };
  await page.route('**/api/memories', (route) =>
    route.fulfill({ json: { memories: server.memories, count: server.memories.length } }),
  );
  await page.route(/\/api\/memories\/\d+$/, (route) => {
    const id = route.request().url().split('/').at(-1);
    if (route.request().method() !== 'DELETE') {
      return route.fulfill({ json: server.memories.find((one) => one.id === id) });
    }
    server.deletes += 1;
    if (deleteStatus !== 204) return route.fulfill({ status: deleteStatus, json: { error: 'No' } });
    server.memories = server.memories.filter((one) => one.id !== id);
    return route.fulfill({ status: 204 });
  });
  return server;
}

async function installClock(page: Page) {
  await page.clock.install();
  // The clock leaves the time of a press as it is, and the page compares the two.
  await page.addInitScript(() => {
    Object.defineProperty(Event.prototype, 'timeStamp', { get: () => performance.now() });
  });
}

function partsOf(page: Page) {
  const question = page.getByRole('alertdialog', { name: 'Delete this memory?' });
  return {
    opener: page.getByRole('button', { name: 'Delete this memory' }),
    question,
    keep: question.getByRole('button', { name: 'Keep' }),
    deleteButton: question.locator('[data-act="delete"]'),
  };
}

function boxesOf(page: Page) {
  const { question, keep, deleteButton } = partsOf(page);
  return Promise.all([question, keep, deleteButton].map((part) => part.boundingBox()));
}

for (const width of [320, 360, 375]) {
  for (const place of ['middle', 'right end']) {
    test(`steady taps that open the question never reach Delete: ${width} px, ${place}`, async ({
      page,
    }) => {
      test.skip(test.info().project.name !== 'phone', 'The widths are those of a phone');
      const server = await answerMemories(page);
      await page.setViewportSize({ width, height: 740 });
      await installClock(page);
      await page.goto('/memories/7');
      const { opener, question, keep, deleteButton } = partsOf(page);
      await expect(opener).toBeVisible();
      await page.clock.runFor(PAGE_PAUSE_MILLISECONDS);
      await opener.click();
      await expect(question).toBeVisible();
      const deleteBox = await deleteButton.boundingBox();
      await page.clock.runFor(PAGE_PAUSE_MILLISECONDS);
      await keep.click();
      await expect(question).toBeHidden();
      await page.clock.runFor(1000);

      // On a longer page the opener can stand at the height of Delete.
      await opener.evaluate((button, top) => {
        const contents = button.closest<HTMLElement>('.one-memory');
        if (contents) contents.style.paddingBlock = '700px';
        const region = button.closest('.memories-page');
        region?.scrollBy(0, button.getBoundingClientRect().top - top);
      }, deleteBox?.y ?? 0);
      const box = await opener.boundingBox();
      if (!box || !deleteBox) throw new Error('A button is not drawn');
      // A scroll goes by whole pixels, and a centred question can stand on half of one.
      expect(Math.abs(box.y - deleteBox.y)).toBeLessThan(1);

      const x = place === 'middle' ? box.x + box.width / 2 : box.x + box.width - 2;
      for (let taps = 0; taps < 16; taps += 1) {
        await page.touchscreen.tap(x, box.y + box.height / 2);
        await page.clock.runFor(200);
      }
      await expect(question).toBeVisible();
      await expect(deleteButton).toHaveText('Delete');
      expect(server.deletes).toBe(0);
    });
  }
}

test('at 320 px with text at 200 % both buttons are whole', async ({ page }) => {
  await answerMemories(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/memories/7');
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  const { opener, question, keep, deleteButton } = partsOf(page);
  await opener.click();
  for (const button of [keep, deleteButton]) {
    await button.scrollIntoViewIfNeeded();
    const [box, frame] = [await button.boundingBox(), await question.boundingBox()];
    if (!box || !frame) throw new Error('A button is not drawn');
    expect(box.height).toBeGreaterThanOrEqual(48);
    expect(box.x).toBeGreaterThanOrEqual(frame.x);
    expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width);
    expect(box.y).toBeGreaterThanOrEqual(frame.y);
    expect(box.y + box.height).toBeLessThanOrEqual(frame.y + frame.height);
    expect(await button.evaluate((one) => one.scrollWidth <= one.clientWidth)).toBe(true);
  }
  const isWide = await question.evaluate((dialog) => dialog.scrollWidth > dialog.clientWidth);
  expect(isWide).toBe(false);
});

for (const [status, sentence] of [
  [500, 'Not deleted. Press Delete to try again.'],
  [401, 'Your login has ended.'],
] as const) {
  test(`a failure moves nothing over it: ${status}`, async ({ page }) => {
    await answerMemories(page, [memory(7, LONG_TEXT)], status);
    await page.goto('/memories/7');
    const { opener, question, keep, deleteButton } = partsOf(page);
    await opener.click();
    await expect(keep).toBeFocused();
    const before = await boxesOf(page);
    await expect(deleteButton).toHaveAttribute('aria-disabled', 'false');
    await deleteButton.click();
    await expect(question.getByRole('alert')).toContainText(sentence);
    expect(await boxesOf(page)).toEqual(before);
  });
}

test('the warning is whole in view as the question opens on the smallest phone', async ({
  page,
}) => {
  await answerMemories(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/memories/7');
  const { opener, question } = partsOf(page);
  await opener.click();
  await expect(question.getByText('This cannot be undone.')).toBeInViewport({ ratio: 1 });
});

test('a changed memory shows as it is now, and steady taps on Delete do not delete it', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'phone', 'The width is that of a phone');
  await answerMemories(page);
  const text = `Now ${LONG_TEXT}`.slice(0, 300);
  const asked: string[] = [];
  await page.route(/\/api\/memories\/\d+$/, (route) => {
    const request = route.request();
    if (request.method() !== 'DELETE') return route.fallback();
    asked.push(`${request.url().split('/').at(-1)} ${request.postData()}`);
    if (asked.length > 1) return route.fulfill({ status: 204 });
    const current = { id: '9', text, olderVersions: 3, isPinned: true };
    return route.fulfill({ status: 409, json: { error: 'No', refused: 'changed', current } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await installClock(page);
  await page.goto('/memories/7');
  const { opener, question, deleteButton } = partsOf(page);
  await expect(opener).toBeVisible();
  await page.clock.runFor(PAGE_PAUSE_MILLISECONDS);
  await opener.click();
  await page.clock.runFor(1000);
  await deleteButton.tap();
  await expect(question.getByRole('alert')).toHaveText(
    'Not deleted: this memory was changed since you opened it. This is how it is now.',
  );
  await expect(question.getByText(text)).toBeInViewport({ ratio: 1 });
  await expect(question.getByText('3 older versions')).toBeVisible();

  const box = await deleteButton.boundingBox();
  if (!box) throw new Error('Delete is not drawn');
  for (let taps = 0; taps < 10; taps += 1) {
    await page.clock.runFor(200);
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  }
  await page.clock.runFor(700);
  await expect(deleteButton).toHaveAttribute('aria-disabled', 'true');
  expect(asked).toEqual(['7 {"olderVersions":2}']);
  await page.clock.runFor(1000);
  await deleteButton.tap();
  await expect(question).toBeHidden();
  await expect(page.locator('.frame > [role="status"]')).toHaveText('Deleted.');
  expect(asked).toEqual(['7 {"olderVersions":2}', '9 {"olderVersions":3}']);
});

test('at 320 px with text at 200 % a changed memory shows from its start', async ({ page }) => {
  const current = { id: '9', text: `Now ${LONG_TEXT}`, olderVersions: 3, isPinned: true };
  await answerMemories(page);
  await page.route(/\/api\/memories\/\d+$/, (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    return route.fulfill({ status: 409, json: { error: 'No', refused: 'changed', current } });
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/memories/7');
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  const { opener, question, deleteButton } = partsOf(page);
  await opener.click();
  await expect(deleteButton).toHaveAttribute('aria-disabled', 'false');
  await deleteButton.click();
  await expect(question.getByRole('alert')).toContainText('this memory was changed');
  await nextDrawnFrame(page);
  await expect(question.getByRole('heading')).toBeInViewport({ ratio: 1 });
  const text = await question.getByText(current.text).boundingBox();
  const words = await question.locator('.delete-question-middle').boundingBox();
  if (!text || !words) throw new Error('The words are not drawn');
  // The first line of the text, 48 px high, stands in the part that scrolls.
  expect(text.y).toBeGreaterThanOrEqual(words.y);
  expect(text.y + 48).toBeLessThanOrEqual(words.y + words.height + 1);
  await expect(deleteButton).toBeInViewport({ ratio: 1 });
});

test('low windows scroll the words by the keys on the buttons, under a line', async ({ page }) => {
  await answerMemories(page);
  await page.setViewportSize({ width: 390, height: 400 });
  await page.goto('/memories/7');
  const { opener, question, keep, deleteButton } = partsOf(page);
  await opener.click();
  await expect(keep).toBeInViewport({ ratio: 1 });
  await expect(deleteButton).toBeInViewport({ ratio: 1 });
  const words = question.locator('.delete-question-middle');
  expect(await words.evaluate((one) => one.scrollHeight > one.clientHeight)).toBe(true);
  await expect(question.locator('.delete-question-bottom')).toHaveCSS('border-top-width', '1px');

  const last = question.getByText('The chat it came from stays.');
  await expect(last).not.toBeInViewport({ ratio: 1 });
  await expect(question.getByText('This cannot be undone.')).toBeInViewport({ ratio: 1 });
  await expect(keep).toBeFocused();
  await page.keyboard.press('End');
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(keep).toBeFocused();
  const [lastBox, wordsBox] = [await last.boundingBox(), await words.boundingBox()];
  if (!lastBox || !wordsBox) throw new Error('The words are not drawn');
  const room = wordsBox.y + wordsBox.height - (lastBox.y + lastBox.height);
  expect(room).toBeCloseTo(16, 0);

  // The dialog cuts a ring that reaches out of the part.
  await words.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(words).toBeFocused();
  await expect(words).toHaveCSS('outline-style', 'solid');
  await expect(words).toHaveCSS('outline-offset', '-2px');
});

test('a deleted memory leaves the list where it was, with the focus on the next row', async ({
  page,
}) => {
  await answerMemories(
    page,
    Array.from({ length: 60 }, (_, index) => memory(index + 1)),
  );
  await page.goto('/memories/list');
  const row = page.locator('a[href="/memories/30"]');
  await row.scrollIntoViewIfNeeded();
  await page.waitForTimeout(PAGE_PAUSE_MILLISECONDS);
  const before = await row.boundingBox();
  await row.click();
  const { opener, deleteButton } = partsOf(page);
  await opener.click();
  await expect(deleteButton).toHaveAttribute('aria-disabled', 'false');
  await deleteButton.click();
  await expect(page).toHaveURL('/memories/list');
  await expect(row).toHaveCount(0);
  const next = page.locator('a[href="/memories/31"]');
  await expect(next).toBeFocused();
  expect((await next.boundingBox())?.y).toBeCloseTo(before?.y ?? 0, 0);
  await expect(page.locator('.frame > [role="status"]')).toHaveText('Deleted.');
});

test('when every row in view is gone the list goes on at the next one', async ({ page }) => {
  const server = await answerMemories(
    page,
    Array.from({ length: 90 }, (_, index) => memory(index + 1)),
  );
  await page.goto('/memories/list');
  await page.locator('a[href="/memories/30"]').evaluate((row) => row.scrollIntoView());
  await nextDrawnFrame(page);
  // Rows above the view go as well, so that the old scroll would lead far below.
  server.memories = server.memories.filter(({ id }) => Number(id) < 10 || Number(id) > 50);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('a[href="/memories/30"]')).toHaveCount(0);
  await nextDrawnFrame(page);
  await expect(page.locator('a[href="/memories/51"]')).toBeInViewport();
});
