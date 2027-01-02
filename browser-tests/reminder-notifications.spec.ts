import { expect, type Locator, type Page } from '@playwright/test';
import { placeOf, test } from './page-test.ts';

// The small browser that Playwright takes without a window shows no notification, and the whole one,
// which is installed with it, does. It shows them itself, and not on the desktop of who runs this.
test.use({
  channel: [({ channel }, use) => use(channel ?? 'chromium'), { scope: 'worker' }],
  launchOptions: { env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: 'disabled:' } },
});

const PUBLIC_KEY =
  'BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-P_8';
const ON = 'This device gets notifications.';
const OFF = 'This device gets no notifications.';
const NO_DEVICE = 'No device gets notifications. Reminders show only here.';
const OFF_HERE = 'Notifications were turned off on this device.';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15';

// The page draws these words as they are, so no day here can pass.
const COMING = {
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

type Browser = {
  permission: NotificationPermission;
  wasTurnedOn?: boolean; // here, at an earlier visit
  isSubscribed?: boolean;
  isSupported?: boolean;
  userAgent?: string;
};

/** Stands in for what the browser asks the owner and its push service, which no test reaches. */
async function standInForPush(page: Page, browser: Browser) {
  await page.addInitScript(
    ({
      permission,
      wasTurnedOn,
      isSubscribed = false,
      isSupported = true,
      userAgent,
      publicKey,
    }) => {
      if (wasTurnedOn) localStorage.setItem('gengar.notifications-turned-on', 'yes');
      if (userAgent) Object.defineProperty(navigator, 'userAgent', { value: userAgent });
      if (!isSupported) {
        Reflect.deleteProperty(window, 'PushManager');
        return;
      }
      let count = 0;
      let current: object | null = null;
      function subscribe(key: string) {
        count += 1;
        const endpoint = `https://push.example/${count}`;
        const text = atob(key.replaceAll('-', '+').replaceAll('_', '/'));
        current = {
          endpoint,
          options: {
            applicationServerKey: Uint8Array.from(text, (one) => one.charCodeAt(0)).buffer,
          },
          toJSON: () => ({ endpoint, keys: { p256dh: 'made', auth: 'up' } }),
          unsubscribe: async () => {
            current = null;
            return true;
          },
        };
        return current;
      }
      if (isSubscribed) subscribe(publicKey);
      PushManager.prototype.getSubscription = async () => current as PushSubscription | null;
      PushManager.prototype.subscribe = async (options) =>
        subscribe(String(options?.applicationServerKey)) as PushSubscription;
      let allowed = permission;
      Object.defineProperty(Notification, 'permission', {
        configurable: true,
        get: () => allowed,
      });
      Notification.requestPermission = async () => {
        allowed = 'granted';
        return allowed;
      };
    },
    { ...browser, publicKey: PUBLIC_KEY },
  );
}

/** Answers for the server, which has this many devices on and keeps what it is told. */
async function answerServer(page: Page, devicesOn: number, reminders: object[] = [COMING]) {
  const quietHours = { from: '22:00', to: '07:00' };
  const settings = { publicKey: PUBLIC_KEY, hideWords: false, devicesOn, quietHours };
  const sent: string[] = [];
  await page.route('**/api/reminders', (route) =>
    route.fulfill({ json: { nowWords: 'Thu 31 Dec 2026, 18:04', reminders } }),
  );
  await page.route('**/api/loops**', (route) => {
    const line = '$3.10 of $50.00 used this month. The next month starts on Mon 1 Feb 2027.';
    const all = { usedUsd: 3.1, limitUsd: 50, line };
    return route.fulfill({ json: { loops: [], all, zoneLine: 'Times are Kolkata time.' } });
  });
  await page.route(/\/api\/push(\/|$)/, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/push') return route.fulfill({ json: settings });
    sent.push(`${request.method()} ${path}`);
    if (path.endsWith('/others-off')) settings.devicesOn = request.postDataJSON().endpoint ? 1 : 0;
    if (path.endsWith('/hide-words')) settings.hideWords = request.postDataJSON().hideWords;
    if (path.endsWith('/device')) {
      if (request.method() === 'DELETE') settings.devicesOn -= 1;
      else settings.devicesOn = Math.max(settings.devicesOn, 1);
    }
    return route.fulfill({ status: 204 });
  });
  return { settings, sent };
}

