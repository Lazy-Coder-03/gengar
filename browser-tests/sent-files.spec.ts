import { randomUUID } from 'node:crypto';
import { type APIRequestContext, expect, type Locator, type Page } from '@playwright/test';
import { placeOf, test, WHOLE_REPLY } from './page-test.ts';

const HEADERS = { origin: 'http://localhost' };
const NOTES = 'Two leeks, one onion.';

type NamedFile = { name: string; bytes: Buffer };

/** A picture made up in the browser: a blue field with a yellow corner at the lower right. */
async function drawPng(page: Page, width: number, height: number): Promise<Buffer> {
  const bytes = await page.evaluate(
    async ([width, height]) => {
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('This browser does not draw');
      context.fillStyle = 'rgb(70 110 160)';
      context.fillRect(0, 0, width, height);
      context.fillStyle = 'rgb(230 190 60)';
      context.fillRect(width / 2, height / 2, width / 2, height / 2);
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      return [...new Uint8Array(await blob.arrayBuffer())];
    },
    [width, height] as const,
  );
  return Buffer.from(bytes);
}

/** Sends one message through the server's own routes, and waits for the end of its reply. */
async function sendFiles(request: APIRequestContext, text: string, named: NamedFile[]) {
  const files: { id: string; name: string }[] = [];
  for (const { name, bytes } of named) {
    const headers = { ...HEADERS, 'content-type': 'application/octet-stream' };
    const uploaded = await request.post('/api/files', { headers, data: bytes });
    expect(uploaded.status()).toBe(201);
    files.push({ id: (await uploaded.json()).id, name });
  }
  const created = await request.post('/api/chats', { headers: HEADERS });
  const { id: chatId } = await created.json();
  const data = { text, sendId: randomUUID(), files };
  const sent = await request.post(`/api/chats/${chatId}/messages`, { headers: HEADERS, data });
  expect(sent.status()).toBe(202);
  await expect
    .poll(
      async () => {
        const read = await request.get(`/api/chats/${chatId}`);
        return (await read.json()).messages.at(-1).status;
      },
      { timeout: 15_000 },
    )
    .toBe('done');
  return { chatId, files };
}

function sentMessage(page: Page) {
  return page.locator('article[data-role="user"]');
}

async function expectDrawn(picture: Locator) {
  await expect
    .poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
  await expect(picture).toHaveCSS('opacity', '1');
}

/** Where every part of the chat stands. */
function placesInChat(page: Page) {
  return page.locator('article, article *').evaluateAll((parts) =>
    parts
      // The picture itself has a size only once it is there.
      .filter((part) => part.tagName !== 'IMG')
      .map((part) => {
        const { left, top, width, height } = part.getBoundingClientRect();
        return [part.className, left, top, width, height];
      }),
  );
}

/** What of a message is drawn beyond its edges. */
function partsOutside(message: Locator) {
  return message.evaluate((element) => {
    const edge = element.getBoundingClientRect();
    return Array.from(element.querySelectorAll(':not(.visually-hidden)'))
      .filter((part) => {
        const { left, right } = part.getBoundingClientRect();
        return left < edge.left || right > edge.right;
      })
      .map((part) => part.className);
  });
}

test('a sent message shows its files after a load and after a reload', async ({
  page,
  request,
}) => {
  await page.goto('/');
  const { chatId } = await sendFiles(request, 'What do I need for this?', [
    { name: 'garden.png', bytes: await drawPng(page, 800, 600) },
    { name: 'leeks.txt', bytes: Buffer.from(NOTES) },
  ]);
  await page.goto(`/chats/${chatId}`);
  for (const visit of ['load', 'reload']) {
    if (visit === 'reload') await page.reload();
    const message = sentMessage(page);
    await expectDrawn(message.getByRole('img', { name: 'Picture garden.png' }));
    await expect(message.getByRole('link')).toHaveAccessibleName('Save leeks.txt, Text, 21 bytes');
    await expect(message.getByText('What do I need for this?')).toBeVisible();
    // 240 by 180, and the picture has the same shape.
    const room = await message.locator('.sent-files-room').boundingBox();
    expect(room?.width).toBeCloseTo(240, 0);
    expect(room?.height).toBeCloseTo(180, 0);
    expect(await message.getByRole('img').boundingBox()).toEqual(room);
  }
});

