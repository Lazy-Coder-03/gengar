import { randomUUID } from 'node:crypto';
import { expect, type Locator, type Page } from '@playwright/test';
import { placeOf, test } from './page-test.ts';

const COMING = {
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
const LONG_REFUSAL =
  'Not saved: the words hold a hidden character that turns the direction of text. Leave it out.';
const WIDTHS = [
  { width: 390, height: 844, textSize: '100%' },
  { width: 1280, height: 800, textSize: '100%' },
  { width: 320, height: 640, textSize: '200%' },
];

/** A day as its field takes it and as the server writes it. Sunday is 0, and lies 8 to 14 days ahead. */
function comingDay(daysAfterSunday: number) {
  const day = new Date();
  day.setUTCDate(day.getUTCDate() + 14 - day.getUTCDay() + daysAfterSunday);
  const [weekday, date, month, year] = day.toUTCString().split(/,? /);
  return {
    value: day.toISOString().slice(0, 10),
    words: `${weekday} ${Number(date)} ${month} ${year}`,
  };
}

/** What scrolls under the bar. */
function region(page: Page) {
  return page.locator('main').getByRole('group', { name: 'Reminders' });
}

function field(page: Page, name: string) {
  return page.getByLabel(name, { exact: true });
}

/** Answers for the server, which has these and refuses each form. */
async function answerReminders(page: Page, count: number) {
  const reminders = Array.from({ length: count }, (_, index) => ({
    ...COMING,
    id: `${index + 1}`,
    words: `Bill ${index + 1}.`,
  }));
  await page.route('**/api/reminders', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ json: { nowWords: 'Thu 31 Dec 2026, 18:04', reminders } });
    }
    return route.fulfill({ status: 400, json: { error: LONG_REFUSAL } });
  });
}

/** As the text size of the browser's settings does it: every size of the page is in rem. */
async function setTextSize(page: Page, textSize: string) {
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = size;
  }, textSize);
}

/** The pause after the list or the form came. */
async function waitForPause(page: Page) {
  await page.waitForTimeout(500);
}

/** From the chat, as the owner comes, and not by the address. */
async function openByLink(page: Page) {
  await page.goto('/');
  const opener = page.getByRole('button', { name: 'Open the chat list' });
  if (await opener.isVisible()) await opener.click();
  const list = page.getByRole('navigation', { name: 'Chats' }).filter({ visible: true });
  await list.getByRole('link', { name: 'Reminders' }).click();
  await expect(page).toHaveURL(/\/reminders$/);
}

async function openForm(page: Page) {
  const opener = region(page).getByRole('button', { name: 'New reminder' });
  await expect(opener).toBeVisible();
  await waitForPause(page);
  await opener.click();
  await expect(field(page, 'What')).toBeFocused();
  await waitForPause(page);
}

/** How far the words of a control reach past it, where that is more than nothing. */
function cutIn(control: Locator) {
  return control.evaluate((one) => {
    const words = document.createRange();
    words.selectNodeContents(one);
    const inner = words.getBoundingClientRect();
    const outer = one.getBoundingClientRect();
    return Math.max(
      outer.left - inner.left,
      inner.right - outer.right,
      inner.bottom - outer.bottom,
    );
  });
}

