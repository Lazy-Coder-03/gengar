import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './page-test.ts';

const WIDTHS = [
  { width: 390, height: 844, textSize: '100%' },
  { width: 1280, height: 800, textSize: '100%' },
  { width: 320, height: 640, textSize: '200%' },
];
type Width = (typeof WIDTHS)[number];

const LINE = '$3.10 of $50.00 used this month. The next month starts on Mon 1 Feb 2027.';

const coming = {
  part: 'coming_up',
  state: 'coming_up',
  pauseReason: null as string | null,
  stateLine: 'Next run Fri 1 Jan 2027, 12:00',
  pausedLine: null as string | null,
  lastLine: 'Fri 1 Jan 2027, 09:00: nothing to say',
  costLine: '$0.42 of $5.00 this month',
  waitingRunId: null as string | null,
  runningRunId: null as string | null,
  unreadRunId: null as string | null,
  isLastLineUnread: false,
};
const LOOPS = [
  {
    ...coming,
    id: '1',
    name: `${'Disk of the server in the cellar '.repeat(2)}and W\u202Eover`,
    part: 'for_you',
    state: 'waiting',
    stateLine: 'A command waits for your answer. No run starts before that.',
    pausedLine: 'Paused by you',
    waitingRunId: '4',
  },
  {
    ...coming,
    id: '2',
    name: 'W'.repeat(80),
    part: 'for_you',
    lastLine: `Fri 1 Jan 2027, 09:00: ${'The disk is almost full. '.repeat(6)}${'V'.repeat(60)}`,
    unreadRunId: '5',
    isLastLineUnread: true,
  },
  {
    ...coming,
    id: '3',
    // Marks stacked on one letter reach far over their line.
    name: `Water the pla${'\u0301'.repeat(60)}nts`,
    state: 'at_limit',
    stateLine: 'All loops are at their limit of $50.00. Goes on Mon 1 Feb 2027.',
  },
  {
    ...coming,
    id: '4',
    name: 'Back up the photos',
    part: 'paused',
    state: 'paused',
    pauseReason: 'failures',
    stateLine: 'Paused: 3 runs in a row failed.',
  },
  {
    ...coming,
    id: '5',
    name: 'Look at the mail',
    part: 'ended',
    state: 'ended',
    stateLine: 'Ended, its last day was Sun 31 Jan 2027',
    costLine: '$1.87 in all',
  },
  {
    ...coming,
    id: '6',
    name: 'Count the leeks',
    part: 'deleted',
    state: 'deleted',
    stateLine: 'Deleted. Gone with its runs on Fri 8 Jan 2027, 10:20',
    costLine: '$0.00 in all',
  },
];

const loop = {
  ...LOOPS[5],
  id: '9',
  name: 'Free disk space',
  part: 'coming_up',
  state: 'coming_up',
  stateLine: 'Next run Fri 1 Jan 2027, 12:00',
  task: 'Say how full the disk is.',
  when: { kind: 'interval', minutes: 180 },
  model: 'haiku',
  monthLimitUsd: 5,
  monthUsedUsd: 0.42,
  lastDay: '2027-01-31',
  version: 1,
  madeBesideOtherText: false,
  whenLine: 'Every 3 hours',
  monthLine: '$0.00 of $5.00',
  totalLine: '$0.00',
  lastDayLine: 'Sun 31 Jan 2027',
  saidLast: null,
};

/** The test answers for the server, which keeps what is made and saved. */
async function answerLoops(page: Page, loops = LOOPS) {
  const server = { loops: [...loops], limitUsd: 50, made: [] as unknown[] };
  await page.route('**/api/loops**', (route) => {
    const request = route.request();
    const { pathname: path } = new URL(request.url());
    if (path === '/api/loops/limit') {
      server.limitUsd = request.postDataJSON().usd;
      return route.fulfill({ status: 204 });
    }
    if (path === '/api/loops/9/runs') return route.fulfill({ json: { runs: [], hasMore: false } });
    if (path === '/api/loops/9') return route.fulfill({ json: { loop } });
    if (request.method() === 'POST') {
      server.made.push(request.postDataJSON());
      return route.fulfill({ json: { loop } });
    }
    const line = LINE.replace('50.00', `${server.limitUsd}.00`);
    const all = { usedUsd: 3.1, limitUsd: server.limitUsd, line };
    return route.fulfill({
      json: { loops: server.loops, all, zoneLine: 'Times are Kolkata time.' },
    });
  });
  await page.route('**/api/push**', (route) => route.fulfill({ status: 404, json: {} }));
  return server;
}

