import { type APIRequestContext, expect, type Locator, type Page } from '@playwright/test';
import { makeChat, placeOf, REPLY_TIMEOUT, test, WHOLE_REPLY } from './page-test.ts';

// Of the 844 px of a phone, about what its keyboard leaves.
const OVER_KEYBOARD = { width: 390, height: 450 };

function field(page: Page) {
  return page.getByRole('textbox', { name: 'Message' });
}

function commandList(page: Page) {
  return page.getByRole('listbox', { name: 'Commands' });
}

function row(page: Page, name: string) {
  return commandList(page).getByRole('option', { name: new RegExp(`^/${name},`) });
}

function modelSheet(page: Page) {
  return page.getByRole('dialog', { name: 'Model and effort' });
}

function question(page: Page, heading: string) {
  return page.getByRole('alertdialog', { name: heading });
}

function marker(page: Page) {
  return page.locator('.marker');
}

function contextControl(page: Page) {
  return page.getByRole('button', { name: /^Context and cost: / });
}

/** Opens a chat whose first reply has ended and was read. */
async function openRepliedChat(page: Page, request: APIRequestContext, text: string) {
  await page.goto(`/chats/${await makeChat(request, text)}`);
  await expect(page.locator('.reply-markdown')).toHaveText(WHOLE_REPLY, REPLY_TIMEOUT);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
}

/** The requests that clear or compact a chat, as the page sends them. */
function followActs(page: Page) {
  const acts: string[] = [];
  page.on('request', (sent) => {
    const act = /\/api\/chats\/\d+\/(clear|compact)$/.exec(sent.url())?.[1];
    if (act) acts.push(act);
  });
  return acts;
}

function modelControl(page: Page) {
  return page.getByRole('button', { name: /^Model and effort for the next message: / });
}

/** What the page tells a screen reader on its own line. */
function statusLine(page: Page) {
  return page.locator('.frame > [role="status"]');
}

/** For 400 ms after a sheet opened or closed no press counts. */
async function waitForPresses(page: Page) {
  await page.waitForTimeout(450);
}

/** A tap that does not wait until the button can be pressed, as Playwright's own would. */
async function tapMiddle(page: Page, target: Locator) {
  const { left, right, bottom, top } = await edgesOf(target);
  await tapAt(page, (left + right) / 2, (top + bottom) / 2);
}