for (const { width, height, textSize } of WIDTHS) {
  test(`the form is whole at ${width} px with text at ${textSize}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await answerReminders(page, 1);
    await page.goto('/reminders');
    await setTextSize(page, textSize);
    await openForm(page);
    await field(page, 'What').fill('W'.repeat(200));
    // The words that the form begins with are its longest choice, and nothing of them is cut.
    await expect(field(page, 'Repeat')).toHaveValue('none');
    const choice = await field(page, 'Repeat').evaluate((select: HTMLSelectElement) => {
      const style = getComputedStyle(select);
      const pen = document.createElement('canvas').getContext('2d');
      if (!pen) throw new Error('The browser measures no words.');
      pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const words = pen.measureText(select.selectedOptions[0]?.text ?? '').width;
      const sides = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
      const lines = Math.ceil(words / (select.clientWidth - sides));
      return { height: select.clientHeight, needed: lines * Number.parseFloat(style.lineHeight) };
    });
    expect(choice.height).toBeGreaterThanOrEqual(choice.needed);
    await field(page, 'Repeat').selectOption('Every week');

    const form = page.getByRole('form', { name: 'New reminder' });
    const column = await placeOf(form);
    const fields = ['What', 'Day', 'Time', 'Repeat'].map((name) => field(page, name));
    for (const field of fields) {
      const box = await field.boundingBox();
      expect(box?.x).toBeGreaterThanOrEqual(column.left);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(column.right);
      expect(box?.height).toBeGreaterThanOrEqual(44);
    }
    // The day and the time are whole, with the sign that opens the browser's own choice.
    for (const name of ['Day', 'Time']) {
      const room = await field(page, name).evaluate((one) => [
        one.scrollWidth - one.clientWidth,
        one.scrollHeight - one.clientHeight,
      ]);
      expect(room, name).toEqual([0, 0]);
    }
    const day = await field(page, 'Day').boundingBox();
    const time = await field(page, 'Time').boundingBox();
    if (textSize === '100%') expect(time?.y).toBe(day?.y);
    else expect(time?.y).toBeGreaterThan((day?.y ?? 0) + (day?.height ?? 0));

    const weekDays = await page.getByRole('group', { name: 'On' }).locator('label').all();
    expect(weekDays).toHaveLength(7);
    for (const weekDay of weekDays) {
      const box = await weekDay.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(64);
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(await cutIn(weekDay)).toBeLessThanOrEqual(0);
    }

    await page.getByRole('button', { name: 'Set reminder' }).click();
    const refusal = page.getByRole('alert');
    await expect(refusal).toHaveText(LONG_REFUSAL);
    await expect(refusal).toBeInViewport({ ratio: 1 });
    const cancel = page.getByRole('button', { name: 'Cancel' });
    const save = page.getByRole('button', { name: 'Set reminder' });
    for (const button of [cancel, save]) {
      const box = await button.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(104);
      expect(box?.height).toBeGreaterThanOrEqual(48);
      expect(await cutIn(button)).toBeLessThanOrEqual(0);
    }
    expect((await placeOf(cancel)).left).toBeCloseTo(column.left, 0);
    expect((await placeOf(save)).right).toBeCloseTo(column.right, 0);
    expect(await region(page).evaluate((one) => one.scrollWidth - one.clientWidth)).toBe(0);
  });

  test(`Reminders stands over Memories at ${width} px with text at ${textSize}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await answerReminders(page, 1);
    await page.goto('/');
    await setTextSize(page, textSize);
    const opener = page.getByRole('button', { name: 'Open the chat list' });
    if (await opener.isVisible()) await opener.click();
    const list = page.getByRole('navigation', { name: 'Chats' }).filter({ visible: true });
    const reminders = list.getByRole('link', { name: 'Reminders' });
    const memories = list.getByRole('link', { name: 'Memories' });
    await reminders.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    const over = await reminders.boundingBox();
    const under = await memories.boundingBox();
    expect(over?.height).toBeGreaterThanOrEqual(44);
    expect((over?.y ?? 0) + (over?.height ?? 0)).toBeCloseTo(under?.y ?? 0, 0);
    expect(over?.width).toBe(under?.width);
    expect(await cutIn(reminders)).toBeLessThanOrEqual(0);

    await reminders.click();
    await expect(page).toHaveURL(/\/reminders$/);
    await expect(page.getByText('Bill 1.')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(region(page)).toBeFocused();
  });
}

