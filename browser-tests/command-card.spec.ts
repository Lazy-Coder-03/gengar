import { expect, type Locator, type Page } from '@playwright/test';
import { placeOf, test } from './page-test.ts';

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
};

function step(id: string, status: string, textPosition: number) {
  const input = { inputText: 'rm old.txt', isInputCut: false, result: null, isResultCut: false };
  return { id, parentToolCallId: null, name: 'Bash', status, textPosition, ...input };
}

function messagesOf({ textBefore, textAfter, command, newReplyStatus }: Server) {
  const { createdAt } = COMMAND;
  const shared = { error: null, lastEventNumber: null, createdAt, toolCalls: [], commands: [] };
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

function storeDecision(server: Server, decision: 'allow' | 'deny') {
  const status = decision === 'allow' ? 'allowed' : 'denied';
  server.command = { ...server.command, status, decidedAt: new Date().toISOString() };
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
  };
  const { createdAt } = COMMAND;
  const chats = [{ id: '1', title: null, firstWords: 'Tidy up', createdAt, archivedAt: null }];
  await page.route('**/api/chats', (route) => route.fulfill({ json: { chats } }));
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
    storeDecision(server, body.decision);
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
