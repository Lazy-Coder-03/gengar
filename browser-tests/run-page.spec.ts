import { expect, type Page } from '@playwright/test';
import {
  answerNoMemories,
  makeChat,
  nextDrawnFrame,
  placeOf,
  REPLY_TIMEOUT,
  test,
  WHOLE_REPLY,
} from './page-test.ts';

const RUN = '/loops/3/7';
const CHAT = '/chats/40';
const LONG_NAME = `${'Disk of the server in the cellar, '.repeat(2)}and W\u202Eover`;
const TASK = `Look at every disk.\n${'Name each folder that grew since the last run. '.repeat(40)}`;
// Marks stacked on one letter reach far over their line.
const STACKED = `gr${'\u0301'.repeat(60)}ew`;
const WORDS = `## The disk is **91 %** full

It ${STACKED} by 6 points since yesterday. ${'W'.repeat(200)}

| Folder | Size | Since the last run | What is in it |
|---|---|---|---|
| \`/srv/example/old-pictures-of-the-garden\` | 812 GB | 40 GB more | pictures |

\`\`\`sh
du --human-readable --max-depth=1 /srv/example/old-pictures-of-the-garden | sort --human-numeric-sort
\`\`\`

${'The other folders are as they were.\n\n'.repeat(30)}`;

const said = {
  chatId: '40',
  markerLine: 'Run of Fri 1 Jan 2027, 09:00',
  state: 'ended',
  result: 'said',
  statusLine: null as string | null,
  costLine: 'about $0.03' as string | null,
};
const running = { ...said, state: 'running', result: null, costLine: null };

const SHARED = {
  error: null,
  lastEventNumber: null,
  sendId: null,
  createdAt: '2027-01-01T03:30:00.000Z',
  files: [],
  toolCalls: [] as object[],
  commands: [],
  status: null as string | null,
  model: null,
  effort: null,
  costUsd: null,
  usage: null,
  contextUse: null,
};
const STEP = {
  id: '90',
  parentToolCallId: null,
  name: 'Read',
  status: 'done',
  textPosition: 0,
  inputText: '{"file_path":"notes/disks.md"}',
  isInputCut: false,
  result: null,
  isResultCut: false,
};

/** The test answers for the server: the loop, its run and the chat of that. */
async function answerRun(
  page: Page,
  { run = said as object, text = WORDS, status = 'done', after = 0 } = {},
) {
  const late = () => new Promise((resolve) => setTimeout(resolve, after));
  const messages = [
    { ...SHARED, id: '1', role: 'user', text: TASK },
    { ...SHARED, id: '2', role: 'assistant', text, status, toolCalls: [STEP] },
  ];
  const isMore = { part: 'coming_up', state: 'coming_up', pauseReason: null, pausedLine: null };
  const runs = { waitingRunId: null, runningRunId: null, unreadRunId: null, saidLast: null };
  const lines = {
    stateLine: 'Next run Fri 1 Jan 2027, 12:00',
    lastLine: 'No run yet',
    costLine: '$0.03 of $5.00 this month',
    whenLine: 'Every 3 hours',
    monthLine: '$0.03 of $5.00',
    totalLine: '$0.03',
    lastDayLine: 'Sun 31 Jan 2027',
  };
  const wish = {
    name: LONG_NAME,
    task: TASK,
    when: { kind: 'interval', minutes: 180 },
    model: 'haiku',
    monthLimitUsd: 5,
    monthUsedUsd: 0.42,
    lastDay: '2027-01-31',
  };
  const rest = { id: '3', version: 1, madeBesideOtherText: false, isLastLineUnread: false };
  await page.route('**/api/loops/**', async (route) => {
    await late();
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith('/read')) return route.fulfill({ status: 204 });
    if (pathname === '/api/loops/3/runs/7') return route.fulfill({ json: run });
    return route.fulfill({ json: { loop: { ...rest, ...isMore, ...runs, ...lines, ...wish } } });
  });
  await answerNoMemories(page, CHAT);
  await page.route(`**/api${CHAT}`, async (route) => {
    await late();
    await route.fulfill({ json: { messages } });
  });
}

/** What scrolls under the bar. */
function list(page: Page) {
  return page.locator('main').getByRole('group', { name: 'Messages' });
}

