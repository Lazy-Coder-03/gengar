import { expect, type Page } from '@playwright/test';
import { placeOf, REPLY_TIMEOUT, test, WHOLE_REPLY } from './page-test.ts';

function field(page: Page) {
  return page.getByRole('textbox', { name: 'Message' });
}

function sendButton(page: Page) {
  return page.getByRole('button', { name: 'Send', exact: true });
}

function control(page: Page) {
  return page.getByRole('button', { name: /^Model and effort for the next message: / });
}

function sheet(page: Page) {
  return page.getByRole('dialog', { name: 'Model and effort' });
}

function skipUnlessOn(project: 'phone' | 'desktop') {
  test.skip(test.info().project.name !== project, `Only a ${project} shows this`);
}

async function sizeOf(page: Page, selector: string) {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`Nothing is drawn for ${selector}`);
  return box;
}

/** The page follows the visible height by itself. The test's own stands until that changes. */
async function setVisibleHeight(page: Page, height: string) {
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.style.getPropertyValue('--app-height')),
    )
    .not.toBe('');
  await page.evaluate(
    (value) => document.documentElement.style.setProperty('--app-height', value),
    height,
  );
}

/** What stands out of the message box, or is too wide for the element that holds it. */
function cutOffInBox(page: Page) {
  return page.evaluate(() => {
    const box = document.querySelector('.ledge-column');
    if (!box) throw new Error('There is no message box');
    const edges = box.getBoundingClientRect();
    const found: string[] = [];
    for (const element of box.querySelectorAll<HTMLElement>('*')) {
      if (!element.checkVisibility() || element.matches('.visually-hidden')) continue;
      const { left, right, top, bottom } = element.getBoundingClientRect();
      const isOutside =
        left < edges.left || right > edges.right || top < edges.top || bottom > edges.bottom;
      const isOverfull =
        element.scrollWidth > element.clientWidth + 1 ||
        element.scrollHeight > element.clientHeight + 1;
      if (isOutside || isOverfull) found.push(element.outerHTML);
    }
    return found;
  });
}

