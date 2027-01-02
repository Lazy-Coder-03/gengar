import { expect, type Locator, type Page } from '@playwright/test';
import { createDatabasePool } from '../server/src/database.ts';
import { createStore } from '../server/src/store.ts';
import { makeChat, placeOf, REPLY_TIMEOUT, test, WHOLE_REPLY } from './page-test.ts';

const WIDTHS = [
  { width: 390, height: 844, textSize: '100%' },
  { width: 1280, height: 800, textSize: '100%' },
  { width: 320, height: 640, textSize: '200%' },
];
type Width = (typeof WIDTHS)[number];
type View = 'Reminders' | 'Loops';

const TITLE = 'Reminders and loops';

const reminder = {
  id: '1',
  words: 'Water the plants',
  day: '2027-01-04',
  time: '09:00',
  repeat: 'none',
  weekDays: null,
  repeatWords: null,
  nextWords: 'Mon 4 Jan 2027, 09:00',
  state: 'coming',
  dueAt: null,
  dueWords: null,
  isLate: false,
  sendResult: null,
  snoozedUntilWords: null,
  snoozeLengths: [],
  goneOnWords: null,
  madeBesideOtherText: false,
};
const loopRow = {
  id: '3',
  name: 'Free disk space',
  part: 'coming_up',
  state: 'coming_up',
  pauseReason: null,
  stateLine: 'Next run Fri 1 Jan 2027, 12:00',
  pausedLine: null,
  lastLine: 'Fri 1 Jan 2027, 09:00: nothing to say',
  costLine: '$0.42 of $5.00 this month',
  waitingRunId: null,
  runningRunId: null,
  unreadRunId: null,
  isLastLineUnread: false,
};
const loop = {
  ...loopRow,
  task: 'Say how full the disk is.',
  when: { kind: 'interval', minutes: 180 },
  model: 'haiku',
  monthLimitUsd: 5,
  monthUsedUsd: 0.42,
  lastDay: '2027-01-31',
  version: 1,
  madeBesideOtherText: false,
  whenLine: 'Every 3 hours',
  monthLine: '$0.42 of $5.00',
  totalLine: '$0.42',
  lastDayLine: 'Sun 31 Jan 2027',
  saidLast: null,
};
const runRow = {
  id: '9',
  timeLine: 'Fri 1 Jan 2027, 09:00',
  state: 'ended',
  result: 'nothing',
  resultLine: 'Nothing to say',
  costLine: '$0.01',
};
const run = {
  chatId: '999999',
  markerLine: 'Run of Fri 1 Jan 2027, 09:00',
  state: 'ended',
  result: 'nothing',
  statusLine: 'Nothing to say.',
  costLine: '$0.01',
};

/** The test answers for the server, with this many of each. */
async function answer(page: Page, count = 1) {
  const ids = Array.from({ length: count }, (_, index) => `${index + 1}`);
  await page.route('**/api/reminders', (route) => {
    const reminders = ids.map((id) => ({ ...reminder, id }));
    return route.fulfill({ json: { nowWords: 'Fri 1 Jan 2027, 10:20', reminders } });
  });
  await page.route('**/api/loops**', (route) => {
    const { pathname: path } = new URL(route.request().url());
    if (path === '/api/loops/3') return route.fulfill({ json: { loop } });
    if (path === '/api/loops/3/runs/9') return route.fulfill({ json: run });
    if (path === '/api/loops/3/runs') {
      return route.fulfill({ json: { runs: [runRow], hasMore: false } });
    }
    const line = '$3.10 of $50.00 used this month. The next month starts on Mon 1 Feb 2027.';
    const all = { usedUsd: 3.1, limitUsd: 50, line };
    const loops = ids.map((id) => ({ ...loopRow, id: id === '1' ? '3' : `${id}00` }));
    return route.fulfill({ json: { loops, all, zoneLine: 'Times are Kolkata time.' } });
  });
  await page.route('**/api/push**', (route) =>
    route.fulfill({ json: { publicKey: 'BA', hideWords: false, devicesOn: 0, quietHours: null } }),
  );
  await page.route(`**/api/chats/${run.chatId}**`, (route) => {
    const messages = [
      { id: '1', role: 'user', text: loop.task, files: [], toolCalls: [], createdAt: null },
      { id: '2', role: 'assistant', text: 'All is well.', status: 'done', toolCalls: [] },
    ];
    return route.fulfill({ json: { chat: { id: run.chatId }, messages } });
  });
}

