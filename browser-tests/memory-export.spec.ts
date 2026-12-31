import { readFile } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './page-test.ts';

const NAME = /^gengar-memories-\d{4}-\d\d-\d\d\.zip$/;
// For this long after the page, a dialog or a control came no press counts.
const PAUSE_MILLISECONDS = 450;
const MEMORIES = [1, 2, 3].map((id) => ({
  id: String(id),
  placeId: String(id),
  text: `Waters bed ${id} on dry days`,
  kind: 'preference',
  topics: ['Garden'],
  strength: 0.5,
  isPinned: false,
  createdAt: '2026-01-05T09:30:00.000Z',
  linkedIds: [],
}));

/** As the browser's settings do it, so that also the page's widths in em follow. */
async function setTextSize(page: Page, textSize: number) {
  const settings = await page.context().newCDPSession(page);
  const standard = (16 * textSize) / 100;
  await settings.send('Page.setFontSizes', { fontSizes: { standard } });
}

/** The list is answered for the server, so that no memory is written. The zip is the server's own. */
async function openSheet(page: Page, address = '/memories/list') {
  await page.route('**/api/memories', (route) =>
    route.fulfill({ json: { memories: MEMORIES, count: MEMORIES.length } }),
  );
  await page.goto(address);
  const opener = page.getByRole('button', { name: 'Export as md' });
  await expect(opener).toBeVisible();
  await page.waitForTimeout(PAUSE_MILLISECONDS);
  await opener.click();
  const sheet = page.getByRole('dialog', { name: 'Export as md' });
  await expect(sheet).toBeVisible();
  await page.waitForTimeout(PAUSE_MILLISECONDS);
  return { opener, sheet };
}

/** Answers the next exports in this order, each once it is let go. */
async function answerExports(page: Page, answers: { status: number; json: object }[]) {
  const letGo: (() => void)[] = [];
  await page.route('**/api/memories/export', async (route) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    letGo.push(resolve);
    await promise;
    const answer = answers.shift();
    if (answer) await route.fulfill(answer);
    else await route.continue();
  });
  return () => letGo.pop()?.();
}

/** What of the sheet cannot be seen whole, also after a scroll in it, or is too small for a finger. */
async function faults(page: Page, sheet: Locator) {
  const found: string[] = [];
  const cut = await sheet.evaluate((element) => {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    const isOutside = left < 0 || right > innerWidth || top < 0 || bottom > innerHeight;
    return isOutside || element.scrollWidth > element.clientWidth;
  });
  if (cut) found.push('the sheet leaves the window or is cut');
  const width = page.viewportSize()?.width ?? 0;
  for (const part of await sheet.locator('h2, p, label, button, a').all()) {
    await part.evaluate((one) => one.scrollIntoView({ block: 'nearest' }));
    const words = await part.textContent();
    const box = await part.boundingBox();
    if (!box || box.x < 0 || box.x + box.width > width) found.push(`${words} leaves the window`);
    if (await part.evaluate((one) => one.scrollWidth > one.clientWidth)) {
      found.push(`${words} is cut`);
    }
    const missed = await part.evaluate((one) => {
      if (!one.matches('label, button, a')) return false;
      const { left, top, width, height } = one.getBoundingClientRect();
      const hit = document.elementFromPoint(left + width / 2, top + height / 2);
      return height < 44 || !one.contains(hit);
    });
    if (missed) found.push(`${words} is too low for a finger, or covered`);
  }
  return found;
}

