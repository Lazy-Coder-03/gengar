import { expect, type Locator, type Page } from '@playwright/test';
import { answerNoMemories, placeOf, test } from './page-test.ts';

const CHAT = '/chats/1';
const NAME = `${'Disk of the server in the cellar '.repeat(2)}${'w'.repeat(14)}`;
const TASK = `Look at every disk.\n${'Name each folder that grew since the last run. '.repeat(20)}`;
const WEEKLY = 'Every Monday, Tuesday, Wednesday, Thursday, Friday, Saturday and Sunday at 09:00';
const LIMITS = 'Haiku, at most $5.00 a month, last day Sun 31 Jan 2027';
const NOT_SHOWN = 'Words not shown here. They were set in a chat with text that is not yours.';
// Signs that stack under a letter, and a character that turns the writing direction.
const MARKED = `Look q${'\u0F92'.repeat(40)} here \u202Eon the disk`;

const MADE = {
  kind: 'made',
  id: '7',
  name: NAME,
  whenLine: WEEKLY,
  firstRunLine: 'First run Wed 30 Sep 2026, 09:00',
  limitsLine: LIMITS,
  task: TASK,
  paused: false,
  wordsNotShown: false,
};
const CHANGED = {
  kind: 'changed',
  id: '8',
  name: NAME,
  whenLine: 'Every 3 hours',
  nextRunLine: 'Next run Wed 30 Sep 2026, 09:00',
  limitsLine: LIMITS,
  task: TASK,
  before: { name: 'Disk', whenLine: WEEKLY, task: TASK.replaceAll('grew', 'shrank') },
  paused: false,
  wordsNotShown: false,
};
const DELETED = {
  kind: 'deleted',
  id: '9',
  name: NAME,
  whenLine: 'Every 3 hours',
  goneLine: 'Its runs go with it on Wed 30 Sep 2026, 09:00.',
  paused: false,
  wordsNotShown: false,
};
const { name: _, task: _task, before: _before, ...CHANGED_WITHOUT_WORDS } = CHANGED;

function step(id: string, tool: string, answer: object | null) {
  return {
    id,
    parentToolCallId: null,
    name: `mcp__loops__${tool}`,
    status: answer ? 'done' : 'interrupted',
    textPosition: 'I note it.'.length,
    inputText: '{}',
    isInputCut: false,
    result: answer && JSON.stringify(answer),
    isResultCut: false,
  };
}

type Row = {
  name: string;
  step: ReturnType<typeof step>;
  // What its line says from top to bottom.
  says: string[];
  bold: string[];
  // How many tasks are cut after six lines.
  cutTasks: number;
};

const ROWS: Row[] = [
  {
    name: 'made',
    step: step('10', 'make', MADE),
    says: [`Loop made: ${NAME}`, WEEKLY, MADE.firstRunLine, LIMITS, `Task: ${TASK}`],
    bold: [WEEKLY],
    cutTasks: 1,
  },
  {
    name: 'made beside text of others',
    step: step('11', 'make', { ...MADE, paused: true }),
    says: [
      `Loop made: ${NAME}`,
      'Paused',
      WEEKLY,
      'This chat also holds text that is not yours. Read the task, then press Resume under Loops.',
      LIMITS,
      `Task: ${TASK}`,
    ],
    bold: ['Paused', WEEKLY],
    cutTasks: 1,
  },
  {
    name: 'changed',
    step: step('12', 'change', CHANGED),
    says: [
      `Loop changed: ${NAME}`,
      'Every 3 hours',
      CHANGED.nextRunLine,
      `Task: ${TASK}`,
      'Before: Disk',
      WEEKLY,
      CHANGED.before.task,
    ],
    bold: ['Every 3 hours'],
    cutTasks: 2,
  },
  {
    name: 'changed while paused',
    step: step('13', 'change', { ...CHANGED, before: { name: 'Disk' }, paused: true }),
    says: [
      `Loop changed: ${NAME}`,
      'Every 3 hours',
      'Paused',
      'It was paused, and runs again after Resume under Loops.',
      'Before: Disk',
    ],
    bold: ['Every 3 hours', 'Paused'],
    cutTasks: 0,
  },
  {
    name: 'deleted',
    step: step('14', 'delete', DELETED),
    says: [`Loop deleted: ${NAME}`, 'Every 3 hours', DELETED.goneLine],
    bold: ['Every 3 hours'],
    cutTasks: 0,
  },
  {
    name: 'words not shown',
    step: step('15', 'change', { ...CHANGED_WITHOUT_WORDS, wordsNotShown: true }),
    says: [`Loop changed: ${NOT_SHOWN}`, 'Every 3 hours', CHANGED.nextRunLine],
    bold: ['Every 3 hours'],
    cutTasks: 0,
  },
  {
    name: 'cut off',
    step: step('16', 'make', null),
    says: ['This was cut off. Check Loops.'],
    bold: [],
    cutTasks: 0,
  },
];

