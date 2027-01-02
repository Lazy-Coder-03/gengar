import { expect, type Locator, type Page } from '@playwright/test';
import { answerNoMemories, placeOf, test } from './page-test.ts';

const LOOP = '/loops/3';
// As long as a name can be.
const NAME = `${'Disk of the server in the cellar '.repeat(2)}and W\u202Eover`;
const TASK = `Look at every disk.\n${'Name each folder that grew since the last run. '.repeat(20)}`;
const DELETE_SENTENCE =
  'Its runs and what they said are deleted with it, for good after 7 days. What it cost stays counted.';
const GONE = 'Deleted. Gone with its runs on Fri 8 Jan 2027, 10:20';

const comingUp = {
  id: '3',
  name: NAME,
  part: 'coming_up',
  state: 'coming_up',
  pauseReason: null as string | null,
  stateLine: 'Next run Fri 1 Jan 2027, 12:00',
  pausedLine: null as string | null,
  lastLine: 'No run yet',
  costLine: '$0.42 of $5.00 this month',
  waitingRunId: null as string | null,
  runningRunId: null as string | null,
  unreadRunId: null,
  isLastLineUnread: false,
  task: TASK,
  when: { kind: 'interval', minutes: 180 },
  model: 'haiku',
  monthLimitUsd: 5,
  monthUsedUsd: 0.42,
  lastDay: '2027-01-31',
  version: 1,
  madeBesideOtherText: false,
  whenLine: 'Every 3 hours',
  monthLine: '$0.42 of $5.00',
  totalLine: '$1.23',
  lastDayLine: 'Sun 31 Jan 2027',
  saidLast: null,
};
const running = {
  ...comingUp,
  state: 'running',
  stateLine: 'Running since Fri 1 Jan 2027, 10:18',
  runningRunId: '900',
};
const paused = { ...comingUp, state: 'paused', pauseReason: 'owner', stateLine: 'Paused by you' };
const deleted = { ...comingUp, state: 'deleted', stateLine: GONE };

function runRows(first: number, count: number) {
  return Array.from({ length: count }, (_, place) => ({
    id: String(first - place),
    timeLine: `Run ${first - place}`,
    state: 'ended',
    result: 'nothing',
    resultLine: 'Nothing to say',
    costLine: '$0.01',
  }));
}

const endedRun = {
  chatId: '40',
  markerLine: 'Run of Fri 1 Jan 2027, 09:00',
  state: 'ended',
  result: 'nothing',
  statusLine: 'Nothing to say.',
  costLine: '$0.01',
};

type Server = {
  loop: object;
  runs: { runs: object[]; hasMore: boolean };
  /** The presses that reached it, such as `POST /api/loops/3/pause`. */
  presses: string[];
  /** Until it is called, the answer to a press does not come. */
  holdPresses(): () => void;
};

