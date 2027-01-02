import { randomUUID } from 'node:crypto';
import { expect, type Locator, type Page } from '@playwright/test';
import { answerNoMemories, test } from './page-test.ts';

// The small browser that Playwright takes without a window shows no notification, and the whole one,
// which is installed with it, does. It shows them itself, and not on the desktop of who runs this.
test.use({
  channel: [({ channel }, use) => use(channel ?? 'chromium'), { scope: 'worker' }],
  launchOptions: { env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: 'disabled:' } },
});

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

const MESSAGE = {
  error: null,
  lastEventNumber: null,
  sendId: null,
  createdAt: '2027-01-01T03:30:00.000Z',
  files: [],
  toolCalls: [],
  commands: [] as object[],
  status: null as string | null,
  model: null,
  effort: null,
  costUsd: null,
  usage: null,
  contextUse: null,
};
const COMMAND = {
  id: '5',
  replyId: '2',
  askedByToolCallId: null,
  command: 'rm old-photos.zip',
  timeout: null,
  status: 'waiting',
  isSudo: false,
  protectedService: null,
  waitsBecause: 'delete',
  warning: null,
  cannotRunMessage: null,
  canAlwaysAllow: true,
  isAlwaysAllowed: false,
  explanation: 'It deletes one file. That cannot be undone.',
  usedByToolCallId: null,
  loopClosed: null,
  createdAt: MESSAGE.createdAt,
  decidedAt: null,
};

/** Answers for the server, which has 40, of which the last is far out of sight. */
async function answerReminders(page: Page) {
  const reminders = Array.from({ length: 40 }, (_, index) => ({
    ...COMING,
    id: `${index + 1}`,
    words: `Bill ${index + 1}.`,
  }));
  await page.route('**/api/reminders', (route) =>
    route.fulfill({ json: { nowWords: 'Thu 31 Dec 2026, 18:04', reminders } }),
  );
}

/** What scrolls under the bar. */
function region(page: Page) {
  return page.locator('main').getByRole('group', { name: 'Reminders' });
}

/** A browser without a person has no tap on a notification, so the worker itself sends its message. */
async function tap(page: Page, address: string) {
  const [worker] = page.context().serviceWorkers();
  if (!worker) throw new Error('The page has no worker.');
  await worker.evaluate(async (opened) => {
    const scope = globalThis as unknown as {
      clients: {
        matchAll(options: object): Promise<{ postMessage(message: object): void }[]>;
      };
    };
    const [lastUsed] = await scope.clients.matchAll({ type: 'window', includeUncontrolled: true });
    lastUsed?.postMessage({ type: 'open-reminders', address: opened });
  }, address);
}

/** Of the documents that the worker finds. */
async function addressesOfPages(page: Page) {
  const [worker] = page.context().serviceWorkers();
  return worker?.evaluate(async () => {
    const scope = globalThis as unknown as {
      clients: { matchAll(options: object): Promise<{ url: string }[]> };
    };
    const pages = await scope.clients.matchAll({ type: 'window', includeUncontrolled: true });
    return pages.map(({ url }) => new URL(url).pathname);
  });
}

async function openWithWorker(page: Page, address: string) {
  await page.goto(address);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.context().serviceWorkers().length).toBe(1);
}

test('the page has an active worker, which the server gives with its policy', async ({ page }) => {
  const consoleWords: string[] = [];
  page.on('console', (message) => consoleWords.push(message.text()));
  await openWithWorker(page, '/');
  const state = await page.evaluate(async () => {
    const { active, scope } = await navigator.serviceWorker.ready;
    return { script: active?.scriptURL, scope };
  });
  const { origin } = new URL(page.url());
  expect(state).toEqual({ script: `${origin}/service-worker.js`, scope: `${origin}/` });
  const response = await page.request.get('/service-worker.js');
  expect(response.headers()['content-security-policy']).toContain("default-src 'none'");
  expect(response.headers()['content-type']).toContain('javascript');
  expect(consoleWords).toEqual([]);
});

test('a worker that cannot be registered leaves the page as it is', async ({ page }) => {
  await page.route('**/service-worker.js', (route) => route.fulfill({ status: 401 }));
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await page.waitForTimeout(300);
  expect(errors).toEqual([]);
});

test('a tap while the page still loads is kept until the page can follow it', async ({ page }) => {
  await answerReminders(page);
  await openWithWorker(page, '/');
  let isScriptGiven = false;
  await page.route(/\/assets\/.*\.js$/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    isScriptGiven = true;
    await route.continue();
  });
  // Another document, which the worker can tell apart from the one before by its address.
  await page.goto('/reminders/7', { waitUntil: 'commit' });
  await expect.poll(() => addressesOfPages(page)).toEqual(['/reminders/7']);
  await tap(page, '/reminders/20');
  await tap(page, '/reminders/30');
  expect(isScriptGiven).toBe(false);
  await expect(page).toHaveURL(/\/reminders\/30$/);
  const row = region(page).getByRole('listitem').filter({ hasText: 'Bill 30.' });
  await expect(row).toBeFocused();
});