/** What scrolls under the bar. */
function region(page: Page) {
  return page.locator('main').getByRole('group', { name: 'Loops' });
}

/** Without the two views in the row over them. */
function rows(page: Page) {
  return region(page).getByRole('listitem').getByRole('link');
}

function button(page: Page, name: string) {
  return region(page).getByRole('button', { name, exact: true });
}

function statusLine(page: Page) {
  return page.locator('.frame > p[role="status"]');
}

/** The pause after the page or the form came, or after its buttons moved. */
async function waitForPause(page: Page) {
  await page.waitForTimeout(500);
}

/** With the text size of the browser's settings: every size of the page is in rem. */
async function openLoops(page: Page, { width, height, textSize }: Width) {
  await page.setViewportSize({ width, height });
  await page.goto('/loops');
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = size;
  }, textSize);
  await expect(region(page).getByRole('heading', { name: 'Limit for all loops' })).toBeVisible();
  await waitForPause(page);
}

/** Every part stands in the column and whole, and the page does not move sideways. */
function faults(page: Page) {
  return region(page).evaluate((scroller) => {
    const found: string[] = [];
    if (scroller.scrollWidth > scroller.clientWidth) found.push('the page moves sideways');
    const edges = scroller.getBoundingClientRect();
    for (const part of scroller.querySelectorAll<HTMLElement>('a, button, h2, p, input, label')) {
      if (part.closest('[hidden]')) continue;
      const name = `${part.tagName} ${part.textContent?.slice(0, 24)}`;
      const { left, right, height } = part.getBoundingClientRect();
      if (left < edges.left - 1 || right > edges.right + 1) found.push(`${name} leaves the page`);
      if (part.scrollWidth > part.clientWidth + 1) found.push(`${name} is cut`);
      if (part.matches('a, button, input') && height < 44) found.push(`${name} is ${height} high`);
    }
    return found;
  });
}

function boxOf(locator: Locator) {
  return locator.evaluate((element) => element.getBoundingClientRect().toJSON());
}

for (const size of WIDTHS) {
  const label = `${size.width} px, ${size.textSize}`;
  test(`the parts, ${label}`, async ({ page }) => {
    await answerLoops(page);
    await openLoops(page, size);
    expect(await region(page).getByRole('heading', { level: 2 }).allTextContents()).toEqual([
      'For you',
      'Coming up',
      'Paused',
      'Ended',
      'Deleted in the last 7 days',
      'Limit for all loops',
      'Notifications',
    ]);
    await expect(rows(page)).toHaveCount(6);
    expect(await faults(page)).toEqual([]);
    // No name and no last result takes more than three lines.
    const tall = await region(page).evaluate((scroller) =>
      [...scroller.querySelectorAll<HTMLElement>('.loop-row-name, .loop-row-last')]
        .filter(
          (part) => part.clientHeight > 3.2 * Number.parseFloat(getComputedStyle(part).lineHeight),
        )
        .map((part) => part.textContent),
    );
    expect(tall).toEqual([]);
    const colour = (selector: string) =>
      region(page)
        .locator(selector)
        .first()
        .evaluate((element) => getComputedStyle(element).color);
    expect(await colour('.loop-row-state[data-danger]')).not.toBe(await colour('.loop-row-cost'));
    expect(await colour('.loop-row-last[data-unread]')).toBe(await colour('.loop-row-name'));
  });

  test(`the empty list and the limit, ${label}`, async ({ page }) => {
    await answerLoops(page, []);
    await openLoops(page, size);
    await expect(region(page).getByText('No loops yet.')).toBeVisible();
    await button(page, 'Change').click();
    await expect(region(page).getByLabel('Dollars a month for all loops')).toBeFocused();
    expect(await faults(page)).toEqual([]);
  });
}