test('nothing in the chat moves when a picture arrives', async ({ page, request }) => {
  await page.goto('/');
  const { chatId } = await sendFiles(request, 'Is this one ripe?', [
    { name: 'tall.png', bytes: await drawPng(page, 300, 900) },
  ]);
  let letThrough = () => {};
  const isLetThrough = new Promise<void>((resolve) => {
    letThrough = resolve;
  });
  await page.route('**/api/files/*', async (route) => {
    await isLetThrough;
    await route.continue();
  });
  await page.goto(`/chats/${chatId}`);
  await expect(page.getByText(WHOLE_REPLY)).toBeVisible();
  const room = page.locator('.sent-files-room');
  await expect(room).toHaveCSS('background-color', 'rgb(42, 31, 61)');
  const before = await placesInChat(page);

  letThrough();
  const picture = page.getByRole('img', { name: 'Picture tall.png' });
  await expectDrawn(picture);
  await expect(room).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  expect(await placesInChat(page)).toEqual(before);

  // Whole, at the upper left of its room.
  const roomPlace = await room.boundingBox();
  const picturePlace = await picture.boundingBox();
  expect(picturePlace).toMatchObject({ x: roomPlace?.x, y: roomPlace?.y });
  expect(picturePlace?.height).toBeCloseTo(180, 0);
  expect(picturePlace?.width).toBeCloseTo(60, 0);
});

test('a picture that did not load keeps its room', async ({ page, request }) => {
  await page.goto('/');
  const { chatId } = await sendFiles(request, '', [
    { name: 'garden.png', bytes: await drawPng(page, 40, 30) },
  ]);
  await page.route('**/api/files/*', (route) => route.abort());
  await page.goto(`/chats/${chatId}`);
  await expect(page.getByText('Did not load')).toBeVisible();
  const room = await page.locator('.sent-files-room').boundingBox();
  expect(room?.width).toBeCloseTo(240, 0);
  expect(room?.height).toBeCloseTo(180, 0);
});

test('at 320 px with 200% text all of Did not load shows in a small room', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/');
  const { chatId } = await sendFiles(request, '', [
    { name: 'one.png', bytes: await drawPng(page, 40, 30) },
    { name: 'two.png', bytes: await drawPng(page, 30, 40) },
  ]);
  await page.route('**/api/files/*', (route) => route.abort());
  await page.goto(`/chats/${chatId}`);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  const label = page.getByText('Did not load').first();
  await expect(label).toBeVisible();
  await expect(label).toHaveCSS('overflow', 'visible');
  // The lines, since `scrollHeight` also counts the empty room a font has under its letters.
  const { linesHeight, roomHeight } = await label.evaluate((element) => {
    const words = document.createRange();
    words.selectNodeContents(element);
    const lineTops = new Set(Array.from(words.getClientRects(), ({ top }) => top));
    const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
    return {
      linesHeight: lineTops.size * lineHeight,
      roomHeight: element.getBoundingClientRect().height,
    };
  });
  expect(linesHeight).toBeGreaterThan(0);
  expect(linesHeight).toBeLessThanOrEqual(roomHeight);
});

for (const textSize of ['100%', '200%']) {
  test(`at 320 px with ${textSize} text no file is wider than its message`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('/');
    const { chatId } = await sendFiles(request, 'Compare them', [
      { name: 'one.png', bytes: await drawPng(page, 800, 600) },
      { name: 'two.png', bytes: await drawPng(page, 600, 800) },
      { name: 'three.png', bytes: await drawPng(page, 50, 50) },
      { name: `${'long name '.repeat(20)}prices.txt`, bytes: Buffer.from(NOTES) },
    ]);
    await page.goto(`/chats/${chatId}`);
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    const message = sentMessage(page);
    for (const picture of await message.getByRole('img').all()) {
      await picture.scrollIntoViewIfNeeded();
      await expectDrawn(picture);
    }
    expect(await partsOutside(message)).toEqual([]);

    const rooms = await message.locator('.sent-files-room').all();
    const [first, second, third] = await Promise.all(rooms.map((room) => placeOf(room)));
    if (!first || !second || !third) throw new Error('A picture has no room');
    // Two columns, 8 apart.
    expect(second.left - first.right).toBeCloseTo(8, 0);
    expect(second.bottom).toBeCloseTo(first.bottom, 0);
    expect(third.left).toBeCloseTo(first.left, 0);
    // The end of a long name shows.
    const end = await placeOf(message.locator('.sent-files-name-end'));
    const words = await placeOf(message.locator('.sent-files-words'));
    expect(end.right).toBeLessThanOrEqual(words.right + 0.5);
  });
}

test('the ending of a name of very wide letters stays in sight', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/');
  const { chatId } = await sendFiles(request, '', [
    { name: `${'W'.repeat(9)}.txt`, bytes: Buffer.from(NOTES) },
    { name: 'a.txt', bytes: Buffer.from(NOTES) },
  ]);
  await page.goto(`/chats/${chatId}`);
  const names = page.locator('.sent-files-name');
  const ends = page.locator('.sent-files-name-end');
  // Wide whatever font the system has.
  await ends.first().evaluate((element) => {
    (element as HTMLElement).style.letterSpacing = '3rem';
  });
  const wide = await placeOf(ends.first());
  const wideRow = await placeOf(names.first());
  // Else the letters are no wider than the row, and this shows nothing.
  expect(wide.left).toBeLessThan(wideRow.left);
  expect(wide.right).toBeCloseTo(wideRow.right, 0);
  // A short name still begins at the left.
  expect((await placeOf(ends.last())).left).toBeCloseTo((await placeOf(names.last())).left, 0);
});

