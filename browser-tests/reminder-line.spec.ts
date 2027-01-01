import { expect, type Locator, type Page } from '@playwright/test';
import { answerNoMemories, placeOf, test } from './page-test.ts';

const CHAT = '/chats/1';
const NOW = 'Thu 31 Dec 2026, 18:04';
// Signs that stack under a letter, and a character that turns the writing direction.
const MARKED = `Water q${'\u0F92'.repeat(40)} leeks \u202Eon the roof`;
const LONG = 'W'.repeat(200);
const MONTHLY = 'Every month on the 31st, or the last day of a shorter month, at 09:00';

const SET = {
  act: 'set',
  id: '7',
  words: 'Call the electrician',
  time: 'Wed 30 Sep 2026, 09:00',
  repeat: null,
  besideOtherText: true,
  devicesOn: 1,
  now: NOW,
};
const CHANGED = {
  act: 'changed',
  id: '8',
  words: MARKED,
  time: 'Sun 31 Jan 2027, 09:00',
  repeat: MONTHLY,
  isPaused: false,
  before: { words: MARKED.replace('leeks', 'beans'), time: 'Mon 4 Jan 2027, 09:00', repeat: null },
  now: NOW,
};
const DELETED = {
  act: 'deleted',
  id: '9',
  words: LONG,
  time: 'Mon 4 Jan 2027, 09:00',
  repeat: MONTHLY,
  now: NOW,
};

const COMING = {
  id: '7',
  words: SET.words,
  day: '2026-09-30',
  time: '09:00',
  repeat: 'none',
  weekDays: null,
  repeatWords: null,
  nextWords: SET.time,
  state: 'coming',
  dueAt: null,
  dueWords: null,
  isLate: false,
  sendResult: null,
  snoozedUntilWords: null,
  snoozeLengths: [],
  goneOnWords: null,
};

function step(id: string, tool: string, answer: object | null) {
  return {
    id,
    parentToolCallId: null,
    name: `mcp__reminders__${tool}`,
    status: answer ? 'done' : 'interrupted',
    textPosition: 'I note it.'.length,
    inputText: '{}',
    isInputCut: false,
    result: answer && JSON.stringify(answer),
    isResultCut: false,
  };
}

const STEPS = [
  step('10', 'set', SET),
  step('11', 'change', CHANGED),
  step('12', 'delete', DELETED),
  step('13', 'set', null),
];

/** The test answers for the server: one reply with four steps in a row, and replies after it. */
async function openChat(page: Page, { laterReplies = 0 } = {}) {
  const shared = { error: null, lastEventNumber: null, sendId: null, files: [], commands: [] };
  const message = { ...shared, createdAt: '2026-01-05T09:30:00.000Z', toolCalls: [] };
  const messages = [
    { ...message, id: '1', role: 'user', status: null, text: 'Remind me' },
    {
      ...message,
      id: '2',
      role: 'assistant',
      status: 'done',
      text: 'I note it.That is all.',
      toolCalls: STEPS,
    },
    ...Array.from({ length: laterReplies }, (_, index) => [
      { ...message, id: `${index * 2 + 3}`, role: 'user', status: null, text: 'And then?' },
      {
        ...message,
        id: `${index * 2 + 4}`,
        role: 'assistant',
        status: 'done',
        text: 'Water the leeks. '.repeat(40),
      },
    ]).flat(),
  ];
  await page.route('**/api/chats', (route) => route.fulfill({ json: { chats: [] } }));
  await page.route(`**/api${CHAT}`, (route) => route.fulfill({ json: { messages } }));
  await answerNoMemories(page, CHAT);
  await page.route('**/api/reminders', (route) =>
    route.fulfill({ json: { nowWords: NOW, reminders: [COMING] } }),
  );
  await page.goto(CHAT);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('.reminder-line')).toHaveCount(4);
}

function setTextSize(page: Page, size: string) {
  return page.evaluate((fontSize) => {
    document.documentElement.style.fontSize = fontSize;
  }, size);
}

function widthTooMuch(box: Locator) {
  return box.evaluate((element) => element.scrollWidth - element.clientWidth);
}

/** How many lines each time of day, and each day with its month, stands on. */
function linesOfTimes(sentence: Locator) {
  return sentence.evaluate((element) => {
    const counts: number[] = [];
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const text = texts.currentNode as Text;
      for (const match of text.data.matchAll(/\d\d:\d\d|\d{1,2}\s[A-Z][a-z]+/g)) {
        const range = document.createRange();
        range.setStart(text, match.index);
        range.setEnd(text, match.index + match[0].length);
        counts.push(new Set(Array.from(range.getClientRects(), ({ top }) => top)).size);
      }
    }
    return counts;
  });
}

const WIDTHS = [
  { width: 390, textSize: '100%' },
  { width: 320, textSize: '200%' },
  { width: 1280, textSize: '100%' },
];

