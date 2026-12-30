import { expect, type Page } from '@playwright/test';
import { answerNoMemories, placeOf, test } from './page-test.ts';

const CHAT = '/chats/1';

const HOSTILE_REPLY = `Here is your summary.

<script>window.hostileRan = true</script>

<img src="https://images.example/raw.png" onerror="window.hostileRan = true">

[Open the page](javascript:window.hostileRan=true)

![A quiet lake](https://images.example/lake.png)`;

/** The test answers for the server, whose scripted reply is always the same plain sentence. */
async function openChatWithReply(page: Page, text: string) {
  const createdAt = '2026-01-05T09:30:00.000Z';
  const shared = {
    error: null,
    lastEventNumber: null,
    createdAt,
    files: [],
    toolCalls: [],
    commands: [],
  };
  const messages = [
    { ...shared, id: '1', role: 'user', text: 'Sum it up', status: null, sendId: 'a-1' },
    { ...shared, id: '2', role: 'assistant', text, status: 'done', sendId: null },
  ];
  await answerNoMemories(page, CHAT);
  await page.route(`**/api${CHAT}`, (route) => route.fulfill({ json: { messages } }));
  await page.goto(CHAT);
  await expect(page.locator('article[data-role="assistant"]')).toBeVisible();
}

test('nothing in a hostile reply runs or loads', async ({ page, baseURL }) => {
  const otherRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== baseURL) otherRequests.push(request.url());
  });
  await openChatWithReply(page, HOSTILE_REPLY);

  const main = page.getByRole('main');
  await expect(main.getByText('Here is your summary.')).toBeVisible();
  await expect(main.getByRole('link', { name: 'Image: A quiet lake' })).toBeVisible();
  await expect(main.locator('img, script')).toHaveCount(0);
  await expect(main.locator('a[href^="javascript" i]')).toHaveCount(0);
  await main.getByText('Open the page').click();

  await page.waitForLoadState('networkidle');
  expect(otherRequests).toEqual([]);
  expect(await page.evaluate(() => Reflect.get(window, 'hostileRan'))).toBeUndefined();
});

test('the message box ends where the visible part of the page ends', async ({ page, viewport }) => {
  await page.setViewportSize({ width: viewport?.width ?? 390, height: 800 });
  await page.goto('/');
  // The page sets its own height after it has loaded, and would replace the test's.
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.style.getPropertyValue('--app-height')),
    )
    .toBe('800px');
  // What the page sets by itself when a keyboard opens, which no test browser has.
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--app-height', '500px');
    document.documentElement.style.setProperty('--app-top', '120px');
  });
  const { bottom } = await placeOf(page.locator('form'));
  expect(bottom).toBeCloseTo(620, 0);
});

test('the title, a reply and the message box share their edges', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openChatWithReply(page, 'A short answer.');
  const title = await placeOf(page.getByRole('heading', { level: 1 }));
  const reply = await placeOf(page.locator('.reply-markdown'));
  const box = await placeOf(page.locator('.ledge-column'));
  expect(reply.left).toBeCloseTo(title.left, 0);
  expect(box.left).toBeCloseTo(title.left, 0);
  expect(box.right).toBeCloseTo(reply.right, 0);
});

test('the message text starts 14 px inside the message box', async ({ page }) => {
  await page.goto('/');
  const box = await placeOf(page.locator('.ledge-column'));
  const field = page.getByRole('textbox', { name: 'Message' });
  const padding = await field.evaluate((element) =>
    Number.parseFloat(getComputedStyle(element).paddingLeft),
  );
  const fieldPlace = await placeOf(field);
  expect(fieldPlace.left + padding - box.left).toBeCloseTo(14, 0);
});

test('the focus ring of the message field is on the message box', async ({ page }) => {
  await page.goto('/');
  const field = page.getByRole('textbox', { name: 'Message' });
  const box = page.locator('.ledge-column');
  await field.click();
  await expect(field).toBeFocused();
  await expect(box).toHaveCSS('outline-style', 'solid');
  await expect(box).toHaveCSS('outline-width', '2px');
  await expect(field).toHaveCSS('outline-style', 'none');
  await field.blur();
  await expect(box).toHaveCSS('outline-style', 'none');
});

for (const { width, textSize } of [
  { width: 360, textSize: '200%' },
  { width: 320, textSize: '100%' },
]) {
  test(`the placeholder is whole at ${width} px with ${textSize} text`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await page.goto('/');
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);

    const field = page.getByRole('textbox', { name: 'Message' });
    const cutOffPixels = await field.evaluate(
      (element) => element.scrollWidth - element.clientWidth,
    );
    expect(cutOffPixels).toBeLessThanOrEqual(0);
    const box = await placeOf(page.locator('.ledge-column'));
    const send = await placeOf(page.getByRole('button', { name: 'Send', exact: true }));
    expect(box.right - send.right).toBeCloseTo(6, 0);
    expect(box.bottom - send.bottom).toBeCloseTo(6, 0);
  });
}

test('larger text is not cut off sideways on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openChatWithReply(page, `A short answer with one long word: ${'leek'.repeat(40)}`);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '20px';
  });

  const cutOff = await page.evaluate(() => {
    // Hidden words are cut off by design, and a long title ends in an ellipsis.
    const byDesign = '.visually-hidden, .frame-title bdi';
    const found: string[] = [];
    for (const element of document.querySelectorAll<HTMLElement>('#root *')) {
      if (!element.checkVisibility() || element.matches(byDesign)) continue;
      const { left, right } = element.getBoundingClientRect();
      const isOutside = left < -0.5 || right > window.innerWidth + 0.5;
      const isOverfull = element.scrollWidth > element.clientWidth + 1;
      // An inline element has no width of its own to be too full.
      if (isOutside || (element.clientWidth > 0 && isOverfull)) found.push(element.outerHTML);
    }
    return found;
  });
  expect(cutOff).toEqual([]);
});
