import { expect, type Page } from '@playwright/test';
import { answerNoMemories, test } from './page-test.ts';

const CHAT = '/chats/1';
const PARAGRAPH =
  'Water the north bed in the evening, slowly, and look at the soil again after a day.';

/** A chat longer than the view. The test answers for the server, which refuses each message. */
async function openLongChat(page: Page) {
  const createdAt = '2026-01-05T09:30:00.000Z';
  const shared = {
    error: null,
    lastEventNumber: null,
    createdAt,
    files: [],
    toolCalls: [],
    commands: [],
  };
  const text = Array.from({ length: 30 }, () => PARAGRAPH).join('\n\n');
  const messages = [
    { ...shared, id: '1', role: 'user', text: 'And the beds?', status: null, sendId: 'a-1' },
    { ...shared, id: '2', role: 'assistant', text, status: 'done', sendId: null },
  ];
  await answerNoMemories(page, CHAT);
  await page.route(`**/api${CHAT}`, (route) => route.fulfill({ json: { messages } }));
  await page.route(`**/api${CHAT}/messages`, async (route) => {
    // The list has come to rest after the send.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.abort();
  });
  await page.goto(CHAT);
  await expect(page.locator('article[data-role="assistant"]')).toBeVisible();
}

function list(page: Page) {
  return page.getByRole('group', { name: 'Messages' });
}

/** Presses "Go to latest" from 300 px above the end: the place at once, and in each frame. */
function goToLatest(page: Page) {
  return list(page).evaluate(async (element) => {
    const nextFrame = () => new Promise(requestAnimationFrame);
    const end = element.scrollHeight - element.clientHeight;
    element.scrollTop = end - 300;
    await nextFrame();
    await nextFrame();
    document.querySelector<HTMLElement>('.message-list-latest')?.click();
    const atOnce = end - element.scrollTop;
    const left: number[] = [];
    for (let frame = 0; frame < 90; frame += 1) {
      await nextFrame();
      left.push(end - element.scrollTop);
    }
    return { atOnce, left };
  });
}

test('"Go to latest" glides to the end', async ({ page }) => {
  await openLongChat(page);
  const { atOnce, left } = await goToLatest(page);
  expect(atOnce).toBeGreaterThan(290);
  expect(left.filter((pixels) => pixels > 1 && pixels < 290).length).toBeGreaterThan(3);
  expect(left).toEqual(left.toSorted((one, other) => other - one));
  expect(left.at(-1)).toBeLessThanOrEqual(1);
});

test('"Go to latest" goes at once with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openLongChat(page);
  expect((await goToLatest(page)).atOnce).toBeLessThanOrEqual(1);
});

// No page of the app has them yet, so the test puts their element into the list.
test('"Go to latest" goes at once while the list holds decision buttons', async ({ page }) => {
  await openLongChat(page);
  await page.locator('article[data-role="assistant"]').evaluate((article) => {
    const buttons = document.createElement('div');
    buttons.className = 'decision-buttons';
    article.append(buttons);
  });
  expect((await goToLatest(page)).atOnce).toBeLessThanOrEqual(1);
});

test('a message that is taken back lets the ones above it down without a jump', async ({
  page,
}) => {
  await openLongChat(page);
  await page.getByRole('textbox', { name: 'Message' }).fill('How much sun?\nHow much water?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.locator('article[data-role="user"]')).toHaveCount(2);

  // From the send to a while after the message has gone, in each frame.
  const places = await page.evaluate(async () => {
    const before = document.querySelector('article[data-role="assistant"]') as Element;
    const found: number[] = [];
    let framesAfterwards = 0;
    while (framesAfterwards < 30) {
      await new Promise(requestAnimationFrame);
      found.push(before.getBoundingClientRect().bottom);
      if (document.querySelectorAll('article').length === 2) framesAfterwards += 1;
    }
    return found;
  });
  const steps = places.slice(1).map((place, index) => Math.abs(place - (places[index] ?? 0)));
  expect(Math.max(...places) - Math.min(...places)).toBeGreaterThan(60);
  expect(Math.max(...steps)).toBeLessThanOrEqual(60);
});

/** What moves in the drawer and its scrim just after a press or a close, and for how long. */
function movements(page: Page, change: 'open' | 'close') {
  return page.evaluate(async (what) => {
    const drawer = document.querySelector<HTMLDialogElement>('.chat-list-drawer');
    if (!drawer) throw new Error('There is no drawer');
    if (what === 'open') document.querySelector<HTMLElement>('.frame-open-chat-list')?.click();
    else drawer.click();
    await new Promise(requestAnimationFrame);
    const found: string[] = [];
    for (const animation of drawer.getAnimations({ subtree: true })) {
      const effect = animation.effect as KeyframeEffect;
      if (!(animation instanceof CSSTransition) || effect.target !== drawer) continue;
      const part = effect.pseudoElement ?? 'drawer';
      found.push(`${part} ${animation.transitionProperty} ${effect.getTiming().duration}`);
    }
    const isShownThrough = /(display|overlay) \d+$/;
    return found.filter((movement) => !isShownThrough.test(movement)).toSorted();
  }, change);
}

for (const { reducedMotion, opens, closes } of [
  {
    reducedMotion: 'no-preference' as const,
    opens: ['::backdrop opacity 280', 'drawer transform 280'],
    closes: ['::backdrop opacity 200', 'drawer transform 200'],
  },
  {
    reducedMotion: 'reduce' as const,
    opens: ['::backdrop opacity 100', 'drawer opacity 100'],
    closes: ['::backdrop opacity 100', 'drawer opacity 100'],
  },
]) {
  test(`the drawer moves by one property: ${reducedMotion}`, async ({ page }) => {
    test.skip(test.info().project.name !== 'phone', 'Only a phone has a drawer');
    await page.emulateMedia({ reducedMotion });
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Open the chat list' })).toBeVisible();
    expect(await movements(page, 'open')).toEqual(opens);
    const drawer = page.getByRole('dialog', { name: 'Chat list' });
    await expect(drawer).toBeVisible();
    // A drawer that is still on its way would turn round sooner.
    await drawer.evaluate((element) =>
      Promise.all(element.getAnimations().map((animation) => animation.finished)),
    );
    expect(await movements(page, 'close')).toEqual(closes);
    await expect(drawer).toBeHidden();
  });
}
