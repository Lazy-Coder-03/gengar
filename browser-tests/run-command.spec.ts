import { expect, type Locator, type Page } from '@playwright/test';
import { answerNoMemories, nextDrawnFrame, placeOf, REPLY_TIMEOUT, test } from './page-test.ts';

const LOOP = '/loops/3';
const RUN = '/loops/3/7';
const CHAT = '/chats/40';
const NEW_REPLY = '9';
// Longer than the 800 ms in which no press counts.
const AFTER_THE_WAIT_MILLISECONDS = 1_000;
const NAME = `${'Disk of the server in the cellar, '.repeat(2)}and W\u202Eover`;
const SHOWN_NAME = NAME.replace('\u202E', '[U+202E]');
const LONG_TEXT = Array.from({ length: 60 }, (_, index) => `Folder ${index + 1} grew.`).join(
  '\n\n',
);
const AT_ITS_LIMIT =
  'This loop is at its limit of $5.00. Raise it under Edit, then press Allow again';

const RUNNING = {
  chatId: '40',
  markerLine: 'Run of Fri 1 Jan 2027, 09:00',
  state: 'running',
  result: null as string | null,
  statusLine: null as string | null,
  costLine: null as string | null,
};
const WAITING = { ...RUNNING, state: 'waiting' };
const SAID = { ...RUNNING, state: 'ended', result: 'said', costLine: '$0.03' };
const STOPPED = {
  ...RUNNING,
  state: 'ended',
  result: 'stopped',
  statusLine: 'Stopped by you.',
  costLine: 'About $0.03',
};

const COMMAND = {
  id: '5',
  replyId: '2',
  askedByToolCallId: null,
  command: `rm ${'old-pictures-of-the-garden-'.repeat(8)}.txt`,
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
  createdAt: '2027-01-01T03:30:00.000Z',
  decidedAt: null as string | null,
};

const SHARED = {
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

/** What the test's server holds and was sent. A test changes how it answers. */
type Server = {
  run: typeof RUNNING;
  text: string;
  status: string;
  command: typeof COMMAND | undefined;
  newReply: { status: string; text: string } | undefined;
  refusal: string | undefined;
  decisions: unknown[];
  stops: number;
  stopAnswered: Promise<void>;
};

function messagesOf({ text, status, command, newReply }: Server) {
  const reply = { ...SHARED, role: 'assistant' };
  const messages = [
    { ...SHARED, id: '1', role: 'user', text: 'Look at every disk.' },
    { ...reply, id: '2', text, status, commands: command ? [command] : [] },
  ];
  return newReply ? [...messages, { ...reply, id: NEW_REPLY, ...newReply }] : messages;
}

function loopOf({ run }: Server) {
  const isWaiting = run.state === 'waiting';
  return {
    id: '3',
    version: 1,
    name: NAME,
    task: 'Look at every disk.',
    when: { kind: 'interval', minutes: 180 },
    model: 'haiku',
    monthLimitUsd: 5,
    monthUsedUsd: 0.42,
    lastDay: '2027-01-31',
    part: isWaiting ? 'for_you' : 'coming_up',
    state: isWaiting ? 'waiting' : 'coming_up',
    pauseReason: null,
    pausedLine: null,
    waitingRunId: isWaiting ? '7' : null,
    runningRunId: null,
    unreadRunId: null,
    saidLast: null,
    isLastLineUnread: false,
    madeBesideOtherText: false,
    stateLine: isWaiting ? 'A command waits for your answer' : 'Next run Fri 1 Jan 2027, 12:00',
    lastLine: 'No run yet',
    costLine: '$0.03 of $5.00 this month',
    whenLine: 'Every 3 hours',
    monthLine: '$0.03 of $5.00',
    totalLine: '$0.03',
    lastDayLine: 'Sun 31 Jan 2027',
  };
}

/** Runs in the page. The test writes each reply and ends it. */
function letTestWriteReplies() {
  window.EventSource = class extends EventTarget {
    static readonly OPEN = 1;
    readyState = 1;
    sent = 0;

    constructor() {
      super();
      Reflect.set(window, 'sendEvent', (name: string, data: object) => this.send(name, data));
      setTimeout(() => this.dispatchEvent(new Event('open')));
    }

    send(name: string, data: object) {
      this.sent += 1;
      const lastEventId = String(this.sent);
      this.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(data), lastEventId }));
    }

    close() {}
  } as unknown as typeof EventSource;
}