/** The test answers for the server: one reply with these steps in a row, and replies after it. */
async function openChat(page: Page, steps: object[], { laterReplies = 0 } = {}) {
  const shared = { error: null, lastEventNumber: null, sendId: null, files: [], commands: [] };
  const message = { ...shared, createdAt: '2026-01-05T09:30:00.000Z', toolCalls: [] };
  const messages = [
    { ...message, id: '1', role: 'user', status: null, text: 'Watch the disk' },
    {
      ...message,
      id: '2',
      role: 'assistant',
      status: 'done',
      text: 'I note it.That is all.',
      toolCalls: steps,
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
  await page.goto(CHAT);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('.loop-line')).toHaveCount(steps.length);
  await expect(page.locator('.step-line')).toHaveCount(0);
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

/** How many lines high a cut text is, and whether more of it is there than shows. */
function heightOfCut(task: Locator) {
  return task.evaluate((element) => ({
    lines: element.clientHeight / Number.parseFloat(getComputedStyle(element).lineHeight),
    isCut: element.scrollHeight > element.clientHeight,
  }));
}

const WIDTHS = [
  { width: 390, textSize: '100%' },
  { width: 320, textSize: '200%' },
  { width: 1280, textSize: '100%' },
];

for (const row of ROWS) {
  for (const { width, textSize } of WIDTHS) {
    test(`${row.name}: ${width} px, text ${textSize}`, async ({ page }) => {
      test.skip(test.info().project.name !== 'phone', 'The test sets each width itself');
      await page.setViewportSize({ width, height: 844 });
      await openChat(page, [row.step]);
      await setTextSize(page, textSize);
      const line = page.locator('.loop-line');
      const sentences = line.locator('p');
      // Blanks that do not break and line breaks count as blanks here.
      await expect(sentences).toHaveText(row.says);

      const text = await placeOf(page.locator('.reply-markdown').first());
      const box = await placeOf(line);
      expect(box.left).toBeCloseTo(text.left, 0);
      expect(box.right).toBeCloseTo(text.right, 0);
      const isCutOff = row.name === 'cut off';
      const link = line.getByRole('link', { name: isCutOff ? 'Loops' : 'Show loop', exact: true });
      await expect(link).toHaveAttribute('href', isCutOff ? '/loops' : /^\/loops\/[789]$/);
      const linkBox = await link.boundingBox();
      expect(linkBox?.height).toBeGreaterThanOrEqual(44);
      expect(linkBox?.width).toBeGreaterThanOrEqual(44);

      for (const sentence of await sentences.all()) {
        for (const count of await linesOfTimes(sentence)) expect(count).toBe(1);
        // The link in a sentence has more to press than its word.
        if (!isCutOff) expect(await widthTooMuch(sentence)).toBe(0);
      }
      const atBold = await sentences.evaluateAll((all) =>
        all
          .filter((one) => getComputedStyle(one.lastElementChild ?? one).fontWeight === '700')
          .map(({ textContent }) => textContent),
      );
      expect(atBold).toEqual(row.bold);

      const tasks = await line.locator('.loop-line-task').all();
      expect(tasks).toHaveLength(row.cutTasks);
      for (const task of tasks) {
        const { lines, isCut } = await heightOfCut(task);
        expect(lines).toBeCloseTo(6, 1);
        expect(isCut).toBe(true);
      }
      expect(await widthTooMuch(page.locator('.message-list'))).toBeLessThanOrEqual(0);
      expect(await widthTooMuch(page.locator('html'))).toBeLessThanOrEqual(0);
    });
  }
}

// Each of its lines reads as one that the app itself could say.
const IMITATING = ['The text was checked.', 'Gengar runs it now.', LIMITS, 'Show loop'].join('\n');
const IMITATING_BEFORE = ['Look.', 'Every 3 hours', 'Nothing was changed.'].join('\n');

/** How far from the left edge of the whole line each row of these words begins. */
function startsOfRows(words: Locator) {
  return words.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const edge = element.closest('.loop-line')?.getBoundingClientRect().left ?? 0;
    return Array.from(range.getClientRects())
      .filter(({ width }) => width > 0)
      .map(({ left }) => left - edge);
  });
}

