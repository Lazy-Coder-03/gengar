import { expect, type Locator, type Page } from '@playwright/test';
import { placeOf, test } from './page-test.ts';

const COMING = {
  words: 'Look at the oven',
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
const DUE = {
  ...COMING,
  state: 'due',
  nextWords: null,
  dueAt: '2026-12-31T12:30:00.000Z',
  dueWords: 'Thu 31 Dec 2026, 18:00',
  snoozeLengths: ['30-minutes', '2-hours', 'tomorrow-morning'],
};
const DONE = { state: 'done', goneOnWords: 'Thu 7 Jan 2027, 18:04' };
const SNOOZED = { state: 'snoozed', snoozedUntilWords: 'Thu 31 Dec 2026, 20:04' };
const REPEATING = {
  ...COMING,
  repeat: 'year',
  repeatWords: 'Every year on 29 February, or 28 February in other years, at 09:00',
};
const LONG_WORDS = 'W'.repeat(200);

type Shown = { id: string; [field: string]: unknown };

/** What scrolls under the bar. */
function region(page: Page) {
  return page.locator('main').getByRole('group', { name: 'Reminders' });
}

function row(page: Page, words: string) {
  return region(page).getByRole('listitem').filter({ hasText: words });
}

/** What the last press did, under what scrolls. */
function strip(page: Page) {
  return page.locator('main > .reminders-page-strip');
}

function dueOnes(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    ...DUE,
    id: `${index + 1}`,
    words: `Bill ${index + 1}.`,
  }));
}

function doneButton(page: Page, words: string) {
  return region(page).getByRole('button', { name: `Done, ${words}` });
}

/** Answers for the server, which saves each press or refuses it. Gives the ids that were pressed. */
async function answerReminders(page: Page, reminders: Shown[], isRefusing = false) {
  const doneIds: string[] = [];
  let shown = reminders;
  await page.route('**/api/reminders', (route) =>
    route.fulfill({ json: { nowWords: 'Thu 31 Dec 2026, 18:04', reminders: shown } }),
  );
  await page.route('**/api/reminders/*/*', (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2) ?? '';
    if (isRefusing) return route.fulfill({ status: 409, json: { error: 'No longer due.' } });
    doneIds.push(id);
    const pressed = shown.find((one) => one.id === id);
    if (!pressed) return route.fulfill({ status: 404, json: { error: 'No such reminder.' } });
    const isSnooze = route.request().url().endsWith('/snooze');
    const reminder = { ...pressed, ...(isSnooze ? SNOOZED : DONE) };
    shown = [...shown.filter((one) => one !== pressed), reminder];
    return route.fulfill({ json: { reminder, wasDoneAlready: false } });
  });
  return doneIds;
}

