import { expect, type Locator, type Page } from '@playwright/test';
import { placeOf, test } from './page-test.ts';

const LOOP = '/loops/3';
// As long as both can be, with words that no line holds.
const NAME = `${'Disk of the server in the cellar '.repeat(2)}and W\u202Eover`;
const TASK = `Look at every disk.\n${'Name each folder that grew. '.repeat(40)}${'W'.repeat(100)}`;
const LONG_REFUSAL =
  'The task holds a hidden character that turns the direction of text. Leave it out.';
const WIDTHS = [
  { width: 390, height: 844, textSize: '100%' },
  { width: 1280, height: 800, textSize: '100%' },
  { width: 320, height: 640, textSize: '200%' },
];
type Width = (typeof WIDTHS)[number];

const comingUp = {
  id: '3',
  name: NAME,
  part: 'coming_up',
  state: 'coming_up',
  pauseReason: null as string | null,
  stateLine: 'Next run Fri 1 Jan 2027, 12:00',
  pausedLine: null,
  lastLine: 'No run yet',
  costLine: '$0.42 of $5.00 this month',
  waitingRunId: null,
  runningRunId: null,
  unreadRunId: null,
  isLastLineUnread: false,
  task: TASK,
  when: { kind: 'interval', minutes: 180 },
  model: 'haiku',
  monthLimitUsd: 5,
  monthUsedUsd: 0.42,
  lastDay: dayAhead(20),
  version: 4,
  madeBesideOtherText: false,
  whenLine: 'Every 3 hours',
  monthLine: '$0.42 of $5.00',
  totalLine: '$1.23',
  lastDayLine: 'Sun 31 Jan 2027',
  saidLast: null,
};
type Loop = typeof comingUp;
const paused = { state: 'paused', pauseReason: 'owner', stateLine: 'Paused by you' };

/** As the field of a day has it, in Kolkata. */
function dayAhead(days: number) {
  const time = Date.now() + 5.5 * 60 * 60 * 1000 + days * 24 * 60 * 60 * 1000;
  return new Date(time).toISOString().slice(0, 10);
}

type Save = { method: string; path: string; body: Partial<Loop> };

/** The test answers for the server, which keeps what is saved and notes it. */
async function answerLoop(page: Page, changes: Partial<Loop>) {
  const server = { loop: { ...comingUp, ...changes }, saves: [] as Save[] };
  await page.route('**/api/loops', (route) => {
    const all = { usedUsd: 0.42, limitUsd: 50, line: '$0.42 of $50.00 used this month.' };
    return route.fulfill({ json: { loops: [], all, zoneLine: 'Times are Kolkata time.' } });
  });
  await page.route('**/api/loops/3**', (route) => {
    const request = route.request();
    const { pathname: path } = new URL(request.url());
    if (path.endsWith('/runs')) return route.fulfill({ json: { runs: [], hasMore: false } });
    if (request.method() !== 'GET') {
      const body = request.postDataJSON();
      server.saves.push({ method: request.method(), path, body });
      const { pauseReason } = server.loop;
      const shown = pauseReason === null ? comingUp : paused;
      const { state, stateLine } = pauseReason === 'other_text' ? server.loop : shown;
      const version = server.loop.version + 1;
      const saved = { state, stateLine, version, madeBesideOtherText: false };
      server.loop = { ...server.loop, ...body, ...saved };
    }
    return route.fulfill({ json: { loop: server.loop } });
  });
  return server;
}

/** What scrolls under the bar. */
function region(page: Page) {
  return page.locator('main').getByRole('group', { name: 'Loop' });
}

function form(page: Page) {
  return page.getByRole('form');
}

function field(page: Page, name: string) {
  return form(page).getByLabel(name, { exact: true });
}

function button(page: Page, name: string) {
  return region(page).getByRole('button', { name, exact: true });
}

/** The page's own line. The chat list has another. */
function statusLine(page: Page) {
  return page.locator('.frame > p[role="status"]');
}