for (const { width, height } of [
  { width: 390, height: 94 },
  { width: 320, height: 98 },
  { width: 1440, height: 94 },
]) {
  test(`the box at rest is ${height} high at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/');
    await expect(control(page)).toHaveText('Sonnet, medium');
    const box = await sizeOf(page, '.ledge-column');
    const text = await sizeOf(page, '.ledge-field');
    const button = await sizeOf(page, '.ledge-button');
    expect(box.height).toBeCloseTo(height, 0);
    expect(text.width).toBeCloseTo(box.width - 12, 0);
    expect(text.height).toBeCloseTo(38, 0);
    expect(button.width).toBeCloseTo(96, 0);
    expect(button.height).toBeCloseTo(44, 0);
    expect(box.x + box.width - button.x - button.width).toBeCloseTo(6, 0);
    expect(box.y + box.height - button.y - button.height).toBeCloseTo(6, 0);
    // The control is under the field, with its words on the line where the field's start.
    const place = await sizeOf(page, '.ledge-controls-model');
    expect(place.y).toBeCloseTo(text.y + text.height, 0);
    expect(place.x).toBeCloseTo(text.x, 0);
    expect(place.height).toBeGreaterThanOrEqual(44);
  });
}

test('the box keeps its height while a chat loads', async ({ page }) => {
  let answer = () => {};
  const isAnswered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route('**/api/chats/1', async (route) => {
    await isAnswered;
    await route.fulfill({ json: { messages: [] } });
  });
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/chats/1');
  await expect(field(page)).toBeVisible();
  await expect(control(page)).toHaveCount(0);
  const loading = await sizeOf(page, '.ledge-controls-model');
  const boxLoading = await sizeOf(page, '.ledge-column');
  answer();
  await expect(control(page)).toHaveText('Sonnet, medium');
  expect(await sizeOf(page, '.ledge-controls-model')).toEqual(loading);
  expect(await sizeOf(page, '.ledge-column')).toEqual(boxLoading);
});

test('a long text scrolls in the box, and two lines always show', async ({ page }) => {
  await page.goto('/');
  await setVisibleHeight(page, '600px');
  await field(page).fill('One line of a long text\n'.repeat(40));
  // 40 % of the visible height and 12 px, as the box was before it had a row.
  expect((await sizeOf(page, '.ledge-column')).height).toBeCloseTo(252, 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await setVisibleHeight(page, '240px');
  expect((await sizeOf(page, '.ledge-field')).height).toBeCloseTo(62, 0);
});

test('low and wide', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 700 });
  await page.goto('/');
  await expect(control(page)).toBeVisible();
  await setVisibleHeight(page, '384px');
  expect((await sizeOf(page, '.ledge-column')).height).toBeCloseTo(94, 0);

  await setVisibleHeight(page, '380px');
  expect((await sizeOf(page, '.ledge-column')).height).toBeCloseTo(56, 0);
  const text = await sizeOf(page, '.ledge-field');
  const model = await sizeOf(page, '.ledge-controls-model');
  const button = await sizeOf(page, '.ledge-button');
  // The words of the control on one line, and the field takes what is left.
  expect(model.height).toBeCloseTo(44, 0);
  expect(text.x + text.width + 8).toBeCloseTo(model.x, 0);
  expect(model.x + model.width + 8).toBeCloseTo(button.x, 0);
  expect(text.y).toBeCloseTo(button.y, 0);
  expect(await cutOffInBox(page)).toEqual([]);

  // A box under 34rem keeps the two lines, however low the page is.
  await page.setViewportSize({ width: 570, height: 700 });
  await setVisibleHeight(page, '380px');
  expect((await sizeOf(page, '.ledge-column')).height).toBeCloseTo(94, 0);
});

test('320 px with large text', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/');
  await expect(control(page)).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  expect(await cutOffInBox(page)).toEqual([]);
  // The button has a line of its own, at the right.
  const box = await placeOf(page.locator('.ledge-column'));
  const model = await placeOf(control(page));
  const button = await placeOf(sendButton(page));
  const buttonTop = (await sizeOf(page, '.ledge-button')).y;
  expect(buttonTop).toBeGreaterThanOrEqual(model.bottom);
  expect(box.right - button.right).toBeCloseTo(6, 0);
  expect(box.bottom - button.bottom).toBeCloseTo(6, 0);
});

/** For 400 ms after the sheet opened or closed no press counts. */
async function waitForPresses(page: Page) {
  await page.waitForTimeout(450);
}

async function choose(page: Page, name: string) {
  await control(page).click();
  await expect(sheet(page)).toBeVisible();
  await waitForPresses(page);
  await sheet(page).getByRole('radio', { name, exact: true }).click();
  await expect(sheet(page)).toBeHidden();
  await expect(control(page)).toBeFocused();
  await waitForPresses(page);
}

test('choose Opus and high, send, reload', async ({ page }) => {
  await page.goto('/');
  await choose(page, 'Opus');
  await expect(control(page)).toHaveText('Opus, medium');
  await choose(page, 'high');
  await expect(control(page)).toHaveText('Opus, high');

  const leaves = page.waitForRequest(/\/api\/chats\/\d+\/messages$/);
  await field(page).fill('Which leeks are sweet?');
  await sendButton(page).click();
  expect((await leaves).postDataJSON()).toMatchObject({ model: 'opus', effort: 'high' });
  await expect(page).toHaveURL(/\/chats\/\d+$/);
  await expect(control(page)).toHaveText('Opus, high');
  await expect(page.locator('.reply-markdown')).toHaveText(WHOLE_REPLY, REPLY_TIMEOUT);

  await page.reload();
  await expect(control(page)).toHaveText('Opus, high');
});

test('a message goes again with its first choice, and the box says so', async ({ page }) => {
  let isCutOff = true;
  const sentWith: string[] = [];
  await page.route('**/api/chats/*/messages', async (route) => {
    const { model, effort } = route.request().postDataJSON();
    sentWith.push(`${model} ${effort}`);
    if (isCutOff) await route.abort();
    else await route.continue();
  });
  await page.goto('/');
  await field(page).fill('Name two autumn soups');
  await sendButton(page).click();
  await expect(page.getByRole('alert')).toContainText('Not sent');
  await choose(page, 'Opus');
  const notice = page.locator('.ledge-notice:not([data-closing])');
  await expect(notice).toHaveText(
    'This message goes again with Sonnet, medium. Opus, medium counts from the next one.',
  );
  await expect(page.getByRole('alert')).toHaveCount(0);

  isCutOff = false;
  await sendButton(page).click();
  await expect(page.locator('.reply-markdown')).toHaveText(WHOLE_REPLY, REPLY_TIMEOUT);
  await expect(control(page)).toHaveText('Opus, medium');
  expect(sentWith).toEqual(['sonnet medium', 'sonnet medium']);
});

test('on a desktop the sheet is a panel over its control', async ({ page }) => {
  skipUnlessOn('desktop');
  await page.goto('/');
  await control(page).click();
  await expect(sheet(page)).toBeVisible();
  // It rises into its place.
  await sheet(page).evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  );
  const panel = await placeOf(sheet(page));
  const model = await sizeOf(page, '.ledge-controls-model');
  expect(panel.right - panel.left).toBeCloseTo(384, 0);
  expect(panel.left).toBeCloseTo(model.x, 0);
  expect(model.y - panel.bottom).toBeCloseTo(4, 0);
});

test('on a phone a press on the control leaves the field, so that the keyboard closes', async ({
  page,
}) => {
  skipUnlessOn('phone');
  await page.goto('/');
  await field(page).click();
  await expect(field(page)).toBeFocused();
  await control(page).tap();
  await expect(sheet(page)).toBeVisible();
  await waitForPresses(page);
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toBeHidden();
  await expect(control(page)).toBeFocused();
});
