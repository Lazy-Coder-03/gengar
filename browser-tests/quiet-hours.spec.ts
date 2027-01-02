import { expect, type Locator, type Page } from '@playwright/test';
import { placeOf, test } from './page-test.ts';

const CHANGED =
  'Quiet from 21:15 to 06:45. Loops run, but tell you nothing until then. Reminders still come.';
const OFF = 'No quiet hours. Loops can notify you at any time.';
const SAME_TIMES = 'From and To are the same. Choose two different times.';

const WIDTHS = [
  { width: 390, height: 844, textSize: '100%' },
  { width: 320, height: 640, textSize: '200%' },
];
type Width = (typeof WIDTHS)[number];
type QuietHours = { from: string; to: string } | null;

/** Answers for the server, which keeps the quiet hours it is told, and refuses equal times. */
async function answer(page: Page, quietHours: QuietHours, { isRead = true } = {}) {
  // A browser of a server blocks notifications, and the part then says that instead.
  await page.addInitScript(() => {
    Object.defineProperty(Notification, 'permission', { get: () => 'default' });
  });
  const settings = { publicKey: 'BA', hideWords: false, devicesOn: 2, quietHours };
  const sent: unknown[] = [];
  await page.route('**/api/reminders', (route) =>
    route.fulfill({ json: { nowWords: 'Fri 1 Jan 2027, 10:20', reminders: [] } }),
  );
  await page.route('**/api/loops**', (route) => {
    const line = '$3.10 of $50.00 used this month. The next month starts on Mon 1 Feb 2027.';
    const all = { usedUsd: 3.1, limitUsd: 50, line };
    return route.fulfill({ json: { loops: [], all, zoneLine: 'Times are Kolkata time.' } });
  });
  await page.route(/\/api\/push(\/|$)/, (route) => {
    const request = route.request();
    if (new URL(request.url()).pathname !== '/api/push/quiet-hours') {
      return isRead ? route.fulfill({ json: settings }) : route.fulfill({ status: 500, json: {} });
    }
    const body = request.postDataJSON();
    sent.push(body);
    if (!body.off && body.from === body.to) {
      return route.fulfill({ status: 400, json: { error: SAME_TIMES } });
    }
    settings.quietHours = body.off ? null : body;
    return route.fulfill({ status: 204 });
  });
  return sent;
}

/** With the text size of the browser's settings: every size of the page is in rem. */
async function open(page: Page, address: string, { width, height, textSize }: Width) {
  await page.setViewportSize({ width, height });
  await page.goto(address);
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = size;
  }, textSize);
  await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
  await waitForPause(page);
}

/** The pause after the page came or changed. */
async function waitForPause(page: Page) {
  await page.waitForTimeout(500);
}

function part(page: Page) {
  return page.locator('main .reminder-notifications').filter({ visible: true });
}

function button(page: Page, name: string) {
  return part(page).getByRole('button', { name, exact: true });
}

function boxOf(locator: Locator) {
  return locator.evaluate((element) => element.getBoundingClientRect().toJSON());
}

/** Whole in the view and in its column, and high enough where it can be pressed. */
async function expectWhole(page: Page, shown: Locator) {
  await shown.scrollIntoViewIfNeeded();
  await expect(shown).toBeInViewport({ ratio: 1 });
  const width = page.viewportSize()?.width ?? 0;
  const place = await placeOf(shown);
  expect(place.left).toBeGreaterThanOrEqual(16);
  expect(place.right).toBeLessThanOrEqual(width - 16);
  expect(await shown.evaluate((one) => one.scrollWidth - one.clientWidth)).toBeLessThan(1);
  if (await shown.evaluate((one) => one.matches('button, input'))) {
    expect((await boxOf(shown)).height).toBeGreaterThanOrEqual(44);
  }
}