async function tapAt(page: Page, x: number, y: number) {
  if (test.info().project.name === 'phone') await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

async function edgesOf(target: Locator) {
  const top = (await target.boundingBox())?.y ?? Number.NaN;
  return { ...(await placeOf(target)), top };
}

test('all rows show over the keyboard, and nothing under them moves', async ({ page, request }) => {
  await page.setViewportSize(OVER_KEYBOARD);
  await page.goto(`/chats/${await makeChat(request, 'Which leeks are sweet?')}`);
  const reply = page.locator('.reply-markdown');
  await expect(reply).toHaveText(WHOLE_REPLY, REPLY_TIMEOUT);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  await field(page).click();
  const box = page.locator('.ledge-column');
  const before = [await edgesOf(box), await edgesOf(reply)];

  await page.keyboard.type('/');
  await expect(commandList(page).getByRole('option')).toHaveCount(5);
  for (const name of ['clear', 'compact', 'context', 'model', 'effort']) {
    await expect(row(page, name)).toBeInViewport({ ratio: 1 });
  }
  expect([await edgesOf(box), await edgesOf(reply)]).toEqual(before);
  const list = await edgesOf(commandList(page));
  const boxEdges = await edgesOf(box);
  expect(list.top).toBeGreaterThanOrEqual(8);
  expect(boxEdges.top - list.bottom).toBeCloseTo(4, 0);
  expect([list.left, list.right]).toEqual([boxEdges.left, boxEdges.right]);
  await expect(statusLine(page)).toHaveText('5 commands');

  await page.keyboard.type('m');
  await expect(commandList(page).getByRole('option')).toHaveCount(1);
  expect([await edgesOf(box), await edgesOf(reply)]).toEqual(before);
});

test('by thumb: a row opens its sheet, and the field has the focus after it', async ({ page }) => {
  await page.goto('/');
  await field(page).click();
  await page.keyboard.type('/');
  await tapMiddle(page, row(page, 'model'));
  await expect(modelSheet(page)).toBeVisible();
  await expect(field(page)).toHaveValue('');
  await expect(modelSheet(page).getByRole('radio', { name: 'Sonnet' })).toBeFocused();
  await waitForPresses(page);
  await tapMiddle(page, modelSheet(page).getByRole('radio', { name: 'Opus' }));
  await expect(modelSheet(page)).toBeHidden();
  await expect(field(page)).toBeFocused();
  await expect(modelControl(page)).toHaveText('Opus, medium');
  await expect(statusLine(page)).toHaveText('Next message: Opus, medium');
  // The focus alone does not tell that the field takes what is typed.
  await waitForPresses(page);
  await page.keyboard.type('Leeks?');
  await expect(field(page)).toHaveValue('Leeks?');
  // On a phone Enter is a new line.
  if (test.info().project.name === 'phone') {
    await tapMiddle(page, page.getByRole('button', { name: 'Send', exact: true }));
  } else {
    await page.keyboard.press('Enter');
  }
  await expect(page.getByRole('article').first()).toContainText('Leeks?');
});

test('by keyboard: the marked row, the effort, and back in the field', async ({ page }) => {
  await page.goto('/');
  await field(page).click();
  await page.keyboard.type('/');
  await page.keyboard.press('ArrowUp');
  await expect(row(page, 'effort')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(modelSheet(page).getByRole('radio', { name: 'medium' })).toBeFocused();
  await waitForPresses(page);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(modelSheet(page)).toBeHidden();
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue('');
  await expect(modelControl(page)).toHaveText('Sonnet, high');

  await waitForPresses(page);
  await page.keyboard.type('/context');
  await page.keyboard.press('Enter');
  const contextSheet = page.getByRole('dialog', { name: 'Context and cost' });
  await expect(contextSheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(contextSheet).toBeHidden();
  await expect(field(page)).toBeFocused();

  await page.keyboard.type('/c');
  await page.keyboard.press('Escape');
  await expect(commandList(page)).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('/');
  await expect(commandList(page)).toBeVisible();
  // The focus leaves the field, and the list goes with it.
  await page.keyboard.press('Tab');
  await expect(commandList(page)).toHaveCount(0);
});

const COMMAND = {
  id: '5',
  replyId: '2',
  askedByToolCallId: null,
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
  explanation: 'It deletes the file old.txt.',
  usedByToolCallId: null,
  createdAt: '2026-01-05T09:30:00.000Z',
  decidedAt: null as string | null,
};

/** The test answers for the server, because no chat of the scripted agent has a command. */
async function openChatWithCommand(page: Page) {
  const decisions: unknown[] = [];
  let command = COMMAND;
  const { createdAt } = COMMAND;
  const shared = {
    error: null,
    lastEventNumber: null,
    createdAt,
    files: [],
    toolCalls: [],
    commands: [],
  };
  const text = Array.from({ length: 40 }, (_, index) => `Bed ${index + 1} is dry.`).join('\n\n');
  const question = { id: '1', role: 'user', text: 'Tidy up', status: null, sendId: 'a-1' };
  const reply = { id: '2', role: 'assistant', text, status: 'done', sendId: null };
  await page.route('**/api/chats', (route) =>
    route.fulfill({
      json: {
        chats: [
          {
            id: '1',
            title: null,
            firstWords: 'Tidy up',
            beganWithFilesAlone: false,
            hasRunningReply: false,
            createdAt,
            archivedAt: null,
          },
        ],
      },
    }),
  );
  await page.route('**/api/chats/1', (route) =>
    route.fulfill({
      json: {
        messages: [
          { ...shared, ...question },
          { ...shared, ...reply, commands: [command] },
        ],
      },
    }),
  );
  await page.route('**/api/commands/5/decision', async (route) => {
    decisions.push(route.request().postDataJSON());
    command = { ...COMMAND, status: 'denied', decidedAt: createdAt };
    await route.fulfill({ status: 204 });
  });
  await page.goto('/chats/1');
  await expect(decisionButton(page, 'Deny')).toBeAttached();
  return decisions;
}

function decisionButton(page: Page, name: 'Deny' | 'Allow') {
  return page
    .getByRole('group', { name: 'Gengar wants to run a command' })
    .getByRole('button', { name, exact: true });
}

/** Scrolls Deny and Allow to where the row of /context stands, and closes the list. */
async function putDecisionUnderContextRow(page: Page) {
  await field(page).fill('/');
  const { top } = await edgesOf(row(page, 'context'));
  await page.getByRole('group', { name: 'Messages' }).evaluate((list, wanted) => {
    const deny = list.querySelector('[data-decision="deny"]');
    list.scrollTop += (deny?.getBoundingClientRect().top ?? Number.NaN) - wanted;
  }, top);
  await expect
    .poll(async () => (await edgesOf(decisionButton(page, 'Deny'))).top)
    .toBeCloseTo(top, 0);
  await field(page).fill('');
}

async function expectBothReady(page: Page, isReady: boolean) {
  for (const name of ['Deny', 'Allow'] as const) {
    await expect(decisionButton(page, name)).toHaveAttribute('aria-disabled', String(!isReady));
  }
}

test('the list lies over Deny and Allow and takes the presses', async ({ page }) => {
  const decisions = await openChatWithCommand(page);
  await putDecisionUnderContextRow(page);
  await expectBothReady(page, true);
  await field(page).fill('/');
  await expect(commandList(page)).toBeVisible();
  await tapMiddle(page, decisionButton(page, 'Deny'));
  await expect(page.getByRole('dialog', { name: 'Context and cost' })).toBeVisible();
  expect(decisions).toEqual([]);
});

for (const [how, uncover] of [
  ['closes', (page: Page) => page.keyboard.press('Escape')],
  ['gets lower', (page: Page) => page.keyboard.type('m')],
] as const) {
  test(`a button waits anew when the list over it ${how}`, async ({ page }) => {
    await page.clock.install();
    const decisions = await openChatWithCommand(page);
    await putDecisionUnderContextRow(page);
    await field(page).fill('/');
    await page.clock.runFor(1000);
    await expectBothReady(page, true);

    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    await uncover(page);
    await expect(row(page, 'context')).toHaveCount(0);
    await expectBothReady(page, false);
    await tapMiddle(page, decisionButton(page, 'Deny'));
    expect(decisions).toEqual([]);
    await page.clock.runFor(1000);
    await expectBothReady(page, true);
    await tapMiddle(page, decisionButton(page, 'Deny'));
    await expect.poll(() => decisions).toEqual([{ decision: 'deny' }]);
  });
}

test('a button beside the list takes the press that closes it', async ({ page }) => {
  const decisions = await openChatWithCommand(page);
  await putDecisionUnderContextRow(page);
  await field(page).fill('/m');
  await expect(row(page, 'model')).toBeVisible();
  await expectBothReady(page, true);
  await tapMiddle(page, decisionButton(page, 'Deny'));
  await expect.poll(() => decisions).toEqual([{ decision: 'deny' }]);
});

test('clears a chat', async ({ page, request }) => {
  const acts = followActs(page);
  await openRepliedChat(page, request, 'Which leeks are mild?');
  await expect(contextControl(page)).not.toHaveText('0% full');
  await field(page).click();
  await page.keyboard.type('/');
  await tapMiddle(page, row(page, 'clear'));
  const asked = question(page, 'Clear this chat?');
  await expect(asked).toBeVisible();
  await expect(field(page)).toHaveValue('');
  await expect(asked.getByRole('button', { name: 'Cancel' })).toBeFocused();
  // Clear may come where the row was, and a tap there counts only 800 ms after the one before.
  await page.waitForTimeout(850);
  expect(acts).toEqual([]);
  await tapMiddle(page, asked.getByRole('button', { name: 'Clear' }));

  await expect(asked).toBeHidden();
  await expect(marker(page)).toHaveText('Chat cleared. Gengar starts anew from here.');
  await expect(marker(page)).toBeInViewport({ ratio: 1 });
  await expect(statusLine(page)).toHaveText('Chat cleared');
  await expect(contextControl(page)).toHaveText('0% full');
  await expect(page.getByRole('article')).toHaveCount(2);
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue('');
  expect(acts).toEqual(['clear']);
});

for (const width of [320, 360, 375]) {
  test(`steady taps do not clear: ${width} px`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 740 });
    await page.clock.install();
    // The clock leaves the time of a press as it is, and the page compares the two.
    await page.addInitScript(() => {
      Object.defineProperty(Event.prototype, 'timeStamp', { get: () => performance.now() });
    });
    const acts = followActs(page);
    await openRepliedChat(page, request, `Which leeks grow in a pot of ${width} mm?`);
    const asked = question(page, 'Clear this chat?');
    const clear = asked.getByRole('button', { name: 'Clear' });

    // At this height Clear comes where the finger is on the row. The row moves with the lower edge
    // of the page, and the question with its middle.
    await field(page).fill('/');
    const rowBefore = await edgesOf(row(page, 'clear'));
    await page.keyboard.press('Enter');
    const clearBefore = await edgesOf(clear);
    const height = 740 - 2 * Math.round(middleOf(rowBefore) - middleOf(clearBefore));
    await page.clock.runFor(1000);
    await asked.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('.question')).toHaveCount(0);
    await page.setViewportSize({ width, height });
    await field(page).fill('/');
    await page.clock.runFor(1000);
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    await page.clock.runFor(1000);

    for (const gap of [200, 400, 600]) {
      await field(page).fill('/');
      const { left, right, top, bottom } = await edgesOf(row(page, 'clear'));
      const x = left + (right - left) * 0.8;
      const y = (top + bottom) / 2;
      await tapAt(page, x, y);
      await expect(asked).toBeVisible();
      const place = await edgesOf(clear);
      expect(x).toBeGreaterThan(place.left);
      expect(x).toBeLessThan(place.right);
      expect(y).toBeGreaterThan(place.top);
      expect(y).toBeLessThan(place.bottom);
      for (let taps = 0; taps < 8; taps += 1) {
        await page.clock.runFor(gap);
        await tapAt(page, x, y);
      }
      await expect(asked).toBeVisible();
      expect(acts).toEqual([]);
      await page.keyboard.press('Escape');
      // The page hears of the close a moment after it, and only then does its pause begin.
      await expect(page.locator('.question')).toHaveCount(0);
      await page.clock.runFor(1000);
    }

    // The same press counts once it was not one of a series.
    await field(page).fill('/');
    await tapMiddle(page, row(page, 'clear'));
    await page.clock.runFor(1000);
    await tapMiddle(page, clear);
    await expect.poll(() => acts).toEqual(['clear']);
  });
}

function middleOf({ top, bottom }: { top: number; bottom: number }) {
  return (top + bottom) / 2;
}

test('compacts a chat', async ({ page, request }) => {
  const acts = followActs(page);
  await openRepliedChat(page, request, 'Which leeks keep in winter?');
  await field(page).click();
  await page.keyboard.type('/compact');
  await page.keyboard.press('Enter');
  const asked = question(page, 'Compact this chat?');
  await expect(asked).toContainText('and goes on from a summary.');
  await waitForPresses(page);
  await asked.getByRole('button', { name: 'Compact' }).click();
  await expect(asked).toBeHidden();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await expect(marker(page)).toHaveText(
    'Chat compacted, from about 120,000 to 8,000 tokens. Gengar goes on from a summary of what is above.',
    REPLY_TIMEOUT,
  );
  await expect(marker(page)).toBeInViewport({ ratio: 1 });
  await expect(statusLine(page)).toHaveText('Chat compacted');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue('');
  expect(acts).toEqual(['compact']);
});
