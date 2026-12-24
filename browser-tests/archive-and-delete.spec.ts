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

/** Opens the bar's menu and lets it come to rest. */
async function openBarMenu(page: Page) {
  await page.getByRole('button', { name: 'Menu for this chat' }).click();
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
  return page.locator('dialog.chat-menu');
}

test('the open chat is deleted while its reply runs, and Back leads to the one before', async ({
  page,
  request,
}) => {
  const size = test.info().project.name;
  const before = await makeChat(request, `Clean the gutter, ${size}`);
  const chatId = await makeChat(request, `Mow the bank, ${size}`);
  const deletes: string[] = [];
  page.on('request', (sent) => {
    if (sent.method() === 'DELETE') deletes.push(new URL(sent.url()).pathname);
  });
  await page.goto(`/chats/${before}`);
  const list = await openChatList(page);
  await list.locator(`a[href="/chats/${chatId}"]`).click();
  await expect(page.locator('article[data-role="assistant"] .reply-markdown')).toHaveText(
    WHOLE_REPLY,
    REPLY_TIMEOUT,
  );

  // Send ignores presses for a moment after the reply has ended.
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
  const field = page.getByRole('textbox', { name: 'Message' });
  await field.fill('And the verge?');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  const menu = await openBarMenu(page);
  await menu.getByRole('button', { name: 'Delete' }).click();
  const question = page.getByRole('alertdialog', { name: `Delete “Mow the bank, ${size}”?` });
  await expect(question).toBeVisible();
  await expect(question.getByRole('button', { name: 'Keep' })).toBeFocused();
  const deleteButton = question.getByRole('button', { name: 'Delete' });
  await expect(deleteButton).toHaveAttribute('aria-disabled', 'false');
  await expect(question).toContainText('The reply that is running is stopped first.');
  expect(deletes).toEqual([]);
  if (size === 'phone') await deleteButton.tap();
  else await deleteButton.click();

  await expect(question).toBeHidden();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('New chat');
  await expect(page.locator('.frame > [role="status"]')).toHaveText('Chat deleted');
  const chatListButton = page.getByRole('button', { name: 'Open the chat list' });
  const focused = size === 'phone' ? chatListButton : field;
  await expect(focused).toBeFocused();
  if (size === 'phone') {
    expect(await focused.evaluate((button) => button.matches(':focus-visible'))).toBe(false);
  }
  expect(deletes).toEqual([`/api/chats/${chatId}`]);
  expect((await request.get(`/api/chats/${chatId}`)).status()).toBe(404);

  await page.goBack();
  await expect(page).toHaveURL(`/chats/${before}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Clean the gutter, ${size}`);
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
  const listAgain = await openChatList(page);
  await expect(listAgain.locator(`a[href="/chats/${before}"]`)).toBeVisible();
  await expect(listAgain.locator(`a[href="/chats/${chatId}"]`)).toHaveCount(0);
});

test("the question's Delete is not where the menu's Delete was", async ({ page, request }) => {
  test.skip(test.info().project.name !== 'phone', 'Only a phone has the menu at the bottom edge');
  const chatId = await makeChat(request, 'Air the loft');
  await page.goto(`/chats/${chatId}`);
  const menu = await openBarMenu(page);
  const inMenu = await menu.getByRole('button', { name: 'Delete' }).boundingBox();
  await menu.getByRole('button', { name: 'Delete' }).tap();
  const question = page.getByRole('alertdialog');
  await expect(question).toBeVisible();
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
  const inQuestion = await question.getByRole('button', { name: 'Delete' }).boundingBox();
  if (!inMenu || !inQuestion) throw new Error('A Delete is not drawn');
  expect(inQuestion.y + inQuestion.height).toBeLessThanOrEqual(inMenu.y);

  await question.getByRole('button', { name: 'Keep' }).tap();
  await expect(question).toBeHidden();
  await expect(page.getByRole('button', { name: 'Menu for this chat' })).toBeFocused();
  await expect(page).toHaveURL(`/chats/${chatId}`);
  expect((await request.get(`/api/chats/${chatId}`)).status()).toBe(200);
});

