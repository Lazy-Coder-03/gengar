import { expect, type Locator, type Page } from '@playwright/test';
import { placeOf, REPLY_TIMEOUT, test } from './page-test.ts';

const LOOP = '/loops/3';
const NAME = `${'Disk of the server in the cellar '.repeat(2)}W\u202Eover${'w'.repeat(20)}`;
const TASK = `Look at every disk.\n${'Name each folder that grew since the last run. '.repeat(40)}`;
const SAID = `The disk is 91 % full ${'W'.repeat(170)}`;
const WAITS = 'A command waits for your answer. No run starts before that.';
const WARNING = 'This task was set beside text that is not yours. Read it before you press Resume.';

const waits = {
  id: '3',
  name: NAME,
  part: 'for_you',
  state: 'waiting',
  pauseReason: 'owner',
  stateLine: WAITS,
  pausedLine: 'Paused by you',
  lastLine: 'No run yet',
  costLine: '$0.42 of $5.00 this month',
  waitingRunId: '9',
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
  whenLine: 'Every Monday, Tuesday, Wednesday, Thursday, Friday, Saturday and Sunday at 09:00',
  monthLine: '$0.42 of $5.00',
  totalLine: '$1,234.56',
  lastDayLine: 'Sun 31 Jan 2027',
  saidLast: { runId: '9', timeLine: 'Fri 1 Jan 2027, 09:00', words: SAID },
};

/** The first one said as much as a run can, and the others nothing. */
function runRows(first: number, count: number) {
  return Array.from({ length: count }, (_, place) => ({
    id: String(first - place),
    timeLine: 'Wed 30 Sep 2026, 09:00',
    state: 'ended',
    result: 'said',
    resultLine: place === 0 ? SAID : 'Nothing to say',
    costLine: 'about $0.03',
  }));
}

const waitingRun = {
  id: '901',
  timeLine: 'Fri 1 Jan 2027, 09:00',
  state: 'waiting',
  result: null,
  resultLine: 'A command waits for your answer',
  costLine: null,
};

type Answers = { loop?: object; runs?: object; older?: object };

/** The test answers for the server: the loop and its runs. */
async function answerLoop(
  page: Page,
  {
    loop = waits,
    runs = { runs: [waitingRun, ...runRows(900, 2)], hasMore: false },
    older = { runs: [], hasMore: false },
  }: Answers = {},
) {
  await page.route('**/api/loops/**', async (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname !== '/api/loops/3/runs') return route.fulfill({ json: { loop } });
    return route.fulfill({ json: searchParams.has('before') ? older : runs });
  });
}

/** What scrolls under the bar. */
function region(page: Page) {
  return page.locator('main').getByRole('group', { name: 'Loop' });
}

/** The pause after what was read has moved the rows. */
async function waitForPause(page: Page) {
  await page.waitForTimeout(500);
}

