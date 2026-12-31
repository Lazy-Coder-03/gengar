import { expect, type Page } from '@playwright/test';
import { placeOf, test } from './page-test.ts';

const CHATS = Array.from({ length: 12 }, (_, place) => ({
  id: `${place + 1}`,
  title: `Invented chat ${place + 1}`,
  firstWords: 'Hello',
  beganWithFilesAlone: false,
  hasRunningReply: false,
  createdAt: '2026-01-05T09:30:00.000Z',
  archivedAt: null,
}));

// How much of the sentence is cut off.
function hiddenHeight(words: Element) {
  const line = words.closest('p');
  return line ? line.scrollHeight - line.clientHeight : -1;
}

async function openLowPage(page: Page, size: { width: number; height: number }, isLate: boolean) {
  await page.setViewportSize(size);
  await page.route('**/api/chats', (route) => route.fulfill({ json: { chats: CHATS } }));
  const lastBackup = { isLate, lastGoodAt: '2026-01-06T12:00:00.000Z' };
  await page.route('**/api/last-backup', (route) => route.fulfill({ json: lastBackup }));
  await page.goto('/');
}

test('a late backup is told and leaves two rows of the list, on a low page with large text', async ({
  page,
}) => {
  await openLowPage(page, { width: 320, height: 568 }, true);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await page.getByRole('button', { name: 'Open the chat list' }).click();

  const drawer = page.getByRole('dialog', { name: 'Chat list' });
  await expect(drawer.getByText('The nightly backup fails.')).toBeInViewport();
  await expect(drawer.getByRole('link', { name: 'Invented chat 12' })).toBeInViewport({ ratio: 1 });
  await expect(drawer.getByRole('link', { name: 'Invented chat 11' })).toBeInViewport({ ratio: 1 });
  await expect(drawer.getByRole('button', { name: 'Archived' })).toBeInViewport({ ratio: 1 });
});

for (const size of [
  { width: 667, height: 320 },
  { width: 844, height: 340 },
]) {
  for (const isLate of [false, true]) {
    test(`a phone held sideways, ${size.height} px high, ${isLate ? 'with' : 'without'} a late backup: the chats stay in reach, and a failed start leaves the foot still`, async ({
      page,
    }) => {
      let starts = 0;
      let answerSecondStart = () => {};
      const isSecondAnswered = new Promise<void>((resolve) => {
        answerSecondStart = resolve;
      });
      await page.route('**/api/meeting', async (route) => {
        if (route.request().method() === 'POST') {
          starts += 1;
          if (starts === 2) await isSecondAnswered;
          return route.abort();
        }
        const json = { isOpeningDue: false, unfinishedChatId: null, wasFinished: false };
        return route.fulfill({ json });
      });
      await openLowPage(page, size, isLate);
      await page.getByRole('button', { name: 'Open the chat list' }).click();
      const drawer = page.getByRole('dialog', { name: 'Chat list' });
      const lastMenu = drawer.getByRole('button', { name: 'Menu for Invented chat 12' });
      const row = drawer.getByRole('button', { name: 'Start the first meeting' });
      const always = drawer.getByRole('button', { name: 'Always allowed commands' });
      // A trial click fails where another part lies over the button.
      await lastMenu.click({ trial: true });
      await always.click({ trial: true });
      await row.scrollIntoViewIfNeeded();
      const before = await placeOf(row);
      await row.click();
      const alert = drawer.getByText('The meeting did not open. Try again.');
      await expect(alert).toBeInViewport();
      expect(await alert.evaluate(hiddenHeight)).toBe(0);
      const after = await placeOf(row);
      expect(after.bottom).toBeCloseTo(before.bottom, 0);

      await page.mouse.click(before.left + 20, before.bottom - 22);
      await expect.poll(() => starts).toBe(2);
      await expect(alert).toBeHidden();
      expect((await placeOf(row)).bottom).toBeCloseTo(before.bottom, 0);
      // A third tap at the same place still falls on the row, which waits.
      await page.mouse.click(before.left + 20, before.bottom - 22);
      await expect(row).toBeVisible();
      expect(starts).toBe(2);

      answerSecondStart();
      await expect(alert).toBeInViewport();
      expect((await placeOf(row)).bottom).toBeCloseTo(before.bottom, 0);
      await lastMenu.click({ trial: true });
      await always.click({ trial: true });
    });
  }
}
