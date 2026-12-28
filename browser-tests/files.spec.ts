import { mkdir, writeFile } from 'node:fs/promises';
import { type AddressInfo, connect, createServer } from 'node:net';
import { Transform } from 'node:stream';
import { crc32 } from 'node:zlib';
import { type APIRequestContext, expect, type Locator, type Page } from '@playwright/test';
import {
  nextDrawnFrame,
  test as pageTest,
  placeOf,
  REPLY_TIMEOUT,
  WHOLE_REPLY,
} from './page-test.ts';

const LARGEST_FILE_BYTES = 7 * 1024 * 1024;
const ONLY_THESE =
  'Only pictures (JPEG, PNG, GIF, WebP), PDF files and plain text in UTF-8 can be sent.';
// Stands in the invented camera data, beside the figures of the place.
const PLACE = 'INVENTED-PLACE-52N-13E';
const NOTES = Buffer.from('Two leeks, one onion.');

type NamedFile = { name: string; mimeType: string; buffer: Buffer };

// Between the browser and the server, to see each byte that leaves the browser.
type Wire = {
  address: string;
  holds(bytes: Buffer): boolean;
  expectNoCameraData(): void;
  comesFromAnotherSite(): void; // each request from now on, as far as the server can tell
};

const test = pageTest.extend<{ wire: Wire }>({
  async wire({ baseURL }, use) {
    const server = new URL(baseURL ?? '');
    const connections: Buffer[][] = [];
    let isFromAnotherSite = false;
    const between = createServer((browser) => {
      const sent: Buffer[] = [];
      connections.push(sent);
      browser.on('data', (bytes) => sent.push(bytes));
      const onward = connect(Number(server.port), server.hostname);
      const head = new Transform({
        transform(bytes: Buffer, _encoding, done) {
          const text = isFromAnotherSite ? bytes.toString('latin1') : '';
          const foreign = text.replace(/^Origin: .*$/m, 'Origin: http://192.0.2.1');
          done(null, isFromAnotherSite ? Buffer.from(foreign, 'latin1') : bytes);
        },
      });
      browser.pipe(head).pipe(onward);
      onward.pipe(browser);
      browser.on('error', () => onward.destroy());
      onward.on('error', () => browser.destroy());
    });
    await new Promise<void>((resolve) => between.listen(0, '127.0.0.1', resolve));
    const { port } = between.address() as AddressInfo;
    await use({
      address: `http://127.0.0.1:${port}`,
      holds: (bytes) => connections.some((sent) => Buffer.concat(sent).includes(bytes)),
      expectNoCameraData() {
        for (const sent of connections) expectNoCameraData(Buffer.concat(sent));
      },
      comesFromAnotherSite() {
        isFromAnotherSite = true;
      },
    });
    between.close();
  },
});

// Files made up in the test

/** Red at the upper left, else blue, so that a turned picture can be told. */
async function drawPicture(page: Page, type: string, width: number, height: number) {
  const bytes = await page.evaluate(
    async ([type, width, height]) => {
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('This browser does not draw');
      context.fillStyle = 'rgb(40 60 200)';
      context.fillRect(0, 0, width, height);
      context.fillStyle = 'rgb(220 40 40)';
      context.fillRect(0, 0, width / 2, height / 2);
      const blob = await canvas.convertToBlob({ type });
      const reader = new FileReader();
      const read = new Promise((resolve) => reader.addEventListener('load', resolve));
      reader.readAsDataURL(blob);
      await read;
      return String(reader.result).split(',')[1] ?? '';
    },
    [type, width, height] as const,
  );
  return Buffer.from(bytes, 'base64');
}