/** What scrolls under the bar. */
function region(page: Page) {
  return page.locator('main').getByRole('group', { name: 'Reminders' });
}

/** The part at the foot, since the line over the list has a button of the same name. */
function part(page: Page) {
  return region(page).locator('.reminder-notifications');
}

function shownBy(page: Page) {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const all = await registration.getNotifications();
    return all.map(({ title, body }) => `${title}: ${body}`);
  });
}

function heightOf(control: Locator) {
  return control.evaluate((element) => element.getBoundingClientRect().height);
}

/** The pause after the page came or changed. */
async function waitForPause(page: Page) {
  await page.waitForTimeout(500);
}

/** From the chat, as the owner comes. */
async function openByLink(page: Page) {
  await page.goto('/');
  const opener = page.getByRole('button', { name: 'Open the chat list' });
  if (await opener.isVisible()) await opener.click();
  const list = page.getByRole('navigation', { name: 'Chats' }).filter({ visible: true });
  await list.getByRole('link', { name: 'Reminders' }).click();
  await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
  await waitForPause(page);
}

const ONE_OTHER = ['Notifications are on for 1 other device.', 'Turn off on the others'];

const STATES: { name: string; browser: Browser; devicesOn: number; words: string[] }[] = [
  {
    name: 'on, with another device',
    browser: { permission: 'granted', isSubscribed: true },
    devicesOn: 2,
    words: [ON, 'Turn off', 'Notifications are on for 2 devices.', 'Turn off on the others'],
  },
  {
    name: 'off',
    browser: { permission: 'default' },
    devicesOn: 0,
    words: [NO_DEVICE, OFF, 'Turn on notifications'],
  },
  {
    name: 'off, with three others',
    browser: { permission: 'default' },
    devicesOn: 3,
    words: [
      OFF,
      'Turn on notifications',
      'Notifications are on for 3 other devices.',
      'Turn off on the others',
    ],
  },
  {
    name: 'gone off without a word of the server',
    browser: { permission: 'default', wasTurnedOn: true },
    devicesOn: 1,
    words: [
      OFF_HERE,
      'Leave off',
      OFF,
      'Turn on notifications',
      'Notifications are still set for 1 device, which can be this one from before.',
      'Turn off on the others',
    ],
  },
  {
    name: 'blocked',
    browser: { permission: 'denied' },
    devicesOn: 1,
    words: [
      "Notifications from Gengar are blocked here: allow them in the browser's settings for this site, or in the phone's settings for the app, then come back.",
      ...ONE_OTHER,
    ],
  },
  {
    name: 'not supported',
    browser: { permission: 'default', isSupported: false },
    devicesOn: 1,
    words: ['This browser cannot get notifications.', ...ONE_OTHER],
  },
  {
    name: 'an iPhone outside the home screen',
    browser: { permission: 'default', userAgent: IPHONE },
    devicesOn: 1,
    words: [
      'On an iPhone or iPad, notifications work only when Gengar is opened from the home screen.',
      ...ONE_OTHER,
    ],
  },
];

