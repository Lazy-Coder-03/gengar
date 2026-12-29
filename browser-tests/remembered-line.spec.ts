import { expect, type Locator, type Page } from '@playwright/test';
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
      `Remembered: ${WELSH}`,
      /^Remembered: Grows .* leeks \[U\+202E\]on the roof$/,
      `Remembered: ${TEA}In place of a pinned memory: ${OLD.text}The new one has the pin now.`,
      'Undone: Has two cats',
      'That is all.',
    ]);
    await expect(page.locator('.step-line')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Undo/ })).toHaveCount(0);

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
  const undone = save('33', '12', TEA, { state: 'undone' });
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