/** Camera data as a phone writes it: how the photo is turned, and where it was taken. */
function cameraData(orientation: number): Buffer {
  const data = Buffer.alloc(200);
  data.write('MM\0*', 0, 'latin1');
  data.writeUInt32BE(8, 4);
  const entry = (at: number, tag: number, type: number, count: number, value: number | string) => {
    data.writeUInt16BE(tag, at);
    data.writeUInt16BE(type, at + 2);
    data.writeUInt32BE(count, at + 4);
    if (typeof value === 'string') data.write(value, at + 8, 'latin1');
    else if (type === 3) data.writeUInt16BE(value, at + 8);
    else data.writeUInt32BE(value, at + 8);
  };
  data.writeUInt16BE(2, 8);
  entry(10, 0x0112, 3, 1, orientation);
  entry(22, 0x8825, 4, 1, 38); // where the GPS fields are
  data.writeUInt16BE(5, 38);
  entry(40, 1, 2, 2, 'N');
  entry(52, 2, 5, 3, 104);
  entry(64, 3, 2, 2, 'E');
  entry(76, 4, 5, 3, 128);
  entry(88, 0x12, 2, PLACE.length + 1, 152);
  const degreesMinutesSeconds = [52, 1, 31, 1, 12, 1, 13, 1, 24, 1, 18, 1];
  for (const [at, number] of degreesMinutesSeconds.entries()) {
    data.writeUInt32BE(number, 104 + at * 4);
  }
  data.write(PLACE, 152, 'latin1');
  return data;
}

function withCameraDataInJpeg(jpeg: Buffer, orientation: number): Buffer {
  const content = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), cameraData(orientation)]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(content.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), head, content, jpeg.subarray(2)]);
}

function withCameraDataInPng(png: Buffer): Buffer {
  const typeAndData = Buffer.concat([Buffer.from('eXIf', 'latin1'), cameraData(1)]);
  const chunk = Buffer.alloc(typeAndData.length + 8);
  chunk.writeUInt32BE(typeAndData.length - 4, 0);
  typeAndData.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(typeAndData), typeAndData.length + 4);
  // The signature takes 8 bytes, and the first chunk 25.
  return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]);
}

function withCameraDataInWebp(webp: Buffer, width: number, height: number): Buffer {
  const webpChunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, 'latin1');
    head.writeUInt32LE(data.length, 4);
    return Buffer.concat([head, data]);
  };
  const about = Buffer.alloc(10);
  about.writeUIntLE(width - 1, 4, 3);
  about.writeUIntLE(height - 1, 7, 3);
  // Some versions of Chrome write that chunk themselves, of 18 bytes with its head.
  const hasAbout = webp.toString('latin1', 12, 16) === 'VP8X';
  if (hasAbout) webp.copy(about, 0, 20, 30);
  about[0] = (about[0] ?? 0) | 0x08; // camera data follows
  const rest = webp.subarray(hasAbout ? 30 : 12);
  const chunks = [webpChunk('VP8X', about), rest, webpChunk('EXIF', cameraData(1))];
  const content = Buffer.concat([Buffer.from('WEBP', 'latin1'), ...chunks]);
  return webpChunk('RIFF', content);
}

/** Two frames of one pixel, and the invented place in a comment. */
function animatedGif(): Buffer {
  const frame = '21f904000a000000 2c00000000010001000002024401 00';
  const comment = `21fe${PLACE.length.toString(16)}${Buffer.from(PLACE).toString('hex')}00`;
  const hex = `474946383961 0100010080 0000 0000ff ff0000 ${comment} ${frame} ${frame} 3b`;
  return Buffer.from(hex.replaceAll(' ', ''), 'hex');
}

function expectNoCameraData(bytes: Buffer) {
  for (const mark of ['Exif\0\0', 'eXIf', 'EXIF', PLACE]) {
    expect(bytes.includes(Buffer.from(mark, 'latin1')), `holds ${JSON.stringify(mark)}`).toBe(
      false,
    );
  }
}

// The page

function files(page: Page) {
  return page.getByRole('button', { name: 'Add files' });
}

function send(page: Page) {
  return page.getByRole('button', { name: 'Send', exact: true });
}

/** It is marked as disabled, and still says why it takes no press. */
function pressWaitingSend(page: Page) {
  return send(page).click({ force: true });
}

function field(page: Page) {
  return page.getByRole('textbox', { name: 'Message' });
}

function rows(page: Page) {
  return page.getByRole('list', { name: 'Files of this message' }).getByRole('listitem');
}

function box(page: Page) {
  return page.locator('.ledge-column');
}

function textFile(name: string): NamedFile {
  return { name, mimeType: 'text/plain', buffer: NOTES };
}

async function choose(page: Page, chosen: NamedFile[], pressFiles = () => files(page).click()) {
  const opening = page.waitForEvent('filechooser');
  await pressFiles();
  const chooser = await opening;
  expect(chooser.isMultiple()).toBe(true);
  await chooser.setFiles(chosen);
}

