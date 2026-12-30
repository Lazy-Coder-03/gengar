import { expect } from '@playwright/test';
import { test } from './page-test.ts';

test('a late backup is told and leaves two rows of the list, on a low page with large text', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const chats = Array.from({ length: 12 }, (_, place) => ({
    id: `${place + 1}`,
    title: `Invented chat ${place + 1}`,
    firstWords: 'Hello',
    beganWithFilesAlone: false,
    hasRunningReply: false,
    createdAt: '2026-01-05T09:30:00.000Z',
    archivedAt: null,
  }));
  await page.route('**/api/chats', (route) => route.fulfill({ json: { chats } }));
  const lastBackup = { isLate: true, lastGoodAt: '2026-01-06T12:00:00.000Z' };
  await page.route('**/api/last-backup', (route) => route.fulfill({ json: lastBackup }));
  await page.goto('/');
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