test('the zip arrives under its name and opens', async ({ page }) => {
  const { opener, sheet } = await openSheet(page);
  await sheet.getByRole('button', { name: 'Make the file' }).click();
  const link = sheet.getByRole('link', { name: 'Save the file' });
  await expect(link).toBeFocused();
  await expect(sheet.getByRole('status')).toContainText('The file is ready.');
  await page.waitForTimeout(PAUSE_MILLISECONDS);
  // By a press, and by the keyboard.
  for (const save of [() => link.click(), () => page.keyboard.press('Enter')]) {
    const arriving = page.waitForEvent('download');
    await save();
    const download = await arriving;
    expect(download.suggestedFilename()).toMatch(NAME);
    const zip = await readFile(await download.path());
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    const nameEnd = 30 + zip.readUInt16LE(26);
    expect(zip.toString('utf8', 30, nameEnd)).toBe('index.md');
    const index = inflateRawSync(zip.subarray(nameEnd, nameEnd + zip.readUInt32LE(18)));
    expect(index.toString('utf8')).toMatch(/^# /);
    // The directory at the end, by which programs find the files.
    expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06054b50);
  }
  await expect(page).toHaveURL('/memories/list');

  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(opener).toBeFocused();
});

test('Back leaves the page and ends the request', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('textbox').first().waitFor();
  await openSheet(page);
  await answerExports(page, []);
  const asked = page.waitForRequest('**/api/memories/export');
  await page.getByRole('button', { name: 'Make the file' }).click();
  await asked;
  const ended = page.waitForEvent('requestfailed');
  await page.goBack();
  expect((await ended).url()).toContain('/api/memories/export');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

for (const { width, height, textSize } of [
  { width: 390, height: 844, textSize: 100 },
  { width: 320, height: 640, textSize: 100 },
  { width: 390, height: 640, textSize: 200 },
  { width: 320, height: 640, textSize: 200 },
  { width: 1280, height: 800, textSize: 100 },
  { width: 1280, height: 360, textSize: 100 },
  { width: 1280, height: 800, textSize: 200 },
]) {
  test(`every control is whole in each state: ${width} x ${height}, ${textSize} %`, async ({
    page,
  }) => {
    test.skip(test.info().project.name !== (width < 900 ? 'phone' : 'desktop'), 'Another width');
    await page.setViewportSize({ width, height });
    await setTextSize(page, textSize);
    const { opener, sheet } = await openSheet(page);
    const row = page.locator('.all-memories-row');
    expect(await row.evaluate((one) => one.scrollWidth <= one.clientWidth + 8)).toBe(true);
    const button = await opener.boundingBox();
    expect(button?.height).toBeGreaterThanOrEqual(44);
    const place = await sheet.boundingBox();
    const isPanel = width >= 900 * (textSize / 100);
    if (isPanel) {
      expect(place?.width).toBe(384);
      expect((place?.x ?? 0) + 384).toBeCloseTo((button?.x ?? 0) + (button?.width ?? 0), 0);
    }
    if (isPanel && height === 800) {
      expect(place?.y).toBeCloseTo((button?.y ?? 0) + (button?.height ?? 0) + 4, 0);
    }
    if (!isPanel) expect((place?.y ?? 0) + (place?.height ?? 0)).toBeCloseTo(height, 0);
    // Large text on a low page has no room for all of it, and the sheet opens at its checkbox.
    if (textSize === 100) expect(await sheet.evaluate((one) => one.scrollTop)).toBe(0);
    expect(await isFootInSight(sheet)).toBe(true);
    expect(await faults(page, sheet)).toEqual([]);

    const letGo = await answerExports(page, [
      { status: 413, json: { error: 'No', refused: 'too_much' } },
      { status: 503, json: { error: 'No', refused: 'busy' } },
      { status: 401, json: {} },
    ]);
    await sheet.getByRole('checkbox').click();
    for (const outcome of [
      'there is too much for one zip',
      'Press Make the file to try again.',
      'Your login has ended.',
      'The file is ready.',
    ]) {
      if (outcome.startsWith('Press')) await sheet.getByRole('checkbox').click();
      await sheet.getByRole('button', { name: 'Make the file' }).click();
      await expect(sheet.getByRole('button', { name: 'Making the file' })).toBeVisible();
      expect(await faults(page, sheet)).toEqual([]);
      letGo();
      await expect(sheet.getByRole('status')).toContainText(outcome);
      expect(await isFootInSight(sheet)).toBe(true);
      expect(await faults(page, sheet)).toEqual([]);
      expect(await spaceUnderChoice(sheet)).toBeGreaterThanOrEqual(8);
      // Nothing moves under a finger as a state comes.
      if (textSize === 100) expect(await sheet.boundingBox()).toEqual(place);
      await page.waitForTimeout(PAUSE_MILLISECONDS);
    }
    await sheet.getByRole('link', { name: 'Save the file' }).click();
    await expect(sheet.getByRole('status')).toContainText('Your browser has it.');
    expect(await faults(page, sheet)).toEqual([]);
    if (textSize === 100) expect(await sheet.boundingBox()).toEqual(place);
  });
}

/** Whether the outcome is whole as it comes, and the buttons wherever the sheet is scrolled to. */
function isFootInSight(sheet: Locator) {
  return sheet.evaluate((element) => {
    const edge = element.getBoundingClientRect();
    const acts = element.querySelector('.export-sheet-acts') as Element;
    const isWhole = (part: Element, foot: number) => {
      const { top, bottom } = part.getBoundingClientRect();
      return top >= edge.top && bottom <= foot;
    };
    const outcome = [...element.querySelectorAll('[role="status"] > p')];
    if (!outcome.every((one) => isWhole(one, acts.getBoundingClientRect().top))) return false;
    return [0, element.scrollHeight].every((top) => {
      element.scrollTop = top;
      return [...acts.children].every((one) => isWhole(one, edge.bottom));
    });
  });
}

/** From the words of the checkbox to the outcome under them, once all is scrolled past. */
function spaceUnderChoice(sheet: Locator) {
  return sheet.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    const words = document.createRange();
    words.selectNodeContents(element.querySelector('.export-sheet-choice') as Element);
    const outcome = element.querySelector('.export-sheet-outcome') as Element;
    return outcome.getBoundingClientRect().top - words.getBoundingClientRect().bottom;
  });
}