/** Chooses one file and gives the bytes that the server keeps of it. */
async function uploadOne(page: Page, request: APIRequestContext, file: NamedFile) {
  const answering = page.waitForResponse((answer) => {
    return answer.request().method() === 'POST' && answer.url().endsWith('/api/files');
  });
  await choose(page, [file]);
  const answer = await answering;
  expect(answer.status()).toBe(201);
  const { id, mediaType } = await answer.json();
  const kept = await (await request.get(`/api/files/${id}`)).body();
  await expect(rows(page).last()).toContainText(
    mediaType.startsWith('image/') ? 'Picture' : 'Text',
  );
  return { id, mediaType, kept };
}

/** What the browser makes of a file of the server: its size, and the colours of two corners. */
function pictureOf(page: Page, id: string) {
  return page.evaluate(async (fileId) => {
    const answer = await fetch(`/api/files/${fileId}`);
    const picture = await createImageBitmap(await answer.blob());
    const { width, height } = picture;
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    context?.drawImage(picture, 0, 0);
    const isRedAt = (x: number, y: number) => {
      const [red = 0, , blue = 0] = context?.getImageData(x, y, 1, 1).data ?? [];
      return red > blue;
    };
    return {
      width,
      height,
      isRedAtUpperLeft: isRedAt(9, 9),
      isRedAtUpperRight: isRedAt(width - 9, 9),
    };
  }, id);
}

/** What of the box is drawn beyond its edges. */
function partsOutsideBox(page: Page) {
  return box(page).evaluate((element) => {
    const edge = element.getBoundingClientRect();
    const isRead = (part: Element) => part.closest('.visually-hidden, .chosen-files-name') !== null;
    return Array.from(element.querySelectorAll('*'))
      .filter((part) => {
        const { left, right, width } = part.getBoundingClientRect();
        return !isRead(part) && width > 0 && (left < edge.left || right > edge.right);
      })
      .map((part) => `${part.tagName} ${part.className}`);
  });
}

async function boxHeight(page: Page) {
  return (await box(page).boundingBox())?.height;
}

async function setTextSize(page: Page, size: string) {
  await page.evaluate((fontSize) => {
    document.documentElement.style.fontSize = fontSize;
  }, size);
}

/** Whether all of it is in sight inside the area that files and words share. */
/** Until nothing in the message box moves, and the page has seen the sizes it ended with. */
async function waitForRest(page: Page) {
  await box(page).evaluate(async (element) => {
    const movements = element.getAnimations({ subtree: true });
    await Promise.allSettled(movements.map(({ finished }) => finished));
  });
  await nextDrawnFrame(page);
}

function isInSight(part: Locator) {
  return part.evaluate((element) => {
    const area = element.closest('.ledge-words')?.getBoundingClientRect();
    const { top, bottom } = element.getBoundingClientRect();
    return area !== undefined && top >= area.top - 1 && bottom <= area.bottom + 1;
  });
}

test('the place is gone from a small and a large photo', async ({ page, request, wire }) => {
  await page.goto(wire.address);
  for (const [width, height, orientation] of [
    [400, 300, 1],
    [3200, 2400, 6],
  ] as const) {
    const drawn = await drawPicture(page, 'image/jpeg', width, height);
    const buffer = withCameraDataInJpeg(drawn, orientation);
    expect(buffer.includes(PLACE)).toBe(true);
    const photo = { name: `IMG_${width}.jpg`, mimeType: 'image/jpeg', buffer };
    const { mediaType, kept } = await uploadOne(page, request, photo);
    expect(mediaType).toBe('image/jpeg');
    expectNoCameraData(kept);
    expect(wire.holds(kept)).toBe(true);
    wire.expectNoCameraData();
  }
});

test('a large photo is turned as its camera says', async ({ page, request }) => {
  await page.goto('/');
  const buffer = withCameraDataInJpeg(await drawPicture(page, 'image/jpeg', 3200, 2400), 6);
  const photo = { name: 'IMG_4212.jpg', mimeType: 'image/jpeg', buffer };
  const { id } = await uploadOne(page, request, photo);
  expect(await pictureOf(page, id)).toEqual({
    width: 2250,
    height: 3000,
    // Turned to the right, so its upper left has become its upper right.
    isRedAtUpperLeft: false,
    isRedAtUpperRight: true,
  });
});