for (const { name, browser, devicesOn, words } of STATES) {
  test(`the part is whole at 390 px, and at 320 px with text at 200 %: ${name}`, async ({
    page,
  }) => {
    await standInForPush(page, browser);
    await answerServer(page, devicesOn);
    for (const { width, height, textSize } of [
      { width: 390, height: 844, textSize: '100%' },
      { width: 320, height: 640, textSize: '200%' },
    ]) {
      await page.setViewportSize({ width, height });
      await page.goto('/reminders');
      // As the text size of the browser's settings does it: every size of the page is in rem.
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = size;
      }, textSize);
      const choice = page.getByText('Hide the words in notifications', { exact: true });
      for (const shown of [
        ...words.map((one) => region(page).getByText(one, { exact: true }).last()),
        choice,
        region(page).getByText(/^A locked phone can show the words\./),
        region(page).getByText(/^Quiet from 22:00 to 07:00[.,]/),
      ]) {
        await shown.scrollIntoViewIfNeeded();
        await expect(shown).toBeInViewport({ ratio: 1 });
        const place = await placeOf(shown);
        expect(place.left).toBeGreaterThanOrEqual(16);
        expect(place.right).toBeLessThanOrEqual(width - 16);
        expect(await shown.evaluate((one) => one.scrollWidth - one.clientWidth)).toBeLessThan(1);
      }
      for (const control of [choice, ...(await region(page).getByRole('button').all())]) {
        expect(await heightOf(control)).toBeGreaterThanOrEqual(44);
      }
      const filled = part(page).getByRole('button', { name: 'Turn on notifications' });
      if (await filled.isVisible()) {
        expect(await heightOf(filled)).toBeGreaterThanOrEqual(48);
      }
      expect(await region(page).evaluate((one) => one.scrollWidth - one.clientWidth)).toBe(0);
    }
  });
}

test('turned on and off by its button, which keeps the focus and its place', async ({ page }) => {
  await standInForPush(page, { permission: 'default' });
  const { sent } = await answerServer(page, 0);
  await openByLink(page);
  expect(sent).toEqual([]);
  await expect(region(page).getByText(NO_DEVICE)).toBeVisible();
  await expect(region(page).getByRole('alert')).toHaveCount(0);

  await part(page).getByRole('button', { name: 'Turn on notifications' }).click();
  const turnOff = region(page).getByRole('button', { name: 'Turn off', exact: true });
  await expect(turnOff).toBeFocused();
  await expect(region(page).getByText(ON)).toBeVisible();
  await expect(region(page).getByText(NO_DEVICE)).toHaveCount(0);
  expect(new Set(sent)).toEqual(new Set(['PUT /api/push/device']));

  await waitForPause(page);
  await page.keyboard.press('Enter');
  await expect(region(page).getByText(OFF)).toBeVisible();
  await expect(region(page).getByText(NO_DEVICE)).toBeVisible();
  await expect(part(page).getByRole('button', { name: 'Turn on notifications' })).toBeFocused();
  expect(sent.at(-1)).toBe('DELETE /api/push/device');
});

for (const { width, height, textSize } of [
  { width: 390, height: 844, textSize: '100%' },
  { width: 320, height: 640, textSize: '200%' },
]) {
  test(`the line over forty reminders leads to the part, ${width} px wide`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await standInForPush(page, { permission: 'default' });
    const reminders = Array.from({ length: 40 }, (_, index) => ({ ...COMING, id: `${index + 1}` }));
    const { sent } = await answerServer(page, 0, reminders);
    await openByLink(page);
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    const turnOn = part(page).getByRole('button', { name: 'Turn on notifications' });
    await expect(turnOn).not.toBeInViewport();
    const line = region(page).locator('.reminders-page-line');
    await line.getByRole('button', { name: 'Turn on notifications' }).click();
    await expect(turnOn).toBeFocused();
    await expect(turnOn).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('heading', { name: 'Notifications' })).toBeInViewport({ ratio: 1 });
    await expect(part(page).getByText(OFF)).toBeVisible();
    expect(sent).toEqual([]);
  });
}

for (const { permission, target } of [
  { permission: 'default', target: 'its button' },
  { permission: 'denied', target: 'its sentence' },
] as const) {
  test(`with the whole page in sight the line marks where it leads: ${target}`, async ({
    page,
  }) => {
    await standInForPush(page, { permission });
    await answerServer(page, 0);
    await openByLink(page);
    const led = part(page)
      .getByRole('button', { name: 'Turn on notifications' })
      .or(part(page).getByText(/^Notifications from Gengar are blocked here/));
    await expect(led).toBeInViewport({ ratio: 1 });
    const line = region(page).locator('.reminders-page-line');
    await line.getByRole('button', { name: 'Turn on notifications' }).click();
    await expect(led).toBeFocused();
    expect(await led.evaluate((element) => element.matches(':focus-visible'))).toBe(true);
    await expect(line).toBeVisible();
  });
}

