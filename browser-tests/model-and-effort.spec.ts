import { type APIRequestContext, expect, type Page } from '@playwright/test';
import { chooseFigures } from './chosen-figures.ts';
import { makeChat, placeOf, REPLY_TIMEOUT, test, WHOLE_REPLY } from './page-test.ts';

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

function notice(page: Page) {
  return page.locator('.ledge-notice:not([data-closing])');
}

/** Runs in the page. */
async function waitForMotion(element: Element) {
  await Promise.all(element.getAnimations().map((animation) => animation.finished));
}

function skipUnlessOn(project: 'phone' | 'desktop') {
  test.skip(test.info().project.name !== project, `Only a ${project} shows this`);
}

async function sizeOf(page: Page, selector: string) {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`Nothing is drawn for ${selector}`);
  return box;
}

/** Sizes the window and waits until the page has followed, so that a test's own height stands. */
async function resizeTo(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.style.getPropertyValue('--app-height')),
    )
    .toBe(`${height}px`);
}

/** As a keyboard would, which no test browser has. It stands until the window changes. */
async function setVisibleHeight(page: Page, height: string) {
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
  { width: 390, height: 98 },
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
  await resizeTo(page, 390, 844);
  await setVisibleHeight(page, '600px');
  await field(page).fill('One line of a long text\n'.repeat(40));
  // 40 % of the visible height and 12 px, and 4 px more for a control on two lines.
  expect((await sizeOf(page, '.ledge-column')).height).toBeCloseTo(256, 0);
  await setVisibleHeight(page, '240px');
  expect((await sizeOf(page, '.ledge-field')).height).toBeCloseTo(62, 0);
});

test('the caret goes along when a page of a long text is turned', async ({ page }) => {
  await page.goto('/');
  await resizeTo(page, 390, 844);
  await field(page).fill('One line of a long text\n'.repeat(60));
  const caret = () =>
    field(page).evaluate((element) => (element as HTMLTextAreaElement).selectionStart);
  const end = await caret();
  await field(page).press('PageUp');
  await expect.poll(caret).toBeLessThan(end);
  await field(page).press('Control+Home');
  await field(page).press('PageDown');
  await expect.poll(caret).toBeGreaterThan(0);
});

test('low and wide', async ({ page }) => {
  await page.goto('/');
  await resizeTo(page, 800, 700);
  await expect(control(page)).toBeVisible();
  await setVisibleHeight(page, '384px');
  expect((await sizeOf(page, '.ledge-column')).height).toBeCloseTo(94, 0);

  await setVisibleHeight(page, '380px');
  expect((await sizeOf(page, '.ledge-column')).height).toBeCloseTo(60, 0);
  const text = await sizeOf(page, '.ledge-field');
  const model = await sizeOf(page, '.ledge-controls-model');
  const context = await sizeOf(page, '.ledge-controls-context');
  const files = await sizeOf(page, '.ledge-files');
  const button = await sizeOf(page, '.ledge-button');
  // The controls break, and the field takes what is left.
  expect(model.height).toBeCloseTo(48, 0);
  expect(context.height).toBeCloseTo(48, 0);
  expect(files.height).toBeCloseTo(48, 0);
  expect(text.x + text.width + 8).toBeCloseTo(model.x, 0);
  expect(model.x + model.width + 8).toBeCloseTo(context.x, 0);
  expect(context.x + context.width + 8).toBeCloseTo(files.x, 0);
  expect(files.x + files.width + 8).toBeCloseTo(button.x, 0);
  // Its words stand level with those of the button, to a pixel.
  expect(Math.abs(text.y - button.y)).toBeLessThanOrEqual(1);
  expect(await cutOffInBox(page)).toEqual([]);

  // A box under 34rem keeps the two lines, however low the page is.
  await resizeTo(page, 570, 700);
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

// The tokens --color-surface and --color-line, as red, green and blue.
const SURFACE = '27 20 40';
const LINE = '58 45 82';

/** What is drawn in the lowest row of pixels of the notice, at its left end, where no words stand. */
async function colourAtLowerEdge(page: Page) {
  const { x, y, width, height } = await sizeOf(page, '.ledge-notice-clip');
  const bottom = Math.round(y + height);
  const picture = await page.screenshot({ clip: { x, y: bottom - 1, width, height: 1 } });
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
    if (!context) throw new Error('The picture cannot be read');
    context.drawImage(image, 0, 0);
    return Array.from(context.getImageData(1, 0, 1, 1).data.slice(0, 3)).join(' ');
  }, picture.toString('base64'));
}