test('a tap shows the row in the open page, and what is typed in the chat stays', async ({
  page,
}) => {
  await answerReminders(page);
  await openWithWorker(page, '/');
  await page.evaluate(() => Reflect.set(window, 'isLoadedOnce', true));
  await page.getByRole('textbox', { name: 'Message' }).fill('How often does a fern need water?');
  await tap(page, '/reminders/30');
  await expect(page).toHaveURL(/\/reminders\/30$/);
  const row = region(page).getByRole('listitem').filter({ hasText: 'Bill 30.' });
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport({ ratio: 1 });
  await page.goBack();
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue(
    'How often does a fern need water?',
  );
  expect(await page.evaluate(() => Reflect.get(window, 'isLoadedOnce'))).toBe(true);
});

test("a loop's tap shows the run at its command, and what is typed in the chat stays", async ({
  page,
}) => {
  const loop = { id: '3', name: 'Free disk space', state: 'waiting' };
  const run = {
    chatId: '999999',
    markerLine: 'Run of Fri 1 Jan 2027, 09:00',
    state: 'waiting',
    result: null,
    statusLine: null,
    costLine: null,
  };
  const messages = [
    { ...MESSAGE, id: '1', role: 'user', text: 'Look at every disk.' },
    { ...MESSAGE, id: '2', role: 'assistant', text: '', status: 'done', commands: [COMMAND] },
  ];
  await page.route('**/api/loops/3', (route) => route.fulfill({ json: { loop } }));
  await page.route('**/api/loops/3/runs/9', (route) => route.fulfill({ json: run }));
  await answerNoMemories(page, `/chats/${run.chatId}`);
  await page.route(`**/api/chats/${run.chatId}`, (route) => route.fulfill({ json: { messages } }));
  await openWithWorker(page, '/');
  await page.evaluate(() => Reflect.set(window, 'isLoadedOnce', true));
  await page.getByRole('textbox', { name: 'Message' }).fill('How often does a fern need water?');
  await tap(page, '/loops/3/9');
  await expect(page).toHaveURL(/\/loops\/3\/9$/);
  const card = page.getByRole('group', { name: 'This loop wants to run a command' });
  await expect(card).toBeFocused();
  await expect(card).toBeInViewport();
  await page.goBack();
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue(
    'How often does a fern need water?',
  );
  expect(await page.evaluate(() => Reflect.get(window, 'isLoadedOnce'))).toBe(true);
});

for (const [name, button] of [
  ['the sheet of the message box', /^Model and effort/],
  ['the chat list of a phone', 'Open the chat list'],
] as const) {
  test(`a tap closes ${name}, and the row has the focus`, async ({ page }) => {
    await answerReminders(page);
    await openWithWorker(page, '/');
    const opener = page.getByRole('button', { name: button });
    test.skip(!(await opener.isVisible()), 'The chat list has a column of its own here.');
    await opener.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await tap(page, '/reminders/30');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const row = region(page).getByRole('listitem').filter({ hasText: 'Bill 30.' });
    await expect(row).toBeInViewport({ ratio: 1 });
    await page.waitForTimeout(400);
    await expect(row).toBeFocused();
  });
}

test('a tap over an open form shows the row, and the form comes back with its text', async ({
  page,
}) => {
  await answerReminders(page);
  await openWithWorker(page, '/reminders');
  const opener = region(page).getByRole('button', { name: 'New reminder' });
  await expect(opener).toBeVisible();
  await page.waitForTimeout(500);
  await opener.click();
  const words = page.getByLabel('What', { exact: true });
  await words.fill('Repot the fern');

  // One that is gone, so that no row takes the focus from the field.
  await tap(page, '/reminders/99');
  await expect(page.getByText('This reminder is gone.')).toBeVisible();
  await expect(region(page)).toBeFocused();
  await tap(page, '/reminders/30');
  const row = region(page).getByRole('listitem').filter({ hasText: 'Bill 30.' });
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport({ ratio: 1 });
  await expect(words).toBeHidden();

  await page.goBack();
  await expect(page).toHaveURL(/\/reminders\/99$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/reminders$/);
  await expect(page.getByRole('form')).toHaveCount(0);
  await page.waitForTimeout(500);
  await region(page).getByRole('button', { name: 'Go on with the new reminder' }).click();
  await expect(words).toHaveValue('Repot the fern');
  await expect(words).toBeFocused();
  await page.goBack();
  await expect(opener).toBeFocused();
  await expect(page).toHaveURL(/\/reminders$/);
});

