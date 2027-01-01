import { expect, type Locator, type Page } from '@playwright/test';
import { makeChat, placeOf, REPLY_TIMEOUT, test, WHOLE_REPLY } from './page-test.ts';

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
const REMINDERS = [
  {
    ...COMING,
    id: '1',
    words: 'W'.repeat(200),
    state: 'due',
    nextWords: null,
    dueAt: '2026-12-31T12:30:00.000Z',
    dueWords: 'Thu 31 Dec 2026, 18:00',
  },
  {
    ...COMING,
    id: '2',
    words: 'Pays \u202Eeht rent',
    state: 'snoozed',
    nextWords: null,
    snoozedUntilWords: 'Thu 31 Dec 2026, 18:34',
  },
  {
    ...COMING,
    id: '3',
    // Marks stacked on one letter reach far over their line.
    words: `Water the pla${'\u0301'.repeat(60)}nts`,
    repeat: 'year',
    repeatWords: 'Every year on 29 February, or 28 February in other years, at 09:00',
  },
  {
    ...COMING,
    id: '4',
    state: 'paused',
    nextWords: null,
    repeat: 'month',
    repeatWords: 'Every month on the 31st, or the last day of a shorter month, at 09:00',
  },
  { ...COMING, id: '5', state: 'done', nextWords: null, goneOnWords: 'Thu 7 Jan 2027, 17:20' },
];

/** What scrolls under the bar. */
function region(page: Page) {
  return page.locator('main').getByRole('group', { name: 'Reminders' });
}

function rows(page: Page) {
  return region(page).getByRole('listitem');
}

async function answerReminders(page: Page, reminders: object[]) {
  await page.route('**/api/reminders', (route) =>
    route.fulfill({ json: { nowWords: 'Thu 31 Dec 2026, 18:04', reminders } }),
  );
}

/** Within the page, as the browser's Forward leads there. */
async function goToReminders(page: Page) {
  await page.evaluate(() => {
    history.pushState(null, '', '/reminders');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(region(page)).toBeFocused();
}

/** How many lines each match of the pattern stands on. */
function linesOfMatches(line: Locator, pattern: string) {
  return line.evaluate((element, source) => {
    const text = element.firstChild as Text;
    return [...text.data.matchAll(new RegExp(source, 'g'))].map((match) => {
      const range = document.createRange();
      range.setStart(text, match.index);
      range.setEnd(text, match.index + match[0].length);
      return new Set(Array.from(range.getClientRects(), ({ top }) => top)).size;
    });
  }, pattern);
}

const WIDTHS = [
  { width: 390, height: 844, textSize: '100%' },
  { width: 1280, height: 800, textSize: '100%' },
  { width: 320, height: 640, textSize: '200%' },
];

for (const { width, height, textSize } of WIDTHS) {
  test(`the list keeps to its column at ${width} px with text at ${textSize}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await answerReminders(page, REMINDERS);
    await page.goto('/reminders');
    // As the text size of the browser's settings does it: every size of the page is in rem.
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    await expect(page).toHaveTitle('Reminders – Gengar');
    await expect(rows(page)).toHaveCount(5);
    await expect(rows(page).nth(1)).toContainText('Pays [U+202E]eht rent');

    // Nothing makes the page wider than it is.
    expect(await region(page).evaluate((one) => one.scrollWidth - one.clientWidth)).toBe(0);
    const column = await placeOf(rows(page).first());
    expect(column.left).toBeGreaterThanOrEqual(16);
    expect(column.right).toBeLessThanOrEqual(width - 16);
    expect(column.right - column.left).toBeLessThanOrEqual(600);
    for (const words of await region(page).locator('bdi').all()) {
      const { left, right } = await placeOf(words);
      expect(left).toBeGreaterThanOrEqual(column.left);
      expect(right).toBeLessThanOrEqual(column.right);
      const lines = await words.evaluate(
        (element) => element.clientHeight / Number.parseFloat(getComputedStyle(element).lineHeight),
      );
      const isOpen = await words.evaluate(
        (element) => element.closest('li')?.querySelector('.reminder-row-acts') !== null,
      );
      if (!isOpen) expect(Math.round(lines)).toBeLessThanOrEqual(3);
      await expect(words).toHaveCSS('clip-path', 'inset(0px)');
    }

    const lines = await region(page).locator('li > p').all();
    expect(lines).toHaveLength(7);
    for (const line of lines) {
      const shown = (await line.textContent()) ?? '';
      const wholes = await linesOfMatches(line, '\\d\\d:\\d\\d|\\d{1,2}\\s[A-Z][a-z]+');
      expect(new Set(wholes), shown).toEqual(new Set(shown === 'Done' ? [] : [1]));
      expect(await line.evaluate((one) => one.scrollWidth - one.clientWidth), shown).toBe(0);
    }

    const bar = page.getByRole('banner');
    for (const words of [
      bar.locator('h1 bdi'),
      bar.getByRole('button', { name: 'Back to chat' }),
    ]) {
      expect(await words.evaluate((one) => one.scrollWidth - one.clientWidth)).toBe(0);
      expect((await placeOf(words)).right).toBeLessThanOrEqual(width);
    }
  });
}

test('Back to chat returns to the typed text, also after a reload', async ({ page, request }) => {
  await answerReminders(page, []);
  const id = await makeChat(request, 'How deep do leeks go?');
  await page.goto(`/chats/${id}`);
  await expect(page.getByText(WHOLE_REPLY)).toBeVisible(REPLY_TIMEOUT);
  const field = page.getByRole('textbox', { name: 'Message' });
  await field.fill('And the onions?');
  await goToReminders(page);
  await expect(page.getByText('No reminders yet.')).toBeVisible();
  await expect(field).toHaveCount(0);

  await page.reload();
  await expect(page).toHaveURL('/reminders');
  await expect(region(page)).toBeFocused();
  await expect(page.locator('main :focus-visible')).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to chat' }).click();
  await expect(page).toHaveURL(`/chats/${id}`);
  await expect(field).toHaveValue('And the onions?');
});

test('a page key skips no line under the notice of a failed read', async ({ page }) => {
  const reminders = Array.from({ length: 60 }, (_, index) => ({ ...COMING, id: `${index + 1}` }));
  await answerReminders(page, reminders);
  await page.goto('/reminders');
  await expect(rows(page)).toHaveCount(60);
  await page.route('**/api/reminders', (route) => route.abort());
  await page.evaluate(() => void window.dispatchEvent(new Event('focus')));
  const alert = region(page).getByRole('alert');
  await expect(alert).toHaveText('The reminders did not load.');
  await expect(rows(page)).toHaveCount(60);

  const scrolled = () => region(page).evaluate((element) => element.scrollTop);
  const before = await scrolled();
  const notice = await placeOf(region(page).locator('.all-memories-notice'));
  const view = await placeOf(region(page));
  await page.keyboard.press('PageDown');
  await expect.poll(scrolled).toBeGreaterThan(before);
  // The scroll glides, and is measured from where it ends.
  await page.waitForTimeout(400);
  expect((await scrolled()) - before).toBeLessThanOrEqual(view.bottom - notice.bottom);
  await expect(alert).toBeInViewport();

  await answerReminders(page, reminders);
  await region(page).getByRole('button', { name: 'Try again' }).click();
  await expect(alert).toHaveCount(0);
  await expect(region(page)).toBeFocused();
});
