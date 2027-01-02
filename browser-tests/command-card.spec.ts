import { expect, type Locator, type Page } from '@playwright/test';
import { answerNoMemories, nextDrawnFrame, placeOf, test } from './page-test.ts';

const CHAT = '/chats/1';
const NEW_REPLY = '9';
const EXPLANATION = 'It deletes the file old.txt. That cannot be undone.';
const NO_EXPLANATION_YET = 'You can allow it once there is an explanation.';
// Longer than the 800 ms in which no press counts.
const AFTER_THE_WAIT_MILLISECONDS = 1_000;

const COMMAND = {
  id: '5',
  replyId: '2',
  askedByToolCallId: '4',
  command: 'rm old.txt',
  timeout: null,
  status: 'waiting',
  isSudo: false,
  protectedService: null,
  waitsBecause: 'delete',
  warning: null,
  cannotRunMessage: null,
  canAlwaysAllow: true,
  isAlwaysAllowed: false,
  explanation: null as string | null,
  usedByToolCallId: null as string | null,
  createdAt: '2026-01-05T09:30:00.000Z',
  decidedAt: null as string | null,
};

const TEXT_BEFORE = 'I will remove the old file.';
const TEXT_AFTER = 'Tell me when you have decided.';

/** What the test's server holds and was sent. A test changes how it answers. */
type Server = {
  textBefore: string;
  textAfter: string;
  command: typeof COMMAND;
  newReplyStatus: 'none' | 'running' | 'done';
  decisions: unknown[];
  explanation: Promise<string>;
  losesDecisionAnswer: boolean;
  archivedAt: string | null;
};

function step(id: string, status: string, textPosition: number) {
  const input = { inputText: 'rm old.txt', isInputCut: false, result: null, isResultCut: false };
  return { id, parentToolCallId: null, name: 'Bash', status, textPosition, ...input };
}

function messagesOf({ textBefore, textAfter, command, newReplyStatus }: Server) {
  const { createdAt } = COMMAND;
  const shared = {
    error: null,
    lastEventNumber: null,
    createdAt,
    files: [],
    toolCalls: [],
    commands: [],
  };
  const reply = { ...shared, role: 'assistant', status: 'done', sendId: null };
  const messages = [
    { ...shared, id: '1', role: 'user', text: 'Tidy up', status: null, sendId: 'a-1' },
    {
      ...reply,
      id: '2',
      text: `${textBefore}\n\n${textAfter}`,
      toolCalls: [step('4', 'failed', textBefore.length)],
      commands: [command],
    },
  ];
  const newReply = {
    ...reply,
    id: NEW_REPLY,
    status: newReplyStatus,
    text: newReplyStatus === 'done' ? 'It is gone.' : '',
    toolCalls: newReplyStatus === 'done' ? [step('8', 'done', 0)] : [],
  };
  return newReplyStatus === 'none' ? messages : [...messages, newReply];
}

type SentDecision = { decision: 'allow' | 'deny'; alwaysAllow?: boolean };

function storeDecision(server: Server, { decision, alwaysAllow = false }: SentDecision) {
  const status = decision === 'allow' ? 'allowed' : 'denied';
  const decidedAt = new Date().toISOString();
  server.command = { ...server.command, status, decidedAt, isAlwaysAllowed: alwaysAllow };
}

/** The test answers for the server, because no chat of the scripted agent has a command. */
async function openChatWithCommand(page: Page, changes: Partial<typeof COMMAND> = {}) {
  const server: Server = {
    textBefore: TEXT_BEFORE,
    textAfter: TEXT_AFTER,
    command: { ...COMMAND, ...changes },
    newReplyStatus: 'none',
    decisions: [],
    explanation: Promise.resolve(EXPLANATION),
    losesDecisionAnswer: false,
    archivedAt: null,
  };
  const { createdAt } = COMMAND;
  await page.route('**/api/chats', (route) => {
    const { archivedAt } = server;
    const chat = {
      id: '1',
      title: null,
      firstWords: 'Tidy up',
      beganWithFilesAlone: false,
      hasRunningReply: false,
      createdAt,
      archivedAt,
    };
    return route.fulfill({ json: { chats: [chat] } });
  });
  await answerNoMemories(page, CHAT);
  await page.route(`**/api${CHAT}`, (route) =>
    route.fulfill({ json: { messages: messagesOf(server) } }),
  );
  await page.route('**/api/commands/5/explanation', async (route) => {
    const explanation = await server.explanation;
    server.command = { ...server.command, explanation };
    await route.fulfill({ json: { explanation } });
  });
  await page.route('**/api/commands/5/decision', async (route) => {
    const body = route.request().postDataJSON();
    server.decisions.push(body);
    storeDecision(server, body);
    if (server.losesDecisionAnswer) await route.abort();
    else if (body.decision === 'deny') await route.fulfill({ status: 204 });
    else {
      server.newReplyStatus = 'running';
      await route.fulfill({ status: 202, json: { replyId: NEW_REPLY } });
    }
  });
  await page.route(`**/api/replies/${NEW_REPLY}/events?after=0`, async (route) => {
    server.newReplyStatus = 'done';
    server.command = { ...server.command, status: 'used', usedByToolCallId: '8' };
    const text = 'id: 1\nevent: text\ndata: {"text":"It is gone."}\n\n';
    const finished = 'id: 2\nevent: finished\ndata: {"status":"done"}\n\n';
    await route.fulfill({ contentType: 'text/event-stream', body: text + finished });
  });
  return server;
}

function waitingCard(page: Page) {
  return page.getByRole('group', { name: 'Gengar wants to run a command' });
}

function decisionButton(page: Page, name: 'Deny' | 'Allow') {
  return waitingCard(page).getByRole('button', { name, exact: true });
}

/** A tap that does not wait until the button can be pressed, as Playwright's own would. */
async function tap(target: Locator) {
  if (test.info().project.name === 'phone') await target.tap({ force: true });
  else await target.click({ force: true });
}