for (const { width, height, textSize } of [
  { width: 390, height: 844, textSize: '100%' },
  { width: 320, height: 640, textSize: '200%' },
  { width: 1280, height: 800, textSize: '100%' },
]) {
  test(`the button of a form laid aside stays in sight, ${width} px wide`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await answerReminders(page);
    await openWithWorker(page, '/reminders');
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    await page.waitForTimeout(500);
    await region(page).getByRole('button', { name: 'New reminder' }).click();
    await page.getByLabel('What', { exact: true }).fill('Repot the fern');
    await tap(page, '/reminders/20');
    const row = region(page).getByRole('listitem').filter({ hasText: 'Bill 20.' });
    await expect(row).toBeFocused();
    const button = region(page).getByRole('button', { name: 'Go on with the new reminder' });

    /** In this order from the top, whole, and none over another. */
    async function expectUnderEachOther(...parts: Locator[]) {
      let end = Number.NEGATIVE_INFINITY;
      for (const one of parts) {
        await expect(one).toBeInViewport({ ratio: 1 });
        const box = await one.boundingBox();
        expect(box?.y).toBeGreaterThanOrEqual(end);
        end = (box?.y ?? 0) + (box?.height ?? 0);
      }
    }
    await expectUnderEachOther(button, row.getByText('Bill 20.'));
    // Its words end where the rows do, also on two lines.
    const wordsEnd = await button.evaluate((element) => {
      const words = document.createRange();
      words.selectNodeContents(element);
      return words.getBoundingClientRect().right;
    });
    const rowBox = await row.boundingBox();
    expect(Math.abs(wordsEnd - (rowBox?.x ?? 0) - (rowBox?.width ?? 0))).toBeLessThanOrEqual(1);

    // Backwards with the keyboard no row ends under it.
    await row.getByRole('button').first().focus();
    for (let step = 0; step < 12; step += 1) await page.keyboard.press('Shift+Tab');
    await expectUnderEachOther(button, page.locator('.reminder-row-opener:focus'));

    await page.route('**/api/reminders', (route) => route.fulfill({ status: 500 }));
    await page.evaluate(() => void window.dispatchEvent(new Event('focus')));
    const failed = region(page).getByText('The reminders did not load.');
    await expect(failed).toBeAttached();
    await tap(page, '/reminders/30');
    const next = region(page).getByRole('listitem').filter({ hasText: 'Bill 30.' });
    await expect(next).toBeFocused();
    // With large text on a small screen the notice scrolls away, as without the button.
    if (width === 320) await expectUnderEachOther(button, next.getByText('Bill 30.'));
    else await expectUnderEachOther(button, failed, next.getByText('Bill 30.'));
    await button.click();
    await expect(page.getByLabel('What', { exact: true })).toHaveValue('Repot the fern');
  });
}

test('a save that fails after a tap is told under the list, and the form keeps its text', async ({
  page,
}) => {
  await answerReminders(page);
  await openWithWorker(page, '/reminders');
  const opener = region(page).getByRole('button', { name: 'New reminder' });
  await expect(opener).toBeVisible();
  await page.waitForTimeout(500);
  await opener.click();
  const words = page.getByLabel('What', { exact: true });
  await words.fill('Repot the fern');
  let fail = () => {};
  const isTapped = new Promise<void>((resolve) => {
    fail = resolve;
  });
  await page.route('**/api/reminders', async (route) => {
    if (route.request().method() === 'GET') return route.fallback();
    await isTapped;
    return route.abort();
  });
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Set reminder' }).click();
  await tap(page, '/reminders/30');
  const row = region(page).getByRole('listitem').filter({ hasText: 'Bill 30.' });
  await expect(row).toBeFocused();
  fail();
  const alert = page.locator('main').getByRole('alert');
  await expect(alert).toHaveText(/^It is not known whether this was saved:\s*Repot the fern$/);
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport({ ratio: 1 });
  await region(page).getByRole('button', { name: 'Go on with the new reminder' }).click();
  await expect(words).toHaveValue('Repot the fern');
});

/** As the browser gives a push to the worker. No push service has a part in it. */
async function push(page: Page, text: string) {
  const devTools = await page.context().newCDPSession(page);
  const registered = new Promise<string>((resolve) => {
    devTools.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
      if (registrations[0]) resolve(registrations[0].registrationId);
    });
  });
  await devTools.send('ServiceWorker.enable');
  await devTools.send('ServiceWorker.deliverPushMessage', {
    origin: new URL(page.url()).origin,
    registrationId: await registered,
    data: text,
  });
}