/** The test answers for the server: the loop, its runs, its presses and each run's chat. */
async function answerLoop(page: Page, loop: object): Promise<Server> {
  let held: Promise<void> = Promise.resolve();
  const server: Server = {
    loop,
    runs: { runs: runRows(900, 2), hasMore: false },
    presses: [],
    holdPresses() {
      let release = () => {};
      held = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
  };
  await page.route('**/api/loops/**', async (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    const method = route.request().method();
    if (pathname.endsWith('/read')) return route.fulfill({ status: 204 });
    if (method !== 'GET') {
      server.presses.push(`${method} ${pathname}`);
      await held;
      if (pathname.endsWith('/stop')) return route.fulfill({ status: 204 });
      if (method === 'DELETE') server.loop = deleted;
      if (pathname.endsWith('/pause')) server.loop = paused;
      if (pathname.endsWith('/resume')) server.loop = comingUp;
      return route.fulfill({ json: { loop: server.loop } });
    }
    if (pathname === '/api/loops/3/runs') {
      const older = { runs: runRows(800, 100), hasMore: false };
      return route.fulfill({ json: searchParams.has('before') ? older : server.runs });
    }
    if (pathname.startsWith('/api/loops/3/runs/')) return route.fulfill({ json: endedRun });
    return route.fulfill({ json: { loop: server.loop } });
  });
  await answerNoMemories(page, '/chats/40');
  await page.route('**/api/chats/40', (route) => route.fulfill({ json: { messages: [] } }));
  return server;
}

/** What scrolls under the bar. */
function region(page: Page) {
  return page.locator('main').getByRole('group', { name: 'Loop' });
}

/** The page's own line. The chat list has another. */
function statusLine(page: Page) {
  return page.locator('.frame > p[role="status"]');
}

/** The pause after what was read has moved the buttons. */
async function waitForPause(page: Page) {
  await page.waitForTimeout(500);
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Nothing is drawn for ${locator}`);
  return box;
}

/** As a look at the page does it, which reads the loop anew. */
async function lookAgain(page: Page) {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
}

/** The names of the buttons and links between All loops and the runs. */
async function offered(page: Page) {
  const names = await region(page)
    .locator('button:not(.one-memory-all:first-child)')
    .evaluateAll((buttons) =>
      buttons.map((one) => one.querySelector('[aria-hidden]')?.textContent ?? one.textContent),
    );
  return names.filter((name) => name !== 'All loops' && name !== 'Show all of it');
}

/** Each control and line of the page is in the window and whole. */
function faults(page: Page) {
  return region(page).evaluate((scroller) => {
    const found: string[] = [];
    for (const part of scroller.querySelectorAll('button, h2, dt, dd, p')) {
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

const WIDTHS = [
  { width: 390, height: 844, textSize: '100%' },
  { width: 1280, height: 800, textSize: '100%' },
  { width: 320, height: 640, textSize: '200%' },
];

test('offers by state', async ({ page }) => {
  const states: [object, string[]][] = [
    [comingUp, ['Edit', 'Pause', 'Delete']],
    [running, ['Stop', 'Show run', 'Edit', 'Pause', 'Delete']],
    [paused, ['Edit', 'Resume', 'Delete']],
    [{ ...comingUp, state: 'ended', stateLine: 'Ended' }, ['Set again', 'Delete']],
    [deleted, ['Set again']],
  ];
  const server = await answerLoop(page, comingUp);
  await page.goto(LOOP);
  for (const [loop, names] of states) {
    server.loop = loop;
    await lookAgain(page);
    await expect.poll(() => offered(page), JSON.stringify(names)).toEqual(names);
  }

  server.loop = running;
  await lookAgain(page);
  for (const { width, height, textSize } of WIDTHS) {
    await page.setViewportSize({ width, height });
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    expect(await faults(page), `${width} px`).toEqual([]);
    const stop = await boxOf(region(page).getByRole('button', { name: /^Stop/ }));
    expect(stop.width).toBeGreaterThanOrEqual(104);
    expect(stop.height).toBeGreaterThanOrEqual(48);
    const pause = await boxOf(region(page).getByRole('button', { name: 'Pause' }));
    expect(pause.height).toBeGreaterThanOrEqual(44);
  }

  // In the order of the page, each with its ring.
  await waitForPause(page);
  await region(page).focus();
  for (const name of [
    'All loops',
    /^Stop, /,
    'Show run',
    'Show all of it',
    'Edit',
    'Pause',
    'Delete',
  ] as const) {
    await page.keyboard.press('Tab');
    await expect(region(page).getByRole('button', { name })).toBeFocused();
    await expect(page.locator('main :focus-visible')).toHaveCount(1);
  }
});

for (const { width, height, textSize } of [
  { width: 390, height: 664, textSize: '100%' },
  ...WIDTHS,
]) {
  const at = `${width} by ${height} px, ${textSize}`;
  test(`what a press did stands in sight under it, and the last run at the top, ${at}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const server = await answerLoop(page, comingUp);
    const resultLine = `Failed. The reply broke off. ${'The disk could not be read. '.repeat(4)}`;
    const failed = { ...runRows(900, 1)[0], result: 'failed', resultLine };
    server.runs = { runs: [failed, ...runRows(899, 1)], hasMore: false };
    await page.goto(LOOP);
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    await expect(region(page).getByText(resultLine.trim()).first()).toBeVisible();
    expect(await faults(page)).toEqual([]);
    const read = await boxOf(region(page).getByRole('button', { name: 'Read the run' }));
    expect(read.height).toBeGreaterThanOrEqual(44);

    const press = region(page).locator('.one-loop-buttons button').last();
    await press.evaluate((one) => one.scrollIntoView({ block: 'end' }));
    await waitForPause(page);
    // With the button at the lower edge, the words come into view as well.
    await press.click();
    const done = region(page).locator('.one-loop-done');
    await expect(done).toHaveText('Paused.');
    await expect(done).toBeInViewport({ ratio: 1 });
    await expect(done).toHaveCSS('color', 'rgb(179, 168, 198)');
    await waitForPause(page);
    await press.click();
    await expect(done).toHaveText('Resumed.');
    expect(await faults(page)).toEqual([]);
  });
}