for (const size of WIDTHS) {
  const label = `${size.width} px, ${size.textSize}`;

  test(`change, ${label}`, async ({ page }) => {
    const sent = await answer(page, { from: '21:15', to: '06:45' });
    await open(page, '/loops', size);
    const sentence = part(page).getByText(CHANGED, { exact: true });
    await expectWhole(page, sentence);
    await expectWhole(page, button(page, 'Change'));
    await expectWhole(page, button(page, 'Turn off, quiet hours'));

    await button(page, 'Change').click();
    const from = part(page).getByLabel('From', { exact: true });
    const to = part(page).getByLabel('To', { exact: true });
    await expect(from).toBeFocused();
    await expect(from).toHaveValue('21:15');
    await expect(to).toHaveValue('06:45');
    // Side by side where there is room, else under each other.
    const [first, second] = [await boxOf(from), await boxOf(to)];
    if (size.width === 390) expect(second.top).toBe(first.top);
    else expect(second.top).toBeGreaterThanOrEqual(first.bottom);
    for (const one of [from, to, button(page, 'Cancel'), button(page, 'Save')]) {
      await expectWhole(page, one);
    }
    await from.fill('23:30');
    await waitForPause(page);
    await button(page, 'Save').click();
    const saved = part(page).getByText(/^Quiet from 23:30 to 06:45\./);
    // In sight as it comes, before anything scrolls to it.
    await expect(saved).toBeInViewport({ ratio: 1 });
    await expectWhole(page, saved);
    await expect(button(page, 'Change')).toBeFocused();
    expect(sent).toEqual([{ from: '23:30', to: '06:45' }]);
  });

  test(`turn off, ${label}`, async ({ page }) => {
    const sent = await answer(page, { from: '22:00', to: '07:00' });
    await open(page, '/reminders', size);
    await button(page, 'Turn off, quiet hours').click();
    await expectWhole(page, part(page).getByText(OFF, { exact: true }));
    const set = button(page, 'Set quiet hours');
    await expectWhole(page, set);
    await expect(set).toBeFocused();
    await expect(button(page, 'Turn off, quiet hours')).toHaveCount(0);
    await expect(button(page, 'Change')).toHaveCount(0);
    expect(sent).toEqual([{ off: true }]);
  });

  test(`the same time, ${label}`, async ({ page }) => {
    await answer(page, null);
    await open(page, '/loops', size);
    await button(page, 'Set quiet hours').click();
    await part(page).getByLabel('From', { exact: true }).fill('08:00');
    await part(page).getByLabel('To', { exact: true }).fill('08:00');
    await waitForPause(page);
    await button(page, 'Save').click();
    const alert = part(page).getByRole('alert');
    await expect(alert).toHaveText(SAME_TIMES);
    await expect(alert).toBeInViewport({ ratio: 1 });
    await expect(part(page).getByLabel('To', { exact: true })).toHaveValue('08:00');
    await expectWhole(page, button(page, 'Save'));
  });

  test(`not read, ${label}`, async ({ page }) => {
    await answer(page, { from: '22:00', to: '07:00' }, { isRead: false });
    await open(page, '/reminders', size);
    await expect(part(page).getByText('This device gets no notifications.')).toBeVisible();
    await expect(part(page).getByText(/quiet hours|^Quiet from/i)).toHaveCount(0);
    await expect(part(page).getByRole('button', { name: /quiet|^Change$/i })).toHaveCount(0);
  });
}

for (const address of ['/loops', '/reminders']) {
  test(`opened at the foot of a low screen, the buttons are in sight, on ${address}`, async ({
    page,
  }) => {
    await answer(page, { from: '22:00', to: '07:00' });
    await open(page, address, { width: 390, height: 664, textSize: '100%' });
    const change = button(page, 'Change');
    await change.evaluate((element) => element.scrollIntoView({ block: 'end' }));
    await waitForPause(page);
    await change.click();
    await expect(part(page).getByLabel('From', { exact: true })).toBeFocused();
    for (const name of ['Cancel', 'Save']) {
      await expect(button(page, name)).toBeInViewport({ ratio: 1 });
    }
  });
}

test('the answer of Turn off stays in sight as the line of an ended login comes in', async ({
  page,
}) => {
  await answer(page, { from: '22:00', to: '07:00' });
  let isLoginEnded = false;
  await page.route(/\/api\/push(\/|$)/, async (route) => {
    const isPress = new URL(route.request().url()).pathname === '/api/push/quiet-hours';
    if (isPress) isLoginEnded = true;
    if (!isLoginEnded) return route.fallback();
    // The read that tells the page of the login comes after the answer of the press.
    if (!isPress) await new Promise((resolve) => setTimeout(resolve, 500));
    return route.fulfill({ status: 401, json: {} });
  });
  await open(page, '/loops', { width: 1280, height: 800, textSize: '100%' });
  await page.locator('main').getByRole('button', { name: 'Change', exact: true }).first().click();
  const turnOff = button(page, 'Turn off, quiet hours');
  await turnOff.evaluate((element) => element.scrollIntoView({ block: 'end' }));
  await waitForPause(page);
  await turnOff.click();
  await expect(page.getByText(/Logging in here drops what you typed\./)).toBeAttached();
  await expect(part(page).getByRole('alert')).toBeInViewport({ ratio: 1 });
});

test('a setting that a later look closes leaves the page where the owner is', async ({ page }) => {
  await answer(page, { from: '22:00', to: '07:00' });
  let isCut = false;
  await page.route(/\/api\/push(\/|$)/, (route) => {
    const request = route.request();
    if (new URL(request.url()).pathname === '/api/push/quiet-hours') {
      isCut = true;
      return route.abort();
    }
    // The server stored it, and its answer and the read after it are lost.
    if (isCut) return route.abort();
    return route.fallback();
  });
  await open(page, '/reminders', { width: 320, height: 640, textSize: '200%' });
  await button(page, 'Change').click();
  await waitForPause(page);
  await button(page, 'Save').click();
  await expect(part(page).getByRole('alert')).toBeVisible();
  const region = page.locator('main .memories-page').filter({ visible: true });
  await region.evaluate((element) => element.scrollTo(0, 0));
  await expect(button(page, 'Save')).not.toBeInViewport();
  isCut = false;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(part(page).getByRole('form')).toHaveCount(0);
  await waitForPause(page);
  expect(await region.evaluate((element) => element.scrollTop)).toBe(0);
});