for (const { width, textSize } of WIDTHS) {
  test(`no line of a task passes for one of the app: ${width} px, text ${textSize}`, async ({
    page,
  }) => {
    test.skip(test.info().project.name !== 'phone', 'The test sets each width itself');
    await page.setViewportSize({ width, height: 844 });
    const before = { task: IMITATING_BEFORE };
    const answers = [{ ...CHANGED, task: IMITATING, before }, CHANGED];
    await openChat(
      page,
      answers.map((answer, index) => step(`${index + 10}`, 'change', answer)),
    );
    await setTextSize(page, textSize);
    const line = page.locator('.loop-line');
    const tasks = line.locator('.loop-line-task');
    await expect(tasks).toHaveCount(4);
    for (const task of await tasks.all()) {
      await expect(task).toHaveCSS('border-left-width', '1px');
      // All of them stand behind the line, the word Task too.
      for (const start of await startsOfRows(task)) expect(start).toBeGreaterThanOrEqual(13);
    }
    // The words of the app begin at the edge.
    const ofApp = line.locator('p').filter({ hasNot: page.locator('.loop-line-task') });
    for (const words of await ofApp.all()) {
      expect(Math.min(...(await startsOfRows(words)))).toBeCloseTo(0, 0);
    }
    // The long one is still cut after six lines, with the line beside it.
    for (const task of [tasks.nth(2), tasks.nth(3)]) {
      const { lines, isCut } = await heightOfCut(task);
      expect(lines).toBeCloseTo(6, 1);
      expect(isCut).toBe(true);
    }
  });
}

test('lines in a row are not folded, and each has its link', async ({ page }) => {
  await openChat(
    page,
    ROWS.map((row) => row.step),
  );
  await expect(page.getByRole('link', { name: 'Show loop' })).toHaveCount(6);
});

test('markup in a task is text', async ({ page }) => {
  const task = '<img src="/x.png" alt="x"> <b>Look</b> **here** [all](/loops) &amp; \u202Eon';
  const name = '<a href="/loops">Disk</a>';
  await openChat(page, [step('10', 'make', { ...MADE, name, task })]);
  const line = page.locator('.loop-line');
  const shown = task.replace('\u202E', '[U+202E]');
  await expect(line.locator('bdi')).toHaveText([name, shown]);
  await expect(line.locator('bdi *')).toHaveCount(0);
  await expect(line.locator('img, b')).toHaveCount(0);
  await expect(line.getByRole('link')).toHaveCount(1);
  for (const words of await line.locator('bdi').all()) {
    await expect(words).toHaveAttribute('translate', 'no');
  }
});