test('the sentence keeps the focus when notifications are allowed again', async ({ page }) => {
  await standInForPush(page, { permission: 'denied' });
  await answerServer(page, 0);
  await openByLink(page);
  const line = region(page).locator('.reminders-page-line');
  await line.getByRole('button', { name: 'Turn on notifications' }).click();
  await expect(part(page).getByText(/^Notifications from Gengar are blocked here/)).toBeFocused();
  // The owner allows them in the settings and comes back.
  await page.evaluate(() => {
    Object.defineProperty(Notification, 'permission', { get: () => 'default' });
    window.dispatchEvent(new Event('focus'));
  });
  await expect(part(page).getByRole('button', { name: 'Turn on notifications' })).toBeVisible();
  await expect(part(page).getByText(OFF)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(part(page).getByRole('button', { name: 'Turn on notifications' })).toBeFocused();
});

test('a device that is on shows one notification as an example, until it is off', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['notifications']);
  await standInForPush(page, { permission: 'default' });
  await answerServer(page, 0);
  await openByLink(page);
  await part(page).getByRole('button', { name: 'Turn on notifications' }).click();
  await expect(part(page).getByText(ON)).toBeVisible();
  // Asked for the list while it still shows a new one, Chrome can lose that one.
  await page.waitForTimeout(300);
  expect(await shownBy(page)).toEqual([
    'Notifications are on: Reminders and loops come like this.',
  ]);
  await waitForPause(page);
  await part(page).getByRole('button', { name: 'Turn off', exact: true }).click();
  await expect(part(page).getByText(OFF)).toBeVisible();
  await expect.poll(() => shownBy(page)).toEqual([]);
});

test('the others go off, and the button that is left has the focus', async ({ page }) => {
  await standInForPush(page, { permission: 'granted', isSubscribed: true });
  await answerServer(page, 3);
  await openByLink(page);
  await region(page).getByRole('button', { name: 'Turn off on the others' }).click();
  await expect(region(page).getByText(/^Notifications are on for/)).toHaveCount(0);
  await expect(region(page).getByRole('button', { name: 'Turn off', exact: true })).toBeFocused();
});

test('a lost phone goes off from a browser that is blocked', async ({ page }) => {
  await standInForPush(page, { permission: 'denied' });
  const { sent } = await answerServer(page, 1);
  await openByLink(page);
  await expect(region(page).getByText(NO_DEVICE)).toHaveCount(0);
  await region(page).getByRole('button', { name: 'Turn off on the others' }).click();
  await expect(region(page).getByText(NO_DEVICE)).toBeVisible();
  await expect(region(page).getByText(/^Notifications are on for/)).toHaveCount(0);
  // No button is left in this part.
  await expect(region(page)).toBeFocused();
  expect(sent).toEqual(['POST /api/push/others-off']);
});