for (const { width, height } of [
  { width: 320, height: 700 },
  { width: 360, height: 740 },
  // A phone held sideways.
  { width: 844, height: 390 },
]) {
  test(`Send stays on the page under each notice: ${width} by ${height}, large text`, async ({
    page,
  }) => {
    await page.route('**/api/chats/*/messages', (route) => route.abort());
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await expect(control(page)).toBeVisible();
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    async function expectSendWhole(words: string) {
      await expect(notice(page)).toContainText(words);
      await notice(page).evaluate(waitForMotion);
      expect((await placeOf(sendButton(page))).bottom).toBeLessThanOrEqual(height);
      // At least one line of the words shows, 48 high, under the 4 px above it.
      expect((await sizeOf(page, '.ledge-notice')).height).toBeGreaterThanOrEqual(52);
      // Its last line can be reached.
      const end = await notice(page)
        .locator('.ledge-notice-clip')
        .evaluate((clip) => {
          clip.scrollTo(0, clip.scrollHeight);
          const content = clip.firstElementChild as Element;
          return content.getBoundingClientRect().bottom - clip.getBoundingClientRect().bottom;
        });
      expect(end).toBeLessThan(1);
    }

    await field(page).fill('Name two autumn soups\n\nand\n\na\n\nbread');
    await sendButton(page).click();
    await expectSendWhole('Not sent: no connection');
    await choose(page, 'Opus');
    await expectSendWhole('This message goes again');
    await field(page).fill('a'.repeat(100_001));
    await expectSendWhole('Too long by 1 characters');
  });
}

test('text set twice as large in the browser leaves no room for the column of the chat list', async ({
  page,
}) => {
  await page.route('**/api/chats/*/messages', (route) => route.abort());
  await page.setViewportSize({ width: 900, height: 390 });
  await page.goto('/');
  const openChatList = page.getByRole('button', { name: 'Open the chat list' });
  await expect(control(page)).toBeVisible();
  await expect(openChatList).toBeHidden();

  // The setting of the browser itself, which the page's breakpoint follows.
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('Page.setFontSizes', { fontSizes: { standard: 32 } });
  await expect(openChatList).toBeVisible();
  await field(page).fill('Name two autumn soups');
  await sendButton(page).click();
  await expect(notice(page)).toContainText('Not sent: no connection');
  await notice(page).evaluate(waitForMotion);
  expect((await placeOf(sendButton(page))).bottom).toBeLessThanOrEqual(390);
});

test('a notice that scrolls shows that more follows', async ({ page }) => {
  await page.route('**/api/chats/*/messages', (route) => route.abort());
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/');
  // Long enough that the field takes all it may.
  await field(page).fill('Name two autumn soups\n\nand\n\na\n\nbread');
  await sendButton(page).click();
  await expect(notice(page)).toContainText('Not sent: no connection');
  await notice(page).evaluate(waitForMotion);
  const clip = notice(page).locator('.ledge-notice-clip');
  // It fits, so nothing follows.
  expect(await colourAtLowerEdge(page)).toBe(SURFACE);

  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await expect.poll(() => clip.evaluate((e) => e.scrollHeight > e.clientHeight + 16)).toBe(true);
  expect(await colourAtLowerEdge(page)).toBe(LINE);
  await clip.evaluate((element) => element.scrollBy(0, 4));
  expect(await colourAtLowerEdge(page)).toBe(LINE);
  await clip.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  expect(await colourAtLowerEdge(page)).toBe(SURFACE);
});

test("a notice's button is whole with its ring when large text makes the notice scroll", async ({
  page,
}) => {
  await page.route('**/api/chats', (route) => route.fulfill({ status: 401, json: {} }));
  await page.addInitScript(() => {
    sessionStorage.setItem('gengar.loginReload', 'yes');
    // A new letter would take the notice away, so the text is there from before.
    const draft = { text: 'One line of a long text\n'.repeat(9) };
    localStorage.setItem('gengar.draft.new', JSON.stringify(draft));
  });
  await page.setViewportSize({ width: 320, height: 580 });
  await page.goto('/');
  const action = page.getByRole('button', { name: 'Log in again' });
  await expect(action).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await notice(page).evaluate(waitForMotion);
  // Partly in sight, the button is scrolled in only as far as it has to be. One that is out of sight
  // would come to the middle, where the ring has room anyway.
  await notice(page)
    .locator('.ledge-notice-clip')
    .evaluate((element) => {
      const button = element.querySelector('button') as Element;
      const below = button.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom;
      element.scrollTop += below - 10;
    });
  await action.focus();
  const clip = await sizeOf(page, '.ledge-notice-clip');
  const content = await sizeOf(page, '.ledge-notice-content');
  expect(content.height).toBeGreaterThan(clip.height);
  const button = await action.boundingBox();
  if (!button) throw new Error('The button is not drawn');
  // The ring is 2 px wide and 2 px outside the button.
  expect(button.y - 4).toBeGreaterThanOrEqual(clip.y - 0.5);
  expect(button.y + button.height + 4).toBeLessThanOrEqual(clip.y + clip.height + 0.5);
  expect((await placeOf(sendButton(page))).bottom).toBeLessThanOrEqual(580);
});