/** As the text size of the browser's settings does it: every size of the page is in rem. */
async function setTextSize(page: Page, size: string) {
  await page.evaluate((value) => {
    document.documentElement.style.fontSize = value;
  }, size);
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Nothing is drawn for ${locator}`);
  return box;
}

/** Each control and line of the page is in the window, and no box is cut but those that are meant. */
function faults(page: Page) {
  return region(page).evaluate((scroller) => {
    const found: string[] = [];
    for (const part of scroller.querySelectorAll('button, a, h2, dt, dd, p')) {
      const name = `${part.tagName} ${part.textContent?.slice(0, 20)}`;
      const { left, right } = part.getBoundingClientRect();
      if (left < 0 || right > innerWidth) found.push(`${name} leaves the window`);
      if (part.scrollWidth > part.clientWidth + 1 && getComputedStyle(part).display !== 'inline') {
        found.push(`${name} is cut`);
      }
    }
    if (scroller.scrollWidth > scroller.clientWidth) found.push('it scrolls sideways');
    return found;
  });
}

/** How far its leftmost row begins from the edge that the words of the page begin at. */
function startOfTask(task: Locator) {
  return task.evaluate((box) => {
    const range = document.createRange();
    range.selectNodeContents(box.querySelector('.memory-text') ?? box);
    const rows = Array.from(range.getClientRects()).filter(({ width }) => width > 0);
    return Math.min(...rows.map(({ left }) => left)) - box.getBoundingClientRect().left;
  });
}

const WIDTHS = [
  { width: 390, height: 844, textSize: '100%' },
  { width: 1280, height: 800, textSize: '100%' },
  { width: 320, height: 640, textSize: '200%' },
];

for (const { width, height, textSize } of WIDTHS) {
  test(`a loop that waits, at ${width} px with text at ${textSize}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await answerLoop(page);
    await page.goto(LOOP);
    await setTextSize(page, textSize);
    const name = region(page).getByRole('heading', { level: 2 }).first();
    await expect(name).toContainText('W[U+202E]over');
    await expect(region(page).getByText(WAITS)).toBeVisible();
    await expect(region(page).getByText('Paused by you')).toBeVisible();
    await expect(region(page).getByRole('link')).toHaveCount(3);
    expect(await faults(page)).toEqual([]);

    const command = region(page).getByRole('button', { name: 'Show command' });
    const { width: wide, height: high } = await boxOf(command);
    expect(wide).toBeGreaterThanOrEqual(104);
    expect(high).toBeGreaterThanOrEqual(48);
    // Filled in the colour of what leads on.
    await expect(command).toHaveCSS('background-color', 'rgb(184, 150, 244)');

    // Six lines of the task, until it is asked for whole.
    const task = region(page).locator('.one-loop-task');
    const lineHeight = await task.evaluate((one) =>
      Number.parseFloat(getComputedStyle(one).lineHeight),
    );
    expect((await boxOf(task)).height).toBeCloseTo(6 * lineHeight, 0);
    // Behind a line of its own, so that none of it reads as the words of the page.
    expect(await startOfTask(task)).toBeCloseTo(13, 0);
    const showAll = region(page).getByRole('button', { name: 'Show all of it' });
    await waitForPause(page);
    await showAll.click();
    await expect(showAll).toHaveCount(0);
    await expect(task).toBeFocused();
    expect((await boxOf(task)).height).toBeGreaterThan(7 * lineHeight);
    expect(await startOfTask(task)).toBeCloseTo(13, 0);
    expect(await faults(page)).toEqual([]);

    // The run that waits is amber, with the mark.
    const waiting = region(page).getByRole('link').first();
    await expect(waiting.getByText(waitingRun.resultLine)).toHaveCSS('color', 'rgb(247, 197, 92)');
    await expect(waiting.locator('svg')).toBeVisible();

    // A run: its time, then its cost at the right end, or under the time where there is no room.
    const row = region(page).getByRole('link').nth(1);
    await row.scrollIntoViewIfNeeded();
    const time = await boxOf(row.getByText('Wed 30 Sep 2026, 09:00'));
    const cost = await boxOf(row.getByText('about $0.03'));
    const words = await boxOf(row.locator('bdi'));
    if (textSize === '200%') {
      expect(cost.y).toBeGreaterThanOrEqual(time.y + time.height - 1);
      expect(cost.x).toBeCloseTo(time.x, 0);
    } else {
      expect(cost.y).toBeCloseTo(time.y, 0);
      expect(cost.x + cost.width).toBeCloseTo((await boxOf(name)).x + (await boxOf(name)).width, 0);
    }
    expect(words.y).toBeGreaterThanOrEqual(cost.y + cost.height - 1);
    // Three lines of what it said, at most.
    const wordsLine = await row
      .locator('bdi')
      .evaluate((one) => Number.parseFloat(getComputedStyle(one).lineHeight));
    expect(words.height).toBeCloseTo(3 * wordsLine, 0);

    const column = await boxOf(region(page).locator('.one-loop'));
    expect(column.width).toBeLessThanOrEqual(632);
    await command.click();
    await expect(page).toHaveURL('/loops/3/9');
  });
}