test('a button keeps its height while it saves, and the focus after it is in sight', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await standInForPush(page, { permission: 'granted', isSubscribed: true });
  await answerServer(page, 2);
  let answer = () => {};
  const isAsked = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route('**/api/push/others-off', async (route) => {
    await isAsked;
    return route.fallback();
  });
  await openByLink(page);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  const others = region(page).getByRole('button', { name: 'Turn off on the others' });
  await others.scrollIntoViewIfNeeded();
  const before = await heightOf(others);
  // From the keyboard, so that the focus shows its ring.
  await region(page).getByRole('checkbox').focus();
  for (const name of ['Change', 'Turn off, quiet hours', 'Turn off on the others']) {
    await page.keyboard.press('Tab');
    await expect(region(page).getByRole('button', { name, exact: true })).toBeFocused();
  }
  await page.keyboard.press('Enter');
  const saving = region(page).getByRole('button', { name: 'Saving' });
  await expect(saving).toBeVisible();
  expect(await heightOf(saving)).toBe(before);
  // The one word stands in the middle of the room that the two lines keep.
  const room = await saving.evaluate((element) => {
    const word = document.createRange();
    word.selectNodeContents(element.querySelector('span') as HTMLElement);
    const { top, bottom } = element.getBoundingClientRect();
    const { top: wordTop, bottom: wordBottom } = word.getBoundingClientRect();
    return { over: wordTop - top, under: bottom - wordBottom };
  });
  expect(Math.abs(room.over - room.under)).toBeLessThanOrEqual(1);

  answer();
  const turnOff = region(page).getByRole('button', { name: 'Turn off', exact: true });
  await expect(turnOff).toBeFocused();
  await expect(turnOff).toBeInViewport({ ratio: 1 });
  const edges = await turnOff.evaluate((element) => {
    const view = element.closest('.memories-page')?.getBoundingClientRect();
    const { top, bottom } = element.getBoundingClientRect();
    return view && { over: top - view.top, under: view.bottom - bottom };
  });
  expect(edges?.over).toBeGreaterThanOrEqual(4);
  expect(edges?.under).toBeGreaterThanOrEqual(4);
});

test('the words are hidden with the press, and a press that failed is in sight', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 480 });
  await standInForPush(page, { permission: 'granted', isSubscribed: true });
  const { settings } = await answerServer(page, 1);
  await openByLink(page);
  const choice = region(page).getByRole('checkbox', { name: 'Hide the words in notifications' });
  await choice.click();
  await expect.poll(() => settings.hideWords).toBe(true);
  await expect(choice).toBeChecked();

  await page.route('**/api/push/hide-words', (route) => route.abort());
  await waitForPause(page);
  await choice.click();
  const alert = region(page).getByRole('alert');
  await expect(alert).toHaveText('Not saved. Try again.');
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(choice).toBeChecked();
});

const HINT =
  'A locked phone can show the words. With this on, a notification only says when a reminder was ' +
  'due, or that a loop needs you. This holds for all your devices.';

for (const { width, height, textSize } of [
  { width: 390, height: 844, textSize: '100%' },
  { width: 320, height: 640, textSize: '200%' },
]) {
  const label = `${width} px, ${textSize}`;

  /** The words of the part at this view, as the owner comes to it. */
  async function wordsOfPart(page: Page, view: 'Reminders' | 'Loops') {
    await page.goto(view === 'Reminders' ? '/reminders' : '/loops');
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    const shown = page.locator('main').getByRole('group', { name: view, exact: true });
    const own = shown.locator('.reminder-notifications');
    await expect(own.getByRole('checkbox')).toBeVisible();
    await own.scrollIntoViewIfNeeded();
    return own;
  }

  test(`on both views, ${label}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await standInForPush(page, { permission: 'default' });
    await answerServer(page, 1);
    const words: (string | null)[] = [];
    for (const view of ['Reminders', 'Loops'] as const) {
      const own = await wordsOfPart(page, view);
      words.push(await own.textContent());
      expect(await own.evaluate((one) => one.scrollWidth - one.clientWidth)).toBe(0);
    }
    expect(words[1]).toBe(words[0]);
    expect(words[0]).toContain('Quiet from 22:00 to 07:00.');
  });

  test(`the words, ${label}`, async ({ page, context }) => {
    await page.setViewportSize({ width, height });
    await context.grantPermissions(['notifications']);
    await standInForPush(page, { permission: 'default' });
    await answerServer(page, 0);
    const own = await wordsOfPart(page, 'Loops');
    const choice = own.getByRole('checkbox', { name: 'Hide the words in notifications' });
    await expect(choice).toHaveAccessibleDescription(HINT);
    await waitForPause(page);
    await own.getByRole('button', { name: 'Turn on notifications' }).click();
    await expect(own.getByText(ON)).toBeVisible();
    // Asked for the list while it still shows a new one, Chrome can lose that one.
    await page.waitForTimeout(300);
    expect(await shownBy(page)).toEqual([
      'Notifications are on: Reminders and loops come like this.',
    ]);
  });
}