test('skip link and focus', async ({ page }) => {
  await answerLoops(page);
  await openLoops(page, { width: 390, height: 844, textSize: '100%' });
  await expect(region(page)).toBeFocused();
  for (const view of ['Reminders', 'Loops']) {
    await page.keyboard.press('Tab');
    await expect(region(page).getByRole('link', { name: view, exact: true })).toBeFocused();
  }
  await page.keyboard.press('Tab');
  await expect(button(page, 'New loop')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(rows(page).first()).toBeFocused();

  // The link stands before the chat list, which only a wide page has beside the loops.
  await page.setViewportSize({ width: 1280, height: 800 });
  const skip = page.getByRole('link', { name: 'Skip to the loops' });
  await skip.focus();
  await expect(skip).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(region(page)).toBeFocused();
  await expect(page).toHaveURL(/\/loops$/);

  // Back from a loop, the row has the focus and stands where it stood.
  await page.setViewportSize({ width: 390, height: 500 });
  const row = region(page).getByRole('link', { name: 'Look at the mail' });
  await row.scrollIntoViewIfNeeded();
  await waitForPause(page);
  const before = await boxOf(row);
  await row.press('Enter');
  await expect(page).toHaveURL(/\/loops\/5$/);
  await page.goBack();
  await expect(row).toBeFocused();
  expect((await boxOf(row)).top).toBeCloseTo(before.top, 0);
});

test('the title', async ({ page }) => {
  await answerLoops(page);
  await openLoops(page, { width: 390, height: 844, textSize: '100%' });
  await expect(page).toHaveTitle('Loops – Gengar');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Reminders and loops');
  await expect(page.getByRole('button', { name: 'Back to chat' })).toBeVisible();
});

for (const size of WIDTHS.slice(0, 2)) {
  test(`no row that takes the focus is under a failed read, ${size.width} px`, async ({ page }) => {
    const server = await answerLoops(page);
    // Every look at the page from here on fails to read.
    await openLoops(page, size);
    await page.route('**/api/loops', (route) => route.fulfill({ status: 500, json: {} }));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const notice = region(page).locator('.all-memories-notice');
    await expect(notice).toContainText('The loops did not load.');
    expect(server.loops).toHaveLength(6);

    await button(page, 'Change').focus();
    for (let index = 5; index >= 0; index -= 1) {
      await page.keyboard.press('Shift+Tab');
      await expect(rows(page).nth(index)).toBeFocused();
      const under = (await boxOf(notice)).bottom;
      expect((await boxOf(rows(page).nth(index))).top).toBeGreaterThanOrEqual(under);
    }
  });
}

test('a new loop', async ({ page }) => {
  const server = await answerLoops(page);
  await openLoops(page, { width: 390, height: 844, textSize: '100%' });
  await button(page, 'New loop').click();
  const name = region(page).getByLabel('Name', { exact: true });
  await expect(name).toBeFocused();
  await expect(rows(page)).toHaveCount(0);

  // Escape brings the list back, with the focus on New loop.
  await page.keyboard.press('Escape');
  await expect(button(page, 'New loop')).toBeFocused();
  await expect(rows(page)).toHaveCount(6);

  await waitForPause(page);
  await button(page, 'New loop').click();
  await name.fill('Free disk space');
  await region(page).getByLabel('Task', { exact: true }).fill('Say how full the disk is.');
  await waitForPause(page);
  await button(page, 'Start loop').click();
  await expect(page).toHaveURL(/\/loops\/9$/);
  await expect(statusLine(page)).toHaveText('Loop started: Free disk space');
  await expect(page.getByRole('group', { name: 'Loop', exact: true })).toBeFocused();
  expect(server.made).toHaveLength(1);
  await page.goBack();
  await expect(page).toHaveURL(/\/loops$/);
  await expect(rows(page)).toHaveCount(6);
  await expect(page.getByRole('form')).toHaveCount(0);
});

test('the limit for all loops', async ({ page }) => {
  const server = await answerLoops(page, []);
  await openLoops(page, { width: 390, height: 844, textSize: '100%' });
  await button(page, 'Change').click();
  const dollars = region(page).getByLabel('Dollars a month for all loops');
  await expect(dollars).toBeFocused();
  await dollars.fill('30');
  await waitForPause(page);
  await button(page, 'Save').click();
  await expect(region(page).getByText(LINE.replace('50.00', '30.00'))).toBeVisible();
  await expect(statusLine(page)).toHaveText('Saved.');
  await expect(button(page, 'Change')).toBeFocused();
  expect(server.limitUsd).toBe(30);
});