/** With the text size of the browser's settings: every size of the page is in rem. */
async function open(page: Page, address: string, { width, height, textSize }: Width) {
  await page.setViewportSize({ width, height });
  await page.goto(address);
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = size;
  }, textSize);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLE);
  await waitForPause(page);
}

/** What scrolls under the bar. */
function region(page: Page, name: View | 'Loop') {
  return page.locator('main').getByRole('group', { name, exact: true });
}

function view(page: Page, name: View) {
  return page.locator('main').getByRole('link', { name, exact: true });
}

function button(page: Page, name: string) {
  return page.locator('main').getByRole('button', { name, exact: true });
}

/** The pause after the page or a form came. */
async function waitForPause(page: Page) {
  await page.waitForTimeout(500);
}

function boxOf(locator: Locator) {
  return locator.evaluate((element) => element.getBoundingClientRect().toJSON());
}

/** A browser without a person has no tap on a notification, so the worker itself sends its message. */
async function tap(page: Page, address: string) {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.context().serviceWorkers().length).toBe(1);
  await page
    .context()
    .serviceWorkers()[0]
    ?.evaluate(async (opened) => {
      const scope = globalThis as unknown as {
        clients: { matchAll(options: object): Promise<{ postMessage(message: object): void }[]> };
      };
      const [page] = await scope.clients.matchAll({ type: 'window', includeUncontrolled: true });
      page?.postMessage({ type: 'open-reminders', address: opened });
    }, address);
}

/** Nothing in the page reaches past it or past its column, and what can be pressed is high enough. */
function faults(page: Page, name: View | 'Loop') {
  return region(page, name).evaluate((scroller) => {
    const found: string[] = [];
    if (scroller.scrollWidth > scroller.clientWidth) found.push('the page moves sideways');
    for (const part of scroller.querySelectorAll<HTMLElement>('a, button, h2, p, label')) {
      if (part.closest('[hidden]')) continue;
      const words = `${part.tagName} ${part.textContent?.slice(0, 24)}`;
      if (part.scrollWidth > part.clientWidth + 1) found.push(`${words} is cut`);
      const { height } = part.getBoundingClientRect();
      if (part.matches('a, button') && height < 44) found.push(`${words} is ${height} high`);
    }
    return found;
  });
}