async function expectReady(target: Locator) {
  await expect(target).toHaveAttribute('aria-disabled', 'false');
}

test('a waiting command shows its card', async ({ page }) => {
  await openChatWithCommand(page, { command: `echo ${'a'.repeat(295)}`, explanation: EXPLANATION });
  await page.goto(CHAT);
  const card = waitingCard(page);
  await expect(card).toBeVisible();
  await expect(page.locator('.reply-markdown')).toHaveText([TEXT_BEFORE, TEXT_AFTER]);

  const [before, after] = await page.locator('.reply-markdown').all();
  const top = async (part: Locator | undefined) => (await part?.boundingBox())?.y ?? Number.NaN;
  expect(await top(before)).toBeLessThan(await top(card));
  expect(await top(card)).toBeLessThan(await top(after));

  const sideways = await page.evaluate(() => {
    const list = document.querySelector('.message-list');
    const command = document.querySelector('.command-box-command');
    return [document.documentElement, list, command].map(
      (element) => (element?.scrollWidth ?? Number.NaN) - (element?.clientWidth ?? Number.NaN),
    );
  });
  expect(sideways).toEqual([0, 0, 0]);
  const column = await placeOf(page.locator('.reply-markdown').first());
  const box = await placeOf(page.locator('.command-box'));
  expect(box.left).toBeCloseTo(column.left, 0);
  expect(box.right).toBeCloseTo(column.right, 0);

  for (const name of ['Deny', 'Allow'] as const) {
    const size = await decisionButton(page, name).boundingBox();
    expect(size?.height).toBeGreaterThanOrEqual(44);
  }
  const deny = await placeOf(decisionButton(page, 'Deny'));
  const allow = await placeOf(decisionButton(page, 'Allow'));
  expect(allow.left - deny.right).toBeGreaterThanOrEqual(100);
});

/** The largest step between two pictures in the red, green or blue of one pixel, of 255. */
async function largestDifference(page: Page, one: Buffer, other: Buffer) {
  const pictures = [one.toString('base64'), other.toString('base64')];
  return page.evaluate(async (encoded) => {
    const colours = async (picture = '') => {
      const bytes = Uint8Array.from(atob(picture), (character) => character.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
      if (!context) throw new Error('This browser cannot read a picture');
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height).data;
    };
    const before = await colours(encoded[0]);
    const after = await colours(encoded[1]);
    if (before.length !== after.length) return 255;
    return before.reduce(
      (most, value, at) => Math.max(most, Math.abs(value - (after[at] ?? 0))),
      0,
    );
  }, pictures);
}

test('text beside a card never covers it', async ({ page }) => {
  const server = await openChatWithCommand(page, { explanation: EXPLANATION });
  const card = page.locator('.reply-card');
  const pictureOfCard = async () => {
    await page.goto(CHAT);
    await expectReady(decisionButton(page, 'Allow'));
    // The buttons still fade to their colours when they can be pressed.
    return card.screenshot({ animations: 'disabled' });
  };
  const alone = await pictureOfCard();

  // Marks are drawn over or under their letter, each further out than the one before.
  const withMarks = (text: string, mark: string) =>
    text.replaceAll(/[a-z]/g, `$&${mark.repeat(90)}`);
  server.textBefore = withMarks(TEXT_BEFORE, '\u0331');
  server.textAfter = withMarks(TEXT_AFTER, '\u0305');
  const besideMarks = await pictureOfCard();
  await expect(page.locator('.reply-markdown').first()).toContainText('\u0331');
  // The browser draws the round corners of the frame a shade differently from time to time. A mark
  // over the card is many steps away from what it covers.
  const difference = await largestDifference(page, alone, besideMarks);
  expect(difference).toBeLessThanOrEqual(4);
});

test('Allow counts only after a moment, and once', async ({ page }) => {
  const server = await openChatWithCommand(page);
  let explain = (_text: string) => {};
  server.explanation = new Promise((resolve) => {
    explain = resolve;
  });
  await page.goto(CHAT);
  const allow = decisionButton(page, 'Allow');
  await expect(waitingCard(page).getByText('The explanation is on its way.')).toBeVisible();
  await expect(waitingCard(page).getByText(NO_EXPLANATION_YET)).toBeVisible();
  await page.waitForTimeout(AFTER_THE_WAIT_MILLISECONDS);
  await tap(allow);

  explain(EXPLANATION);
  const explanation = waitingCard(page).getByText(EXPLANATION);
  await expect(explanation).toBeVisible();
  await tap(allow);
  const text = await placeOf(explanation);
  expect(text.bottom).toBeLessThan((await page.locator('.command-box').boundingBox())?.y ?? 0);
  expect(server.decisions).toEqual([]);

  // The first tap once it is ready is the one that counts.
  await expectReady(allow);
  await tap(allow);
  await expect(page.getByRole('main').getByText('It is gone.')).toBeVisible();
  await expect(
    page.getByRole('heading', { name: /You allowed this command .* It ran\./ }),
  ).toBeVisible();
  await expect(page.getByText('Ran the command you allowed', { exact: true })).toBeVisible();
  await expect(allow).toHaveCount(0);
  expect(server.decisions).toEqual([{ decision: 'allow' }]);
});

