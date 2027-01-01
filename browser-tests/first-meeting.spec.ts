import { type APIRequestContext, expect, type Locator, type Page } from '@playwright/test';
import { answerNoMemories, test } from './page-test.ts';

// The server is shared and lasting: it can hold a meeting already, finished or not.
const ROW =
  /^(Start the first meeting|Carry on the (first|new) meeting|Run the first meeting again)$/;
const OPENED = 'The first meeting has opened. Your other chats are in the chat list.';
const NOT_OPENED = 'Gengar would like to get to know you: see First meeting in the chat list.';
const NEVER = { isOpeningDue: false, unfinishedChatId: null, wasFinished: false };

function messageField(page: Page) {
  return page.getByRole('textbox', { name: 'Message' });
}

function skipButton(page: Page) {
  return page.getByRole('button', { name: 'Skip this question' });
}

function statusLine(page: Page) {
  return page.locator('.frame > [role="status"]');
}

function isPhone() {
  return test.info().project.name === 'phone';
}

/** The chat list as the width has it: in the drawer, or in its column. */
async function openList(page: Page) {
  if (!isPhone()) return page.locator('.frame-column');
  await page.getByRole('button', { name: 'Open the chat list' }).click();
  const drawer = page.getByRole('dialog', { name: 'Chat list' });
  // Until its slide has ended.
  await drawer.evaluate((dialog) =>
    Promise.all(dialog.getAnimations({ subtree: true }).map((animation) => animation.finished)),
  );
  return drawer;
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Nothing is drawn for ${locator}`);
  return { ...box, bottom: box.y + box.height };
}

async function emptyChat(request: APIRequestContext): Promise<string> {
  const created = await request.post('/api/chats', { headers: { origin: 'http://localhost' } });
  return (await created.json()).id;
}

function placesOfRows(foot: Locator) {
  return foot.locator('> *').evaluateAll((rows) =>
    rows.map((row) => {
      const { top, height } = row.getBoundingClientRect();
      return { top, height };
    }),
  );
}

const SIZES = [
  { at: 'its own width', width: undefined, textSize: '100%' },
  { at: '320 px', width: 320, textSize: '110%' },
  { at: '360 px', width: 360, textSize: '110%' },
];

for (const { at, width, textSize } of SIZES) {
  test(`at ${at} with ${textSize} text the row fits, and no words of it move the foot`, async ({
    page,
  }) => {
    test.skip(width !== undefined && !isPhone(), 'The test sets the width itself');
    if (width) await page.setViewportSize({ width, height: 740 });
    let state: object = NEVER;
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await page.route('**/api/meeting', async (route) => {
      await held;
      await route.fulfill({ json: state });
    });
    await page.goto('/');
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, textSize);
    const list = await openList(page);
    const foot = list.locator('.chat-list-foot');
    const places = () => placesOfRows(foot);
    // The room is there before the server has answered.
    await expect(foot.getByRole('button', { name: ROW })).toHaveCount(0);
    const before = await places();
    expect(before).toHaveLength(5);
    for (const { height } of before) expect(height).toBeGreaterThanOrEqual(44);
    answer();
    const all: [string, object][] = [
      ['Start the first meeting', NEVER],
      ['Carry on the first meeting', { ...NEVER, unfinishedChatId: '1' }],
      ['Carry on the new meeting', { ...NEVER, unfinishedChatId: '1', wasFinished: true }],
      ['Run the first meeting again', { ...NEVER, wasFinished: true }],
    ];
    for (const [words, next] of all) {
      state = next;
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      const row = foot.getByRole('button', { name: words, exact: true });
      await expect(row).toBeVisible();
      expect(await places()).toEqual(before);
      expect(await row.evaluate((part) => part.scrollWidth - part.clientWidth)).toBe(0);
      expect((await boxOf(row)).height).toBeCloseTo(before[2]?.height ?? 0, 0);
    }
  });
}

for (const count of [0, 12]) {
  test(`held sideways, with ${count} chats, a failed start leaves the foot where it is`, async ({
    page,
  }) => {
    test.skip(!isPhone(), 'The test sets the size itself');
    await page.setViewportSize({ width: 667, height: 375 });
    const chats = Array.from({ length: count }, (_, place) => ({
      id: `${place + 1}`,
      title: `Invented chat ${place + 1}`,
      firstWords: '',
      beganWithFilesAlone: false,
      hasRunningReply: false,
      createdAt: '2026-01-05T09:30:00.000Z',
      archivedAt: null,
    }));
    await page.route('**/api/chats', (route) => route.fulfill({ json: { chats } }));
    await page.route('**/api/meeting', (route) =>
      route.request().method() === 'POST' ? route.abort() : route.fulfill({ json: NEVER }),
    );
    await page.goto('/');
    await page.evaluate(() => document.fonts.ready);
    const list = await openList(page);
    const content =
      count === 0 ? list.getByText('No chats yet.') : list.getByRole('listitem').first();
    await expect(content).toBeVisible();
    const foot = list.locator('.chat-list-foot');
    const row = foot.getByRole('button', { name: ROW });
    await expect(row).toBeVisible();
    const before = await placesOfRows(foot);
    await row.click();
    const alert = list.getByRole('alert');
    await expect(alert).toHaveText('The meeting did not open. Try again.');
    expect(await placesOfRows(foot)).toEqual(before);
    expect(await alert.evaluate((part) => part.scrollHeight - part.clientHeight)).toBe(0);
  });
}

test('a start from the foot, a reload and Carry on lead to the same chat', async ({
  page,
  request,
}) => {
  const other = await emptyChat(request);
  await page.goto(`/chats/${other}`);
  await (await openList(page)).getByRole('button', { name: ROW }).click();
  await expect(page).not.toHaveURL(new RegExp(`/chats/${other}$`));
  await expect(page).toHaveURL(/\/chats\/\d+$/);
  await expect(page.getByRole('dialog', { name: 'Chat list' })).toBeHidden();
  const address = page.url();
  // Its first words are others when an earlier meeting was finished.
  await expect(page.locator('.messages-message').first()).toBeAttached();
  await expect(skipButton(page)).toBeVisible();

  await page.reload();
  await expect(page).toHaveURL(address);
  await expect(page.locator('.messages-message').first()).toBeAttached();

  await page.goto(`/chats/${other}`);
  const list = await openList(page);
  await list.getByRole('button', { name: /^Carry on the (first|new) meeting$/ }).click();
  await expect(page).toHaveURL(address);
  await expect(skipButton(page)).toBeVisible();
});

/** Chat 1 and the meeting, chat 2, for which the test answers alone. */
async function answerForMeeting(page: Page) {
  const createdAt = '2026-01-05T09:30:00.000Z';
  const none = { error: null, lastEventNumber: null, sendId: null, files: [], toolCalls: [] };
  const message = (id: string, role: 'user' | 'assistant', text: string) => {
    const status = role === 'user' ? null : 'done';
    return { ...none, commands: [], createdAt, model: null, id, role, status, text };
  };
  const chats: Record<string, object[]> = {
    '1': [message('1', 'user', 'When do leeks go out?'), message('2', 'assistant', 'In May.')],
    '2': [message('3', 'assistant', 'What should I call you?')],
  };
  await page.route('**/api/chats', (route) => route.fulfill({ json: { chats: [] } }));
  for (const [id, messages] of Object.entries(chats)) {
    await page.route(`**/api/chats/${id}`, (route) => route.fulfill({ json: { messages } }));
    await answerNoMemories(page, `/chats/${id}`);
    const meeting = id === '2' ? { isFinished: false, list: null } : null;
    await page.route(`**/api/chats/${id}/meeting`, (route) => route.fulfill({ json: { meeting } }));
  }
}

test('Skip stands over the message box, moves nothing, and sends its words through the box', async ({
  page,
}) => {
  await answerForMeeting(page);
  const sent: string[] = [];
  await page.route('**/api/chats/2/messages', (route) => {
    sent.push(route.request().postDataJSON().text);
    const error = 'This cycle has no credit left';
    return route.fulfill({ status: 402, json: { error } });
  });
  await page.goto('/chats/2');
  await expect(skipButton(page)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const question = page.getByText('What should I call you?');
  const parts = [question, messageField(page), page.getByRole('button', { name: 'Send' })];
  const places = async () => Promise.all(parts.map(boxOf));
  const before = await places();
  const list = await boxOf(page.locator('.message-list'));
  const skip = await boxOf(skipButton(page));
  expect(skip.height).toBeCloseTo(44, 0);
  expect(list.bottom - skip.bottom).toBeCloseTo(4, 0);

  await messageField(page).fill('R');
  await expect(skipButton(page)).toBeHidden();
  expect(await places()).toEqual(before);
  await messageField(page).fill('');
  await expect(skipButton(page)).toBeVisible();
  expect(await places()).toEqual(before);

  await page.getByRole('group', { name: 'Messages' }).focus();
  await page.keyboard.press('Tab');
  await expect(skipButton(page)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(messageField(page)).toBeFocused();
  // It takes no press in the first 400 ms.
  await expect(async () => {
    if (sent.length === 0) await skipButton(page).click({ timeout: 500 });
    expect(sent).toHaveLength(1);
  }).toPass();
  expect(sent).toEqual(['Skip this question.']);
  await expect(messageField(page)).toHaveValue('Skip this question.');
  await expect(skipButton(page)).toBeHidden();
});

/** The meeting is due, and the claim is answered when the test says so. */
async function meetingIsDue(page: Page) {
  await answerForMeeting(page);
  const claims: string[] = [];
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  // Also after the claim, so that only the page itself keeps from a second one.
  await page.route('**/api/meeting', (route) =>
    route.fulfill({ json: { ...NEVER, isOpeningDue: true } }),
  );
  await page.route('**/api/meeting/opening', async (route) => {
    claims.push(route.request().method());
    await held;
    await route.fulfill({ json: { chatId: '2' } });
  });
  await page.addInitScript(() => localStorage.setItem('gengar.lastChat', '1'));
  await page.goto('/');
  await expect(page.getByText('In May.')).toBeVisible();
  await expect.poll(() => claims.length).toBe(1);
  return { claims, answer };
}

test('a meeting that is due opens once by itself, and Back leads to the chat before', async ({
  page,
}) => {
  const { claims, answer } = await meetingIsDue(page);
  await expect(page).toHaveURL(/\/chats\/1$/);
  const isFieldFocused = () =>
    messageField(page).evaluate((field) => field === document.activeElement);
  const wasFocused = await isFieldFocused();
  expect(wasFocused).toBe(!isPhone());
  answer();
  await expect(page).toHaveURL(/\/chats\/2$/);
  await expect(page.getByText('What should I call you?')).toBeVisible();
  await expect(skipButton(page)).toBeVisible();
  await expect(statusLine(page)).toHaveText(OPENED);
  expect(await isFieldFocused()).toBe(wasFocused);

  await page.goBack();
  await expect(page).toHaveURL(/\/chats\/1$/);
  await expect(page.getByText('In May.')).toBeVisible();
  const read = page.waitForResponse('**/api/meeting');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await read;
  await expect(page).toHaveURL(/\/chats\/1$/);
  expect(claims).toEqual(['POST']);
});

test('a press while the opening is on its way keeps the page, which says where the meeting is', async ({
  page,
}) => {
  const { answer } = await meetingIsDue(page);
  await page.getByText('In May.').click();
  answer();
  const notice = page.locator('.ledge-notice');
  await expect(notice).toHaveText(NOT_OPENED);
  await page.setViewportSize({ width: 320, height: 740 });
  expect(await notice.evaluate((part) => part.scrollWidth - part.clientWidth)).toBe(0);
  await expect(statusLine(page)).toHaveText(NOT_OPENED);
  await expect(page).toHaveURL(/\/chats\/1$/);
  await expect(page.getByText('In May.')).toBeVisible();
});

test('the bare address shows the chat last open while no meeting is due', async ({
  page,
  request,
}) => {
  const claims: string[] = [];
  page.on('request', (sent) => {
    if (sent.url().endsWith('/api/meeting/opening')) claims.push(sent.url());
  });
  const last = await emptyChat(request);
  await page.goto(`/chats/${last}`);
  await expect(messageField(page)).toBeVisible();
  const state = await request.get('/api/meeting');
  expect((await state.json()).isOpeningDue).toBe(false);
  await page.goto('/');
  await expect(messageField(page)).toBeVisible();
  // Drawn from the same answer that would have led to a claim.
  await expect((await openList(page)).getByRole('button', { name: ROW })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/chats/${last}$`));
  expect(claims).toEqual([]);
});
