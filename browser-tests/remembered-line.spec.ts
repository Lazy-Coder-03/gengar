import { expect, type Locator, type Page } from '@playwright/test';
import { createDatabasePool } from '../server/src/database.ts';
import { makeMemoryChats } from '../server/src/memory-chats.ts';
import { test } from './page-test.ts';

const CHAT = '/chats/1';
const REPLY = '2';
// Signs that stack under a letter, and a character that turns the writing direction.
const MARKED = `Grows q${'\u0F92'.repeat(40)} leeks \u202Eon the roof`;
const WELSH = 'Speaks Welsh with the neighbours, and wants short answers in the morning';

function remember(id: string, status = 'done') {
  const input = { inputText: '{}', isInputCut: false, result: null, isResultCut: false };
  const place = { parentToolCallId: null, textPosition: 'I note it.'.length };
  return { id, name: 'mcp__memory__remember', status, ...place, ...input };
}

function save(id: string, toolCallId: string, text: string, changes: object = {}) {
  return {
    id,
    replyId: REPLY,
    toolCallId,
    memoryId: `1${id}`,
    text,
    isRepeat: false,
    leftOut: [],
    replaced: [],
    tookOverPin: false,
    state: 'current',
    replacedByText: null,
    canUndo: true,
    isPinned: false,
    isPinSuggested: false,
    ...changes,
  };
}

const TEA = 'Drinks tea without milk';
const OLD = { id: '19', text: 'Drinks tea with milk', wasPinned: true, isCurrent: false };
const SAVES = [
  save('31', '10', WELSH),
  save('32', '11', MARKED),
  save('33', '12', TEA, { replaced: [OLD], tookOverPin: true, isPinned: true }),
  save('34', '13', 'Has two cats', { state: 'undone', canUndo: false }),
];

function message(id: string, changes: object) {
  const shared = { error: null, lastEventNumber: null, sendId: null, files: [], commands: [] };
  const createdAt = '2026-01-05T09:30:00.000Z';
  const reply = { role: 'assistant', status: 'done', toolCalls: [] };
  return { ...shared, createdAt, ...reply, id, ...changes };
}

const ASKED = message('1', { role: 'user', status: null, text: 'Note this' });
const FOUR_STEPS = ['10', '11', '12', '13'].map((id) => remember(id));
const NOTED = message(REPLY, { text: 'I note it.That is all.', toolCalls: FOUR_STEPS });

/** The test answers for the server. Without `messages` one reply saved in four steps, in a row. */
async function openChatWithSaves(
  page: Page,
  readSaves: () => object = () => ({ json: { memorySaves: SAVES } }),
  messages: object[] = [ASKED, NOTED],
) {
  await page.route('**/api/chats', (route) => route.fulfill({ json: { chats: [] } }));
  await page.route(`**/api${CHAT}`, (route) => route.fulfill({ json: { messages } }));
  await page.route(`**/api${CHAT}/memory-saves`, (route) => route.fulfill(readSaves()));
  await page.goto(CHAT);
  await page.evaluate(() => document.fonts.ready);
}

/** Every text that the page writes to the console, its errors included. */
function watchConsole(page: Page) {
  const written: string[] = [];
  page.on('console', (message) => written.push(message.text()));
  page.on('pageerror', (error) => written.push(String(error)));
  return written;
}

function setTextSize(page: Page, size: string) {
  return page.evaluate((fontSize) => {
    document.documentElement.style.fontSize = fontSize;
  }, size);
}