for (const width of [320, 390, 1280]) {
  test(`the form shows long words to check whole at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const words = `${'W'.repeat(100)} ${'by the far window '.repeat(5)}`.trim();
    const reminders = [{ ...COMING, id: '1', words, madeBesideOtherText: true }];
    await page.route('**/api/reminders', (route) =>
      route.fulfill({ json: { nowWords: 'Thu 31 Dec 2026, 18:04', reminders } }),
    );
    await page.goto('/reminders/1');
    const edit = region(page).getByRole('button', { name: 'Edit' });
    await expect(edit).toBeVisible();
    await waitForPause(page);
    await edit.click();
    const stored = page.getByRole('form', { name: 'Edit reminder' }).getByText(words);
    await expect(stored).toBeInViewport({ ratio: 1 });
    expect(await cutIn(stored)).toBeLessThanOrEqual(1);
    expect(await cutIn(page.locator('.reminder-form-stored-words'))).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  });
}

test('on a low page a refusal comes into sight', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 300 });
  await answerReminders(page, 1);
  await page.goto('/reminders');
  await openForm(page);
  await field(page, 'What').fill('Repot the fern');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toBeInViewport({ ratio: 1 });
  await expect(field(page, 'What')).toBeFocused();
});

for (const { width, height, textSize } of [
  { width: 844, height: 390, textSize: '100%' },
  { width: 320, height: 640, textSize: '200%' },
]) {
  test(`the button that a sentence names is in sight at ${width} by ${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await answerReminders(page, 1);
    await page.goto('/reminders');
    await setTextSize(page, textSize);
    await openForm(page);
    await field(page, 'What').fill('Repot the fern');
    await page.route('**/api/reminders', (route) => {
      return route.request().method() === 'GET' ? route.fallback() : route.abort();
    });
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alert')).toContainText('Press Set reminder again');
    await expect(page.getByRole('alert')).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: 'Set reminder' })).toBeInViewport({ ratio: 1 });

    await region(page).evaluate((one) => one.scrollTo(0, 0));
    await waitForPause(page);
    await page.route('**/api/reminders', (route) => {
      return route.fulfill({ status: 401, json: { error: 'The login has ended.' } });
    });
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alert')).toContainText('Your login has ended.');
    await expect(page.getByRole('alert')).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: 'Log in again' })).toBeInViewport({ ratio: 1 });
  });
}

test('the ring of each weekday is in sight while Tab goes through them', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await answerReminders(page, 1);
  await page.goto('/reminders');
  await setTextSize(page, '200%');
  await openForm(page);
  await field(page, 'Repeat').selectOption('Every week');
  await field(page, 'Repeat').focus();
  const view = await region(page).boundingBox();
  for (const day of await page.getByRole('checkbox').all()) {
    await page.keyboard.press('Tab');
    await expect(day).toBeFocused();
    const box = await day.boundingBox();
    if (!view || !box) throw new Error('A weekday or what scrolls is not drawn.');
    expect(box.y - view.y).toBeGreaterThanOrEqual(4);
    expect(view.y + view.height - box.y - box.height).toBeGreaterThanOrEqual(4);
  }
});

test('Back and Cancel lead from the form to the open row, and Forward stays there', async ({
  page,
}) => {
  await answerReminders(page, 40);
  await openByLink(page);
  const row = region(page).getByRole('listitem').filter({ hasText: 'Bill 30.' });
  const edit = row.getByRole('button', { name: 'Edit' });
  await expect(row).toHaveCount(1);
  await waitForPause(page);
  await row.getByRole('button').click();
  await expect(edit).toBeVisible();
  await waitForPause(page);
  await edit.scrollIntoViewIfNeeded();
  const before = await edit.boundingBox();
  await edit.click();
  await expect(field(page, 'What')).toBeFocused();
  await page.goBack();
  await expect(page.getByRole('form')).toHaveCount(0);
  await expect(edit).toBeFocused();
  expect(await edit.boundingBox()).toEqual(before);

  await page.evaluate(() => history.forward());
  await waitForPause(page);
  await expect(page).toHaveURL(/\/reminders$/);
  await expect(page.getByRole('form')).toHaveCount(0);
  await expect(edit).toBeFocused();

  // No step of the form is left behind by Cancel, nor by loading the page anew over it.
  await edit.click();
  await waitForPause(page);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(edit).toBeFocused();
  expect(await edit.boundingBox()).toEqual(before);
  await waitForPause(page);
  await edit.click();
  await expect(field(page, 'What')).toBeFocused();
  await page.reload();
  await expect(row).toHaveCount(1);
  await waitForPause(page);
  await expect(page.getByRole('form')).toHaveCount(0);
  await page.goBack();
  await expect(page).not.toHaveURL(/reminders/);
});