test('a long middle band leaves both buttons of the question in sight', async ({
  page,
  request,
}) => {
  test.skip(test.info().project.name !== 'phone', 'A desktop has more room');
  await page.setViewportSize({ width: 390, height: 667 });
  await page.goto(`/chats/${await makeChat(request, 'Sort the seeds')}`);
  const menu = await openBarMenu(page);
  await menu.getByRole('button', { name: 'Delete' }).tap();
  const question = page.getByRole('alertdialog');
  await expect(question).toBeVisible();
  const middle = question.locator('.delete-question-middle');
  await middle.evaluate((band) => {
    for (let row = 1; row <= 40; row += 1) {
      const line = document.createElement('div');
      line.textContent = `Row ${row}`;
      line.style.height = '44px';
      band.append(line);
    }
  });
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
  expect(await middle.evaluate((band) => band.scrollHeight)).toBeGreaterThanOrEqual(40 * 44);
  for (const name of ['Keep', 'Delete']) {
    await expect(question.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
  }
});

test('a question open over Back deletes its own chat and leaves the page there', async ({
  page,
  request,
}) => {
  const size = test.info().project.name;
  const before = await makeChat(request, `Fold the tarps, ${size}`);
  const chatId = await makeChat(request, `Tar the shed, ${size}`);
  await page.goto(`/chats/${before}`);
  const list = await openChatList(page);
  await list.locator(`a[href="/chats/${chatId}"]`).click();
  await expect(page).toHaveURL(`/chats/${chatId}`);
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
  const menu = await openBarMenu(page);
  await menu.getByRole('button', { name: 'Delete' }).click();
  const question = page.getByRole('alertdialog', { name: `Delete “Tar the shed, ${size}”?` });
  await expect(question).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(`/chats/${before}`);
  await expect(question).toBeVisible();
  const deleteButton = question.getByRole('button', { name: 'Delete' });
  await expect(deleteButton).toHaveAttribute('aria-disabled', 'false');
  await deleteButton.click();
  await expect(question).toBeHidden();
  await expect(page).toHaveURL(`/chats/${before}`);
  await expect(page.locator('.frame > [role="status"]')).toHaveText('Chat deleted');
  const name = size === 'phone' ? 'Open the chat list' : 'Message';
  await expect(page.getByLabel(name, { exact: true })).toBeFocused();
  expect((await request.get(`/api/chats/${chatId}`)).status()).toBe(404);
  expect((await request.get(`/api/chats/${before}`)).status()).toBe(200);
});

test('Delete stands still when the reply ends under the open question', async ({
  page,
  request,
}) => {
  const isPhone = test.info().project.name === 'phone';
  // On the low screen the question scrolls.
  const heights = isPhone ? [844, 320] : [800];
  for (const height of heights) {
    await page.setViewportSize({ width: isPhone ? 390 : 1280, height });
    await page.goto(`/chats/${await makeChat(request, `Rake the leaves, ${height}`)}`);
    const menu = await openBarMenu(page);
    await menu.getByRole('button', { name: 'Delete' }).click();
    const question = page.getByRole('alertdialog');
    const sentence = question.getByText('The reply that is running is stopped first.');
    await expect(sentence).toBeVisible();
    const deleteButton = question.getByRole('button', { name: 'Delete' });
    await expect(deleteButton).toHaveAttribute('aria-disabled', 'false');
    const placeBefore = await deleteButton.boundingBox();
    await deleteButton.evaluate((button) => {
      new MutationObserver(() => button.setAttribute('data-waited-again', '')).observe(button, {
        attributeFilter: ['aria-disabled'],
      });
    });

    await expect(sentence).toBeHidden(REPLY_TIMEOUT);
    await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
    expect(await deleteButton.boundingBox()).toEqual(placeBefore);
    await expect(deleteButton).not.toHaveAttribute('data-waited-again');
    await expect(question).not.toHaveAccessibleDescription(/The reply that is running/);
    await question.getByRole('button', { name: 'Keep' }).click();
    await expect(question).toBeHidden();
  }
});
