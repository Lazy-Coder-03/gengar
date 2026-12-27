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
  await expect(page.locator('article[data-role="assistant"]')).toBeVisible();
  expect(await sidewaysScroll(page)).toBe(0);
});

/** The chat list in view: the drawer on a phone, the column on a desktop. */
async function openChatList(page: Page) {
  if (test.info().project.name === 'desktop') return page.locator('.frame-column');
  await page.getByRole('button', { name: 'Open the chat list' }).click();
  return page.getByRole('dialog', { name: 'Chat list' });
}

async function pressInRowMenu(page: Page, list: Locator, name: string, label: string) {
  await list.getByRole('button', { name: `Menu for ${name}`, exact: true }).click();
  const menu = page.locator('dialog.chat-menu');
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
  await menu.getByRole('button', { name: label, exact: true }).click();
  await expect(menu).toBeHidden();
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
}

test('a chat is archived in its row and put back from the Archived view', async ({
  page,
  request,
}) => {
  // Both sizes use one database, and a locator is to match one row.
  const name = `Oil the hinges, ${test.info().project.name}`;
  const chatId = await makeChat(request, name);
  await page.goto('/');
  const list = await openChatList(page);
  const row = list.locator('.chat-list-item', { hasText: name });
  const undo = row.getByRole('button', { name: 'Undo' });

  await pressInRowMenu(page, list, name, 'Archive');
  await expect(row).toContainText(`Archived:${name}`);
  await expectTarget(undo);
  // Undo takes no press for a moment after it appears.
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
  await undo.click();
  await expect(row.getByRole('link')).toBeVisible();
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
  await pressInRowMenu(page, list, name, 'Archive');
  await expect(undo).toBeVisible();

  await list.getByRole('button', { name: 'Archived', exact: true }).click();
  await expect(list.getByRole('heading', { name: 'Archived' })).toBeVisible();
  await expect(row.getByRole('link')).toBeVisible();
  await pressInRowMenu(page, list, name, 'Put back');
  await expect(row).toContainText(`Put back:${name}`);
  await expectTarget(undo);
  await list.getByRole('button', { name: 'Back' }).click();
  await expect(row.getByRole('link')).toBeVisible();

  await page.reload();
  const listAgain = await openChatList(page);
  await expect(listAgain.locator(`a[href="/chats/${chatId}"]`)).toBeVisible();
  const { chats } = await (await request.get('/api/chats')).json();
  expect(chats).toContainEqual(expect.objectContaining({ id: chatId, archivedAt: null }));
});

test("the last row's menu stays inside the window on a desktop", async ({ page, request }) => {
  test.skip(test.info().project.name !== 'desktop', 'Only a desktop has the menu at its row');
  for (const name of ['Sow the beans', 'Mend the net', 'Dry the mint', 'Stack the wood']) {
    await makeChat(request, name);
  }
  // Low enough that the rows fill the column, so the last one ends at its foot.
  await page.setViewportSize({ width: 1280, height: 300 });
  await page.goto('/');
  const lastRow = page.locator('.frame-column .chat-list-item').last();
  await lastRow.scrollIntoViewIfNeeded();
  await lastRow.getByRole('button', { name: /^Menu for / }).click();
  const menu = page.locator('dialog.chat-menu');
  await expect(menu).toBeVisible();
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
  const box = await menu.boundingBox();
  expect(box?.y).toBeGreaterThanOrEqual(0);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(300);
});

test('a long name without blanks scrolls nothing sideways at 320 px', async ({ page, request }) => {
  const name = `${'Hedgerow'.repeat(8)}${test.info().project.name}`;
  await makeChat(request, name);
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open the chat list' }).click();
  const list = page.getByRole('dialog', { name: 'Chat list' });
  const row = list.locator('.chat-list-item', { hasText: name });

  async function expectNoSidewaysScroll() {
    expect(await sidewaysScroll(page)).toBe(0);
    const rows = list.locator('.chat-list-rows');
    expect(await rows.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  }

  // Grey rows stand in the list until it has loaded, and they have no name.
  await expect(row.getByRole('link')).toBeVisible();
  await expectNoSidewaysScroll();
  await pressInRowMenu(page, list, name, 'Archive');
  await expect(row.getByRole('button', { name: 'Undo' })).toBeVisible();
  await expectNoSidewaysScroll();
  await list.getByRole('button', { name: 'Archived', exact: true }).click();
  await expect(row.getByRole('link')).toBeVisible();
  await expectNoSidewaysScroll();
  await pressInRowMenu(page, list, name, 'Put back');
  await expect(row.getByRole('button', { name: 'Undo' })).toBeVisible();
  await expectNoSidewaysScroll();
});

test("the browser's Back closes the chat list and the menu over it", async ({ page, request }) => {
  const size = test.info().project.name;
  const first = await makeChat(request, `Prune the plum, ${size}`);
  const second = await makeChat(request, `Net the pond, ${size}`);
  await page.goto(`/chats/${first}`);
  let list = await openChatList(page);
  await list.locator(`a[href="/chats/${second}"]`).click();
  await expect(page).toHaveURL(`/chats/${second}`);

  list = await openChatList(page);
  await expect(list.locator(`a[href="/chats/${first}"]`)).toBeVisible();
  await pressInRowMenu(page, list, `Prune the plum, ${size}`, 'Archive');
  const undo = list.getByRole('button', { name: 'Undo' });
  await expect(undo).toBeVisible();
  await list.getByRole('button', { name: `Menu for Net the pond, ${size}`, exact: true }).click();
  await expect(page.locator('dialog.chat-menu')).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(`/chats/${first}`);
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  // The Undo ends with the chat that was left.
  await openChatList(page);
  await expect(list.locator(`a[href="/chats/${second}"]`)).toBeVisible();
  await expect(undo).toBeHidden();
  await expect(list.locator(`a[href="/chats/${first}"]`)).toBeHidden();
});
