import { expect, type Page } from '@playwright/test';
import { makeChat, placeOf, REPLY_TIMEOUT, test, WHOLE_REPLY } from './page-test.ts';

const CHAT_ADDRESS = /\/chats\/\d+$/;
const NOT_SENT =
  'Not sent: no connection to the server. Your message is still here. Press Send to try again.';

function field(page: Page) {
  return page.getByRole('textbox', { name: 'Message' });
}

function button(page: Page, name: 'Send' | 'Stop') {
  return page.getByRole('button', { name, exact: true });
}

function sentMessages(page: Page) {
  return page.locator('article[data-role="user"]');
}

function reply(page: Page) {
  return page.locator('article[data-role="assistant"] .reply-markdown');
}

async function send(page: Page, text: string) {
  await field(page).fill(text);
  await button(page, 'Send').click();
}

function skipUnlessOn(project: 'phone' | 'desktop') {
  test.skip(test.info().project.name !== project, `Only a ${project} shows this`);
}

test('a sent message gets its reply, piece by piece', async ({ page, viewport }) => {
  await page.goto('/');
  await send(page, 'What can I cook with leeks?');

  await expect(sentMessages(page)).toContainText('What can I cook with leeks?');
  await expect(page).toHaveURL(CHAT_ADDRESS);
  await expect(field(page)).toHaveValue('');
  await expect(button(page, 'Stop')).toBeVisible();
  await expect(reply(page)).toHaveText(/^This[^.]*$/);
  await expect(reply(page)).toHaveText(WHOLE_REPLY, REPLY_TIMEOUT);
  await expect(button(page, 'Send')).toBeVisible();

  const sentPlace = await placeOf(sentMessages(page));
  const replyPlace = await placeOf(reply(page));
  expect(sentPlace.right).toBeCloseTo(replyPlace.right, 0);
  expect(sentPlace.left).toBeGreaterThan(replyPlace.left);
  const ledge = await placeOf(page.locator('form'));
  expect(ledge.bottom).toBeCloseTo(viewport?.height ?? 0, 0);
});

test('on a phone the drawer opens, closes and leads to another chat', async ({ page, request }) => {
  skipUnlessOn('phone');
  const fern = await makeChat(request, 'Repot the fern');
  const kite = await makeChat(request, 'Build a kite');
  await page.goto(`/chats/${fern}`);
  await expect(sentMessages(page)).toContainText('Repot the fern');

  const glyph = page.getByRole('button', { name: 'Open the chat list' });
  const drawer = page.getByRole('dialog', { name: 'Chat list' });
  await glyph.click();
  await expect(drawer).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(glyph).toBeFocused();

  await glyph.click();
  await expect(drawer).toBeVisible();
  // The drawer leaves the right edge of the screen to the scrim.
  await page.mouse.click(380, 400);
  await expect(drawer).toBeHidden();

  await glyph.click();
  await drawer.locator(`a[href="/chats/${kite}"]`).click();
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(`/chats/${kite}`);
  await expect(sentMessages(page)).toContainText('Build a kite');
  await page.goBack();
  await expect(page).toHaveURL(`/chats/${fern}`);
  await expect(sentMessages(page)).toContainText('Repot the fern');

  await glyph.click();
  await drawer.getByRole('button', { name: 'New chat' }).click();
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL('/');
  await expect(field(page)).toBeFocused();
});

test('on a desktop the chat list is a column and nothing opens it', async ({ page }) => {
  skipUnlessOn('desktop');
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Chats' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open the chat list' })).toBeHidden();
  await expect(field(page)).toBeFocused();
});

test('a reply runs on while the page is closed', async ({ page, context }) => {
  await page.goto('/');
  await send(page, 'How long do leeks keep?');
  await expect(reply(page)).toContainText('This');
  await expect(page).toHaveURL(CHAT_ADDRESS);
  const address = page.url();
  await page.close();

  const reopened = await context.newPage();
  await reopened.goto(address);
  await expect(button(reopened, 'Stop')).toBeVisible();
  expect(await reply(reopened).textContent()).toMatch(/^This[^.]*$/);
  await expect(reply(reopened)).toHaveText(WHOLE_REPLY, REPLY_TIMEOUT);
  await expect(button(reopened, 'Send')).toBeVisible();

  await reopened.goto('/');
  await expect(reopened).toHaveURL(address);
  await expect(sentMessages(reopened)).toContainText('How long do leeks keep?');
});