for (const size of WIDTHS) {
  const label = `${size.width} px, ${size.textSize}`;

  test(`the link, ${label}`, async ({ page }) => {
    await answer(page);
    await page.setViewportSize(size);
    await page.goto('/');
    await page.evaluate((textSize) => {
      document.documentElement.style.fontSize = textSize;
    }, size.textSize);
    const opener = page.getByRole('button', { name: 'Open the chat list' });
    if (await opener.isVisible()) await opener.click();
    const link = page.getByRole('link', { name: TITLE }).filter({ visible: true });
    await link.scrollIntoViewIfNeeded();
    expect(await link.evaluate((one) => one.scrollWidth - one.clientWidth)).toBe(0);
    await link.click();
    await expect(page).toHaveURL(/\/reminders$/);
    await expect(region(page, 'Reminders')).toBeFocused();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLE);
  });

  test(`the two views, ${label}`, async ({ page }) => {
    await answer(page);
    await open(page, '/reminders', size);
    for (const [name, other, add] of [
      ['Reminders', 'Loops', 'New reminder'],
      ['Loops', 'Reminders', 'New loop'],
    ] as const) {
      await view(page, name).click();
      await expect(page).toHaveURL(new RegExp(`/${name.toLowerCase()}$`));
      await expect(page).toHaveTitle(`${name} – Gengar`);
      await expect(view(page, name)).toHaveAttribute('aria-current', 'page');
      await expect(view(page, other)).not.toHaveAttribute('aria-current');
      await waitForPause(page);
      expect(await faults(page, name)).toEqual([]);

      // The button stands at the right end of the column, beside the views or under them.
      const button = region(page, name).getByRole('button', { name: add });
      const column = await boxOf(
        region(page, name).locator('.all-memories:not([hidden]) > ul').first(),
      );
      const words = await button.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getBoundingClientRect().right;
      });
      expect(Math.abs(words - column.right)).toBeLessThanOrEqual(1);
      const { top, left } = await boxOf(button);
      const last = await boxOf(view(page, 'Loops'));
      expect(top >= last.bottom || left >= last.right).toBe(true);
      if (size.width !== 320) expect(top).toBe(last.top);
    }
  });

  test(`notifications on both views, ${label}`, async ({ page }) => {
    await answer(page);
    await open(page, '/reminders', size);
    const shown: (string | null)[] = [];
    for (const name of ['Reminders', 'Loops'] as const) {
      await view(page, name).click();
      const headings = region(page, name).getByRole('heading', { level: 2 });
      await expect(headings.last()).toHaveText('Notifications');
      const part = region(page, name).locator('.reminder-notifications');
      await part.scrollIntoViewIfNeeded();
      shown.push(await part.textContent());
      expect(await faults(page, name)).toEqual([]);
      await view(page, name).scrollIntoViewIfNeeded();
    }
    expect(shown[1]).toBe(shown[0]);
  });

  test(`a form laid aside, ${label}`, async ({ page }) => {
    await answer(page, 30);
    await open(page, '/loops', size);
    await button(page, 'New loop').click();
    const name = region(page, 'Loops').getByLabel('Name', { exact: true });
    await name.fill('Count the leeks');
    await tap(page, '/loops/3');
    await expect(page).toHaveURL(/\/loops\/3$/);
    await expect(region(page, 'Loop')).toBeFocused();
    await expect(name).toBeHidden();

    await page.goBack();
    await expect(page).toHaveURL(/\/loops$/);
    await waitForPause(page);
    const goOn = button(page, 'Go on with the new loop');
    await expect(button(page, 'New loop')).toHaveCount(0);
    expect(await faults(page, 'Loops')).toEqual([]);
    // It stays at the top of what scrolls, over the rows.
    await region(page, 'Loops').evaluate((one) => void one.scrollTo(0, one.scrollHeight));
    await expect(goOn).toBeInViewport({ ratio: 1 });
    const bar = await placeOf(page.getByRole('banner'));
    expect((await boxOf(goOn)).top - bar.bottom).toBeLessThanOrEqual(8);
    // No name of a row that the keyboard reaches is under it. With large text a row can be higher than
    // the room, and then reaches under it with its padding.
    await region(page, 'Loops').getByRole('link').last().focus();
    for (let step = 0; step < 8; step += 1) await page.keyboard.press('Shift+Tab');
    const focusedName = region(page, 'Loops').locator('.loop-row:focus .loop-row-name');
    expect((await boxOf(focusedName)).top).toBeGreaterThanOrEqual((await boxOf(goOn)).bottom - 1);

    await goOn.click();
    await expect(name).toHaveValue('Count the leeks');
    await expect(name).toBeFocused();
    await page.goBack();
    await expect(button(page, 'New loop')).toBeFocused();
  });

  test(`the form of one loop laid aside, ${label}`, async ({ page }) => {
    await answer(page);
    await open(page, '/loops/3', size);
    await button(page, 'Edit').click();
    const name = region(page, 'Loop').getByLabel('Name', { exact: true });
    await name.fill('Count the leeks');
    await tap(page, '/loops/3/9');
    await expect(page).toHaveTitle('Run – Gengar');
    await expect(name).toBeHidden();
    await expect(page.getByRole('group', { name: 'Messages' })).toBeFocused();

    // Back at the loop the row of the run has the focus, as without a form.
    await page.getByRole('button', { name: 'Back to loop' }).click();
    await expect(region(page, 'Loop').getByRole('link')).toBeFocused();
    await expect(button(page, 'Edit')).toHaveCount(0);
    expect(await faults(page, 'Loop')).toEqual([]);
    await waitForPause(page);
    await button(page, 'Go on with Edit').click();
    await expect(name).toHaveValue('Count the leeks');
    await expect(name).toBeFocused();
    await tap(page, '/reminders/1');
    await expect(region(page, 'Reminders')).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/loops\/3$/);
    await waitForPause(page);
    await button(page, 'Go on with Edit').click();
    await expect(name).toHaveValue('Count the leeks');
    await page.keyboard.press('Escape');
    await expect(button(page, 'Edit')).toBeFocused();
  });

  test(`a form laid aside for a chat, ${label}`, async ({ page }) => {
    await answer(page);
    await open(page, '/loops', size);
    await button(page, 'New loop').click();
    const task = region(page, 'Loops').getByLabel('Task', { exact: true });
    await task.fill('Count the leeks in bed 7.');
    await page.getByRole('button', { name: 'Back to chat' }).click();

    // The chat has the keys and the focus, and nothing of the form is seen or reached.
    const message = page.getByRole('textbox', { name: 'Message' });
    await expect(page.getByRole('group', { name: 'Messages' })).toBeFocused();
    await expect(task).toBeHidden();
    await message.fill('How many leeks are there?');
    for (let step = 0; step < 12; step += 1) {
      await page.keyboard.press('Shift+Tab');
      expect(await page.locator('main [hidden] :focus').count()).toBe(0);
    }
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect(sideways).toBeLessThanOrEqual(0);

    await page.goBack();
    await expect(page).toHaveURL(/\/loops$/);
    await waitForPause(page);
    await button(page, 'Go on with the new loop').click();
    await expect(task).toHaveValue('Count the leeks in bed 7.');
  });

  test(`the heading stands whole, ${label}`, async ({ page }) => {
    await answer(page);
    for (const address of ['/reminders', '/loops', '/loops/3']) {
      await open(page, address, size);
      const heading = page.getByRole('heading', { level: 1 });
      const back = page.getByRole('button', { name: 'Back to chat' });
      const title = await heading.evaluate((element) => {
        const words = element.querySelector('bdi') as HTMLElement;
        const range = document.createRange();
        range.selectNodeContents(words);
        const tops = new Set(Array.from(range.getClientRects(), ({ top }) => top));
        const { left, right, top, bottom } = range.getBoundingClientRect();
        const isClipped =
          words.scrollWidth > words.clientWidth || element.scrollWidth > element.clientWidth;
        return { left, right, top, bottom, lines: tops.size, isClipped };
      });
      const place = await boxOf(back);
      const bar = await boxOf(page.locator('.frame-bar-contents'));
      expect(title.isClipped, address).toBe(false);
      expect(title.top, address).toBeGreaterThanOrEqual(bar.top);
      expect(title.bottom, address).toBeLessThanOrEqual(bar.bottom);
      expect(Math.round(place.right), address).toBe(Math.round(bar.right - 16));
      if (size.width === 320) {
        // No word of the title fits beside it, so it has a row of its own.
        expect(place.top, address).toBeGreaterThanOrEqual(title.bottom);
        continue;
      }
      expect(title.lines, address).toBeLessThanOrEqual(2);
      expect(title.right, address).toBeLessThanOrEqual(place.left);
      expect(bar.height, address).toBe(52);
    }
  });
}

