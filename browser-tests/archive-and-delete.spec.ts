import { expect, type Locator, type Page } from '@playwright/test';
import { makeChat, placeOf, REPLY_TIMEOUT, test, WHOLE_REPLY } from './page-test.ts';

const ARCHIVED_HERE = 'Archived. A new message puts this chat back in the list.';

// For this long after the menu closed no press counts.
const AFTER_THE_MENU_MILLISECONDS = 500;

async function expectTarget(target: Locator) {
  const box = await target.boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(44);
  expect(box?.height).toBeGreaterThanOrEqual(44);
}

async function sidewaysScroll(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

test('the open chat is archived from the bar and put back with Undo', async ({ page, request }) => {
  const chatId = await makeChat(request, 'Sharpen the shears');
  await page.goto(`/chats/${chatId}`);
  await expect(page.locator('article[data-role="assistant"] .reply-markdown')).toHaveText(
    WHOLE_REPLY,
    REPLY_TIMEOUT,
  );
  const menuButton = page.getByRole('button', { name: 'Menu for this chat' });
  const menu = page.locator('dialog.chat-menu');
  await expectTarget(menuButton);

  await menuButton.click();
  await expect(menu).toBeVisible();
  const archive = menu.getByRole('button', { name: 'Archive' });
  await expect(archive).toBeFocused();
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
  // Measured at rest: Chrome gives a moving button a height a hair under 44.
  await expectTarget(archive);
  await expectTarget(menu.getByRole('button', { name: 'Close' }));
  if (test.info().project.name === 'phone') {
    const sheet = await placeOf(menu);
    expect(sheet.left).toBe(0);
    expect(sheet.bottom).toBeCloseTo(page.viewportSize()?.height ?? 0, 0);
  } else {
    const panel = await placeOf(menu);
    const opener = await placeOf(menuButton);
    expect(panel.left).toBeCloseTo(opener.left, 0);
    expect(panel.right - panel.left).toBeCloseTo(240, 0);
    expect((await menu.boundingBox())?.y).toBeCloseTo(opener.bottom + 4, 0);
  }

  await archive.click();
  await expect(menu).toBeHidden();
  await expect(page.getByText(ARCHIVED_HERE)).toBeVisible();
  await expect(menuButton).toBeFocused();
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
  const undo = page.locator('.ledge-notice').getByRole('button', { name: 'Undo' });
  await expectTarget(undo);
  await undo.click();
  await expect(page.getByText(ARCHIVED_HERE)).toBeHidden();
  await expect(page).toHaveURL(`/chats/${chatId}`);

  await page.reload();
  await expect(menuButton).toBeVisible();
  await expect(page.getByRole('button', { name: 'Put back' })).toBeHidden();
  // The page shows no notice before its list has loaded, so the server is asked as well.
  const { chats } = await (await request.get('/api/chats')).json();
  expect(chats).toContainEqual(expect.objectContaining({ id: chatId, archivedAt: null }));
  expect(await sidewaysScroll(page)).toBe(0);
});
