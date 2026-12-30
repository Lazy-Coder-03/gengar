import { expect, type Page } from '@playwright/test';
import { makeChat, test } from './page-test.ts';

function heading(page: Page) {
  return page.getByRole('heading', { level: 1, name: 'Memories' });
}

/** What scrolls under the bar. */
function region(page: Page) {
  return page.locator('main').getByRole('group', { name: /^Memor(y|ies)$/ });
}

function backToChat(page: Page) {
  return page.getByRole('button', { name: 'Back to chat' });
}

/** Within the page, as a link or the browser's Forward leads there. */
async function goToMemories(page: Page) {
  await page.evaluate(() => {
    history.pushState(null, '', '/memories');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(region(page)).toBeFocused();
}

/** Nothing is cut, and the whole of both lies in the window. */
async function expectWhole(page: Page) {
  const { width } = page.viewportSize() ?? { width: 0 };
  for (const words of [heading(page).locator('bdi'), backToChat(page)]) {
    const place = await words.evaluate((element) => {
      const { left, right } = element.getBoundingClientRect();
      return { left, right, cut: element.scrollWidth - element.clientWidth };
    });
    expect(place.cut).toBe(0);
    expect(place.left).toBeGreaterThanOrEqual(0);
    expect(place.right).toBeLessThanOrEqual(width);
  }
}

test('the memories page shows its heading and the way back, also after a reload', async ({
  page,
}) => {
  for (const address of ['/memories', '/memories/list', '/memories/7']) {
    await page.goto(address);
    await expect(region(page)).toBeFocused();
    await expect(page.locator('main :focus-visible')).toHaveCount(0);
    await expectWhole(page);
    // A phone opens its keyboard for a field alone.
    await expect(page.locator('main ~ * textarea, main textarea')).toHaveCount(0);

    await page.reload();
    await expect(page).toHaveURL(address);
    await expect(region(page)).toBeFocused();
  }
  await expect(page).toHaveTitle('Memory – Gengar');
});

test('the page keys scroll a long memory from its arrival on', async ({ page }) => {
  const day = '2026-01-05T09:30:00.000Z';
  const history = Array.from({ length: 200 }, () => ({ what: 'pinned', at: day, before: [] }));
  const memory = {
    id: '7',
    placeId: '7',
    text: 'Waters the leeks on dry days',
    kind: 'preference',
    topics: [],
    strength: 0.7,
    isPinned: false,
    createdAt: day,
    linkedIds: [],
    lastUsedAt: null,
    endsOn: null,
    state: 'current',
    newerId: null,
    olderVersions: 0,
    sources: [],
    sourcesGone: 'chat_deleted',
    history,
    historyCount: 200,
  };
  await page.route('**/api/memories/7', (route) => route.fulfill({ json: memory }));
  await page.goto('/memories/7');
  await expect(page.getByRole('heading', { name: 'History' })).toBeAttached();
  const scrolled = () => region(page).evaluate((element) => element.scrollTop);
  for (const key of ['PageDown', 'Space', 'ArrowDown', 'End']) {
    const before = await scrolled();
    await page.keyboard.press(key);
    await expect.poll(scrolled, key).toBeGreaterThan(before);
    // The scroll glides, and the next key starts from where it ends.
    await page.waitForTimeout(400);
  }
});

test('at 320 px with text at 200 % both words are whole, on two lines', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/memories');
  // As the text size of the browser's settings does it: every size of the page is in rem.
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await expectWhole(page);
  const words = await heading(page).boundingBox();
  const back = await backToChat(page).boundingBox();
  expect(back?.y).toBeGreaterThanOrEqual((words?.y ?? 0) + (words?.height ?? 0));
  expect((back?.x ?? 0) + (back?.width ?? 0)).toBe(320 - 16);
});

test('Back to chat opens the chat at the last message of the owner', async ({ page, request }) => {
  const lines = Array.from({ length: 60 }, (_, line) => `Leek number ${line + 1}`);
  const id = await makeChat(request, lines.join('\n'));
  await page.goto(`/chats/${id}`);
  const list = page.locator('.message-list');
  await expect(page.getByText('This is a scripted reply.')).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await expect(page.getByText('Leek number 60')).toBeAttached();
  const opened = await list.evaluate((element) => element.scrollTop);

  await list.evaluate((element) => {
    element.scrollTop += 200;
  });
  await page.getByRole('textbox', { name: 'Message' }).fill('And the onions?');
  await goToMemories(page);
  await backToChat(page).click();
  await expect(page).toHaveURL(`/chats/${id}`);
  await expect(list).toBeFocused();
  expect(await list.evaluate((element) => element.scrollTop)).toBe(opened);
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('And the onions?');
});