function widthTooMuch(box: Locator) {
  return box.evaluate((element) => element.scrollWidth - element.clientWidth);
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Nothing is drawn for ${locator}`);
  return box;
}

for (const { width, height, textSize, reducedMotion } of [
  { width: 390, height: 844, textSize: '100%', reducedMotion: 'no-preference' as const },
  { width: 390, height: 844, textSize: '100%', reducedMotion: 'reduce' as const },
  { width: 320, height: 568, textSize: '200%', reducedMotion: 'no-preference' as const },
  { width: 1280, height: 800, textSize: '100%', reducedMotion: 'no-preference' as const },
]) {
  const name = `${width} px, text ${textSize}, reduced motion: ${reducedMotion}`;

  test(`the lines stand at the place of their steps: ${name}`, async ({ page }) => {
    test.skip(test.info().project.name !== 'phone', 'The test sets each width itself');
    const startedAt = performance.now();
    const written = watchConsole(page);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion });
    await openChatWithSaves(page);
    await setTextSize(page, textSize);

    const parts = page.locator('article[data-role="assistant"] > :not(h2)');
    await expect(parts).toHaveText([
      'I note it.',
      `Remembered: ${WELSH}Undo`,
      /^Remembered: Grows .* leeks \[U\+202E\]on the roofUndo$/,
      `Remembered: ${TEA}In place of a pinned memory: ${OLD.text}The new one has the pin now.Undo`,
      'Undone: Has two cats',
      'That is all.',
    ]);
    await expect(page.locator('.step-line')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Undo/ })).toHaveCount(3);

    const lines = page.locator('.remembered-line');
    for (const [index, line] of (await lines.all()).entries()) {
      const box = await boxOf(line);
      expect(box.height).toBeGreaterThanOrEqual(44);
      if (index === 0) continue;
      const above = await boxOf(lines.nth(index - 1));
      expect(box.y).toBeCloseTo(above.y + above.height, 1);
    }

    expect(await widthTooMuch(page.locator('.message-list'))).toBeLessThanOrEqual(0);
    expect(await widthTooMuch(page.locator('html'))).toBeLessThanOrEqual(0);

    const fade = lines.first().locator('.remembered-line-said');
    const duration = await fade.evaluate((words) => getComputedStyle(words).animationDuration);
    expect(duration).toBe(reducedMotion === 'reduce' ? '0s' : '0.18s');

    const all = written.join('\n');
    for (const text of [WELSH, TEA, OLD.text, 'leeks', 'Has two cats']) {
      expect(all).not.toContain(text);
    }
    console.log(`${name}: ${Math.round(performance.now() - startedAt)} ms`);
  });
}

for (const { width, textSize } of [
  { width: 390, textSize: '100%' },
  { width: 320, textSize: '200%' },
]) {
  test(`stacked marks stay in the box of their words: ${width} px, text ${textSize}`, async ({
    page,
  }) => {
    test.skip(test.info().project.name !== 'phone', 'The test sets each width itself');
    const startedAt = performance.now();
    // High enough for every line without a scroll.
    await page.setViewportSize({ width, height: 3_000 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openChatWithSaves(page);
    await setTextSize(page, textSize);
    const lines = page.locator('.remembered-line');
    await expect(lines).toHaveCount(4);
    const marks = lines.nth(1).locator('bdi');
    const picture = (line: Locator) => line.screenshot({ animations: 'disabled' });
    const pictures = async () => [await picture(lines.nth(0)), await picture(lines.nth(2))];
    const setMarksShown = (isShown: boolean) =>
      marks.evaluate(
        (words, visibility) => {
          words.style.visibility = visibility;
        },
        isShown ? 'visible' : 'hidden',
      );

    const beside = await pictures();
    await setMarksShown(false);
    const without = await pictures();
    expect(beside.every((shot, index) => without[index]?.equals(shot))).toBe(true);

    // Without the clip they do cover a line, so the font stacks them and the pictures can tell.
    await lines
      .nth(1)
      .locator('.remembered-line-sentence')
      .evaluate((sentence) => {
        sentence.style.overflow = 'visible';
        sentence.style.clipPath = 'none';
      });
    await setMarksShown(true);
    const unclipped = await pictures();
    expect(unclipped.every((shot, index) => without[index]?.equals(shot))).toBe(false);
    console.log(`Marks at ${width} px: ${Math.round(performance.now() - startedAt)} ms`);
  });
}

test('saves that do not load leave the step line, and no text in the console', async ({ page }) => {
  const startedAt = performance.now();
  const written = watchConsole(page);
  // Not an answer of the server's, though it holds a text.
  const json = { memorySaves: SAVES, error: 'Broken' };
  await openChatWithSaves(page, () => ({ status: 500, json }));
  await expect(page.locator('.step-line')).toHaveCount(1);
  await expect(page.locator('.remembered-line')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  for (const { text } of SAVES) expect(written.join('\n')).not.toContain(text);
  console.log(`Saves that do not load: ${Math.round(performance.now() - startedAt)} ms`);
});

const LONG = 'Water the north bed before the south one, since it dries out first. '.repeat(3);
const PARAGRAPHS = Array.from({ length: 20 }, (_, index) => `Bed ${index + 1}. ${LONG}`);
const LONG_SAVE = save('31', '10', LONG.repeat(2));

/** Puts a paragraph of the last reply at the top of the list, and waits until nothing moves. */
async function readFrom(page: Page, paragraph: Locator) {
  await paragraph.evaluate((element) => {
    const list = element.closest('.message-list') as HTMLElement;
    list.scrollBy(0, element.getBoundingClientRect().top - list.getBoundingClientRect().top);
  });
  await page.waitForTimeout(300);
  const { y } = await boxOf(paragraph);
  expect(y).toBeCloseTo((await boxOf(page.locator('.message-list'))).y, 0);
  return y;
}

test('the text that is read stands still when saves above it change', async ({ page }) => {
  test.skip(test.info().project.name !== 'phone', 'The test sets the width itself');
  await page.setViewportSize({ width: 390, height: 844 });
  let answer: object = { status: 500, json: {} };
  await openChatWithSaves(page, () => answer, [
    ASKED,
    NOTED,
    message('3', { role: 'user', status: null, text: 'And the beds?' }),
    message('4', { text: PARAGRAPHS.join('\n\n') }),
  ]);
  const reply = page.locator('article[data-role="assistant"]').first();
  const lines = reply.locator('.remembered-line');
  await expect(reply.locator('.step-line')).toHaveCount(1);
  const paragraph = page.locator('article[data-role="assistant"]').last().locator('p').nth(8);
  const place = await readFrom(page, paragraph);
  const { height } = await boxOf(reply);

  // They come late, with the second try.
  answer = { json: { memorySaves: [LONG_SAVE, ...SAVES.slice(1)] } };
  await expect(lines).toHaveCount(4);
  const { height: heightWithSaves } = await boxOf(reply);
  expect(heightWithSaves).toBeGreaterThan(height + 100);
  await expectAt(page, paragraph, place);

  // Undone in a window beside this one.
  const undone = save('33', '12', TEA, { state: 'undone', canUndo: false });
  answer = { json: { memorySaves: [LONG_SAVE, SAVES[1], undone, SAVES[3]] } };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(lines.nth(2)).toHaveText(`Undone: ${TEA}`);
  expect((await boxOf(reply)).height).toBeLessThan(heightWithSaves - 20);
  await expectAt(page, paragraph, place);
});

async function expectAt(page: Page, paragraph: Locator, place: number) {
  await page.waitForTimeout(300);
  expect(Math.abs((await boxOf(paragraph)).y - place)).toBeLessThanOrEqual(1);
}

test('it stands still when a running reply gets the words of a save above it', async ({ page }) => {
  test.skip(test.info().project.name !== 'phone', 'The test sets the width itself');
  await page.setViewportSize({ width: 390, height: 844 });
  // The stream of the reply stays open and tells nothing.
  await page.route('**/api/replies/**', () => {});
  const text = `I note it.\n\n${PARAGRAPHS.join('\n\n')}`;
  const toolCalls = [remember('10', 'running')];
  const running = message(REPLY, { status: 'running', lastEventNumber: 0, text, toolCalls });
  let saves: object[] = [];
  await openChatWithSaves(page, () => ({ json: { memorySaves: saves } }), [ASKED, running]);
  const line = page.locator('.remembered-line');
  await expect(line).toHaveText('Saving a memory');
  const paragraph = page.locator('.reply-markdown > p', { hasText: 'Bed 9.' });
  const place = await readFrom(page, paragraph);

  saves = [LONG_SAVE];
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(line).toContainText('Water the north bed');
  expect((await boxOf(line)).height).toBeGreaterThan(100);
  await expectAt(page, paragraph, place);
});

/** A chat with one save of each kind in the database of the server, opened as the owner does. */
async function openRealSaves(page: Page) {
  const url = process.env.GENGAR_DATABASE_URL;
  if (!url) throw new Error('GENGAR_DATABASE_URL is not set');
  const pool = createDatabasePool(url);
  const { savesChatId } = await makeMemoryChats(pool).finally(() => pool.end());
  await page.goto(`/chats/${savesChatId}`);
  await expect(page.locator('.remembered-line')).toHaveCount(5);
  return `/chats/${savesChatId}`;
}

function partsOf(page: Page) {
  const line = (text: string) => page.locator('.remembered-line', { hasText: text });
  return {
    lake: page.locator('.remembered-line').nth(1),
    hills: page.locator('.remembered-line').nth(2),
    pinSuggested: line('Never flies'),
    status: page.locator('.frame > [role="status"]'),
  };
}

// No press on Undo counts for 400 ms after a line came or changed.
const PAUSE = 500;

test('two tabs: an undo shows in the other, and there it was already undone', async ({
  page,
  context,
}) => {
  const startedAt = performance.now();
  const chat = await openRealSaves(page);
  const other = await context.newPage();
  await other.goto(chat);
  const here = partsOf(page);
  const there = partsOf(other);
  await expect(there.hills).toContainText('In place of: Stays by the lake');
  await page.waitForTimeout(PAUSE);
  await here.hills.getByRole('button').click();
  await expect(here.hills).toContainText(
    /^Undone: Stays in the hills .*Remembered again: Stays by/,
  );
  await expect(here.lake).not.toContainText('Replaced since');
  await expect(here.lake.getByRole('button', { name: /^Undo Stays by the lake/ })).toBeVisible();
  await expect(here.status).toHaveText(/^Undone: Stays in the hills .* Remembered again: Stays by/);
  await expect(here.hills.locator('.remembered-line-words')).toBeFocused();

  // The other tab has not looked since.
  await there.hills.getByRole('button').click();
  await expect(there.status).toHaveText('Already undone.');
  await expect(there.hills).toContainText(
    /^Undone: Stays in the hills .*Remembered again: Stays by/,
  );
  await expect(there.lake).not.toContainText('Replaced since');

  await page.waitForTimeout(PAUSE);
  await here.pinSuggested.getByRole('button', { name: /^Pin Never flies/ }).click();
  await expect(here.pinSuggested).toContainText('Pinned.Remove pin');
  await expect(here.status).toHaveText('Pinned');
  await expect(there.pinSuggested).toContainText('Gengar suggests a pin');
  await other.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(there.pinSuggested).toContainText('Pinned.');
  await expect(there.pinSuggested.getByRole('button')).toHaveText(['Undo']);

  await page.waitForTimeout(PAUSE);
  await here.pinSuggested.getByRole('button', { name: /^Undo/ }).click();
  await expect(here.pinSuggested).toContainText('Undone: Never flies');
  await expect(there.pinSuggested).toContainText('Remembered: Never flies');
  await other.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(there.pinSuggested).toContainText('Undone: Never flies');
  await expect(there.pinSuggested.getByRole('button')).toHaveCount(0);
  // It was not done there, so nothing is said of it.
  await expect(there.status).toHaveText('Already undone.');
  await other.close();
  console.log(`Two tabs: ${Math.round(performance.now() - startedAt)} ms`);
});

for (const width of [320, 360, 375]) {
  test(`steady taps send one undo, and the line stays under them: ${width} px`, async ({
    page,
  }) => {
    test.skip(test.info().project.name !== 'phone', 'The widths are those of a phone');
    const startedAt = performance.now();
    // Low enough that the list can scroll by what the line above gets lower.
    await page.setViewportSize({ width, height: 400 });
    let undoCount = 0;
    page.on('request', (request) => {
      if (request.url().endsWith('/undo')) undoCount += 1;
    });
    // The letters at the end of each memory are drawn by lot, and wide ones would wrap a line more.
    await page.route('**/memory-saves', async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(/(lake|hills) [a-z]{10}/g, '$1 abcdefghij');
      await route.fulfill({ response, body });
    });
    await openRealSaves(page);
    const { lake, hills } = partsOf(page);
    await hills.evaluate((line) => line.scrollIntoView({ block: 'end' }));
    await page.waitForTimeout(PAUSE);
    const undo = await boxOf(hills.getByRole('button'));
    const { height: lakeHeight } = await boxOf(lake);
    const { y: place } = await boxOf(hills);
    for (let taps = 0; taps < 16; taps += 1) {
      await page.touchscreen.tap(undo.x + undo.width / 2, undo.y + undo.height / 2);
      await page.waitForTimeout(150);
    }
    await expect(hills).toContainText('Undone: Stays in the hills');
    expect((await boxOf(lake)).height).toBeLessThan(lakeHeight - 20);
    expect(Math.abs((await boxOf(hills)).y - place)).toBeLessThanOrEqual(1);
    expect(undoCount).toBe(1);
    console.log(`Steady taps at ${width} px: ${Math.round(performance.now() - startedAt)} ms`);
  });
}

for (const { width, textSize } of [
  { width: 320, textSize: '110%' },
  { width: 360, textSize: '110%' },
  { width: 320, textSize: '200%' },
]) {
  test(`pin buttons at ${width} px, text ${textSize}`, async ({ page }) => {
    test.skip(test.info().project.name !== 'phone', 'The test sets each width itself');
    const startedAt = performance.now();
    await page.setViewportSize({ width, height: 844 });
    const sent: unknown[] = [];
    await page.route('**/pin', (route) => {
      sent.push([new URL(route.request().url()).pathname, route.request().postDataJSON()]);
      return route.fulfill({ status: 204 });
    });
    const readSaves = () => {
      const answer = sent.length > 0 ? { isPinned: true } : { isPinSuggested: true };
      return { json: { memorySaves: [save('31', '10', WELSH, answer), ...SAVES.slice(1)] } };
    };
    await openChatWithSaves(page, readSaves);
    await setTextSize(page, textSize);
    const line = page.locator('.remembered-line').first();
    const undo = line.getByRole('button', { name: `Undo ${WELSH}` });
    const doNotPin = line.getByRole('button', { name: `Do not pin ${WELSH}` });
    const pin = line.getByRole('button', { name: `Pin ${WELSH}`, exact: true });
    const lineBox = await boxOf(line);
    for (const button of [undo, doNotPin, pin]) {
      const box = await boxOf(button);
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    const pinBox = await boxOf(pin);
    expect(pinBox.x + pinBox.width).toBeCloseTo(lineBox.x + lineBox.width, 0);
    expect((await boxOf(doNotPin)).x).toBeCloseTo(lineBox.x, 0);
    expect(await widthTooMuch(page.locator('.message-list'))).toBeLessThanOrEqual(0);

    await undo.focus();
    await page.keyboard.press('Tab');
    await expect(doNotPin).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(pin).toBeFocused();

    // The answer stands higher than the button, so here it would be above the view.
    await pin.evaluate((button) => button.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(PAUSE);
    const { x, y, width: across, height } = await boxOf(pin);
    const { y: place } = await boxOf(line);
    for (let taps = 0; taps < 8; taps += 1) {
      await page.touchscreen.tap(x + across / 2, y + height / 2);
      await page.waitForTimeout(150);
    }
    expect(sent).toEqual([['/api/memories/131/pin', { isPinned: true }]]);
    await expect(line).toContainText('Pinned.');
    await expect(line.getByRole('button', { name: `Remove pin from ${WELSH}` })).toBeVisible();
    // The line moves only for an answer that would stand above the view.
    const list = await boxOf(page.locator('.message-list'));
    const answer = await boxOf(line.locator('.remembered-line-answer'));
    const moved = (await boxOf(line)).y - place;
    expect(answer.y).toBeGreaterThanOrEqual(list.y - 1);
    if (Math.abs(moved) > 1) expect(answer.y).toBeCloseTo(list.y, 0);
    if (textSize === '200%') expect(moved).toBeGreaterThan(1);
    const removePin = await boxOf(line.getByRole('button', { name: /^Remove pin/ }));
    expect(removePin.y + removePin.height).toBeLessThanOrEqual(list.y + list.height);
    expect(await widthTooMuch(page.locator('.message-list'))).toBeLessThanOrEqual(0);

    await page.waitForTimeout(PAUSE);
    await line.getByRole('button', { name: /^Remove pin/ }).press('Enter');
    await expect.poll(() => sent.length).toBe(2);
    await expect(line.getByRole('button', { name: /^(Remove pin|Pin)/ })).toBeFocused();
    console.log(`Pin at ${width} px, ${textSize}: ${Math.round(performance.now() - startedAt)} ms`);
  });
}

/** Leaves no room between a button of the list and Go to latest. */
async function moveAboveLatest(page: Page, button: Locator) {
  const latest = page.getByRole('button', { name: 'Go to latest' });
  await expect(latest).toBeVisible();
  const { y, height } = await boxOf(button);
  const room = (await boxOf(latest)).y - (y + height);
  await page.locator('.message-list').evaluate((list, by) => list.scrollBy(0, -by), room);
}

/** Presses Undo of the longest save, with other lines and a long reply under it. */
async function undoLongSave(page: Page, size: { width: number; height: number }, text: string) {
  test.skip(test.info().project.name !== 'phone', 'The test sets the width itself');
  await page.setViewportSize(size);
  const sent = { undoCount: 0, isDone: text === '200%' };
  const undone = { ...LONG_SAVE, state: 'undone', canUndo: false };
  await page.route('**/undo', (route) => {
    sent.undoCount += 1;
    return sent.isDone ? route.fulfill({ status: 204 }) : route.abort();
  });
  const readSaves = () => {
    const first = sent.isDone && sent.undoCount > 0 ? undone : LONG_SAVE;
    return { json: { memorySaves: [first, ...SAVES.slice(1)] } };
  };
  const later = message('4', { text: PARAGRAPHS.join('\n\n') });
  await openChatWithSaves(page, readSaves, [ASKED, NOTED, later]);
  await setTextSize(page, text);
  const line = page.locator('.remembered-line').first();
  // The title bar and Go to latest would take the tap, and a wide font moves Undo.
  await line.getByRole('button').evaluate((undo) => undo.scrollIntoView({ block: 'center' }));
  if (text !== '200%') await moveAboveLatest(page, line.getByRole('button'));
  await page.waitForTimeout(PAUSE);
  const undo = await boxOf(line.getByRole('button'));
  const tap = () => page.touchscreen.tap(undo.x + undo.width / 2, undo.y + undo.height / 2);
  await tap();
  return { line, sent, tap };
}

test('with large text the words Undone come into sight, and a second tap undoes nothing else', async ({
  page,
}) => {
  const { line, sent, tap } = await undoLongSave(page, { width: 320, height: 760 }, '200%');
  await expect(line).toContainText('Undone: Water');
  await tap();
  const list = await boxOf(page.locator('.message-list'));
  const { y } = await boxOf(line.locator('.remembered-line-words'));
  expect(Math.abs(y - list.y)).toBeLessThanOrEqual(1);
  expect(sent.undoCount).toBe(1);
});

test('Go to latest does not cover why an undo did not work', async ({ page }) => {
  const { line } = await undoLongSave(page, { width: 390, height: 560 }, '100%');
  await expect(line.locator('.remembered-line-notice')).toContainText('Not undone.');
  const latest = page.getByRole('button', { name: 'Go to latest' });
  await expect(latest).toBeVisible();
  const { y, height } = await boxOf(line.locator('.remembered-line-notice'));
  expect(y + height).toBeLessThanOrEqual((await boxOf(latest)).y);
});

/** Presses Undo of the line in the first frame in which the page has moved it. */
async function pressOnceMoved(line: Locator, move: () => unknown) {
  await line.evaluate((element) => {
    const { top } = element.getBoundingClientRect();
    const look = () => {
      const movedBy = Math.abs(element.getBoundingClientRect().top - top);
      if (movedBy < 22) return requestAnimationFrame(look);
      const button = element.querySelector('button')?.getBoundingClientRect();
      const list = element.closest('.message-list')?.getBoundingClientRect();
      const isInSight = button && list && button.top >= list.top && button.bottom <= list.bottom;
      Reflect.set(window, 'stoodInSight', isInSight);
      element.querySelector('button')?.click();
      Reflect.set(window, 'pressedAfterMoveOf', movedBy);
    };
    requestAnimationFrame(look);
  });
  await move();
  await line.page().waitForFunction(() => Reflect.get(window, 'pressedAfterMoveOf') !== undefined);
  // A finger could press it.
  expect(await line.page().evaluate(() => Reflect.get(window, 'stoodInSight'))).toBe(true);
}

/** A saved memory, a step of another kind and a second memory. Tells of each undo that is sent. */
async function openStepBetweenSaves(page: Page, step: object) {
  test.skip(test.info().project.name !== 'phone', 'The test sets the width itself');
  await page.setViewportSize({ width: 390, height: 844 });
  const text = 'I note it.Then I look.And I note it.That is all.';
  const at = (words: string) => ({ textPosition: text.indexOf(words) + words.length });
  const toolCalls = [
    { ...remember('10'), ...at('note it.') },
    { ...remember('20'), ...at('look.'), ...step },
    { ...remember('11'), ...at('And I note it.') },
  ];
  const undone: string[] = [];
  let saves = [save('31', '10', TEA), save('32', '11', 'Has two cats')];
  await openChatWithSaves(page, () => ({ json: { memorySaves: saves } }), [
    ASKED,
    message(REPLY, { text, toolCalls }),
  ]);
  await page.route('**/api/memories/*/undo', (route) => {
    const { saveId } = route.request().postDataJSON();
    undone.push(saveId);
    saves = saves.map((entry) =>
      entry.id === saveId ? { ...entry, state: 'undone', canUndo: false } : entry,
    );
    return route.fulfill({ status: 204 });
  });
  const lines = page.locator('.remembered-line');
  await expect(lines).toHaveCount(2);
  return { undone, first: lines.first(), second: lines.last() };
}

function answerLater() {
  let answer = () => {};
  const mayAnswer = new Promise<void>((resolve) => {
    answer = resolve;
  });
  return { answer: () => answer(), mayAnswer };
}

test('no press counts right after a text shown whole has moved the lines under it', async ({
  page,
}) => {
  const result = 'Water the leeks.\n'.repeat(6);
  const cut = { result: result.slice(0, 16), isResultCut: true };
  const { undone, second } = await openStepBetweenSaves(page, { name: 'Read', ...cut });
  const { answer, mayAnswer } = answerLater();
  await page.route('**/api/tool-calls/20', async (route) => {
    await mayAnswer;
    const step = { ...remember('20'), name: 'Read', replyId: REPLY, input: {}, result };
    await route.fulfill({ json: step });
  });
  await page.getByRole('button', { name: 'Read a file' }).click();
  await page.getByRole('button', { name: 'Show all' }).click();
  await page.waitForTimeout(PAUSE);
  await pressOnceMoved(second, answer);
  await page.waitForTimeout(PAUSE);
  expect(undone).toEqual([]);
  await second.getByRole('button').click();
  await expect(second).toContainText('Undone: Has two cats');
  expect(undone).toEqual(['32']);
});

test('no press counts on a line that an explanation has moved up', async ({ page }) => {
  const { undone, first, second } = await openStepBetweenSaves(page, {
    name: 'Bash',
    inputText: '{"command":"ls beds"}',
  });
  const { answer, mayAnswer } = answerLater();
  await page.route('**/api/tool-calls/20/explanation', async (route) => {
    await mayAnswer;
    await route.fulfill({ json: { explanation: 'It lists the beds. '.repeat(8) } });
  });
  await page.getByRole('button', { name: 'Ran a command' }).click();
  await page.waitForTimeout(PAUSE);
  // From now on this line keeps its place.
  await second.getByRole('button').click();
  await expect(second).toContainText('Undone: Has two cats');
  await page.waitForTimeout(PAUSE);
  await pressOnceMoved(first, answer);
  await page.waitForTimeout(PAUSE);
  expect(undone).toEqual(['32']);
  await first.getByRole('button').click();
  await expect(first).toContainText(`Undone: ${TEA}`);
});