function openButton(page: Page, name: string) {
  return page.getByRole('button', { name: `Open picture ${name}` });
}

/** The view shows the picture whole, in its own shape, inside the page and no larger than it is. */
async function expectShownWhole(page: Page, name: string, width: number, height: number) {
  const view = page.getByRole('dialog', { name: `Picture ${name}` });
  const picture = view.getByRole('img');
  await expectDrawn(picture);
  const screen = page.viewportSize();
  if (!screen) throw new Error('The page has no size');
  expect(await view.boundingBox()).toEqual({ x: 0, y: 0, ...screen });

  const place = await placeOf(picture);
  const box = await picture.boundingBox();
  const area = await view.locator('.picture-view-area').boundingBox();
  if (!box || !area) throw new Error('The view has no picture');
  expect(box.width).toBeLessThanOrEqual(width + 0.5);
  expect(box.height).toBeLessThanOrEqual(height + 0.5);
  expect(box.width / box.height).toBeCloseTo(width / height, 1);
  expect(place.left).toBeGreaterThanOrEqual(16);
  expect(place.right).toBeLessThanOrEqual(screen.width - 16 + 0.5);
  expect(box.y).toBeGreaterThanOrEqual(16);
  expect(place.bottom).toBeLessThanOrEqual(area.y + area.height - 16 + 0.5);
  // As large as that room allows.
  const room = { width: area.width - 32, height: area.height - 32 };
  const largest = Math.min(1, room.width / width, room.height / height);
  expect(box.width).toBeCloseTo(width * largest, 0);

  // Save and Close stay on the page, under the picture.
  for (const control of [view.getByRole('link'), view.getByRole('button', { name: 'Close' })]) {
    await expect(control).toBeInViewport({ ratio: 1 });
    const controlBox = await control.boundingBox();
    expect(controlBox?.height).toBeGreaterThanOrEqual(44);
    expect(controlBox?.y).toBeGreaterThanOrEqual(area.y + area.height);
  }
}

// 200 letters and an ending.
const LONG_NAME = `${'the fence behind the shed '.repeat(8).slice(0, 196)}.png`;
const SHAPES = [
  { name: 'wide.png', width: 2400, height: 300 },
  { name: 'tall.png', width: 300, height: 2400 },
  { name: 'tiny.png', width: 24, height: 16 },
  { name: LONG_NAME, width: 1200, height: 900 },
];

for (const { viewport, textSize } of [
  { viewport: { width: 390, height: 844 }, textSize: '100%' },
  { viewport: { width: 1440, height: 900 }, textSize: '100%' },
  { viewport: { width: 320, height: 640 }, textSize: '200%' },
]) {
  test(`at ${viewport.width} px with ${textSize} text a picture opens whole and closes`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    const named: NamedFile[] = [];
    for (const { name, width, height } of SHAPES) {
      named.push({ name, bytes: await drawPng(page, width, height) });
    }
    const { chatId } = await sendFiles(request, 'Look at these', named);
    await page.goto(`/chats/${chatId}`);
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    let downloads = 0;
    page.on('download', () => {
      downloads += 1;
    });

    const list = page.locator('.message-list');
    for (const { name, width, height } of SHAPES) {
      const button = openButton(page, name);
      await button.scrollIntoViewIfNeeded();
      await expectDrawn(button.getByRole('img'));
      const scrolled = await list.evaluate((element) => element.scrollTop);
      await button.click();
      await expectShownWhole(page, name, width, height);
      const view = page.getByRole('dialog');
      await expect(view.getByRole('button', { name: 'Close' })).toBeFocused();
      // One line, with the end of the name in sight.
      const line = view.locator('.picture-view-name');
      const lines = await line.evaluate((element) => {
        const { height } = element.getBoundingClientRect();
        return height / Number.parseFloat(getComputedStyle(element).lineHeight);
      });
      expect(lines).toBeCloseTo(1, 1);
      const end = view.locator('.picture-view-name-end');
      await expect(end).toHaveText(name.slice(-8));
      await expect(end).toBeInViewport({ ratio: 1 });
      expect((await placeOf(end)).right).toBeLessThanOrEqual((await placeOf(line)).right + 0.5);

      // For a moment after it opened no press counts.
      await page.waitForTimeout(500);
      if (name === 'wide.png') await page.keyboard.press('Escape');
      else await view.getByRole('button', { name: 'Close' }).click();
      await expect(view).toBeHidden();
      await expect(button).toBeFocused();
      expect(await list.evaluate((element) => element.scrollTop)).toBe(scrolled);
      await page.waitForTimeout(500);
    }
    expect(downloads).toBe(0);
  });
}