for (const { width, textSize } of WIDTHS.slice(0, 2)) {
  test(`stacked marks stay in the box of their words: ${width} px, text ${textSize}`, async ({
    page,
  }) => {
    test.skip(test.info().project.name !== 'phone', 'The test sets each width itself');
    // High enough for every line without a scroll.
    await page.setViewportSize({ width, height: 4_000 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const before = { name: MARKED, whenLine: WEEKLY, task: MARKED };
    await openChat(page, [
      step('10', 'change', { ...CHANGED, name: MARKED, task: MARKED, before }),
    ]);
    await setTextSize(page, textSize);
    const line = page.locator('.loop-line');
    const sentences = line.locator('.remembered-line-sentence');
    await expect(sentences).toHaveCount(7);
    const marks = line.locator('bdi');
    // The when, the next run, the when before, and the link.
    const beside = [
      sentences.nth(1),
      sentences.nth(2),
      sentences.nth(5),
      line.getByRole('link', { name: 'Show loop' }),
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

    // Without the clips they do cover a line, so the font stacks them and the pictures can tell.
    await line.locator('.remembered-line-sentence, .loop-line-task').evaluateAll((boxes) => {
      for (const box of boxes) {
        (box as HTMLElement).style.overflow = 'visible';
        (box as HTMLElement).style.clipPath = 'none';
      }
    });
    await setMarksShown(true);
    const unclipped = await pictures();
    expect(unclipped.every((shot, index) => without[index]?.equals(shot))).toBe(false);
  });
}

const LOOP = {
  id: '7',
  name: NAME,
  part: 'coming_up',
  state: 'coming_up',
  pauseReason: null,
  stateLine: 'Next run Wed 30 Sep 2026, 09:00',
  pausedLine: null,
  lastLine: 'No run yet',
  costLine: '$0.00 of $5.00 this month',
  waitingRunId: null,
  runningRunId: null,
  unreadRunId: null,
  isLastLineUnread: false,
  task: TASK,
  when: { kind: 'times', timeOfDay: '09:00', repeat: 'week', weekDays: [1, 2, 3, 4, 5, 6, 7] },
  model: 'haiku',
  monthLimitUsd: 5,
  monthUsedUsd: 0.42,
  lastDay: '2027-01-31',
  version: 1,
  madeBesideOtherText: false,
  whenLine: WEEKLY,
  monthLine: '$0.00 of $5.00',
  totalLine: '$0.00',
  lastDayLine: 'Sun 31 Jan 2027',
  saidLast: null,
};

/** The test answers for the server: every loop is this one, and has not run yet. */
async function answerLoops(page: Page) {
  await page.route('**/api/loops/**', (route) => {
    const { pathname } = new URL(route.request().url());
    const json = pathname.endsWith('/runs') ? { runs: [], hasMore: false } : { loop: LOOP };
    return route.fulfill({ json });
  });
}

test('Show loop keeps what is typed in the message box', async ({ page }) => {
  await answerLoops(page);
  await openChat(page, [step('10', 'make', MADE)]);
  const field = page.getByRole('textbox', { name: 'Message' });
  await field.fill('And the cellar?');
  await page.evaluate(() => Reflect.set(window, 'isSamePage', true));
  await page.getByRole('link', { name: 'Show loop' }).press('Enter');
  await expect(page).toHaveURL('/loops/7');
  const region = page.getByRole('group', { name: 'Loop' });
  await expect(region.getByRole('heading', { level: 2 }).first()).toHaveText(NAME);
  await expect(region).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(CHAT);
  await expect(field).toHaveValue('And the cellar?');
  expect(await page.evaluate(() => Reflect.get(window, 'isSamePage'))).toBe(true);
});

for (const way of ['Back', 'Back to chat']) {
  test(`${way} leads to the link in the middle of a long chat`, async ({ page }) => {
    await answerLoops(page);
    await openChat(page, [step('10', 'make', MADE), step('12', 'change', CHANGED)], {
      laterReplies: 12,
    });
    const link = page.getByRole('link', { name: 'Show loop' }).nth(1);
    await expect(link).not.toBeInViewport();
    await link.scrollIntoViewIfNeeded();
    await link.click();
    await expect(page).toHaveURL('/loops/8');
    if (way === 'Back') await page.goBack();
    else
      await page
        .getByRole('link', { name: way })
        .or(page.getByRole('button', { name: way }))
        .click();
    await expect(page).toHaveURL(CHAT);
    await expect(link).toBeFocused();
    await expect(link).toBeInViewport({ ratio: 1 });
  });
}
