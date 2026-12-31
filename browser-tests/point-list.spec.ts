import {
  type APIRequestContext,
  expect,
  type Locator,
  type Page,
  type Route,
} from '@playwright/test';
import { REPLY_TIMEOUT, test, WHOLE_REPLY } from './page-test.ts';

// A sign that stacks under its letter, far beyond the line.
const MARKED = `Grows q${'\u0F92'.repeat(40)} leeks on the roof`;
const POINTS = [
  'Call me Robin',
  'Repairs old radios in a workshop behind the house, and sells some of them in spring',
  MARKED,
  'Works from home on Mondays',
  'Is up at six and at the workshop until four',
  'Has a sister, Mira, who keeps bees',
  'Wants short answers, and the reason after them',
  'Rides a bicycle to work when it is dry',
  'Would like the weekly plan written without being asked',
].map((text, index) => {
  const replaces = index === 3 ? [{ id: '19', text: 'Works from home on Fridays' }] : [];
  return { id: `point-${index}`, text, replaces };
});
const HEADING = 'What Gengar understood';

/** The meeting that is not finished yet, on the server that all browser tests share. */
async function meetingChat(request: APIRequestContext): Promise<string> {
  const headers = { origin: 'http://localhost' };
  const started = await request.post('/api/meeting', { headers });
  expect(started.status()).toBe(200);
  return (await started.json()).chatId;
}