test('a long command is read before it is allowed', async ({ page }) => {
  if (test.info().project.name === 'phone') {
    // High enough for the first line and the end of the card at once.
    await page.setViewportSize({ width: 390, height: 900 });
  }
  const command = Array.from({ length: 200 }, (_, index) => `rm old-${index + 1}.txt`).join('\n');
  const server = await openChatWithCommand(page, { command, explanation: EXPLANATION });
  await page.goto(CHAT);
  const allow = decisionButton(page, 'Allow');
  await expect(waitingCard(page).getByText(/^The command has 200 lines/)).toBeVisible();
  await page.waitForTimeout(AFTER_THE_WAIT_MILLISECONDS);
  await expect(allow).toHaveAttribute('aria-disabled', 'true');
  await tap(allow);
  expect(server.decisions).toEqual([]);

  // At its end the list follows a reply, but not the command that is opened there.
  await page.locator('.message-list').evaluate((list) => list.scrollTo(0, list.scrollHeight));
  const firstLine = page.getByText('rm old-1.txt', { exact: true });
  await expect(firstLine).toBeInViewport();
  const before = await placeOf(firstLine);
  await page.getByRole('button', { name: 'Show the whole command' }).click();
  await expect(page.getByText('rm old-200.txt')).toBeVisible();
  await page.waitForTimeout(AFTER_THE_WAIT_MILLISECONDS);
  expect((await placeOf(firstLine)).bottom).toBeCloseTo(before.bottom, 0);
  await expect(allow).not.toBeInViewport();

  await page.getByRole('button', { name: 'Go to latest' }).click();
  await expect(allow).toBeInViewport();
  await expectReady(allow);
  await tap(allow);
  await expect(page.getByRole('heading', { name: /^You allowed this command/ })).toBeVisible();
  // What was opened stays open once it is decided.
  await expect(page.getByRole('button', { name: 'Show the whole command' })).toHaveCount(0);
  expect(server.decisions).toEqual([{ decision: 'allow' }]);
});

test('the keyboard alone denies', async ({ page }) => {
  const server = await openChatWithCommand(page, { explanation: EXPLANATION });
  await page.goto(CHAT);
  const deny = decisionButton(page, 'Deny');
  await expectReady(deny);
  const isOnDeny = () => deny.evaluate((button) => button === document.activeElement);
  for (let presses = 0; presses < 20 && !(await isOnDeny()); presses += 1) {
    await page.keyboard.press('Tab');
  }
  await expect(deny).toBeFocused();
  // On its way round the focus can leave the page, and then the wait starts again.
  await expectReady(deny);
  await page.keyboard.press('Enter');

  const decided = page.getByRole('group', {
    name: /^You denied this command .* It did not run\.$/,
  });
  await expect(decided).toBeVisible();
  await expect(decided).toBeFocused();
  await expect(deny).toHaveCount(0);
  expect(server.decisions).toEqual([{ decision: 'deny' }]);
});

test('a lost answer shows what is stored', async ({ page }) => {
  const server = await openChatWithCommand(page, { explanation: EXPLANATION });
  server.losesDecisionAnswer = true;
  await page.goto(CHAT);
  const allow = decisionButton(page, 'Allow');
  await expectReady(allow);
  await tap(allow);

  await expect(page.getByRole('heading', { name: /^You allowed this command/ })).toBeVisible();
  await expect(allow).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.waitForTimeout(AFTER_THE_WAIT_MILLISECONDS);
  expect(server.decisions).toEqual([{ decision: 'allow' }]);
});

const LONG_TEXT = Array.from({ length: 60 }, (_, index) => `Bed ${index + 1} is dry.`).join('\n\n');

function messageList(page: Page) {
  return page.getByRole('group', { name: 'Messages' });
}

function strip(page: Page) {
  return page.locator('.waiting-strip[data-shown="true"]');
}

/** As when another tab decided the command: a page that is looked at again reads the chat. */
async function lookAgain(page: Page, server: Server, changes: Partial<typeof COMMAND>) {
  server.command = { ...server.command, ...changes };
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
}

const WAITS = { status: 'waiting', decidedAt: null };
const DENIED = { status: 'denied', decidedAt: COMMAND.createdAt };

/** The owner goes to the end and from there up, so that the list no longer follows. */
async function scrollUpFromEnd(page: Page, pixels: number) {
  for (const distance of [100_000, -pixels]) {
    await messageList(page).evaluate((list, by) => {
      list.scrollTop += by;
    }, distance);
    await nextDrawnFrame(page);
  }
}

/** The first paragraph that is whole in view, and a little below the top. */
async function paragraphInView(page: Page) {
  const index = await messageList(page).evaluate((list) => {
    const paragraphs = [...list.querySelectorAll('.reply-markdown p')];
    const top = list.getBoundingClientRect().top + 16;
    return paragraphs.findIndex((paragraph) => paragraph.getBoundingClientRect().top > top);
  });
  return page.locator('.reply-markdown p').nth(index);
}

for (const [where, pixels] of [
  ['in its middle', 1200],
  ['30 px from its end', 30],
] as const) {
  test(`the text being read does not move for the strip: a list ${where}`, async ({ page }) => {
    await page.clock.install();
    const server = await openChatWithCommand(page, { ...DENIED, explanation: EXPLANATION });
    server.textBefore = LONG_TEXT;
    await page.goto(CHAT);
    await expect(page.getByRole('heading', { name: /^You denied this command/ })).toBeVisible();

    await scrollUpFromEnd(page, pixels);
    let read = await paragraphInView(page);
    let place = await placeOf(read);
    await lookAgain(page, server, WAITS);
    await expect(strip(page)).toBeVisible();
    expect(await placeOf(read)).toEqual(place);

    await scrollUpFromEnd(page, pixels);
    read = await paragraphInView(page);
    place = await placeOf(read);
    await lookAgain(page, server, DENIED);
    await expect(strip(page)).toHaveCount(0);
    expect(await placeOf(read)).toEqual(place);

    server.textAfter = LONG_TEXT;
    await lookAgain(page, server, {});
    await expect(page.getByText('Bed 60 is dry.')).toHaveCount(2);
    await page.clock.runFor(AFTER_THE_WAIT_MILLISECONDS);
    expect(await placeOf(read)).toEqual(place);
  });
}

function showWaiting(page: Page) {
  return page.getByRole('button', { name: 'Show waiting command' });
}

function latest(page: Page) {
  return page.locator('.message-list-latest');
}

async function doubleText(page: Page) {
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
}