test('what it said last', async ({ page }) => {
  await answerLoop(page);
  await page.goto(LOOP);
  await expect(region(page).getByRole('heading', { name: 'What it said last' })).toBeVisible();
  await expect(region(page).getByText(SAID).first()).toBeVisible();
  await waitForPause(page);
  await region(page).getByRole('button', { name: 'Read it' }).click();
  await expect(page).toHaveURL('/loops/3/9');
});

const madeBesideOtherText = {
  ...waits,
  part: 'paused',
  state: 'paused',
  pauseReason: 'other_text',
  stateLine: 'Paused until you press Resume.',
  pausedLine: null,
  waitingRunId: null,
  madeBesideOtherText: true,
};

test('the task beside text of others', async ({ page }) => {
  await answerLoop(page, { loop: madeBesideOtherText });
  await page.goto(LOOP);
  const warning = region(page).getByText(WARNING);
  await expect(warning).toBeVisible();
  const task = region(page).locator('.one-loop-task');
  await expect(region(page).getByRole('button', { name: 'Show all of it' })).toHaveCount(0);
  expect(await task.evaluate((one) => one.scrollHeight - one.clientHeight)).toBeLessThanOrEqual(0);
  await expect(task).toContainText('Name each folder that grew since the last run.');
  // Its line breaks are kept.
  await expect(task.locator('bdi')).toHaveCSS('white-space', 'pre-wrap');
  expect((await placeOf(warning)).bottom).toBeLessThanOrEqual((await boxOf(task)).y);
});

test("marks stacked on a letter stay inside the task's box", async ({ page }) => {
  const marked = `o${'\u0301'.repeat(70)}`;
  const task = `${marked} is the first letter.\nThe last one is ${marked}`;
  await answerLoop(page, { loop: { ...madeBesideOtherText, task } });
  await page.goto(LOOP);
  const box = region(page).locator('.one-loop-task');
  await expect(box).toContainText('is the first letter.');
  // The page fades in, and the pictures below would differ by that alone.
  await page.evaluate(() => Promise.all(document.getAnimations().map((one) => one.finished)));
  // The pictures are of what is in the window.
  await box.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  const warning = await boxOf(region(page).getByText(WARNING));
  const drawn = await boxOf(box);
  expect(warning.y + warning.height).toBeLessThanOrEqual(drawn.y);

  // What is over the box and under it is the same with the task and without it.
  // Whole pixels outside the box, whose edges can lie within one.
  const top = Math.floor(drawn.y);
  const over = { x: drawn.x, y: warning.y, width: drawn.width, height: top - warning.y };
  const under = {
    x: drawn.x,
    y: Math.ceil(drawn.y + drawn.height),
    width: drawn.width,
    height: 40,
  };
  const withTask = await page.screenshot({ clip: over });
  const belowWithTask = await page.screenshot({ clip: under });
  await box.evaluate((element) => {
    element.style.visibility = 'hidden';
  });
  expect(withTask.equals(await page.screenshot({ clip: over }))).toBe(true);
  expect(belowWithTask.equals(await page.screenshot({ clip: under }))).toBe(true);
});

test('show 100 more', async ({ page }) => {
  await answerLoop(page, {
    runs: { runs: runRows(900, 100), hasMore: true },
    older: { runs: runRows(800, 100), hasMore: false },
  });
  await page.goto(LOOP);
  await expect(region(page).getByRole('link')).toHaveCount(100);
  const more = region(page).getByRole('button', { name: 'Show 100 more' });
  const asked = page.waitForRequest('**/api/loops/3/runs?before=801');
  await waitForPause(page);
  await more.click();
  await asked;
  await expect(region(page).getByRole('link')).toHaveCount(200);
  await expect(more).toHaveCount(0);
  // The button is gone, and the focus is on the first of the runs that it brought.
  await expect(region(page).getByRole('link').nth(100)).toBeFocused();
  expect(await faults(page)).toEqual([]);
});