/** The test answers for the list alone, so none is written. */
async function openMeeting(page: Page, chatId: string, points: object[] = POINTS) {
  const list = { id: '1', points };
  await page.route(`**/api/chats/${chatId}/meeting`, (route) =>
    route.fulfill({ json: { meeting: { isFinished: false, list } } }),
  );
  await page.goto(`/chats/${chatId}`);
  await expect(pointList(page)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

function pointList(page: Page) {
  return page.getByRole('region', { name: HEADING });
}

function heading(page: Page) {
  return pointList(page).getByRole('heading', { name: HEADING });
}

/** The one under the points, whatever its words are now. */
function saveButton(page: Page) {
  return pointList(page).locator('.point-list-button');
}

function messageField(page: Page) {
  return page.getByRole('textbox', { name: 'Message' });
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Nothing is drawn for ${locator}`);
  return { ...box, right: box.x + box.width, bottom: box.y + box.height };
}

/** Where it stands in the point list, however far the messages are scrolled. */
async function placeInList(part: Locator) {
  const { y, height } = await boxOf(part);
  return { top: y - (await boxOf(pointList(part.page()))).y, height };
}

/** Each part of the chat in its order: the messages, and the list by its heading. */
function partsInOrder(page: Page) {
  return page
    .locator('.message-list-contents > *')
    .evaluateAll((parts) => parts.map((part) => part.querySelector('h2')?.textContent));
}

/** Until it takes a press, which it does not right after "Go to latest" has gone from over it. */
async function bringSaveButtonIntoView(page: Page) {
  await saveButton(page).scrollIntoViewIfNeeded();
  await expect(page.locator('.message-list-latest')).toBeHidden();
  await untilListStands(page);
  await page.waitForTimeout(500);
}

test('the list stands on the page without a frame, and its switches are 72 by 44', async ({
  page,
  request,
}) => {
  await openMeeting(page, await meetingChat(request));
  await expect(pointList(page).getByRole('listitem')).toHaveCount(9);
  await expect(pointList(page)).toHaveCSS('border-top-width', '0px');
  await expect(pointList(page)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(pointList(page).getByText('In place of: “Works from home on Fridays”')).toHaveCount(
    1,
  );

  const list = await boxOf(pointList(page));
  for (const button of await pointList(page).getByRole('button', { name: /^Kept/ }).all()) {
    const { width, height, right } = await boxOf(button);
    expect(width).toBeCloseTo(72, 0);
    expect(height).toBeCloseTo(44, 0);
    expect(right).toBeCloseTo(list.right, 0);
  }
  await expect(saveButton(page)).toHaveText('Save 9 points');
  const button = await boxOf(saveButton(page));
  expect(button.width).toBeGreaterThanOrEqual(104);
  expect(button.height).toBeCloseTo(48, 0);
  expect(button.right).toBeCloseTo(list.right, 0);
});

test('a press leaves a point out, and nothing moves', async ({ page, request }) => {
  await openMeeting(page, await meetingChat(request));
  const first = pointList(page).getByRole('listitem').first();
  const places = () =>
    pointList(page)
      .locator('li, li button')
      .evaluateAll((parts) => parts.map((part) => JSON.stringify(part.getBoundingClientRect())));
  await first.getByRole('button').scrollIntoViewIfNeeded();
  const before = await places();
  await first.getByRole('button', { name: 'Kept: Call me Robin' }).click();
  await expect(first.getByText('Call me Robin')).toHaveCSS('text-decoration-line', 'line-through');
  const leftOut = first.getByRole('button', { name: 'Keep: Call me Robin' });
  await expect(leftOut).toHaveAttribute('aria-pressed', 'false');
  await expect(first.getByText('Call me Robin')).toHaveCSS('color', 'rgb(179, 168, 198)');
  expect(await places()).toEqual(before);

  await page.reload();
  await expect(leftOut).toHaveAttribute('aria-pressed', 'false');
  await expect(pointList(page).getByRole('button', { pressed: true })).toHaveCount(8);
});

for (const width of [320, 360]) {
  test(`at ${width} px with 110 % text each switch stays in its row and the button fits`, async ({
    page,
    request,
  }) => {
    test.skip(test.info().project.name !== 'phone', 'The test sets the width itself');
    await page.setViewportSize({ width, height: 740 });
    await openMeeting(page, await meetingChat(request));
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '110%';
    });
    // In one look, since the larger text can still move the list.
    const rows = await pointList(page)
      .getByRole('listitem')
      .evaluateAll((items) =>
        items.map((item) => {
          const text = item.firstElementChild?.getBoundingClientRect();
          const button = item.querySelector('button')?.getBoundingClientRect();
          return { text, button };
        }),
      );
    expect(rows).toHaveLength(9);
    for (const { text, button } of rows) {
      if (!text || !button) throw new Error('A row lacks a part');
      expect(button.top).toBeCloseTo(text.top, 0);
      expect(button.left).toBeGreaterThanOrEqual(text.right);
      expect(button.right).toBeLessThanOrEqual(width);
    }
    const tooWide = await page
      .locator('.message-list')
      .evaluate((list) => list.scrollWidth - list.clientWidth);
    expect(tooWide).toBeLessThanOrEqual(0);

    // With the longest words of the button and the longest sentence over it.
    await page.route('**/save', (route) => route.abort());
    for (const row of await pointList(page).getByRole('listitem').all()) {
      await row.getByRole('button').press('Enter');
    }
    await expect(saveButton(page)).toHaveText('Finish the meeting');
    await bringSaveButtonIntoView(page);
    const { top, height } = await placeInList(saveButton(page));
    expect(height).toBeCloseTo(48, 0);
    const cut = await saveButton(page).evaluate(
      (button) => button.scrollWidth - button.clientWidth,
    );
    expect(cut).toBeLessThanOrEqual(0);
    await saveButton(page).press('Enter');
    await expect(pointList(page).getByText('Whether it was saved is not known.')).toBeVisible();
    expect((await placeInList(saveButton(page))).top).toBeCloseTo(top, 0);
  });
}

test('marks stacked on a letter stay in the box of their point', async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openMeeting(page, await meetingChat(request), POINTS.slice(2, 4));
  const [marked, next] = await pointList(page).getByRole('listitem').all();
  if (!marked || !next) throw new Error('A point is missing');
  await next.scrollIntoViewIfNeeded();
  const text = marked.locator('.chat-memories-text');
  const picture = () => next.screenshot({ animations: 'disabled' });
  const setMarksShown = (isShown: boolean) =>
    text.evaluate(
      (words, visibility) => {
        words.style.visibility = visibility;
      },
      isShown ? 'visible' : 'hidden',
    );

  const beside = await picture();
  await setMarksShown(false);
  const without = await picture();
  expect(beside.equals(without)).toBe(true);

  // Without the clip they do cover the next point, so the font stacks them and the picture can tell.
  await text.evaluate((words) => {
    words.style.overflow = 'visible';
    words.style.clipPath = 'none';
  });
  await setMarksShown(true);
  expect((await picture()).equals(without)).toBe(false);
});

test('with forced colours a switch keeps its border and its word', async ({ page, request }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await openMeeting(page, await meetingChat(request));
  const button = pointList(page).getByRole('button').first();
  await expect(button).toHaveText('Kept');
  await expect(button).toHaveCSS('border-top-width', '1px');
  await expect(button).toHaveCSS('border-top-style', 'solid');
  const [border, behind, word] = await button.evaluate((element) => {
    const { borderTopColor, backgroundColor, color } = getComputedStyle(element);
    return [borderTopColor, backgroundColor, color];
  });
  expect(border).not.toBe(behind);
  expect(word).not.toBe(behind);
});

test('the list stands above a reply that runs, and then under it, half in view', async ({
  page,
  request,
}) => {
  await openMeeting(page, await meetingChat(request));
  await messageField(page).fill('I repair radios');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const reply = page.locator('article[data-role="assistant"]').last();
  await expect(reply).toContainText('This is');
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  expect((await partsInOrder(page)).slice(-3)).toEqual([HEADING, 'You', 'Gengar']);
  await expect(reply).toBeInViewport();
  await expect(saveButton(page)).toHaveAttribute('aria-disabled', 'true');
  await expect(saveButton(page)).toHaveAccessibleDescription(
    'Save waits until the reply has ended.',
  );

  await expect(page.locator('.frame > [role="status"]')).toHaveText(
    `${HEADING}: 9 points.`,
    REPLY_TIMEOUT,
  );
  expect((await partsInOrder(page)).slice(-3)).toEqual(['You', 'Gengar', HEADING]);
  await expect(reply).toContainText(WHOLE_REPLY);
  const middle = await page.locator('.message-list').evaluate((list) => {
    const { top } = list.getBoundingClientRect();
    return top + list.clientHeight / 2;
  });
  // The list goes there in a glide, and the last words of the reply come meanwhile.
  await expect.poll(async () => Math.abs((await boxOf(heading(page))).y - middle)).toBeLessThan(2);
  await expect(reply).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Go to latest' })).toBeVisible();
  await expect(saveButton(page)).toHaveAttribute('aria-disabled', 'false');
});

const PARAGRAPHS = Array.from(
  { length: 40 },
  (_, index) => `Shelf ${index + 1}. Sort the valves by their age, and write the year on each box.`,
);

/**
 * A meeting with a long reply that runs, for which the test answers alone. The reply ends when the
 * test says so, with one paragraph more, and the two reads after it are then answered together.
 */
async function openLongReply(page: Page) {
  const createdAt = '2026-01-05T09:30:00.000Z';
  const none = { error: null, lastEventNumber: null, sendId: null, files: [], toolCalls: [] };
  const shared = { ...none, commands: [], createdAt, status: 'done' };
  const text = PARAGRAPHS.join('\n\n');
  const reply = { ...shared, id: '3', role: 'assistant', model: 'sonnet', text };
  const before = [
    { ...shared, id: '1', role: 'assistant', model: null, text: 'What should I call you?' },
    { ...shared, id: '2', role: 'user', status: null, text: 'Robin. And the shelves?' },
  ];
  const server = { points: POINTS, isEnded: false };
  let endReply = () => {};
  const replyEnds = new Promise<void>((resolve) => {
    endReply = resolve;
  });
  let readsAfterEnd = 0;
  let answerReads = () => {};
  const bothRead = new Promise<void>((resolve) => {
    answerReads = resolve;
  });
  /** After the reply this waits for the other read. */
  const answer = async (route: Route, json: () => object) => {
    if (server.isEnded) {
      readsAfterEnd += 1;
      if (readsAfterEnd === 2) answerReads();
      await bothRead;
    }
    await route.fulfill({ json: json() });
  };
  const list = () => ({ id: '1', points: server.points });
  await page.route('**/api/chats', (route) => route.fulfill({ json: { chats: [] } }));
  await page.route('**/api/chats/1', (route) => {
    const running = { ...reply, status: 'running', lastEventNumber: 0 };
    const ended = { ...reply, text: `${text}\n\nThat is all.` };
    return route.fulfill({ json: { messages: [...before, server.isEnded ? ended : running] } });
  });
  await page.route('**/api/chats/1/memory-saves', (route) =>
    answer(route, () => ({ memorySaves: [] })),
  );
  await page.route('**/api/chats/1/meeting', (route) =>
    answer(route, () => ({ meeting: { isFinished: false, list: list() } })),
  );
  await page.route('**/api/replies/3/events?after=0', async (route) => {
    await replyEnds;
    const last = 'id: 1\nevent: text\ndata: {"text":"\\n\\nThat is all."}\n\n';
    const finished = 'id: 2\nevent: finished\ndata: {"status":"done"}\n\n';
    await route.fulfill({ contentType: 'text/event-stream', body: last + finished });
  });
  await page.goto('/chats/1');
  await expect(pointList(page)).toBeVisible();
  await expect(page.getByText('Shelf 40.')).toBeAttached();
  await page.evaluate(() => document.fonts.ready);
  return {
    server,
    end() {
      server.isEnded = true;
      endReply();
    },
  };
}

/** Scrolls until this part stands so far under the top of the view, by its top or its bottom. */
async function scrollTo(part: Locator, edge: 'top' | 'bottom', pixels: number) {
  await part.evaluate(
    (element, [side, under]) => {
      const list = element.closest('.message-list') as HTMLElement;
      const place = element.getBoundingClientRect()[side] - list.getBoundingClientRect().top;
      list.scrollBy(0, place - under);
    },
    [edge, pixels] as const,
  );
  await part.page().waitForTimeout(300);
}

/** How far this part moves on screen at most, in any frame, from now until a second after `act`. */
async function movesWhile(part: Locator, act: () => void | Promise<void>) {
  const page = part.page();
  await part.evaluate((element) => {
    const start = element.getBoundingClientRect().top;
    let most = 0;
    const look = () => {
      const top = element.isConnected ? element.getBoundingClientRect().top : Infinity;
      most = Math.max(most, Math.abs(top - start));
      Reflect.set(window, 'mostMoved', most);
      requestAnimationFrame(look);
    };
    look();
  });
  await act();
  await page.waitForTimeout(1000);
  return page.evaluate(() => Number(Reflect.get(window, 'mostMoved')));
}

function isListLast(page: Page) {
  return page
    .locator('.message-list-contents')
    .evaluate((contents) => contents.lastElementChild?.matches('.point-list'));
}

for (const pixels of [12, 120, 300]) {
  test(`a long reply read from its start stands still under ${pixels} px of the list`, async ({
    page,
  }) => {
    const { server, end } = await openLongReply(page);
    const start = page.getByText('Shelf 1.');
    await scrollTo(pointList(page), 'bottom', pixels);
    // Two points get longer, one of them in sight.
    const longer = { id: 'new', text: 'Sells radios in spring. '.repeat(9), replaces: [] };
    server.points = [{ ...longer, id: 'first' }, ...POINTS.slice(1, 8), longer];
    const ends = async () => {
      end();
      await expect(pointList(page).getByRole('button', { name: /Sells radios/ })).toHaveCount(2);
    };
    expect(await movesWhile(start, ends)).toBeLessThanOrEqual(1);
    expect(await isListLast(page)).toBe(false);

    // Out of sight it goes to its place, and what is read stands still again.
    const list = page.locator('.message-list');
    await list.evaluate((element, by) => element.scrollBy(0, by), pixels - 2);
    expect(await isListLast(page)).toBe(false);
    const third = page.getByText('Shelf 3.');
    const goesOn = () => list.evaluate((element) => element.scrollBy(0, 40));
    expect(await movesWhile(third, goesOn)).toBeCloseTo(40, 0);
    expect(await isListLast(page)).toBe(true);
  });
}

test('points that are read stand still as a long reply ends, and a press counts at once', async ({
  page,
}) => {
  test.setTimeout(90_000);
  for (let round = 0; round < 10; round += 1) {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    const { end } = await openLongReply(page);
    const point = page.getByRole('listitem').filter({ hasText: 'Works from home on Mondays' });
    await scrollTo(point, 'top', 0);
    // Pressed in the page once both reads are answered, sooner than a test could press.
    const press = page.evaluate(async () => {
      const status = document.querySelector('.frame > [role="status"]');
      while (!status?.textContent?.includes('9 points')) {
        await new Promise(requestAnimationFrame);
      }
      const button = document.querySelectorAll<HTMLElement>('.point-list li button')[3];
      const pressedBefore = button?.ariaPressed;
      button?.click();
      await new Promise(requestAnimationFrame);
      return [pressedBefore, button?.ariaPressed];
    });
    expect(await movesWhile(point, end)).toBeLessThanOrEqual(1);
    const [before, after] = await press;
    expect(after).not.toBe(before);
    expect(await isListLast(page)).toBe(false);
  }

  // The button of the list can stand in the place of "Go to latest" here, which then hides.
  await scrollTo(saveButton(page), 'top', 100);
  await page.getByRole('button', { name: 'Go to latest' }).click();
  await expect.poll(() => isListLast(page)).toBe(true);
  await expect(heading(page)).toBeInViewport();
  await page.reload();
  await expect(pointList(page)).toBeVisible();
  expect(await isListLast(page)).toBe(true);
});

test('the list is reached and used by keyboard alone', async ({ page, request }) => {
  await openMeeting(page, await meetingChat(request), POINTS.slice(0, 2));
  await page.getByRole('group', { name: 'Messages' }).focus();
  await page.keyboard.press('Tab');
  await expect(heading(page)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Kept: Call me Robin' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Keep: Call me Robin' })).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByRole('button', { name: 'Kept: Call me Robin' })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Save 2 points' })).toBeFocused();
  // Its place at the end of the chat hides that button, which else is next.
  await expect(page.getByRole('button', { name: 'Go to latest' })).toBeHidden();
  await page.keyboard.press('Tab');
  await expect(messageField(page)).toBeFocused();
});

type SaveAnswer = { status?: number; json: object };

/** A meeting for which the test answers alone, also to each save. What is changed in it is read next. */
async function openMeetingToSave(page: Page, points: typeof POINTS) {
  const createdAt = '2026-01-05T09:30:00.000Z';
  const none = { error: null, lastEventNumber: null, sendId: null, files: [], toolCalls: [] };
  const message = (id: string, role: 'user' | 'assistant', text: string) => {
    const status = role === 'user' ? null : 'done';
    return { ...none, commands: [], createdAt, model: null, id, role, status, text };
  };
  const server = {
    list: { id: '1', points } as { id: string; points: typeof POINTS } | null,
    messages: [
      message('1', 'assistant', 'What should I call you?'),
      message('2', 'user', 'Robin'),
      message('3', 'assistant', 'This is what I understood.'),
    ],
    message,
    memorySaves: [] as object[],
    kept: [] as string[][],
    answerSave: (_kept: string[]): SaveAnswer => ({ json: {} }),
  };
  await page.route('**/api/chats', (route) => route.fulfill({ json: { chats: [] } }));
  await page.route('**/api/chats/1', (route) =>
    route.fulfill({ json: { messages: server.messages } }),
  );
  await page.route('**/api/chats/1/memory-saves', (route) =>
    route.fulfill({ json: { memorySaves: server.memorySaves } }),
  );
  await page.route('**/api/chats/1/meeting', (route) =>
    route.fulfill({ json: { meeting: { isFinished: false, list: server.list } } }),
  );
  await page.route('**/api/chats/1/meeting/lists/*/save', (route) => {
    const { kept } = route.request().postDataJSON();
    server.kept.push(kept);
    return route.fulfill(server.answerSave(kept));
  });
  await page.goto('/chats/1');
  await expect(pointList(page)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return server;
}

test('a press saves the kept points once, and nothing above the list moves', async ({ page }) => {
  // The whole chat fits, or its end would come nearer with the list gone.
  const { width = 390 } = page.viewportSize() ?? {};
  await page.setViewportSize({ width, height: 1000 });
  await page.clock.install();
  const server = await openMeetingToSave(page, POINTS.slice(0, 2));
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await page.clock.runFor(500);
  await page.getByRole('button', { name: 'Kept: Call me Robin' }).click();
  server.answerSave = () => {
    const memory = { id: '31', replyId: '3', toolCallId: null, memoryId: '51', text: 'Repairs' };
    const pin = { isPinned: false, isPinSuggested: false, tookOverPin: false };
    const state = { state: 'current', replacedByText: null, canUndo: true, isRepeat: false };
    server.memorySaves = [{ ...memory, ...pin, ...state, leftOut: [], replaced: [] }];
    server.list = null;
    return { json: { savedCount: 1, isRepeat: false } };
  };
  const above = page.getByText('This is what I understood.');
  const { y } = await boxOf(above);
  await saveButton(page).dblclick();
  await expect(page.locator('.point-list-saved')).toHaveText('1 point saved. Memories');
  await expect(page.locator('.point-list-saved')).toBeFocused();
  await expect(page.getByRole('button', { name: 'Undo Repairs' })).toBeVisible();
  await expect(pointList(page)).toHaveCount(0);
  await page.clock.runFor(1000);
  expect((await boxOf(above)).y).toBeCloseTo(y, 0);
  expect(server.kept).toEqual([['point-1']]);
});

test('what keeps a list from being saved is brought into sight and stays there', async ({
  page,
}) => {
  const server = await openMeetingToSave(page, POINTS);
  const list = page.locator('.message-list');
  const goToEnd = async () => {
    await list.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await bringSaveButtonIntoView(page);
  };
  await goToEnd();
  const first = pointList(page).getByRole('listitem').first();
  await expect(first).not.toBeInViewport();
  server.answerSave = () => {
    return { status: 422, json: { error: 'Not saved: this is a secret.', pointId: 'point-0' } };
  };
  await saveButton(page).click();
  await expect(first.getByRole('alert')).toBeInViewport({ ratio: 1 });
  await expect(first.getByRole('button')).toBeFocused();
  await page.waitForTimeout(500);
  await first.getByRole('button').click();
  await expect(first.getByRole('alert')).toHaveCount(0);

  // A reply on another device has brought another list, which is higher than this one.
  await goToEnd();
  const sentence = 'Not saved: a newer list has come. Read it, then save.';
  server.answerSave = () => {
    const more = { ...POINTS[1], id: 'point-9', text: 'Sells radios in spring. '.repeat(9) };
    server.list = { id: '2', points: [...POINTS, more] as typeof POINTS };
    const { message } = server;
    const long = PARAGRAPHS.slice(0, 20).join('\n\n');
    server.messages.push(message('4', 'user', 'And radios?'), message('5', 'assistant', long));
    return { status: 409, json: { error: sentence } };
  };
  await saveButton(page).click();
  const reason = pointList(page).getByText(sentence);
  await expect(reason).toBeVisible();
  const { y } = await boxOf(reason);
  await expect(page.getByText('Shelf 20.')).toBeAttached();
  await expect(saveButton(page)).toHaveText('Save 9 points');
  await page.waitForTimeout(500);
  expect(Math.abs((await boxOf(reason)).y - y)).toBeLessThanOrEqual(1);
  await expect(reason).toBeInViewport({ ratio: 1 });
});

test('Go to latest and the button of the list never lie over one another', async ({ page }) => {
  const server = await openMeetingToSave(page, POINTS);
  // Messages from another device then stand under the list.
  server.answerSave = () => {
    const long = PARAGRAPHS.slice(0, 20).join('\n\n');
    server.messages.push(server.message('4', 'assistant', long));
    return {
      status: 409,
      json: { error: 'Not saved: a newer list has come. Read it, then save.' },
    };
  };
  await bringSaveButtonIntoView(page);
  await saveButton(page).click();
  await expect(page.getByText('Shelf 20.')).toBeAttached();
  const latest = page.locator('.message-list-latest');
  const list = page.locator('.message-list');
  const bottomAt = async (below: number) => {
    const { bottom } = await boxOf(list);
    const button = await boxOf(saveButton(page));
    const by = button.bottom + below - bottom;
    await list.evaluate((element, pixels) => element.scrollBy(0, pixels), by);
    // Longer than its fade.
    await page.waitForTimeout(500);
    expect((await boxOf(saveButton(page))).bottom).toBeCloseTo(bottom - below, 0);
  };
  await bottomAt(200);
  await expect(latest).toBeVisible();
  await latest.focus();
  for (const below of [0, 20, 40, 100]) {
    await bottomAt(below);
    const one = await boxOf(latest);
    const other = await boxOf(saveButton(page));
    const isOver =
      one.x < other.right && other.x < one.right && one.y < other.bottom && other.y < one.bottom;
    await expect(latest).toBeVisible({ visible: !isOver });
    if (below === 20) expect(isOver).toBe(test.info().project.name === 'phone');
  }
  await expect(latest).toBeVisible();
  const focused = test.info().project.name === 'phone' ? list : latest;
  await expect(focused).toBeFocused();
});

test('with very large text the switch of a refused point is in sight with its focus', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'phone', 'The test sets the width itself');
  await page.setViewportSize({ width: 320, height: 740 });
  const server = await openMeetingToSave(page, POINTS);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  server.answerSave = () => {
    const error =
      'Not saved: you deleted or corrected a memory from the message behind this point. Leave it out, or say it again below.';
    return { status: 422, json: { error, pointId: 'point-0' } };
  };
  await bringSaveButtonIntoView(page);
  await saveButton(page).press('Enter');
  const point = pointList(page).getByRole('listitem').first();
  await expect(point.getByRole('alert')).toBeAttached();
  await expect(point.getByRole('button')).toBeFocused();
  await expect(point.getByRole('button')).toBeInViewport({ ratio: 1 });
});

test('Memories starts where the text does on a line of its own', async ({ page }) => {
  test.skip(test.info().project.name !== 'phone', 'The line is wide enough elsewhere');
  const server = await openMeetingToSave(page, POINTS);
  server.answerSave = () => {
    server.list = null;
    return { json: { savedCount: 7, isRepeat: true } };
  };
  await bringSaveButtonIntoView(page);
  await saveButton(page).click();
  const line = page.locator('.point-list-saved');
  await expect(line).toHaveText('This list was saved before, with 7 points. Memories');
  const [words, link] = await line.evaluate((element) =>
    [element.firstChild, element.querySelector('a')?.firstChild].map((text) => {
      const range = document.createRange();
      if (text) range.selectNodeContents(text);
      const { left, top, bottom } = range.getBoundingClientRect();
      return { left, top, bottom };
    }),
  );
  if (!words || !link) throw new Error('A part of the line is missing');
  expect(link.top).toBeGreaterThanOrEqual(words.bottom);
  expect(link.left).toBeCloseTo(words.left, 0);
});

/** Until a glide has ended: the button takes no press for 400 ms after the list has moved. */
async function untilListStands(page: Page) {
  await page.locator('.message-list').evaluate(async (list) => {
    let last = -1;
    let sameFrames = 0;
    while (sameFrames < 10) {
      sameFrames = list.scrollTop === last ? sameFrames + 1 : 0;
      last = list.scrollTop;
      await new Promise(requestAnimationFrame);
    }
  });
}

test('a long list that is saved leaves its line at the end of the chat, with no room under it', async ({
  page,
}) => {
  const server = await openMeetingToSave(page, POINTS);
  server.answerSave = () => {
    server.list = null;
    return { json: { savedCount: 9, isRepeat: false } };
  };
  await page.getByRole('button', { name: 'Go to latest' }).click();
  await expect(saveButton(page)).toBeInViewport({ ratio: 1 });
  await untilListStands(page);
  await page.waitForTimeout(500);
  await saveButton(page).click();
  const line = page.locator('.point-list-saved');
  await expect(line).toBeInViewport({ ratio: 1 });
  await expect(page.getByText('This is what I understood.')).toBeInViewport({ ratio: 1 });
  const kept = await page
    .locator('.message-list-contents')
    .evaluate((contents) => (contents as HTMLElement).style.minHeight);
  expect(kept).toBe('');
});