/** Asked for the list while it still shows a new one, Chrome can lose that one. */
async function shownNotifications(page: Page) {
  await page.waitForTimeout(300);
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const shown = await registration.getNotifications();
    return shown.map(({ title, body, tag, data }) => ({ title, body, tag, data }));
  });
}

test('the browser shows what the worker makes of a push, one for each reminder', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['notifications']);
  await openWithWorker(page, '/');
  const { origin } = new URL(page.url());
  const notification = {
    title: 'Due Fri 1 Jan 2027, 09:00',
    body: 'Call the electrician',
    navigate: `${origin}/reminders/7`,
    tag: 'tag-of-seven',
    data: { reminderId: '7', dueAt: '2027-01-01T03:30:00.000Z' },
  };
  await push(page, JSON.stringify({ web_push: 8030, notification }));
  await expect.poll(() => shownNotifications(page)).toHaveLength(1);
  const late = { ...notification, title: 'Late, was due Fri 1 Jan 2027, 09:00' };
  await push(page, JSON.stringify({ web_push: 8030, notification: late }));
  const { title, body, tag, navigate, data } = late;
  await expect
    .poll(() => shownNotifications(page))
    .toEqual([{ title, body, tag, data: { navigate, ...data } }]);

  await push(page, 'no JSON');
  await expect.poll(() => shownNotifications(page)).toHaveLength(2);
});

/** What the scripts here use of the worker's own world, which the types of a page lack. */
type WorkerScope = {
  registration: ServiceWorkerRegistration;
  NotificationEvent: new (
    type: string,
    options: { notification: Notification; action: string },
  ) => Event;
  dispatchEvent(event: Event): void;
  fetch: typeof fetch;
};

/**
 * Presses a button of the one notification that is shown, and gives the codes of the server's
 * answers. With `answer` the server is not asked.
 */
async function pressInNotification(page: Page, action: string, answer?: object) {
  const [worker] = page.context().serviceWorkers();
  if (!worker) throw new Error('The page has no worker.');
  return worker.evaluate(
    async ([pressed, given]) => {
      const scope = globalThis as unknown as WorkerScope;
      const [notification] = await scope.registration.getNotifications();
      if (!notification) throw new Error('No notification is shown.');
      const askServer = scope.fetch;
      const codes: number[] = [];
      const isAnswered = new Promise<void>((resolve) => {
        scope.fetch = async (...request) => {
          const response = given ? Response.json(given) : await askServer(...request);
          codes.push(response.status);
          resolve();
          return response;
        };
      });
      const event = new scope.NotificationEvent('notificationclick', {
        notification,
        action: pressed,
      });
      scope.dispatchEvent(event);
      await isAnswered;
      scope.fetch = askServer;
      return codes;
    },
    [action, answer] as const,
  );
}

test('a press in a notification reaches the server, and is told only when it failed', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['notifications']);
  await openWithWorker(page, '/');
  const made = await page.request.post('/api/reminders', {
    headers: { origin: 'http://localhost' },
    data: {
      createId: randomUUID(),
      words: 'Oil the hinges',
      day: '2099-01-01',
      time: '09:00',
      repeat: 'none',
    },
  });
  const { reminder } = await made.json();
  const notification = {
    title: 'Due Fri 1 Jan 2027, 09:00',
    body: 'Oil the hinges',
    tag: 'tag-of-hinges',
    data: { reminderId: reminder.id, dueAt: '2027-01-01T03:30:00.000Z' },
  };
  await push(page, JSON.stringify({ notification }));
  await expect.poll(() => shownNotifications(page)).toHaveLength(1);

  // It is not due, so the server took the request of the worker for the owner's and refused the act.
  expect(await pressInNotification(page, 'done')).toEqual([409]);
  const told = {
    title: 'Not marked as done',
    body: 'Oil the hinges\nThis can no longer be done. Tap to see the reminder.',
    tag: notification.tag,
  };
  await expect.poll(() => shownNotifications(page)).toEqual([expect.objectContaining(told)]);

  const dueAgain = { ...notification, title: 'Late, was due Fri 1 Jan 2027, 09:00' };
  await push(page, JSON.stringify({ notification: dueAgain }));
  const shown = { title: dueAgain.title };
  await expect.poll(() => shownNotifications(page)).toEqual([expect.objectContaining(shown)]);
  expect(await pressInNotification(page, 'snooze', { reminder })).toEqual([200]);
  await expect.poll(() => shownNotifications(page)).toEqual([]);

  const removed = await page.request.delete(`/api/reminders/${reminder.id}`, {
    headers: { origin: 'http://localhost' },
  });
  expect(removed.status()).toBe(200);
});
