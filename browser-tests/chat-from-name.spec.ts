import { randomUUID } from 'node:crypto';
import { type APIRequestContext, expect } from '@playwright/test';
import { placeOf, test } from './page-test.ts';

// For this long after the menu closed no press counts.
const AFTER_THE_MENU_MILLISECONDS = 500;

// The page writes dates as the device does, so the test names the language and the time zone.
test.use({ locale: 'en-GB', timezoneId: 'UTC' });

/** A chat whose first message is one file and no words, made through the server's routes. */
async function makeChatOfAFile(request: APIRequestContext) {
  const origin = 'http://localhost';
  const { id } = await (await request.post('/api/chats', { headers: { origin } })).json();
  const uploaded = await request.post('/api/files', {
    headers: { origin, 'content-type': 'application/octet-stream' },
    data: Buffer.from('Beans, twine and a trowel'),
  });
  expect(uploaded.status()).toBe(201);
  const files = [{ id: (await uploaded.json()).id, name: 'list.txt' }];
  const data = { text: '', sendId: randomUUID(), files };
  const sent = await request.post(`/api/chats/${id}/messages`, { headers: { origin }, data });
  expect(sent.status()).toBe(202);
  const { chats } = await (await request.get('/api/chats')).json();
  const listed = chats.find((chat: { id: string }) => chat.id === id);
  return { id: String(id), createdAt: new Date(listed.createdAt) };
}

function madeNameEnd(createdAt: Date, month: 'short' | 'long') {
  const options = { timeZone: 'UTC' } as const;
  const day = new Intl.DateTimeFormat('en-GB', { ...options, day: 'numeric', month });
  const time = new Intl.DateTimeFormat('en-GB', { ...options, timeStyle: 'short' });
  return `from ${day.format(createdAt)}, ${time.format(createdAt)}`;
}

test('a chat of a file alone is listed by its start, and its question fits', async ({
  page,
  request,
}) => {
  const { id, createdAt } = await makeChatOfAFile(request);
  const name = `Chat ${madeNameEnd(createdAt, 'short')}`;
  await page.goto(`/chats/${id}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
  await expect(page).toHaveTitle(`${name} – Gengar`);
  // The list is the drawer on a phone and the column on a desktop.
  let list = page.locator('.frame-column');
  if (test.info().project.name === 'phone') {
    await page.getByRole('button', { name: 'Open the chat list' }).click();
    list = page.getByRole('dialog', { name: 'Chat list' });
  }
  const rowName = list.locator(`a[href="/chats/${id}"] bdi`);
  await expect(rowName).toHaveText(name);
  // The whole name shows, its time with it.
  expect(await rowName.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);

  await list.locator(`li:has(a[href="/chats/${id}"]) .chat-menu-button`).click();
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
  await page.locator('dialog.chat-menu').getByRole('button', { name: 'Archive' }).click();
  const movedName = list.locator('.chat-list-moved bdi');
  await expect(movedName).toHaveText(name);
  // 8 rem, which shows the day and more.
  expect((await movedName.boundingBox())?.width).toBeGreaterThanOrEqual(128);
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
  await list.getByRole('button', { name: 'Undo' }).click();
  await expect(rowName).toBeVisible();

  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`/chats/${id}`);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '32px';
  });
  await page.getByRole('button', { name: 'Menu for this chat' }).click();
  const menu = page.locator('dialog.chat-menu');
  const menuName = menu.locator('.chat-menu-name bdi');
  // The name may come only with the list, and no press counts for a moment after it.
  await expect(menuName).toHaveText(name);
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
  expect(await menuName.evaluate((element) => element.scrollHeight - element.clientHeight)).toBe(0);
  await menu.getByRole('button', { name: 'Delete' }).click();
  const asked = `Delete the chat ${madeNameEnd(createdAt, 'long')}?`;
  const question = page.getByRole('alertdialog', { name: asked });
  await expect(question).toBeVisible();
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
  await expect(question).not.toContainText('This chat was started on');

  const heading = question.getByRole('heading', { level: 2 });
  await expect(heading).toHaveText(asked);
  const place = await placeOf(heading);
  const frame = await placeOf(question);
  expect(place.left).toBeGreaterThanOrEqual(frame.left);
  expect(place.right).toBeLessThanOrEqual(frame.right);
  expect(await heading.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  expect(await question.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
});

test('the menu stays where it opened when the list names the chat', async ({ page, request }) => {
  const { id, createdAt } = await makeChatOfAFile(request);
  const list = Promise.withResolvers<void>();
  await page.route('**/api/chats', async (route) => {
    await list.promise;
    await route.continue();
  });
  await page.goto(`/chats/${id}`);
  await page.getByRole('button', { name: 'Menu for this chat' }).click();
  const menu = page.locator('dialog.chat-menu');
  await expect(menu.locator('.chat-menu-name')).toHaveText('Chat');
  // It has arrived by then.
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
  const before = await placeOf(menu);

  list.resolve();
  const name = `Chat ${madeNameEnd(createdAt, 'short')}`;
  await expect(menu.locator('.chat-menu-name')).toHaveText(name);
  const after = await placeOf(menu);
  expect([after.left, after.right]).toEqual([before.left, before.right]);
  await menu.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
});