async function openLongChatWithWaitingCommand(page: Page) {
  const server = await openChatWithCommand(page, { explanation: EXPLANATION });
  server.textBefore = LONG_TEXT;
  await page.goto(CHAT);
  await expect(strip(page)).toBeVisible();
  return server;
}

for (const { width, isTextDoubled = false, height } of [
  { height: 60 },
  { width: 320, height: 112 },
  { width: 320, isTextDoubled: true, height: 168 },
]) {
  const name = `${width ?? 'the usual'} px${isTextDoubled ? ' with doubled text' : ''}`;
  test(`the strip has one height for a width: ${name}`, async ({ page }) => {
    // Large text makes the message box high, and the strip needs a list of 12rem over it.
    if (width) await page.setViewportSize({ width, height: 1000 });
    await openLongChatWithWaitingCommand(page);
    if (isTextDoubled) await doubleText(page);
    const heightNow = async () => (await strip(page).boundingBox())?.height;
    for (const pixels of [1200, 30, 0]) {
      await scrollUpFromEnd(page, pixels);
      await expect(latest(page)).toHaveAttribute('data-shown', String(pixels === 1200));
      expect(await heightNow()).toBeCloseTo(height, 0);
    }
    const [row, list] = [await placeOf(strip(page)), await placeOf(messageList(page))];
    expect([row.left, row.right]).toEqual([list.left, list.right]);
    const show = await placeOf(showWaiting(page));
    expect(show.right).toBeLessThanOrEqual(row.right - 16);
  });
}

test('Go to latest stands in the strip', async ({ page }) => {
  await page.clock.install();
  const server = await openChatWithCommand(page, { ...DENIED, explanation: EXPLANATION });
  server.textBefore = LONG_TEXT;
  await page.goto(CHAT);
  await expect(page.getByRole('heading', { name: /^You denied this command/ })).toBeVisible();
  await scrollUpFromEnd(page, 1200);
  await expect(latest(page)).toBeVisible();
  const floating = await latest(page).boundingBox();
  if (!floating) throw new Error('Go to latest is not drawn');
  const place = () => messageList(page).evaluate((list) => list.scrollTop);
  const before = await place();

  // From here on the clock stands still, so the strip has only just come.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await lookAgain(page, server, WAITS);
  await expect(strip(page)).toBeVisible();
  const middle = { x: floating.x + floating.width / 2, y: floating.y + floating.height / 2 };
  await page.mouse.click(middle.x, middle.y);
  await latest(page).click({ force: true });
  expect(await place()).toBe(before);

  const box = await latest(page).boundingBox();
  const row = await strip(page).boundingBox();
  expect(box?.y).toBeGreaterThan(row?.y ?? Number.NaN);
  const inStrip = await placeOf(latest(page));
  expect(inStrip.bottom).toBeLessThan((await placeOf(strip(page))).bottom);
  expect((await placeOf(showWaiting(page))).right).toBeLessThan(box?.x ?? 0);

  await page.clock.runFor(400);
  await latest(page).click();
  await page.clock.runFor(AFTER_THE_WAIT_MILLISECONDS);
  await expect(latest(page)).toHaveAttribute('data-shown', 'false');
  await expect(decisionButton(page, 'Deny')).toBeInViewport({ ratio: 1 });
  // The list ends where the strip begins.
  expect((await placeOf(messageList(page))).bottom).toBeCloseTo(row?.y ?? Number.NaN, 0);
});

test('the keyboard alone finds a waiting command', async ({ page }) => {
  await page.clock.install();
  await openLongChatWithWaitingCommand(page);
  await messageList(page).evaluate((list) => list.scrollTo(0, 0));
  await expect(waitingCard(page)).not.toBeInViewport();
  await page.clock.runFor(400);
  const isOnShow = () => showWaiting(page).evaluate((button) => button === document.activeElement);
  for (let presses = 0; presses < 20 && !(await isOnShow()); presses += 1) {
    await page.keyboard.press('Tab');
  }
  await page.keyboard.press('Enter');
  await expect(waitingCard(page)).toBeFocused();
  await expect(waitingCard(page)).toBeInViewport({ ratio: 1 });
  // The ring is drawn on the frame, and none inside it.
  const frame = page.locator('.reply-card', { has: waitingCard(page) });
  await expect(frame).toHaveCSS('outline-style', 'solid');
  await expect(waitingCard(page)).toHaveCSS('outline-style', 'none');
  await page.keyboard.press('Tab');
  await expect(decisionButton(page, 'Deny')).toBeFocused();
});

/** Runs in the page: the test sends the events of the running reply itself, one at a time. */
function letTestWriteReply() {
  window.EventSource = class extends EventTarget {
    static readonly OPEN = 1;
    readyState = 1;
    written = 0;

    constructor() {
      super();
      Reflect.set(window, 'writeReply', (text: string) => this.write(text));
    }

    write(text: string) {
      this.written += 1;
      const lastEventId = String(this.written);
      this.dispatchEvent(new MessageEvent('text', { data: JSON.stringify({ text }), lastEventId }));
    }

    close() {}
  } as unknown as typeof EventSource;
}

/** Fourteen paragraphs, each with time for its words to come in. */
async function replyWrites(page: Page) {
  for (let bed = 1; bed <= 14; bed += 1) {
    await page.evaluate((text) => Reflect.get(window, 'writeReply')(text), `Leek ${bed}.\n\n`);
    await page.clock.runFor(100);
  }
  await page.clock.runFor(AFTER_THE_WAIT_MILLISECONDS);
  await expect(page.getByText('Leek 14.')).toBeAttached();
  // A list that follows its end goes there in the frame that draws the words.
  await nextDrawnFrame(page);
}

async function openWhileReplyRuns(page: Page) {
  await page.addInitScript(letTestWriteReply);
  await page.clock.install();
  const server = await openChatWithCommand(page, { explanation: EXPLANATION });
  server.textBefore = LONG_TEXT;
  server.newReplyStatus = 'running';
  await page.goto(CHAT);
  await expect(strip(page)).toBeVisible();
  return server;
}