for (const [name, address, newButton] of [
  ['Reminders', '/reminders', 'New reminder'],
  ['Loops', '/loops', 'New loop'],
] as const) {
  test(`${name} start at their top after a form was laid aside`, async ({ page }) => {
    await answer(page, 30);
    await open(page, address, { width: 390, height: 664, textSize: '200%' });
    await button(page, newButton).click();
    const scroller = region(page, name);
    await scroller.getByRole('textbox').first().fill('Count the leeks');
    await scroller.evaluate((one) => void one.scrollTo(0, one.scrollHeight));
    expect(await scroller.evaluate((one) => one.scrollTop)).toBeGreaterThan(100);
    await page.getByRole('button', { name: 'Back to chat' }).click();
    await expect(scroller).toBeHidden();

    await page.goBack();
    await expect(view(page, name)).toBeInViewport({ ratio: 1 });
    expect(await scroller.evaluate((one) => one.scrollTop)).toBe(0);
  });
}

test('back and forward', async ({ page }) => {
  await answer(page);
  await open(page, '/reminders', WIDTHS[0] as Width);
  await view(page, 'Loops').focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/loops$/);
  // The link of the page that came has the focus of the one that went, with its ring.
  await expect(view(page, 'Loops')).toBeFocused();
  await expect(page.locator('main a:focus-visible')).toHaveText('Loops');
  await page.goBack();
  await expect(page).toHaveURL(/\/reminders$/);
  await expect(region(page, 'Reminders')).toBeFocused();
  await expect(view(page, 'Reminders')).toHaveAttribute('aria-current', 'page');
  await page.goForward();
  await expect(page).toHaveURL(/\/loops$/);
  await expect(region(page, 'Loops')).toBeFocused();
});

