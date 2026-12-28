import { type APIRequestContext, expect, type Page } from '@playwright/test';
import { type ChosenFigures, chooseFigures } from './chosen-figures.ts';
import { makeChat, placeOf, REPLY_TIMEOUT, test, WHOLE_REPLY } from './page-test.ts';

const CREDIT = {
  usedUsd: 41.2,
  sizeUsd: 200,
  cycleStart: '2026-12-01T00:00:00.000Z',
  cycleEnd: '2027-01-01T00:00:00.000Z',
};

const KNOWN = {
  costUsd: 1.27,
  usage: {
    inputTokens: 1000,
    outputTokens: 500,
    cacheReadTokens: 88_000,
    cacheWriteTokens: 11_000,
  },
  contextUse: {
    tokens: 84_000,
    limitTokens: 200_000,
    compactsAtTokens: 167_000,
    parts: [
      { name: 'System prompt', tokens: 3100 },
      { name: 'MCP tools', tokens: 0 },
      { name: 'System tools', tokens: 12_000 },
      { name: 'Messages', tokens: 68_900 },
    ],
  },
};

const UNKNOWN = { costUsd: null, usage: null, contextUse: null };

function field(page: Page) {
  return page.getByRole('textbox', { name: 'Message' });
}

function modelControl(page: Page) {
  return page.getByRole('button', { name: /^Model and effort for the next message: / });
}

function contextControl(page: Page) {
  return page.getByRole('button', { name: /^Context and cost: / });
}

function sheet(page: Page) {
  return page.getByRole('dialog', { name: 'Context and cost' });
}

/** The rows of the sheet, each with its value. */
function rows(page: Page) {
  return sheet(page)
    .locator('.context-sheet-row')
    .evaluateAll((all) =>
      all.map((row) => Array.from(row.children, (part) => part.textContent).join(': ')),
    );
}

function skipUnlessOn(project: 'phone' | 'desktop') {
  test.skip(test.info().project.name !== project, `Only a ${project} shows this`);
}

async function sizeOf(page: Page, selector: string) {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`Nothing is drawn for ${selector}`);
  return box;
}

/** Runs in the page. */
async function waitForMotion(element: Element) {
  await Promise.all(element.getAnimations().map((animation) => animation.finished));
}

/** For 400 ms after the sheet opened or closed no press counts. */
async function waitForPresses(page: Page) {
  await page.waitForTimeout(450);
}

async function openSheet(page: Page) {
  await contextControl(page).click();
  await expect(sheet(page)).toBeVisible();
  await sheet(page).evaluate(waitForMotion);
  await waitForPresses(page);
}

/** A chat with one reply that has ended, whose figures the test chooses. */
async function openChatOf(page: Page, request: APIRequestContext, figures: ChosenFigures) {
  await chooseFigures(page, figures);
  const chatId = await makeChat(request, 'Which leeks are sweet?');
  await page.goto(`/chats/${chatId}`);
  await expect(page.locator('.reply-markdown')).toHaveText(WHOLE_REPLY, REPLY_TIMEOUT);
  // The page reads the chat after the reply's end, and only that read has its figures.
  await page.reload();
  await expect(contextControl(page)).toBeVisible();
}

test('the control and the sheet tell the figures of the chat', async ({ page, request }) => {
  await openChatOf(page, request, { reply: KNOWN, credit: CREDIT });
  await expect(contextControl(page)).toHaveText('42% full');
  await expect(contextControl(page)).toHaveAccessibleName('Context and cost: 42% full');
  await openSheet(page);
  await expect(sheet(page).getByRole('button', { name: 'Close' })).toBeFocused();
  expect(await rows(page)).toEqual([
    'Held by the model: 84k of 200k tokens, 42%',
    'System prompt: 3.1k',
    'System tools: 12k',
    'Messages: 69k',
    'Cost of its replies: $1.27',
    'Read from cache, all replies: 88%',
    'Used this cycle: $41.20 of $200, 21%',
    expect.stringMatching(/^Next cycle starts: (1 January|January 1)$/),
  ]);
  await expect(sheet(page)).toContainText('Compacts by itself at 167k tokens.');
  await expect(sheet(page)).toContainText('Gengar’s own count, not the bill.');
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toBeHidden();
  await expect(contextControl(page)).toBeFocused();
});

test('replies without a cost are not known, and never $0.00', async ({ page, request }) => {
  await openChatOf(page, request, { reply: UNKNOWN, credit: CREDIT });
  await expect(contextControl(page)).toHaveText('?% full');
  await expect(contextControl(page)).toHaveAccessibleName('Context and cost: ?% full, not known');
  await openSheet(page);
  expect((await rows(page)).slice(0, 3)).toEqual([
    'Held by the model: Not known',
    'Cost of its replies: Not known',
    'Read from cache, all replies: Not known',
  ]);
  await expect(sheet(page)).not.toContainText('$0.00');
});