test('a list that was kept in place does not begin to follow', async ({ page }) => {
  const server = await openWhileReplyRuns(page);
  await scrollUpFromEnd(page, 30);
  const read = await paragraphInView(page);
  const place = await placeOf(read);
  await lookAgain(page, server, DENIED);
  await expect(strip(page)).toHaveCount(0);

  const field = page.getByRole('textbox', { name: 'Message' });
  const listEnd = (await placeOf(messageList(page))).bottom;
  await field.fill('One\nTwo\nThree\nFour');
  await page.clock.runFor(100);
  expect((await placeOf(messageList(page))).bottom).toBeLessThan(listEnd - 40);
  await field.fill('');
  await page.clock.runFor(100);
  expect((await placeOf(messageList(page))).bottom).toBe(listEnd);
  expect(await placeOf(read)).toEqual(place);

  // The keyboard of a phone comes and goes.
  const view = page.viewportSize() ?? { width: 390, height: 844 };
  await page.setViewportSize({ ...view, height: 500 });
  await page.clock.runFor(100);
  await page.setViewportSize(view);
  await page.clock.runFor(100);
  expect(await placeOf(read)).toEqual(place);

  await replyWrites(page);
  expect(await placeOf(read)).toEqual(place);
});

test('a keyboard that closes leaves the card that was shown where it is', async ({ page }) => {
  const view = page.viewportSize() ?? { width: 390, height: 844 };
  await openWhileReplyRuns(page);
  await page.setViewportSize({ ...view, height: 500 });
  await page.clock.runFor(400);
  await showWaiting(page).click();
  await expect(waitingCard(page)).toBeFocused();
  const place = await placeOf(waitingCard(page));
  await page.setViewportSize(view);
  await page.clock.runFor(100);
  expect(await placeOf(waitingCard(page))).toEqual(place);
  await replyWrites(page);
  expect(await placeOf(waitingCard(page))).toEqual(place);
});

for (const [where, pixels] of [
  ['at its end', 0],
  ['30 px from its end', 30],
] as const) {
  test(`a phone on its side opens and closes its keyboard: a list ${where}`, async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await openWhileReplyRuns(page);
    await scrollUpFromEnd(page, pixels);
    const read = await paragraphInView(page);
    const place = await placeOf(read);
    const setHeight = async (height: number) => {
      await page.setViewportSize({ width: 844, height });
      await expect(strip(page)).toHaveCount(height === 390 ? 1 : 0);
      await page.clock.runFor(100);
      await nextDrawnFrame(page);
    };
    await setHeight(250);
    await setHeight(390);
    expect(await placeOf(read)).toEqual(place);

    await replyWrites(page);
    if (pixels > 0) {
      expect(await placeOf(read)).toEqual(place);
      return;
    }
    const below = await messageList(page).evaluate(
      (list) => list.scrollHeight - list.scrollTop - list.clientHeight,
    );
    expect(below).toBeLessThan(1);
  });
}

test('a tap meant for the strip that goes decides nothing', async ({ page }) => {
  // The area of the list is just high enough for the strip, until the message box gets a line more.
  await page.setViewportSize({ width: 390, height: 378 });
  await page.clock.install();
  const server = await openChatWithCommand(page, { explanation: EXPLANATION });
  server.textAfter = LONG_TEXT;
  await page.goto(CHAT);
  await expect(strip(page)).toBeVisible();
  const allow = decisionButton(page, 'Allow');
  await messageList(page).evaluate((list) => {
    const top = (selector: string) =>
      document.querySelector(selector)?.getBoundingClientRect().top ?? Number.NaN;
    list.scrollTop += top('[data-decision="allow"]') - top('.message-list-latest');
  });
  await page.clock.runFor(AFTER_THE_WAIT_MILLISECONDS);
  await expect(allow).toHaveAttribute('aria-disabled', 'false');
  const aim = await latest(page).boundingBox();
  if (!aim) throw new Error('Go to latest is not drawn');
  const tapThere = () => page.mouse.click(aim.x + aim.width / 2, aim.y + 8);

  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await page.getByRole('textbox', { name: 'Message' }).fill('One\nTwo');
  await expect(strip(page)).toHaveCount(0);
  const uncovered = await placeOf(allow);
  expect(uncovered.bottom).toBeGreaterThan(aim.y + 8);
  await tapThere();
  expect(server.decisions).toEqual([]);
  await expect(allow).toHaveAttribute('aria-disabled', 'true');
  await page.clock.runFor(800);
  await tapThere();
  await expect.poll(() => server.decisions).toEqual([{ decision: 'allow' }]);
});