async function sendEvent(page: Page, name: 'text' | 'finished', data: object) {
  await page.waitForFunction(() => Reflect.has(window, 'sendEvent'));
  await page.evaluate(([event, holds]) => Reflect.get(window, 'sendEvent')(event, holds), [
    name,
    data,
  ] as const);
}

/** The test answers for the server: the loop, its run and the chat of that. */
async function answerRun(page: Page, changes: Partial<Server> = {}): Promise<Server> {
  const server: Server = {
    run: RUNNING,
    text: '',
    status: 'running',
    command: undefined,
    newReply: undefined,
    refusal: undefined,
    decisions: [],
    stops: 0,
    stopAnswered: Promise.resolve(),
    ...changes,
  };
  await page.addInitScript(letTestWriteReplies);
  await page.route('**/api/loops/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith('/read')) return route.fulfill({ status: 204 });
    if (pathname === '/api/loops/3/runs/7/stop') {
      server.stops += 1;
      await server.stopAnswered;
      server.run = STOPPED;
      server.status = 'stopped';
      return route.fulfill({ status: 204 });
    }
    if (pathname === '/api/loops/3/runs/7') return route.fulfill({ json: server.run });
    if (pathname === '/api/loops/3/runs') {
      return route.fulfill({ json: { runs: [], hasMore: false } });
    }
    return route.fulfill({ json: { loop: loopOf(server) } });
  });
  await answerNoMemories(page, CHAT);
  await page.route(`**/api${CHAT}`, (route) =>
    route.fulfill({ json: { messages: messagesOf(server) } }),
  );
  await page.route('**/api/commands/5/decision', async (route) => {
    const body = route.request().postDataJSON();
    server.decisions.push(body);
    if (server.refusal) {
      return route.fulfill({ status: 409, json: { error: server.refusal } });
    }
    const status = body.decision === 'allow' ? 'allowed' : 'denied';
    server.command = { ...COMMAND, status, decidedAt: new Date().toISOString() };
    if (status === 'denied') return route.fulfill({ status: 204 });
    server.run = RUNNING;
    server.newReply = { status: 'running', text: '' };
    return route.fulfill({ status: 202, json: { replyId: NEW_REPLY } });
  });
  return server;
}

/** A run whose command waits at the end of a long reply. */
function waitsAfterLongReply(): Partial<Server> {
  return { run: WAITING, text: LONG_TEXT, status: 'done', command: COMMAND };
}

function list(page: Page) {
  return page.locator('main').getByRole('group', { name: 'Messages' });
}

function foot(page: Page) {
  return page.locator('.run-foot');
}

function stopButton(page: Page) {
  return page.getByRole('button', { name: `Stop, ${SHOWN_NAME}` });
}

function card(page: Page) {
  return page.getByRole('group', { name: 'This loop wants to run a command' });
}

function inCard(page: Page, name: 'Deny' | 'Allow' | 'Cancel' | 'Always allow') {
  return card(page).getByRole('button', { name, exact: true });
}

function stepOpener(page: Page) {
  return card(page).getByRole('button', { name: 'Always allow this command' });
}

/** A tap that does not wait until the button can be pressed, as Playwright's own would. */
async function tap(target: Locator) {
  if (test.info().project.name === 'phone') await target.tap({ force: true });
  else await target.click({ force: true });
}

/** Within the page, as the browser's Forward leads there. */
async function goTo(page: Page, address: string) {
  await page.evaluate((to) => {
    history.pushState(null, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, address);
}

type Width = { width: number; height: number; textSize: string };

const WIDTHS: Width[] = [
  { width: 390, height: 844, textSize: '100%' },
  { width: 1280, height: 800, textSize: '100%' },
  { width: 320, height: 640, textSize: '200%' },
];

/** As the text size of the browser's settings does it: every size of the page is in rem. */
async function openAt(page: Page, { width, height, textSize }: Width, address = RUN) {
  await page.setViewportSize({ width, height });
  await page.goto('/');
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = size;
  }, textSize);
  await goTo(page, address);
}

/** Nothing is wider than the page, nor than its own box. */
async function expectNothingCutOff(page: Page, width: number) {
  const parts = '.message-list, .run-foot, .run-foot-stop, .waiting-strip, .command-card';
  const sideways = await page.evaluate((selector) => {
    const found = [...document.querySelectorAll(selector)];
    return found.map((part) => [
      part.getBoundingClientRect().right,
      part.scrollWidth - part.clientWidth,
    ]);
  }, parts);
  expect(sideways.length).toBeGreaterThan(1);
  for (const [right = Number.NaN, hidden] of sideways) {
    expect(right).toBeLessThanOrEqual(width);
    expect(hidden).toBe(0);
  }
}