for (const { width, textSize } of WIDTHS) {
  test(`the lines keep to the column, and no time breaks: ${width} px, text ${textSize}`, async ({
    page,
  }) => {
    test.skip(test.info().project.name !== 'phone', 'The test sets each width itself');
    await page.setViewportSize({ width, height: 844 });
    await openChat(page);
    await setTextSize(page, textSize);
    const lines = page.locator('.reminder-line');
    await expect(page.locator('.step-line')).toHaveCount(0);
    await expect(lines.nth(1)).toContainText('[U+202E]on the roof');
    await expect(lines.nth(3)).toHaveText('This was cut off. Check Reminders.');

    const text = await placeOf(page.locator('.reply-markdown').first());
    for (const line of await lines.all()) {
      const box = await placeOf(line);
      expect(box.left).toBeCloseTo(text.left, 0);
      expect(box.right).toBeCloseTo(text.right, 0);
      const link = await line.getByRole('link').boundingBox();
      expect(link?.height).toBeGreaterThanOrEqual(44);
      expect(link?.width).toBeGreaterThanOrEqual(44);
    }
    // The words have the whole width, also where the link would fit beside them.
    const time = page.locator('.reminder-line-time');
    const withTime = await page.locator('.remembered-line-sentence', { has: time }).all();
    expect(withTime).toHaveLength(3);
    for (const sentence of withTime) {
      const place = await placeOf(sentence);
      expect(place.right).toBeCloseTo(text.right, 0);
      await expect(sentence.locator('.reminder-line-time')).toHaveCSS('font-weight', '700');
    }
    const counts = [];
    for (const sentence of await lines.locator('.remembered-line-sentence').all()) {
      counts.push(...(await linesOfTimes(sentence)));
      expect(await widthTooMuch(sentence)).toBe(0);
    }
    expect(counts).toEqual(Array(10).fill(1));
    expect(await widthTooMuch(page.locator('.message-list'))).toBeLessThanOrEqual(0);
    expect(await widthTooMuch(page.locator('html'))).toBeLessThanOrEqual(0);
  });
}

for (const { width, textSize } of WIDTHS.slice(0, 2)) {
  test(`stacked marks stay in the box of their words: ${width} px, text ${textSize}`, async ({
    page,
  }) => {
    test.skip(test.info().project.name !== 'phone', 'The test sets each width itself');
    // High enough for every line without a scroll.
    await page.setViewportSize({ width, height: 4_000 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openChat(page);
    await setTextSize(page, textSize);
    const line = page.locator('.reminder-line').nth(1);
    const sentences = line.locator('.remembered-line-sentence');
    await expect(sentences).toHaveCount(5);
    const marks = line.locator('bdi');
    // The time, the repeat and what was the time before, and the link of the line above.
    const beside = [
      sentences.nth(1),
      sentences.nth(2),
      sentences.nth(4),
      page.locator('.reminder-line').first().getByRole('link'),
    ];
    async function pictures() {
      const shots: Buffer[] = [];
      for (const one of beside) shots.push(await one.screenshot({ animations: 'disabled' }));
      return shots;
    }
    async function setMarksShown(isShown: boolean) {
      for (const words of await marks.all()) {
        await words.evaluate(
          (element, visibility) => {
            (element as HTMLElement).style.visibility = visibility;
          },
          isShown ? 'visible' : 'hidden',
        );
      }
    }

    const withMarks = await pictures();
    await setMarksShown(false);
    const without = await pictures();
    expect(withMarks.map((shot, index) => without[index]?.equals(shot))).toEqual(
      beside.map(() => true),
    );

    // Without the clip they do cover a line, so the font stacks them and the pictures can tell.
    for (const index of [0, 3]) {
      await sentences.nth(index).evaluate((sentence) => {
        (sentence as HTMLElement).style.overflow = 'visible';
        (sentence as HTMLElement).style.clipPath = 'none';
      });
    }
    await setMarksShown(true);
    const unclipped = await pictures();
    expect(unclipped.every((shot, index) => without[index]?.equals(shot))).toBe(false);
  });
}

test('Show reminder opens its row by keyboard, and Back leads to the chat as it was', async ({
  page,
}) => {
  await openChat(page);
  const field = page.getByRole('textbox', { name: 'Message' });
  await field.fill('And the onions?');
  await page.evaluate(() => Reflect.set(window, 'isSamePage', true));
  const link = page.getByRole('link', { name: 'Show reminder' }).first();
  await link.press('Enter');
  await expect(page).toHaveURL('/reminders/7');
  await expect(page.getByRole('listitem').filter({ hasText: SET.words })).toBeFocused();
  await expect(page.getByRole('button', { name: 'Edit' })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(CHAT);
  await expect(field).toHaveValue('And the onions?');
  expect(await page.evaluate(() => Reflect.get(window, 'isSamePage'))).toBe(true);
});

for (const way of ['Back', 'Back to chat']) {
  test(`${way} leads to the link in the middle of a long chat`, async ({ page }) => {
    await openChat(page, { laterReplies: 12 });
    const list = page.locator('.message-list');
    const link = page.getByRole('link', { name: 'Show reminder' }).nth(1);
    await expect(link).not.toBeInViewport();
    await link.scrollIntoViewIfNeeded();
    await link.click();
    await expect(page).toHaveURL('/reminders/8');
    if (way === 'Back') await page.goBack();
    else
      await page
        .getByRole('link', { name: way })
        .or(page.getByRole('button', { name: way }))
        .click();
    await expect(page).toHaveURL(CHAT);
    await expect(link).toBeFocused();
    await expect(link).toBeInViewport({ ratio: 1 });
    // What is measured after the first frame does not move it away.
    await page.evaluate(() => new Promise((done) => setTimeout(done, 500)));
    await expect(link).toBeInViewport({ ratio: 1 });

    // After a reload the chat begins at its end, as one that is opened from the list.
    await page.reload();
    await expect(list).toBeVisible();
    await expect(link).not.toBeInViewport();
  });
}