for (const { width, height, isTextDoubled } of [
  { width: 390, height: 310, isTextDoubled: false },
  { width: 390, height: 508, isTextDoubled: true },
  { width: 320, height: 508, isTextDoubled: true },
]) {
  const name = `${width} by ${height}${isTextDoubled ? ' with doubled text' : ''}`;
  test(`a low view tells at its end of a command far above: ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.clock.install();
    const server = await openChatWithCommand(page, { explanation: EXPLANATION });
    server.textAfter = LONG_TEXT;
    await page.goto(CHAT);
    await expect(waitingCard(page)).toBeAttached();
    if (isTextDoubled) await doubleText(page);
    await expect(strip(page)).toHaveCount(0);
    await scrollUpFromEnd(page, 300);
    await expect(latest(page)).toBeVisible();
    await expect(showWaiting(page)).toHaveCount(0);
    const listPlace = await placeOf(messageList(page));

    await scrollUpFromEnd(page, 0);
    await expect(showWaiting(page)).toBeInViewport({ ratio: 1 });
    // Also not while it would fade.
    expect(await latest(page).evaluate((button) => getComputedStyle(button).visibility)).toBe(
      'hidden',
    );
    expect(await placeOf(messageList(page))).toEqual(listPlace);
    const button = await showWaiting(page).boundingBox();
    if (!button) throw new Error('Show waiting command is not drawn');
    expect(button.x).toBeGreaterThanOrEqual(0);
    expect(button.x + button.width).toBeLessThanOrEqual(width);
    expect(button.y + button.height).toBeLessThanOrEqual(listPlace.bottom);

    const lastLine = page.locator('.reply-markdown p').last();
    const endPlace = await placeOf(lastLine);
    expect(endPlace.bottom).toBeLessThanOrEqual(button.y);
    // The owner scrolls the button away, and nothing moves but by that.
    await messageList(page).evaluate((list) => {
      list.scrollTop -= 70;
    });
    await expect(showWaiting(page)).toHaveCount(0);
    await expect(latest(page)).toBeVisible();
    expect((await placeOf(lastLine)).bottom).toBe(endPlace.bottom + 70);
    await scrollUpFromEnd(page, 0);
    await expect(showWaiting(page)).toBeVisible();
    expect(await placeOf(lastLine)).toEqual(endPlace);

    // A double tap: Go to latest comes under the second one.
    const tapThere = () =>
      page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
    await page.clock.runFor(400);
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    await tapThere();
    await expect(waitingCard(page)).toBeFocused();
    await expect(showWaiting(page)).toHaveCount(0);
    await expect(latest(page)).toBeVisible();
    const card = await placeOf(waitingCard(page));
    await tapThere();
    await page.clock.runFor(300);
    expect(await placeOf(waitingCard(page))).toEqual(card);
    await expect(waitingCard(page)).toBeInViewport();
    await page.clock.runFor(100);
    await tapThere();
    await expect(showWaiting(page)).toBeVisible();
    expect(server.decisions).toEqual([]);
  });
}

/** How often the strip came or went from now on. */
async function countStripChanges(page: Page) {
  await page.evaluate(() => {
    const changes: string[] = [];
    Reflect.set(window, 'stripChanges', changes);
    const element = document.querySelector<HTMLElement>('.waiting-strip');
    if (!element) throw new Error('There is no strip');
    new MutationObserver(() => changes.push(String(element.dataset.shown))).observe(element, {
      attributeFilter: ['data-shown'],
    });
  });
  return () => page.evaluate(() => Reflect.get(window, 'stripChanges'));
}

// The least list is what the message box leaves of the smallest pages.
for (const { low, isTextDoubled, hasNotice, leastList = 100 } of [
  { low: { width: 320, height: 832 }, isTextDoubled: true, hasNotice: true },
  { low: { width: 320, height: 785 }, isTextDoubled: true, hasNotice: true, leastList: 73 },
  // With wide letters the placeholder takes a second line.
  { low: { width: 320, height: 740 }, isTextDoubled: true, hasNotice: true, leastList: 28 },
  { low: { width: 390, height: 500 }, isTextDoubled: true, hasNotice: false, leastList: 96 },
  { low: { width: 320, height: 298 }, isTextDoubled: false, hasNotice: false },
  { low: { width: 320, height: 256 }, isTextDoubled: false, hasNotice: false, leastList: 86 },
]) {
  const name = `${low.width} by ${low.height}${isTextDoubled ? ' with doubled text' : ''}`;
  test(`a low view keeps its list and has no strip: ${name}`, async ({ page }) => {
    // High enough for the strip, also with doubled text and wide letters.
    const high = { ...low, height: 1200 };
    await page.setViewportSize(high);
    const server = await openChatWithCommand(page, { explanation: EXPLANATION });
    server.textBefore = LONG_TEXT;
    if (hasNotice) server.archivedAt = COMMAND.createdAt;
    await page.goto(CHAT);
    if (hasNotice) await expect(page.getByRole('button', { name: 'Put back' })).toBeVisible();
    if (isTextDoubled) await doubleText(page);
    await expect(strip(page)).toBeVisible();
    await scrollUpFromEnd(page, 1200);
    const read = await paragraphInView(page);
    const place = await placeOf(read);
    const stripChanges = await countStripChanges(page);

    await page.setViewportSize(low);
    await expect(strip(page)).toHaveCount(0);
    expect(await placeOf(read)).toEqual(place);
    expect((await messageList(page).boundingBox())?.height).toBeGreaterThanOrEqual(leastList);
    await expect(latest(page)).toBeVisible();
    // The two are read one after the other, and the view may still be changing its height.
    await expect(async () => {
      const floating = await placeOf(latest(page));
      expect(floating.bottom).toBeLessThan((await placeOf(messageList(page))).bottom);
    }).toPass({ timeout: 2_000 });
    await page.setViewportSize(high);
    await expect(strip(page)).toBeVisible();
    expect(await placeOf(read)).toEqual(place);
    await scrollUpFromEnd(page, 30);
    expect(await stripChanges()).toEqual(['false', 'true']);
  });
}

/**
 * What each new height of the list's area is painted with: the height, and whether the strip shows.
 * A size watcher made after the page's own is told after it, just before the browser paints.
 */
async function watchPaintedStrips(page: Page) {
  await page.evaluate(() => {
    const painted: { height: number; hasStrip: boolean }[] = [];
    Reflect.set(window, 'paintedStrips', painted);
    const area = document.querySelector<HTMLElement>('.message-list-area');
    const row = document.querySelector<HTMLElement>('.waiting-strip');
    if (!area || !row) throw new Error('There is no list with a strip');
    new ResizeObserver(() => {
      painted.push({ height: area.clientHeight, hasStrip: row.dataset.shown === 'true' });
    }).observe(area);
  });
  return (): Promise<{ height: number; hasStrip: boolean }[]> =>
    page.evaluate(() => Reflect.get(window, 'paintedStrips'));
}

test('the strip comes and goes in the very frame of a new height', async ({ page }) => {
  const width = page.viewportSize()?.width ?? 390;
  await page.setViewportSize({ width, height: 1000 });
  await openChatWithCommand(page);
  await page.goto(CHAT);
  await expect(strip(page)).toBeVisible();
  const paintedStrips = await watchPaintedStrips(page);
  for (const height of [256, 1000, 256, 1000]) {
    await page.setViewportSize({ width, height });
    await expect(strip(page)).toHaveCount(height === 256 ? 0 : 1);
  }
  const painted = await paintedStrips();
  // 12rem, the least height of the area that has a strip.
  expect(painted.map(({ hasStrip }) => hasStrip)).toEqual(
    painted.map(({ height }) => height >= 192),
  );
  expect(painted.filter(({ hasStrip }) => !hasStrip).length).toBeGreaterThanOrEqual(2);
});

function stepButton(page: Page, name: 'Cancel' | 'Always allow' | 'Allowing') {
  return waitingCard(page).getByRole('button', { name, exact: true });
}

function stepOpener(page: Page) {
  return waitingCard(page).getByRole('button', { name: 'Always allow this command' });
}

function openedStep(page: Page) {
  return waitingCard(page).getByRole('group', { name: 'Always allow this command' });
}

/** Stops the clock of the page, so that only `runFor` moves it. */
async function holdClock(page: Page) {
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
}

const FOR_ALWAYS = [{ decision: 'allow', alwaysAllow: true }];

for (const isTextDoubled of [false, true]) {
  const size = isTextDoubled ? '320 px with doubled text' : 'the usual size';
  test(`the second row stands below the first press: ${size}`, async ({ page }) => {
    if (isTextDoubled) await page.setViewportSize({ width: 320, height: 740 });
    await openChatWithCommand(page, { explanation: EXPLANATION });
    await page.goto(CHAT);
    if (isTextDoubled) await doubleText(page);
    const topOfCard = async () => (await waitingCard(page).boundingBox())?.y ?? Number.NaN;
    const firstPress = (await placeOf(stepOpener(page))).bottom - (await topOfCard());
    await stepOpener(page).click();
    // Its first line is in view, also where the step is higher than the view.
    const start = (await openedStep(page).locator('[data-start]').boundingBox())?.y ?? Number.NaN;
    const listTop = (await messageList(page).boundingBox())?.y ?? Number.NaN;
    expect(start).toBeGreaterThanOrEqual(listTop - 1);

    const [cancel, allow] = [stepButton(page, 'Cancel'), stepButton(page, 'Always allow')];
    for (const button of [cancel, allow]) {
      const top = (await button.boundingBox())?.y ?? Number.NaN;
      expect(top - (await topOfCard())).toBeGreaterThan(firstPress);
    }

    const step = await placeOf(openedStep(page));
    const [left, right] = [await placeOf(cancel), await placeOf(allow)];
    expect(left.left).toBeCloseTo(step.left, 0);
    expect(right.right).toBeCloseTo(Math.min(step.right, step.left + 360), 0);
    // Side by side, or Cancel first and the other 24 px under it.
    if (isTextDoubled) expect(right.bottom - left.bottom).toBeCloseTo(120, 0);
    else expect(right.left - left.right).toBeGreaterThanOrEqual(24);
    const sideways = await page.evaluate(() =>
      [...document.querySelectorAll('.message-list, .always-allow-step, .always-allow-step *')].map(
        (element) => element.scrollWidth - element.clientWidth,
      ),
    );
    expect(Math.max(...sideways)).toBeLessThanOrEqual(0);
  });
}

for (const { name, height } of [
  { name: 'with the strip', height: undefined },
  { name: 'in a low view', height: 300 },
]) {
  test(`a double tap allows nothing: ${name}`, async ({ page }) => {
    if (height) await page.setViewportSize({ width: 390, height });
    await page.clock.install();
    const server = await openChatWithCommand(page, { explanation: EXPLANATION });
    server.textBefore = LONG_TEXT;
    server.textAfter = LONG_TEXT;
    await page.goto(CHAT);
    await expect(waitingCard(page)).toBeAttached();
    await expect(strip(page)).toHaveCount(height ? 0 : 1);
    // The button that opens the step stands at the foot of the view.
    await stepOpener(page).evaluate((opener) => opener.scrollIntoView({ block: 'end' }));
    await page.clock.runFor(AFTER_THE_WAIT_MILLISECONDS);
    await expectReady(decisionButton(page, 'Allow'));
    await holdClock(page);

    // At the right end of its words, where Always allow comes.
    const { right, bottom } = await placeOf(stepOpener(page));
    const tapThere = async () => {
      if (test.info().project.name === 'phone') await page.touchscreen.tap(right - 12, bottom - 24);
      else await page.mouse.click(right - 12, bottom - 24);
    };
    await tapThere();
    const allow = stepButton(page, 'Always allow');
    await expect(allow).toBeAttached();
    for (let taps = 0; taps < 3; taps += 1) {
      await page.clock.runFor(150);
      await tapThere();
      await tap(allow);
    }
    await expect(allow).toHaveAttribute('aria-disabled', 'true');
    expect(server.decisions).toEqual([]);

    await allow.evaluate((button) => button.scrollIntoView({ block: 'nearest' }));
    await page.clock.runFor(AFTER_THE_WAIT_MILLISECONDS);
    await expectReady(allow);
    await tap(allow);
    await expect.poll(() => server.decisions).toEqual(FOR_ALWAYS);
  });
}

// Where the button that opens the step stands, in the last card of a chat. With wide letters these
// taps reach Always allow, and only its wait protects.
for (const width of [320, 360, 375]) {
  test(`steady taps never allow for always: ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await page.clock.install();
    const server = await openChatWithCommand(page, { explanation: EXPLANATION });
    server.textBefore = LONG_TEXT;
    await page.goto(CHAT);
    await scrollUpFromEnd(page, 0);
    await holdClock(page);
    const allow = stepButton(page, 'Always allow');
    const opener = await placeOf(stepOpener(page));
    for (const gap of [400, 200]) {
      for (let taps = 0; taps < 9; taps += 1) {
        await page.mouse.click(opener.right - 8, opener.bottom - 24);
        await page.clock.runFor(gap);
      }
      await expect(allow).toBeAttached();
      await tap(stepButton(page, 'Cancel'));
      await page.clock.runFor(AFTER_THE_WAIT_MILLISECONDS);
      await tap(stepOpener(page));
      for (let taps = 0; taps < 8; taps += 1) {
        await page.clock.runFor(gap);
        await tap(allow);
      }
      await page.keyboard.press('Escape');
      await messageList(page).evaluate((list) => {
        list.scrollTop = list.scrollHeight;
      });
      await page.clock.runFor(AFTER_THE_WAIT_MILLISECONDS);
    }
    expect(server.decisions).toEqual([]);
  });
}