test('Cancel leads back to the place in the list', async ({ page }) => {
  await answerReminders(page, 40);
  await page.goto('/reminders');
  const row = region(page).getByRole('listitem').filter({ hasText: 'Bill 30.' });
  const edit = row.getByRole('button', { name: 'Edit' });
  await expect(row).toHaveCount(1);
  await waitForPause(page);
  await row.getByRole('button').click();
  await expect(edit).toBeVisible();
  await waitForPause(page);
  await edit.scrollIntoViewIfNeeded();
  const before = await edit.boundingBox();
  await edit.click();
  await expect(field(page, 'What')).toHaveValue('Bill 30.');
  await expect(field(page, 'What')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(edit).toBeFocused();
  expect(await edit.boundingBox()).toEqual(before);
});

test('Escape closes an open choice of the browser first, and then the form', async ({ page }) => {
  await answerReminders(page, 1);
  await page.goto('/reminders');
  await openForm(page);
  for (const name of ['Repeat', 'Day']) {
    await field(page, name).focus();
    await page.keyboard.press(name === 'Day' ? 'Alt+ArrowDown' : 'Space');
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    await expect(page.getByRole('form'), name).toBeVisible();
  }
  await page.keyboard.press('Escape');
  await expect(page.getByRole('form')).toHaveCount(0);
});

test('a refusal that comes after Back stands whole under the list', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await answerReminders(page, 1);
  await page.goto('/reminders');
  await setTextSize(page, '200%');
  await openForm(page);
  const { promise: isBack, resolve: answerNow } = Promise.withResolvers<void>();
  await page.route('**/api/reminders', async (route) => {
    if (route.request().method() === 'POST') await isBack;
    await route.fallback();
  });
  await field(page, 'What').fill('W'.repeat(200));
  await page.keyboard.press('Enter');
  await page.goBack();
  await expect(page.getByText('Bill 1.')).toBeVisible();
  answerNow();
  const refusal = page.getByRole('alert');
  await expect(refusal).toContainText('Not saved:');
  expect(await cutIn(refusal)).toBeLessThanOrEqual(0);
  const strip = page.locator('.reminders-page-strip');
  expect(await strip.evaluate((one) => one.scrollWidth - one.clientWidth)).toBe(0);
  expect((await strip.boundingBox())?.height).toBeLessThanOrEqual(0.4 * 640);
});

test('a reminder is made, deleted and brought back on the server itself', async ({ page }) => {
  const words = `Repot the fern ${randomUUID().slice(0, 8)}`;
  const sunday = comingDay(0);
  const monday = comingDay(1);
  await openByLink(page);
  await openForm(page);
  await field(page, 'What').fill(words);
  await field(page, 'Day').fill(sunday.value);
  await field(page, 'Time').fill('09:30');
  await field(page, 'Repeat').selectOption('Every week');
  await expect(page.getByRole('checkbox', { name: 'Sunday' })).toBeChecked();
  await page.getByRole('checkbox', { name: 'Monday' }).check();
  await page.keyboard.press('Enter');
  const row = region(page).getByRole('listitem').filter({ hasText: words });
  await expect(row).toContainText('Every Monday and Sunday at 09:30');
  await expect(page.locator('.frame > [role="status"]')).toHaveText(
    `Reminder set: ${words}, ${sunday.words}, 09:30`,
  );
  const opener = row.getByRole('button', { name: words });
  await expect(opener).toBeFocused();
  await waitForPause(page);
  await expect(opener).toHaveAttribute('aria-expanded', 'true');

  await row.getByRole('button', { name: 'Delete' }).click();
  await expect(row).toContainText('Gone on');
  await waitForPause(page);
  // The row that was saved is still open.
  await row.getByRole('button', { name: 'Set again' }).click();
  await expect(field(page, 'Time')).toHaveValue('09:30');
  await field(page, 'Repeat').selectOption('Does not repeat');
  await field(page, 'Day').fill('2020-01-01');
  await waitForPause(page);
  await page.getByRole('button', { name: 'Set reminder' }).click();
  await expect(page.getByRole('alert')).toContainText('Not saved');
  await field(page, 'Day').fill(monday.value);
  await waitForPause(page);
  await page.getByRole('button', { name: 'Set reminder' }).click();
  await expect(row).toContainText(`${monday.words}, 09:30`);

  await waitForPause(page);
  await row.getByRole('button', { name: 'Delete' }).click();
  await expect(row).toContainText('Gone on');
});