test('the number changes in place once the reply has ended', async ({ page, request }) => {
  const reply = { ...KNOWN };
  await openChatOf(page, request, { reply, credit: CREDIT });
  const before = await contextControl(page).boundingBox();
  reply.contextUse = { ...KNOWN.contextUse, tokens: 18_000 };
  await field(page).fill('And which beans?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await expect(contextControl(page)).toHaveText('42% full');
  await expect(contextControl(page)).toHaveText('9% full', REPLY_TIMEOUT);
  expect(await contextControl(page).boundingBox()).toEqual(before);
});

for (const { width, height, contextHeight, gap } of [
  { width: 390, height: 98, contextHeight: 48, gap: 8 },
  { width: 320, height: 98, contextHeight: 48, gap: 0 },
  { width: 1440, height: 94, contextHeight: 44, gap: 8 },
]) {
  test(`the box is ${height} high with both controls at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/');
    await expect(contextControl(page)).toHaveText('0% full');
    expect((await sizeOf(page, '.ledge-column')).height).toBeCloseTo(height, 0);
    const model = await sizeOf(page, '.ledge-controls-model');
    const context = await sizeOf(page, '.ledge-controls-context');
    expect(context.x - model.x - model.width).toBeCloseTo(gap, 0);
    expect(context.y).toBeCloseTo(model.y, 0);
    expect(context.height).toBeCloseTo(contextHeight, 0);
    expect((await sizeOf(page, '.ledge-button')).x).toBeGreaterThanOrEqual(
      context.x + context.width + 4,
    );
    // No number is wider than the largest one.
    await contextControl(page).evaluate((control) => {
      control.textContent = '100% full';
    });
    expect((await sizeOf(page, '.ledge-controls-context')).width).toBeCloseTo(context.width, 1);
  });
}

for (const width of [360, 320]) {
  test(`the box is 98 high at ${width} px when the use is not known`, async ({ page, request }) => {
    await openChatOf(page, request, { reply: UNKNOWN });
    await page.setViewportSize({ width, height: 740 });
    await expect(contextControl(page)).toHaveText('?% full');
    expect((await sizeOf(page, '.ledge-column')).height).toBeCloseTo(98, 0);
  });
}

test('at 360 px Send stays beside the controls with text at 110 %', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  await expect(contextControl(page)).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '110%';
  });
  const model = await sizeOf(page, '.ledge-controls-model');
  const button = await sizeOf(page, '.ledge-button');
  expect(button.y + button.height).toBeCloseTo(model.y + model.height, 0);
});

test('the longest words fit at 320 px with large text', async ({ page, request }) => {
  await openChatOf(page, request, { reply: UNKNOWN });
  await page.setViewportSize({ width: 320, height: 700 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await expect(contextControl(page)).toHaveText('?% full');
  const box = await placeOf(page.locator('.ledge-column'));
  for (const control of [modelControl(page), contextControl(page)]) {
    expect((await placeOf(control)).right).toBeLessThanOrEqual(box.right - 6);
    const isCutOff = await control.evaluate(
      (element) => element.scrollWidth > element.clientWidth + 1,
    );
    expect(isCutOff).toBe(false);
  }
});

for (const height of [568, 700]) {
  test(`Send stands whole in its box under a notice: 320 by ${height}, large text, use not known`, async ({
    page,
    request,
  }) => {
    await openChatOf(page, request, { reply: UNKNOWN });
    await page.route('**/api/chats/*/messages', (route) => route.abort());
    await page.setViewportSize({ width: 320, height });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    await field(page).fill('Name two autumn soups\n\nand\n\na\n\nbread');
    const send = page.getByRole('button', { name: 'Send', exact: true });
    await send.click();
    const notice = page.locator('.ledge-notice:not([data-closing])');
    await expect(notice).toContainText('Not sent: no connection');
    await notice.evaluate(waitForMotion);
    await expect(contextControl(page)).toHaveText('?% full');
    const { bottom } = await placeOf(send);
    expect(bottom).toBeLessThanOrEqual(height);
    expect((await placeOf(page.locator('.ledge-column'))).bottom - bottom).toBeCloseTo(6, 0);
    const model = await sizeOf(page, '.ledge-controls-model');
    const context = await sizeOf(page, '.ledge-controls-context');
    // Beside it, with no gap in so narrow a box.
    expect(context.x).toBeCloseTo(model.x + model.width, 0);
  });
}

test('on a desktop the sheet is a panel over its control', async ({ page }) => {
  skipUnlessOn('desktop');
  await page.goto('/');
  await openSheet(page);
  const panel = await placeOf(sheet(page));
  const context = await sizeOf(page, '.ledge-controls-context');
  expect(panel.right - panel.left).toBeCloseTo(384, 0);
  expect(panel.left).toBeCloseTo(context.x, 0);
  expect(context.y - panel.bottom).toBeCloseTo(4, 0);
});

test('the credit is used up', async ({ page, request }) => {
  const sentence = "This cycle's credit of $200 is used up. The next cycle starts on 2027-01-01";
  await openChatOf(page, request, {
    reply: KNOWN,
    credit: { ...CREDIT, usedUsd: 200.31 },
    refusedSend: { status: 402, sentence },
  });
  await field(page).fill('And which beans?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText(
    `Not sent. ${sentence}. Your message is still here.`,
  );
  await expect(field(page)).toHaveValue('And which beans?');
  await expect(page.locator('article[data-role="user"]:not([inert])')).toHaveCount(1);
  await openSheet(page);
  expect(await rows(page)).toContain('Used this cycle: $200.31 of $200, 100%');
});