/** Within the page, as the browser's Forward leads there. */
async function goTo(page: Page, address: string) {
  await page.evaluate((to) => {
    history.pushState(null, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, address);
}

const WIDTHS = [
  { width: 390, height: 844, textSize: '100%' },
  { width: 1280, height: 800, textSize: '100%' },
  { width: 320, height: 640, textSize: '200%' },
];

for (const { width, height, textSize } of WIDTHS) {
  test(`a run that said something, at ${width} px with text at ${textSize}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await answerRun(page);
    const reported = page.waitForRequest('**/api/loops/3/runs/7/read');
    await page.goto('/');
    // As the text size of the browser's settings does it: every size of the page is in rem. It is
    // set before the run is drawn, whose list would else follow its end as it grows.
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    await goTo(page, RUN);
    await expect(list(page).getByText('The disk is 91 % full')).toBeVisible();
    expect((await reported).method()).toBe('POST');

    const marker = list(page).getByText('Run of Fri 1 Jan 2027, 09:00');
    await expect(marker).toBeInViewport();
    expect(await list(page).evaluate((one) => one.scrollTop)).toBe(0);
    const task = list(page).getByRole('button', { name: 'Task' });
    await expect(task).toHaveAttribute('aria-expanded', 'false');
    const top = (await task.boundingBox())?.y ?? 0;
    expect(top - (await placeOf(marker)).bottom).toBeGreaterThanOrEqual(4);
    await task.click();
    await expect(list(page).getByText('Look at every disk.')).toBeVisible();
    await list(page).getByRole('button', { name: 'Show all' }).click();
    await expect(list(page).getByRole('button', { name: 'Show less' })).toBeVisible();

    // Nothing makes the list wider than it is, and each part stands in its column.
    expect(await list(page).evaluate((one) => one.scrollWidth - one.clientWidth)).toBe(0);
    for (const part of await list(page).locator('.message-list-contents > *').all()) {
      const { left, right } = await placeOf(part);
      expect(left).toBeGreaterThanOrEqual(0);
      expect(right).toBeLessThanOrEqual(width);
      expect(right - left).toBeLessThanOrEqual(600);
    }
    const cost = list(page).getByText('about $0.03');
    await cost.scrollIntoViewIfNeeded();
    await expect(cost).toBeInViewport();

    // The name is cut where it does not fit, and the way back is whole.
    const bar = page.getByRole('banner');
    await expect(bar.getByRole('heading', { level: 1 })).toContainText('W[U+202E]over');
    const back = bar.getByRole('button', { name: 'Back to loop' });
    expect(await back.evaluate((one) => one.scrollWidth - one.clientWidth)).toBe(0);
    const place = await placeOf(back);
    expect(place.right).toBeLessThanOrEqual(width);
    expect((await placeOf(bar.locator('h1'))).right).toBeLessThanOrEqual(place.left);
    await back.click();
    await expect(page).toHaveURL('/loops/3');
  });
}

test('no message box', async ({ page }) => {
  await answerRun(page, {
    run: { ...said, result: 'failed', statusLine: 'Failed. The reply broke off.' },
    status: 'failed',
  });
  await page.goto(RUN);
  await expect(list(page).getByRole('alert')).toHaveText(
    'Failed. The reply broke off. about $0.03',
  );
  // It stands apart from the reply, as the line of any other result does.
  const gap = await list(page).evaluate((one) => {
    const bottom = one.querySelector('article')?.getBoundingClientRect().bottom ?? Number.NaN;
    return (one.querySelector('[role="alert"]')?.getBoundingClientRect().top ?? 0) - bottom;
  });
  expect(gap).toBeCloseTo(12, 0);
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit and send again' })).toHaveCount(0);
  await expect(page.getByRole('banner').getByRole('button', { name: 'New chat' })).toHaveCount(0);
  // The list reaches down to where the message box of a chat ends.
  const { bottom } = await placeOf(list(page));
  expect(bottom).toBe(page.viewportSize()?.height);
});

test('the chat keeps its text', async ({ page, request }) => {
  await answerRun(page);
  const id = await makeChat(request, 'How deep do leeks go?');
  await page.goto(`/chats/${id}`);
  await expect(page.getByText(WHOLE_REPLY)).toBeVisible(REPLY_TIMEOUT);
  const field = page.getByRole('textbox', { name: 'Message' });
  await field.fill('And the onions?');
  await goTo(page, RUN);
  await expect(list(page).getByText('The disk is 91 % full')).toBeVisible();
  await expect(field).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(`/chats/${id}`);
  await expect(field).toHaveValue('And the onions?');

  // A run is never the chat that the page opens with.
  await page.goto(RUN);
  await expect(list(page).getByText('The disk is 91 % full')).toBeVisible();
  await page.goto('/');
  await expect(page).toHaveURL(`/chats/${id}`);
});

/** Runs in the page. An answer of `page.route` comes in one go, and these events come in turn. */
function sendLines(count: number) {
  window.EventSource = class extends EventTarget {
    static readonly OPEN = 1;
    readyState = 1;
    sent = 0;
    timer = setInterval(() => this.sendNext(), 50);

    constructor() {
      super();
      setTimeout(() => this.dispatchEvent(new Event('open')));
    }

    sendNext() {
      if (this.sent === count) return;
      this.sent += 1;
      const data = JSON.stringify({ text: `Folder ${this.sent} is full.\n\n` });
      this.dispatchEvent(new MessageEvent('text', { data, lastEventId: String(this.sent) }));
    }

    close() {
      clearInterval(this.timer);
    }
  } as unknown as typeof EventSource;
}

/** Runs in the page. Keeps what stands in the list in each frame, without repeats. */
function noteLoading() {
  const seen: string[] = [];
  Reflect.set(window, 'seenLoading', seen);
  const look = () => {
    const rows = document.querySelector('.message-list .skeleton');
    const contents = document.querySelector('.message-list-contents');
    let now = 'nothing';
    if (rows) now = 'grey rows';
    if (contents?.textContent?.includes('The disk is')) now = 'words';
    // A fade that starts anew lets a list that was in sight vanish.
    if (now === 'words' && seen.includes('grey rows') && contents?.getAnimations().length) {
      now = 'words that fade in again';
    }
    if (seen.at(-1) !== now) seen.push(now);
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

for (const { after, expected } of [
  { after: 60, expected: ['nothing', 'words'] },
  { after: 700, expected: ['nothing', 'grey rows', 'words'] },
  { after: 3_500, expected: ['nothing', 'grey rows', 'words'] },
]) {
  test(`loading is one load with answers after ${after} ms`, async ({ page }) => {
    await page.addInitScript(noteLoading);
    await answerRun(page, { after });
    await page.goto(RUN);
    await expect(list(page).getByText('The disk is 91 % full')).toBeVisible(REPLY_TIMEOUT);
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => Reflect.get(window, 'seenLoading'))).toEqual(expected);
  });
}

test('words flow', async ({ page }) => {
  await page.addInitScript(sendLines, 40);
  await answerRun(page, { run: running, text: '', status: 'running' });
  await page.goto(RUN);
  await expect(list(page).getByText('Working')).toBeAttached();
  await expect(list(page).getByText('Folder 1 is full.')).toBeVisible();
  // The list goes along with them.
  const last = list(page).getByText('Folder 40 is full.');
  await expect(last).toBeInViewport(REPLY_TIMEOUT);
  await nextDrawnFrame(page);
  await expect(last).toBeInViewport();
});

test('skip link and focus', async ({ page }) => {
  await answerRun(page);
  await page.goto(RUN);
  await expect(list(page).getByText('The disk is 91 % full')).toBeVisible();
  await expect(list(page)).toBeFocused();
  await expect(page.locator('main :focus-visible')).toHaveCount(0);
  await page.keyboard.press('Tab');
  const task = list(page).getByRole('button', { name: 'Task' });
  await expect(task).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(task).toHaveAttribute('aria-expanded', 'true');
  await expect(task).toBeFocused();
  await expect(page.locator('main :focus-visible')).toHaveCount(1);

  // The link stands before the chat list, which only a wide page has beside the run.
  await page.setViewportSize({ width: 1280, height: 800 });
  const skip = page.getByRole('link', { name: 'Skip to the run' });
  await skip.focus();
  await expect(skip).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(list(page)).toBeFocused();
  await expect(page).toHaveURL(RUN);
});

test('the title', async ({ page }) => {
  await answerRun(page);
  await page.goto('/');
  await expect(page).toHaveTitle('Gengar');
  await goTo(page, RUN);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Disk of the server');
  await expect(page).toHaveTitle('Run – Gengar');
  await page.goBack();
  await expect(page).toHaveTitle('Gengar');
});

test("markup in a run's words is text", async ({ page }) => {
  const text = `<img src="/icon.svg" onerror="document.title='taken'"><b>Bold</b> &lt;i&gt;

<script>document.title = 'taken'</script>

![A picture](https://pictures.example/one.png) and [a link](javascript:alert(1))

Pays \u202Eeht rent`;
  const asked: string[] = [];
  page.on('request', (request) => asked.push(request.url()));
  await answerRun(page, { text });
  await page.goto(RUN);
  const reply = list(page).getByRole('article');
  await expect(reply).toContainText('<b>Bold</b>');
  await expect(reply).toContainText('eht rent');
  await expect(reply.locator('img, script, b, [onerror], a[href^="javascript"]')).toHaveCount(0);
  expect(await page.title()).not.toBe('taken');
  expect(asked.filter((url) => url.includes('pictures.example'))).toEqual([]);
});