test('a notice higher than the view shows its start', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await openChatWithCommand(page, { explanation: EXPLANATION });
  await page.route('**/api/commands/5/decision', (route) => route.abort());
  await page.goto(CHAT);
  await doubleText(page);
  await stepOpener(page).click();
  const allow = stepButton(page, 'Always allow');
  await allow.scrollIntoViewIfNeeded();
  await expectReady(allow);
  await tap(allow);
  const notice = page.getByRole('alert').filter({ hasText: 'Not allowed: your decision' });
  await expect(notice).toBeVisible();
  await expect(notice.locator('svg')).toBeInViewport({ ratio: 1 });
  // Not above the list, where the bar of the page would lie over it.
  const topOf = async (part: Locator) => (await part.boundingBox())?.y ?? Number.NaN;
  const top = await topOf(notice.locator('svg'));
  expect(top).toBeGreaterThanOrEqual(await topOf(messageList(page)));
});

test('always allow, its sentence', async ({ page }) => {
  await openChatWithCommand(page, { explanation: EXPLANATION });
  await page.goto(CHAT);
  await stepOpener(page).click();
  const sentence =
    'It runs now, and from then on without asking, in every chat and every run of a loop that has read no code.';
  await expect(openedStep(page)).toContainText(sentence);
  await expect(openedStep(page)).toBeInViewport({ ratio: 1 });
  expect(await openedStep(page).evaluate((one) => one.scrollWidth - one.clientWidth)).toBe(0);
});