for (const leave of ['Close', 'Escape']) {
  test(`${leave} after the last memory has gone gives the focus to the page`, async ({ page }) => {
    const { opener, sheet } = await openSheet(page);
    await page.route('**/api/memories', (route) =>
      route.fulfill({ json: { memories: [], count: 0 } }),
    );
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByText('Nothing is remembered yet.')).toBeAttached();
    await expect(sheet).toBeVisible();
    if (leave === 'Close') await sheet.getByRole('button', { name: 'Close' }).click();
    else await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(opener).toHaveCount(0);
    const region = page.getByRole('group', { name: 'Memories' });
    await expect(region).toBeFocused();
    // The ring would stand around the whole page.
    expect(await region.evaluate((one) => one.matches(':focus-visible'))).toBe(false);
  });
}

test('the button that makes the file tells by its colours what it can do', async ({ page }) => {
  const { sheet } = await openSheet(page);
  const letGo = await answerExports(page, [{ status: 401, json: {} }]);
  const make = sheet.locator('.export-sheet-act');
  const look = (part: Locator) =>
    part.evaluate((one) => {
      const { color, backgroundColor } = getComputedStyle(one);
      return { color, backgroundColor };
    });
  await page.emulateMedia({ forcedColors: 'active' });
  const ready = await look(make);
  await make.click();
  expect((await look(make)).color).not.toBe(ready.color);
  const choice = await look(sheet.locator('.export-sheet-choice'));
  expect(choice.color).toBe((await look(make)).color);
  await page.emulateMedia({ forcedColors: 'none' });

  letGo();
  await expect(sheet.getByRole('button', { name: 'Log in again' })).toBeVisible();
  await page.mouse.move(0, 0);
  await expect
    .poll(() => look(make))
    .toEqual(await look(sheet.getByRole('button', { name: 'Close' })));
});