const REFUSED = { status: 400, json: { error: 'No.' } };
for (const { width, height, textSize } of [
  { width: 390, height: 664, textSize: '100%' },
  ...WIDTHS,
]) {
  const at = `${width} by ${height} px, ${textSize}`;
  test(`what a press that failed came to stands in sight under it, ${at}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const server = await answerLoop(page, running);
    server.runs = { runs: runRows(900, 30), hasMore: false };
    await page.goto(LOOP);
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    await expect(region(page).getByRole('link')).toHaveCount(30);
    for (const [name, path, lost, refused] of [
      [
        /^Stop/,
        '**/api/loops/3/runs/900/stop',
        'Whether it was stopped is not known. Press Stop again.',
        'Not stopped. Press Stop to try again.',
      ],
      [
        'Pause',
        '**/api/loops/3/pause',
        'Whether it was saved is not known. Press Pause again.',
        'Not saved. Press Pause to try again.',
      ],
      [
        'Delete',
        '**/api/loops/3',
        'Whether it was saved is not known. Press Delete again.',
        'Not saved. Press Delete to try again.',
      ],
    ] as const) {
      const press = region(page).getByRole('button', { name });
      for (const [sentence, isLost] of [
        [lost, true],
        [refused, false],
      ] as const) {
        await page.route(path, (route) => {
          if (route.request().method() === 'GET') return route.fallback();
          return isLost ? route.abort() : route.fulfill(REFUSED);
        });
        await press.evaluate((one) => one.scrollIntoView({ block: 'end' }));
        await waitForPause(page);
        await press.click();
        const told = region(page).getByRole('alert');
        await expect(told).toHaveText(sentence);
        await expect(told).toBeInViewport({ ratio: 1 });
        await expect(press).toBeInViewport();
        await page.unroute(path);
      }
    }
    expect(await faults(page)).toEqual([]);
  });
}

test('stop', async ({ page }) => {
  const server = await answerLoop(page, running);
  await page.goto(LOOP);
  const stop = region(page).getByRole('button', { name: /^Stop/ });
  await expect(stop).toHaveAccessibleName(`Stop, ${NAME.replace('\u202E', '[U+202E]')}`);
  await expect(stop).toHaveCSS('font-weight', '700');
  const { width } = await boxOf(stop);
  await waitForPause(page);
  const release = server.holdPresses();
  await stop.click();
  await expect(stop).toHaveAccessibleName(/^Stopping, /);
  await expect(stop).toHaveAttribute('aria-disabled', 'true');
  expect((await boxOf(stop)).width).toBeCloseTo(width, 0);
  release();
  await expect(statusLine(page)).toHaveText('Stopped.');
  expect(server.presses).toEqual(['POST /api/loops/3/runs/900/stop']);
  await expect(stop).toHaveAccessibleName(/^Stopping, /);

  await stop.focus();
  server.loop = comingUp;
  await lookAgain(page);
  await expect(stop).toHaveCount(0);
  await expect(region(page)).toBeFocused();
});

test('delete', async ({ page }) => {
  const server = await answerLoop(page, comingUp);
  // Enough that the page does not move to its state line by itself as it gets shorter.
  server.runs = { runs: runRows(900, 30), hasMore: false };
  await page.goto(LOOP);
  await expect(region(page).getByRole('link')).toHaveCount(30);
  const remove = region(page).getByRole('button', { name: 'Delete' });
  const pause = region(page).getByRole('button', { name: 'Pause' });
  const sentence = region(page).getByText(DELETE_SENTENCE);
  await expect(sentence).toHaveCSS('color', 'rgb(179, 168, 198)');
  // Over a line of its own, apart from Pause.
  const apart = region(page).locator('.one-memory-delete');
  await expect(apart).toHaveCSS('border-top-width', '1px');
  expect((await boxOf(apart)).y).toBeGreaterThan((await placeOf(pause)).bottom);
  expect((await boxOf(sentence)).y).toBeGreaterThanOrEqual((await placeOf(remove)).bottom);

  await waitForPause(page);
  const release = server.holdPresses();
  const { width } = await boxOf(remove);
  // In the middle of the window, from where the state line is out of sight.
  await remove.evaluate((one) => one.scrollIntoView({ block: 'center' }));
  await remove.click();
  const saving = apart.getByRole('button', { name: 'Saving' });
  await expect(saving).toHaveAttribute('aria-disabled', 'true');
  await expect(pause).toHaveAttribute('aria-disabled', 'true');
  expect((await boxOf(saving)).width).toBeCloseTo(width, 0);
  release();

  // Nothing was asked, and the page shows the loop as deleted.
  await expect(region(page).getByText(GONE)).toBeInViewport();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(remove).toHaveCount(0);
  await expect(statusLine(page)).toHaveText('Deleted.');
  expect(server.presses).toEqual(['DELETE /api/loops/3']);
  await expect(region(page)).toBeFocused();
  await expect(page).toHaveURL(LOOP);
});

test('a second tap after Delete presses nothing', async ({ page }) => {
  const server = await answerLoop(page, comingUp);
  server.runs = { runs: runRows(900, 30), hasMore: false };
  await page.goto(LOOP);
  await expect(region(page).getByRole('link')).toHaveCount(30);
  const showAll = region(page).getByRole('button', { name: 'Show all of it' });
  const remove = region(page).getByRole('button', { name: 'Delete' });
  // Delete is brought to where Show all of it stands once the page is at its top.
  const aim = await boxOf(showAll);
  const { y } = await boxOf(remove);
  await region(page).evaluate((scroller, by) => {
    scroller.scrollTop += by;
  }, y - aim.y);
  await waitForPause(page);
  // The state line of a deleted loop can have a line more, so a point low in the button.
  const place = { x: (await boxOf(remove)).x + 20, y: aim.y + aim.height - 10 };
  // The second tap comes in the frame in which the page shows the loop as deleted.
  await region(page).evaluate(
    (scroller, { gone, x, y }) => {
      const pressed = new Promise((resolve) => {
        const watcher = new MutationObserver(() => {
          if (!scroller.textContent?.includes(gone)) return;
          watcher.disconnect();
          const under = document.elementFromPoint(x, y)?.closest('button');
          under?.click();
          resolve(under?.textContent);
        });
        watcher.observe(scroller, { childList: true, characterData: true, subtree: true });
      });
      Reflect.set(window, 'pressed', pressed);
    },
    { gone: GONE, ...place },
  );
  await page.mouse.click(place.x, place.y);
  expect(await page.evaluate(() => Reflect.get(window, 'pressed'))).toBe('Show all of it');
  expect(server.presses).toEqual(['DELETE /api/loops/3']);
  await expect(showAll).toHaveCount(1);
  // After the moment it answers as ever.
  await waitForPause(page);
  await showAll.click();
  await expect(showAll).toHaveCount(0);
});

const MUTED = 'rgb(179, 168, 198)';

test('the sentence keeps its room', async ({ page }) => {
  const server = await answerLoop(page, comingUp);
  await page.route('**/api/loops/3/pause', (route) => route.abort());
  await page.goto(LOOP);
  await expect(region(page).getByRole('link')).toHaveCount(2);
  await waitForPause(page);
  await region(page).getByRole('button', { name: 'Pause' }).click();
  const sentence = region(page).getByRole('alert');
  await expect(sentence).toBeVisible();
  const remove = region(page).getByRole('button', { name: 'Delete' });
  await remove.scrollIntoViewIfNeeded();
  await waitForPause(page);
  const { y } = await boxOf(remove);
  const release = server.holdPresses();
  await remove.click();
  await expect(region(page).getByRole('button', { name: 'Saving' })).toBeVisible();
  await expect(sentence).toHaveCount(0);
  expect((await boxOf(region(page).getByRole('button', { name: 'Saving' }))).y).toBe(y);
  release();
});

test('held acts look held', async ({ page }) => {
  const server = await answerLoop(page, running);
  await page.goto(LOOP);
  const stop = region(page).getByRole('button', { name: /^Stop/ });
  const pause = region(page).getByRole('button', { name: 'Pause' });
  const remove = region(page).getByRole('button', { name: 'Delete' });
  await expect(region(page).getByRole('link')).toHaveCount(2);
  await waitForPause(page);
  let release = server.holdPresses();
  await stop.click();
  for (const held of [pause, remove]) {
    await expect(held).toHaveCSS('color', MUTED);
    await expect(held).toHaveCSS('cursor', 'default');
  }
  release();
  // Stop goes on saying Stopping, and the others take a press again.
  await expect(pause).not.toHaveCSS('color', MUTED);
  await expect(stop).toHaveCSS('color', MUTED);

  release = server.holdPresses();
  server.loop = running;
  await page.reload();
  await expect(region(page).getByRole('link')).toHaveCount(2);
  await waitForPause(page);
  await pause.click();
  await expect(region(page).getByRole('button', { name: 'Saving' })).toBeVisible();
  for (const held of [stop, remove]) {
    await expect(held).toHaveCSS('color', MUTED);
    await expect(held).toHaveCSS('cursor', 'default');
  }
  release();
});

/** Within the page, as the browser's Forward leads there. */
async function goTo(page: Page, address: string) {
  await page.evaluate((to) => {
    history.pushState(null, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, address);
}

/** Opens a run by its row and comes back twice, by the browser and by Back to loop. */
async function goToRunAndBack(page: Page, row: Locator, address: string) {
  const back = [
    () => page.goBack(),
    () => page.getByRole('banner').getByRole('button', { name: 'Back to loop' }).click(),
  ];
  for (const goBack of back) {
    // Somewhere in the middle, so that neither end of the page holds it in place.
    await row.evaluate((one) => one.scrollIntoView({ block: 'center' }));
    const before = await boxOf(row);
    await waitForPause(page);
    await row.click();
    await expect(page).toHaveURL(address);
    await expect(
      page.getByRole('banner').getByRole('button', { name: 'Back to loop' }),
    ).toBeVisible();
    await goBack();
    await expect(page).toHaveURL(LOOP);
    await expect(row).toBeFocused();
    await expect(row).toBeInViewport();
    expect((await boxOf(row)).y).toBeCloseTo(before.y, 0);
  }
}

test('back to its row', async ({ page }) => {
  const server = await answerLoop(page, comingUp);
  server.runs = { runs: runRows(900, 100), hasMore: true };
  await page.goto(LOOP);
  await expect(region(page).getByRole('link')).toHaveCount(100);
  // With the task whole, which the way back keeps too.
  await waitForPause(page);
  await region(page).getByRole('button', { name: 'Show all of it' }).click();
  const row = region(page).getByRole('link').nth(40);
  await goToRunAndBack(page, row, `${LOOP}/860`);
  await expect(region(page).getByRole('button', { name: 'Show all of it' })).toHaveCount(0);

  // Opened by the keyboard, the row has its ring again.
  await row.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await waitForPause(page);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`${LOOP}/860`);
  await page.goBack();
  await expect(row).toBeFocused();
  await expect(page.locator('main :focus-visible')).toHaveCount(1);

  // Left from the run for another place, the loop starts at its top when it is opened anew.
  await waitForPause(page);
  await row.click();
  await expect(page).toHaveURL(`${LOOP}/860`);
  await goTo(page, '/');
  await goTo(page, LOOP);
  await expect(region(page).getByRole('link')).toHaveCount(100);
  await expect(region(page)).toBeFocused();
  // A frame later, when a kept row would have been brought back.
  await waitForPause(page);
  await expect(region(page)).toBeFocused();
  expect(await region(page).evaluate((one) => one.scrollTop)).toBe(0);
});

test('back to a row of the second hundred', async ({ page }) => {
  const server = await answerLoop(page, comingUp);
  server.runs = { runs: runRows(900, 100), hasMore: true };
  await page.goto(LOOP);
  await expect(region(page).getByRole('link')).toHaveCount(100);
  await waitForPause(page);
  await region(page).getByRole('button', { name: 'Show 100 more' }).click();
  await expect(region(page).getByRole('link')).toHaveCount(200);
  await goToRunAndBack(page, region(page).getByRole('link').nth(150), `${LOOP}/750`);
  await expect(region(page).getByRole('link')).toHaveCount(200);
});