test('two presses allow for always', async ({ page }) => {
  await page.clock.install();
  const server = await openChatWithCommand(page, { explanation: EXPLANATION });
  server.textBefore = LONG_TEXT;
  await page.goto(CHAT);
  await scrollUpFromEnd(page, 0);
  await holdClock(page);
  await tap(stepOpener(page));
  await expect(openedStep(page)).toBeInViewport({ ratio: 1 });
  const listEnd = (await placeOf(messageList(page))).bottom;
  expect(listEnd - (await placeOf(openedStep(page))).bottom).toBeGreaterThanOrEqual(12);

  const allow = stepButton(page, 'Always allow');
  await page.clock.runFor(700);
  await tap(allow);
  expect(server.decisions).toEqual([]);
  // 800 ms after that tap, and not after the step came.
  await page.clock.runFor(700);
  await expect(allow).toHaveAttribute('aria-disabled', 'true');
  await page.clock.runFor(200);
  await expectReady(allow);
  await tap(allow);
  const decided = page.getByRole('heading', {
    name: /^You allowed this command .* You always allow it, so it runs without asking\.$/,
  });
  await page.clock.runFor(100);
  await expect(decided).toBeVisible();
  expect(server.decisions).toEqual(FOR_ALWAYS);
});

test('Always allow keeps its width while it says Allowing', async ({ page }) => {
  await openChatWithCommand(page, { explanation: EXPLANATION });
  await page.route('**/api/commands/5/decision', () => {});
  await page.goto(CHAT);
  await stepOpener(page).click();
  const allow = stepButton(page, 'Always allow');
  await expectReady(allow);
  const before = await allow.boundingBox();
  await tap(allow);
  const pending = stepButton(page, 'Allowing');
  await expect(pending).toBeVisible();
  expect(await pending.boundingBox()).toEqual(before);
  expect(before?.width).toBeGreaterThan(104);
  await expect(openedStep(page)).toMatchAriaSnapshot(`
    - group "Always allow this command":
      - paragraph
      - paragraph
      - button "Cancel"
      - button "Allowing"
  `);
});

test('the keyboard alone allows for always', async ({ page }) => {
  const server = await openChatWithCommand(page, { explanation: EXPLANATION });
  await page.goto(CHAT);
  await expectReady(decisionButton(page, 'Allow'));
  const isOnOpener = () => stepOpener(page).evaluate((each) => each === document.activeElement);
  for (let presses = 0; presses < 20 && !(await isOnOpener()); presses += 1) {
    await page.keyboard.press('Tab');
  }
  // The keyboard repeats a key that is held.
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(stepButton(page, 'Cancel')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(openedStep(page)).toHaveCount(0);
  await expect(stepOpener(page)).toBeFocused();

  await page.keyboard.press('Space');
  await expect(stepButton(page, 'Cancel')).toBeFocused();
  // A held Space cancels, and opens nothing as it comes up on the other button.
  await expectReady(stepButton(page, 'Cancel'));
  for (let repeats = 0; repeats < 3; repeats += 1) await page.keyboard.down('Space');
  await page.keyboard.up('Space');
  await expect(stepOpener(page)).toBeFocused();
  await expect(openedStep(page)).toHaveCount(0);
  await page.keyboard.press('Space');
  await expect(stepButton(page, 'Cancel')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(stepButton(page, 'Always allow')).toBeFocused();
  await page.keyboard.press('Enter');
  expect(server.decisions).toEqual([]);
  await expectReady(stepButton(page, 'Always allow'));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('group', { name: /^You allowed this command/ })).toBeFocused();
  expect(server.decisions).toEqual(FOR_ALWAYS);
});
