import { expect, type Page } from '@playwright/test';
import { makeChat, REPLY_TIMEOUT, test } from './page-test.ts';

const DAY = '2026-01-05T09:30:00.000Z';
const TURNED = 'Pays \u202Eeht\u2066 rent';
const BOTH_WAYS = 'يشرب الشاي at four, ثم يقرأ, without milk';

// Tibetan signs, each standing further up than the one before, and below `ཀ` further down.
function stacked(text: string) {
  const above = '\u0F7C'.repeat(40);
  const below = `ཀ${'\u0F92'.repeat(40)}`;
  return text.replaceAll(/[a-z]/g, `$&${above}${below}`);
}

function memoryFrom(chatId: string) {
  return {
    id: '7',
    placeId: '7',
    text: `${stacked('bees')} ${BOTH_WAYS} ${TURNED} ${'w'.repeat(80)}`,
    kind: 'preference',
    topics: [stacked('tea'), 'm'.repeat(60), BOTH_WAYS, 'tea'],
    strength: 0.7,
    isPinned: false,
    createdAt: DAY,
    linkedIds: [],
    lastUsedAt: DAY,
    endsOn: null,
    state: 'older',
    newerId: '9',
    olderVersions: 1,
    sources: [{ chatId, addedAt: DAY }],
    sourcesGone: null,
    history: [{ what: 'corrected', at: DAY, before: [stacked('ox'), TURNED] }],
    historyCount: 260,
  };
}

/** What of the page is drawn outside the window, is cut, or lies over what stands beside it. */
function faults(page: Page) {
  return page.locator('.one-memory').evaluate((memory) => {
    const found: string[] = [];
    // A topic shares its box with its comma.
    const boxes = '.memory-text:not(.one-memory-topic *), .one-memory-topic';
    const parts = [...memory.querySelectorAll('button, h2, dt, dd, p, a, .memory-text')];
    for (const part of parts) {
      const name = `${part.tagName} ${part.textContent?.slice(0, 20)}`;
      const { left, right } = part.getBoundingClientRect();
      if (left < 0 || right > innerWidth) found.push(`${name} leaves the window`);
      if (part.scrollWidth > part.clientWidth + 1 && getComputedStyle(part).display !== 'inline') {
        found.push(`${name} is cut`);
      }
    }
    for (const text of memory.querySelectorAll(boxes)) {
      const { overflow, clipPath, display } = getComputedStyle(text);
      if (overflow !== 'clip' || clipPath !== 'inset(0px)' || display === 'inline') {
        found.push(`${text.textContent?.slice(0, 20)} can leave its box`);
      }
    }
    for (const topic of memory.querySelectorAll('.one-memory-topic')) {
      const comma = topic.lastChild;
      if (comma?.nodeName !== '#text') continue;
      const range = document.createRange();
      range.selectNode(comma);
      const { left, top } = range.getBoundingClientRect();
      const lines = [...(topic.querySelector('.memory-text')?.getClientRects() ?? [])];
      const lastLine = lines.at(-1);
      const isBesideText =
        lastLine && Math.abs(left - lastLine.right) <= 1 && top < lastLine.bottom;
      if (!isBesideText) found.push(`a comma stands apart from ${topic.textContent?.slice(0, 20)}`);
    }
    const scroller = memory.parentElement;
    if (scroller && scroller.scrollWidth > scroller.clientWidth) found.push('it scrolls sideways');
    return found;
  });
}

for (const { width, textSize } of [
  { width: 390, textSize: '100%' },
  { width: 320, textSize: '200%' },
  { width: 1440, textSize: '100%' },
]) {
  test(`marks, both directions and long words stay in their boxes: ${width} px, ${textSize}`, async ({
    page,
    request,
  }) => {
    const chatId = await makeChat(request, `${TURNED} ${stacked('plans')}`);
    const memory = memoryFrom(chatId);
    await page.route('**/api/memories/7', (route) => route.fulfill({ json: memory }));
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/memories/7');
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    const text = page.locator('.one-memory-text .memory-text');
    await expect(text).toContainText('Pays [U+202E]eht[U+2066] rent');
    const chat = page.locator('.one-memory-chat');
    await expect(chat).toContainText('[U+202E]', REPLY_TIMEOUT);
    await expect(page.locator('.one-memory-topic')).toHaveCount(4);
    expect(await faults(page)).toEqual([]);

    // The pixels over the box of the text are the same with the marks and without them.
    const box = await text.boundingBox();
    if (!box) throw new Error('The text is not drawn');
    const above = { x: box.x, y: box.y - 10, width: box.width, height: 10 };
    const withMarks = await page.screenshot({ clip: above });
    await text.evaluate((element) => {
      element.style.visibility = 'hidden';
    });
    expect(withMarks.equals(await page.screenshot({ clip: above }))).toBe(true);

    for (const control of [chat, page.getByRole('button', { name: 'All memories' })]) {
      expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
  });
}

test('a pin under way does not look as if it could be pressed', async ({ page }) => {
  const memory = { ...memoryFrom('1'), state: 'current', newerId: null };
  await page.route('**/api/memories/7', (route) => route.fulfill({ json: memory }));
  await page.route('**/api/memories/7/pin', () => {});
  await page.goto('/memories/7');
  const pin = page.locator('.one-memory-acts .memory-pin');
  const fill = () => pin.evaluate((button) => getComputedStyle(button).backgroundColor);
  const atRest = await fill();
  await page.waitForTimeout(450);
  await pin.click();
  await expect(pin).toHaveText('Saving');
  await expect.poll(fill).toBe(atRest);
});

test('a memory that is not there is gone, and its page leads to all memories', async ({ page }) => {
  await page.goto('/memories/999999999');
  await expect(page.getByText('This memory is gone.')).toBeVisible();
  await page.getByRole('button', { name: 'All memories' }).click();
  await expect(page).toHaveURL('/memories');
  await expect(page.getByRole('group', { name: 'Memories', exact: true })).toBeFocused();
});