test('the place is gone from a PNG and a WebP', async ({ page, request, wire }) => {
  await page.goto(wire.address);
  const png = withCameraDataInPng(await drawPicture(page, 'image/png', 400, 300));
  const webp = withCameraDataInWebp(await drawPicture(page, 'image/webp', 400, 300), 400, 300);
  for (const [name, mimeType, buffer] of [
    ['tree.png', 'image/png', png],
    ['tree.webp', 'image/webp', webp],
  ] as const) {
    expect(buffer.includes(PLACE)).toBe(true);
    const { id, mediaType, kept } = await uploadOne(page, request, {
      name,
      mimeType,
      buffer,
    });
    expect(mediaType).toBe(mimeType);
    expectNoCameraData(kept);
    expect(wire.holds(kept)).toBe(true);
    wire.expectNoCameraData();
    expect(await pictureOf(page, id)).toMatchObject({ width: 400, height: 300 });
  }
});

test('a GIF and a text file go as they are', async ({ page, request, wire }) => {
  await page.goto(wire.address);
  const gif = { name: 'wave.gif', mimeType: 'image/gif', buffer: animatedGif() };
  for (const file of [gif, textFile('leeks.txt')]) {
    const { kept } = await uploadOne(page, request, file);
    expect(kept.equals(file.buffer)).toBe(true);
    expect(wire.holds(file.buffer)).toBe(true);
  }
});

test("an upload refused before its body is read says the server's sentence", async ({
  page,
  wire,
}) => {
  await page.goto(wire.address);
  await field(page).fill('Is this too dear?');
  // The server refuses that by the head of the request alone.
  wire.comesFromAnotherSite();
  const buffer = Buffer.alloc(LARGEST_FILE_BYTES, ' ');
  buffer.write('%PDF-1.4');
  const answering = page.waitForResponse('**/api/files');
  await choose(page, [{ name: 'offer.pdf', mimeType: 'application/pdf', buffer }]);
  expect((await answering).status()).toBe(403);
  await expect(rows(page)).toContainText('Request from another site refused.');
  await expect(rows(page).getByRole('button', { name: /^Try/ })).toHaveCount(0);
  await expect(field(page)).toHaveValue('Is this too dear?');
});

test('too large is refused before the upload', async ({ page }) => {
  await page.goto('/');
  const uploads: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST') uploads.push(request.url());
  });
  const buffer = Buffer.alloc(LARGEST_FILE_BYTES + 1, 'a');
  await choose(page, [{ name: 'long.txt', mimeType: 'text/plain', buffer }]);
  await expect(rows(page)).toContainText('A file may be at most 7 MiB.');
  expect(uploads).toEqual([]);
});

test('a refused file says why', async ({ page }) => {
  await page.goto('/');
  await field(page).fill('What is this?');
  const buffer = Buffer.from([1, 0, 2, 0]);
  await choose(page, [{ name: 'data.bin', mimeType: 'application/octet-stream', buffer }]);
  await expect(rows(page).getByRole('alert')).toHaveText(`data.bin: ${ONLY_THESE}`);
  await pressWaitingSend(page);
  await expect(box(page)).toContainText('Not sent: 1 file did not get there. Its row says why.');
  await expect(field(page)).toHaveValue('What is this?');
  await rows(page).getByRole('button', { name: 'Remove file 1, data.bin' }).click();
  await expect(rows(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue('What is this?');
});

test('Send over a keyboard shows the file that failed', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 430 });
  await page.goto('/');
  const buffer = Buffer.from([1, 0, 2, 0]);
  const refused = { name: 'data.bin', mimeType: 'application/octet-stream', buffer };
  await choose(page, [textFile('1.txt'), refused, ...['3.txt', '4.txt', '5.txt'].map(textFile)]);
  await expect(rows(page).getByText('Text, 21 bytes')).toHaveCount(4);
  await field(page).pressSequentially('What is in them?');
  const failure = rows(page).getByRole('alert');
  expect(await isInSight(failure)).toBe(false);
  await waitForRest(page);
  await pressWaitingSend(page);
  await expect(box(page)).toContainText('Not sent: 1 file did not get there. Its row says why.');
  await waitForRest(page);
  expect(await isInSight(failure)).toBe(true);
  // In sight it stays where it is, here 2 px lower.
  const area = page.locator('.ledge-words');
  const scrolledTo = await area.evaluate((element) => {
    element.scrollTop -= 2;
    return element.scrollTop;
  });
  await pressWaitingSend(page);
  expect(await area.evaluate((element) => element.scrollTop)).toBe(scrolledTo);
  await page.keyboard.type('W');
  await expect(field(page)).toHaveValue('What is in them?W');
  expect(await isInSight(failure)).toBe(false);
});

