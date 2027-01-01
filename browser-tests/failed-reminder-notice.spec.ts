import { expect, type Page } from '@playwright/test';
import { answerNoMemories, test } from './page-test.ts';

const DUE = {
  id: '7',
  words: 'Call the electrician',
  day: '2026-12-31',
  time: '18:00',
  repeat: 'none',
  weekDays: null,
  repeatWords: null,
  nextWords: null,
  state: 'due',
  dueAt: '2026-12-31T12:30:00.000Z',
  dueWords: 'Thu 31 Dec 2026, 18:00',
  isLate: false,
  sendResult: 'no_device',
  snoozedUntilWords: null,
  snoozeLengths: ['30-minutes'],
  goneOnWords: null,
};
const OTHER = { ...DUE, id: '8', words: 'Look at the oven', sendResult: 'not_delivered' };

/** The test answers for the server. What it answers can change later. */
async function answerReminders(page: Page, first: object[]) {
  const server = { reminders: first };
  await page.route('**/api/reminders', (route) =>
    route.fulfill({ json: { nowWords: 'Thu 31 Dec 2026, 18:04', reminders: server.reminders } }),
  );
  return server;
}

for (const { width, height, textSize } of [
  { width: 390, height: 844, textSize: '100%' },
  { width: 320, height: 568, textSize: '200%' },
]) {
  test(`the notice shows over the closed chat list and leads to the list: ${width} px, text ${textSize}`, async ({
    page,
  }) => {
    test.skip(test.info().project.name !== 'phone', 'The test sets each width itself');
    await page.setViewportSize({ width, height });
    // As the text size of the browser's settings does it, from the first drawing on.
    await page.addInitScript((size) => {
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = size;
      });
    }, textSize);
    await answerReminders(page, [DUE, OTHER]);
    await page.goto('/');
    await expect(page.getByRole('dialog', { name: 'Chat list' })).toHaveCount(0);
    const notice = page.locator('.ledge').getByRole('alert');
    await expect(notice).toContainText('2 reminders are due and did not reach you.');
    const show = notice.getByRole('button', { name: 'Show reminders' });
    await expect(notice.locator('svg')).toBeInViewport({ ratio: 1 });
    // It has grown to its height, and its button counts.
    await page.waitForTimeout(500);
    await expect(notice.locator('.ledge-notice-words')).toBeInViewport();
    // Large text on a low page leaves the notice less than its height, and it scrolls in itself.
    if (textSize === '100%') await expect(show).toBeInViewport({ ratio: 1 });
    await show.scrollIntoViewIfNeeded();
    const box = await show.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
    const field = page.getByRole('textbox', { name: 'Message' });
    await expect(field).toBeInViewport();
    expect(
      await page.locator('html').evaluate((one) => one.scrollWidth - one.clientWidth),
    ).toBeLessThanOrEqual(0);

    await show.tap();
    await expect(page).toHaveURL('/reminders');
    await expect(page.locator('.ledge')).toHaveCount(0);
    await expect(page.getByText('No device had notifications on.')).toBeVisible();
    await expect(page.getByText('Its notification could not be delivered.')).toBeVisible();
  });
}

test('with large text on a low page it leaves the messages two lines', async ({ page }) => {
  test.skip(test.info().project.name !== 'phone', 'The test sets the width itself');
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.fontSize = '200%';
    });
  });
  const message = {
    id: '1',
    role: 'user',
    status: null,
    text: 'And the onions?\n'.repeat(40),
    createdAt: '2026-01-05T09:30:00.000Z',
    error: null,
    lastEventNumber: null,
    sendId: null,
    files: [],
    commands: [],
    toolCalls: [],
  };
  await page.route('**/api/chats', (route) => route.fulfill({ json: { chats: [] } }));
  await page.route('**/api/chats/1', (route) => route.fulfill({ json: { messages: [message] } }));
  await answerNoMemories(page, '/chats/1');
  await answerReminders(page, [DUE]);
  await page.goto('/chats/1');
  await expect(page.locator('.ledge').getByRole('alert')).toBeVisible();
  await page.waitForTimeout(500);

  const list = page.locator('.message-list');
  const line = 48;
  const notice = await page.locator('.ledge-notice-place').boundingBox();
  // Never under one line of its own.
  expect(notice?.height).toBe(line + 4);
  // In a wide font the words in the empty field take a second line, and that one is missing here.
  const field = await page.getByRole('textbox', { name: 'Message' }).boundingBox();
  const linesLeft = (field?.height ?? 0) > 2 * line ? 1 : 2;
  expect((await list.boundingBox())?.height).toBeGreaterThanOrEqual(linesLeft * line);
  await list.evaluate((one) => one.scrollTo(0, 0));
  const latest = page.getByRole('button', { name: 'Go to latest' });
  await expect(latest).toBeInViewport({ ratio: 1 });
  const bar = await page.locator('.frame-bar').boundingBox();
  const button = await latest.boundingBox();
  expect(button?.y).toBeGreaterThanOrEqual((bar?.y ?? 0) + (bar?.height ?? 568));
  // By keyboard the whole button comes into view, with its ring: 2 px wide and 2 px away.
  const show = page.getByRole('button', { name: 'Show reminders' });
  await page.getByRole('textbox', { name: 'Message' }).focus();
  await page.keyboard.press('Shift+Tab');
  await expect(show).toBeFocused();
  const ring = 4;
  await expect(async () => {
    const box = await show.boundingBox();
    const room = await page.locator('.ledge-notice-clip').boundingBox();
    if (!box || !room) throw new Error('The notice is not drawn');
    expect(box.y - ring).toBeGreaterThanOrEqual(room.y);
    expect(box.y + box.height + ring).toBeLessThanOrEqual(room.y + room.height);
  }).toPass({ timeout: 3000 });
});

test('it comes and goes at a look, and leaves the text and its focus alone', async ({ page }) => {
  const server = await answerReminders(page, []);
  await page.goto('/');
  const field = page.getByRole('textbox', { name: 'Message' });
  await field.fill('And the onions?');
  const look = () => page.evaluate(() => void window.dispatchEvent(new Event('focus')));
  const notice = page.locator('.ledge').getByRole('alert');
  await expect(notice).toHaveCount(0);

  server.reminders = [DUE];
  await look();
  await expect(notice).toContainText('A reminder is due and did not reach you.');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('And the onions?');

  server.reminders = [];
  await look();
  await expect(notice).toHaveCount(0);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('And the onions?');
});