test('a message that could not leave stays in the box and is sent again as the same one', async ({
  page,
}) => {
  const sendIds: string[] = [];
  let isCutOff = true;
  await page.route('**/api/chats/*/messages', async (route) => {
    sendIds.push(route.request().postDataJSON().sendId);
    if (isCutOff) await route.abort();
    else await route.continue();
  });
  await page.goto('/');
  await send(page, 'Name three spring soups');
  await expect(page.getByRole('alert')).toHaveText(NOT_SENT);
  await expect(field(page)).toHaveValue('Name three spring soups');
  await expect(sentMessages(page)).toHaveCount(0);

  isCutOff = false;
  await button(page, 'Send').click();
  await expect(sentMessages(page)).toHaveCount(1);
  await expect(field(page)).toHaveValue('');
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(sendIds).toHaveLength(2);
  expect(sendIds[1]).toBe(sendIds[0]);
});

test('a message whose answer was lost is shown once and leaves the box', async ({ page }) => {
  await page.route('**/api/chats/*/messages', async (route) => {
    const answer = await route.fetch();
    expect(answer.status()).toBe(202);
    await route.abort();
  });
  await page.goto('/');
  await send(page, 'Which soup freezes well?');

  await expect(sentMessages(page)).toContainText('Which soup freezes well?');
  await expect(field(page)).toHaveValue('');
  await expect(reply(page)).toHaveText(WHOLE_REPLY, REPLY_TIMEOUT);
  await expect(sentMessages(page)).toHaveCount(1);
  await expect(field(page)).toHaveValue('');
});

test('Stop ends a reply in the middle', async ({ page }) => {
  await page.goto('/');
  await send(page, 'Tell me a long story');
  // The second word comes after the time in which a button that just changed ignores presses.
  await expect(reply(page)).toContainText('This is');
  await button(page, 'Stop').click();

  await expect(page.getByRole('main').getByText('Stopped', { exact: true })).toBeVisible();
  await expect(button(page, 'Send')).toBeVisible();
  await expect(reply(page)).toHaveText(/^This is[^.]*$/);
});

test('a sent message still appears with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await send(page, 'Is soup a drink?');
  await expect(sentMessages(page)).toBeInViewport();
  await expect(sentMessages(page)).toHaveCSS('opacity', '1');
});

const TYPED = `In May they need water.\n${'And the onions?\n'.repeat(12)}In June`;

test.describe('words typed before another page was opened', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await field(page).fill(TYPED);
    await page.evaluate(() => history.pushState(null, '', '/reminders'));
    await page.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate')));
    await expect(page.locator('.ledge')).toHaveCount(0);
    await page.goBack();
    await expect(field(page)).toHaveValue(TYPED);
  });

  test('by keyboard the next ones go on after them, in sight', async ({ page }) => {
    await expect(field(page)).not.toBeFocused();
    await expect(async () => {
      await page.keyboard.press('Tab');
      await expect(field(page)).toBeFocused({ timeout: 50 });
    }).toPass({ intervals: [0] });
    // The last line is in sight at once, without a key. A font can stand out of its line by some px.
    const hiddenBelow = await field(page).evaluate((one) => {
      const padding = Number.parseFloat(getComputedStyle(one).paddingBottom);
      return one.scrollHeight - one.scrollTop - one.clientHeight - padding;
    });
    expect(hiddenBelow).toBeLessThanOrEqual(4);
    await page.keyboard.type(' too');
    await expect(field(page)).toHaveValue(`${TYPED} too`);
  });

  test('a press puts the caret where it was made', async ({ page }) => {
    await field(page).evaluate((one) => one.scrollTo(0, 0));
    const { x, y } = (await field(page).boundingBox()) ?? { x: 0, y: 0 };
    await page.mouse.click(x + 2, y + 14);
    expect(await field(page).evaluate((one) => one.scrollTop)).toBe(0);
    await page.keyboard.type('Now: ');
    await expect(field(page)).toHaveValue(`Now: ${TYPED}`);
  });
});