test('sent files after a reload', async ({ page }) => {
  await page.goto('/');
  const buffer = withCameraDataInJpeg(await drawPicture(page, 'image/jpeg', 400, 300), 1);
  await choose(page, [
    { name: 'garden.jpg', mimeType: 'image/jpeg', buffer },
    textFile('leeks.txt'),
  ]);
  await field(page).fill('What do I need for this?');
  await expect(rows(page).last()).toContainText('Text, 21 bytes');
  await send(page).click();
  const message = page.locator('article[data-role="user"]');
  // The page's own drawing: no request for the picture is needed.
  const picture = message.getByRole('img', { name: 'Picture garden.jpg' });
  await expect(message.locator('canvas')).toHaveCount(1);
  const colours = await message.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
    const context = canvas.getContext('2d');
    const [red = 0, , blue = 0] = context?.getImageData(9, 9, 1, 1).data ?? [];
    return { width: canvas.width, height: canvas.height, isRed: red > blue };
  });
  expect(colours).toEqual({ width: 400, height: 300, isRed: true });
  const drawnPlace = await picture.boundingBox();
  await expect(rows(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/chats\/\d+$/);

  await page.reload();
  await expect(message.locator('img')).toHaveCSS('opacity', '1');
  await expect(message.locator('canvas')).toHaveCount(0);
  const loadedPlace = await picture.boundingBox();
  expect(loadedPlace?.width).toBeCloseTo(drawnPlace?.width ?? 0, 0);
  expect(loadedPlace?.height).toBeCloseTo(drawnPlace?.height ?? 0, 0);
  await expect(message.getByRole('link')).toHaveAccessibleName('Save leeks.txt, Text, 21 bytes');
  await expect(message).toContainText('What do I need for this?');
  await expect(rows(page)).toHaveCount(0);
});

/** The development server's replies never fail, so the page reads the first one of a chat as failed. */
async function failFirstReply(page: Page) {
  await page.route(/\/api\/chats\/\d+$/, async (route) => {
    const response = await route.fetch();
    const chat = await response.json();
    Object.assign(chat.messages[1], { status: 'failed', error: 'The model is busy' });
    await route.fulfill({ response, json: chat });
  });
}

test('a message with a photo goes again after a failed reply', async ({ page, request }) => {
  await page.goto('/');
  const buffer = withCameraDataInJpeg(await drawPicture(page, 'image/jpeg', 400, 300), 1);
  await choose(page, [{ name: 'garden.jpg', mimeType: 'image/jpeg', buffer }]);
  await field(page).fill('What grows here?');
  await expect(rows(page)).toContainText('Picture');
  await send(page).click();
  await expect(page.getByText(WHOLE_REPLY)).toBeVisible(REPLY_TIMEOUT);
  await expect(page.getByRole('button', { name: 'Edit and send again' })).toHaveCount(0);

  await failFirstReply(page);
  await page.reload();
  const sentence = page.getByText('The reply broke off. The model is busy.');
  const editAgain = page.getByRole('button', { name: 'Edit and send again' });
  await expect(editAgain).toBeVisible();
  const top = (await editAgain.boundingBox())?.y ?? 0;
  expect(top - (await placeOf(sentence)).bottom).toBeCloseTo(8, 0);
  // The second tap of a double tap would find the box full.
  await editAgain.dblclick();
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue('What grows here?');
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText('Picture');
  await expect(box(page)).not.toContainText('The message box is not empty.');

  const messages = page.locator('article[data-role="user"]');
  await expect(messages).toHaveCount(1);
  // The caret stands at the end of the words.
  await page.keyboard.type(' Name three.');
  await send(page).click();
  await expect(messages).toHaveCount(2);
  await expect(messages.last()).toContainText('What grows here? Name three.');
  await expect(messages.last().getByRole('img', { name: 'Picture garden.jpg' })).toBeVisible();
  await expect(sentence).toBeVisible();
  await expect(editAgain).toHaveCount(0);
  await expect(page.getByText(WHOLE_REPLY)).toHaveCount(2, REPLY_TIMEOUT);

  await page.reload();
  const pictures = messages.locator('img');
  await expect(pictures).toHaveCount(2);
  const addresses = await pictures.evaluateAll((images: HTMLImageElement[]) =>
    images.map(({ src }) => src),
  );
  expect(new Set(addresses).size).toBe(2);
  const [first, second] = await Promise.all(
    addresses.map(async (address) => (await request.get(address)).body()),
  );
  // It is not drawn again.
  expect(second?.equals(first ?? Buffer.of())).toBe(true);
});