/** Presses this place, whatever stands there by now. */
async function tapAt(page: Page, { x, y }: { x: number; y: number }) {
  if (test.info().project.name === 'phone') await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

async function middleOf(button: Locator) {
  const box = await button.boundingBox();
  if (!box) throw new Error('The button is not drawn');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

for (const width of [320, 360, 375]) {
  test(`steady taps never press Done of the row that moved up: ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await page.clock.install();
    const due = ['one', 'two', 'three', 'four'].map((words, index) => ({
      ...DUE,
      id: `${index + 1}`,
      words,
    }));
    const doneIds = await answerReminders(page, due);
    await page.goto('/reminders');
    await expect(doneButton(page, 'one')).toBeVisible();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    // The pause after the list has come runs from a drawn frame, which may be still to come.
    await page.clock.runFor(1000);
    const place = await middleOf(doneButton(page, 'one'));

    const gaps = [100, 250, 390];
    for (const [index, gap] of gaps.entries()) {
      await tapAt(page, place);
      await expect(region(page).getByText('Gone on')).toHaveCount(index + 1);
      // The next Done stands under the finger.
      expect(await middleOf(doneButton(page, due[index + 1]?.words ?? ''))).toEqual(place);
      for (let taps = 0; taps < 8; taps += 1) {
        await page.clock.runFor(gap);
        await tapAt(page, place);
      }
      expect(doneIds).toHaveLength(index + 1);
      await page.clock.runFor(400);
    }
    expect(doneIds).toEqual(['1', '2', '3']);
  });
}

const WIDTHS = [
  { width: 390, height: 844, textSize: '100%' },
  { width: 1280, height: 800, textSize: '100%' },
  { width: 320, height: 640, textSize: '200%' },
];

for (const { width, height, textSize } of WIDTHS) {
  test(`every button is whole at ${width} px with text at ${textSize}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await answerReminders(
      page,
      [
        { ...DUE, id: '1', words: LONG_WORDS, isLate: true, repeat: 'day', nextWords: 'Later' },
        { ...REPEATING, id: '2', words: `Coming ${LONG_WORDS}` },
      ],
      true,
    );
    await page.goto('/reminders/2');
    // As the text size of the browser's settings does it: every size of the page is in rem.
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    const due = region(page).getByRole('listitem').first();
    await expect(due).toContainText('Thu 31 Dec 2026, 18:00, sent late');
    await expect(due.getByRole('button')).toHaveCount(7);
    await page.waitForTimeout(500);
    await due.getByRole('button', { name: '2 hours' }).click();
    await expect(due.getByRole('alert')).toHaveText('Not saved. Press 2 hours to try again.');

    const column = await placeOf(due);
    expect(await region(page).evaluate((one) => one.scrollWidth - one.clientWidth)).toBe(0);
    const buttons = await region(page).locator('li .reminder-row-acts button').all();
    expect(buttons).toHaveLength(10);
    let bottomBefore = 0;
    for (const button of buttons) {
      const name = await button.textContent();
      const { left, right, bottom } = await placeOf(button);
      expect(left, `${name}`).toBeGreaterThanOrEqual(column.left);
      expect(right, `${name}`).toBeLessThanOrEqual(column.right);
      expect(right - left, `${name}`).toBeGreaterThanOrEqual(44);
      const cut = await button.evaluate((one) => {
        const words = document.createRange();
        words.selectNodeContents(one);
        const inner = words.getBoundingClientRect();
        const outer = one.getBoundingClientRect();
        return {
          x: Math.max(outer.left - inner.left, inner.right - outer.right),
          y: Math.max(outer.top - inner.top, inner.bottom - outer.bottom),
          height: outer.height,
        };
      });
      expect(cut.x, `${name}`).toBeLessThanOrEqual(0);
      expect(cut.y, `${name}`).toBeLessThanOrEqual(0);
      expect(cut.height, `${name}`).toBeGreaterThanOrEqual(44);
      expect(bottom, `${name}`).toBeGreaterThanOrEqual(bottomBefore);
      bottomBefore = bottom;
    }
    const done = await due.getByRole('button', { name: /^Done/ }).boundingBox();
    expect(done?.width).toBeGreaterThanOrEqual(104);
    expect(done?.height).toBeGreaterThanOrEqual(48);

    // Both rows are open, and show all of their words.
    for (const words of await region(page).locator('bdi').all()) {
      const lines = await words.evaluate(
        (one) => one.clientHeight / Number.parseFloat(getComputedStyle(one).lineHeight),
      );
      expect(Math.round(lines)).toBeGreaterThan(3);
      expect(await words.evaluate((one) => one.scrollHeight - one.clientHeight)).toBe(0);
    }
  });
}

test('a press anywhere on a closed row opens it where it stands', async ({ page }) => {
  await answerReminders(page, [
    { ...REPEATING, id: '1', words: LONG_WORDS },
    { ...REPEATING, id: '2', words: 'Second' },
  ]);
  await page.goto('/reminders');
  const first = row(page, 'WWW');
  const closed = first.getByRole('button');
  await expect(closed).toHaveAttribute('aria-expanded', 'false');
  const whole = await first.boundingBox();
  const opener = await closed.boundingBox();
  expect(opener?.height).toBe(whole?.height);
  const lines = await first
    .locator('bdi')
    .evaluate((one) => one.clientHeight / Number.parseFloat(getComputedStyle(one).lineHeight));
  expect(Math.round(lines)).toBe(3);

  await page.waitForTimeout(500);
  await tapAt(page, await middleOf(first.getByText('Mon 4')));
  await expect(first.getByRole('button', { name: 'Pause' })).toBeVisible();
  await page.waitForTimeout(500);
  const second = row(page, 'Second').getByText('Every year');
  await second.scrollIntoViewIfNeeded();
  await tapAt(page, await middleOf(second));
  await expect(row(page, 'Second').getByRole('button', { name: 'Pause' })).toBeInViewport();
  await expect(first.getByRole('button')).toHaveCount(1);
});

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
]) {
  test(`the address brings its row into view at the arrival alone: ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const reminders = Array.from({ length: 70 }, (_, index) => ({
      ...COMING,
      id: `${index + 1}`,
      words: `Bed ${index + 1}.`,
    }));
    await answerReminders(page, reminders);
    await page.goto('/reminders/70');
    const opened = row(page, 'Bed 70.');
    await expect(opened).toBeInViewport({ ratio: 1 });
    await expect(opened.getByRole('button', { name: 'Delete' })).toBeInViewport({ ratio: 1 });
    await expect(row(page, 'Bed 1.')).not.toBeInViewport();

    // The owner goes back to the start, and a look brings another list.
    await region(page).evaluate((element) => element.scrollTo(0, 0));
    await answerReminders(page, [...reminders, { ...COMING, id: '71', words: 'New.' }]);
    await page.evaluate(() => void window.dispatchEvent(new Event('focus')));
    await expect(row(page, 'New.')).toBeAttached();
    await page.waitForTimeout(400);
    expect(await region(page).evaluate((element) => element.scrollTop)).toBe(0);
    await expect(opened).not.toBeInViewport();
  });
}

test('the keyboard marks one as done, and the focus shows on the next', async ({ page }) => {
  const due = { ...DUE, id: '1', words: 'one' };
  const doneIds = await answerReminders(page, [due, { ...DUE, id: '2', words: 'two' }]);
  await page.goto('/reminders');
  await expect(region(page)).toBeFocused();
  await page.waitForTimeout(500);
  // The two views, before the button in their row.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(region(page).getByRole('button', { name: 'New reminder' })).toBeFocused();
  // In the line about no device.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(doneButton(page, 'one')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(doneButton(page, 'two')).toBeFocused();
  await expect(region(page).locator(':focus-visible')).toHaveCount(1);
  expect(doneIds).toEqual(['1']);
});

for (const { width, height, textSize } of WIDTHS) {
  const screen = `${width} px with text at ${textSize}`;

  test(`what a press did is in sight, and moves nothing: ${screen}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await answerReminders(page, dueOnes(12));
    await page.goto('/reminders');
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    const snooze = row(page, 'Bill 6.').getByRole('button', { name: '2 hours' });
    // With its Done in sight, which gets the focus of the next one.
    await row(page, 'Bill 6.').evaluate((one) => one.scrollIntoView());
    await page.waitForTimeout(500);
    const scrolled = () => region(page).evaluate((element) => element.scrollTop);
    const before = await scrolled();
    const place = await middleOf(row(page, 'Bill 5.').getByRole('button', { name: 'Delete' }));
    await snooze.click();

    const told = strip(page).getByText('Snoozed until Thu 31 Dec 2026, 20:04');
    await expect(told).toBeInViewport({ ratio: 1 });
    expect((await told.boundingBox())?.width).toBeGreaterThan(1);
    await expect(row(page, 'Bill 6.')).not.toBeInViewport();
    expect(await scrolled()).toBe(before);
    expect(await middleOf(row(page, 'Bill 5.').getByRole('button', { name: 'Delete' }))).toEqual(
      place,
    );
    // Under what scrolls, over nothing of it, down to the end of the page.
    const { bottom } = await placeOf(region(page));
    const box = await strip(page).boundingBox();
    expect(box?.y).toBe(bottom);
    expect(await placeOf(strip(page))).toEqual({
      left: expect.any(Number),
      right: width,
      bottom: height,
    });
    expect(box?.height).toBeLessThanOrEqual(height * 0.4);
    expect(await strip(page).evaluate((one) => one.scrollHeight - one.clientHeight)).toBe(0);

    // The height stays, also for words that do not fit into it.
    await answerReminders(page, [{ ...DUE, id: '1', words: LONG_WORDS }]);
    await page.evaluate(() => void window.dispatchEvent(new Event('focus')));
    await expect(region(page).getByRole('listitem')).toHaveCount(1);
    await page.waitForTimeout(500);
    await doneButton(page, LONG_WORDS).click();
    const words = strip(page).locator('p');
    await expect(words).toBeInViewport({ ratio: 1 });
    expect(await strip(page).boundingBox()).toEqual(box);
    // Cut at the end, and the first line has words of the reminder.
    expect(await words.evaluate((one) => one.scrollHeight > one.clientHeight)).toBe(true);
    const wordsTop = await words.locator('bdi').evaluate((one) => one.getClientRects()[0]?.top);
    expect(wordsTop).toBeLessThan(((await words.boundingBox())?.y ?? 0) + 8);
    expect(await strip(page).evaluate((one) => one.scrollWidth - one.clientWidth)).toBe(0);
  });

  test(`an arrival shows whose row it is: ${screen}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript((size) => {
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = size;
      });
    }, textSize);
    await answerReminders(page, dueOnes(6));
    await page.goto('/reminders/3');
    const third = row(page, 'Bill 3.');
    await expect(third).toBeFocused();
    await expect(region(page).locator(':focus-visible')).toHaveCount(0);
    const top = (await region(page).boundingBox())?.y ?? 0;
    expect(Math.abs(((await third.boundingBox())?.y ?? 0) - top)).toBeLessThanOrEqual(1);

    await page.goto('/reminders/6');
    const last = row(page, 'Bill 6.');
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport();
    expect((await last.boundingBox())?.y).toBeGreaterThanOrEqual(top - 1);
    const line = await last.evaluate((one) => {
      const { borderTopColor, borderTopWidth, width } = getComputedStyle(one, '::after');
      return { borderTopColor, borderTopWidth, wider: Number.parseFloat(width) - one.clientWidth };
    });
    expect(line).toEqual({
      borderTopColor: 'rgb(131, 111, 166)',
      borderTopWidth: '1px',
      wider: 16,
    });
    await page.waitForTimeout(500);
    await last.getByRole('button', { name: '2 hours' }).click();
    await expect(strip(page)).toContainText('Snoozed until');
    const lineLeft = await last.evaluate((one) => getComputedStyle(one, '::after').content);
    expect(lineLeft).toBe('none');
  });
}

for (const { width, height, textSize, isInSight } of [
  { width: 390, height: 844, textSize: '100%', isInSight: true },
  { width: 844, height: 390, textSize: '100%', isInSight: true },
  { width: 320, height: 640, textSize: '200%', isInSight: false },
]) {
  test(`after a failed read an arrival has nothing over its row but the notice: ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await answerReminders(page, dueOnes(6));
    await page.goto('/reminders');
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    await expect(row(page, 'Bill 3.')).toBeAttached();
    await page.route('**/api/reminders', (route) => route.abort());
    await page.evaluate(() => {
      history.pushState(null, '', '/reminders/3');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    const again = region(page).getByRole('button', { name: 'Try again' });
    await expect(again).toBeAttached();
    const over = region(page).locator('.all-memories-notice');
    const top = isInSight
      ? (await placeOf(over)).bottom
      : ((await region(page).boundingBox())?.y ?? 0);
    const rowTop = (await row(page, 'Bill 3.').boundingBox())?.y ?? 0;
    expect(Math.abs(rowTop - top)).toBeLessThanOrEqual(1);

    // The strip takes some of the height, and the notice stays.
    await page.waitForTimeout(500);
    await row(page, 'Bill 3.').getByRole('button', { name: '2 hours' }).click();
    await expect(strip(page)).toContainText('Snoozed until');
    if (isInSight) await expect(again).toBeInViewport({ ratio: 1 });
  });
}

test('a press that waits moves nothing under an owner who scrolled on', async ({ page }) => {
  await answerReminders(page, dueOnes(12));
  await page.goto('/reminders/3');
  const { promise, resolve } = Promise.withResolvers<void>();
  await page.route('**/api/reminders/*/*', async (route) => {
    await promise;
    await route.fallback();
  });
  await expect(row(page, 'Bill 3.')).toBeVisible();
  await page.waitForTimeout(500);
  await row(page, 'Bill 3.').getByRole('button', { name: '2 hours' }).click();
  await row(page, 'Bill 7.').evaluate((one) => one.scrollIntoView());
  await page.waitForTimeout(100);
  const before = (await row(page, 'Bill 7.').boundingBox())?.y;
  // Its own button has the focus no more, which would draw the list to the next row.
  await region(page).evaluate((element) => element.focus());
  resolve();
  await expect(strip(page)).toContainText('Snoozed until');
  expect((await row(page, 'Bill 7.').boundingBox())?.y).toBe(before);
});