test('back to chat', async ({ page, request }) => {
  const id = await makeChat(request, 'How deep do leeks go?');
  await page.goto(`/chats/${id}`);
  await expect(page.getByText(WHOLE_REPLY)).toBeVisible(REPLY_TIMEOUT);
  await answer(page);
  await page.getByRole('textbox', { name: 'Message' }).fill('And the onions?');
  await tap(page, '/loops/3/9');
  await expect(page).toHaveURL(/\/loops\/3\/9$/);
  await expect(page).toHaveTitle('Run – Gengar');
  await page.getByRole('button', { name: 'Back to loop' }).click();
  await region(page, 'Loop').getByRole('button', { name: 'All loops' }).click();
  await expect(page).toHaveURL(/\/loops$/);
  await page.getByRole('button', { name: 'Back to chat' }).click();
  await expect(page).toHaveURL(`/chats/${id}`);
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('And the onions?');

  // A run is never the last chat either, which the bare address opens.
  await tap(page, '/loops/3/9');
  await expect(page).toHaveURL(/\/loops\/3\/9$/);
  await page.goto('/');
  await expect(page).toHaveURL(`/chats/${id}`);
});

test('the row stands still', async ({ page }) => {
  await answer(page);
  await open(page, '/reminders', WIDTHS[0] as Width);
  const before = await boxOf(view(page, 'Loops'));
  // Long enough to look at the page while it still fades in.
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--motion-transition', '30s linear');
  });
  await view(page, 'Loops').click();
  await expect(view(page, 'Loops')).toHaveAttribute('aria-current', 'page');
  const shown = await region(page, 'Loops').evaluate((scroller) => {
    const opacity = (element: Element | null) =>
      Number(element && getComputedStyle(element).opacity);
    const row = scroller.querySelector('.page-views-row');
    return {
      page: opacity(scroller),
      row: opacity(row),
      list: opacity(scroller.querySelector('ul')),
    };
  });
  expect(shown.page).toBe(1);
  expect(shown.row).toBe(1);
  expect(shown.list).toBeLessThan(0.5);
  expect(await boxOf(view(page, 'Loops'))).toEqual(before);
});

/** Every request that failed or was refused, and every error that the console showed. */
function watchForTrouble(page: Page) {
  const found: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') found.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => found.push(`page: ${error.message}`));
  page.on('response', (response) => {
    if (response.status() >= 400) found.push(`${response.status()} ${response.url()}`);
  });
  page.on('requestfailed', (request) => {
    // A reply's events are cut off by the page itself once the reply is left or has ended.
    if (!request.url().includes('/events')) found.push(`failed: ${request.url()}`);
  });
  return found;
}

/** The scripted model asks for no command, so the store of the server notes one for its reply. */
async function askForCommand(loopId: string) {
  const url = process.env.GENGAR_DATABASE_URL;
  if (!url) throw new Error('GENGAR_DATABASE_URL is not set');
  const pool = createDatabasePool(url);
  const runningReplies = () =>
    pool.query<{ chatId: string; replyId: string }>(
      `select loop_runs.chat_id as "chatId", messages.id as "replyId"
       from loop_runs join messages on messages.chat_id = loop_runs.chat_id
       where loop_id = $1 and role = 'assistant' and status = 'running'`,
      [loopId],
    );
  try {
    // The server looks for loops that are due every 15 seconds.
    await expect
      .poll(async () => (await runningReplies()).rows.length, { timeout: 30_000, intervals: [200] })
      .toBe(1);
    const [reply] = (await runningReplies()).rows;
    if (!reply) throw new Error('The run has no reply that runs');
    const command = 'rm old-photos-of-the-leeks.zip';
    await createStore(pool).addWaitingCommand({
      ...reply,
      callId: 'call-of-the-walk',
      input: { command },
      command,
      isSudo: false,
      protectedService: null,
      waitsBecause: 'delete',
      isCodeNoted: false,
    });
  } finally {
    await pool.end();
  }
}