test('files that are there outlast a reload, and one on its way does not', async ({ page }) => {
  await page.goto('/');
  await choose(page, [textFile('leeks.txt')]);
  await expect(rows(page)).toContainText('Text, 21 bytes');
  await page.route('**/api/files', () => {}); // never answered
  await choose(page, [textFile('onions.txt')]);
  await expect(rows(page).last()).toContainText('On its way');
  await page.reload();
  await expect(rows(page).first()).toContainText('Text, 21 bytes');
  await expect(rows(page).last()).toContainText('Did not arrive. Choose it again.');
  await pressWaitingSend(page);
  await expect(box(page)).toContainText('Not sent: 1 file did not get there. Its row says why.');
});

test('by keyboard', async ({ page }) => {
  // Else Playwright begins to catch choosers at the press, and may miss the one of a quick Enter.
  page.on('filechooser', () => {});
  await page.goto('/');
  await field(page).focus();
  // The model, the context, and Files.
  for (let presses = 0; presses < 3; presses += 1) await page.keyboard.press('Tab');
  await expect(files(page)).toBeFocused();
  await expect(files(page)).toHaveCSS('outline-style', 'solid');
  const names = ['1.txt', '2.txt', '3.txt', '4.txt', '5.txt'];
  await choose(page, names.map(textFile), () => page.keyboard.press('Enter'));
  await expect(rows(page).getByText('Text, 21 bytes')).toHaveCount(5);

  // From the field back over every row, each of which comes into view.
  await field(page).focus();
  for (const [index, name] of [...names.entries()].reverse()) {
    await page.keyboard.press('Shift+Tab');
    const remove = page.getByRole('button', { name: `Remove file ${index + 1}, ${name}` });
    await expect(remove).toBeFocused();
    await expect(remove).toHaveCSS('outline-style', 'solid');
    expect(await isInSight(remove)).toBe(true);
  }
  await page.keyboard.press('Enter');
  await expect(rows(page)).toHaveCount(4);
  await expect(page.getByRole('button', { name: 'Remove file 1, 2.txt' })).toBeFocused();

  await field(page).focus();
  await page.keyboard.type('Compare them');
  for (let presses = 0; presses < 4; presses += 1) await page.keyboard.press('Tab');
  await expect(send(page)).toBeFocused();
  await page.keyboard.press('Enter');
  const message = page.locator('article[data-role="user"]');
  await expect(message.getByRole('link')).toHaveCount(4);
  await expect(message).toContainText('Compare them');
});

test('a row that gets the focus while the rows still grow stays in sight', async ({ page }) => {
  await page.goto('/');
  await choose(page, ['1.txt', '2.txt', '3.txt', '4.txt', '5.txt'].map(textFile));
  const remove = page.getByRole('button', { name: 'Remove file 1, 1.txt' });
  await remove.focus();
  // Longer than the rows grow.
  await page.waitForTimeout(500);
  await expect(remove).toBeFocused();
  expect(await isInSight(remove)).toBe(true);
});