test('on a page too low for all of it, the frame of the box still holds the button', async ({
  page,
}) => {
  await page.route('**/api/chats/*/messages', (route) => route.abort());
  await page.setViewportSize({ width: 390, height: 480 });
  await page.goto('/');
  await field(page).fill('One line of a long text\n'.repeat(9));
  await sendButton(page).click();
  await expect(notice(page)).toContainText('Not sent');
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await notice(page).evaluate(waitForMotion);
  const box = await placeOf(page.locator('.ledge-column'));
  expect(box.bottom - (await placeOf(sendButton(page))).bottom).toBeCloseTo(6, 0);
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
  await expect(notice(page)).toHaveText(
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
  await sheet(page).evaluate(waitForMotion);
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

/** What the model holds of a chat of this many tokens. */
function contextUseOf(tokens: number) {
  return { tokens, limitTokens: 200_000, parts: [] };
}

/** A chat with one reply of Sonnet, whose figures the test chooses. */
async function openChatOf(page: Page, request: APIRequestContext, tokens: number) {
  const figures = { reply: { costUsd: 0.12, contextUse: contextUseOf(tokens) } };
  await chooseFigures(page, figures);
  const chatId = await makeChat(request, 'Which leeks are sweet?');
  await page.goto(`/chats/${chatId}`);
  await expect(page.locator('.reply-markdown')).toHaveText(WHOLE_REPLY, REPLY_TIMEOUT);
  // The page reads the chat after the reply's end, and only that read has its figures.
  await page.reload();
  await expect(control(page)).toHaveText('Sonnet, medium');
  return figures;
}

function question(page: Page) {
  return page.getByRole('alertdialog');
}

async function pressModel(page: Page, name: string) {
  await control(page).click();
  await waitForPresses(page);
  await sheet(page).getByRole('radio', { name, exact: true }).click();
  await expect(sheet(page)).toBeHidden();
  await waitForPresses(page);
}

async function answer(page: Page, name: string) {
  await question(page).getByRole('button', { name, exact: true }).click();
  await expect(question(page)).toHaveCount(0);
  await waitForPresses(page);
}

test('asks before a change in a long chat', async ({ page, request }) => {
  const figures = await openChatOf(page, request, 84_000);
  await pressModel(page, 'Opus');
  await expect(question(page)).toHaveAccessibleName('Change to Opus?');
  await expect(question(page)).toHaveAccessibleDescription(
    'Opus has to read the whole chat again at full price, about 84,000 tokens. This happens once, with your next message.',
  );
  await expect(question(page).getByRole('button', { name: 'Keep Sonnet' })).toBeFocused();
  await answer(page, 'Keep Sonnet');
  await expect(control(page)).toHaveText('Sonnet, medium');
  await expect(control(page)).toBeFocused();

  await pressModel(page, 'Opus');
  await answer(page, 'Use Opus');
  await expect(control(page)).toHaveText('Opus, medium');
  await expect(control(page)).toBeFocused();

  // A shorter chat is not asked about at the choice. Once it has grown, Send asks.
  figures.reply.contextUse = contextUseOf(49_999);
  await page.reload();
  await pressModel(page, 'Opus');
  await expect(question(page)).toHaveCount(0);
  await expect(control(page)).toHaveText('Opus, medium');
  figures.reply.contextUse = contextUseOf(84_000);
  const read = page.waitForResponse(/\/api\/chats\/\d+$/);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await (await read).finished();
  await field(page).fill('And which beans?');
  await sendButton(page).click();
  await expect(question(page)).toHaveAccessibleName('Change to Opus?');
  await waitForPresses(page);
  await page.keyboard.press('Escape');
  await expect(question(page)).toHaveCount(0);
  await expect(control(page)).toHaveText('Sonnet, medium');
  await expect(field(page)).toHaveValue('And which beans?');
  await expect(field(page)).toBeFocused();
});

test('typing goes on in the field after Keep at Send', async ({ page, request }) => {
  const figures = await openChatOf(page, request, 49_999);
  await pressModel(page, 'Opus');
  figures.reply.contextUse = contextUseOf(84_000);
  const read = page.waitForResponse(/\/api\/chats\/\d+$/);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await (await read).finished();
  await field(page).click();
  await page.keyboard.type('And beans');
  await sendButton(page).click();
  await waitForPresses(page);
  await answer(page, 'Keep Sonnet');
  await page.keyboard.type(' or peas');
  await expect(field(page)).toHaveValue('And beans or peas');
});

test('the heading stays in view with large text', async ({ page, request }) => {
  await openChatOf(page, request, 84_000);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await pressModel(page, 'Opus');
  await question(page).evaluate(waitForMotion);
  const isScrolled = await question(page).evaluate((dialog) => dialog.scrollTop > 0);
  // The focus on the safe button scrolls the question down.
  expect(isScrolled).toBe(true);
  async function expectHeadingInView() {
    const box = await sizeOf(page, '.question');
    const heading = await sizeOf(page, '.question-heading');
    expect(heading.y).toBeGreaterThanOrEqual(box.y);
    expect(heading.y + heading.height).toBeLessThanOrEqual(box.y + box.height);
  }
  await expectHeadingInView();
  await question(page).evaluate((dialog) => dialog.scrollTo(0, dialog.scrollHeight));
  await expectHeadingInView();
});