for (const size of WIDTHS) {
  const { width, height, textSize } = size;
  const where = `at ${width} px with text at ${textSize}`;

  test(`stop, ${where}`, async ({ page }) => {
    const server = await answerRun(page);
    let answerStop = () => {};
    server.stopAnswered = new Promise((resolve) => (answerStop = resolve));
    await openAt(page, size);
    const stop = stopButton(page);
    await expect(stop).toBeVisible();
    await expect(page.getByRole('textbox')).toHaveCount(0);

    // In the place of the message box, with Stop at the right end of the column.
    const scale = textSize === '200%' ? 2 : 1;
    const box = await stop.boundingBox();
    expect(box?.width).toBeCloseTo(104 * scale, 0);
    expect(box?.height).toBeCloseTo(48 * scale, 0);
    expect((await placeOf(foot(page))).bottom).toBe(height);
    expect((await placeOf(list(page))).bottom).toBe((await foot(page).boundingBox())?.y);
    const pane = await placeOf(page.locator('main'));
    const column = Math.min(600, pane.right - pane.left - 32);
    const middle = (pane.left + pane.right) / 2;
    expect((await placeOf(stop)).right).toBeCloseTo(middle + column / 2, 0);
    await expectNothingCutOff(page, width);

    // It has just come, and a tap meant for what stood there would not count.
    await page.waitForTimeout(400);
    await stop.click();
    const stopping = page.getByRole('button', { name: `Stopping, ${SHOWN_NAME}` });
    await expect(stopping).toBeFocused();
    expect((await stopping.boundingBox())?.width).toBeCloseTo(104 * scale, 0);
    await expectNothingCutOff(page, width);
    expect(server.stops).toBe(1);

    answerStop();
    await expect(foot(page)).toHaveCount(0);
    await expect(list(page)).toBeFocused();
    await expect(list(page).getByText('Stopped by you. About $0.03')).toBeInViewport();
  });

  test(`the foot goes, ${where}`, async ({ page }) => {
    const server = await answerRun(page);
    await openAt(page, size);
    await expect(stopButton(page)).toBeVisible();
    await sendEvent(page, 'text', { text: LONG_TEXT });
    const last = list(page).getByText('Folder 60 grew.');
    await expect(last).toBeInViewport(REPLY_TIMEOUT);
    await stopButton(page).focus();

    server.run = SAID;
    server.status = 'done';
    server.text = LONG_TEXT;
    await sendEvent(page, 'finished', { status: 'done' });
    await expect(foot(page)).toHaveCount(0);
    await expect(list(page)).toBeFocused();
    await expect(list(page).getByText('$0.03')).toBeInViewport();
    await expect(last).toBeInViewport();
    expect((await placeOf(list(page))).bottom).toBe(height);
  });

  test(`the card of a loop, ${where}`, async ({ page }) => {
    const command = { ...COMMAND, waitsBecause: 'code_was_read', canAlwaysAllow: false };
    const server = await answerRun(page, { ...waitsAfterLongReply(), command });
    await openAt(page, size);
    await expect(card(page)).toBeInViewport();
    await expect(
      card(page).getByText(
        'It waits because this run has read code from a repository. Every command in it asks first.',
      ),
    ).toBeVisible();
    // The strip stands where the foot of a run is, and never both.
    const strip = page.locator('.waiting-strip[data-shown="true"]');
    await expect(strip).toBeVisible();
    expect((await placeOf(strip)).bottom).toBe(height);
    await expect(foot(page)).toHaveCount(0);
    await expectNothingCutOff(page, width);

    server.refusal = AT_ITS_LIMIT;
    const allow = inCard(page, 'Allow');
    // With large text the command is cut until it is asked for whole.
    if (textSize === '200%') {
      await card(page).getByRole('button', { name: 'Show the whole command' }).click();
    }
    await allow.scrollIntoViewIfNeeded();
    await expect(allow).toHaveAttribute('aria-disabled', 'false');
    await tap(allow);
    const notice = card(page).getByRole('alert');
    await expect(notice).toHaveText(`Not allowed. ${AT_ITS_LIMIT}. The command still waits.`);
    await expect(inCard(page, 'Deny')).toBeVisible();

    server.refusal = undefined;
    await allow.scrollIntoViewIfNeeded();
    await expect(allow).toHaveAttribute('aria-disabled', 'false');
    await tap(allow);
    await expect(stopButton(page)).toBeVisible();
    await expect(strip).toHaveCount(0);
    await expect(card(page)).toHaveCount(0);
    await expect(page).toHaveURL(RUN);
    await sendEvent(page, 'text', { text: 'The file is gone.' });
    await expect(list(page).getByText('The file is gone.')).toBeVisible();
    server.run = SAID;
    server.newReply = { status: 'done', text: 'The file is gone.' };
    await sendEvent(page, 'finished', { status: 'done' });
    await expect(foot(page)).toHaveCount(0);
    await expect(list(page).getByText('$0.03')).toBeVisible();
    await expect(page).toHaveURL(RUN);
  });

  test(`opened at its card, ${where}`, async ({ page }) => {
    await answerRun(page, waitsAfterLongReply());
    await openAt(page, size, LOOP);
    await page.getByRole('button', { name: 'Show command' }).click();
    await expect(page).toHaveURL(RUN);
    await expect(card(page)).toBeFocused();
    await expect(card(page).getByRole('heading')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('main :focus-visible')).toHaveCount(1);
    // As far under the top as Show waiting command puts it, or at the end of the list.
    const fromTop = await card(page).evaluate((one) => {
      const view = one.closest('.message-list');
      const frame = one.closest('.reply-card');
      if (!view || !frame) return Number.NaN;
      const isAtEnd = view.scrollHeight - view.clientHeight - view.scrollTop <= 1;
      const distance = frame.getBoundingClientRect().top - view.getBoundingClientRect().top;
      return isAtEnd ? 'at the end' : distance;
    });
    if (fromTop !== 'at the end') expect(fromTop).toBeCloseTo(16, 0);
  });
}