test('a file without an answer goes up with Try again', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto('/');
  await page.route('**/api/files', (route) => route.abort());
  await choose(page, [textFile('leeks.txt')]);
  const sentence = rows(page).getByText('No answer from the server.', { exact: true });
  await expect(sentence).toBeVisible();
  const tryAgain = page.getByRole('button', { name: 'Try file 1 again, leeks.txt' });
  // Under the sentence, which has the width of the row then.
  const buttonPlace = await tryAgain.boundingBox();
  expect(buttonPlace?.y).toBeGreaterThanOrEqual((await placeOf(sentence)).bottom);

  await page.unroute('**/api/files');
  await tryAgain.click();
  await expect(rows(page)).toContainText('Text, 21 bytes');
  await expect(tryAgain).toHaveCount(0);
});

test('nothing jumps when the row above has closed', async ({ page }) => {
  await page.goto('/');
  await choose(page, [textFile('1.txt'), textFile('2.txt'), textFile('3.txt')]);
  await expect(rows(page).last()).toContainText('Text, 21 bytes');
  const { closed, gone } = await box(page).evaluate(async (element) => {
    const list = element.querySelector('.chosen-files');
    const [first, second] = list?.children ?? [];
    if (!list || !first || !second) throw new Error('A row is missing');
    const places = () => {
      const { top } = second.getBoundingClientRect();
      return [top, element.getBoundingClientRect().height];
    };
    first.querySelector<HTMLElement>('.chosen-files-remove')?.click();
    await new Promise(requestAnimationFrame);
    // The last moment of the movement, before the row is taken out of the page.
    for (const movement of list.getAnimations({ subtree: true })) movement.finish();
    const closed = places();
    while (first.isConnected) await new Promise(requestAnimationFrame);
    return { closed, gone: places() };
  });
  expect(closed[0]).toBeCloseTo(gone[0] ?? 0, 0);
  expect(closed[1]).toBeCloseTo(gone[1] ?? 0, 0);
});

test('a file added to a long text is seen, and the next letter leads back', async ({ page }) => {
  await page.goto('/');
  await field(page).fill('One more line of a long text.\n'.repeat(40));
  await choose(page, [textFile('leeks.txt')]);
  await expect(rows(page)).toContainText('Text, 21 bytes');
  await expect.poll(() => isInSight(rows(page))).toBe(true);
  await field(page).focus();
  await page.keyboard.type('w');
  expect(await isInSight(rows(page))).toBe(false);
  const { bottom } = await placeOf(page.locator('.ledge-words'));
  expect((await placeOf(field(page))).bottom - bottom).toBeLessThanOrEqual(12);
});

for (const { width, height, textSize, atRest, overFull } of [
  { width: 390, height: 760, textSize: '100%', atRest: 98, overFull: 16 },
  { width: 320, height: 640, textSize: '200%', atRest: 280, overFull: undefined },
  { width: 1440, height: 900, textSize: '100%', atRest: 94, overFull: 12 },
]) {
  test(`the box at ${width} with ${textSize} text`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await setTextSize(page, textSize);
    await expect(files(page)).toBeVisible();
    expect(await partsOutsideBox(page)).toEqual([]);
    // Whether the words of the empty field need a second line depends on the font.
    await field(page).fill('W');
    expect(await boxHeight(page)).toBeCloseTo(atRest, 0);

    const drawn = await drawPicture(page, 'image/jpeg', 400, 300);
    await choose(page, [
      { name: 'IMG_4211.jpg', mimeType: 'image/jpeg', buffer: drawn },
      textFile(`${'long name '.repeat(20)}prices.txt`),
      textFile(`${'W'.repeat(40)}.txt`),
      { name: 'data.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([1, 0]) },
      textFile('leeks.txt'),
    ]);
    await expect(rows(page).last()).toContainText('Text, 21 bytes');
    await expect(rows(page)).toHaveCount(5);
    await field(page).fill('Compare them, and tell me which one is the best for a small kitchen.');
    expect(await partsOutsideBox(page)).toEqual([]);
    // Files make the box no higher than words can.
    if (overFull !== undefined) {
      expect(await boxHeight(page)).toBeLessThanOrEqual(height * 0.4 + overFull + 1);
    }
    for (const row of await rows(page).all()) {
      const name = await placeOf(row.locator('.chosen-files-name'));
      const remove = await placeOf(row.getByRole('button', { name: /^Remove/ }));
      const isBeside = name.right <= remove.left;
      const isAbove = name.bottom <= remove.bottom - 44;
      expect(isBeside || isAbove).toBe(true);
    }
    // The last line of the words stays in sight, but for the padding under it.
    await page.keyboard.type(' It has to be cheap.');
    const { bottom } = await placeOf(page.locator('.ledge-words'));
    const padding = 12 * (Number.parseInt(textSize, 10) / 100);
    expect((await placeOf(field(page))).bottom - bottom).toBeLessThanOrEqual(padding);
    await expect(send(page)).toBeInViewport({ ratio: 1 });
    await expect(files(page)).toBeInViewport({ ratio: 1 });
  });
}

