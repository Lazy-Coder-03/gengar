import { expect, type Locator, type Page } from '@playwright/test';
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
  const [x, y] = [(left + right) / 2, (top + bottom) / 2];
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
  await expect(commandList(page).getByRole('option')).toHaveCount(3);
  for (const name of ['context', 'model', 'effort']) {
    await expect(row(page, name)).toBeInViewport({ ratio: 1 });
  }
  expect([await edgesOf(box), await edgesOf(reply)]).toEqual(before);
  const list = await edgesOf(commandList(page));
  const boxEdges = await edgesOf(box);
  expect(list.top).toBeGreaterThanOrEqual(8);
  expect(boxEdges.top - list.bottom).toBeCloseTo(4, 0);
  expect([list.left, list.right]).toEqual([boxEdges.left, boxEdges.right]);
  await expect(statusLine(page)).toHaveText('3 commands');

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
  const shared = { error: null, lastEventNumber: null, createdAt, toolCalls: [], commands: [] };
  const text = Array.from({ length: 40 }, (_, index) => `Bed ${index + 1} is dry.`).join('\n\n');
  const question = { id: '1', role: 'user', text: 'Tidy up', status: null, sendId: 'a-1' };
  const reply = { id: '2', role: 'assistant', text, status: 'done', sendId: null };
  await page.route('**/api/chats', (route) =>
    route.fulfill({
      json: {
        chats: [{ id: '1', title: null, firstWords: 'Tidy up', createdAt, archivedAt: null }],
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

/** Scrolls Deny and Allow to where the first row of the whole list stands, and closes the list. */
async function putDecisionUnderFirstRow(page: Page) {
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
  await putDecisionUnderFirstRow(page);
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
    await putDecisionUnderFirstRow(page);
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
  await putDecisionUnderFirstRow(page);
  await field(page).fill('/m');
  await expect(row(page, 'model')).toBeVisible();
  await expectBothReady(page, true);
  await tapMiddle(page, decisionButton(page, 'Deny'));
  await expect.poll(() => decisions).toEqual([{ decision: 'deny' }]);
});