test('a press just after a read has moved the rows opens no run', async ({ page }) => {
  const quiet = { ...waits, state: 'coming_up', stateLine: 'Next run Fri 1 Jan 2027, 12:00' };
  let loop: object = { ...quiet, waitingRunId: null, saidLast: null };
  await page.route('**/api/loops/**', (route) => {
    const isRuns = new URL(route.request().url()).pathname === '/api/loops/3/runs';
    return route.fulfill({ json: isRuns ? { runs: runRows(900, 30), hasMore: false } : { loop } });
  });
  // Tall enough that nothing is scrolled: below the top, Chrome itself holds the rows in place.
  await page.setViewportSize({ width: page.viewportSize()?.width ?? 390, height: 2000 });
  await page.goto(LOOP);
  const aimed = region(page).getByRole('link').nth(8);
  await expect(aimed).toBeInViewport();
  const { x, y, height } = await boxOf(aimed);
  // The press comes in the frame in which the words of the last run stand above the rows.
  await region(page).evaluate(
    (scroller, place) => {
      const pressed = new Promise((resolve) => {
        const watcher = new MutationObserver(() => {
          if (!scroller.textContent?.includes('What it said last')) return;
          watcher.disconnect();
          const under = document.elementFromPoint(place.x, place.y)?.closest('a');
          under?.click();
          resolve(under?.getAttribute('href'));
        });
        watcher.observe(scroller, { childList: true, subtree: true });
      });
      Reflect.set(window, 'pressed', pressed);
    },
    { x: x + 20, y: y + height / 2 },
  );
  loop = { ...quiet, waitingRunId: null };
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  // Another run than the one that was aimed at.
  const pressed = await page.evaluate(() => Reflect.get(window, 'pressed'));
  expect(pressed).toMatch(/^\/loops\/3\/\d+$/);
  expect(pressed).not.toBe(`${LOOP}/892`);
  await waitForPause(page);
  await expect(page).toHaveURL(LOOP);
  await aimed.click();
  await expect(page).toHaveURL(`${LOOP}/892`);
});

test('skip link and focus', async ({ page }) => {
  await answerLoop(page);
  await page.goto(LOOP);
  await expect(region(page).getByRole('link')).toHaveCount(3);
  await expect(region(page)).toBeFocused();
  await expect(page.locator('main :focus-visible')).toHaveCount(0);

  const buttons = [
    'All loops',
    'Show command',
    'Read it',
    'Show all of it',
    'Edit',
    'Resume',
    'Delete',
  ];
  for (const name of buttons) {
    await page.keyboard.press('Tab');
    await expect(region(page).getByRole('button', { name })).toBeFocused();
    await expect(page.locator('main :focus-visible')).toHaveCount(1);
  }
  await page.keyboard.press('Tab');
  await expect(region(page).getByRole('link').first()).toBeFocused();

  // The link stands before the chat list, which only a wide page has beside the loop.
  await page.setViewportSize({ width: 1280, height: 800 });
  const skip = page.getByRole('link', { name: 'Skip to the loop' });
  await skip.focus();
  await expect(skip).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(region(page)).toBeFocused();
  await expect(page).toHaveURL(LOOP);
});

test('the title', async ({ page }) => {
  await answerLoop(page);
  await page.goto('/');
  await expect(page).toHaveTitle('Gengar');
  await page.evaluate((to) => {
    history.pushState(null, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, LOOP);
  await expect(page).toHaveTitle('Loop – Gengar', REPLY_TIMEOUT);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Reminders and loops');
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to chat' }).click();
  await expect(page).not.toHaveURL(LOOP);
  await expect(page).toHaveTitle('Gengar');
});