test('a file dropped beside the box is added and the page stays', async ({ page }, testInfo) => {
  const path = testInfo.outputPath('shopping.txt');
  await writeFile(path, NOTES);
  const browser = await page.context().newCDPSession(page);
  async function drag(type: 'dragEnter' | 'dragOver' | 'dragCancel' | 'drop', dropped = path) {
    const data = { items: [], files: [dropped], dragOperationsMask: 1 };
    await browser.send('Input.dispatchDragEvent', { type, x: 200, y: 200, data });
  }
  const sentence = page.getByText('Drop the files to add them to this message.');

  await page.goto('/');
  await expect(files(page)).toBeEnabled();
  const height = await boxHeight(page);
  await drag('dragEnter');
  await drag('dragOver');
  await expect(sentence).toBeVisible();
  expect(await boxHeight(page)).toBe(height);
  // The browser tells the page nothing about this end, and the next move of the mouse does.
  await drag('dragCancel');
  await page.mouse.move(210, 210);
  await expect(sentence).toBeHidden();

  await drag('dragEnter');
  await drag('dragOver');
  await drag('drop');
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText('shopping');
  await expect(sentence).toBeHidden();
  // With a touch screen the keyboard would open over the files.
  const isTouch = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
  if (isTouch) await expect(field(page)).not.toBeFocused();
  else await expect(field(page)).toBeFocused();

  const folder = testInfo.outputPath('recipes');
  await mkdir(folder);
  await drag('dragEnter', folder);
  await drag('dragOver', folder);
  await drag('drop', folder);
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).last()).toContainText('A folder cannot be sent.');
  expect(new URL(page.url()).pathname).toBe('/');
});

test('no request leaves the server’s address', async ({ page, baseURL }) => {
  const addresses: string[] = [];
  page.on('request', (request) => addresses.push(request.url()));
  await page.goto('/');
  const buffer = withCameraDataInJpeg(await drawPicture(page, 'image/jpeg', 400, 300), 1);
  await choose(page, [
    { name: 'garden.jpg', mimeType: 'image/jpeg', buffer },
    textFile('leeks.txt'),
  ]);
  await expect(rows(page).last()).toContainText('Text, 21 bytes');
  await send(page).click();
  await expect(page).toHaveURL(/\/chats\/\d+$/);
  await page.reload();
  await expect(page.locator('article[data-role="user"] img')).toHaveCSS('opacity', '1');
  const paths = addresses.map((address) => {
    expect(new URL(address).origin).toBe(baseURL);
    return new URL(address).pathname;
  });
  expect(paths.filter((path) => path === '/api/files')).toHaveLength(2);
  // No name of a file stands in an address.
  expect(addresses.filter((address) => /garden|leeks/.test(address))).toEqual([]);
});

test.describe('with an ended login', () => {
  // The upload follows the redirect to the login, which the policy of the page then stops.
  const address = `http://127.0.0.1:${process.env.IDLEFLOW_PORT ?? '4310'}/api/files`;
  test.use({ expectedViolations: [`connect-src ${address}`] });

  test('the login ends during an upload', async ({ page }) => {
    await page.goto('/');
    await field(page).fill('What do I need?');
    let hasLoginEnded = true;
    await page.route(/\/(api\/|healthz)/, async (route) => {
      if (!hasLoginEnded) return route.continue();
      const headers = { location: 'https://login.example/' };
      return route.fulfill({ status: 302, headers });
    });
    page.on('request', (request) => {
      if (request.isNavigationRequest()) hasLoginEnded = false;
    });
    const reloading = page.waitForEvent('load');
    await choose(page, [textFile('leeks.txt')]);
    await reloading;
    await expect(rows(page)).toContainText('Did not arrive. Choose it again.');
    await expect(field(page)).toHaveValue('What do I need?');
  });
});