for (const size of WIDTHS.slice(0, 2)) {
  test(`the walk through the pages of loops, ${size.width} px`, async ({ page, request }) => {
    test.setTimeout(150_000);
    const trouble = watchForTrouble(page);
    // The deleted loop of the other project stays in the list, in the one database of all tests.
    const name = `Free disk space at ${size.width}, ${test.info().project.name}`;
    const loopPage = region(page, 'Loop');

    // The way in: the chat list, the reminders, the other view, the form.
    await page.setViewportSize(size);
    await page.goto('/');
    const opener = page.getByRole('button', { name: 'Open the chat list' });
    if (await opener.isVisible()) await opener.click();
    await page.getByRole('link', { name: TITLE }).filter({ visible: true }).click();
    await view(page, 'Loops').click();
    await waitForPause(page);
    await button(page, 'New loop').click();
    await region(page, 'Loops').getByLabel('Name', { exact: true }).fill(name);
    await region(page, 'Loops').getByLabel('Task', { exact: true }).fill('Say how full it is.');
    await waitForPause(page);
    await button(page, 'Start loop').click();
    await expect(page).toHaveURL(/\/loops\/\d+$/);
    await expect(loopPage.getByRole('heading', { name })).toBeVisible();
    const id = new URL(page.url()).pathname.split('/').pop() ?? '';

    // Its run, and the command that it waits with.
    await askForCommand(id);
    // The page finds it by itself, as it reads a loop that is due or runs every 5 seconds.
    const waits = loopPage.getByText('A command waits for your answer.').first();
    await expect(waits).toBeVisible({ timeout: 15_000 });
    await waitForPause(page);
    await button(page, 'Show command').click();
    const card = page.getByRole('group', { name: 'This loop wants to run a command' });
    await expect(card).toBeFocused();
    await expect(card).toBeInViewport();
    const allow = card.getByRole('button', { name: 'Allow', exact: true });
    await expect(allow).toHaveAttribute('aria-disabled', 'false', { timeout: 15_000 });
    await allow.click();

    // The reply after it, read to its end.
    const words = 'It did not say whether there is something to tell you.';
    await expect(page.locator('main').getByText(words)).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('main').getByText(WHOLE_REPLY)).toHaveCount(2);
    await page.getByRole('button', { name: 'Back to loop' }).click();
    await expect(loopPage.getByRole('link').first()).toBeFocused();
    // At the top of the page, and in the row of the run.
    await expect(loopPage.getByText('Ended without a result. Read the run.')).toHaveCount(2);
    await expect(button(page, 'Read the run')).toBeVisible();

    await waitForPause(page);
    await button(page, 'Pause').click();
    await expect(loopPage.getByText('Paused by you')).toBeVisible();
    await waitForPause(page);
    await button(page, 'Resume').click();
    await expect(button(page, 'Pause')).toBeVisible();

    await waitForPause(page);
    await button(page, 'Edit').click();
    await loopPage.getByLabel('Name', { exact: true }).fill(`${name}, edited`);
    await waitForPause(page);
    await button(page, 'Save changes').click();
    await expect(loopPage.getByRole('heading', { name: `${name}, edited` })).toBeVisible();

    await waitForPause(page);
    await button(page, 'Delete').click();
    await expect(loopPage.getByText(/^Deleted\. Gone with its runs on /)).toBeVisible();
    await waitForPause(page);
    await button(page, 'Set again').click();
    await waitForPause(page);
    await button(page, 'Start loop').click();
    await expect(button(page, 'Pause')).toBeVisible();

    await waitForPause(page);
    await button(page, 'All loops').click();
    const row = region(page, 'Loops').getByRole('link', { name: `${name}, edited` });
    await expect(row).toBeVisible();
    await expect(region(page, 'Loops').getByRole('heading', { name: 'Coming up' })).toBeVisible();
    await page.getByRole('button', { name: 'Back to chat' }).click();
    await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    expect(trouble).toEqual([]);

    // Else it runs on beside the other tests.
    const headers = { origin: 'http://localhost' };
    expect((await request.delete(`/api/loops/${id}`, { headers })).status()).toBe(200);
  });
}