/** The pause after the page or the form came, or after the buttons of the form moved. */
async function waitForPause(page: Page) {
  await page.waitForTimeout(500);
}

/** At the loop, with the text size of the browser's settings: every size of the page is in rem. */
async function openLoop(page: Page, { width, height, textSize }: Width) {
  await page.setViewportSize({ width, height });
  await page.goto(LOOP);
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = size;
  }, textSize);
  await expect(region(page).getByText('No run yet.')).toBeVisible();
  await waitForPause(page);
}

async function openForm(page: Page, word = 'Edit') {
  await button(page, word).click();
  await expect(field(page, 'Name')).toBeFocused();
  await expect(region(page).getByText('No run yet.')).toHaveCount(0);
  await waitForPause(page);
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Nothing is drawn for ${locator}`);
  return box;
}

/** Each part of the form is in its column and whole. */
function faults(page: Page) {
  return region(page).evaluate((scroller) => {
    const found: string[] = [];
    const column = scroller.querySelector('form')?.getBoundingClientRect();
    if (!column) return ['no form'];
    const parts = 'input:not([type="checkbox"]), select, textarea, button, label, legend, h2, p';
    for (const part of scroller.querySelectorAll<HTMLElement>(parts)) {
      const name = `${part.tagName} ${part.id || part.textContent?.slice(0, 20)}`;
      const { left, right, height } = part.getBoundingClientRect();
      if (left < column.left - 1 || right > column.right + 1) found.push(`${name} leaves it`);
      const isCut = part.scrollWidth > part.clientWidth + 1;
      if (isCut && !part.matches('input[type="text"]')) found.push(`${name} is cut`);
      const isPressed = part.matches('input, select, textarea, button, label:has(> input)');
      if (isPressed && height < 44) found.push(`${name} is ${height} px high`);
    }
    for (const act of scroller.querySelectorAll('.memory-correction-button')) {
      const { width, height } = act.getBoundingClientRect();
      if (width < 104 || height < 48) found.push(`${act.textContent} is ${width} by ${height}`);
    }
    if (scroller.scrollWidth > scroller.clientWidth) found.push('it scrolls sideways');
    return found;
  });
}

for (const size of WIDTHS) {
  const at = `at ${size.width} px with text at ${size.textSize}`;

  test(`the fields of When ${at}`, async ({ page }) => {
    const server = await answerLoop(page, {});
    await openLoop(page, size);
    await openForm(page);
    await expect(field(page, 'Every')).toHaveValue('180');
    expect(await faults(page)).toEqual([]);
    const column = await placeOf(form(page));
    expect((await placeOf(button(page, 'Cancel'))).left).toBeCloseTo(column.left, 0);
    expect((await placeOf(button(page, 'Save changes'))).right).toBeCloseTo(column.right, 0);

    await field(page, 'When').selectOption('At a set time');
    await expect(field(page, 'Every')).toHaveCount(0);
    await expect(field(page, 'Time')).toHaveValue('09:00');
    await field(page, 'Repeat').selectOption('Every week');
    await expect(form(page).getByRole('checkbox')).toHaveCount(7);
    expect(await faults(page)).toEqual([]);
    // Pressed at once, where it stands now, it does nothing.
    await button(page, 'Save changes').evaluate((one: HTMLElement) => one.click());
    await expect(form(page)).toBeVisible();
    expect(server.saves).toEqual([]);

    await field(page, 'Repeat').selectOption('Every month');
    await field(page, 'Day of the month').selectOption('31');
    expect(await faults(page)).toEqual([]);
    await waitForPause(page);
    await button(page, 'Save changes').click();
    await expect(form(page)).toHaveCount(0);
    const when = { kind: 'times', timeOfDay: '09:00', repeat: 'month', monthDay: 31 };
    expect(server.saves.map(({ body }) => body.when)).toEqual([when]);

    await waitForPause(page);
    await openForm(page);
    await field(page, 'When').selectOption('Gengar decides');
    await expect(form(page).getByText('After each run it sets the next one')).toBeVisible();
    await expect(field(page, 'Time')).toHaveCount(0);
    expect(await faults(page)).toEqual([]);
  });

  test(`edit ${at}`, async ({ page }) => {
    const server = await answerLoop(page, {});
    await openLoop(page, size);
    await openForm(page);
    await expect(field(page, 'Name')).toHaveValue(NAME);
    await expect(field(page, 'Task')).toHaveValue(TASK);
    await expect(field(page, 'Last day')).toHaveValue(comingUp.lastDay);
    // It grows up to 40 % of what is seen, but never under 4 lines, and then scrolls.
    const seen = await region(page).evaluate((one) => one.clientHeight);
    const task = await boxOf(field(page, 'Task'));
    const fourLines = 4 * (size.textSize === '200%' ? 48 : 24) + 24;
    expect(task.height).toBeCloseTo(Math.max(0.4 * seen, fourLines), 0);
    expect(await field(page, 'Task').evaluate((one) => one.scrollHeight)).toBeGreaterThan(
      task.height,
    );

    await field(page, 'Name').fill('Disk of the cellar');
    await field(page, 'Dollars a month').fill('12');
    await page.route('**/api/loops/3', (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      return route.fulfill({ status: 400, json: { error: LONG_REFUSAL } });
    });
    await button(page, 'Save changes').click();
    const refusal = page.getByRole('alert');
    await expect(refusal).toHaveText(LONG_REFUSAL);
    // Whole but for a part of a pixel, since the field Task has a part of the page's height.
    await expect(refusal).toBeInViewport({ ratio: 0.99 });
    await expect(button(page, 'Save changes')).toBeInViewport({ ratio: 0.99 });
    expect(await faults(page)).toEqual([]);

    await page.unroute('**/api/loops/3');
    await waitForPause(page);
    await button(page, 'Save changes').click();
    const heading = region(page).getByRole('heading', { name: 'Disk of the cellar' });
    await expect(heading).toBeInViewport();
    await expect(statusLine(page)).toHaveText('Saved: Disk of the cellar');
    await expect(region(page)).toBeFocused();
    expect(server.saves).toMatchObject([
      { method: 'PUT', path: '/api/loops/3', body: { version: 4, monthLimitUsd: 12 } },
    ]);
  });

  test(`set again ${at}`, async ({ page }) => {
    const server = await answerLoop(page, { state: 'ended', stateLine: 'Ended', name: 'Disk' });
    await openLoop(page, size);
    await openForm(page, 'Set again');
    await expect(field(page, 'Last day')).toHaveValue(dayAhead(30));
    await expect(form(page).getByText('The first run starts when you save.')).toBeVisible();
    expect(await faults(page)).toEqual([]);
    await button(page, 'Start loop').click();
    await expect(statusLine(page)).toHaveText('Loop started: Disk');
    await expect(button(page, 'Edit')).toBeVisible();
    expect(server.saves).toMatchObject([
      { method: 'POST', path: '/api/loops/3/set-again', body: { lastDay: dayAhead(30) } },
    ]);
  });

  test(`set again of a paused loop ${at}`, async ({ page }) => {
    const gone = { ...paused, state: 'deleted', stateLine: 'Gone soon', name: 'Disk' };
    await answerLoop(page, gone);
    await openLoop(page, size);
    await openForm(page, 'Set again');
    await expect(button(page, 'Start loop')).toHaveCount(0);
    await expect(form(page).getByText('The first run starts when you save.')).toHaveCount(0);
    expect(await faults(page)).toEqual([]);
    await button(page, 'Set again').click();
    await expect(statusLine(page)).toHaveText(
      'Set again: Disk. It stays paused until you press Resume.',
    );
    await expect(region(page).getByText('Paused by you')).toBeVisible();
    await expect(button(page, 'Resume')).toBeVisible();
  });

  test(`escape ${at}`, async ({ page }) => {
    const server = await answerLoop(page, {});
    await openLoop(page, size);
    const edit = button(page, 'Edit');
    await edit.scrollIntoViewIfNeeded();
    const before = await boxOf(edit);
    await openForm(page);
    await expect(field(page, 'Name')).toBeInViewport({ ratio: 1 });
    await field(page, 'Name').fill('Cellar');
    // An open choice of the browser closes first.
    await field(page, 'When').focus();
    await page.keyboard.press('Space');
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    await expect(form(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(form(page)).toHaveCount(0);
    await expect(edit).toBeFocused();
    expect(await boxOf(edit)).toEqual(before);
    await expect(region(page).getByText('Cellar', { exact: true })).toHaveCount(0);
    expect(server.saves).toEqual([]);
  });

  test(`saving confirms the words ${at}`, async ({ page }) => {
    const warning = region(page).getByText('This task was set beside text that is not yours.');
    const stateLine = 'Paused until you press Resume.';
    const marked = { state: 'paused', pauseReason: 'other_text', stateLine };
    // Marks that are drawn far over and under their letter.
    const task = `${TASK}\nZ${'\u0301\u0323'.repeat(40)}`;
    await answerLoop(page, { ...marked, task, madeBesideOtherText: true });
    await openLoop(page, size);
    await expect(warning).toBeVisible();
    await openForm(page);
    expect(await faults(page)).toEqual([]);
    const shown = form(page).locator('.memory-text');
    await expect(shown).toHaveText([NAME.replace('\u202E', '[U+202E]'), task]);
    for (const box of await shown.all()) {
      await expect(box).toHaveCSS('overflow', 'clip');
      await expect(box).toHaveCSS('clip-path', 'inset(0px)');
      const hidden = await box.evaluate((one) => one.scrollWidth - one.clientWidth);
      expect(hidden).toBeLessThanOrEqual(1);
    }
    await expect(shown.last()).toHaveCSS('white-space-collapse', 'preserve');
    await button(page, 'Save changes').click();
    await expect(form(page)).toHaveCount(0);
    await expect(warning).toHaveCount(0);
    await expect(region(page).getByText(stateLine)).toBeVisible();
    await expect(button(page, 'Resume')).toBeVisible();
  });
}

test('Back closes the form, and Forward and Cancel leave no step behind', async ({ page }) => {
  await answerLoop(page, {});
  await page.goto('/');
  await openLoop(page, WIDTHS[0] as Width);
  const edit = button(page, 'Edit');
  await edit.scrollIntoViewIfNeeded();
  const before = await boxOf(edit);
  await openForm(page);
  await page.goBack();
  await expect(form(page)).toHaveCount(0);
  await expect(edit).toBeFocused();
  expect(await boxOf(edit)).toEqual(before);
  await page.evaluate(() => history.forward());
  await waitForPause(page);
  await expect(page).toHaveURL(LOOP);
  await expect(form(page)).toHaveCount(0);

  await openForm(page);
  await button(page, 'Cancel').click();
  await expect(edit).toBeFocused();
  await waitForPause(page);
  await page.goBack();
  await expect(page).not.toHaveURL(LOOP);
});

test('an ended login keeps what was typed in the form', async ({ page }) => {
  await answerLoop(page, {});
  await openLoop(page, WIDTHS[0] as Width);
  await openForm(page);
  await field(page, 'Name').fill('Cellar');
  await page.route('**/api/loops/**', (route) =>
    route.fulfill({ status: 401, json: { error: 'The login has ended.' } }),
  );
  await button(page, 'Save changes').click();
  await expect(page.getByRole('alert')).toContainText('Your login has ended.');
  await expect(field(page, 'Name')).toHaveValue('Cellar');
  await expect(button(page, 'Log in again')).toBeInViewport({ ratio: 1 });
});

test('the wheel scrolls the page and changes no amount', async ({ page }) => {
  await answerLoop(page, {});
  await openLoop(page, { width: 1280, height: 500, textSize: '100%' });
  await openForm(page);
  const amount = field(page, 'Dollars a month');
  await amount.click();
  await amount.fill('12');
  const scrollTop = () => region(page).evaluate((one) => one.scrollTop);
  const before = await scrollTop();
  await page.mouse.wheel(0, -120);
  await expect.poll(scrollTop).toBeLessThan(before);
  await page.mouse.wheel(0, -120);
  await expect(amount).toHaveValue('12');
  // The wheel took the focus from the field, and Escape still closes the form.
  await page.keyboard.press('Escape');
  await expect(form(page)).toHaveCount(0);
});

/** An Enter in Name, at first a plain one and then one while a word is in composition. */
async function pressEnterInName(page: Page) {
  const name = field(page, 'Name');
  await name.focus();
  await page.keyboard.press('Enter');
  await name.evaluate((one) => {
    one.addEventListener('keydown', (event) => {
      const { key, keyCode, isComposing } = event as KeyboardEvent;
      Reflect.set(window, 'pressedKey', { key, keyCode, isComposing });
    });
  });
  const session = await page.context().newCDPSession(page);
  const word = { text: 'Cellar', selectionStart: 6, selectionEnd: 6 };
  await session.send('Input.imeSetComposition', word);
  const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
  await session.send('Input.dispatchKeyEvent', { ...enter, type: 'keyDown', text: '\r' });
  await session.send('Input.dispatchKeyEvent', { ...enter, type: 'keyUp' });
  // As keyboards of phones send it, where the last word stays in composition.
  const pressedKey = await page.evaluate(() => Reflect.get(window, 'pressedKey'));
  expect(pressedKey).toEqual({ key: 'Enter', keyCode: 13, isComposing: true });
  await session.detach();
  // A request would be on its way by now.
  await page.waitForTimeout(300);
}

test('Enter in a field saves a loop, but not one set beside text of others', async ({ page }) => {
  const server = await answerLoop(page, { name: 'Disk', madeBesideOtherText: true });
  await openLoop(page, WIDTHS[0] as Width);
  for (const key of ['Enter', 'Space']) {
    server.loop = { ...server.loop, madeBesideOtherText: true };
    server.saves = [];
    await page.reload();
    await expect(region(page).getByText('No run yet.')).toBeVisible();
    await waitForPause(page);
    await openForm(page);
    await pressEnterInName(page);
    await expect(form(page)).toBeVisible();
    expect(server.saves).toEqual([]);
    // The button under the words takes both keys, and has its look and its ring.
    const save = button(page, 'Save changes');
    await button(page, 'Cancel').focus();
    await page.keyboard.press('Tab');
    await expect(save).toBeFocused();
    await expect(page.locator('main :focus-visible')).toHaveCount(1);
    await expect(save).toHaveCSS('background-color', 'rgb(184, 150, 244)');
    await expect(save).toHaveCSS('font-weight', '700');
    await page.keyboard.press(key);
    await expect(form(page)).toHaveCount(0);
    expect(server.saves).toHaveLength(1);
  }

  // Without the mark the browser saves at the Enter, as in the form of a reminder.
  server.saves = [];
  await waitForPause(page);
  await openForm(page);
  await field(page, 'Name').press('Enter');
  await expect(form(page)).toHaveCount(0);
  expect(server.saves).toHaveLength(1);
});

test('the keys go through the form in its order, each with its ring', async ({ page }) => {
  await answerLoop(page, {});
  await openLoop(page, WIDTHS[2] as Width);
  await openForm(page);
  const view = await boxOf(region(page));
  const names = ['Name', 'Task', 'When', 'Every', 'Model', 'Dollars a month'];
  const stops = names.map((name) => field(page, name));
  for (const stop of stops) {
    await expect(stop).toBeFocused();
    await expect(page.locator('main :focus-visible')).toHaveCount(1);
    const box = await boxOf(stop);
    expect(box.y + box.height).toBeGreaterThan(view.y);
    expect(box.y).toBeLessThan(view.y + view.height);
    await page.keyboard.press('Tab');
  }
  await expect(field(page, 'Last day')).toBeFocused();
  // The day, the month and the year are a stop each, and then the sign that opens the choice.
  await button(page, 'Cancel').focus();
  await page.keyboard.press('Tab');
  await expect(button(page, 'Save changes')).toBeFocused();
});