test('a picture that is partly in sight keeps its place when its view closes', async ({
  page,
  request,
}) => {
  await page.goto('/');
  const { chatId } = await sendFiles(request, 'A long list\n'.repeat(60), [
    { name: 'garden.png', bytes: await drawPng(page, 800, 600) },
  ]);
  await page.goto(`/chats/${chatId}`);
  const list = page.locator('.message-list');
  const button = openButton(page, 'garden.png');
  await button.evaluate((element) => element.scrollIntoView());
  // Only the lower half of the picture stays in sight.
  await list.evaluate((element) => element.scrollBy(0, 90));
  const scrolled = await list.evaluate((element) => element.scrollTop);
  const box = await button.boundingBox();
  if (!box) throw new Error('No picture');
  await page.mouse.click(box.x + 20, box.y + box.height - 20);
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(button).toBeFocused();
  expect(await list.evaluate((element) => element.scrollTop)).toBe(scrolled);
});

test('in the view a picture loads, fails, is tried again and is saved by its link alone', async ({
  page,
  request,
}) => {
  await page.goto('/');
  const { chatId, files } = await sendFiles(request, '', [
    { name: 'garden.png', bytes: await drawPng(page, 800, 600) },
  ]);
  let letThrough = () => {};
  const isLetThrough = new Promise<void>((resolve) => {
    letThrough = resolve;
  });
  let isFailing = true;
  await page.route('**/api/files/*', async (route) => {
    if (isFailing) return route.abort();
    await isLetThrough;
    await route.continue();
  });
  await page.goto(`/chats/${chatId}`);
  await openButton(page, 'garden.png, did not load').click();
  const view = page.getByRole('dialog', { name: 'Picture garden.png' });
  await expect(view.getByRole('alert')).toHaveText('This picture did not load.');
  await page.waitForTimeout(500);

  isFailing = false;
  await view.getByRole('button', { name: 'Try again' }).click();
  await expect(view.getByText('Loading')).toBeVisible();
  letThrough();
  await expectDrawn(view.getByRole('img'));
  await expect(view.getByText('Loading')).toBeHidden();

  const arriving = page.waitForEvent('download');
  await view.getByRole('link', { name: 'Save' }).click();
  const download = await arriving;
  expect(download.suggestedFilename()).toBe('garden.png');
  expect(new URL(download.url()).pathname).toBe(`/api/files/${files[0]?.id}`);

  // Seen in the view, so the message asks for it again.
  await view.getByRole('button', { name: 'Close' }).click();
  await expectDrawn(openButton(page, 'garden.png').getByRole('img'));
});

test('Back with the view open closes it and leaves the focus on the messages', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  const before = await sendFiles(request, 'The chat before', []);
  const { chatId } = await sendFiles(request, '', [
    { name: 'garden.png', bytes: await drawPng(page, 800, 600) },
  ]);
  await page.goto(`/chats/${before.chatId}`);
  await page.locator(`.frame-column a[href="/chats/${chatId}"]`).click();
  await openButton(page, 'garden.png').click();
  await expect(page.getByRole('dialog')).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(`/chats/${before.chatId}`);
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.locator('.message-list')).toBeFocused();
});

test('a press on a file saves it under its name, and its ring is whole', async ({
  page,
  request,
}) => {
  await page.goto('/');
  const { chatId, files } = await sendFiles(request, 'Read this', [
    { name: 'leeks and onions.txt', bytes: Buffer.from(NOTES) },
  ]);
  await page.goto(`/chats/${chatId}`);
  const link = page.getByRole('link', { name: 'Save leeks and onions.txt, Text, 21 bytes' });
  const arriving = page.waitForEvent('download');
  await link.click();
  const download = await arriving;
  expect(download.suggestedFilename()).toBe('leeks and onions.txt');
  expect(new URL(download.url()).pathname).toBe(`/api/files/${files[0]?.id}`);
  await expect(page).toHaveURL(`/chats/${chatId}`);

  // The keyboard brings the ring, 2 px wide and 2 px inside the edge that cuts it.
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(link).toBeFocused();
  await expect(link).toHaveCSS('outline-style', 'solid');
  await expect(link).toHaveCSS('outline-offset', '0px');
  const linkPlace = await placeOf(link);
  const edge = await placeOf(sentMessage(page));
  expect(edge.right - linkPlace.right).toBeGreaterThanOrEqual(4);
  expect(linkPlace.left - edge.left).toBeGreaterThanOrEqual(4);
});