test('800 ms', async ({ page }) => {
  await page.clock.install();
  const server = await answerRun(page, waitsAfterLongReply());
  await page.goto(RUN);
  await expect(card(page)).toBeFocused();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 2_000));
  // Coming back to the page begins the wait anew.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const allow = inCard(page, 'Allow');
  await allow.evaluate((button) => button.scrollIntoView({ block: 'nearest' }));
  await nextDrawnFrame(page);
  await tap(allow);
  await page.clock.runFor(700);
  await tap(allow);
  await expect(allow).toHaveAttribute('aria-disabled', 'true');
  expect(server.decisions).toEqual([]);
  await page.clock.runFor(AFTER_THE_WAIT_MILLISECONDS);
  await expect(allow).toHaveAttribute('aria-disabled', 'false');
  await tap(allow);
  await expect.poll(() => server.decisions).toEqual([{ decision: 'allow' }]);

  // Stop comes as the run goes on, and the next taps of a hurried finger do not stop it.
  await expect(stopButton(page)).toBeVisible();
  await tap(stopButton(page));
  await page.clock.runFor(300);
  await tap(stopButton(page));
  expect(server.stops).toBe(0);
  await page.clock.runFor(200);
  await tap(stopButton(page));
  await expect.poll(() => server.stops).toBe(1);
});

// Where the button that opens the step stands, in the last card of the run.
for (const width of [320, 360, 375]) {
  test(`steady taps never allow: ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await page.clock.install();
    const server = await answerRun(page, waitsAfterLongReply());
    await page.goto(RUN);
    await expect(card(page)).toBeFocused();
    const goToEnd = async () => {
      await list(page).evaluate((one) => {
        one.scrollTop = one.scrollHeight;
      });
      await nextDrawnFrame(page);
    };
    await goToEnd();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 2_000));
    const opener = await placeOf(stepOpener(page));
    const alwaysAllow = inCard(page, 'Always allow');
    for (const gap of [400, 200]) {
      for (let taps = 0; taps < 9; taps += 1) {
        await page.mouse.click(opener.right - 8, opener.bottom - 24);
        await page.clock.runFor(gap);
      }
      await expect(alwaysAllow).toBeAttached();
      await tap(inCard(page, 'Cancel'));
      await page.clock.runFor(AFTER_THE_WAIT_MILLISECONDS);
      await tap(stepOpener(page));
      for (let taps = 0; taps < 8; taps += 1) {
        await page.clock.runFor(gap);
        await tap(alwaysAllow);
      }
      await page.keyboard.press('Escape');
      await goToEnd();
      await page.clock.runFor(AFTER_THE_WAIT_MILLISECONDS);
    }
    expect(server.decisions).toEqual([]);
    expect(server.stops).toBe(0);
  });
}
